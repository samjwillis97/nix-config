// Streamable HTTP remote MCP endpoint for Waybook on Cloudflare Workers.
// Supports both multi-trip encrypted keyring OAuth tokens (connect once, then
// join existing shared trips or create brand-new synced trips right inside chat)
// and legacy single-trip OAuth tokens for backward compatibility.
// Decrypts target trip(s) in RAM per request, runs the shared MCP JSON-RPC core,
// and encrypts+pushes any resulting patches back to TripMailbox so connected
// browser peers see edits live. Uses only Web Standard APIs (zero Node built-ins).

import { formatAgentActorLabel } from "../src/identity.ts";
import {
  MCP_DEFAULT_PROTOCOL_VERSION,
  RPC_INTERNAL_ERROR,
  RPC_PARSE_ERROR,
  handleMcpJsonRpcPayload,
  isPlainRecord,
  registerMcpIdentityState,
  rpcError,
  type McpApi,
} from "../src/mcpCore.ts";
import { validateTrip } from "../src/model.ts";
import type { Store } from "../src/store.ts";
import {
  buildOwnerShareLink,
  buildShareLink,
  compressPlaintext,
  decompressPlaintext,
  decryptBinaryEnvelope,
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptBinaryEnvelope,
  encryptEnvelope,
  generateOwnerToken,
  generateShareKey,
  parseShareLink,
} from "../src/syncCrypto.ts";
import type { RelayMessageItem } from "../src/syncProtocol.ts";
import type { SyncTripStatusSummary, WaybookSyncApi } from "../src/toolRegistry.ts";
import { applyPatch, diffTrips, isEmptyPatch, type TripPatch } from "../src/tripPatch.ts";
import type { Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import type { VaultAttachmentMeta, VaultAttachmentRecord, VaultBackend } from "../src/vault.ts";
import type { RelayEnv } from "./index.ts";
import {
  readKeyring,
  removeKeyringTrip,
  upsertKeyringTrip,
  writeKeyring,
  type KeyringDocument,
  type KeyringTripEntry,
} from "./keyring.ts";
import {
  normalizeResourceUri,
  oauthNotConfiguredResponse,
  unsealAccessToken,
  type KeyringAccessTokenPayload,
  type LegacySingleTripAccessTokenPayload,
} from "./oauth.ts";

const MIN_SECRET_LENGTH = 32;
const INTERNAL_SYNC_URL = "https://mailbox.internal/internal/sync";
const INTERNAL_PUSH_URL = "https://mailbox.internal/internal/push";
const INTERNAL_SEED_URL = "https://mailbox.internal/internal/seed";
const INTERNAL_ATTACHMENT_URL_PREFIX = "https://mailbox.internal/internal/attachments/";
const AUTH_HEADER_NAME = "x-waybook-auth";
const TRIP_RESOURCE_PREFIX = "waybook://trips/";
const TRIP_RESOURCE_SUFFIX = "/summary";

// Multi-trip keyring tokens support join/create/import/duplicate/status/disconnect.
// Only local-daemon-only tools and permanent remote delete stay excluded.
const KEYRING_MCP_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "waybook_remove_trip",
  "waybook_enable_sync",
  "waybook_sync_now",
]);

// Legacy single-trip tokens stay strictly scoped to their single bound trip.
const LEGACY_SINGLE_TRIP_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "waybook_create_trip",
  "waybook_duplicate_trip",
  "waybook_import_trip",
  "waybook_remove_trip",
  "waybook_join_trip",
  "waybook_enable_sync",
  "waybook_disable_sync",
  "waybook_sync_status",
  "waybook_sync_now",
]);

const ALL_TRIPS_TOOLS = new Set(["waybook_list_trips", "waybook_sync_status"]);

interface SyncResponseBody {
  latestSeq: number;
  snapshot?: { seq: number; ciphertext: string };
  items: RelayMessageItem[];
}

interface SyncWireOp {
  opId: string;
  author: "user" | "agent";
  authorLabel?: string;
  label?: string;
  trip?: Trip;
  patch?: TripPatch;
}

type SyncWirePayload =
  | { kind: "op"; tripId: string; op: SyncWireOp }
  | {
      kind: "snapshot";
      tripId: string;
      trip: Trip;
      seenOpIds: string[];
      author?: "user" | "agent";
      authorLabel?: string;
    };

function mcpCorsHeaders(): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "POST, DELETE, OPTIONS",
    "access-control-allow-headers":
      "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
    "access-control-expose-headers": "WWW-Authenticate",
  };
}

