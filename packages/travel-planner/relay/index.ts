// Cloudflare Worker + hibernatable SQLite Durable Object blind E2E mailbox.
// The relay validates frame envelopes and bounded ciphertext strings, stores
// and fans out opaque ciphertext, and never sees plaintext trip data.

import {
  CLIENT_ID_PATTERN,
  MAX_CIPHERTEXT_CHARS,
  RELAY_WS_PATH_PREFIX,
  SYNC_PROTOCOL_VERSION,
  isValidRoomId,
  parseClientFrame,
} from "../src/syncProtocol.ts";
import type {
  ClientFrame,
  RelayMessageItem,
  ServerFrame,
} from "../src/syncProtocol.ts";

export type { RelayMessageItem } from "../src/syncProtocol.ts";

// Minimal structural type for the Durable Object SQLite synchronous API.
export interface SqlLike {
  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Array<Record<string, unknown>> };
}

// Per-room retention limits. Snapshot strings use the wire ciphertext budget.
export const MAX_MESSAGES_PER_ROOM = 5000;
export const MAX_SNAPSHOT_CHARS = MAX_CIPHERTEXT_CHARS;

const MAX_TIMESTAMP_MS = Number.MAX_SAFE_INTEGER;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_UPGRADE_REQUIRED = 426;
const HTTP_INTERNAL_ERROR = 500;
const WS_OPEN = 1;
const HEALTH_PATH = "/api/relay/health";
const UPGRADE_HEADER = "upgrade";
const UPGRADE_WEBSOCKET = "websocket";
const JSON_CONTENT_TYPE = "application/json";
const ERROR_CODE_BAD_FRAME = "BAD_FRAME";
const ERROR_CODE_INVALID_PAYLOAD = "INVALID_PAYLOAD";
const ERROR_CODE_MAILBOX_FULL = "MAILBOX_FULL";
const ERROR_CODE_COMPACT_REJECTED = "COMPACT_REJECTED";
const ERROR_CODE_ROUTING = "ROUTING_ERROR";
const META_SNAPSHOT_SEQ = "snapshot_seq";
const META_SNAPSHOT_CIPHERTEXT = "snapshot_ciphertext";

const CREATE_MESSAGES_TABLE = `CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL
)`;

const CREATE_META_TABLE = `CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
)`;

const COUNT_MESSAGES_SQL = "SELECT COUNT(*) AS total FROM messages";
const LAST_SEQ_SQL = "SELECT seq FROM messages ORDER BY seq DESC LIMIT 1";
const INSERT_MESSAGE_SQL =
  "INSERT INTO messages (client_id, ciphertext, created_at) VALUES (?, ?, ?)";
const SELECT_MESSAGES_AFTER_SQL =
  "SELECT seq, client_id, ciphertext, created_at FROM messages WHERE seq > ? ORDER BY seq ASC";
const DELETE_MESSAGES_THROUGH_SQL = "DELETE FROM messages WHERE seq <= ?";
const SELECT_META_SQL = "SELECT value FROM meta WHERE key = ?";
const UPSERT_META_SQL =
  "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";

// Result of a mailbox catch-up query, matching the sync server frame payload.
export interface MailboxSyncResult {
  latestSeq: number;
  snapshot?: { seq: number; ciphertext: string };
  items: RelayMessageItem[];
}

// In-memory protocol state stored by the blind mailbox core.
class MailboxError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MailboxError";
    this.code = code;
  }
}

// Checks for a non-negative safe integer.
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Checks for a finite non-negative timestamp within the safe integer range.
function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_TIMESTAMP_MS
  );
}

// Checks a client identifier with the shared protocol pattern.
function isValidClientId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_ID_PATTERN.test(value);
}

// Checks a non-empty ciphertext string within the wire size budget.
function isValidCiphertext(value: unknown, maxChars: number): value is string {
  return (
    typeof value === "string" && value.length > 0 && value.length <= maxChars
  );
}

// Reads a numeric column from a SQLite row without exposing undefined.
function rowNumber(row: Record<string, unknown>, column: string): number {
  const value = row[column];
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return 0;
}

// Reads a string column from a SQLite row.
function rowString(row: Record<string, unknown>, column: string): string {
  const value = row[column];
  return typeof value === "string" ? value : "";
}

