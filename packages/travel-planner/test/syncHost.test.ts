// Tests for cross-process FileStore locking, 0o600 FileSyncStorage, and
// headless MCP syncHost <-> real TripMailbox in-memory relay <-> peer device.

import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import test from "node:test";

import { createAgent } from "../src/agent.ts";
import { validateTrip } from "../src/model.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
import type { WebSocketLike } from "../src/syncClient.ts";
import { createSyncManager, type KeyValueStorage } from "../src/syncEngine.ts";
import type { Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import { TripMailbox, type RelayEnv, type SqlLike } from "../relay/index.ts";
import { FileStore, FileSyncStorage, withFileLock } from "../server/fileStore.ts";
import { handleMcpRequest, type McpApi } from "../server/mcp.ts";
import { createSyncHost, parseShareTarget } from "../server/syncHost.ts";

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
const RELAY_ORIGIN = "https://relay.example.test";
const RELAY_WS = "wss://relay.example.test";
const WAIT_TIMEOUT_MS = 10_000;
const WAIT_POLL_MS = 20;

async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "waybook-synchost-test-"));
}

function createSql(): SqlLike {
  const database = new DatabaseSync(":memory:");
  return {
    exec: (query, ...bindings) => {
      const rows = database.prepare(query).all(...(bindings as SQLInputValue[])) as Array<
        Record<string, unknown>
      >;
      return { toArray: () => rows };
    },
  };
}

class PipeSocket implements WebSocketLike {
  readyState = SOCKET_CONNECTING;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onSend: (data: string) => void = () => undefined;
  onEnd: () => void = () => undefined;

  send(data: string): void {
    this.onSend(data);
  }

  close(): void {
    if (this.readyState === SOCKET_CLOSED) {
      return;
    }
    this.readyState = SOCKET_CLOSED;
    this.onEnd();
    this.onclose?.({});
  }
}

interface Room {
  mailbox: TripMailbox;
  sockets: Set<PipeSocket>;
}

class MemoryRelay {
  readonly rooms = new Map<string, Room>();

  readonly createSocket = (url: string): WebSocketLike => {
    const socket = new PipeSocket();
    const room = this.roomFor(url);
    const server = new PipeSocket();
    server.readyState = SOCKET_OPEN;
    server.onSend = (data) => {
      setTimeout(() => {
        if (socket.readyState === SOCKET_OPEN) {
          socket.onmessage?.({ data });
        }
      });
    };
    socket.onSend = (data) => {
      void room.mailbox.webSocketMessage(server as unknown as WebSocket, data);
    };
    socket.onEnd = () => {
      room.sockets.delete(server);
    };
    setTimeout(() => {
      if (socket.readyState !== SOCKET_CONNECTING) {
        return;
      }
      room.sockets.add(server);
      socket.readyState = SOCKET_OPEN;
      socket.onopen?.({});
    });
    return socket;
  };

  roomFor(url: string): Room {
    const roomId = new URL(url).pathname.split("/").at(-1) ?? "";
    const existing = this.rooms.get(roomId);
    if (existing !== undefined) {
      return existing;
    }
    const sockets = new Set<PipeSocket>();
    const mailbox = new TripMailbox(
      {
        storage: { sql: createSql() },
        acceptWebSocket: () => undefined,
        getWebSockets: () => [...sockets] as unknown as WebSocket[],
      },
      {} as RelayEnv,
    );
    const room = { mailbox, sockets };
    this.rooms.set(roomId, room);
    return room;
  }
}

class MemoryStore implements Store {
  readonly trips = new Map<string, Trip>();
  readonly histories = new Map<string, HistoryRecord>();
  readonly graphs = new Map<string, UndoGraph>();
  readonly listeners = new Set<() => void>();

  async list(): Promise<Trip[]> {
    return structuredClone([...this.trips.values()]);
  }

  async get(id: string): Promise<Trip> {
    const trip = this.trips.get(id);
    if (trip === undefined) {
      throw new Error(`Missing trip: ${id}`);
    }
    return structuredClone(trip);
  }

