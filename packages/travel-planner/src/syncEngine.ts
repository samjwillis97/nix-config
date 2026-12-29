// Multi-device encrypted trip sync over the blind mailbox client.
//
// The relay's sequence numbers are the single order of edits. Each device keeps
// the confirmed trip (every op the relay has ordered so far) plus its own
// pending ops, and shows confirmed + pending. When another device's op arrives,
// the device applies the op to the confirmed trip and replays its pending ops
// on top, so all devices converge without the relay reading anything.
//
// Local edits are found by diffing the store against the last synced view. That
// covers every writer: the outline, undo, restore, WebMCP and the bridge.

import type { Agent } from "./agent.ts";
import { validateTrip } from "./model.ts";
import type { Store } from "./store.ts";
import {
  ROOM_REVOKED_ERROR,
  createBlindSyncClient,
  type BlindSyncClient,
  type SyncStatus,
  type WebSocketLike,
} from "./syncClient.ts";
import {
  buildOwnerShareLink,
  buildReadOnlyShareLink,
  buildShareLink,
  generateOwnerToken,
  generateShareKey,
  generateWriteToken,
  hashWriteToken,
} from "./syncCrypto.ts";
import { RELAY_ERROR_UNAUTHORIZED, type SyncRole } from "./syncProtocol.ts";
import { applyPatch, diffTrips, isEmptyPatch, type TripPatch } from "./tripPatch.ts";
import type { Trip } from "./types.ts";

export const COMPACT_EVERY_OPS = 40;
const SYNC_RECORD_PREFIX = "waybook-sync:";
// Wait for the undo graph write that follows each store write, because the
// graph names the author of the edit.
const LOCAL_CHANGE_SETTLE_MS = 100;

const MAX_SEEN_OP_IDS = 500;
const MAX_SEEN_DEVICES = 50;
const MAX_WRITE_ATTEMPTS = 5;
const REVOKE_TIMEOUT_MS = 5_000;
const ROTATE_ACK_TIMEOUT_MS = 10_000;
const FLUSH_TIMEOUT_MS = 5_000;
const OP_POLL_INTERVAL_MS = 25;
const EPHEMERAL_THROTTLE_MS = 80;
const PEER_CURSOR_TTL_MS = 8_000;
const WHISPER_TTL_MS = 5_000;
const PEER_PRUNE_INTERVAL_MS = 1_500;
const MAX_WHISPER_CHARS = 180;
const PEER_COLORS = [
  "#0f766e", // deep teal (AA on white)
  "#1d4ed8", // royal blue
  "#b45309", // warm amber-brown
  "#7c3aed", // violet
  "#be123c", // rose
  "#0369a1", // ocean blue
] as const;
const OP_KIND = "op" as const;
const SNAPSHOT_KIND = "snapshot" as const;
const MISSING_SNAPSHOT_ERROR =
  "Shared trip was not found on the relay. Open it on the device that shared it, then try again.";
const RELAY_URL_REQUIRED_ERROR = "Relay URL is required";
const INVALID_SHARE_LINK_ERROR = "Invalid share link";
const MALFORMED_PAYLOAD_ERROR = "Received a malformed sync payload";
const MISMATCHED_TRIP_ERROR = "Sync payload belongs to a different trip";
const WRITE_CONTENTION_ERROR = "Trip changed too quickly to sync; retrying";
const REJECTED_EDIT_ERROR = "An edit conflicted with another device and was skipped";
const SYNC_STOPPED_ERROR = "Sync stopped before the shared trip arrived";
const MISSING_TRIP_ERROR = "Trip not found locally";
const MISSING_SYNC_CONFIG_ERROR = "Trip is not currently synced";
const OWNER_REQUIRED_ERROR = "Only the trip owner can stop sharing or replace the link";
const ROTATE_TIMEOUT_ERROR = "Could not confirm new shared room before rotating link";
const RESTORE_LABEL = "Restored version";
const REMOTE_EDIT_LABEL = "Synced edit";
const JOINED_LABEL = "Joined shared trip";
const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

type SyncAuthor = "user" | "agent";

export interface SyncDeviceSummary {
  clientId: string;
  label: string;
  author: SyncAuthor;
  lastSeenAt: string;
  isOwner?: boolean;
}

interface EphemeralPresencePayload {
  kind: "cursor" | "whisper" | "hover" | "leave";
  lat: number;
  lon: number;
  text?: string;
  entryId?: string;
  name?: string;
  color?: string;
  ts: number;
}

interface PeerPresence {
  clientId: string;
  name: string;
  color: string;
  lat: number;
  lon: number;
  entryId?: string;
  whisperText?: string;
  whisperExpiresAt?: number;
  updatedAt: number;
}

interface OpAttribution {
  author: SyncAuthor;
  authorLabel?: string;
  label?: string;
}

// One ordered edit. The first op of a room carries the whole trip.
type SyncOp = OpAttribution & { opId: string } & (
    | { trip: Trip; patch?: undefined }
    | { patch: TripPatch; trip?: undefined }
  );

type SyncPayload =
  | { kind: typeof OP_KIND; tripId: string; op: SyncOp }
  | {
      kind: typeof SNAPSHOT_KIND;
      tripId: string;
      trip: Trip;
      seenOpIds: string[];
      author?: SyncAuthor;
      authorLabel?: string;
    };

interface PendingOp {
  localId: string;
  ciphertext: string;
  op: SyncOp;
}

// Confirmed trip, cursor and pending ops live in one record so that a crash can
// never save one without the others.
export interface PersistedSyncConfig {
  tripId: string;
  shareKey: string;
  relayUrl: string;
  clientId: string;
  ownerToken?: string;
  writeToken?: string;
  role?: SyncRole;
  seenDevices?: Record<string, SyncDeviceSummary>;
  confirmed: Trip | null;
  confirmedSeq: number;
  compactedSeq: number;
  pending: PendingOp[];
  seenOpIds: string[];
}

