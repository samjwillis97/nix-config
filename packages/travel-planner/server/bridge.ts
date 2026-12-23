// Zero-dependency localhost HTTP + SSE bridge for Waybook.
// Bound strictly to 127.0.0.1, it reads and writes trips through the same
// FileStore contract as the MCP server. File watching pushes trip-changed
// server-sent events so edits from the MCP server appear in an open browser tab.

import { realpathSync, mkdirSync, watch } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { FSWatcher } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createAgent } from "../src/agent.ts";
import { describeChanges, summarizeChanges } from "../src/changes.ts";
import { timelineGaps } from "../src/gaps.ts";
import type { GapKind } from "../src/gaps.ts";
import type { Batch } from "../src/types.ts";
import { validateTrip } from "../src/model.ts";
import { FileStore, isSafeTripId, resolveDataDir } from "./fileStore.ts";

const BRIDGE_HOST = "127.0.0.1";
const DEFAULT_BRIDGE_PORT = 4181;
const MAX_PORT = 65535;
const BRIDGE_PORT_ENV = "WAYBOOK_BRIDGE_PORT";
const TRIPS_DIRECTORY = "trips";
const UNDO_DIRECTORY = "undo";
const API_HEALTH_PATH = "/api/health";
const API_TRIPS_PATH = "/api/trips";
const API_TRIPS_PREFIX = `${API_TRIPS_PATH}/`;
const API_EVENTS_PATH = "/api/events";
const ACTION_APPLY = "apply";
const ACTION_UNDO = "undo";
const ACTION_HISTORY = "history";
const ACTION_CHECKPOINT = "checkpoint";
const ACTION_FORK = "fork";
const ACTION_CHECKOUT = "checkout";
const ACTION_GAPS = "gaps";
const ACTION_UNDO_AGENT = "undo-agent";
const GAP_SEVERITY_WARN = "warn";
const UNBOOKED_GAP_KINDS: ReadonlySet<GapKind> = new Set<GapKind>([
  "unbooked-stay",
  "unbooked-leg",
]);
const ALLOWED_ORIGIN_HOSTS = new Set(["localhost", "127.0.0.1"]);
const ALLOWED_ORIGIN_PROTOCOLS = new Set(["http:", "https:"]);
const CORS_METHODS = "GET, POST, PUT, DELETE, OPTIONS";
const CORS_HEADERS = "Content-Type, If-Match";
const CONTENT_TYPE_JSON = "application/json; charset=utf-8";
const CONTENT_TYPE_SSE = "text/event-stream";
const WATCH_DEBOUNCE_MS = 75;
const SSE_RETRY_MS = 1000;
const SSE_HEARTBEAT_MS = 25000;
const SSE_CONNECTED_FRAME = ": connected\n\n";
const SSE_HEARTBEAT_FRAME = ": ping\n\n";
const BYTES_PER_KILOBYTE = 1024;
const MAX_BODY_KILOBYTES = 10240;
const MAX_BODY_BYTES = BYTES_PER_KILOBYTE * MAX_BODY_KILOBYTES;