  async put(trip: Trip, expectedRevision: number | null): Promise<void> {
    const current = this.trips.get(trip.id)?.revision ?? null;
    if (current !== expectedRevision) {
      throw new Error(`Stale revision for trip ${trip.id}`);
    }
    this.trips.set(trip.id, validateTrip(structuredClone(trip)));
    for (const listener of this.listeners) {
      listener();
    }
  }

  async remove(id: string): Promise<void> {
    this.trips.delete(id);
    for (const listener of this.listeners) {
      listener();
    }
  }

  async getHistory(id: string): Promise<HistoryRecord | null> {
    return structuredClone(this.histories.get(id) ?? null);
  }

  async putHistory(id: string, record: HistoryRecord): Promise<void> {
    this.histories.set(id, structuredClone(record));
  }

  async getGraph(id: string): Promise<UndoGraph | null> {
    return structuredClone(this.graphs.get(id) ?? null);
  }

  async putGraph(id: string, graph: UndoGraph): Promise<void> {
    this.graphs.set(id, structuredClone(graph));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

class MemoryStorage implements KeyValueStorage {
  readonly items = new Map<string, string>();
  get length(): number {
    return this.items.size;
  }
  key(index: number): string | null {
    return [...this.items.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

async function waitFor(predicate: () => Promise<boolean> | boolean, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function callTool<T>(api: McpApi, name: string, args: Record<string, unknown>): Promise<T> {
  const response = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    },
    api,
  );
  assert.ok(response?.result);
  const result = response.result as {
    isError?: boolean;
    content: Array<{ text: string }>;
  };
  assert.notEqual(result.isError, true, `${name} failed: ${result.content[0].text}`);
  return JSON.parse(result.content[0].text) as T;
}

test("withFileLock serializes tasks and recovers from dead-PID stale lock", async () => {
  const dir = await makeTempDir();
  const lockPath = path.join(dir, ".test.lock");
  try {
    // Seed a stale lock pointing to a non-existent PID.
    await writeFile(
      lockPath,
      JSON.stringify({ pid: 999_999, startedAt: Date.now(), token: "stale" }),
      "utf8",
    );

    const events: string[] = [];
    await Promise.all([
      withFileLock(lockPath, async () => {
        events.push("a-start");
        await new Promise((resolve) => setTimeout(resolve, 30));
        events.push("a-end");
      }),
      withFileLock(lockPath, async () => {
        events.push("b-start");
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push("b-end");
      }),
    ]);

    assert.equal(events.length, 4);
    assert.ok(
      (events[0] === "a-start" && events[1] === "a-end") ||
        (events[0] === "b-start" && events[1] === "b-end"),
      `tasks overlapped: ${events.join(", ")}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("FileSyncStorage writes 0o600 files in 0o700 dir and reloads fresh across instances", async () => {
  const dir = path.join(await makeTempDir(), "private-data");
  try {
    const storageA = new FileSyncStorage(dir);
    const storageB = new FileSyncStorage(dir);

    storageA.setItem("waybook-sync:trip-1", '{"tripId":"trip-1"}');
    assert.equal(storageB.length, 1);
    assert.equal(storageB.getItem("waybook-sync:trip-1"), '{"tripId":"trip-1"}');

    const dirStat = await stat(dir);
    const fileStat = await stat(storageA.filePath);
    assert.equal(dirStat.mode & 0o777, 0o700);
    assert.equal(fileStat.mode & 0o777, 0o600);

    storageB.removeItem("waybook-sync:trip-1");
    assert.equal(storageA.length, 0);
    assert.equal(storageA.getItem("waybook-sync:trip-1"), null);
  } finally {
    await rm(path.dirname(dir), { recursive: true, force: true });
  }
});

test("parseShareTarget parses full URLs, co-owner links, and bare fragments", () => {
  const full = parseShareTarget("https://waybook.williscloud.org/#share/trip-123/secretKeyValue");
  assert.deepEqual(full, {
    tripId: "trip-123",
    shareKey: "secretKeyValue",
    relayUrl: "wss://waybook.williscloud.org",
  });

  const ownerToken = "ownr_1234567890abcdef1234567890abcdef";
  const coOwner = parseShareTarget(
    `https://waybook.williscloud.org/#share/trip-123/secretKeyValue?owner=${ownerToken}`,
  );
  assert.deepEqual(coOwner, {
    tripId: "trip-123",
    shareKey: "secretKeyValue",
    relayUrl: "wss://waybook.williscloud.org",
    ownerToken,
  });

  const fragment = parseShareTarget("#share/trip-456/anotherKey", "https://relay.example.test/");
  assert.deepEqual(fragment, {
    tripId: "trip-456",
    shareKey: "anotherKey",
    relayUrl: "wss://relay.example.test",
  });

  assert.throws(() => parseShareTarget("#share/trip-456/anotherKey"), /Relay URL is required/);
  assert.throws(() => parseShareTarget("https://example.com/no-hash"), /Invalid share link/);
});

test("headless MCP syncHost syncs bidirectionally with peer via TripMailbox relay", async () => {
  const dataDir = await makeTempDir();
  const relay = new MemoryRelay();

  // Simulated browser peer device.
  const peerStore = new MemoryStore();
  const peerStorage = new MemoryStorage();
  const peerAgent = createAgent(peerStore);
  const peerManager = createSyncManager({
    store: peerStore,
    agent: peerAgent,
    storage: peerStorage,
    createSocket: relay.createSocket,
  });

  // Headless MCP server over FileStore + FileSyncStorage.
  const fileStore = new FileStore(dataDir);
  const syncHost = createSyncHost(fileStore, {
    createSocket: relay.createSocket,
    syncTimeoutMs: WAIT_TIMEOUT_MS,
  });
  const mcpApi: McpApi = {
    store: fileStore,
    dataDir,
    sync: syncHost,
  };

  try {
    const trip = await peerAgent.create("Shared Alps");
    const enabled = await peerManager.enableTripSync(trip, RELAY_WS);
    const shareLink = peerManager.getShareLink(trip.id, RELAY_ORIGIN);
    assert.ok(shareLink);

    await waitFor(
      () =>
        peerManager.getStatus(trip.id)?.state === "synced" &&
        (peerManager.getConfig(trip.id)?.pending.length ?? 1) === 0,
      "peer initial upload",
    );

    // MCP joins the shared trip without any browser tab open.
    const joined = await callTool<{
      tripId: string;
      state: string;
      confirmedSeq: number;
      pendingCount: number;
      shareKey?: string;
    }>(mcpApi, "waybook_join_trip", { shareLink });
    assert.equal(joined.tripId, trip.id);
    assert.equal(joined.state, "synced");
    assert.equal(joined.pendingCount, 0);
    assert.equal(joined.shareKey, undefined);

    const localTrip = await fileStore.get(trip.id);
    assert.equal(localTrip.title, "Shared Alps");

    // Status never exposes the E2EE shareKey or ownerToken.
    const status = await callTool<{
      count: number;
      trips: Array<Record<string, unknown>>;
    }>(mcpApi, "waybook_sync_status", {});
    assert.equal(status.count, 1);
    assert.equal("shareKey" in status.trips[0], false);
    assert.equal("ownerToken" in status.trips[0], false);
    assert.equal(status.trips[0].isOwner, false);
    assert.equal(JSON.stringify(status).includes(enabled.shareKey), false);
    assert.equal(JSON.stringify(status).includes(enabled.ownerToken ?? "__none__"), false);

    // MCP edits the trip -> auto-flushes to relay -> peer receives it!
    await callTool(mcpApi, "waybook_apply_batch", {
      tripId: trip.id,
      revision: localTrip.revision,
      actions: [
        {
          op: "day.add",
          day: { id: "d-alps-1", title: "Zermatt", date: "2026-07-01" },
        },
      ],
      agentName: "Antigravity",
    });

    await waitFor(async () => {
      const peerCurrent = await peerStore.get(trip.id);
      return peerCurrent.days.some((day) => day.title === "Zermatt");
    }, "peer receives MCP edit");

    // Peer edits the trip -> MCP sync_now pulls it!
    const peerCurrent = await peerStore.get(trip.id);
    await peerAgent.apply({
      tripId: trip.id,
      revision: peerCurrent.revision,
      actions: [{ op: "trip.edit", fields: { title: "Shared Alps Updated" } }],
    });

    await waitFor(
      () =>
        peerManager.getConfig(trip.id)?.confirmed?.title === "Shared Alps Updated" &&
        (peerManager.getConfig(trip.id)?.pending.length ?? 1) === 0,
      "peer edit uploaded",
    );

    await callTool(mcpApi, "waybook_sync_now", { tripId: trip.id });
    const afterPull = await fileStore.get(trip.id);
    assert.equal(afterPull.title, "Shared Alps Updated");

    // Enable sync on a brand-new local trip and verify share link is returned.
    const localOnly = await callTool<{ trip: Trip }>(mcpApi, "waybook_create_trip", {
      title: "Local To Shared",
    });
    const shared = await callTool<{
      tripId: string;
      shareLink: string;
      state: string;
    }>(mcpApi, "waybook_enable_sync", {
      tripId: localOnly.trip.id,
      relayUrl: RELAY_WS,
    });
    assert.equal(shared.tripId, localOnly.trip.id);
    assert.match(shared.shareLink, /#share\//);
    assert.equal(shared.state, "synced");

    // Disable sync removes sync state while keeping the local trip intact.
    const disabled = await callTool<{ disabled: boolean }>(mcpApi, "waybook_disable_sync", {
      tripId: trip.id,
    });
    assert.equal(disabled.disabled, true);
    assert.equal((await fileStore.get(trip.id)).title, "Shared Alps Updated");
    const afterDisable = await callTool<{ count: number }>(mcpApi, "waybook_sync_status", {
      tripId: trip.id,
    });
    assert.equal(afterDisable.count, 0);
  } finally {
    peerManager.suspend();
    syncHost.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("headless MCP syncHost stopSharingForEveryone wipes authenticated relay mailbox and kicks peer", async () => {
  const dataDir = await makeTempDir();
  const relay = new MemoryRelay();

  const peerStore = new MemoryStore();
  const peerStorage = new MemoryStorage();
  const peerAgent = createAgent(peerStore);
  let peerRevokedTripId: string | null = null;
  const peerManager = createSyncManager({
    store: peerStore,
    agent: peerAgent,
    storage: peerStorage,
    createSocket: relay.createSocket,
    onRevoked: (revokedTripId) => {
      peerRevokedTripId = revokedTripId;
    },
  });

  const fileStore = new FileStore(dataDir);
  const syncHost = createSyncHost(fileStore, {
    createSocket: relay.createSocket,
    syncTimeoutMs: WAIT_TIMEOUT_MS,
  });
  const mcpApi: McpApi = {
    store: fileStore,
    dataDir,
    sync: syncHost,
  };

  try {
    const created = await callTool<{ trip: Trip }>(mcpApi, "waybook_create_trip", {
      title: "Revocable Trip",
    });
    const shared = await callTool<{
      tripId: string;
      shareLink: string;
      state: string;
    }>(mcpApi, "waybook_enable_sync", {
      tripId: created.trip.id,
      relayUrl: RELAY_WS,
    });
    assert.equal(shared.state, "synced");

    const hash = new URL(shared.shareLink).hash;
    const [, tripId, shareKey] = hash.split("/");
    await peerManager.joinSharedTrip({
      tripId,
      shareKey,
      relayUrl: RELAY_WS,
    });
    await waitFor(
      () => peerManager.getStatus(tripId)?.state === "synced",
      "peer joined revocable trip",
    );

    await syncHost.stopSharingForEveryone(tripId);
    await waitFor(() => peerRevokedTripId === tripId, "peer notified of revocation");
    assert.equal(syncHost.getStatus(tripId).length, 0);
    assert.equal((await fileStore.get(tripId)).title, "Revocable Trip");
    assert.equal((await peerStore.get(tripId)).title, "Revocable Trip");
  } finally {
    peerManager.suspend();
    syncHost.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("guest MCP cannot revoke owner room, co-owner MCP can, and ownerToken never leaks", async () => {
  const guestDir = await makeTempDir();
  const coOwnerDir = await makeTempDir();
  const relay = new MemoryRelay();

  const ownerStore = new MemoryStore();
  const ownerStorage = new MemoryStorage();
  const ownerAgent = createAgent(ownerStore);
  let ownerRevoked = false;
  const ownerManager = createSyncManager({
    store: ownerStore,
    agent: ownerAgent,
    storage: ownerStorage,
    createSocket: relay.createSocket,
    getLocalAuthorLabel: () => "Sam · Mac",
    onRevoked: () => {
      ownerRevoked = true;
    },
  });

  const guestStore = new FileStore(guestDir);
  const guestHost = createSyncHost(guestStore, {
    createSocket: relay.createSocket,
    syncTimeoutMs: WAIT_TIMEOUT_MS,
    getLocalAuthorLabel: () => "Alex's Agent",
  });
  const guestApi: McpApi = { store: guestStore, dataDir: guestDir, sync: guestHost };

  const coOwnerStore = new FileStore(coOwnerDir);
  const coOwnerHost = createSyncHost(coOwnerStore, {
    createSocket: relay.createSocket,
    syncTimeoutMs: WAIT_TIMEOUT_MS,
    getLocalAuthorLabel: () => "Sam's Antigravity",
  });
  const coOwnerApi: McpApi = { store: coOwnerStore, dataDir: coOwnerDir, sync: coOwnerHost };

  try {
    const trip = await ownerAgent.create("Protected MCP Trip");
    const enabled = await ownerManager.enableTripSync(trip, RELAY_WS);
    await waitFor(
      () =>
        ownerManager.getStatus(trip.id)?.state === "synced" &&
        (ownerManager.getConfig(trip.id)?.pending.length ?? 1) === 0,
      "owner initial upload",
    );

    const guestLink = ownerManager.getShareLink(trip.id, RELAY_ORIGIN) ?? "";
    const coOwnerLink = ownerManager.getCoOwnerLink(trip.id, RELAY_ORIGIN) ?? "";

    // Guest joins via normal link.
    const guestJoined = await callTool<{
      isOwner: boolean;
      devices?: Array<{ label: string; author: string; lastSeenAt: string }>;
    }>(guestApi, "waybook_join_trip", { shareLink: guestLink });
    assert.equal(guestJoined.isOwner, false);
    assert.ok(guestJoined.devices?.some((device) => device.label === "Sam · Mac"));

    // Guest revokeForEveryone fails clearly without wiping the room.
    const revokeResp = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "waybook_disable_sync",
          arguments: { tripId: trip.id, revokeForEveryone: true },
        },
      },
      guestApi,
    );
    const revokeResult = revokeResp?.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    assert.equal(revokeResult.isError, true);
    assert.match(revokeResult.content[0].text, /Only the trip owner/);
    assert.equal(ownerRevoked, false);

    // Co-owner joins via co-owner link; status reports isOwner: true and never leaks tokens.
    const coOwnerJoined = await callTool<{ isOwner: boolean }>(coOwnerApi, "waybook_join_trip", {
      shareLink: coOwnerLink,
    });
    assert.equal(coOwnerJoined.isOwner, true);
    const coOwnerStatus = await callTool<{
      trips: Array<Record<string, unknown>>;
    }>(coOwnerApi, "waybook_sync_status", { tripId: trip.id });
    assert.equal(coOwnerStatus.trips[0].isOwner, true);
    assert.equal("ownerToken" in coOwnerStatus.trips[0], false);
    assert.equal("shareKey" in coOwnerStatus.trips[0], false);
    assert.equal(JSON.stringify(coOwnerStatus).includes(enabled.ownerToken ?? "__none__"), false);

    // Co-owner MCP can revoke for everyone.
    await callTool(coOwnerApi, "waybook_disable_sync", {
      tripId: trip.id,
      revokeForEveryone: true,
    });
    await waitFor(() => ownerRevoked, "owner notified of co-owner MCP revoke");
  } finally {
    ownerManager.suspend();
    guestHost.close();
    coOwnerHost.close();
    await rm(guestDir, { recursive: true, force: true });
    await rm(coOwnerDir, { recursive: true, force: true });
  }
});
