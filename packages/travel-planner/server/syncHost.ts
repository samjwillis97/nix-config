// Headless sync coordinator for the local Waybook MCP server and CLI.
// Connects directly to the blind E2EE relay over FileStore + FileSyncStorage
// without requiring any browser tab open. Operations coordinate across MCP
// processes via an exclusive lockfile so concurrent clients never share a
// clientId on the relay simultaneously.

import path from "node:path";

import { createAgent } from "../src/agent.ts";
import { buildShareLink, parseShareLink } from "../src/syncCrypto.ts";
import type { WebSocketLike } from "../src/syncClient.ts";
import {
  createSyncManager,
  listSyncedTripIds,
  loadSyncConfig,
  normalizeRelayUrl,
  removeSyncConfig,
  type PersistedSyncConfig,
  type SyncEngineEvent,
  type SyncManager,
} from "../src/syncEngine.ts";
import type { SyncTripStatusSummary, WaybookSyncApi } from "../src/toolRegistry.ts";
import {
  deleteEncryptedAttachment,
  downloadEncryptedAttachment,
  uploadEncryptedAttachment,
} from "../src/vault.ts";
import { FileStore, FileSyncStorage, withFileLock } from "./fileStore.ts";

const RELAY_URL_ENV = "WAYBOOK_RELAY_URL";
const SYNC_LEADER_LOCK_FILE = ".sync-leader.lock";
const DEFAULT_SYNC_TIMEOUT_MS = 10_000;
const READ_SYNC_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 25;

export interface SyncHostOptions {
  createSocket?: (url: string) => WebSocketLike;
  fetchImpl?: typeof fetch;
  defaultRelayUrl?: string;
  syncTimeoutMs?: number;
  readSyncTimeoutMs?: number;
  getLocalAuthorLabel?: () => string | undefined;
}

export interface SyncHost extends WaybookSyncApi {
  readonly dataDir: string;
  readonly storage: FileSyncStorage;
  stopSharingForEveryone(tripId: string): Promise<void>;
  close(): void;
}

interface ParsedShareTarget {
  tripId: string;
  shareKey: string;
  relayUrl: string;
  ownerToken?: string;
  writeToken?: string;
  readOnly?: boolean;
}

function defaultRelayUrl(explicit?: string, fallback?: string): string {
  const raw = explicit ?? fallback ?? process.env[RELAY_URL_ENV] ?? "";
  return normalizeRelayUrl(raw);
}

// Accepts either a full invite URL (https://host/#share/<tripId>/<shareKey>)
// or a bare fragment (#share/<tripId>/<shareKey>) with an explicit relayUrl.
export function parseShareTarget(
  shareLink: string,
  relayUrlOverride?: string,
  fallbackRelayUrl?: string,
): ParsedShareTarget {
  const trimmed = shareLink.trim();
  if (trimmed.length === 0) {
    throw new Error("Share link is required");
  }

  let hash = "";
  let originRelay = "";
  if (trimmed.startsWith("#")) {
    hash = trimmed;
  } else {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(
        "Invalid share link; expected https://<host>/#share/<tripId>/<key> or #share/<tripId>/<key>",
      );
    }
    hash = parsed.hash;
    originRelay = normalizeRelayUrl(parsed.origin);
  }

  const parsedHash = parseShareLink(hash);
  if (parsedHash === null) {
    throw new Error("Invalid share link fragment; expected #share/<tripId>/<key>");
  }

  const relayUrl = defaultRelayUrl(relayUrlOverride, originRelay || fallbackRelayUrl);
  if (relayUrl === "") {
    throw new Error(
      "Relay URL is required when pairing from a bare #share/ fragment (pass relayUrl or set WAYBOOK_RELAY_URL)",
    );
  }

  return {
    tripId: parsedHash.tripId,
    shareKey: parsedHash.key,
    relayUrl,
    ...(parsedHash.ownerToken === undefined ? {} : { ownerToken: parsedHash.ownerToken }),
    ...(parsedHash.writeToken === undefined ? {} : { writeToken: parsedHash.writeToken }),
    ...(parsedHash.readOnly === true ? { readOnly: true } : {}),
  };
}

