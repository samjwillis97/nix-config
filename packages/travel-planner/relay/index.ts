// Cloudflare Worker + hibernatable SQLite Durable Object blind E2E mailbox.
// The relay validates frame envelopes, auth-token hashes, quotas, and bounded
// ciphertext strings, stores and fans out opaque ciphertext, and never sees
// plaintext trip data.

import {
  CLIENT_ID_PATTERN,
  MAX_CIPHERTEXT_CHARS,
  RELAY_ERROR_COMPACT_REJECTED,
  RELAY_ERROR_FORBIDDEN,
  RELAY_ERROR_MAILBOX_FULL,
  RELAY_ERROR_RATE_LIMITED,
  RELAY_ERROR_ROOM_FULL,
  RELAY_ERROR_UNAUTHORIZED,
  RELAY_WS_PATH_PREFIX,
  SYNC_PROTOCOL_VERSION,
  WS_CLOSE_CODE_REVOKED,
  WS_CLOSE_REASON_REVOKED,
  isValidRoomId,
  parseClientFrame,
} from "../src/syncProtocol.ts";
import type { ClientFrame, RelayMessageItem, ServerFrame, SyncRole } from "../src/syncProtocol.ts";
import { handleRemoteMcpRequest } from "./mcpWorker.ts";
import { handleOAuthRequest, isOAuthPath } from "./oauth.ts";
import { LocationBudget, handleLocationRequest, type LocationEnv } from "./locationProxy.ts";

export type { RelayMessageItem } from "../src/syncProtocol.ts";
export { LocationBudget };

// Minimal structural type for the Durable Object SQLite synchronous API.
export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> };
}

// Per-room retention, capacity, and abuse-prevention limits.
export const MAX_MESSAGES_PER_ROOM = 5000;
export const MAX_SNAPSHOT_CHARS = MAX_CIPHERTEXT_CHARS;
export const MAX_ROOM_BYTES = 8 * 1024 * 1024;
export const MAX_CONNECTIONS_PER_ROOM = 64;
export const INACTIVITY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const RATE_LIMIT_WINDOW_MS = 10_000;
export const RATE_LIMIT_SOCKET_MAX_FRAMES = 60;
export const RATE_LIMIT_EPHEMERAL_MAX_FRAMES = 240;
export const RATE_LIMIT_ROOM_MAX_WRITES = 300;
export const ATTACHMENT_CHUNK_BYTES = 1024 * 1024;
export const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const MAX_ATTACHMENT_CIPHERTEXT_BYTES = 11 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_ROOM = 100;
export const MAX_ROOM_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const ALARM_RESCHEDULE_INTERVAL_MS = 60 * 60 * 1000;

export const CSP_HEADER_VALUE = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://tiles.openfreemap.org",
  "font-src 'self' data: https://tiles.openfreemap.org",
  "connect-src 'self' ws: wss: https://tiles.openfreemap.org https://photon.komoot.io https://api.frankfurter.dev",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join("; ");

const MAX_TIMESTAMP_MS = Number.MAX_SAFE_INTEGER;
const HTTP_OK = 200;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_CONFLICT = 409;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_UPGRADE_REQUIRED = 426;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_INTERNAL_ERROR = 500;
const WS_OPEN = 1;
const HEALTH_PATH = "/api/relay/health";
const ATTACHMENT_ROUTE_PREFIX = "/api/relay/rooms/";
const ATTACHMENT_ROUTE_SEGMENT = "attachments";
const MCP_PATH = "/mcp";
const MCP_PATH_SLASH = "/mcp/";
const INTERNAL_HOSTNAME = "mailbox.internal";
const INTERNAL_CHECK_PATH = "/internal/check";
const INTERNAL_SYNC_PATH = "/internal/sync";
const INTERNAL_PUSH_PATH = "/internal/push";
const INTERNAL_SEED_PATH = "/internal/seed";
const INTERNAL_KEYRING_GET_PATH = "/internal/keyring/get";
const INTERNAL_KEYRING_PUT_PATH = "/internal/keyring/put";
const INTERNAL_ATTACHMENTS_PREFIX = "/internal/attachments/";
const AUTH_HEADER_NAME = "x-waybook-auth";
const UPGRADE_HEADER = "upgrade";
const UPGRADE_WEBSOCKET = "websocket";
const JSON_CONTENT_TYPE = "application/json";
const OCTET_STREAM_CONTENT_TYPE = "application/octet-stream";
const ERROR_CODE_BAD_FRAME = "BAD_FRAME";
const ERROR_CODE_INVALID_PAYLOAD = "INVALID_PAYLOAD";
const ERROR_CODE_PAYLOAD_TOO_LARGE = "PAYLOAD_TOO_LARGE";
const ERROR_CODE_ROUTING = "ROUTING_ERROR";
const META_SNAPSHOT_SEQ = "snapshot_seq";
const META_SNAPSHOT_CIPHERTEXT = "snapshot_ciphertext";
const META_AUTH_HASH = "auth_hash";
const META_OWNER_HASH = "owner_hash";
const META_WRITE_TOKEN_HASH = "write_token_hash";
const META_LAST_ACTIVE_AT = "last_active_at";
const META_ALARM_SCHEDULED_AT = "alarm_scheduled_at";
const META_KEYRING_CIPHERTEXT = "keyring_ciphertext";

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

const CREATE_ATTACHMENTS_TABLE = `CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  size_bytes INTEGER NOT NULL,
  chunk_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
)`;

const CREATE_ATTACHMENT_CHUNKS_TABLE = `CREATE TABLE IF NOT EXISTS attachment_chunks (
  attachment_id TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (attachment_id, chunk_index)
)`;

const COUNT_MESSAGES_SQL = "SELECT COUNT(*) AS total FROM messages";
const SUM_BYTES_SQL = "SELECT COALESCE(SUM(LENGTH(ciphertext)), 0) AS total_bytes FROM messages";
const SUM_BYTES_AFTER_SQL =
  "SELECT COALESCE(SUM(LENGTH(ciphertext)), 0) AS total_bytes FROM messages WHERE seq > ?";
const LAST_SEQ_SQL = "SELECT seq FROM messages ORDER BY seq DESC LIMIT 1";
const INSERT_MESSAGE_SQL =
  "INSERT INTO messages (client_id, ciphertext, created_at) VALUES (?, ?, ?)";
const SELECT_MESSAGES_AFTER_SQL =
  "SELECT seq, client_id, ciphertext, created_at FROM messages WHERE seq > ? ORDER BY seq ASC";
const DELETE_MESSAGES_THROUGH_SQL = "DELETE FROM messages WHERE seq <= ?";
const CLEAR_MESSAGES_SQL = "DELETE FROM messages";
const CLEAR_META_SQL = "DELETE FROM meta";
const CLEAR_ATTACHMENT_CHUNKS_SQL = "DELETE FROM attachment_chunks";
const CLEAR_ATTACHMENTS_SQL = "DELETE FROM attachments";
const SELECT_META_SQL = "SELECT value FROM meta WHERE key = ?";
const UPSERT_META_SQL =
  "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
const SELECT_ATTACHMENT_META_SQL = "SELECT size_bytes, chunk_count FROM attachments WHERE id = ?";
const COUNT_AND_SUM_ATTACHMENTS_SQL =
  "SELECT COUNT(*) AS total, COALESCE(SUM(size_bytes), 0) AS total_bytes FROM attachments";