function unauthorizedResponse(origin: string, description?: string): Response {
  const metadataUrl = `${origin}/.well-known/oauth-protected-resource`;
  const parts = [`Bearer resource_metadata="${metadataUrl}"`, 'error="invalid_token"'];
  if (description !== undefined) {
    const escaped = description.replaceAll('"', '\\"');
    parts.push(`error_description="${escaped}"`);
  }
  return new Response(
    JSON.stringify({
      error: "invalid_token",
      ...(description === undefined ? {} : { error_description: description }),
    }),
    {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": parts.join(", "),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...mcpCorsHeaders(),
      },
    },
  );
}

function mcpJsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "mcp-protocol-version": MCP_DEFAULT_PROTOCOL_VERSION,
      "x-content-type-options": "nosniff",
      ...mcpCorsHeaders(),
    },
  });
}

function extractBearerToken(headerValue: string | null): string | null {
  if (headerValue === null) {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(headerValue.trim());
  return match === null ? null : match[1];
}

function extractShareHash(rawLink: string): string {
  const trimmed = rawLink.trim();
  const hashIndex = trimmed.indexOf("#");
  return hashIndex === -1 ? trimmed : trimmed.slice(hashIndex);
}

function messageRequiresSync(msg: unknown): boolean {
  if (!isPlainRecord(msg)) {
    return false;
  }
  if (msg.method === "tools/call") {
    return true;
  }
  if (msg.method === "resources/read" && isPlainRecord(msg.params)) {
    return typeof msg.params.uri === "string" && msg.params.uri.startsWith(TRIP_RESOURCE_PREFIX);
  }
  return false;
}

function payloadRequiresSync(payload: unknown): boolean {
  if (Array.isArray(payload)) {
    return payload.some(messageRequiresSync);
  }
  return messageRequiresSync(payload);
}

interface PayloadTripPlan {
  loadAll: boolean;
  tripIds: Set<string>;
}

function inspectMessageTripPlan(msg: unknown, plan: PayloadTripPlan): void {
  if (!isPlainRecord(msg)) {
    return;
  }
  if (msg.method === "tools/call" && isPlainRecord(msg.params)) {
    const name = typeof msg.params.name === "string" ? msg.params.name : "";
    const args = isPlainRecord(msg.params.arguments) ? msg.params.arguments : undefined;
    if (ALL_TRIPS_TOOLS.has(name)) {
      if (args !== undefined && typeof args.tripId === "string" && args.tripId.trim() !== "") {
        plan.tripIds.add(args.tripId.trim());
      } else {
        plan.loadAll = true;
      }
      return;
    }
    if (args !== undefined && typeof args.tripId === "string" && args.tripId.trim() !== "") {
      plan.tripIds.add(args.tripId.trim());
    }
    return;
  }
  if (msg.method === "resources/read" && isPlainRecord(msg.params)) {
    const uri = typeof msg.params.uri === "string" ? msg.params.uri.trim() : "";
    if (uri.startsWith(TRIP_RESOURCE_PREFIX) && uri.endsWith(TRIP_RESOURCE_SUFFIX)) {
      const rawId = uri.slice(TRIP_RESOURCE_PREFIX.length, -TRIP_RESOURCE_SUFFIX.length);
      try {
        const decoded = decodeURIComponent(rawId);
        if (decoded.length > 0 && !decoded.includes("/") && !decoded.includes("..")) {
          plan.tripIds.add(decoded);
        }
      } catch {
        // Invalid encoding will be rejected by handleResourcesRead.
      }
    }
  }
}

function analyzePayloadTripPlan(payload: unknown): PayloadTripPlan {
  const plan: PayloadTripPlan = { loadAll: false, tripIds: new Set<string>() };
  if (Array.isArray(payload)) {
    for (const item of payload) {
      inspectMessageTripPlan(item, plan);
    }
  } else {
    inspectMessageTripPlan(payload, plan);
  }
  return plan;
}

async function decryptAndParsePayload(
  shareKey: string,
  roomId: string,
  ciphertext: string,
): Promise<SyncWirePayload | null> {
  try {
    const compressed = await decryptEnvelope(shareKey, ciphertext, roomId);
    const plaintext = await decompressPlaintext(compressed);
    const parsed: unknown = JSON.parse(plaintext);
    if (!isPlainRecord(parsed) || typeof parsed.tripId !== "string" || parsed.tripId.length === 0) {
      return null;
    }
    if (parsed.kind === "snapshot" && Array.isArray(parsed.seenOpIds)) {
      validateTrip(parsed.trip);
      return parsed as unknown as SyncWirePayload;
    }
    if (parsed.kind === "op" && isPlainRecord(parsed.op) && typeof parsed.op.opId === "string") {
      if (parsed.op.trip !== undefined) {
        validateTrip(parsed.op.trip);
      } else if (!isPlainRecord(parsed.op.patch)) {
        return null;
      }
      return parsed as unknown as SyncWirePayload;
    }
    return null;
  } catch {
    return null;
  }
}

async function replayMailboxTrip(
  syncData: SyncResponseBody,
  tripId: string,
  shareKey: string,
  roomId: string,
): Promise<Trip | null> {
  let current: Trip | null = null;
  let snapshotSeq = 0;

  if (syncData.snapshot !== undefined) {
    const snapPayload = await decryptAndParsePayload(
      shareKey,
      roomId,
      syncData.snapshot.ciphertext,
    );
    if (snapPayload?.kind === "snapshot" && snapPayload.tripId === tripId) {
      current = validateTrip(snapPayload.trip);
      snapshotSeq = syncData.snapshot.seq;
    }
  }

  for (const item of syncData.items) {
    if (snapshotSeq > 0 && item.seq <= snapshotSeq) {
      continue;
    }
    const payload = await decryptAndParsePayload(shareKey, roomId, item.ciphertext);
    if (payload === null || payload.tripId !== tripId) {
      continue;
    }
    if (payload.kind === "snapshot") {
      current = validateTrip(payload.trip);
      continue;
    }
    if (payload.op.trip !== undefined) {
      current = current ?? validateTrip(payload.op.trip);
      continue;
    }
    if (payload.op.patch !== undefined && current !== null) {
      try {
        const patched = applyPatch(current, payload.op.patch);
        current = { ...patched, revision: current.revision + 1 };
      } catch {
        // Match syncEngine.ts: deterministically skip ops whose patch fails validation.
      }
    }
  }

  return current;
}

interface LoadedRoomTrip {
  status: "ok" | "revoked" | "error";
  trip: Trip | null;
  latestSeq: number;
  roomId: string;
  authToken: string;
  stub: ReturnType<RelayEnv["TRIP_MAILBOX"]["get"]>;
  httpStatus?: number;
}

async function loadTripFromMailbox(
  env: RelayEnv,
  tripId: string,
  shareKey: string,
): Promise<LoadedRoomTrip> {
  const roomId = await deriveRoomId(shareKey);
  const authToken = await deriveAuthToken(shareKey);
  const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(roomId));
  const syncRes = await stub.fetch(
    new Request(INTERNAL_SYNC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authToken, lastSeq: 0 }),
    }),
  );
  if (syncRes.status === 401) {
    return {
      status: "revoked",
      trip: null,
      latestSeq: 0,
      roomId,
      authToken,
      stub,
      httpStatus: 401,
    };
  }
  if (!syncRes.ok) {
    return {
      status: "error",
      trip: null,
      latestSeq: 0,
      roomId,
      authToken,
      stub,
      httpStatus: syncRes.status,
    };
  }
  const syncData = (await syncRes.json()) as SyncResponseBody;
  const trip = await replayMailboxTrip(syncData, tripId, shareKey, roomId);
  return { status: "ok", trip, latestSeq: syncData.latestSeq, roomId, authToken, stub };
}