function relayOriginForShareLink(relayUrl: string): string {
  const normalized = normalizeRelayUrl(relayUrl);
  return normalized.replace(/^ws(s?):\/\//i, "http$1://");
}

// Summarizes a sync record without ever exposing the E2EE shareKey or ownerToken.
function summarizeConfig(
  config: PersistedSyncConfig,
  state?: string,
  error?: string,
): SyncTripStatusSummary {
  const devices = config.seenDevices
    ? Object.values(config.seenDevices)
        .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))
        .map(({ label, author, lastSeenAt }) => ({ label, author, lastSeenAt }))
    : [];
  const summary: SyncTripStatusSummary = {
    tripId: config.tripId,
    relayUrl: config.relayUrl,
    state: state ?? "idle",
    confirmedSeq: config.confirmedSeq,
    pendingCount: config.pending.length,
    isOwner: typeof config.ownerToken === "string" && config.ownerToken.length > 0,
    ...(devices.length > 0 ? { devices } : {}),
  };
  if (error !== undefined) {
    summary.error = error;
  }
  return summary;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isSettled(
  manager: SyncManager,
  tripId: string,
  requireConfirmed: boolean,
): { done: boolean; state: string; error?: string } {
  const status = manager.getStatus(tripId);
  const config = manager.getConfig(tripId);
  if (config === null) {
    return { done: true, state: "disabled" };
  }
  const state = status?.state ?? "idle";
  const error =
    status !== null && "error" in status && typeof status.error === "string"
      ? status.error
      : undefined;
  const hasConfirmed = !requireConfirmed || config.confirmed !== null;
  const outboxEmpty = config.pending.length === 0;
  if (state === "synced" && outboxEmpty && hasConfirmed) {
    return { done: true, state };
  }
  return { done: false, state, ...(error === undefined ? {} : { error }) };
}

async function waitForTripsSynced(
  manager: SyncManager,
  tripIds: readonly string[],
  timeoutMs: number,
  requireConfirmed: boolean,
): Promise<Map<string, { state: string; error?: string }>> {
  const results = new Map<string, { state: string; error?: string }>();
  if (tripIds.length === 0) {
    return results;
  }

  if (tripIds.length === 1) {
    await manager.syncNow(tripIds[0]);
    await manager.flush(tripIds[0]);
  } else {
    await manager.syncNow();
    await manager.flush();
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let allDone = true;
    for (const tripId of tripIds) {
      const check = isSettled(manager, tripId, requireConfirmed);
      results.set(tripId, {
        state: check.state,
        ...(check.error === undefined ? {} : { error: check.error }),
      });
      if (!check.done) {
        allDone = false;
      }
    }
    if (allDone) {
      // Drain each runtime's FIFO queue so already-received remote ops finish
      // persisting to FileStore before the caller suspends the manager.
      if (tripIds.length === 1) {
        await manager.flush(tripIds[0]);
      } else {
        await manager.flush();
      }
      return results;
    }
    await sleep(POLL_INTERVAL_MS);
  }

  for (const tripId of tripIds) {
    const check = isSettled(manager, tripId, requireConfirmed);
    results.set(tripId, {
      state: check.state,
      ...(check.error === undefined ? {} : { error: check.error }),
    });
  }
  return results;
}