// Decodes one messages row into the protocol item shape.
function rowToMessageItem(row: Record<string, unknown>): RelayMessageItem {
  return {
    seq: rowNumber(row, "seq"),
    clientId: rowString(row, "client_id"),
    ciphertext: rowString(row, "ciphertext"),
    createdAt: rowNumber(row, "created_at"),
  };
}

// Pure mailbox engine over the Durable Object SQLite interface.
export class BlindMailboxCore {
  static readonly MAX_MESSAGES_PER_ROOM = MAX_MESSAGES_PER_ROOM;
  static readonly MAX_SNAPSHOT_CHARS = MAX_SNAPSHOT_CHARS;

  readonly #sql: SqlLike;

  constructor(sql: SqlLike) {
    this.#sql = sql;
    this.#sql.exec(CREATE_MESSAGES_TABLE);
    this.#sql.exec(CREATE_META_TABLE);
  }

  // Returns the latest sequence, optional snapshot, and messages after lastSeq.
  readSync(lastSeq: number): MailboxSyncResult {
    const since = isNonNegativeInteger(lastSeq) ? lastSeq : 0;
    const snapshot = this.#readSnapshot();
    const latestMessageSeq = this.#latestMessageSeq();
    const latestSeq = Math.max(latestMessageSeq, snapshot?.seq ?? 0);
    const items = this.#messagesAfter(since);
    const result: MailboxSyncResult = { latestSeq, items };

    if (snapshot !== undefined && snapshot.seq > since) {
      result.snapshot = snapshot;
    }

    return result;
  }

  // Appends one opaque ciphertext row, rejecting invalid payloads and full rooms.
  append(
    clientId: string,
    ciphertext: string,
    nowMs: number,
  ): RelayMessageItem {
    if (!isValidClientId(clientId)) {
      throw new MailboxError(
        ERROR_CODE_INVALID_PAYLOAD,
        "clientId must match the 1-64 character protocol pattern",
      );
    }

    if (!isValidCiphertext(ciphertext, MAX_CIPHERTEXT_CHARS)) {
      throw new MailboxError(
        ERROR_CODE_INVALID_PAYLOAD,
        `ciphertext must be 1-${MAX_CIPHERTEXT_CHARS} characters`,
      );
    }

    if (!isValidTimestamp(nowMs)) {
      throw new MailboxError(
        ERROR_CODE_INVALID_PAYLOAD,
        "createdAt must be a valid timestamp",
      );
    }

    const count = this.#messageCount();
    if (count >= MAX_MESSAGES_PER_ROOM) {
      throw new MailboxError(
        ERROR_CODE_MAILBOX_FULL,
        `mailbox holds ${MAX_MESSAGES_PER_ROOM} messages; compact before appending`,
      );
    }

    this.#sql.exec(INSERT_MESSAGE_SQL, clientId, ciphertext, nowMs);
    const seq = this.#latestMessageSeq();

    return { seq, clientId, ciphertext, createdAt: nowMs };
  }

  // Stores a snapshot and prunes messages at or below snapshotSeq.
  compact(snapshotSeq: number, ciphertext: string): boolean {
    if (!isNonNegativeInteger(snapshotSeq)) {
      return false;
    }

    if (!isValidCiphertext(ciphertext, MAX_SNAPSHOT_CHARS)) {
      return false;
    }

    const latestSeq = this.#latestMessageSeq();
    if (snapshotSeq > latestSeq) {
      return false;
    }

    const existing = this.#readSnapshot();
    if (existing !== undefined && snapshotSeq <= existing.seq) {
      return false;
    }

    this.#writeSnapshot(snapshotSeq, ciphertext);
    this.#sql.exec(DELETE_MESSAGES_THROUGH_SQL, snapshotSeq);
    return true;
  }