function makeRemoteClientId(): string {
  return `mcp-remote-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
}

// Multi-trip ephemeral in-memory Store for one Worker MCP request.
function createMultiTripEphemeralStore(
  initialTrips: ReadonlyMap<string, Trip>,
  options: { allowCreate: boolean; revokedTripIds?: ReadonlySet<string> },
): {
  store: Store;
  setTrip: (trip: Trip) => void;
  deleteTripLocal: (tripId: string) => void;
  getTrip: (tripId: string) => Trip | undefined;
  getAllTrips: () => Map<string, Trip>;
  getGraph: (tripId: string) => UndoGraph | null;
} {
  const trips = new Map<string, Trip>();
  for (const [id, trip] of initialTrips) {
    trips.set(id, structuredClone(trip));
  }
  const graphs = new Map<string, UndoGraph>();

  const store: Store = {
    async list(): Promise<Trip[]> {
      return [...trips.values()].map((trip) => structuredClone(trip));
    },
    async get(id: string): Promise<Trip> {
      if (options.revokedTripIds?.has(id)) {
        throw new Error(
          `Sharing for trip "${id}" was revoked by the owner. Ask for a fresh share link and call waybook_join_trip.`,
        );
      }
      const hit = trips.get(id);
      if (hit === undefined) {
        throw new Error(`Missing trip: ${id}`);
      }
      return structuredClone(hit);
    },
    async put(nextTrip: Trip, expectedRevision: number | null): Promise<void> {
      const canonical = validateTrip(nextTrip);
      const existing = trips.get(canonical.id);
      if (expectedRevision === null) {
        if (!options.allowCreate) {
          throw new Error(`Creating trips is not supported with a single-trip token.`);
        }
        if (existing !== undefined) {
          throw new Error(`Trip already exists: ${canonical.id}`);
        }
        trips.set(canonical.id, canonical);
        return;
      }
      if (existing === undefined) {
        throw new Error(`Missing trip: ${canonical.id}`);
      }
      if (existing.revision !== expectedRevision) {
        throw new Error(
          `Stale revision for trip ${canonical.id}: expected ${expectedRevision}, found ${existing.revision}`,
        );
      }
      trips.set(canonical.id, canonical);
    },
    async remove(id: string): Promise<void> {
      throw new Error(
        `Deleting shared trip ${id} is not supported via remote MCP. Call waybook_disable_sync to remove it from this AI connection instead.`,
      );
    },
    subscribe(): () => void {
      return () => {};
    },
    async getGraph(tripId: string): Promise<UndoGraph | null> {
      const graph = graphs.get(tripId);
      return graph === undefined ? null : structuredClone(graph);
    },
    async putGraph(tripId: string, graph: UndoGraph): Promise<void> {
      graphs.set(tripId, structuredClone(graph));
    },
    async deleteGraph(tripId: string): Promise<void> {
      graphs.delete(tripId);
    },
  };

  return {
    store,
    setTrip: (trip: Trip) => {
      trips.set(trip.id, structuredClone(trip));
    },
    deleteTripLocal: (tripId: string) => {
      trips.delete(tripId);
    },
    getTrip: (tripId: string) => trips.get(tripId),
    getAllTrips: () => trips,
    getGraph: (tripId: string) => graphs.get(tripId) ?? null,
  };
}

function attachmentInternalUrl(id: string): string {
  return `${INTERNAL_ATTACHMENT_URL_PREFIX}${encodeURIComponent(id)}`;
}

// DO-backed VaultBackend that resolves room keys dynamically across 1 or N trips.
function createRemoteVaultBackend(params: {
  env: RelayEnv;
  getShareKey: (tripId: string) => string | undefined;
  getTrip: (tripId: string) => Trip | undefined;
  getAllTrips: () => Map<string, Trip>;
}): VaultBackend {
  const pendingMeta = new Map<string, VaultAttachmentMeta>();
  // Snapshot initial attachment -> tripId mappings so vault.delete(id) still knows
  // which room to delete from even after attachment.delete removes the manifest entry.
  const knownTripIdByAttachment = new Map<string, string>();
  for (const trip of params.getAllTrips().values()) {
    for (const att of trip.attachments ?? []) {
      knownTripIdByAttachment.set(att.id, trip.id);
    }
  }

  async function resolveRoom(tripId: string) {
    const shareKey = params.getShareKey(tripId);
    if (shareKey === undefined) {
      throw new Error(`Trip "${tripId}" is not connected to this remote MCP session.`);
    }
    const roomId = await deriveRoomId(shareKey);
    const authToken = await deriveAuthToken(shareKey);
    const stub = params.env.TRIP_MAILBOX.get(params.env.TRIP_MAILBOX.idFromName(roomId));
    return { shareKey, roomId, authToken, stub };
  }

  function findMeta(id: string): VaultAttachmentMeta | undefined {
    for (const trip of params.getAllTrips().values()) {
      const manifestHit = trip.attachments?.find((att) => att.id === id);
      if (manifestHit !== undefined) {
        return {
          id: manifestHit.id,
          tripId: trip.id,
          entryId: manifestHit.entryId,
          name: manifestHit.name,
          mimeType: manifestHit.mimeType,
          sizeBytes: manifestHit.sizeBytes,
          addedAt: manifestHit.addedAt,
          ...(manifestHit.addedBy === undefined ? {} : { addedBy: manifestHit.addedBy }),
        };
      }
    }
    return pendingMeta.get(id);
  }

  return {
    async put(record: VaultAttachmentRecord): Promise<void> {
      const { shareKey, roomId, authToken, stub } = await resolveRoom(record.tripId);
      const rawBytes = new Uint8Array(await record.blob.arrayBuffer());
      const encrypted = await encryptBinaryEnvelope(shareKey, rawBytes, roomId, record.id);
      const res = await stub.fetch(
        new Request(attachmentInternalUrl(record.id), {
          method: "PUT",
          headers: {
            [AUTH_HEADER_NAME]: authToken,
            "content-type": "application/octet-stream",
          },
          body: encrypted,
        }),
      );
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(
          `Failed to upload encrypted attachment (${res.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
        );
      }
      pendingMeta.set(record.id, {
        id: record.id,
        tripId: record.tripId,
        entryId: record.entryId,
        name: record.name,
        mimeType: record.mimeType,
        sizeBytes: record.sizeBytes,
        addedAt: record.addedAt,
        ...(record.addedBy === undefined ? {} : { addedBy: record.addedBy }),
      });
      knownTripIdByAttachment.set(record.id, record.tripId);
    },

    async get(id: string): Promise<VaultAttachmentRecord | null> {
      const meta = findMeta(id);
      if (meta === undefined) {
        return null;
      }
      const { shareKey, roomId, authToken, stub } = await resolveRoom(meta.tripId);
      const res = await stub.fetch(
        new Request(attachmentInternalUrl(id), {
          method: "GET",
          headers: { [AUTH_HEADER_NAME]: authToken },
        }),
      );
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(
          `Failed to read encrypted attachment (${res.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
        );
      }
      const encrypted = new Uint8Array(await res.arrayBuffer());
      const decrypted = await decryptBinaryEnvelope(shareKey, encrypted, roomId, id);
      return {
        ...meta,
        blob: new Blob([decrypted], { type: meta.mimeType }),
      };
    },

    async listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]> {
      const trip = params.getTrip(tripId);
      if (trip === undefined) {
        return [];
      }
      return (trip.attachments ?? [])
        .filter((att) => att.entryId === entryId)
        .map((att) => ({
          id: att.id,
          tripId: trip.id,
          entryId: att.entryId,
          name: att.name,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          addedAt: att.addedAt,
          ...(att.addedBy === undefined ? {} : { addedBy: att.addedBy }),
        }));
    },

    async listByTrip(tripId: string): Promise<VaultAttachmentMeta[]> {
      const trip = params.getTrip(tripId);
      if (trip === undefined) {
        return [];
      }
      return (trip.attachments ?? []).map((att) => ({
        id: att.id,
        tripId: trip.id,
        entryId: att.entryId,
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        addedAt: att.addedAt,
        ...(att.addedBy === undefined ? {} : { addedBy: att.addedBy }),
      }));
    },

    async delete(id: string): Promise<void> {
      const meta = findMeta(id);
      const tripId = meta?.tripId ?? knownTripIdByAttachment.get(id);
      pendingMeta.delete(id);
      knownTripIdByAttachment.delete(id);
      if (tripId === undefined) {
        return;
      }
      const { authToken, stub } = await resolveRoom(tripId);
      const res = await stub.fetch(
        new Request(attachmentInternalUrl(id), {
          method: "DELETE",
          headers: { [AUTH_HEADER_NAME]: authToken },
        }),
      );
      if (!res.ok && res.status !== 404) {
        const detail = await res.text().catch(() => "");
        throw new Error(
          `Failed to delete encrypted attachment (${res.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
        );
      }
    },

    async deleteByTrip(): Promise<void> {
      // Remote MCP tokens cannot delete trips.
    },
  };
}