const UPSERT_ATTACHMENT_SQL =
  "INSERT INTO attachments (id, size_bytes, chunk_count, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET size_bytes = excluded.size_bytes, chunk_count = excluded.chunk_count, created_at = excluded.created_at";
const INSERT_ATTACHMENT_CHUNK_SQL =
  "INSERT INTO attachment_chunks (attachment_id, chunk_index, data) VALUES (?, ?, ?)";
const SELECT_ATTACHMENT_CHUNKS_SQL =
  "SELECT chunk_index, data FROM attachment_chunks WHERE attachment_id = ? ORDER BY chunk_index ASC";
const DELETE_ATTACHMENT_CHUNKS_SQL = "DELETE FROM attachment_chunks WHERE attachment_id = ?";
const DELETE_ATTACHMENT_SQL = "DELETE FROM attachments WHERE id = ?";

const textEncoder = new TextEncoder();

// Result of a mailbox catch-up query, matching the sync server frame payload.
export interface MailboxSyncResult {
  latestSeq: number;
  snapshot?: { seq: number; ciphertext: string };
  items: RelayMessageItem[];
}

// Per-socket state persisted across DO hibernation when serializeAttachment exists.
interface SocketAttachment {
  synced: boolean;
  clientId?: string;
  authed?: boolean;
  role?: SyncRole;
}

interface RateWindow {
  windowStart: number;
  count: number;
}

// In-memory protocol error thrown by the blind mailbox core.
class MailboxError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MailboxError";
    this.code = code;
  }
}

// Hashes a room auth token to unpadded base64url SHA-256 without Node built-ins.
export async function hashAuthToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(token));
  const bytes = new Uint8Array(digest);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// Constant-time string comparison for SHA-256 digests.
function timingSafeEqualString(left: string, right: string): boolean {
  const leftBytes = textEncoder.encode(left);
  const rightBytes = textEncoder.encode(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let diff = leftBytes.length ^ rightBytes.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }

  return diff === 0;
}

// Checks for a non-negative safe integer.
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Checks for a finite non-negative timestamp within the safe integer range.
function isValidTimestamp(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_TIMESTAMP_MS
  );
}

// Checks a client identifier with the shared protocol pattern.
function isValidClientId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_ID_PATTERN.test(value);
}

// Checks an attachment identifier with the strict URL-safe pattern.
function isValidAttachmentId(value: unknown): value is string {
  return typeof value === "string" && ATTACHMENT_ID_PATTERN.test(value);
}

// Normalizes a BLOB column returned by Cloudflare DO SQLite or node:sqlite to Uint8Array.
function blobToBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) {
    return value;
  }

  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }

  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }

  return null;
}

