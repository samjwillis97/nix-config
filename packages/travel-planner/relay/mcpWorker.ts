// Stateless Streamable HTTP remote MCP endpoint for Waybook on Cloudflare Workers.
// Decrypts the target shared trip in RAM per request, runs the shared MCP JSON-RPC
// core against an ephemeral Store, and encrypts+pushes any resulting patch back to
// TripMailbox so connected browser peers see it live.
// Uses only Web Standard APIs (zero Node built-ins).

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
  compressPlaintext,
  decompressPlaintext,
  decryptBinaryEnvelope,
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptBinaryEnvelope,
  encryptEnvelope,
} from "../src/syncCrypto.ts";
import type { RelayMessageItem } from "../src/syncProtocol.ts";
import { applyPatch, diffTrips, isEmptyPatch, type TripPatch } from "../src/tripPatch.ts";
import type { Trip, TripAttachment } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import type { VaultAttachmentMeta, VaultAttachmentRecord, VaultBackend } from "../src/vault.ts";
import type { RelayEnv } from "./index.ts";
import { normalizeResourceUri, oauthNotConfiguredResponse, unsealAccessToken } from "./oauth.ts";

const MIN_SECRET_LENGTH = 32;
const INTERNAL_SYNC_URL = "https://mailbox.internal/internal/sync";
const INTERNAL_PUSH_URL = "https://mailbox.internal/internal/push";
const INTERNAL_ATTACHMENTS_PREFIX = "https://mailbox.internal/internal/attachments/";
const AUTH_HEADER_NAME = "x-waybook-auth";
const TRIP_RESOURCE_PREFIX = "waybook://trips/";

const REMOTE_MCP_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "waybook_create_trip",
  "waybook_import_trip",
  "waybook_delete_trip",
  "waybook_join_trip",
  "waybook_enable_sync",
  "waybook_disable_sync",
  "waybook_sync_status",
  "waybook_sync_now",
]);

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