async function pushTripDiff(params: {
  env: RelayEnv;
  tripId: string;
  shareKey: string;
  beforeTrip: Trip;
  afterTrip: Trip;
  authorLabel: string;
  graph: UndoGraph | null;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const patch = diffTrips(params.beforeTrip, params.afterTrip);
  if (isEmptyPatch(patch)) {
    return { ok: true };
  }
  const headNode = params.graph === null ? undefined : params.graph.nodes[params.graph.headId];
  const label =
    headNode !== undefined && headNode.label !== "" && headNode.label !== "Initial state"
      ? headNode.label
      : undefined;
  const opPayload: SyncWirePayload = {
    kind: "op",
    tripId: params.tripId,
    op: {
      opId: crypto.randomUUID(),
      author: "agent",
      authorLabel: params.authorLabel,
      ...(label === undefined ? {} : { label }),
      patch,
    },
  };
  const roomId = await deriveRoomId(params.shareKey);
  const authToken = await deriveAuthToken(params.shareKey);
  const compressed = await compressPlaintext(JSON.stringify(opPayload));
  const ciphertext = await encryptEnvelope(params.shareKey, compressed, roomId);
  const stub = params.env.TRIP_MAILBOX.get(params.env.TRIP_MAILBOX.idFromName(roomId));
  const pushRes = await stub.fetch(
    new Request(INTERNAL_PUSH_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        authToken,
        clientId: makeRemoteClientId(),
        ciphertext,
      }),
    }),
  );
  if (pushRes.status === 401) {
    return { ok: false, status: 401, message: "Trip sharing was revoked" };
  }
  if (pushRes.status === 429) {
    return { ok: false, status: 429, message: "Room write rate limit exceeded" };
  }
  if (!pushRes.ok) {
    return {
      ok: false,
      status: 502,
      message: `Mailbox push failed with status ${pushRes.status}`,
    };
  }
  return { ok: true };
}