  // Counts stored messages to enforce the per-room quota.
  #messageCount(): number {
    const rows = this.#sql.exec(COUNT_MESSAGES_SQL).toArray();
    const first = rows[0];
    return first === undefined ? 0 : rowNumber(first, "total");
  }

  // Finds the highest sequence in the messages table, or zero when empty.
  #latestMessageSeq(): number {
    const rows = this.#sql.exec(LAST_SEQ_SQL).toArray();
    const first = rows[0];

    if (first === undefined) {
      return 0;
    }

    return rowNumber(first, "seq");
  }

  // Reads messages strictly after the client cursor in ascending order.
  #messagesAfter(lastSeq: number): RelayMessageItem[] {
    const rows = this.#sql.exec(SELECT_MESSAGES_AFTER_SQL, lastSeq).toArray();
    return rows.map(rowToMessageItem);
  }

  // Reads the stored snapshot pair, returning undefined when absent or corrupt.
  #readSnapshot(): { seq: number; ciphertext: string } | undefined {
    const seqRows = this.#sql
      .exec(SELECT_META_SQL, META_SNAPSHOT_SEQ)
      .toArray();
    const ciphertextRows = this.#sql
      .exec(SELECT_META_SQL, META_SNAPSHOT_CIPHERTEXT)
      .toArray();
    const seqRow = seqRows[0];
    const ciphertextRow = ciphertextRows[0];

    if (seqRow === undefined || ciphertextRow === undefined) {
      return undefined;
    }

    const parsedSeq = Number(rowString(seqRow, "value"));
    const ciphertext = rowString(ciphertextRow, "value");
    if (
      !isNonNegativeInteger(parsedSeq) ||
      !isValidCiphertext(ciphertext, MAX_SNAPSHOT_CHARS)
    ) {
      return undefined;
    }

    return { seq: parsedSeq, ciphertext };
  }

  // Stores both snapshot metadata rows in one synchronous transaction.
  #writeSnapshot(snapshotSeq: number, ciphertext: string): void {
    this.#sql.exec(UPSERT_META_SQL, META_SNAPSHOT_SEQ, String(snapshotSeq));
    this.#sql.exec(UPSERT_META_SQL, META_SNAPSHOT_CIPHERTEXT, ciphertext);
  }
}

// Minimal Cloudflare Durable Object bindings used by strict local typechecking.
interface DurableObjectStorageLike {
  sql: SqlLike;
}

interface DurableObjectStateLike {
  setWebSocketAutoResponse?(pair: unknown): void;
  storage: DurableObjectStorageLike;
  acceptWebSocket(socket: WebSocket): void;
  getWebSockets(): WebSocket[];
}

interface DurableObjectIdLike {
  toString(): string;
}

interface DurableObjectStubLike {
  fetch(request: Request): Promise<Response>;
}

// Namespace binding exposed as env.TRIP_MAILBOX.
export interface DurableObjectNamespaceLike {
  idFromName(name: string): DurableObjectIdLike;
  get(id: DurableObjectIdLike): DurableObjectStubLike;
}

// Static assets binding exposed as env.ASSETS.
export interface AssetsBindingLike {
  fetch(request: Request): Promise<Response>;
}

// Worker environment consumed by the default fetch handler.
export interface RelayEnv {
  TRIP_MAILBOX: DurableObjectNamespaceLike;
  ASSETS: AssetsBindingLike;
}

interface WebSocketPairLike {
  0: WebSocket;
  1: WebSocket;
}

type WebSocketPairConstructor = new () => WebSocketPairLike;

interface ResponseInitWithSocket extends ResponseInit {
  webSocket?: WebSocket;
}

// Reads the WebSocketPair constructor that Cloudflare provides at runtime.
function getWebSocketPairConstructor(): WebSocketPairConstructor {
  const candidate = (
    globalThis as unknown as { WebSocketPair?: WebSocketPairConstructor }
  ).WebSocketPair;
  if (candidate === undefined) {
    throw new MailboxError(
      ERROR_CODE_ROUTING,
      "WebSocketPair is unavailable in this runtime",
    );
  }

  return candidate;
}

// Builds a JSON response with the relay content type.
function jsonResponse(payload: unknown, status = HTTP_OK): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": JSON_CONTENT_TYPE },
  });
}

// Builds a protocol error server frame.
function errorFrame(code: string, message: string): ServerFrame {
  return { type: "error", code, message };
}

// Checks whether a socket can currently receive a server frame.
function isSocketOpen(socket: WebSocket): boolean {
  return socket.readyState === WS_OPEN || socket.readyState === undefined;
}

// Socket methods the Workers runtime adds. The attachment survives hibernation.
interface AttachableSocket {
  serializeAttachment?(value: unknown): void;
  deserializeAttachment?(): unknown;
}

// Hibernatable WebSocket Durable Object for one blind room mailbox.
export class TripMailbox {
  readonly #ctx: DurableObjectStateLike;
  readonly #core: BlindMailboxCore;