const HTTP_OK = 200;
const HTTP_CREATED = 201;
const HTTP_NO_CONTENT = 204;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_CONFLICT = 409;
const HTTP_PAYLOAD_TOO_LARGE = 413;
const HTTP_INTERNAL_SERVER_ERROR = 500;

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isAllowedOrigin(origin: string): boolean {
  if (origin === "null") {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (!ALLOWED_ORIGIN_PROTOCOLS.has(parsed.protocol)) {
    return false;
  }
  return ALLOWED_ORIGIN_HOSTS.has(parsed.hostname);
}

function statusForError(error: unknown): number {
  if (error instanceof HttpError) {
    return error.status;
  }
  const message = toError(error).message;
  if (/stale revision/i.test(message)) {
    return HTTP_CONFLICT;
  }
  if (/^Trip already exists/i.test(message)) {
    return HTTP_CONFLICT;
  }
  if (/^Branch already exists/i.test(message)) {
    return HTTP_CONFLICT;
  }
  if (/^(Missing trip|Unknown trip)/i.test(message)) {
    return HTTP_NOT_FOUND;
  }
  if (/^(Nothing to undo|No agent edits to undo)/i.test(message)) {
    return HTTP_BAD_REQUEST;
  }
  if (
    /^(Invalid|Missing|Unknown|Duplicate|Batch|Trip|Entry|Day|Place)/i.test(
      message,
    )
  ) {
    return HTTP_BAD_REQUEST;
  }
  if (/must be|does not match|is required|cannot/i.test(message)) {
    return HTTP_BAD_REQUEST;
  }
  return HTTP_INTERNAL_SERVER_ERROR;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.statusCode = status;
  res.setHeader("Content-Type", CONTENT_TYPE_JSON);
  res.end(JSON.stringify(payload));
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { ok: false, error: message });
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buffer =
      typeof chunk === "string"
        ? Buffer.from(chunk, "utf8")
        : (chunk as Buffer);
    totalBytes += buffer.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new HttpError(HTTP_PAYLOAD_TOO_LARGE, "Request body is too large");
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (text.length === 0) {
    throw new HttpError(HTTP_BAD_REQUEST, "Request body is required");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(HTTP_BAD_REQUEST, "Request body is not valid JSON");
  }
}

function parseRevisionNumber(value: unknown, label: string): number {
  const numeric =
    typeof value === "string" && value.trim().length > 0
      ? Number(value)
      : value;
  if (
    typeof numeric !== "number" ||
    !Number.isSafeInteger(numeric) ||
    numeric < 0
  ) {
    throw new HttpError(
      HTTP_BAD_REQUEST,
      `${label} must be a non-negative integer`,
    );
  }
  return numeric;
}

function parseOptionalExpectedRevision(value: unknown): number | null {
  if (value === undefined || value === null) {
    return null;
  }
  return parseRevisionNumber(value, "expectedRevision");
}

function requireQueryRevision(url: URL): number {
  const raw = url.searchParams.get("revision");
  if (raw === null || raw.trim().length === 0) {
    throw new HttpError(
      HTTP_BAD_REQUEST,
      "Query parameter revision is required",
    );
  }
  return parseRevisionNumber(raw, "revision");
}

function extractTripWrite(
  payload: unknown,
  url: URL,
): { trip: unknown; expectedRevision: number | null } {
  if (!isRecord(payload)) {
    throw new HttpError(HTTP_BAD_REQUEST, "Request body must be a JSON object");
  }
  const queryExpected = url.searchParams.get("expectedRevision");
  if (isRecord(payload.trip)) {
    const hasBodyExpected = Object.hasOwn(payload, "expectedRevision");
    const expectedRaw = hasBodyExpected
      ? payload.expectedRevision
      : queryExpected;
    return {
      trip: payload.trip,
      expectedRevision: parseOptionalExpectedRevision(expectedRaw),
    };
  }
  const tripRecord: Record<string, unknown> = { ...payload };
  let bodyExpected: unknown;
  if (Object.hasOwn(tripRecord, "expectedRevision")) {
    bodyExpected = tripRecord.expectedRevision;
    delete tripRecord.expectedRevision;
  }
  const expectedRaw = bodyExpected !== undefined ? bodyExpected : queryExpected;
  return {
    trip: tripRecord,
    expectedRevision: parseOptionalExpectedRevision(expectedRaw),
  };
}

function decodePathSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(HTTP_BAD_REQUEST, "Invalid URL encoding");
  }
}

function assertSafeRouteId(id: string): string {
  if (!isSafeTripId(id)) {
    throw new HttpError(HTTP_BAD_REQUEST, "Invalid trip ID");
  }
  return id;
}

function extractBatchBody(payload: unknown, tripId: string): Batch {
  if (!isRecord(payload)) {
    throw new HttpError(HTTP_BAD_REQUEST, "Request body must be a JSON object");
  }
  const source = isRecord(payload.batch) ? payload.batch : payload;
  if (source.tripId !== undefined && source.tripId !== tripId) {
    throw new HttpError(
      HTTP_BAD_REQUEST,
      `Batch tripId "${String(source.tripId)}" does not match path trip "${tripId}"`,
    );
  }
  return {
    ...source,
    tripId,
  } as Batch;
}