async function handleKeyringMcpPost(
  body: unknown,
  token: KeyringAccessTokenPayload,
  origin: string,
  env: RelayEnv,
): Promise<Response> {
  const authorLabel = formatAgentActorLabel(token.clientName, token.ownerName);

  if (!payloadRequiresSync(body)) {
    const ephemeral = createMultiTripEphemeralStore(new Map(), { allowCreate: true });
    const api: McpApi = {
      store: ephemeral.store,
      ownerName: token.ownerName,
      defaultAgentName: authorLabel,
    };
    registerMcpIdentityState(api, {
      clientName: token.clientName,
      explicitAgentName: authorLabel,
    });
    const result = await handleMcpJsonRpcPayload(body, api, {
      excludedTools: KEYRING_MCP_EXCLUDED_TOOLS,
    });
    if (result === null) {
      return new Response(null, { status: 202, headers: mcpCorsHeaders() });
    }
    return mcpJsonResponse(result, 200);
  }

  let keyring: KeyringDocument | null = await readKeyring(
    env,
    token.keyringId,
    token.keyringSecret,
  );
  if (keyring === null) {
    return unauthorizedResponse(origin, "Waybook session expired or invalid");
  }

  const entryByTripId = new Map<string, KeyringTripEntry>(
    keyring.trips.map((entry) => [entry.tripId, entry]),
  );
  const plan = analyzePayloadTripPlan(body);
  const toLoad: KeyringTripEntry[] = plan.loadAll
    ? [...keyring.trips]
    : [...plan.tripIds]
        .map((id) => entryByTripId.get(id))
        .filter((entry): entry is KeyringTripEntry => entry !== undefined);

  const beforeTrips = new Map<string, Trip>();
  const latestSeqByTripId = new Map<string, number>();
  const revokedTripIds = new Set<string>();

  await Promise.all(
    toLoad.map(async (entry) => {
      const loaded = await loadTripFromMailbox(env, entry.tripId, entry.shareKey);
      if (loaded.status === "revoked") {
        revokedTripIds.add(entry.tripId);
        return;
      }
      if (loaded.status === "ok" && loaded.trip !== null) {
        beforeTrips.set(entry.tripId, loaded.trip);
        latestSeqByTripId.set(entry.tripId, loaded.latestSeq);
      }
    }),
  );

  const ephemeral = createMultiTripEphemeralStore(beforeTrips, {
    allowCreate: true,
    revokedTripIds,
  });

  const remoteSync: WaybookSyncApi = {
    getStatus(tripId?: string): SyncTripStatusSummary[] {
      const currentKeyring = keyring!;
      const targets =
        tripId !== undefined
          ? currentKeyring.trips.filter((entry) => entry.tripId === tripId)
          : currentKeyring.trips;
      return targets.map((entry) => {
        const revoked = revokedTripIds.has(entry.tripId);
        return {
          tripId: entry.tripId,
          relayUrl: origin,
          state: revoked ? "revoked" : "synced",
          confirmedSeq: latestSeqByTripId.get(entry.tripId) ?? 0,
          pendingCount: 0,
          ...(entry.ownerToken !== undefined ? { isOwner: true } : {}),
          ...(revoked ? { error: "Sharing was revoked by the owner" } : {}),
        };
      });
    },

    async joinTrip(input: {
      shareLink: string;
      relayUrl?: string;
    }): Promise<SyncTripStatusSummary> {
      const hash = extractShareHash(input.shareLink);
      const parsed = parseShareLink(hash);
      if (parsed === null) {
        throw new Error(
          "Invalid Waybook share link. Paste the full link containing #share/<tripId>/<key>.",
        );
      }
      const loaded = await loadTripFromMailbox(env, parsed.tripId, parsed.key);
      if (loaded.status === "revoked") {
        throw new Error(
          "That share link is not active or was revoked. Open the trip in Waybook, enable sharing, and paste a fresh link.",
        );
      }
      if (loaded.status !== "ok" || loaded.trip === null) {
        throw new Error(
          "Could not decrypt trip from that share link. Confirm the full link was copied including the fragment after #share/.",
        );
      }

      const newEntry: KeyringTripEntry = {
        tripId: parsed.tripId,
        shareKey: parsed.key,
        addedAt: new Date().toISOString(),
      };
      const updated = upsertKeyringTrip(keyring!, newEntry);
      await writeKeyring(env, token.keyringId, token.keyringSecret, updated);
      keyring = updated;
      entryByTripId.set(newEntry.tripId, newEntry);
      revokedTripIds.delete(newEntry.tripId);
      beforeTrips.set(loaded.trip.id, loaded.trip);
      latestSeqByTripId.set(loaded.trip.id, loaded.latestSeq);
      ephemeral.setTrip(loaded.trip);

      return {
        tripId: loaded.trip.id,
        relayUrl: origin,
        state: "synced",
        confirmedSeq: loaded.latestSeq,
        pendingCount: 0,
      };
    },

    async enableSync(): Promise<SyncTripStatusSummary & { shareLink: string }> {
      throw new Error(
        "Trips created through remote Waybook MCP are already live-synced automatically.",
      );
    },

    async disableSync(tripId: string): Promise<void> {
      const updated = removeKeyringTrip(keyring!, tripId);
      await writeKeyring(env, token.keyringId, token.keyringSecret, updated);
      keyring = updated;
      entryByTripId.delete(tripId);
      beforeTrips.delete(tripId);
      ephemeral.deleteTripLocal(tripId);
    },

    async syncNow(): Promise<SyncTripStatusSummary[]> {
      return remoteSync.getStatus();
    },

    async onTripCreated(
      trip: Trip,
    ): Promise<{ shareLink: string; ownerShareLink?: string } | undefined> {
      const shareKey = generateShareKey();
      const ownerToken = generateOwnerToken();
      const roomId = await deriveRoomId(shareKey);
      const authToken = await deriveAuthToken(shareKey);
      const opPayload: SyncWirePayload = {
        kind: "op",
        tripId: trip.id,
        op: {
          opId: crypto.randomUUID(),
          author: "agent",
          authorLabel,
          label: `Created "${trip.title}"`,
          trip,
        },
      };
      const compressed = await compressPlaintext(JSON.stringify(opPayload));
      const ciphertext = await encryptEnvelope(shareKey, compressed, roomId);
      const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(roomId));
      const seedRes = await stub.fetch(
        new Request(INTERNAL_SEED_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            authToken,
            ownerToken,
            clientId: makeRemoteClientId(),
            ciphertext,
          }),
        }),
      );
      if (!seedRes.ok) {
        throw new Error(`Failed to initialize shared mailbox (${seedRes.status})`);
      }

      const newEntry: KeyringTripEntry = {
        tripId: trip.id,
        shareKey,
        ownerToken,
        addedAt: new Date().toISOString(),
      };
      const updated = upsertKeyringTrip(keyring!, newEntry);
      await writeKeyring(env, token.keyringId, token.keyringSecret, updated);
      keyring = updated;
      entryByTripId.set(newEntry.tripId, newEntry);
      // Record the seeded snapshot as baseline so a later edit in the same batch diffs cleanly.
      beforeTrips.set(trip.id, structuredClone(trip));
      latestSeqByTripId.set(trip.id, 1);

      return {
        shareLink: buildShareLink(origin, trip.id, shareKey),
        ownerShareLink: buildOwnerShareLink(origin, trip.id, shareKey, ownerToken),
      };
    },
  };

  const vault = createRemoteVaultBackend({
    env,
    getShareKey: (tripId) => entryByTripId.get(tripId)?.shareKey,
    getTrip: (tripId) => ephemeral.getTrip(tripId),
    getAllTrips: () => ephemeral.getAllTrips(),
  });

  const api: McpApi = {
    store: ephemeral.store,
    vault,
    sync: remoteSync,
    ownerName: token.ownerName,
    defaultAgentName: authorLabel,
  };
  registerMcpIdentityState(api, {
    clientName: token.clientName,
    explicitAgentName: authorLabel,
  });

  const result = await handleMcpJsonRpcPayload(body, api, {
    excludedTools: KEYRING_MCP_EXCLUDED_TOOLS,
  });

  // Push encrypted diffs for every modified trip back to its TripMailbox DO.
  for (const [tripId, beforeTrip] of beforeTrips) {
    const afterTrip = ephemeral.getTrip(tripId);
    const entry = entryByTripId.get(tripId);
    if (afterTrip === undefined || entry === undefined) {
      continue;
    }
    const pushed = await pushTripDiff({
      env,
      tripId,
      shareKey: entry.shareKey,
      beforeTrip,
      afterTrip,
      authorLabel,
      graph: ephemeral.getGraph(tripId),
    });
    if (!pushed.ok) {
      return mcpJsonResponse(rpcError(null, RPC_INTERNAL_ERROR, pushed.message), pushed.status);
    }
  }

  if (result === null) {
    return new Response(null, { status: 202, headers: mcpCorsHeaders() });
  }
  return mcpJsonResponse(result, 200);
}