export function createSyncHost(store: FileStore, options: SyncHostOptions = {}): SyncHost {
  const storage = new FileSyncStorage(store.dataDir);
  const leaderLockPath = path.join(store.dataDir, SYNC_LEADER_LOCK_FILE);
  const syncTimeoutMs = options.syncTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;
  const readSyncTimeoutMs = options.readSyncTimeoutMs ?? READ_SYNC_TIMEOUT_MS;
  let activeManager: SyncManager | null = null;
  let closed = false;

  async function withLeaderManager<T>(
    run: (manager: SyncManager, errors: Map<string, string>) => Promise<T>,
  ): Promise<T> {
    if (closed) {
      throw new Error("Sync host is closed");
    }
    return withFileLock(leaderLockPath, async () => {
      const errors = new Map<string, string>();
      const agent = createAgent(store);
      const manager = createSyncManager({
        store,
        agent,
        storage,
        createSocket: options.createSocket,
        getLocalAuthorLabel: options.getLocalAuthorLabel,
        onEvent: (event: SyncEngineEvent) => {
          if (event.type === "error") {
            errors.set(event.tripId, event.message);
          }
        },
      });
      activeManager = manager;
      try {
        return await run(manager, errors);
      } finally {
        manager.suspend();
        if (activeManager === manager) {
          activeManager = null;
        }
      }
    });
  }

  function getStatus(tripId?: string): SyncTripStatusSummary[] {
    const ids = tripId !== undefined ? [tripId] : listSyncedTripIds(storage).sort();
    const summaries: SyncTripStatusSummary[] = [];
    for (const id of ids) {
      const config = loadSyncConfig(storage, id);
      if (config === null) {
        continue;
      }
      const status = activeManager?.getStatus(id);
      const error =
        status !== null &&
        status !== undefined &&
        "error" in status &&
        typeof status.error === "string"
          ? status.error
          : undefined;
      summaries.push(summarizeConfig(config, status?.state ?? "idle", error));
    }
    return summaries;
  }

  async function joinTrip(input: {
    shareLink: string;
    relayUrl?: string;
  }): Promise<SyncTripStatusSummary> {
    const target = parseShareTarget(input.shareLink, input.relayUrl, options.defaultRelayUrl);
    return withLeaderManager(async (manager, errors) => {
      await manager.joinSharedTrip({
        tripId: target.tripId,
        shareKey: target.shareKey,
        relayUrl: target.relayUrl,
        ...(target.ownerToken === undefined ? {} : { ownerToken: target.ownerToken }),
        ...(target.writeToken === undefined ? {} : { writeToken: target.writeToken }),
        ...(target.readOnly === true ? { readOnly: true } : {}),
      });
      const states = await waitForTripsSynced(manager, [target.tripId], syncTimeoutMs, true);
      const config = manager.getConfig(target.tripId);
      if (config === null) {
        throw new Error(
          errors.get(target.tripId) ?? `Failed to persist sync state for trip "${target.tripId}"`,
        );
      }
      const stateInfo = states.get(target.tripId);
      const error = errors.get(target.tripId) ?? stateInfo?.error;
      return summarizeConfig(config, stateInfo?.state ?? "idle", error);
    });
  }

  async function enableSync(input: {
    tripId: string;
    relayUrl?: string;
  }): Promise<SyncTripStatusSummary & { shareLink: string }> {
    const relayUrl = defaultRelayUrl(input.relayUrl, options.defaultRelayUrl);
    if (relayUrl === "") {
      throw new Error("Relay URL is required (pass relayUrl or set WAYBOOK_RELAY_URL)");
    }
    return withLeaderManager(async (manager, errors) => {
      const trip = await store.get(input.tripId);
      await manager.enableTripSync(trip, relayUrl);
      const states = await waitForTripsSynced(manager, [trip.id], syncTimeoutMs, true);
      const config = manager.getConfig(trip.id);
      if (config === null) {
        throw new Error(errors.get(trip.id) ?? `Failed to enable sync for trip "${trip.id}"`);
      }
      const shareLink = buildShareLink(relayOriginForShareLink(relayUrl), trip.id, config.shareKey);
      const stateInfo = states.get(trip.id);
      const error = errors.get(trip.id) ?? stateInfo?.error;
      return {
        ...summarizeConfig(config, stateInfo?.state ?? "idle", error),
        shareLink,
      };
    });
  }

  function disableSync(tripId: string): void {
    activeManager?.leaveSharedTrip(tripId);
    removeSyncConfig(storage, tripId);
  }

  async function stopSharingForEveryone(tripId: string): Promise<void> {
    if (loadSyncConfig(storage, tripId) === null) {
      return;
    }
    await withLeaderManager(async (manager) => {
      await manager.stopSharingForEveryone(tripId);
    });
  }

  async function syncNow(
    tripId?: string,
    timeoutMs: number = syncTimeoutMs,
  ): Promise<SyncTripStatusSummary[]> {
    const targetIds =
      tripId !== undefined
        ? loadSyncConfig(storage, tripId) !== null
          ? [tripId]
          : []
        : listSyncedTripIds(storage).sort();
    if (targetIds.length === 0) {
      return [];
    }

    return withLeaderManager(async (manager, errors) => {
      await manager.resumeAll();
      const states = await waitForTripsSynced(manager, targetIds, timeoutMs, false);
      const summaries: SyncTripStatusSummary[] = [];
      for (const id of targetIds) {
        const config = manager.getConfig(id);
        if (config === null) {
          continue;
        }
        const stateInfo = states.get(id);
        const error = errors.get(id) ?? stateInfo?.error;
        summaries.push(summarizeConfig(config, stateInfo?.state ?? "idle", error));
      }
      return summaries;
    });
  }

  async function syncBeforeRead(tripId?: string): Promise<void> {
    if (tripId !== undefined && loadSyncConfig(storage, tripId) === null) {
      return;
    }
    if (listSyncedTripIds(storage).length === 0) {
      return;
    }
    await syncNow(tripId, readSyncTimeoutMs);
  }

  async function flushAfterWrite(tripId?: string): Promise<void> {
    if (tripId !== undefined && loadSyncConfig(storage, tripId) === null) {
      return;
    }
    if (listSyncedTripIds(storage).length === 0) {
      return;
    }
    await syncNow(tripId, syncTimeoutMs);
  }

  async function uploadAttachment(
    tripId: string,
    attachmentId: string,
    bytes: Uint8Array,
  ): Promise<boolean> {
    const config = loadSyncConfig(storage, tripId);
    if (config === null) {
      return false;
    }
    await uploadEncryptedAttachment({
      relayUrl: config.relayUrl,
      shareKey: config.shareKey,
      attachmentId,
      bytes,
      fetchImpl: options.fetchImpl,
    });
    return true;
  }

  async function downloadAttachment(
    tripId: string,
    attachmentId: string,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const config = loadSyncConfig(storage, tripId);
    if (config === null) {
      return null;
    }
    return downloadEncryptedAttachment({
      relayUrl: config.relayUrl,
      shareKey: config.shareKey,
      attachmentId,
      fetchImpl: options.fetchImpl,
    });
  }

  async function deleteAttachment(tripId: string, attachmentId: string): Promise<boolean> {
    const config = loadSyncConfig(storage, tripId);
    if (config === null) {
      return false;
    }
    await deleteEncryptedAttachment({
      relayUrl: config.relayUrl,
      shareKey: config.shareKey,
      attachmentId,
      fetchImpl: options.fetchImpl,
    });
    return true;
  }

  function close(): void {
    closed = true;
    activeManager?.suspend();
    activeManager = null;
  }

  return {
    dataDir: store.dataDir,
    storage,
    getStatus,
    joinTrip,
    enableSync,
    disableSync,
    stopSharingForEveryone,
    syncNow: (tripId?: string) => syncNow(tripId, syncTimeoutMs),
    syncBeforeRead,
    flushAfterWrite,
    uploadAttachment,
    downloadAttachment,
    deleteAttachment,
    close,
  };
}