  constructor(ctx: DurableObjectStateLike, env: RelayEnv) {
    void env;
    this.#ctx = ctx;
    this.#core = new BlindMailboxCore(ctx.storage.sql);

    // Answer heartbeats without waking a hibernated mailbox, which would be
    // billed. Other runtimes fall back to the ping case in webSocketMessage.
    const Pair = (
      globalThis as unknown as {
        WebSocketRequestResponsePair?: new (
          request: string,
          response: string,
        ) => unknown;
      }
    ).WebSocketRequestResponsePair;
    if (Pair !== undefined) {
      ctx.setWebSocketAutoResponse?.(
        new Pair(
          JSON.stringify({ type: "ping" }),
          JSON.stringify({ type: "pong" }),
        ),
      );
    }
  }

  // Upgrades HTTP requests to hibernatable WebSockets and accepts the server end.
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET") {
      return jsonResponse(
        errorFrame(ERROR_CODE_ROUTING, "WebSocket upgrade requires GET"),
        HTTP_METHOD_NOT_ALLOWED,
      );
    }

    const upgrade = request.headers.get(UPGRADE_HEADER)?.toLowerCase();
    if (upgrade !== UPGRADE_WEBSOCKET) {
      return jsonResponse(
        errorFrame(ERROR_CODE_ROUTING, "Expected Upgrade: websocket"),
        HTTP_UPGRADE_REQUIRED,
      );
    }

    const Pair = getWebSocketPairConstructor();
    const pair = new Pair();
    const client = pair[0];
    const server = pair[1];

    this.#ctx.acceptWebSocket(server);
    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInitWithSocket);
  }

  // Handles one decoded client frame without inspecting ciphertext contents.
  async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): Promise<void> {
    if (typeof message !== "string") {
      this.#sendError(
        socket,
        ERROR_CODE_BAD_FRAME,
        "Binary frames are not supported",
      );
      return;
    }

    const frame = parseClientFrame(message);
    if (frame === null) {
      this.#sendError(
        socket,
        ERROR_CODE_BAD_FRAME,
        "Malformed or unsupported frame",
      );
      return;
    }

    switch (frame.type) {
      case "hello":
        this.#handleHello(socket, frame);
        return;
      case "push":
        this.#handlePush(socket, frame);
        return;
      case "compact":
        this.#handleCompact(socket, frame);
        return;
      case "ping":
        this.#sendFrame(socket, { type: "pong" });
        return;
    }
  }

  // Broadcasts presence after a socket closes.
  async webSocketClose(
    socket: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean,
  ): Promise<void> {
    void code;
    void reason;
    void wasClean;
    this.#broadcastPeerCount(socket);
  }

  // Broadcasts presence after a socket errors.
  async webSocketError(socket: WebSocket, error: unknown): Promise<void> {
    void error;
    this.#broadcastPeerCount(socket);
  }

  // Sends sync state for hello, then announces updated presence.
  #handleHello(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "hello" }>,
  ): void {
    (socket as AttachableSocket).serializeAttachment?.(frame.clientId);
    const result = this.#core.readSync(frame.lastSeq);
    const peerCount = this.#peerCount();
    const syncFrame: ServerFrame = {
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: result.latestSeq,
      ...(result.snapshot === undefined ? {} : { snapshot: result.snapshot }),
      items: result.items,
      peerCount,
    };

    this.#sendFrame(socket, syncFrame);
    this.#broadcastPeerCount();
  }

  // Appends ciphertext, acks the sender, and fans the item out to other sockets.
  #handlePush(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "push" }>,
  ): void {
    let item: RelayMessageItem;
    try {
      item = this.#core.append(frame.clientId, frame.ciphertext, Date.now());
    } catch (error) {
      this.#sendCoreError(socket, error);
      return;
    }

    this.#sendFrame(socket, {
      type: "ack",
      localId: frame.localId,
      seq: item.seq,
      createdAt: item.createdAt,
    });
    this.#broadcast({ type: "event", item }, socket);
  }

  // Stores a client-provided snapshot and broadcasts the compacted cursor.
  #handleCompact(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "compact" }>,
  ): void {
    const didCompact = this.#core.compact(frame.snapshotSeq, frame.ciphertext);
    if (!didCompact) {
      this.#sendError(
        socket,
        ERROR_CODE_COMPACT_REJECTED,
        "Snapshot cursor or ciphertext was rejected",
      );
      return;
    }

    this.#broadcast({ type: "compacted", snapshotSeq: frame.snapshotSeq });
  }

  // Sends one JSON server frame, swallowing failures on closing sockets.
  #sendFrame(socket: WebSocket, frame: ServerFrame): void {
    if (!isSocketOpen(socket)) {
      return;
    }

    try {
      socket.send(JSON.stringify(frame));
    } catch {
      return;
    }
  }

  // Sends a protocol error frame to one socket.
  #sendError(socket: WebSocket, code: string, message: string): void {
    this.#sendFrame(socket, errorFrame(code, message));
  }

  // Converts a core validation failure into a wire error frame.
  #sendCoreError(socket: WebSocket, error: unknown): void {
    if (error instanceof MailboxError) {
      this.#sendError(socket, error.code, error.message);
      return;
    }

    const message =
      error instanceof Error ? error.message : "Mailbox operation failed";
    this.#sendError(socket, ERROR_CODE_INVALID_PAYLOAD, message);
  }

  // Sends a frame to every open socket except the optional excluded socket.
  #broadcast(frame: ServerFrame, except?: WebSocket): void {
    for (const socket of this.#ctx.getWebSockets()) {
      if (socket === except) {
        continue;
      }

      this.#sendFrame(socket, frame);
    }
  }

  // Sends the current connected peer count to all open sockets.
  #broadcastPeerCount(excluded?: WebSocket): void {
    const frame: ServerFrame = {
      type: "peers",
      count: this.#peerCount(excluded),
    };
    this.#broadcast(frame, excluded);
  }

  // Counts connected devices. A device that lost its network and reconnected
  // still has its dead socket here for a while, so count client IDs.
  #peerCount(excluded?: WebSocket): number {
    const peers = new Set<unknown>();
    for (const socket of this.#ctx.getWebSockets()) {
      if (socket === excluded || !isSocketOpen(socket)) {
        continue;
      }

      const clientId = (socket as AttachableSocket).deserializeAttachment?.();
      peers.add(clientId ?? socket);
    }

    return peers.size;
  }
}