async function handleLegacySingleTripMcpPost(
  body: unknown,
  token: LegacySingleTripAccessTokenPayload,
  origin: string,
  env: RelayEnv,
): Promise<Response> {
  const authorLabel = formatAgentActorLabel(token.clientName, token.ownerName);

  if (!payloadRequiresSync(body)) {
    const ephemeral = createMultiTripEphemeralStore(new Map(), { allowCreate: false });
    const api: McpApi = {
      store: ephemeral.store,
      ownerName: token.ownerName,
      defaultAgentName: authorLabel,
    };
    registerMcpIdentityState(api, {
      clientName: token.clientName,
      explicitAgentName: authorLabel,
    });
    const result = await handleMcpJsonRpcPayload(body, api, {
      excludedTools: LEGACY_SINGLE_TRIP_EXCLUDED_TOOLS,
    });
    if (result === null) {
      return new Response(null, { status: 202, headers: mcpCorsHeaders() });
    }
    return mcpJsonResponse(result, 200);
  }

  const loaded = await loadTripFromMailbox(env, token.tripId, token.shareKey);
  if (loaded.status === "revoked") {
    return unauthorizedResponse(origin, "Trip sharing was revoked");
  }
  if (loaded.status !== "ok") {
    return mcpJsonResponse(
      rpcError(
        null,
        RPC_INTERNAL_ERROR,
        `Mailbox sync failed with status ${loaded.httpStatus ?? 502}`,
      ),
      502,
    );
  }

  const initialMap = new Map<string, Trip>();
  if (loaded.trip !== null) {
    initialMap.set(loaded.trip.id, loaded.trip);
  }
  const ephemeral = createMultiTripEphemeralStore(initialMap, { allowCreate: false });
  const vault = createRemoteVaultBackend({
    env,
    getShareKey: (tripId) => (tripId === token.tripId ? token.shareKey : undefined),
    getTrip: (tripId) => ephemeral.getTrip(tripId),
    getAllTrips: () => ephemeral.getAllTrips(),
  });

  const api: McpApi = {
    store: ephemeral.store,
    vault,
    ownerName: token.ownerName,
    defaultAgentName: authorLabel,
  };
  registerMcpIdentityState(api, {
    clientName: token.clientName,
    explicitAgentName: authorLabel,
  });

  const result = await handleMcpJsonRpcPayload(body, api, {
    excludedTools: LEGACY_SINGLE_TRIP_EXCLUDED_TOOLS,
  });

  const afterTrip = ephemeral.getTrip(token.tripId);
  if (loaded.trip !== null && afterTrip !== undefined) {
    const pushed = await pushTripDiff({
      env,
      tripId: token.tripId,
      shareKey: token.shareKey,
      beforeTrip: loaded.trip,
      afterTrip,
      authorLabel,
      graph: ephemeral.getGraph(token.tripId),
    });
    if (!pushed.ok) {
      if (pushed.status === 401) {
        return unauthorizedResponse(origin, pushed.message);
      }
      return mcpJsonResponse(rpcError(null, RPC_INTERNAL_ERROR, pushed.message), pushed.status);
    }
  }

  if (result === null) {
    return new Response(null, { status: 202, headers: mcpCorsHeaders() });
  }
  return mcpJsonResponse(result, 200);
}