function requireBodyObject(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new HttpError(HTTP_BAD_REQUEST, "Request body must be a JSON object");
  }
  return payload;
}

function requireBodyString(
  payload: Record<string, unknown>,
  key: string,
): string {
  const value = payload[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(HTTP_BAD_REQUEST, `Request body is missing "${key}"`);
  }
  return value.trim();
}

function optionalBodyString(
  payload: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = payload[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new HttpError(HTTP_BAD_REQUEST, `Field "${key}" must be a string`);
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function requireBodyRevision(payload: Record<string, unknown>): number {
  if (payload.revision === undefined) {
    throw new HttpError(HTTP_BAD_REQUEST, 'Request body is missing "revision"');
  }
  return parseRevisionNumber(payload.revision, "revision");
}

function extractUndoRevision(payload: unknown): number {
  return requireBodyRevision(requireBodyObject(payload));
}

interface BridgeContext {
  dataDir: string;
  store: FileStore;
  sseClients: Set<ServerResponse>;
}

function openSseConnection(
  req: IncomingMessage,
  res: ServerResponse,
  sseClients: Set<ServerResponse>,
): void {
  res.statusCode = HTTP_OK;
  res.setHeader("Content-Type", CONTENT_TYPE_SSE);
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();
  res.write(`retry: ${SSE_RETRY_MS}\n\n`);
  res.write(SSE_CONNECTED_FRAME);

  sseClients.add(res);
  let cleaned = false;
  const heartbeat = setInterval(() => {
    try {
      res.write(SSE_HEARTBEAT_FRAME);
    } catch {
      cleanup();
    }
  }, SSE_HEARTBEAT_MS);
  const cleanup = () => {
    if (cleaned) {
      return;
    }
    cleaned = true;
    clearInterval(heartbeat);
    sseClients.delete(res);
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  context: BridgeContext,
): Promise<void> {
  const origin = req.headers.origin;
  if (typeof origin === "string" && !isAllowedOrigin(origin)) {
    sendError(res, HTTP_FORBIDDEN, "Origin is not allowed");
    return;
  }
  if (typeof origin === "string") {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  if (req.method === "OPTIONS") {
    res.setHeader("Access-Control-Allow-Methods", CORS_METHODS);
    res.setHeader("Access-Control-Allow-Headers", CORS_HEADERS);
    res.statusCode = HTTP_NO_CONTENT;
    res.end();
    return;
  }

  const url = new URL(req.url ?? "/", `http://${BRIDGE_HOST}`);
  const pathname = url.pathname;
  const method = req.method ?? "GET";
  const { store } = context;

  if (pathname === API_HEALTH_PATH) {
    if (method !== "GET") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const trips = await store.list();
    sendJson(res, HTTP_OK, {
      ok: true,
      dataDir: context.dataDir,
      tripCount: trips.length,
    });
    return;
  }

  if (pathname === API_EVENTS_PATH) {
    if (method !== "GET") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    openSseConnection(req, res, context.sseClients);
    return;
  }

  if (pathname === API_TRIPS_PATH) {
    if (method === "GET") {
      const trips = await store.list();
      sendJson(res, HTTP_OK, { ok: true, trips });
      return;
    }
    if (method === "POST") {
      const payload = await readJsonBody(req);
      const { trip, expectedRevision } = extractTripWrite(payload, url);
      const canonical = validateTrip(trip);
      await store.put(canonical, expectedRevision);
      const status = expectedRevision === null ? HTTP_CREATED : HTTP_OK;
      sendJson(res, status, { ok: true, trip: canonical });
      return;
    }
    sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
    return;
  }

  if (!pathname.startsWith(API_TRIPS_PREFIX)) {
    sendError(res, HTTP_NOT_FOUND, "Not found");
    return;
  }

  const segments = pathname
    .slice(API_TRIPS_PREFIX.length)
    .split("/")
    .filter((segment) => segment.length > 0);
  if (segments.length === 0 || segments.length > 2) {
    sendError(res, HTTP_NOT_FOUND, "Not found");
    return;
  }
  const tripId = assertSafeRouteId(decodePathSegment(segments[0]));
  const action = segments[1];

  if (action === undefined) {
    if (method === "GET") {
      const trip = await store.get(tripId);
      sendJson(res, HTTP_OK, { ok: true, trip });
      return;
    }
    if (method === "PUT") {
      const payload = await readJsonBody(req);
      const { trip, expectedRevision } = extractTripWrite(payload, url);
      if (expectedRevision === null) {
        throw new HttpError(
          HTTP_BAD_REQUEST,
          "expectedRevision is required for PUT",
        );
      }
      const canonical = validateTrip(trip);
      if (canonical.id !== tripId) {
        throw new HttpError(
          HTTP_BAD_REQUEST,
          `Trip ID "${canonical.id}" does not match path ID "${tripId}"`,
        );
      }
      await store.put(canonical, expectedRevision);
      sendJson(res, HTTP_OK, { ok: true, trip: canonical });
      return;
    }
    if (method === "DELETE") {
      const revision = requireQueryRevision(url);
      const agent = createAgent(store);
      await agent.remove(tripId, revision);
      sendJson(res, HTTP_OK, { ok: true });
      return;
    }
    sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
    return;
  }

  if (action === ACTION_APPLY) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = await readJsonBody(req);
    const batch = extractBatchBody(payload, tripId);
    const agent = createAgent(store);
    const before = await agent.read(tripId);
    const applied = await agent.apply(batch);
    sendJson(res, HTTP_OK, {
      ok: true,
      trip: applied,
      changes: describeChanges(before, applied),
      summary: summarizeChanges(before, applied),
    });
    return;
  }

  if (action === ACTION_UNDO) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = await readJsonBody(req);
    const revision = extractUndoRevision(payload);
    const agent = createAgent(store);
    const before = await agent.read(tripId);
    const restored = await agent.undo(tripId, revision);
    sendJson(res, HTTP_OK, {
      ok: true,
      trip: restored,
      changes: describeChanges(before, restored),
      summary: summarizeChanges(before, restored),
    });
    return;
  }

  if (action === ACTION_HISTORY) {
    if (method !== "GET") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const agent = createAgent(store);
    const graph = await agent.getHistoryGraph(tripId);
    sendJson(res, HTTP_OK, { ok: true, graph });
    return;
  }

  if (action === ACTION_CHECKPOINT) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = requireBodyObject(await readJsonBody(req));
    const label = requireBodyString(payload, "label");
    const agent = createAgent(store);
    const graph = await agent.checkpoint(tripId, label);
    sendJson(res, HTTP_OK, { ok: true, graph });
    return;
  }

  if (action === ACTION_FORK) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = requireBodyObject(await readJsonBody(req));
    const name = requireBodyString(payload, "name");
    const fromNodeId = optionalBodyString(payload, "fromNodeId");
    const agent = createAgent(store);
    const graph = await agent.forkBranch(tripId, name, fromNodeId);
    sendJson(res, HTTP_OK, { ok: true, graph });
    return;
  }

  if (action === ACTION_CHECKOUT) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = requireBodyObject(await readJsonBody(req));
    const revision = requireBodyRevision(payload);
    const nodeId = requireBodyString(payload, "nodeId");
    const agent = createAgent(store);
    const trip = await agent.checkout(tripId, revision, nodeId);
    const graph = await agent.getHistoryGraph(tripId);
    sendJson(res, HTTP_OK, { ok: true, trip, graph });
    return;
  }

  if (action === ACTION_GAPS) {
    if (method !== "GET") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const trip = await store.get(tripId);
    const gaps = timelineGaps(trip);
    const warnCount = gaps.filter(
      (gap) => gap.severity === GAP_SEVERITY_WARN,
    ).length;
    const unbookedCount = gaps.filter((gap) =>
      UNBOOKED_GAP_KINDS.has(gap.kind),
    ).length;
    sendJson(res, HTTP_OK, {
      ok: true,
      gaps,
      warnCount,
      unbookedCount,
    });
    return;
  }

  if (action === ACTION_UNDO_AGENT) {
    if (method !== "POST") {
      sendError(res, HTTP_METHOD_NOT_ALLOWED, "Method not allowed");
      return;
    }
    const payload = requireBodyObject(await readJsonBody(req));
    const revision = requireBodyRevision(payload);
    const agent = createAgent(store);
    const trip = await agent.undoLastAgent(tripId, revision);
    const graph = await agent.getHistoryGraph(tripId);
    sendJson(res, HTTP_OK, { ok: true, trip, graph });
    return;
  }

  sendError(res, HTTP_NOT_FOUND, "Not found");
}