// Checks a non-empty ciphertext string within the wire size budget.
function isValidCiphertext(value: unknown, maxChars: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maxChars;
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

// Fixed-window rate limiter helper.
function consumeRateSlot(window: RateWindow, limit: number, nowMs: number): boolean {
  if (nowMs - window.windowStart >= RATE_LIMIT_WINDOW_MS) {
    window.windowStart = nowMs;
    window.count = 1;
    return true;
  }

  if (window.count >= limit) {
    return false;
  }

  window.count += 1;
  return true;
}

// Pure mailbox engine over the Durable Object SQLite interface.
export class BlindMailboxCore {
  static readonly MAX_MESSAGES_PER_ROOM = MAX_MESSAGES_PER_ROOM;
  static readonly MAX_SNAPSHOT_CHARS = MAX_SNAPSHOT_CHARS;
  static readonly MAX_ROOM_BYTES = MAX_ROOM_BYTES;

  readonly #sql: SqlLike;

  constructor(sql: SqlLike) {
    this.#sql = sql;
    this.#sql.exec(CREATE_MESSAGES_TABLE);
    this.#sql.exec(CREATE_META_TABLE);
    this.#sql.exec(CREATE_ATTACHMENTS_TABLE);
    this.#sql.exec(CREATE_ATTACHMENT_CHUNKS_TABLE);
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
  append(clientId: string, ciphertext: string, nowMs: number): RelayMessageItem {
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
      throw new MailboxError(ERROR_CODE_INVALID_PAYLOAD, "createdAt must be a valid timestamp");
    }

    const count = this.#messageCount();
    if (count >= MAX_MESSAGES_PER_ROOM) {
      throw new MailboxError(
        RELAY_ERROR_MAILBOX_FULL,
        `mailbox holds ${MAX_MESSAGES_PER_ROOM} messages; compact before appending`,
      );
    }

    const currentBytes = this.totalCiphertextBytes();
    if (currentBytes + ciphertext.length > MAX_ROOM_BYTES) {
      throw new MailboxError(
        RELAY_ERROR_MAILBOX_FULL,
        `mailbox byte limit (${MAX_ROOM_BYTES}) reached; compact before appending`,
      );
    }

    this.#sql.exec(INSERT_MESSAGE_SQL, clientId, ciphertext, nowMs);
    this.touchActivity(nowMs);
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

    const remainingBytes = this.#messageBytesAfter(snapshotSeq);
    if (remainingBytes + ciphertext.length > MAX_ROOM_BYTES) {
      return false;
    }

    this.#writeSnapshot(snapshotSeq, ciphertext);
    this.#sql.exec(DELETE_MESSAGES_THROUGH_SQL, snapshotSeq);
    this.touchActivity(Date.now());
    return true;
  }

  // Returns total stored ciphertext length across messages and any snapshot.
  totalCiphertextBytes(): number {
    const rows = this.#sql.exec(SUM_BYTES_SQL).toArray();
    const messageBytes = rows[0] === undefined ? 0 : rowNumber(rows[0], "total_bytes");
    const snapshot = this.#readSnapshot();
    return messageBytes + (snapshot?.ciphertext.length ?? 0);
  }

  // Reads the stored SHA-256 auth token digest, or undefined for unclaimed rooms.
  getAuthHash(): string | undefined {
    return this.#readMeta(META_AUTH_HASH);
  }

  // Claims an unclaimed room by storing its auth token hash. Returns true if set.
  setAuthHashIfUnset(hash: string): boolean {
    if (this.getAuthHash() !== undefined) {
      return false;
    }

    this.#sql.exec(UPSERT_META_SQL, META_AUTH_HASH, hash);
    return true;
  }

  // Verifies a candidate hash against the stored auth hash in constant time.
  verifyAuthHash(candidateHash: string): boolean {
    const stored = this.getAuthHash();
    if (stored === undefined) {
      return false;
    }

    return timingSafeEqualString(stored, candidateHash);
  }

  // Reads the stored SHA-256 owner token digest, or undefined for rooms without an owner bound.
  getOwnerHash(): string | undefined {
    return this.#readMeta(META_OWNER_HASH);
  }

  // Binds an owner token hash immutably on brand-new room creation. Returns true if set.
  setOwnerHashIfUnset(hash: string): boolean {
    if (this.getOwnerHash() !== undefined) {
      return false;
    }

    this.#sql.exec(UPSERT_META_SQL, META_OWNER_HASH, hash);
    return true;
  }

  // Verifies a candidate hash against the stored owner hash in constant time.
  verifyOwnerHash(candidateHash: string): boolean {
    const stored = this.getOwnerHash();
    if (stored === undefined) {
      return false;
    }

    return timingSafeEqualString(stored, candidateHash);
  }

  // Reads the stored SHA-256 write token digest, or undefined for legacy rooms without read-only enforcement.
  getWriteTokenHash(): string | undefined {
    return this.#readMeta(META_WRITE_TOKEN_HASH);
  }

  // Binds a write token hash immutably on brand-new room creation. Returns true if set.
  setWriteTokenHashIfUnset(hash: string): boolean {
    if (this.getWriteTokenHash() !== undefined) {
      return false;
    }

    this.#sql.exec(UPSERT_META_SQL, META_WRITE_TOKEN_HASH, hash);
    return true;
  }

  // Verifies a candidate hash against the stored write token hash in constant time.
  verifyWriteTokenHash(candidateHash: string): boolean {
    const stored = this.getWriteTokenHash();
    if (stored === undefined) {
      return false;
    }

    return timingSafeEqualString(stored, candidateHash);
  }

  // Records last room activity timestamp for inactivity TTL cleanup.
  touchActivity(nowMs: number): void {
    if (!isValidTimestamp(nowMs)) {
      return;
    }

    this.#sql.exec(UPSERT_META_SQL, META_LAST_ACTIVE_AT, String(nowMs));
  }

  // Reads the last room activity timestamp, or undefined if none recorded.
  getLastActiveAt(): number | undefined {
    const raw = this.#readMeta(META_LAST_ACTIVE_AT);
    if (raw === undefined) {
      return undefined;
    }

    const parsed = Number(raw);
    return isValidTimestamp(parsed) ? parsed : undefined;
  }

  // Reads the last alarm timestamp recorded in meta.
  getAlarmScheduledAt(): number | undefined {
    const raw = this.#readMeta(META_ALARM_SCHEDULED_AT);
    if (raw === undefined) {
      return undefined;
    }

    const parsed = Number(raw);
    return isValidTimestamp(parsed) ? parsed : undefined;
  }

  // Records when the inactivity alarm was last scheduled.
  setAlarmScheduledAt(timestampMs: number): void {
    this.#sql.exec(UPSERT_META_SQL, META_ALARM_SCHEDULED_AT, String(timestampMs));
  }

  // Reads the opaque encrypted keyring blob stored in a namespaced keyring DO.
  getKeyringCiphertext(): string | null {
    return this.#readMeta(META_KEYRING_CIPHERTEXT) ?? null;
  }

  // Stores an opaque encrypted keyring blob after validating wire bounds.
  setKeyringCiphertext(ciphertext: string, nowMs: number): void {
    if (!isValidCiphertext(ciphertext, MAX_CIPHERTEXT_CHARS)) {
      throw new MailboxError(
        ERROR_CODE_INVALID_PAYLOAD,
        `ciphertext must be 1-${MAX_CIPHERTEXT_CHARS} characters`,
      );
    }
    this.#sql.exec(UPSERT_META_SQL, META_KEYRING_CIPHERTEXT, ciphertext);
    this.touchActivity(nowMs);
  }

  // Stores an encrypted binary attachment in 1 MiB SQLite chunks with room quota enforcement.
  putAttachment(
    id: string,
    ciphertext: Uint8Array,
    nowMs: number,
  ): { id: string; sizeBytes: number; createdAt: number } {
    if (!isValidAttachmentId(id)) {
      throw new MailboxError(
        ERROR_CODE_INVALID_PAYLOAD,
        "attachmentId must match the 1-128 character URL-safe pattern",
      );
    }

    if (ciphertext.byteLength <= 0) {
      throw new MailboxError(ERROR_CODE_INVALID_PAYLOAD, "attachment ciphertext must not be empty");
    }

    if (ciphertext.byteLength > MAX_ATTACHMENT_CIPHERTEXT_BYTES) {
      throw new MailboxError(
        ERROR_CODE_PAYLOAD_TOO_LARGE,
        `attachment ciphertext exceeds ${MAX_ATTACHMENT_CIPHERTEXT_BYTES} bytes`,
      );
    }

    if (!isValidTimestamp(nowMs)) {
      throw new MailboxError(ERROR_CODE_INVALID_PAYLOAD, "createdAt must be a valid timestamp");
    }

    const existingRows = this.#sql.exec(SELECT_ATTACHMENT_META_SQL, id).toArray();
    const existingRow = existingRows[0];
    const hasExisting = existingRow !== undefined;
    const existingSize = hasExisting ? rowNumber(existingRow, "size_bytes") : 0;

    const totalsRows = this.#sql.exec(COUNT_AND_SUM_ATTACHMENTS_SQL).toArray();
    const totalsRow = totalsRows[0];
    const currentCount = totalsRow === undefined ? 0 : rowNumber(totalsRow, "total");
    const currentBytes = totalsRow === undefined ? 0 : rowNumber(totalsRow, "total_bytes");

    const nextCount = currentCount + (hasExisting ? 0 : 1);
    if (nextCount > MAX_ATTACHMENTS_PER_ROOM) {
      throw new MailboxError(
        RELAY_ERROR_MAILBOX_FULL,
        `room holds ${MAX_ATTACHMENTS_PER_ROOM} attachments; delete one before uploading`,
      );
    }

    const nextTotalBytes = currentBytes - existingSize + ciphertext.byteLength;
    if (nextTotalBytes > MAX_ROOM_ATTACHMENT_BYTES) {
      throw new MailboxError(
        RELAY_ERROR_MAILBOX_FULL,
        `room attachment byte limit (${MAX_ROOM_ATTACHMENT_BYTES}) reached`,
      );
    }

    if (hasExisting) {
      this.#sql.exec(DELETE_ATTACHMENT_CHUNKS_SQL, id);
    }

    const chunkCount = Math.ceil(ciphertext.byteLength / ATTACHMENT_CHUNK_BYTES);
    for (let index = 0; index < chunkCount; index += 1) {
      const start = index * ATTACHMENT_CHUNK_BYTES;
      const end = Math.min(start + ATTACHMENT_CHUNK_BYTES, ciphertext.byteLength);
      // Slice into a dedicated ArrayBuffer per chunk so SQLite drivers never serialize the full input buffer.
      this.#sql.exec(INSERT_ATTACHMENT_CHUNK_SQL, id, index, ciphertext.slice(start, end));
    }

    this.#sql.exec(UPSERT_ATTACHMENT_SQL, id, ciphertext.byteLength, chunkCount, nowMs);
    this.touchActivity(nowMs);
    return { id, sizeBytes: ciphertext.byteLength, createdAt: nowMs };
  }

  // Reassembles an encrypted binary attachment from ordered 1 MiB SQLite chunks.
  getAttachment(id: string): Uint8Array<ArrayBuffer> | null {
    if (!isValidAttachmentId(id)) {
      return null;
    }

    const metaRows = this.#sql.exec(SELECT_ATTACHMENT_META_SQL, id).toArray();
    const metaRow = metaRows[0];
    if (metaRow === undefined) {
      return null;
    }

    const expectedSize = rowNumber(metaRow, "size_bytes");
    const expectedChunks = rowNumber(metaRow, "chunk_count");
    if (expectedSize <= 0 || expectedChunks <= 0) {
      return null;
    }

    const chunkRows = this.#sql.exec(SELECT_ATTACHMENT_CHUNKS_SQL, id).toArray();
    if (chunkRows.length !== expectedChunks) {
      return null;
    }

    const merged = new Uint8Array(expectedSize);
    let offset = 0;
    for (let index = 0; index < chunkRows.length; index += 1) {
      const chunkRow = chunkRows[index];
      const chunk = blobToBytes(chunkRow.data);
      if (chunk === null || offset + chunk.byteLength > expectedSize) {
        return null;
      }

      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }

    if (offset !== expectedSize) {
      return null;
    }

    return merged;
  }

  // Deletes an encrypted binary attachment and all of its SQLite chunks.
  deleteAttachment(id: string): boolean {
    if (!isValidAttachmentId(id)) {
      return false;
    }

    const metaRows = this.#sql.exec(SELECT_ATTACHMENT_META_SQL, id).toArray();
    if (metaRows.length === 0) {
      return false;
    }

    this.#sql.exec(DELETE_ATTACHMENT_CHUNKS_SQL, id);
    this.#sql.exec(DELETE_ATTACHMENT_SQL, id);
    this.touchActivity(Date.now());
    return true;
  }

  // Wipes all messages, metadata, and attachments for this room (used by revoke and TTL expiry).
  wipe(): void {
    this.#sql.exec(CLEAR_MESSAGES_SQL);
    this.#sql.exec(CLEAR_META_SQL);
    this.#sql.exec(CLEAR_ATTACHMENT_CHUNKS_SQL);
    this.#sql.exec(CLEAR_ATTACHMENTS_SQL);
  }

  // Counts stored messages to enforce the per-room quota.
  #messageCount(): number {
    const rows = this.#sql.exec(COUNT_MESSAGES_SQL).toArray();
    const first = rows[0];
    return first === undefined ? 0 : rowNumber(first, "total");
  }

  // Sums ciphertext bytes for messages strictly above the given sequence.
  #messageBytesAfter(seq: number): number {
    const rows = this.#sql.exec(SUM_BYTES_AFTER_SQL, seq).toArray();
    const first = rows[0];
    return first === undefined ? 0 : rowNumber(first, "total_bytes");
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

  // Reads one string entry from the meta table.
  #readMeta(key: string): string | undefined {
    const rows = this.#sql.exec(SELECT_META_SQL, key).toArray();
    const first = rows[0];
    if (first === undefined) {
      return undefined;
    }

    const value = rowString(first, "value");
    return value.length > 0 ? value : undefined;
  }

  // Reads the stored snapshot pair, returning undefined when absent or corrupt.
  #readSnapshot(): { seq: number; ciphertext: string } | undefined {
    const rawSeq = this.#readMeta(META_SNAPSHOT_SEQ);
    const ciphertext = this.#readMeta(META_SNAPSHOT_CIPHERTEXT);

    if (rawSeq === undefined || ciphertext === undefined) {
      return undefined;
    }

    const parsedSeq = Number(rawSeq);
    if (!isNonNegativeInteger(parsedSeq) || !isValidCiphertext(ciphertext, MAX_SNAPSHOT_CHARS)) {
      return undefined;
    }

    return { seq: parsedSeq, ciphertext };
  }

  // Stores both snapshot metadata rows.
  #writeSnapshot(snapshotSeq: number, ciphertext: string): void {
    this.#sql.exec(UPSERT_META_SQL, META_SNAPSHOT_SEQ, String(snapshotSeq));
    this.#sql.exec(UPSERT_META_SQL, META_SNAPSHOT_CIPHERTEXT, ciphertext);
  }
}