export async function handleRemoteMcpRequest(request: Request, env: RelayEnv): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }
  if (request.method === "DELETE") {
    return new Response(null, { status: 204, headers: mcpCorsHeaders() });
  }
  if (request.method === "GET") {
    return new Response(null, {
      status: 405,
      headers: {
        allow: "POST, DELETE, OPTIONS",
        ...mcpCorsHeaders(),
      },
    });
  }
  if (request.method !== "POST") {
    return new Response(null, {
      status: 405,
      headers: {
        allow: "POST, DELETE, OPTIONS",
        ...mcpCorsHeaders(),
      },
    });
  }

  const secret = env.MCP_TOKEN_SECRET;
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    return oauthNotConfiguredResponse();
  }

  const url = new URL(request.url);
  const { origin } = url;

  const bearerToken = extractBearerToken(request.headers.get("authorization"));
  if (bearerToken === null) {
    return unauthorizedResponse(origin);
  }

  const token = await unsealAccessToken(secret, bearerToken);
  if (token === null) {
    return unauthorizedResponse(origin);
  }

  if (token.resource !== undefined) {
    const expectedResource = normalizeResourceUri(`${origin}/mcp`);
    if (normalizeResourceUri(token.resource) !== expectedResource) {
      return unauthorizedResponse(origin, "Token audience does not match this MCP endpoint");
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return mcpJsonResponse(rpcError(null, RPC_PARSE_ERROR, "Invalid JSON"), 400);
  }

  if (token.keyringId !== undefined && token.keyringSecret !== undefined) {
    return handleKeyringMcpPost(body, token, origin, env);
  }
  return handleLegacySingleTripMcpPost(body, token, origin, env);
}