export interface KeyValueStorage {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type SyncEngineEvent =
  | { type: "status"; tripId: string; status: SyncStatus }
  | ({ type: "remote-applied"; tripId: string } & OpAttribution)
  | { type: "presence"; tripId: string; peers: PeerPresence[] }
  | { type: "error"; tripId: string; message: string };

export interface SyncManagerOptions {
  store: Store;
  // Shared with the app so both see the same undo history.
  agent: Agent;
  storage: KeyValueStorage;
  createSocket?: (url: string) => WebSocketLike;
  onEvent?: (event: SyncEngineEvent) => void;
  // Called when the relay reports permanent revocation for a trip room.
  onRevoked?: (tripId: string) => void;
  // Resolves the local human actor label for attribution when a node omits one.
  getLocalAuthorLabel?: () => string | undefined;
}

interface JoinSharedTripInput {
  tripId: string;
  shareKey: string;
  relayUrl: string;
  ownerToken?: string;
  writeToken?: string;
  readOnly?: boolean;
}

export interface SyncManager {
  enableTripSync(trip: Trip, relayUrl: string): Promise<PersistedSyncConfig>;
  joinSharedTrip(input: JoinSharedTripInput): Promise<void>;
  disableTripSync(tripId: string): void;
  // Semantic alias for disableTripSync: disconnects locally without touching the relay.
  leaveSharedTrip(tripId: string): void;
  // Authenticates and wipes the shared relay mailbox for everyone, then disconnects locally.
  stopSharingForEveryone(tripId: string): Promise<void>;
  // Moves the trip to a fresh shareKey/room, confirms snapshot upload, and revokes the old mailbox.
  rotateShareLink(tripId: string, origin: string): Promise<PersistedSyncConfig>;
  // Captures local edits and waits for queued ops to clear while connected.
  flush(tripId?: string): Promise<void>;
  // Captures local edits and immediately attempts reconnection for lagging/offline sockets.
  syncNow(tripId?: string): Promise<void>;
  // Immediately retries socket connection on all active runtimes.
  reconnectNow(): void;
  // Connects every trip shared from this browser, reloading saved state.
  resumeAll(): Promise<void>;
  // Checks every connection after the device may have slept or roamed.
  wake(): void;
  // Disconnects without forgetting shared trips; resumeAll reconnects.
  suspend(): void;
  getStatus(tripId: string): SyncStatus | null;
  getConfig(tripId: string): PersistedSyncConfig | null;
  getShareLink(tripId: string, origin: string): string | null;
  getReadOnlyShareLink(tripId: string, origin: string): string | null;
  getRole(tripId: string): SyncRole;
  isTripOwner(tripId: string): boolean;
  getCoOwnerLink(tripId: string, origin: string): string | null;
  getSeenDevices(tripId: string): SyncDeviceSummary[];
  // Broadcasts an encrypted ephemeral cursor/whisper/hover packet (suppressed when solo).
  sendPresence(tripId: string, payload: Omit<EphemeralPresencePayload, "ts">): void;
  // Returns currently live peer cursors for a trip.
  getPeers(tripId: string): PeerPresence[];
}

interface JoinWaiter {
  resolve(): void;
  reject(error: Error): void;
}

interface TripRuntime {
  config: PersistedSyncConfig;
  client: BlindSyncClient;
  // Runs local captures and remote ops one at a time.
  queue: Promise<void>;
  isActive: boolean;
  joinWaiter: JoinWaiter | null;
  peers: Map<string, PeerPresence>;
  lastCursorSentAt: number;
  pruneTimer: ReturnType<typeof setInterval> | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function errorMessageFrom(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function syncConfigKey(tripId: string): string {
  return `${SYNC_RECORD_PREFIX}${tripId}`;
}

// Loads one trip's sync record, returning null when absent or unreadable.
export function loadSyncConfig(
  storage: KeyValueStorage,
  tripId: string,
): PersistedSyncConfig | null {
  const raw = storage.getItem(syncConfigKey(tripId));
  if (raw === null) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !isRecord(parsed) ||
      parsed.tripId !== tripId ||
      !isNonEmptyString(parsed.shareKey) ||
      !isNonEmptyString(parsed.clientId) ||
      !isNonEmptyString(parsed.relayUrl) ||
      !Number.isSafeInteger(parsed.confirmedSeq) ||
      !Array.isArray(parsed.pending) ||
      !Array.isArray(parsed.seenOpIds)
    ) {
      return null;
    }

    const config = parsed as unknown as PersistedSyncConfig;
    const ownerToken = isNonEmptyString(parsed.ownerToken) ? parsed.ownerToken : undefined;
    const writeToken = isNonEmptyString(parsed.writeToken) ? parsed.writeToken : undefined;
    const role: SyncRole | undefined =
      parsed.role === "editor" || parsed.role === "viewer" ? parsed.role : undefined;
    const seenDevices = isRecord(parsed.seenDevices)
      ? (parsed.seenDevices as unknown as Record<string, SyncDeviceSummary>)
      : undefined;
    return {
      ...config,
      ...(ownerToken === undefined ? { ownerToken: undefined } : { ownerToken }),
      ...(writeToken === undefined ? { writeToken: undefined } : { writeToken }),
      ...(role === undefined ? { role: undefined } : { role }),
      ...(seenDevices === undefined ? { seenDevices: undefined } : { seenDevices }),
      confirmed: config.confirmed === null ? null : validateTrip(config.confirmed),
    };
  } catch {
    return null;
  }
}

function saveSyncConfig(storage: KeyValueStorage, config: PersistedSyncConfig): void {
  storage.setItem(syncConfigKey(config.tripId), JSON.stringify(config));
}

export function removeSyncConfig(storage: KeyValueStorage, tripId: string): void {
  storage.removeItem(syncConfigKey(tripId));
}

// Lists every trip that has a sync record in this browser.
export function listSyncedTripIds(storage: KeyValueStorage): string[] {
  const tripIds: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(SYNC_RECORD_PREFIX)) {
      tripIds.push(key.slice(SYNC_RECORD_PREFIX.length));
    }
  }

  return tripIds;
}