// Minimal Cloudflare Durable Object bindings used by strict local typechecking.
interface DurableObjectStorageLike {
  sql: SqlLike;
  setAlarm?(scheduledTime: number): Promise<void>;
  deleteAlarm?(): Promise<void>;
  deleteAll?(): Promise<void>;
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

interface HibernatableSocketLike {
  serializeAttachment?(value: unknown): void;
  deserializeAttachment?(): unknown;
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
export interface RelayEnv extends LocationEnv {
  TRIP_MAILBOX: DurableObjectNamespaceLike;
  ASSETS: AssetsBindingLike;
  MCP_TOKEN_SECRET?: string;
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
  const candidate = (globalThis as unknown as { WebSocketPair?: WebSocketPairConstructor })
    .WebSocketPair;
  if (candidate === undefined) {
    throw new MailboxError(ERROR_CODE_ROUTING, "WebSocketPair is unavailable in this runtime");
  }

  return candidate;
}

// Builds a JSON response with minimal safe headers.
function jsonResponse(payload: unknown, status = HTTP_OK): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": JSON_CONTENT_TYPE,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

// CORS headers for cross-origin encrypted attachment fetches.
function attachmentCorsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
  };
}

// Builds a JSON response including CORS headers for attachment endpoints.
function attachmentJsonResponse(payload: unknown, status = HTTP_OK): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": JSON_CONTENT_TYPE,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      ...attachmentCorsHeaders(),
    },
  });
}

// Extracts the Bearer token from an Authorization header value.
function extractBearerToken(headerValue: string | null): string | null {
  if (headerValue === null) {
    return null;
  }

  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match === null ? null : match[1];
}

// Reads a request body while enforcing a strict upper byte limit before buffering unboundedly.
async function readBoundedBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; tooLarge: boolean }> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      return { ok: false, tooLarge: true };
    }
  }

  if (request.body === null) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      if (value === undefined) {
        continue;
      }

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, tooLarge: true };
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes: merged };
}

// Clones a static-asset response with CSP and hardening headers.
export function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("content-security-policy", CSP_HEADER_VALUE);
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-frame-options", "DENY");
  headers.set("permissions-policy", "camera=(), microphone=(), geolocation=()");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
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

// Hibernatable WebSocket Durable Object for one blind room mailbox.
export class TripMailbox {
  readonly #ctx: DurableObjectStateLike;
  readonly #core: BlindMailboxCore;
  readonly #fallbackAttachments = new WeakMap<WebSocket, SocketAttachment>();
  readonly #socketRates = new WeakMap<WebSocket, RateWindow>();
  readonly #ephemeralRates = new WeakMap<WebSocket, RateWindow>();
  readonly #roomWriteRate: RateWindow = { windowStart: 0, count: 0 };

  constructor(ctx: DurableObjectStateLike, env: RelayEnv) {
    void env;
    this.#ctx = ctx;
    this.#core = new BlindMailboxCore(ctx.storage.sql);

    // Answer heartbeats without waking a hibernated mailbox, which would be
    // billed. Other runtimes fall back to the ping case in webSocketMessage.
    const Pair = (
      globalThis as unknown as {
        WebSocketRequestResponsePair?: new (request: string, response: string) => unknown;
      }
    ).WebSocketRequestResponsePair;
    if (Pair !== undefined) {
      ctx.setWebSocketAutoResponse?.(
        new Pair(JSON.stringify({ type: "ping" }), JSON.stringify({ type: "pong" })),
      );
    }
  }