function createEphemeralStore(initialTrip: Trip | null): {
  store: Store;
  getTrip: () => Trip | null;
  getGraph: (tripId: string) => UndoGraph | null;
} {
  let trip: Trip | null = initialTrip === null ? null : structuredClone(initialTrip);
  const graphs = new Map<string, UndoGraph>();

  const store: Store = {
    async list(): Promise<Trip[]> {
      return trip === null ? [] : [structuredClone(trip)];
    },
    async get(id: string): Promise<Trip> {
      if (trip === null || trip.id !== id) {
        throw new Error(`Missing trip: ${id}`);
      }
      return structuredClone(trip);
    },
    async put(nextTrip: Trip, expectedRevision: number | null): Promise<void> {
      const canonical = validateTrip(nextTrip);
      if (trip === null || canonical.id !== trip.id) {
        throw new Error(`Missing trip: ${canonical.id}`);
      }
      if (expectedRevision === null) {
        throw new Error(`Trip already exists: ${canonical.id}`);
      }
      if (trip.revision !== expectedRevision) {
        throw new Error(
          `Stale revision for trip ${canonical.id}: expected ${expectedRevision}, found ${trip.revision}`,
        );
      }
      trip = canonical;
    },
    async remove(id: string): Promise<void> {
      throw new Error(`Deleting shared trip ${id} is not supported via remote MCP.`);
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
    getTrip: () => trip,
    getGraph: (tripId: string) => graphs.get(tripId) ?? null,
  };
}

function tripAttachmentToVaultMeta(tripId: string, att: TripAttachment): VaultAttachmentMeta {
  return {
    id: att.id,
    tripId,
    entryId: att.entryId,
    name: att.name,
    mimeType: att.mimeType,
    sizeBytes: att.sizeBytes,
    addedAt: att.addedAt,
    ...(att.addedBy === undefined ? {} : { addedBy: att.addedBy }),
  };
}

function createRemoteVaultBackend(params: {
  stub: ReturnType<RelayEnv["TRIP_MAILBOX"]["get"]>;
  roomId: string;
  shareKey: string;
  authToken: string;
  getTrip: () => Trip | null;
}): VaultBackend {
  const pendingMeta = new Map<string, VaultAttachmentMeta>();
  const attachmentUrl = (id: string): string =>
    `${INTERNAL_ATTACHMENTS_PREFIX}${encodeURIComponent(id)}`;

  return {
    async put(record: VaultAttachmentRecord): Promise<void> {
      const bytes = new Uint8Array(await record.blob.arrayBuffer());
      const encrypted = await encryptBinaryEnvelope(
        params.shareKey,
        bytes,
        params.roomId,
        record.id,
      );
      const res = await params.stub.fetch(
        new Request(attachmentUrl(record.id), {
          method: "PUT",
          headers: {
            [AUTH_HEADER_NAME]: params.authToken,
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
    },

    async get(id: string): Promise<VaultAttachmentRecord | null> {
      const res = await params.stub.fetch(
        new Request(attachmentUrl(id), {
          method: "GET",
          headers: {
            [AUTH_HEADER_NAME]: params.authToken,
          },
        }),
      );
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new Error(
          `Failed to download encrypted attachment (${res.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
        );
      }
      const encrypted = new Uint8Array(await res.arrayBuffer());
      const decrypted = await decryptBinaryEnvelope(params.shareKey, encrypted, params.roomId, id);
      const trip = params.getTrip();
      const manifestItem = trip?.attachments?.find((att) => att.id === id);
      const meta =
        trip !== null && manifestItem !== undefined
          ? tripAttachmentToVaultMeta(trip.id, manifestItem)
          : pendingMeta.get(id);
      if (meta === undefined) {
        return null;
      }
      return {
        ...meta,
        blob: new Blob([decrypted], { type: meta.mimeType }),
      };
    },

    async listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]> {
      const trip = params.getTrip();
      if (trip === null || trip.id !== tripId) {
        return [];
      }
      return (trip.attachments ?? [])
        .filter((att) => att.entryId === entryId)
        .map((att) => tripAttachmentToVaultMeta(trip.id, att));
    },

    async listByTrip(tripId: string): Promise<VaultAttachmentMeta[]> {
      const trip = params.getTrip();
      if (trip === null || trip.id !== tripId) {
        return [];
      }
      return (trip.attachments ?? []).map((att) => tripAttachmentToVaultMeta(trip.id, att));
    },

    async delete(id: string): Promise<void> {
      pendingMeta.delete(id);
      const res = await params.stub.fetch(
        new Request(attachmentUrl(id), {
          method: "DELETE",
          headers: {
            [AUTH_HEADER_NAME]: params.authToken,
          },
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
      // Single-trip remote MCP tokens cannot delete trips.
    },
  };
}

function makeRemoteClientId(): string {
  return `mcp-remote-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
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

  const authorLabel = formatAgentActorLabel(token.clientName, token.ownerName);

  if (!payloadRequiresSync(body)) {
    const ephemeral = createEphemeralStore(null);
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
      excludedTools: REMOTE_MCP_EXCLUDED_TOOLS,
    });
    if (result === null) {
      return new Response(null, { status: 202, headers: mcpCorsHeaders() });
    }
    return mcpJsonResponse(result, 200);
  }

  const roomId = await deriveRoomId(token.shareKey);
  const authToken = await deriveAuthToken(token.shareKey);
  const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(roomId));

  const syncRes = await stub.fetch(
    new Request(INTERNAL_SYNC_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authToken, lastSeq: 0 }),
    }),
  );

  if (syncRes.status === 401) {
    return unauthorizedResponse(origin, "Trip sharing was revoked");
  }
  if (!syncRes.ok) {
    return mcpJsonResponse(
      rpcError(null, RPC_INTERNAL_ERROR, `Mailbox sync failed with status ${syncRes.status}`),
      502,
    );
  }

  const syncData = (await syncRes.json()) as SyncResponseBody;
  const beforeTrip = await replayMailboxTrip(syncData, token.tripId, token.shareKey, roomId);
  const ephemeral = createEphemeralStore(beforeTrip);
  const vault = createRemoteVaultBackend({
    stub,
    roomId,
    shareKey: token.shareKey,
    authToken,
    getTrip: ephemeral.getTrip,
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
    excludedTools: REMOTE_MCP_EXCLUDED_TOOLS,
  });

  const afterTrip = ephemeral.getTrip();
  if (beforeTrip !== null && afterTrip !== null) {
    const patch = diffTrips(beforeTrip, afterTrip);
    if (!isEmptyPatch(patch)) {
      const graph = ephemeral.getGraph(token.tripId);
      const headNode = graph === null ? undefined : graph.nodes[graph.headId];
      const label =
        headNode !== undefined && headNode.label !== "" && headNode.label !== "Initial state"
          ? headNode.label
          : undefined;
      const opPayload: SyncWirePayload = {
        kind: "op",
        tripId: token.tripId,
        op: {
          opId: crypto.randomUUID(),
          author: "agent",
          authorLabel,
          ...(label === undefined ? {} : { label }),
          patch,
        },
      };
      const compressed = await compressPlaintext(JSON.stringify(opPayload));
      const ciphertext = await encryptEnvelope(token.shareKey, compressed, roomId);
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
        return unauthorizedResponse(origin, "Trip sharing was revoked");
      }
      if (pushRes.status === 429) {
        return mcpJsonResponse(
          rpcError(null, RPC_INTERNAL_ERROR, "Room write rate limit exceeded"),
          429,
        );
      }
      if (!pushRes.ok) {
        return mcpJsonResponse(
          rpcError(null, RPC_INTERNAL_ERROR, `Mailbox push failed with status ${pushRes.status}`),
          502,
        );
      }
    }
  }

  if (result === null) {
    return new Response(null, { status: 202, headers: mcpCorsHeaders() });
  }
  return mcpJsonResponse(result, 200);
}