// Normalizes a relay URL to a websocket scheme and strips trailing slashes.
export function normalizeRelayUrl(raw: string): string {
  return raw
    .trim()
    .replace(/^http(s?):\/\//i, "ws$1://")
    .replace(/\/+$/, "");
}

// Uses the page's own host as the relay, except on local or plain HTTP origins
// where no relay is deployed.
export function defaultRelayUrlFromLocation(loc: {
  protocol: string;
  host: string;
  hostname: string;
}): string {
  const hostname = loc.hostname.toLowerCase();
  const isLocal = LOCAL_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost");
  if (loc.protocol !== "https:" || hostname === "" || isLocal) {
    return "";
  }

  return `wss://${loc.host}`;
}

// Applies one op. An op that produces an invalid trip is skipped, and because
// the check is deterministic every device skips the same op.
function applyOp(trip: Trip | null, op: SyncOp): Trip | null {
  if (op.trip !== undefined) {
    return trip ?? op.trip;
  }

  if (trip === null) {
    return null;
  }

  try {
    return applyPatch(trip, op.patch);
  } catch {
    return trip;
  }
}

// Computes the trip this device should show: confirmed plus pending ops.
function viewOf(config: PersistedSyncConfig): Trip | null {
  let view = config.confirmed;
  for (const { op } of config.pending) {
    view = applyOp(view, op);
  }

  return view;
}

// Parses one decrypted payload, returning null when malformed.
function parsePayload(plaintext: string): SyncPayload | null {
  try {
    const parsed: unknown = JSON.parse(plaintext);
    if (!isRecord(parsed) || !isNonEmptyString(parsed.tripId)) {
      return null;
    }

    if (parsed.kind === SNAPSHOT_KIND && Array.isArray(parsed.seenOpIds)) {
      validateTrip(parsed.trip);
      if (parsed.author !== undefined && parsed.author !== "user" && parsed.author !== "agent") {
        return null;
      }
      if (parsed.authorLabel !== undefined && typeof parsed.authorLabel !== "string") {
        return null;
      }
      return parsed as unknown as SyncPayload;
    }

    const op = parsed.op;
    if (parsed.kind !== OP_KIND || !isRecord(op) || !isNonEmptyString(op.opId)) {
      return null;
    }

    if (op.author !== "user" && op.author !== "agent") {
      return null;
    }

    if (op.trip !== undefined) {
      validateTrip(op.trip);
    } else if (!isRecord(op.patch)) {
      return null;
    }

    return parsed as unknown as SyncPayload;
  } catch {
    return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Deterministically assigns an accessible peer accent color from a clientId.
function colorForClientId(clientId: string): string {
  let hash = 0;
  for (let i = 0; i < clientId.length; i += 1) {
    hash = ((hash << 5) - hash + clientId.charCodeAt(i)) | 0;
  }
  return PEER_COLORS[Math.abs(hash) % PEER_COLORS.length];
}

// Validates and normalizes an incoming decrypted ephemeral presence payload.
function parseEphemeralPayload(plaintext: string): EphemeralPresencePayload | null {
  try {
    const parsed: unknown = JSON.parse(plaintext);
    if (!isRecord(parsed)) {
      return null;
    }
    const kind = parsed.kind;
    if (kind !== "cursor" && kind !== "whisper" && kind !== "hover" && kind !== "leave") {
      return null;
    }
    const lat = parsed.lat;
    const lon = parsed.lon;
    if (
      typeof lat !== "number" ||
      !Number.isFinite(lat) ||
      lat < -90 ||
      lat > 90 ||
      typeof lon !== "number" ||
      !Number.isFinite(lon) ||
      lon < -180 ||
      lon > 180
    ) {
      return null;
    }
    const ts = typeof parsed.ts === "number" && Number.isFinite(parsed.ts) ? parsed.ts : Date.now();
    const text =
      typeof parsed.text === "string" ? parsed.text.trim().slice(0, MAX_WHISPER_CHARS) : undefined;
    const entryId =
      typeof parsed.entryId === "string" && parsed.entryId.length > 0
        ? parsed.entryId.slice(0, 128)
        : undefined;
    const name =
      typeof parsed.name === "string" && parsed.name.trim().length > 0
        ? parsed.name.trim().slice(0, 48)
        : undefined;
    const color =
      typeof parsed.color === "string" && /^#[0-9a-fA-F]{6}$/.test(parsed.color)
        ? parsed.color
        : undefined;
    return {
      kind,
      lat,
      lon,
      ts,
      ...(text !== undefined && text.length > 0 ? { text } : {}),
      ...(entryId !== undefined ? { entryId } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(color !== undefined ? { color } : {}),
    };
  } catch {
    return null;
  }
}

export function createSyncManager(options: SyncManagerOptions): SyncManager {
  const { store, agent, storage } = options;
  const runtimes = new Map<string, TripRuntime>();
  let captureTimer: ReturnType<typeof setTimeout> | null = null;

  function localAuthorLabel(): string | undefined {
    const raw = options.getLocalAuthorLabel?.();
    if (raw === undefined) {
      return undefined;
    }
    const trimmed = raw.trim();
    return trimmed === "" ? undefined : trimmed;
  }

  function emitError(tripId: string, message: string): void {
    options.onEvent?.({ type: "error", tripId, message });
  }

  // Persists a runtime unless another tab has taken over its record.
  function save(runtime: TripRuntime): void {
    if (runtime.isActive) {
      saveSyncConfig(storage, runtime.config);
    }
  }

  // Runs a task after all earlier work for the trip and reports its failure.
  function enqueue(runtime: TripRuntime, task: () => Promise<unknown>): Promise<void> {
    runtime.queue = runtime.queue
      .then(async () => {
        if (runtime.isActive) {
          await task();
        }
      })
      .catch((error: unknown) => {
        emitError(runtime.config.tripId, errorMessageFrom(error));
      });
    return runtime.queue;
  }

  // Reads the stored trip directly by ID, separating "deleted" from storage failures.
  async function readStored(tripId: string): Promise<Trip | null> {
    try {
      return await store.get(tripId);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Missing trip:")) {
        return null;
      }

      throw error;
    }
  }

  async function readHistoryHead(tripId: string) {
    const graph = await agent.getHistoryGraph(tripId);
    return graph.nodes[graph.headId];
  }

  // Names the author of the latest local edit from the undo graph.
  async function readAttribution(trip: Trip): Promise<OpAttribution> {
    let head = await readHistoryHead(trip.id);

    // The graph write follows the store write, so give it time to land.
    if (head?.snapshot.revision !== trip.revision) {
      await delay(LOCAL_CHANGE_SETTLE_MS);
      head = await readHistoryHead(trip.id);
    }

    // Restoring an old version moves the head without adding a node, so the
    // author of that old node did not make this change.
    if (head === undefined || head.snapshot.revision !== trip.revision) {
      const authorLabel = localAuthorLabel();
      return {
        author: "user",
        ...(authorLabel === undefined ? {} : { authorLabel }),
        label: RESTORE_LABEL,
      };
    }

    const author: SyncAuthor = head.author === "agent" ? "agent" : "user";
    const authorLabel =
      head.authorLabel?.trim() || (author === "agent" ? undefined : localAuthorLabel());
    return {
      author,
      ...(authorLabel === undefined ? {} : { authorLabel }),
      label: head.label,
    };
  }

  // Tracks collaborator/device activity from encrypted ops without revealing anything to the relay.
  function recordSeenDevice(
    config: PersistedSyncConfig,
    info: {
      clientId: string;
      author: SyncAuthor;
      authorLabel?: string;
      isOwner?: boolean;
      timestampMs?: number;
    },
  ): void {
    const trimmedLabel = info.authorLabel?.trim();
    const label =
      trimmedLabel && trimmedLabel.length > 0
        ? trimmedLabel
        : info.author === "agent"
          ? "AI Agent"
          : info.clientId;
    const key = trimmedLabel && trimmedLabel.length > 0 ? trimmedLabel : info.clientId;
    const lastSeenAt = new Date(info.timestampMs ?? Date.now()).toISOString();
    const nextDevices: Record<string, SyncDeviceSummary> = { ...config.seenDevices };
    const previous = nextDevices[key];
    const isOwner = previous?.isOwner === true || info.isOwner === true;
    nextDevices[key] = {
      clientId: info.clientId,
      label,
      author: info.author,
      lastSeenAt:
        previous !== undefined && previous.lastSeenAt > lastSeenAt
          ? previous.lastSeenAt
          : lastSeenAt,
      ...(isOwner ? { isOwner: true } : {}),
    };

    const entries = Object.entries(nextDevices);
    if (entries.length > MAX_SEEN_DEVICES) {
      entries.sort((left, right) => right[1].lastSeenAt.localeCompare(left[1].lastSeenAt));
      config.seenDevices = Object.fromEntries(entries.slice(0, MAX_SEEN_DEVICES));
    } else {
      config.seenDevices = nextDevices;
    }
  }

  // Encrypts one op, records it as pending and sends it when connected.
  async function pushOp(runtime: TripRuntime, op: SyncOp): Promise<void> {
    const { config, client } = runtime;
    const payload: SyncPayload = { kind: OP_KIND, tripId: config.tripId, op };
    const localId = await client.push(JSON.stringify(payload));
    const queued = client.getOutbox().find((candidate) => candidate.localId === localId);
    config.pending.push({
      localId,
      ciphertext: queued?.ciphertext ?? "",
      op,
    });
    recordSeenDevice(config, {
      clientId: config.clientId,
      author: op.author,
      authorLabel: op.authorLabel,
      isOwner: isNonEmptyString(config.ownerToken),
    });
    save(runtime);
  }

  // Publishes whatever changed in the store since the last synced view, and
  // returns the stored trip that the capture covered.
  async function captureLocal(runtime: TripRuntime): Promise<Trip | null> {
    const { config, client } = runtime;
    // Viewers receive live updates but never push local mutations to the relay.
    if (config.role === "viewer" || client.getStatus().role === "viewer") {
      return readStored(config.tripId);
    }

    const stored = await readStored(config.tripId);
    const view = viewOf(config);
    if (view === null) {
      return stored;
    }

    // Deleting a trip locally only stops this device from syncing the trip.
    if (stored === null) {
      disableTripSync(config.tripId);
      return null;
    }

    await publishDiff(runtime, view, stored);
    return stored;
  }

  // Publishes the difference between two trips as one op.
  async function publishDiff(runtime: TripRuntime, before: Trip, after: Trip): Promise<void> {
    const patch = diffTrips(before, after);
    if (isEmptyPatch(patch)) {
      return;
    }

    await pushOp(runtime, {
      opId: crypto.randomUUID(),
      ...(await readAttribution(after)),
      patch,
    });
  }

  // Writes the current view over `captured`, the stored trip whose edits are
  // already published. The revision check rejects the write when an edit landed
  // after the capture; that edit is published and the write retried.
  async function writeView(
    runtime: TripRuntime,
    captured: Trip | null,
    attribution: OpAttribution,
  ): Promise<boolean> {
    const { config } = runtime;
    let base = captured;
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const view = viewOf(config);
      if (view === null) {
        return false;
      }

      if (base !== null && isEmptyPatch(diffTrips(base, view))) {
        return false;
      }

      try {
        await agent.adopt(view, base?.revision ?? null, attribution);
        return true;
      } catch (error) {
        const latest = await readStored(config.tripId);

        // Only a concurrent write is worth retrying.
        if (latest === null || latest.revision === base?.revision) {
          throw error;
        }

        if (base !== null) {
          await publishDiff(runtime, base, latest);
        }

        base = latest;
      }
    }

    throw new Error(WRITE_CONTENTION_ERROR);
  }

  function rememberOp(config: PersistedSyncConfig, opId: string): void {
    config.seenOpIds = [...config.seenOpIds, opId].slice(-MAX_SEEN_OP_IDS);
  }

  // Applies one op at its relay position. Own ops arrive here once the relay
  // has ordered them, through an ack or through catch-up.
  async function confirmOp(
    runtime: TripRuntime,
    op: SyncOp,
    seq: number,
    meta?: { clientId?: string; createdAt?: number },
  ): Promise<void> {
    const { config } = runtime;
    if (seq <= config.confirmedSeq) {
      return;
    }

    const isOwn = config.pending.some((item) => item.op.opId === op.opId);
    const isResend = config.seenOpIds.includes(op.opId);

    // Publish local edits before the view changes underneath them.
    const captured = await captureLocal(runtime);
    if (!runtime.isActive) {
      return;
    }

    if (!isResend) {
      const before = config.confirmed;
      config.confirmed = applyOp(before, op);
      rememberOp(config, op.opId);
      if (op.patch !== undefined && config.confirmed === before) {
        emitError(config.tripId, REJECTED_EDIT_ERROR);
      }
    }

    config.pending = config.pending.filter((item) => item.op.opId !== op.opId);
    config.confirmedSeq = seq;
    recordSeenDevice(config, {
      clientId: meta?.clientId ?? (isOwn ? config.clientId : "peer"),
      author: op.author,
      authorLabel: op.authorLabel,
      isOwner: isOwn && isNonEmptyString(config.ownerToken),
      timestampMs: meta?.createdAt,
    });

    // Write the store before the cursor. A crash between the two repeats the
    // op, whereas the reverse order would publish a revert of the op.
    const attribution: OpAttribution = {
      author: op.author,
      ...(op.authorLabel === undefined ? {} : { authorLabel: op.authorLabel }),
      label: op.label ?? (op.trip === undefined ? REMOTE_EDIT_LABEL : JOINED_LABEL),
    };
    const didChange = await writeView(runtime, captured, attribution);
    save(runtime);
    settleJoin(runtime);
    if (didChange && !isOwn) {
      options.onEvent?.({
        type: "remote-applied",
        tripId: config.tripId,
        ...attribution,
      });
    }

    // Only the sender compacts, so devices do not race to upload snapshots.
    if (isOwn && seq - config.compactedSeq >= COMPACT_EVERY_OPS) {
      await compact(runtime);
    }
  }

  // Uploads the confirmed trip so the relay can drop the ops it contains.
  // compactedSeq only advances once the relay confirms compaction via onCompactConfirmed.
  async function compact(runtime: TripRuntime): Promise<void> {
    const { config, client } = runtime;
    if (config.confirmed === null) {
      return;
    }

    const authorLabel = localAuthorLabel();
    const payload: SyncPayload = {
      kind: SNAPSHOT_KIND,
      tripId: config.tripId,
      trip: config.confirmed,
      seenOpIds: config.seenOpIds,
      author: "user",
      ...(authorLabel === undefined ? {} : { authorLabel }),
    };
    try {
      await client.compact(config.confirmedSeq, JSON.stringify(payload));
    } catch (error) {
      emitError(config.tripId, errorMessageFrom(error));
    }
  }

  // Adopts a compacted trip when this device missed the ops it replaced.
  async function confirmSnapshot(
    runtime: TripRuntime,
    payload: Extract<SyncPayload, { kind: typeof SNAPSHOT_KIND }>,
    seq: number,
  ): Promise<void> {
    const { config } = runtime;
    if (seq <= config.confirmedSeq) {
      return;
    }

    const captured = await captureLocal(runtime);
    if (!runtime.isActive) {
      return;
    }

    const included = new Set(payload.seenOpIds);
    config.confirmed = validateTrip(payload.trip);
    config.confirmedSeq = seq;
    config.compactedSeq = seq;
    config.seenOpIds = payload.seenOpIds;
    config.pending = config.pending.filter((item) => !included.has(item.op.opId));

    const attribution: OpAttribution = {
      author: payload.author === "agent" ? "agent" : "user",
      ...(payload.authorLabel === undefined ? {} : { authorLabel: payload.authorLabel }),
      label: REMOTE_EDIT_LABEL,
    };
    if (payload.authorLabel !== undefined || payload.author !== undefined) {
      recordSeenDevice(config, {
        clientId: "snapshot",
        author: attribution.author,
        authorLabel: attribution.authorLabel,
      });
    }
    const didChange = await writeView(runtime, captured, attribution);
    save(runtime);
    settleJoin(runtime);
    if (didChange) {
      options.onEvent?.({
        type: "remote-applied",
        tripId: config.tripId,
        ...attribution,
      });
    }
  }

  // Resolves a pending join once the shared trip is stored.
  function settleJoin(runtime: TripRuntime): void {
    if (runtime.config.confirmed === null) {
      return;
    }

    runtime.joinWaiter?.resolve();
    runtime.joinWaiter = null;
  }

  // Routes one decrypted payload to its handler.
  async function receive(
    runtime: TripRuntime,
    plaintext: string,
    seq: number,
    meta?: { clientId?: string; createdAt?: number },
  ): Promise<void> {
    const { tripId } = runtime.config;
    const payload = parsePayload(plaintext);
    if (payload === null) {
      emitError(tripId, MALFORMED_PAYLOAD_ERROR);
      return;
    }

    if (payload.tripId !== tripId) {
      emitError(tripId, MISMATCHED_TRIP_ERROR);
      return;
    }

    if (payload.kind === SNAPSHOT_KIND) {
      await confirmSnapshot(runtime, payload, seq);
      return;
    }

    await confirmOp(runtime, payload.op, seq, meta);
  }

  function snapshotPeers(runtime: TripRuntime): PeerPresence[] {
    const now = Date.now();
    const list: PeerPresence[] = [];
    for (const peer of runtime.peers.values()) {
      const whisperActive =
        peer.whisperText !== undefined &&
        peer.whisperExpiresAt !== undefined &&
        peer.whisperExpiresAt > now;
      list.push({
        clientId: peer.clientId,
        name: peer.name,
        color: peer.color,
        lat: peer.lat,
        lon: peer.lon,
        ...(peer.entryId !== undefined ? { entryId: peer.entryId } : {}),
        ...(whisperActive
          ? { whisperText: peer.whisperText, whisperExpiresAt: peer.whisperExpiresAt }
          : {}),
        updatedAt: peer.updatedAt,
      });
    }
    return list;
  }

  function emitPresence(runtime: TripRuntime): void {
    if (!runtime.isActive) {
      return;
    }
    options.onEvent?.({
      type: "presence",
      tripId: runtime.config.tripId,
      peers: snapshotPeers(runtime),
    });
  }

  function stopPruneTimer(runtime: TripRuntime): void {
    if (runtime.pruneTimer !== null) {
      clearInterval(runtime.pruneTimer);
      runtime.pruneTimer = null;
    }
  }

  function ensurePruneTimer(runtime: TripRuntime): void {
    if (runtime.pruneTimer !== null) {
      return;
    }
    runtime.pruneTimer = setInterval(() => {
      if (!runtime.isActive) {
        stopPruneTimer(runtime);
        return;
      }
      const now = Date.now();
      let changed = false;
      for (const [id, peer] of runtime.peers.entries()) {
        if (now - peer.updatedAt >= PEER_CURSOR_TTL_MS) {
          runtime.peers.delete(id);
          changed = true;
        } else if (peer.whisperExpiresAt !== undefined && peer.whisperExpiresAt <= now) {
          peer.whisperText = undefined;
          peer.whisperExpiresAt = undefined;
          changed = true;
        }
      }
      if (runtime.peers.size === 0) {
        stopPruneTimer(runtime);
      }
      if (changed) {
        emitPresence(runtime);
      }
    }, PEER_PRUNE_INTERVAL_MS);
  }

  function handleEphemeral(runtime: TripRuntime, plaintext: string, clientId: string): void {
    if (!runtime.isActive || clientId === runtime.config.clientId) {
      return;
    }
    const payload = parseEphemeralPayload(plaintext);
    if (payload === null) {
      return;
    }
    if (payload.kind === "leave") {
      if (runtime.peers.delete(clientId)) {
        if (runtime.peers.size === 0) {
          stopPruneTimer(runtime);
        }
        emitPresence(runtime);
      }
      return;
    }
    const now = Date.now();
    const existing = runtime.peers.get(clientId);
    const name = payload.name ?? existing?.name ?? "Co-planner";
    const color = payload.color ?? existing?.color ?? colorForClientId(clientId);
    const isWhisperClear =
      payload.kind === "whisper" && (payload.text === undefined || payload.text === "");
    const isWhisper =
      payload.kind === "whisper" && payload.text !== undefined && payload.text !== "";
    const whisperActive =
      !isWhisperClear &&
      (isWhisper ||
        (existing?.whisperText !== undefined &&
          existing.whisperExpiresAt !== undefined &&
          existing.whisperExpiresAt > now));
    runtime.peers.set(clientId, {
      clientId,
      name,
      color,
      lat: payload.lat,
      lon: payload.lon,
      ...(payload.entryId !== undefined
        ? { entryId: payload.entryId }
        : existing?.entryId !== undefined
          ? { entryId: existing.entryId }
          : {}),
      ...(isWhisper
        ? { whisperText: payload.text, whisperExpiresAt: now + WHISPER_TTL_MS }
        : whisperActive
          ? { whisperText: existing!.whisperText, whisperExpiresAt: existing!.whisperExpiresAt }
          : {}),
      updatedAt: now,
    });
    ensurePruneTimer(runtime);
    emitPresence(runtime);
  }

  // Fails a join when the relay has answered but holds no trip for the key.
  function handleStatus(runtime: TripRuntime, status: SyncStatus): void {
    if (!runtime.isActive) {
      return;
    }

    if (status.role !== undefined && runtime.config.role !== status.role) {
      runtime.config.role = status.role;
      save(runtime);
    }

    if (status.peerCount < 2 && runtime.peers.size > 0) {
      runtime.peers.clear();
      stopPruneTimer(runtime);
      emitPresence(runtime);
    }

    options.onEvent?.({
      type: "status",
      tripId: runtime.config.tripId,
      status,
    });
    if (status.state !== "synced" || runtime.joinWaiter === null) {
      return;
    }

    void enqueue(runtime, async () => {
      runtime.joinWaiter?.reject(new Error(MISSING_SNAPSHOT_ERROR));
      runtime.joinWaiter = null;
    });
  }

  // Creates and registers the live state for one shared trip.
  function start(config: PersistedSyncConfig, writeTokenHash?: string): TripRuntime {
    const client = createBlindSyncClient({
      relayUrl: config.relayUrl,
      shareKey: config.shareKey,
      ...(isNonEmptyString(config.ownerToken) ? { ownerToken: config.ownerToken } : {}),
      ...(isNonEmptyString(config.writeToken) ? { writeToken: config.writeToken } : {}),
      ...(isNonEmptyString(writeTokenHash) ? { writeTokenHash } : {}),
      clientId: config.clientId,
      lastSeq: config.confirmedSeq,
      outbox: config.pending.map(({ localId, ciphertext }) => ({
        localId,
        ciphertext,
      })),
      createSocket: options.createSocket,
      onPlaintext: (plaintext, meta) => {
        void enqueue(runtime, () => receive(runtime, plaintext, meta.seq, meta));
      },
      onSnapshot: (plaintext, seq) => {
        void enqueue(runtime, () => receive(runtime, plaintext, seq));
      },
      onEphemeral: (plaintext, meta) => {
        handleEphemeral(runtime, plaintext, meta.clientId);
      },
      onAck: (localId, seq) => {
        void enqueue(runtime, async () => {
          const acked = config.pending.find((item) => item.localId === localId);
          if (acked !== undefined) {
            await confirmOp(runtime, acked.op, seq, { clientId: config.clientId });
          }
        });
      },
      onCompactConfirmed: (snapshotSeq) => {
        void enqueue(runtime, async () => {
          if (snapshotSeq > config.compactedSeq) {
            config.compactedSeq = snapshotSeq;
            save(runtime);
          }
        });
      },
      onRevoked: () => {
        if (!runtime.isActive) {
          return;
        }

        runtime.joinWaiter?.reject(new Error(ROOM_REVOKED_ERROR));
        runtime.joinWaiter = null;
        emitError(config.tripId, ROOM_REVOKED_ERROR);
        options.onRevoked?.(config.tripId);
      },
      onStatus: (status) => {
        handleStatus(runtime, status);
      },
    });
    const runtime: TripRuntime = {
      config,
      client,
      queue: Promise.resolve(),
      isActive: true,
      joinWaiter: null,
      peers: new Map(),
      lastCursorSentAt: 0,
      pruneTimer: null,
    };
    runtimes.set(config.tripId, runtime);
    return runtime;
  }

  function stop(runtime: TripRuntime): void {
    runtime.isActive = false;
    stopPruneTimer(runtime);
    if (runtime.peers.size > 0) {
      runtime.peers.clear();
      options.onEvent?.({
        type: "presence",
        tripId: runtime.config.tripId,
        peers: [],
      });
    }
    runtimes.delete(runtime.config.tripId);
    runtime.client.disconnect();
    runtime.joinWaiter?.reject(new Error(SYNC_STOPPED_ERROR));
    runtime.joinWaiter = null;
  }

  function disableTripSync(tripId: string): void {
    const runtime = runtimes.get(tripId);
    if (runtime !== undefined) {
      stop(runtime);
    }

    removeSyncConfig(storage, tripId);
  }

  function createConfig(input: JoinSharedTripInput): PersistedSyncConfig {
    const relayUrl = normalizeRelayUrl(input.relayUrl);
    if (relayUrl === "") {
      throw new Error(RELAY_URL_REQUIRED_ERROR);
    }

    return {
      tripId: input.tripId,
      shareKey: input.shareKey,
      relayUrl,
      clientId: `client-${crypto.randomUUID()}`,
      ...(isNonEmptyString(input.ownerToken) ? { ownerToken: input.ownerToken } : {}),
      ...(isNonEmptyString(input.writeToken) ? { writeToken: input.writeToken } : {}),
      ...(input.readOnly === true && !isNonEmptyString(input.writeToken)
        ? { role: "viewer" as const }
        : {}),
      confirmed: null,
      confirmedSeq: 0,
      compactedSeq: 0,
      pending: [],
      seenOpIds: [],
    };
  }

  // Opens a short-lived client to send an authenticated revoke frame to a mailbox.
  async function revokeMailbox(config: PersistedSyncConfig): Promise<void> {
    let settleDone!: () => void;
    const done = new Promise<void>((resolve) => {
      settleDone = resolve;
    });
    let sentRevoke = false;
    let revokeError: string | null = null;
    const helper = createBlindSyncClient({
      relayUrl: config.relayUrl,
      shareKey: config.shareKey,
      ...(isNonEmptyString(config.ownerToken) ? { ownerToken: config.ownerToken } : {}),
      ...(isNonEmptyString(config.writeToken) ? { writeToken: config.writeToken } : {}),
      clientId: config.clientId,
      lastSeq: config.confirmedSeq,
      createSocket: options.createSocket,
      onPlaintext: () => undefined,
      onRevoked: () => {
        revokeError = null;
        settleDone();
      },
      onStatus: (status) => {
        if (status.revoked === true) {
          revokeError = null;
          settleDone();
          return;
        }

        if (
          sentRevoke &&
          status.state === "error" &&
          status.error.startsWith(`${RELAY_ERROR_UNAUTHORIZED}:`)
        ) {
          revokeError = status.error;
          settleDone();
          return;
        }

        if (status.state === "synced" && !sentRevoke) {
          sentRevoke = true;
          void helper.revoke().then((sent) => {
            if (!sent) {
              settleDone();
            }
          });
        }
      },
    });
    const timer = setTimeout(settleDone, REVOKE_TIMEOUT_MS);
    try {
      await helper.connect();
      await done;
    } finally {
      clearTimeout(timer);
      helper.disconnect();
    }
    if (revokeError !== null) {
      throw new Error(revokeError);
    }
  }

  // Polls until a condition holds or the timeout elapses.
  async function waitUntil(condition: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() >= deadline) {
        return false;
      }

      await delay(OP_POLL_INTERVAL_MS);
    }

    return true;
  }

  function targetRuntimes(tripId?: string): TripRuntime[] {
    if (tripId !== undefined) {
      const runtime = runtimes.get(tripId);
      return runtime === undefined ? [] : [runtime];
    }

    return [...runtimes.values()];
  }

  // Capture edits from any tab or tool shortly after they reach the store.
  store.subscribe(() => {
    if (captureTimer !== null || runtimes.size === 0) {
      return;
    }

    captureTimer = setTimeout(() => {
      captureTimer = null;
      for (const runtime of runtimes.values()) {
        void enqueue(runtime, () => captureLocal(runtime));
      }
    }, LOCAL_CHANGE_SETTLE_MS);
  });

  return {
    async enableTripSync(trip, relayUrl) {
      const writeToken = generateWriteToken();
      const writeTokenHash = await hashWriteToken(writeToken);
      const config = createConfig({
        tripId: trip.id,
        shareKey: generateShareKey(),
        relayUrl,
        ownerToken: generateOwnerToken(),
        writeToken,
      });
      disableTripSync(trip.id);
      const runtime = start(config, writeTokenHash);

      // Queue the whole trip first; it uploads once the relay is reachable.
      const initialAuthorLabel = localAuthorLabel();
      await enqueue(runtime, () =>
        pushOp(runtime, {
          opId: crypto.randomUUID(),
          author: "user",
          ...(initialAuthorLabel === undefined ? {} : { authorLabel: initialAuthorLabel }),
          trip: validateTrip(trip),
        }),
      );
      await runtime.client.connect();
      return structuredClone(config);
    },

    async joinSharedTrip(input) {
      if (!isNonEmptyString(input.tripId) || !isNonEmptyString(input.shareKey)) {
        throw new Error(INVALID_SHARE_LINK_ERROR);
      }

      // Reopening a link that is already joined must keep unsent edits.
      // If a co-owner or edit link is opened over an existing guest/viewer join, upgrade locally.
      const saved = loadSyncConfig(storage, input.tripId);
      if (saved?.shareKey === input.shareKey && viewOf(saved) !== null) {
        const upgradeOwner =
          isNonEmptyString(input.ownerToken) && saved.ownerToken !== input.ownerToken;
        const upgradeWrite =
          isNonEmptyString(input.writeToken) && saved.writeToken !== input.writeToken;
        if (upgradeOwner || upgradeWrite) {
          const upgraded: PersistedSyncConfig = {
            ...saved,
            ...(upgradeOwner ? { ownerToken: input.ownerToken } : {}),
            ...(upgradeWrite ? { writeToken: input.writeToken, role: "editor" as const } : {}),
          };
          saveSyncConfig(storage, upgraded);
          const existingRuntime = runtimes.get(input.tripId);
          if (existingRuntime !== undefined) {
            stop(existingRuntime);
          }
          await start(upgraded).client.connect();
          return;
        }

        if (!runtimes.has(input.tripId)) {
          await start(saved).client.connect();
        }

        return;
      }

      const config = createConfig(input);
      disableTripSync(input.tripId);
      const runtime = start(config);
      const joined = new Promise<void>((resolve, reject) => {
        runtime.joinWaiter = { resolve, reject };
      });
      save(runtime);
      await runtime.client.connect();
      try {
        await joined;
      } catch (error) {
        // A suspended join stays saved so the tab taking over can finish it.
        if (runtime.isActive) {
          disableTripSync(input.tripId);
        }

        throw error;
      }
    },

    disableTripSync,

    leaveSharedTrip(tripId) {
      disableTripSync(tripId);
    },

    async stopSharingForEveryone(tripId) {
      const live = runtimes.get(tripId);
      const config =
        live === undefined ? loadSyncConfig(storage, tripId) : structuredClone(live.config);
      if (config === null) {
        return;
      }

      if (!isNonEmptyString(config.ownerToken)) {
        throw new Error(OWNER_REQUIRED_ERROR);
      }

      if (live !== undefined && live.client.getStatus().state === "synced") {
        const sent = await live.client.revoke();
        if (sent) {
          await waitUntil(() => {
            const current = live.client.getStatus();
            return (
              current.revoked === true ||
              (current.state === "error" &&
                current.error.startsWith(`${RELAY_ERROR_UNAUTHORIZED}:`))
            );
          }, REVOKE_TIMEOUT_MS);
          const after = live.client.getStatus();
          if (
            after.revoked !== true &&
            after.state === "error" &&
            after.error.startsWith(`${RELAY_ERROR_UNAUTHORIZED}:`)
          ) {
            throw new Error(after.error);
          }
        } else {
          await revokeMailbox(config);
        }
      } else {
        await revokeMailbox(config);
      }

      disableTripSync(tripId);
    },

    async rotateShareLink(tripId, origin) {
      void origin;
      const oldLive = runtimes.get(tripId);
      const oldConfig =
        oldLive === undefined ? loadSyncConfig(storage, tripId) : structuredClone(oldLive.config);
      if (oldConfig === null) {
        throw new Error(MISSING_SYNC_CONFIG_ERROR);
      }

      if (!isNonEmptyString(oldConfig.ownerToken)) {
        throw new Error(OWNER_REQUIRED_ERROR);
      }

      const trip = await readStored(tripId);
      if (trip === null) {
        throw new Error(MISSING_TRIP_ERROR);
      }

      const writeToken = generateWriteToken();
      const writeTokenHash = await hashWriteToken(writeToken);
      const newConfig = createConfig({
        tripId,
        shareKey: generateShareKey(),
        relayUrl: oldConfig.relayUrl,
        ownerToken: generateOwnerToken(),
        writeToken,
      });

      if (oldLive !== undefined) {
        stop(oldLive);
      }

      const runtime = start(newConfig, writeTokenHash);
      const rotatedAuthorLabel = localAuthorLabel();
      await enqueue(runtime, () =>
        pushOp(runtime, {
          opId: crypto.randomUUID(),
          author: "user",
          ...(rotatedAuthorLabel === undefined ? {} : { authorLabel: rotatedAuthorLabel }),
          trip: validateTrip(trip),
        }),
      );
      await runtime.client.connect();
      const confirmed = await waitUntil(
        () =>
          runtime.isActive &&
          runtime.config.confirmed !== null &&
          runtime.config.pending.length === 0,
        ROTATE_ACK_TIMEOUT_MS,
      );
      if (!confirmed) {
        // Restore the old config so a failed rotation does not strand the trip.
        stop(runtime);
        saveSyncConfig(storage, oldConfig);
        await start(oldConfig).client.connect();
        throw new Error(ROTATE_TIMEOUT_ERROR);
      }

      save(runtime);
      await revokeMailbox(oldConfig);
      return structuredClone(runtime.config);
    },

    async flush(tripId) {
      const targets = targetRuntimes(tripId);
      await Promise.all(
        targets.map(async (runtime) => {
          await enqueue(runtime, () => captureLocal(runtime));
          if (runtime.client.getStatus().state === "synced") {
            await waitUntil(
              () =>
                !runtime.isActive ||
                runtime.config.pending.length === 0 ||
                runtime.client.getStatus().state !== "synced",
              FLUSH_TIMEOUT_MS,
            );
          }
        }),
      );
    },

    async syncNow(tripId) {
      const targets = targetRuntimes(tripId);
      await Promise.all(
        targets.map(async (runtime) => {
          runtime.client.reconnectNow();
          await enqueue(runtime, () => captureLocal(runtime));
        }),
      );
    },

    reconnectNow() {
      for (const runtime of runtimes.values()) {
        runtime.client.reconnectNow();
      }
    },

    async resumeAll() {
      for (const tripId of listSyncedTripIds(storage)) {
        const config = loadSyncConfig(storage, tripId);
        if (runtimes.has(tripId) || config === null) {
          continue;
        }

        // Pick up edits made while sync was not running before connecting.
        const runtime = start(config);
        await enqueue(runtime, () => captureLocal(runtime));
        if (runtime.isActive) {
          await runtime.client.connect();
        }
      }
    },

    wake() {
      for (const runtime of runtimes.values()) {
        runtime.client.wake();
      }
    },

    suspend() {
      if (captureTimer !== null) {
        clearTimeout(captureTimer);
        captureTimer = null;
      }

      for (const runtime of Array.from(runtimes.values())) {
        stop(runtime);
      }
    },

    getStatus(tripId) {
      return runtimes.get(tripId)?.client.getStatus() ?? null;
    },

    getConfig(tripId) {
      const live = runtimes.get(tripId)?.config;
      return live === undefined ? loadSyncConfig(storage, tripId) : structuredClone(live);
    },

    getShareLink(tripId, origin) {
      const config = runtimes.get(tripId)?.config ?? loadSyncConfig(storage, tripId);
      return config === null
        ? null
        : buildShareLink(origin, tripId, config.shareKey, config.writeToken);
    },

    getReadOnlyShareLink(tripId, origin) {
      const config = runtimes.get(tripId)?.config ?? loadSyncConfig(storage, tripId);
      return config === null ? null : buildReadOnlyShareLink(origin, tripId, config.shareKey);
    },

    getRole(tripId) {
      const runtime = runtimes.get(tripId);
      const liveRole = runtime?.client.getStatus().role;
      if (liveRole !== undefined) {
        return liveRole;
      }
      const config = runtime?.config ?? loadSyncConfig(storage, tripId);
      if (config?.role !== undefined) {
        return config.role;
      }
      return "editor";
    },

    isTripOwner(tripId) {
      const config = runtimes.get(tripId)?.config ?? loadSyncConfig(storage, tripId);
      return isNonEmptyString(config?.ownerToken);
    },

    getCoOwnerLink(tripId, origin) {
      const config = runtimes.get(tripId)?.config ?? loadSyncConfig(storage, tripId);
      if (config === null || !isNonEmptyString(config.ownerToken)) {
        return null;
      }

      return buildOwnerShareLink(
        origin,
        tripId,
        config.shareKey,
        config.ownerToken,
        config.writeToken,
      );
    },

    getSeenDevices(tripId) {
      const config = runtimes.get(tripId)?.config ?? loadSyncConfig(storage, tripId);
      if (config?.seenDevices === undefined) {
        return [];
      }

      return Object.values(config.seenDevices)
        .map((device) => ({ ...device }))
        .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt));
    },

    sendPresence(tripId, payload) {
      const runtime = runtimes.get(tripId);
      if (runtime === undefined || !runtime.isActive) {
        return;
      }
      // Suppress when solo before serializing or encrypting anything.
      if (runtime.client.getStatus().peerCount < 2) {
        return;
      }
      const now = Date.now();
      if (payload.kind === "cursor") {
        if (now - runtime.lastCursorSentAt < EPHEMERAL_THROTTLE_MS) {
          return;
        }
        runtime.lastCursorSentAt = now;
      }
      const name = payload.name ?? localAuthorLabel() ?? "Co-planner";
      const color = payload.color ?? colorForClientId(runtime.config.clientId);
      const envelope: EphemeralPresencePayload = {
        ...payload,
        name,
        color,
        ...(payload.text !== undefined
          ? { text: payload.text.trim().slice(0, MAX_WHISPER_CHARS) }
          : {}),
        ts: now,
      };
      void runtime.client.sendEphemeral(JSON.stringify(envelope)).catch(() => undefined);
    },

    getPeers(tripId) {
      const runtime = runtimes.get(tripId);
      return runtime === undefined ? [] : snapshotPeers(runtime);
    },
  };
}