  // Upgrades HTTP requests to hibernatable WebSockets and enforces connection caps.
  // Internal mailbox.internal routes serve the stateless remote MCP worker and attachment vault.
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === INTERNAL_HOSTNAME) {
      if (url.pathname.startsWith(INTERNAL_ATTACHMENTS_PREFIX)) {
        return this.#handleInternalAttachmentRequest(request, url);
      }

      return this.#handleInternalRequest(request, url);
    }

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

    if (this.#openConnectionCount() >= MAX_CONNECTIONS_PER_ROOM) {
      return jsonResponse(
        errorFrame(
          RELAY_ERROR_ROOM_FULL,
          `Room reached maximum of ${MAX_CONNECTIONS_PER_ROOM} concurrent connections`,
        ),
        HTTP_TOO_MANY_REQUESTS,
      );
    }

    const Pair = getWebSocketPairConstructor();
    const pair = new Pair();
    const client = pair[0];
    const server = pair[1];

    this.#ctx.acceptWebSocket(server);
    this.#writeAttachment(server, { synced: false });
    return new Response(null, {
      status: 101,
      webSocket: client,
    } as ResponseInitWithSocket);
  }

  // Wipes room data after 30 days of inactivity, or reschedules if still active.
  async alarm(): Promise<void> {
    const now = Date.now();
    const lastActive = this.#core.getLastActiveAt();
    if (lastActive !== undefined && now - lastActive < INACTIVITY_TTL_MS) {
      await this.#ctx.storage.setAlarm?.(lastActive + INACTIVITY_TTL_MS);
      this.#core.setAlarmScheduledAt(now);
      return;
    }

    this.#core.wipe();
    await this.#ctx.storage.deleteAll?.();
  }

  // Handles one decoded client frame without inspecting ciphertext contents.
  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") {
      if (!this.#consumeSocketRate(socket)) {
        this.#sendError(socket, RELAY_ERROR_RATE_LIMITED, "Too many frames sent; please slow down");
        return;
      }
      this.#sendError(socket, ERROR_CODE_BAD_FRAME, "Binary frames are not supported");
      return;
    }

    const frame = parseClientFrame(message);
    if (frame === null) {
      if (!this.#consumeSocketRate(socket)) {
        this.#sendError(socket, RELAY_ERROR_RATE_LIMITED, "Too many frames sent; please slow down");
        return;
      }
      this.#sendError(socket, ERROR_CODE_BAD_FRAME, "Malformed or unsupported frame");
      return;
    }

    if (frame.type === "ephemeral") {
      if (!this.#consumeEphemeralRate(socket)) {
        return;
      }
      // Ephemeral presence fan-out: zero SQLite writes, zero seq, zero ack.
      // Allowed for both editors and viewers once synced.
      this.#broadcast(
        { type: "ephemeral", clientId: frame.clientId, ciphertext: frame.ciphertext },
        socket,
        true,
      );
      return;
    }

    if (!this.#consumeSocketRate(socket)) {
      this.#sendError(socket, RELAY_ERROR_RATE_LIMITED, "Too many frames sent; please slow down");
      return;
    }

    switch (frame.type) {
      case "hello":
        await this.#handleHello(socket, frame);
        return;
      case "push":
        await this.#handlePush(socket, frame);
        return;
      case "compact":
        await this.#handleCompact(socket, frame);
        return;
      case "revoke":
        await this.#handleRevoke(socket, frame);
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

  // Handles internal-only DO endpoints called by the remote MCP and OAuth handlers.
  async #handleInternalRequest(request: Request, url: URL): Promise<Response> {
    if (request.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, HTTP_METHOD_NOT_ALLOWED);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "invalid_json" }, HTTP_BAD_REQUEST);
    }

    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return jsonResponse({ error: "invalid_payload" }, HTTP_BAD_REQUEST);
    }

    const record = body as Record<string, unknown>;
    const authToken = typeof record.authToken === "string" ? record.authToken : undefined;

    if (url.pathname === INTERNAL_SEED_PATH) {
      if (this.#core.getAuthHash() !== undefined) {
        return jsonResponse({ error: "already_claimed" }, HTTP_CONFLICT);
      }
      if (authToken === undefined || authToken.length === 0) {
        return jsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
      }
      const clientId = typeof record.clientId === "string" ? record.clientId : "";
      const ciphertext = typeof record.ciphertext === "string" ? record.ciphertext : "";
      const ownerToken = typeof record.ownerToken === "string" ? record.ownerToken : undefined;

      const authDigest = await hashAuthToken(authToken);
      this.#core.setAuthHashIfUnset(authDigest);
      if (ownerToken !== undefined && ownerToken.length > 0) {
        const ownerDigest = await hashAuthToken(ownerToken);
        this.#core.setOwnerHashIfUnset(ownerDigest);
      }

      let item: RelayMessageItem;
      try {
        item = this.#core.append(clientId, ciphertext, Date.now());
      } catch (error) {
        this.#core.wipe();
        const message = error instanceof Error ? error.message : "Mailbox seed failed";
        return jsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD, message }, HTTP_BAD_REQUEST);
      }

      await this.#recordActivity();
      return jsonResponse({ item }, HTTP_OK);
    }

    if (url.pathname === INTERNAL_KEYRING_PUT_PATH) {
      if (authToken === undefined || authToken.length === 0) {
        return jsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
      }
      const authorized = await this.#authorizeFrame(authToken, { allowClaim: true });
      if (!authorized) {
        return jsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
      }
      const ciphertext = typeof record.ciphertext === "string" ? record.ciphertext : "";
      try {
        this.#core.setKeyringCiphertext(ciphertext, Date.now());
      } catch (error) {
        const message = error instanceof Error ? error.message : "Invalid keyring payload";
        return jsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD, message }, HTTP_BAD_REQUEST);
      }
      await this.#recordActivity();
      return jsonResponse({ ok: true }, HTTP_OK);
    }

    const authorized = await this.#authorizeFrame(authToken, {
      allowClaim: false,
      requireTokenEvenIfUnclaimed: true,
    });
    if (!authorized) {
      return jsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
    }

    if (url.pathname === INTERNAL_KEYRING_GET_PATH) {
      await this.#recordActivity();
      return jsonResponse({ ciphertext: this.#core.getKeyringCiphertext() }, HTTP_OK);
    }

    if (url.pathname === INTERNAL_CHECK_PATH) {
      return jsonResponse({ ok: true, claimed: true }, HTTP_OK);
    }

    if (url.pathname === INTERNAL_SYNC_PATH) {
      const rawLastSeq = record.lastSeq;
      if (rawLastSeq !== undefined && !isNonNegativeInteger(rawLastSeq)) {
        return jsonResponse({ error: "invalid_last_seq" }, HTTP_BAD_REQUEST);
      }
      return jsonResponse(this.#core.readSync(rawLastSeq ?? 0), HTTP_OK);
    }

    if (url.pathname === INTERNAL_PUSH_PATH) {
      if (!consumeRateSlot(this.#roomWriteRate, RATE_LIMIT_ROOM_MAX_WRITES, Date.now())) {
        return jsonResponse(
          { error: RELAY_ERROR_RATE_LIMITED, message: "Room write rate limit exceeded" },
          HTTP_TOO_MANY_REQUESTS,
        );
      }

      const clientId = typeof record.clientId === "string" ? record.clientId : "";
      const ciphertext = typeof record.ciphertext === "string" ? record.ciphertext : "";
      let item: RelayMessageItem;
      try {
        item = this.#core.append(clientId, ciphertext, Date.now());
      } catch (error) {
        if (error instanceof MailboxError && error.code === RELAY_ERROR_MAILBOX_FULL) {
          return jsonResponse(
            { error: error.code, message: error.message },
            HTTP_TOO_MANY_REQUESTS,
          );
        }
        const message = error instanceof Error ? error.message : "Mailbox append failed";
        return jsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD, message }, HTTP_BAD_REQUEST);
      }

      await this.#recordActivity();
      this.#broadcast({ type: "event", item }, undefined, true);
      return jsonResponse({ item }, HTTP_OK);
    }

    return jsonResponse({ error: "not_found" }, HTTP_NOT_FOUND);
  }

  // Handles internal-only blind binary attachment GET/PUT/DELETE routes on the DO.
  async #handleInternalAttachmentRequest(request: Request, url: URL): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: HTTP_NO_CONTENT, headers: attachmentCorsHeaders() });
    }

    const authToken = request.headers.get(AUTH_HEADER_NAME) ?? undefined;
    const authorized = await this.#authorizeFrame(authToken, {
      allowClaim: false,
      requireTokenEvenIfUnclaimed: true,
    });
    if (!authorized) {
      return attachmentJsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
    }

    const encodedId = url.pathname.slice(INTERNAL_ATTACHMENTS_PREFIX.length);
    if (encodedId.length === 0 || encodedId.includes("/")) {
      return attachmentJsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD }, HTTP_BAD_REQUEST);
    }

    let attachmentId: string;
    try {
      attachmentId = decodeURIComponent(encodedId);
    } catch {
      return attachmentJsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD }, HTTP_BAD_REQUEST);
    }

    if (!isValidAttachmentId(attachmentId)) {
      return attachmentJsonResponse({ error: ERROR_CODE_INVALID_PAYLOAD }, HTTP_BAD_REQUEST);
    }

    if (request.method === "PUT") {
      if (!consumeRateSlot(this.#roomWriteRate, RATE_LIMIT_ROOM_MAX_WRITES, Date.now())) {
        return attachmentJsonResponse(
          { error: RELAY_ERROR_RATE_LIMITED, message: "Room write rate limit exceeded" },
          HTTP_TOO_MANY_REQUESTS,
        );
      }

      const bounded = await readBoundedBody(request, MAX_ATTACHMENT_CIPHERTEXT_BYTES);
      if (!bounded.ok) {
        return attachmentJsonResponse(
          {
            error: ERROR_CODE_PAYLOAD_TOO_LARGE,
            message: `attachment ciphertext exceeds ${MAX_ATTACHMENT_CIPHERTEXT_BYTES} bytes`,
          },
          HTTP_PAYLOAD_TOO_LARGE,
        );
      }

      let stored: { id: string; sizeBytes: number; createdAt: number };
      try {
        stored = this.#core.putAttachment(attachmentId, bounded.bytes, Date.now());
      } catch (error) {
        if (error instanceof MailboxError && error.code === ERROR_CODE_PAYLOAD_TOO_LARGE) {
          return attachmentJsonResponse(
            { error: error.code, message: error.message },
            HTTP_PAYLOAD_TOO_LARGE,
          );
        }
        if (error instanceof MailboxError && error.code === RELAY_ERROR_MAILBOX_FULL) {
          return attachmentJsonResponse(
            { error: error.code, message: error.message },
            HTTP_TOO_MANY_REQUESTS,
          );
        }
        const message = error instanceof Error ? error.message : "Attachment upload failed";
        return attachmentJsonResponse(
          { error: ERROR_CODE_INVALID_PAYLOAD, message },
          HTTP_BAD_REQUEST,
        );
      }

      await this.#recordActivity();
      return attachmentJsonResponse(
        { ok: true, id: stored.id, sizeBytes: stored.sizeBytes },
        HTTP_OK,
      );
    }

    if (request.method === "GET") {
      const bytes = this.#core.getAttachment(attachmentId);
      if (bytes === null) {
        return attachmentJsonResponse({ error: "not_found" }, HTTP_NOT_FOUND);
      }

      return new Response(bytes, {
        status: HTTP_OK,
        headers: {
          "content-type": OCTET_STREAM_CONTENT_TYPE,
          "cache-control": "private, max-age=31536000, immutable",
          "x-content-type-options": "nosniff",
          ...attachmentCorsHeaders(),
        },
      });
    }

    if (request.method === "DELETE") {
      const deleted = this.#core.deleteAttachment(attachmentId);
      await this.#recordActivity();
      return attachmentJsonResponse({ ok: true, deleted }, HTTP_OK);
    }

    return attachmentJsonResponse({ error: "method_not_allowed" }, HTTP_METHOD_NOT_ALLOWED);
  }

  // Verifies room auth for hello/push/compact. Unclaimed rooms remain open to legacy clients
  // until an authToken claims the room; once claimed, matching authToken is required.
  async #authorizeFrame(
    authToken: string | undefined,
    options: { allowClaim: boolean; requireTokenEvenIfUnclaimed?: boolean },
  ): Promise<boolean> {
    const existingHash = this.#core.getAuthHash();
    if (existingHash === undefined) {
      if (options.requireTokenEvenIfUnclaimed === true) {
        return false;
      }

      if (authToken !== undefined && options.allowClaim) {
        const digest = await hashAuthToken(authToken);
        this.#core.setAuthHashIfUnset(digest);
      }

      return true;
    }

    if (authToken === undefined) {
      return false;
    }

    const digest = await hashAuthToken(authToken);
    return this.#core.verifyAuthHash(digest);
  }

  // Sends sync state for hello, marks the socket synced, then announces presence.
  async #handleHello(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "hello" }>,
  ): Promise<void> {
    const isUnclaimedRoom =
      this.#core.getAuthHash() === undefined &&
      this.#core.getOwnerHash() === undefined &&
      this.#core.getWriteTokenHash() === undefined;
    const authorized = await this.#authorizeFrame(frame.authToken, {
      allowClaim: true,
    });
    if (!authorized) {
      this.#sendError(socket, RELAY_ERROR_UNAUTHORIZED, "Invalid or missing room auth token");
      return;
    }

    if (isUnclaimedRoom && frame.authToken !== undefined && frame.ownerToken !== undefined) {
      const ownerDigest = await hashAuthToken(frame.ownerToken);
      this.#core.setOwnerHashIfUnset(ownerDigest);
    }

    if (isUnclaimedRoom && frame.writeTokenHash !== undefined) {
      this.#core.setWriteTokenHashIfUnset(frame.writeTokenHash);
    }

    const storedWriteHash = this.#core.getWriteTokenHash();
    let role: SyncRole;
    if (storedWriteHash === undefined) {
      // Legacy rooms without write_token_hash remain editable for backwards compatibility.
      role = "editor";
    } else if (
      frame.writeToken !== undefined &&
      this.#core.verifyWriteTokenHash(await hashAuthToken(frame.writeToken))
    ) {
      role = "editor";
    } else {
      role = "viewer";
    }

    const result = this.#core.readSync(frame.lastSeq);
    const peerCount = this.#peerCount();
    const syncFrame: ServerFrame = {
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: result.latestSeq,
      ...(result.snapshot === undefined ? {} : { snapshot: result.snapshot }),
      items: result.items,
      peerCount,
      role,
    };

    this.#sendFrame(socket, syncFrame);
    this.#writeAttachment(socket, {
      synced: true,
      clientId: frame.clientId,
      authed: frame.authToken !== undefined,
      role,
    });
    await this.#recordActivity();
    this.#broadcastPeerCount();
  }

  // Appends ciphertext, acks the sender, and fans the item out to synced peers.
  async #handlePush(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "push" }>,
  ): Promise<void> {
    const attachment = this.#readAttachment(socket);
    const hasWriteToken = this.#core.getWriteTokenHash() !== undefined;
    if (attachment.role === "viewer" || (hasWriteToken && attachment.role !== "editor")) {
      this.#sendError(socket, RELAY_ERROR_FORBIDDEN, "Read-only session cannot push edits");
      return;
    }

    if (!consumeRateSlot(this.#roomWriteRate, RATE_LIMIT_ROOM_MAX_WRITES, Date.now())) {
      this.#sendError(socket, RELAY_ERROR_RATE_LIMITED, "Room write rate limit exceeded");
      return;
    }

    const authorized = await this.#authorizeFrame(frame.authToken, {
      allowClaim: true,
    });
    if (!authorized) {
      this.#sendError(socket, RELAY_ERROR_UNAUTHORIZED, "Invalid or missing room auth token");
      return;
    }

    let item: RelayMessageItem;
    try {
      item = this.#core.append(frame.clientId, frame.ciphertext, Date.now());
    } catch (error) {
      this.#sendCoreError(socket, error);
      return;
    }

    await this.#recordActivity();
    this.#sendFrame(socket, {
      type: "ack",
      localId: frame.localId,
      seq: item.seq,
      createdAt: item.createdAt,
    });
    // Never fan out events to sockets that have not completed hello/sync.
    this.#broadcast({ type: "event", item }, socket, true);
  }

  // Stores a client-provided snapshot and broadcasts the compacted cursor to synced sockets.
  async #handleCompact(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "compact" }>,
  ): Promise<void> {
    const attachment = this.#readAttachment(socket);
    const hasWriteToken = this.#core.getWriteTokenHash() !== undefined;
    if (attachment.role === "viewer" || (hasWriteToken && attachment.role !== "editor")) {
      this.#sendError(socket, RELAY_ERROR_FORBIDDEN, "Read-only session cannot compact room");
      return;
    }

    if (!consumeRateSlot(this.#roomWriteRate, RATE_LIMIT_ROOM_MAX_WRITES, Date.now())) {
      this.#sendError(socket, RELAY_ERROR_RATE_LIMITED, "Room write rate limit exceeded");
      return;
    }

    const authorized = await this.#authorizeFrame(frame.authToken, {
      allowClaim: false,
    });
    if (!authorized) {
      this.#sendError(socket, RELAY_ERROR_UNAUTHORIZED, "Invalid or missing room auth token");
      return;
    }

    const didCompact = this.#core.compact(frame.snapshotSeq, frame.ciphertext);
    if (!didCompact) {
      this.#sendError(
        socket,
        RELAY_ERROR_COMPACT_REJECTED,
        "Snapshot cursor or ciphertext was rejected",
      );
      return;
    }

    await this.#recordActivity();
    // Never broadcast compacted cursors to sockets that have not completed hello/sync.
    this.#broadcast({ type: "compacted", snapshotSeq: frame.snapshotSeq }, undefined, true);
  }

  // Authenticates revoke (plus ownerToken when bound), wipes all room data,
  // notifies every socket, and closes with 4001.
  async #handleRevoke(
    socket: WebSocket,
    frame: Extract<ClientFrame, { type: "revoke" }>,
  ): Promise<void> {
    const attachment = this.#readAttachment(socket);
    const hasWriteToken = this.#core.getWriteTokenHash() !== undefined;
    if (attachment.role === "viewer" || (hasWriteToken && attachment.role !== "editor")) {
      this.#sendError(socket, RELAY_ERROR_FORBIDDEN, "Read-only session cannot revoke room");
      return;
    }

    const authorized = await this.#authorizeFrame(frame.authToken, {
      allowClaim: false,
      requireTokenEvenIfUnclaimed: true,
    });
    if (!authorized) {
      this.#sendError(socket, RELAY_ERROR_UNAUTHORIZED, "Invalid or missing room auth token");
      return;
    }

    const storedOwnerHash = this.#core.getOwnerHash();
    if (storedOwnerHash !== undefined) {
      if (frame.ownerToken === undefined) {
        this.#sendError(
          socket,
          RELAY_ERROR_UNAUTHORIZED,
          "Only the trip owner can stop sharing for everyone",
        );
        return;
      }

      const ownerDigest = await hashAuthToken(frame.ownerToken);
      if (!this.#core.verifyOwnerHash(ownerDigest)) {
        this.#sendError(
          socket,
          RELAY_ERROR_UNAUTHORIZED,
          "Only the trip owner can stop sharing for everyone",
        );
        return;
      }
    }

    this.#core.wipe();
    await this.#ctx.storage.deleteAlarm?.();
    const sockets = [...this.#ctx.getWebSockets()];
    for (const peer of sockets) {
      this.#sendFrame(peer, { type: "revoked" });
      try {
        peer.close(WS_CLOSE_CODE_REVOKED, WS_CLOSE_REASON_REVOKED);
      } catch {
        // Closing already-closed or minimal mock sockets must not break revocation.
      }
    }
  }

  // Records room activity and throttles inactivity alarm rescheduling to once per hour.
  async #recordActivity(): Promise<void> {
    const now = Date.now();
    this.#core.touchActivity(now);
    if (this.#ctx.storage.setAlarm === undefined) {
      return;
    }

    const lastScheduled = this.#core.getAlarmScheduledAt();
    if (lastScheduled === undefined || now - lastScheduled >= ALARM_RESCHEDULE_INTERVAL_MS) {
      await this.#ctx.storage.setAlarm(now + INACTIVITY_TTL_MS);
      this.#core.setAlarmScheduledAt(now);
    }
  }

  // Checks the per-socket frame rate limit.
  #consumeSocketRate(socket: WebSocket): boolean {
    let window = this.#socketRates.get(socket);
    if (window === undefined) {
      window = { windowStart: 0, count: 0 };
      this.#socketRates.set(socket, window);
    }

    return consumeRateSlot(window, RATE_LIMIT_SOCKET_MAX_FRAMES, Date.now());
  }

  // Checks the generous per-socket ephemeral presence frame rate limit.
  #consumeEphemeralRate(socket: WebSocket): boolean {
    let window = this.#ephemeralRates.get(socket);
    if (window === undefined) {
      window = { windowStart: 0, count: 0 };
      this.#ephemeralRates.set(socket, window);
    }

    return consumeRateSlot(window, RATE_LIMIT_EPHEMERAL_MAX_FRAMES, Date.now());
  }

  // Persists socket handshake attachment across DO hibernation with WeakMap fallback.
  #writeAttachment(socket: WebSocket, attachment: SocketAttachment): void {
    const hibernatable = socket as unknown as HibernatableSocketLike;
    if (typeof hibernatable.serializeAttachment === "function") {
      try {
        hibernatable.serializeAttachment(attachment);
        return;
      } catch {
        // Fall through to in-memory map for test doubles.
      }
    }

    this.#fallbackAttachments.set(socket, attachment);
  }

  // Reads socket handshake attachment, defaulting to unsynced.
  #readAttachment(socket: WebSocket): SocketAttachment {
    const hibernatable = socket as unknown as HibernatableSocketLike;
    if (typeof hibernatable.deserializeAttachment === "function") {
      try {
        const raw = hibernatable.deserializeAttachment();
        if (typeof raw === "object" && raw !== null && "synced" in raw) {
          return raw as SocketAttachment;
        }
      } catch {
        // Fall through to in-memory map.
      }
    }

    return this.#fallbackAttachments.get(socket) ?? { synced: false };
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

    const message = error instanceof Error ? error.message : "Mailbox operation failed";
    this.#sendError(socket, ERROR_CODE_INVALID_PAYLOAD, message);
  }

  // Sends a frame to every open socket (optionally only those that finished hello/sync).
  #broadcast(frame: ServerFrame, except?: WebSocket, syncedOnly = false): void {
    for (const socket of this.#ctx.getWebSockets()) {
      if (socket === except) {
        continue;
      }

      if (syncedOnly && !this.#readAttachment(socket).synced) {
        continue;
      }

      this.#sendFrame(socket, frame);
    }
  }

  // Sends the current connected peer count to synced sockets.
  #broadcastPeerCount(excluded?: WebSocket): void {
    const frame: ServerFrame = {
      type: "peers",
      count: this.#peerCount(excluded),
    };
    this.#broadcast(frame, excluded, true);
  }

  // Counts all open sockets (including pre-sync) for connection cap enforcement.
  #openConnectionCount(): number {
    let count = 0;
    for (const socket of this.#ctx.getWebSockets()) {
      if (isSocketOpen(socket)) {
        count += 1;
      }
    }

    return count;
  }

  // Counts connected devices. A device that lost its network and reconnected
  // still has its dead socket here for a while, so count distinct client IDs.
  #peerCount(excluded?: WebSocket): number {
    const peers = new Set<unknown>();
    for (const socket of this.#ctx.getWebSockets()) {
      if (socket === excluded || !isSocketOpen(socket)) {
        continue;
      }

      const attachment = this.#readAttachment(socket);
      if (!attachment.synced) {
        continue;
      }

      peers.add(attachment.clientId ?? socket);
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

// Returns true when pathname matches /api/relay/rooms/<room>/<attachments>/<id> shape.
function isPublicAttachmentPathShape(pathname: string): boolean {
  if (!pathname.startsWith(ATTACHMENT_ROUTE_PREFIX)) {
    return false;
  }

  const segments = pathname.slice(ATTACHMENT_ROUTE_PREFIX.length).split("/");
  return segments.length === 3 && segments[1] === ATTACHMENT_ROUTE_SEGMENT;
}

// Extracts and validates roomId and attachmentId from /api/relay/rooms/<roomId>/attachments/<attachmentId>.
function parsePublicAttachmentPath(
  pathname: string,
): { roomId: string; attachmentId: string } | null {
  if (!isPublicAttachmentPathShape(pathname)) {
    return null;
  }

  const segments = pathname.slice(ATTACHMENT_ROUTE_PREFIX.length).split("/");
  let roomId: string;
  let attachmentId: string;
  try {
    roomId = decodeURIComponent(segments[0]);
    attachmentId = decodeURIComponent(segments[2]);
  } catch {
    return null;
  }

  if (!isValidRoomId(roomId) || !isValidAttachmentId(attachmentId)) {
    return null;
  }

  return { roomId, attachmentId };
}

// Default Worker entrypoint: OAuth/MCP, attachment vault, health, location proxy, WebSocket rooms, then static assets with CSP.
export default {
  async fetch(request: Request, env: RelayEnv): Promise<Response> {
    const url = new URL(request.url);

    if (isOAuthPath(url.pathname)) {
      return handleOAuthRequest(request, env);
    }

    if (url.pathname === MCP_PATH || url.pathname === MCP_PATH_SLASH) {
      return handleRemoteMcpRequest(request, env);
    }

    if (isPublicAttachmentPathShape(url.pathname)) {
      if (request.method === "OPTIONS") {
        return new Response(null, { status: HTTP_NO_CONTENT, headers: attachmentCorsHeaders() });
      }

      if (request.method !== "GET" && request.method !== "PUT" && request.method !== "DELETE") {
        return attachmentJsonResponse({ error: "method_not_allowed" }, HTTP_METHOD_NOT_ALLOWED);
      }

      const parsed = parsePublicAttachmentPath(url.pathname);
      if (parsed === null) {
        return attachmentJsonResponse(
          { error: ERROR_CODE_INVALID_PAYLOAD, message: "Invalid room or attachment id" },
          HTTP_BAD_REQUEST,
        );
      }

      const bearerToken = extractBearerToken(request.headers.get("authorization"));
      if (bearerToken === null) {
        return attachmentJsonResponse({ error: "unauthorized" }, HTTP_UNAUTHORIZED);
      }

      let body: Uint8Array<ArrayBuffer> | undefined;
      if (request.method === "PUT") {
        const bounded = await readBoundedBody(request, MAX_ATTACHMENT_CIPHERTEXT_BYTES);
        if (!bounded.ok) {
          return attachmentJsonResponse(
            {
              error: ERROR_CODE_PAYLOAD_TOO_LARGE,
              message: `attachment ciphertext exceeds ${MAX_ATTACHMENT_CIPHERTEXT_BYTES} bytes`,
            },
            HTTP_PAYLOAD_TOO_LARGE,
          );
        }
        body = bounded.bytes;
      }

      const forwardHeaders = new Headers();
      forwardHeaders.set(AUTH_HEADER_NAME, bearerToken);
      const contentType = request.headers.get("content-type");
      if (contentType !== null) {
        forwardHeaders.set("content-type", contentType);
      }

      const internalUrl = `https://${INTERNAL_HOSTNAME}${INTERNAL_ATTACHMENTS_PREFIX}${encodeURIComponent(parsed.attachmentId)}`;
      try {
        const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(parsed.roomId));
        return await stub.fetch(
          new Request(internalUrl, {
            method: request.method,
            headers: forwardHeaders,
            ...(body === undefined ? {} : { body }),
          }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : "Attachment routing failed";
        return attachmentJsonResponse({ error: ERROR_CODE_ROUTING, message }, HTTP_INTERNAL_ERROR);
      }
    }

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

    const locationResponse = await handleLocationRequest(request, env);
    if (locationResponse !== null) {
      return locationResponse;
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
        return jsonResponse(errorFrame(ERROR_CODE_ROUTING, "Invalid room id"), HTTP_BAD_REQUEST);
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
        const message = error instanceof Error ? error.message : "Relay routing failed";
        return jsonResponse(errorFrame(ERROR_CODE_ROUTING, message), HTTP_INTERNAL_ERROR);
      }
    }

    const assetResponse = await env.ASSETS.fetch(request);
    return withSecurityHeaders(assetResponse);
  },
};