export function resolveBridgePort(): number {
  const configured = process.env[BRIDGE_PORT_ENV];
  if (typeof configured !== "string" || configured.trim().length === 0) {
    return DEFAULT_BRIDGE_PORT;
  }
  const port = Number(configured);
  if (!Number.isInteger(port) || port < 0 || port > MAX_PORT) {
    throw new Error(`Invalid ${BRIDGE_PORT_ENV}: ${configured}`);
  }
  return port;
}

// Starts a localhost-only HTTP/SSE bridge and returns the listening server.
// Callers wait for the server's "listening" event before reading its address.
export function createBridgeServer(
  dataDir: string,
  port: number = resolveBridgePort(),
): Server {
  const store = new FileStore(dataDir);
  const sseClients = new Set<ServerResponse>();
  const pendingFiles = new Set<string>();
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  const watchers: FSWatcher[] = [];

  const broadcastTripChanged = () => {
    debounceTimer = undefined;
    const files = [...pendingFiles];
    pendingFiles.clear();
    const payload = JSON.stringify({
      files,
      changedAt: new Date().toISOString(),
    });
    const frame = `event: trip-changed\ndata: ${payload}\n\n`;
    for (const client of [...sseClients]) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  };

  const scheduleBroadcast = () => {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(broadcastTripChanged, WATCH_DEBOUNCE_MS);
  };

  const watchDirectory = (directory: string, label: string): void => {
    mkdirSync(directory, { recursive: true });
    try {
      const directoryWatcher = watch(directory, (_eventType, filename) => {
        if (filename !== null && filename !== undefined) {
          pendingFiles.add(String(filename));
        }
        scheduleBroadcast();
      });
      directoryWatcher.on("error", (error) => {
        console.error(`${label} directory watcher failed`, error);
      });
      watchers.push(directoryWatcher);
    } catch (error) {
      console.error(`Could not watch ${label} directory`, error);
    }
  };

  watchDirectory(path.join(dataDir, TRIPS_DIRECTORY), TRIPS_DIRECTORY);
  watchDirectory(path.join(dataDir, UNDO_DIRECTORY), UNDO_DIRECTORY);

  const context: BridgeContext = { dataDir, store, sseClients };
  const server = createServer((req, res) => {
    handleRequest(req, res, context).catch((error: unknown) => {
      const message = toError(error).message;
      const status = statusForError(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      sendError(res, status, message);
    });
  });

  server.on("close", () => {
    for (const activeWatcher of watchers) {
      activeWatcher.close();
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    for (const client of [...sseClients]) {
      client.end();
    }
    sseClients.clear();
  });

  server.listen(port, BRIDGE_HOST);
  return server;
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(entry) === fileURLToPath(metaUrl);
  }
}

if (isMainModule(import.meta.url)) {
  const dataDir = resolveDataDir();
  const port = resolveBridgePort();
  const server = createBridgeServer(dataDir, port);
  server.on("listening", () => {
    const address = server.address();
    const actualPort =
      typeof address === "object" && address !== null ? address.port : port;
    console.error(
      `Waybook bridge listening on http://${BRIDGE_HOST}:${actualPort} (data: ${dataDir})`,
    );
  });
  server.on("error", (error) => {
    console.error("Waybook bridge failed", error);
    process.exitCode = 1;
  });
}