// Extracts and validates the room id from /ws/<roomId>.
function roomIdFromPath(pathname: string): string | null {
  if (!pathname.startsWith(RELAY_WS_PATH_PREFIX)) {
    return null;
  }

  const encoded = pathname.slice(RELAY_WS_PATH_PREFIX.length);
  if (encoded.length === 0 || encoded.includes("/")) {
    return null;
  }

  let roomId: string;
  try {
    roomId = decodeURIComponent(encoded);
  } catch {
    return null;
  }

  return isValidRoomId(roomId) ? roomId : null;
}

// Default Worker entrypoint: health, WebSocket room routing, then static assets.
export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === HEALTH_PATH) {
      if (request.method !== "GET") {
        return jsonResponse(
          errorFrame(ERROR_CODE_ROUTING, "Health check requires GET"),
          HTTP_METHOD_NOT_ALLOWED,
        );
      }

      return jsonResponse({
        ok: true,
        mode: "blind-mailbox",
        protocol: SYNC_PROTOCOL_VERSION,
      });
    }

    if (url.pathname.startsWith(RELAY_WS_PATH_PREFIX)) {
      if (request.method !== "GET") {
        return jsonResponse(
          errorFrame(ERROR_CODE_ROUTING, "Relay WebSocket requires GET"),
          HTTP_METHOD_NOT_ALLOWED,
        );
      }

      const roomId = roomIdFromPath(url.pathname);
      if (roomId === null) {
        return jsonResponse(
          errorFrame(ERROR_CODE_ROUTING, "Invalid room id"),
          HTTP_BAD_REQUEST,
        );
      }

      const upgrade = request.headers.get(UPGRADE_HEADER)?.toLowerCase();
      if (upgrade !== UPGRADE_WEBSOCKET) {
        return jsonResponse(
          errorFrame(ERROR_CODE_ROUTING, "Expected Upgrade: websocket"),
          HTTP_UPGRADE_REQUIRED,
        );
      }

      try {
        const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(roomId));
        return await stub.fetch(request);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Relay routing failed";
        return jsonResponse(
          errorFrame(ERROR_CODE_ROUTING, message),
          HTTP_INTERNAL_ERROR,
        );
      }
    }

    return env.ASSETS.fetch(request);
  },
};
