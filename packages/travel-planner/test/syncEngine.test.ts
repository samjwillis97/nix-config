// Tests for multi-device encrypted sync. Each simulated device has its own store
// and storage, and all devices talk to the real TripMailbox Durable Object class
// over real SQLite through in-memory sockets. Set WAYBOOK_RELAY_URL to run the
// same scenarios against a relay in a Workers runtime.

import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import { createAgent, type Agent } from "../src/agent.ts";
import { createTrip, validateTrip } from "../src/model.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
import type { WebSocketLike } from "../src/syncClient.ts";
import { parseShareLink } from "../src/syncCrypto.ts";
import {
  COMPACT_EVERY_OPS,
  createSyncManager,
  defaultRelayUrlFromLocation,
  listSyncedTripIds,
  loadSyncConfig,
  normalizeRelayUrl,
  type KeyValueStorage,
  type SyncEngineEvent,
  type SyncManager,
} from "../src/syncEngine.ts";
import { diffTrips, isEmptyPatch } from "../src/tripPatch.ts";
import type { Action, Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import relayWorker, { TripMailbox, type RelayEnv, type SqlLike } from "../relay/index.ts";

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
const WAIT_TIMEOUT_MS = 20_000;
const WAIT_POLL_MS = 10;
const EXTERNAL_RELAY_URL = process.env.WAYBOOK_RELAY_URL ?? "";
const RELAY_URL = EXTERNAL_RELAY_URL || "https://relay.example.test/";

// Runs the mailbox SQL on a real in-memory SQLite database.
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

// In-memory store with the revision checks and undo records of the real store.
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

// In-memory localStorage shared by one device across reloads.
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

// One end of an in-memory socket pair.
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

// Hosts mailboxes and routes socket URLs the way the Worker does.
class MemoryRelay {
  readonly rooms = new Map<string, Room>();
  isDroppingAcks = false;

  readonly createSocket = (url: string): WebSocketLike => {
    const socket = new PipeSocket();
    const room = this.roomFor(url);
    const server = new PipeSocket();
    server.readyState = SOCKET_OPEN;
    server.onSend = (data) => {
      if (this.isDroppingAcks && JSON.parse(data).type === "ack") {
        return;
      }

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

  // Resolves a room from the last path segment; the routing test covers how the
  // Worker maps the same URL.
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

interface Device {
  store: MemoryStore;
  storage: MemoryStorage;
  agent: Agent;
  manager: SyncManager;
  events: SyncEngineEvent[];
}

// Creates a device, or reloads one when given its previous store and storage.
function createDevice(relay: MemoryRelay, previous?: Pick<Device, "store" | "storage">): Device {
  const store = previous?.store ?? new MemoryStore();
  const storage = previous?.storage ?? new MemoryStorage();
  const agent = createAgent(store);
  const events: SyncEngineEvent[] = [];
  const manager = createSyncManager({
    store,
    agent,
    storage,
    createSocket: EXTERNAL_RELAY_URL === "" ? relay.createSocket : undefined,
    onEvent: (event) => {
      events.push(event);
    },
  });
  return { store, storage, agent, manager, events };
}

async function waitFor(isDone: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!isDone()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }

    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

function tripOn(device: Device, tripId: string): Trip {
  const trip = device.store.trips.get(tripId);
  assert.ok(trip, "device must hold the trip");
  return trip;
}

function titlesOn(device: Device, tripId: string): string[] {
  return tripOn(device, tripId).entries.map((entry) => entry.title);
}

// Applies actions on a device the way the outline or an agent does.
async function edit(
  device: Device,
  tripId: string,
  actions: Action[],
  meta?: Parameters<Agent["apply"]>[1],
): Promise<void> {
  const { revision } = tripOn(device, tripId);
  await device.agent.apply({ tripId, revision, actions }, meta);
}

function addNote(id: string): Action {
  return { op: "entry.add", entry: { id, kind: "note", title: id } };
}

function rename(id: string, title: string): Action {
  return { op: "entry.edit", id, fields: { title } };
}

// Waits until every device has nothing pending and shows the given entry titles
// (compared as a set), then checks that all trips are identical.
async function assertConverged(devices: Device[], tripId: string, titles: string[]): Promise<void> {
  const expected = [...titles].sort();
  await waitFor(
    () =>
      devices.every(
        (device) =>
          device.manager.getConfig(tripId)?.pending.length === 0 &&
          JSON.stringify(titlesOn(device, tripId).sort()) === JSON.stringify(expected),
      ),
    `devices to show ${expected.join(", ")}`,
  );
  const [first, ...others] = devices.map((device) => tripOn(device, tripId));
  for (const other of others) {
    assert.ok(isEmptyPatch(diffTrips(first, other)), "trips must be identical");
  }
}

// Shares a trip holding one line from device A and joins the trip on device B.
async function sharePair(relay: MemoryRelay): Promise<{
  tripId: string;
  a: Device;
  b: Device;
  join: (device: Device) => Promise<void>;
}> {
  const a = createDevice(relay);
  const b = createDevice(relay);
  const { id: tripId } = await a.agent.create("Shared");
  await edit(a, tripId, [addNote("base")]);
  await a.manager.enableTripSync(tripOn(a, tripId), RELAY_URL);
  await waitFor(() => a.manager.getConfig(tripId)?.pending.length === 0, "first upload");

  const link = a.manager.getShareLink(tripId, "https://waybook.example") ?? "";
  const parsed = parseShareLink(link.slice(link.indexOf("#")));
  assert.ok(parsed);
  const join = (device: Device): Promise<void> =>
    device.manager.joinSharedTrip({
      tripId: parsed.tripId,
      shareKey: parsed.key,
      writeToken: parsed.writeToken,
      relayUrl: RELAY_URL,
    });
  await join(b);
  await assertConverged([a, b], tripId, ["base"]);
  return { tripId, a, b, join };
}

function suspendAll(...devices: Device[]): void {
  for (const device of devices) {
    device.manager.suspend();
  }
}

// Shares a trip, then sends an agent edit from A and checks B's attribution.
test("a joined device receives live edits with attribution", async () => {
  const { tripId, a, b } = await sharePair(new MemoryRelay());
  await edit(a, tripId, [addNote("from-agent")], {
    author: "agent",
    authorLabel: "OpenCode",
  });
  await assertConverged([a, b], tripId, ["base", "from-agent"]);

  const event = b.events.findLast((item) => item.type === "remote-applied");
  assert.equal(event?.type === "remote-applied" && event.author, "agent");
  const graph = await b.agent.getHistoryGraph(tripId);
  assert.equal(graph.nodes[graph.headId].author, "agent");
  assert.equal(graph.nodes[graph.headId].authorLabel, "OpenCode");
  suspendAll(a, b);
});

// Edits both devices while offline, reloads them, and checks the merged trip.
test("offline edits on both devices merge after a reload", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b } = await sharePair(relay);
  suspendAll(a, b);
  await edit(a, tripId, [addNote("a1"), addNote("a2")]);
  await edit(a, tripId, [{ op: "trip.edit", fields: { title: "Renamed" } }]);
  await edit(b, tripId, [addNote("b1")]);
  await edit(b, tripId, [{ op: "trip.edit", fields: { currency: "EUR" } }]);

  const reloadedA = createDevice(relay, a);
  const reloadedB = createDevice(relay, b);
  await reloadedA.manager.resumeAll();
  await reloadedB.manager.resumeAll();
  await assertConverged([reloadedA, reloadedB], tripId, ["base", "a1", "a2", "b1"]);
  assert.equal(tripOn(reloadedA, tripId).title, "Renamed");
  assert.equal(tripOn(reloadedA, tripId).currency, "EUR");
  suspendAll(reloadedA, reloadedB);
});

// Renames one line on both devices at the same moment, repeatedly.
test("simultaneous edits of the same line converge on one value", async () => {
  const { tripId, a, b } = await sharePair(new MemoryRelay());
  await Promise.all([
    edit(a, tripId, [rename("base", "from A"), addNote("a1")]),
    edit(b, tripId, [rename("base", "from B"), addNote("b1")]),
  ]);
  const settled = (): boolean =>
    [a, b].every(
      (device) =>
        device.manager.getConfig(tripId)?.pending.length === 0 &&
        tripOn(device, tripId).entries.length === 3,
    );
  await waitFor(settled, "both edits to reach both devices");
  const [winner] = titlesOn(a, tripId);
  assert.ok(winner === "from A" || winner === "from B");
  await assertConverged([a, b], tripId, [winner, "a1", "b1"]);
  suspendAll(a, b);
});

// Undoes a local edit after a remote edit arrived on top of the local edit.
test("undo reverts the local edit and keeps the remote one", async () => {
  const { tripId, a, b } = await sharePair(new MemoryRelay());
  await edit(a, tripId, [addNote("mine")]);
  await assertConverged([a, b], tripId, ["base", "mine"]);
  await edit(b, tripId, [addNote("theirs")]);
  await assertConverged([a, b], tripId, ["base", "mine", "theirs"]);

  await a.agent.undo(tripId, tripOn(a, tripId).revision);
  await assertConverged([a, b], tripId, ["base", "theirs"]);
  suspendAll(a, b);
});

// Sends enough edits to compact the room, then joins and resumes late devices.
test("compaction serves new and returning devices", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b, join } = await sharePair(relay);
  b.manager.suspend();
  await edit(b, tripId, [addNote("offline-b")]);
  const titles = ["base", "offline-b"];
  for (let index = 0; index <= COMPACT_EVERY_OPS; index += 1) {
    const id = `n${index}`;
    titles.push(id);
    await edit(a, tripId, [addNote(id)]);
    await waitFor(
      () => a.manager.getConfig(tripId)?.confirmed?.entries.at(-1)?.id === id,
      `edit ${id} to be confirmed`,
    );
  }

  // Compaction now advances compactedSeq only after relay confirmation.
  await waitFor(
    () => (a.manager.getConfig(tripId)?.compactedSeq ?? 0) > 0,
    "compaction confirmation",
  );
  const c = createDevice(relay);
  await join(c);
  const reloadedB = createDevice(relay, b);
  await reloadedB.manager.resumeAll();
  await assertConverged([a, reloadedB, c], tripId, titles);
  suspendAll(a, reloadedB, c);
});

// Connects the same device twice, as after a network change, plus another device.
test("a reconnected device counts as one peer", async () => {
  const openSocket = () => {
    const frames: Array<{ type: string; count?: number }> = [];
    let attachment: unknown = null;
    return {
      frames,
      readyState: SOCKET_OPEN,
      send: (data: string) => frames.push(JSON.parse(data)),
      serializeAttachment: (value: unknown) => {
        attachment = value;
      },
      deserializeAttachment: () => attachment,
    };
  };
  const sockets = [openSocket(), openSocket(), openSocket()];
  const mailbox = new TripMailbox(
    {
      storage: { sql: createSql() },
      acceptWebSocket: () => undefined,
      getWebSockets: () => sockets as unknown as WebSocket[],
    },
    {} as RelayEnv,
  );
  for (const [index, clientId] of ["laptop", "laptop", "phone"].entries()) {
    await mailbox.webSocketMessage(
      sockets[index] as unknown as WebSocket,
      JSON.stringify({ type: "hello", protocol: 1, clientId, lastSeq: 0 }),
    );
  }

  const last = sockets[2].frames.at(-1);
  assert.deepEqual(last, { type: "peers", count: 2 });
});

// Loses the ack of an edit, then reconnects and checks the edit is not repeated.
test(
  "an edit whose ack was lost is applied once",
  { skip: EXTERNAL_RELAY_URL !== "" },
  async () => {
    const relay = new MemoryRelay();
    const { tripId, a, b } = await sharePair(relay);
    relay.isDroppingAcks = true;
    await edit(a, tripId, [rename("base", "first")]);
    await waitFor(() => titlesOn(b, tripId)[0] === "first", "edit on B");
    relay.isDroppingAcks = false;
    a.manager.suspend();

    // B's newer edit must survive A's reconnect.
    await edit(b, tripId, [rename("base", "second")]);
    const reloadedA = createDevice(relay, a);
    await reloadedA.manager.resumeAll();
    await assertConverged([reloadedA, b], tripId, ["second"]);
    suspendAll(reloadedA, b);
  },
);

// Deletes the trip on one device and checks that the other keeps the trip.
test("deleting a trip locally leaves the other device alone", async () => {
  const { tripId, a, b } = await sharePair(new MemoryRelay());
  await b.agent.remove(tripId, tripOn(b, tripId).revision);
  await waitFor(() => b.manager.getConfig(tripId) === null, "B to stop syncing");
  assert.deepEqual(titlesOn(a, tripId), ["base"]);
  suspendAll(a, b);
});

// Reopens a used share link and joins with a key the relay has never seen.
test("rejoining keeps the trip and an unknown key is reported", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b, join } = await sharePair(relay);
  const { clientId } = b.manager.getConfig(tripId) ?? {};
  await join(b);
  assert.equal(b.manager.getConfig(tripId)?.clientId, clientId);

  const other = createDevice(relay);
  const stray = createTrip("Stray");
  await other.agent.adopt(stray, null);
  await other.manager.enableTripSync(stray, "https://other.example.test");
  const shareKey = other.manager.getConfig(stray.id)?.shareKey ?? "";
  suspendAll(other);
  const late = createDevice(new MemoryRelay());
  await assert.rejects(
    late.manager.joinSharedTrip({
      tripId: "never-shared",
      shareKey: shareKey.split("").reverse().join(""),
      relayUrl: RELAY_URL,
    }),
  );
  assert.deepEqual(listSyncedTripIds(late.storage), []);
  suspendAll(a, b, late);
});

// Opens a socket URL built by the client and routes that URL through the Worker.
test("the Worker routes the URL that the client opens", async () => {
  const urls: string[] = [];
  const device = createDevice(new MemoryRelay());
  const relay = new MemoryRelay();
  const manager = createSyncManager({
    store: device.store,
    agent: device.agent,
    storage: device.storage,
    createSocket: (url) => {
      urls.push(url);
      return relay.createSocket(url);
    },
  });
  await manager.enableTripSync(await device.agent.create("T"), RELAY_URL);
  manager.suspend();

  const rooms: string[] = [];
  const env = {
    TRIP_MAILBOX: {
      idFromName: (name: string) => name,
      get: (id: { toString(): string }) => {
        rooms.push(id.toString());
        return { fetch: async () => new Response("mailbox") };
      },
    },
    ASSETS: { fetch: async () => new Response("asset") },
  } as RelayEnv;
  const url = urls[0].replace(/^ws/, "http");
  const response = await relayWorker.fetch(
    new Request(url, { headers: { Upgrade: "websocket" } }),
    env,
  );
  assert.equal(await response.text(), "mailbox");
  assert.equal(rooms.length, 1);
});

// Checks URL normalization, location defaults and corrupt saved records.
test("sync helpers normalize URLs and reject corrupt records", () => {
  assert.equal(normalizeRelayUrl(" https://r.example// "), "wss://r.example");
  assert.equal(normalizeRelayUrl("http://localhost:87/"), "ws://localhost:87");
  assert.equal(normalizeRelayUrl(""), "");

  const locate = (protocol: string, host: string): string =>
    defaultRelayUrlFromLocation({
      protocol,
      host,
      hostname: host.split(":")[0],
    });
  assert.equal(locate("https:", "waybook.example"), "wss://waybook.example");
  assert.equal(locate("http:", "waybook.example"), "");
  assert.equal(locate("https:", "localhost:5173"), "");

  const storage = new MemoryStorage();
  storage.setItem("waybook-sync:broken", "{not json");
  assert.equal(loadSyncConfig(storage, "broken"), null);
});

// Tests stopSharingForEveryone: wipes the relay mailbox, notifies peers, and preserves local trips.
test("stopSharingForEveryone revokes room for all peers while keeping local trips", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b } = await sharePair(relay);
  const revokedPeers: string[] = [];
  let peerRevoked = false;
  const origB = b.manager;
  // Re-attach a listener on a third device with onRevoked to observe revocation directly.
  const cStore = new MemoryStore();
  const cStorage = new MemoryStorage();
  const cAgent = createAgent(cStore);
  const cManager = createSyncManager({
    store: cStore,
    agent: cAgent,
    storage: cStorage,
    createSocket: EXTERNAL_RELAY_URL === "" ? relay.createSocket : undefined,
    onRevoked: (id) => {
      peerRevoked = true;
      revokedPeers.push(id);
    },
  });
  const link = a.manager.getShareLink(tripId, "https://waybook.example") ?? "";
  const parsed = parseShareLink(link.slice(link.indexOf("#")));
  assert.ok(parsed);
  await cManager.joinSharedTrip({
    tripId: parsed.tripId,
    shareKey: parsed.key,
    writeToken: parsed.writeToken,
    relayUrl: RELAY_URL,
  });

  await a.manager.stopSharingForEveryone(tripId);
  await waitFor(() => peerRevoked, "peer revoked notification");
  assert.deepEqual(revokedPeers, [tripId]);
  assert.equal(a.manager.getConfig(tripId), null);
  assert.equal(cManager.getStatus(tripId)?.revoked, true);
  // Both owner and peer retain their local trip data untouched.
  assert.deepEqual(titlesOn(a, tripId), ["base"]);
  assert.ok(cStore.trips.get(tripId));
  origB.suspend();
  cManager.suspend();
});

// Tests rotateShareLink: creates a new shareKey/room, pushes snapshot, revokes old mailbox.
test("rotateShareLink moves to a new room and revokes the old mailbox", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b } = await sharePair(relay);
  const oldKey = a.manager.getConfig(tripId)?.shareKey ?? "";
  const rotated = await a.manager.rotateShareLink(tripId, "https://waybook.example");
  assert.notEqual(rotated.shareKey, oldKey);
  assert.equal(a.manager.getConfig(tripId)?.shareKey, rotated.shareKey);
  await waitFor(
    () => b.manager.getStatus(tripId)?.revoked === true,
    "old peer revoked on rotation",
  );

  // A new device joining with the rotated link gets the full trip.
  const d = createDevice(relay);
  const newLink = a.manager.getShareLink(tripId, "https://waybook.example") ?? "";
  const parsed = parseShareLink(newLink.slice(newLink.indexOf("#")));
  assert.ok(parsed);
  await d.manager.joinSharedTrip({
    tripId: parsed.tripId,
    shareKey: parsed.key,
    writeToken: parsed.writeToken,
    relayUrl: RELAY_URL,
  });
  await assertConverged([a, d], tripId, ["base"]);
  suspendAll(a, b, d);
});

// Tests flush(), syncNow(), and reconnectNow() Step 2 primitives.
test("flush and syncNow capture local edits and push them promptly", async () => {
  const relay = new MemoryRelay();
  const { tripId, a, b } = await sharePair(relay);
  await edit(a, tripId, [addNote("flushed-note")]);
  await a.manager.flush(tripId);
  await assertConverged([a, b], tripId, ["base", "flushed-note"]);

  await edit(a, tripId, [addNote("synced-now")]);
  await a.manager.syncNow(tripId);
  a.manager.reconnectNow();
  await assertConverged([a, b], tripId, ["base", "flushed-note", "synced-now"]);
  suspendAll(a, b);
});

// Verifies getLocalAuthorLabel stamps initial share, local edits, and rotated rooms end-to-end.
test("human authorLabel syncs across encrypted ops, rotation, and compaction", async () => {
  const relay = new MemoryRelay();
  const storeA = new MemoryStore();
  const storageA = new MemoryStorage();
  const agentA = createAgent(storeA);
  let labelA: string | undefined = "Sam · iPhone";
  const managerA = createSyncManager({
    store: storeA,
    agent: agentA,
    storage: storageA,
    createSocket: relay.createSocket,
    getLocalAuthorLabel: () => labelA,
  });

  const storeB = new MemoryStore();
  const storageB = new MemoryStorage();
  const agentB = createAgent(storeB);
  const eventsB: SyncEngineEvent[] = [];
  const managerB = createSyncManager({
    store: storeB,
    agent: agentB,
    storage: storageB,
    createSocket: relay.createSocket,
    onEvent: (event) => eventsB.push(event),
  });

  const storeC = new MemoryStore();
  const storageC = new MemoryStorage();
  const agentC = createAgent(storeC);
  const managerC = createSyncManager({
    store: storeC,
    agent: agentC,
    storage: storageC,
    createSocket: relay.createSocket,
  });
  const storeD = new MemoryStore();
  const storageD = new MemoryStorage();
  const agentD = createAgent(storeD);
  const managerD = createSyncManager({
    store: storeD,
    agent: agentD,
    storage: storageD,
    createSocket: relay.createSocket,
  });

  try {
    const trip = await agentA.create("Attribution trip");
    const tripId = trip.id;
    await managerA.enableTripSync(trip, RELAY_URL);
    await waitFor(() => managerA.getConfig(tripId)?.pending.length === 0, "first upload");
    const link = managerA.getShareLink(tripId, "https://waybook.example") ?? "";
    const parsed = parseShareLink(link.slice(link.indexOf("#")));
    assert.ok(parsed);

    await managerB.joinSharedTrip({
      tripId: parsed.tripId,
      shareKey: parsed.key,
      writeToken: parsed.writeToken,
      relayUrl: RELAY_URL,
    });
    let graphB = await agentB.getHistoryGraph(tripId);
    assert.equal(graphB.nodes[graphB.headId].authorLabel, "Sam · iPhone");

    // Edit without an explicit authorLabel on the graph node falls back to getLocalAuthorLabel.
    await edit(
      { store: storeA, agent: agentA, storage: storageA, manager: managerA, events: [] },
      tripId,
      [addNote("from-iphone")],
    );
    await managerA.flush(tripId);
    await waitFor(
      () =>
        eventsB.some(
          (item) => item.type === "remote-applied" && item.authorLabel === "Sam · iPhone",
        ),
      "Sam · iPhone remote-applied event",
    );
    graphB = await agentB.getHistoryGraph(tripId);
    assert.equal(graphB.nodes[graphB.headId].authorLabel, "Sam · iPhone");

    // Rotate after updating the device label and verify the new room carries it.
    labelA = "Sam · Mac";
    const rotated = await managerA.rotateShareLink(tripId, "https://waybook.example");
    await managerC.joinSharedTrip({
      tripId,
      shareKey: rotated.shareKey,
      writeToken: rotated.writeToken,
      relayUrl: RELAY_URL,
    });
    const graphC = await agentC.getHistoryGraph(tripId);
    assert.equal(graphC.nodes[graphC.headId].authorLabel, "Sam · Mac");

    // Compaction snapshot preserves authorLabel for late joiners.
    for (let i = 0; i <= COMPACT_EVERY_OPS; i += 1) {
      const id = `compact-${i}`;
      await edit(
        { store: storeA, agent: agentA, storage: storageA, manager: managerA, events: [] },
        tripId,
        [addNote(id)],
      );
      await waitFor(
        () => managerA.getConfig(tripId)?.confirmed?.entries.at(-1)?.id === id,
        `edit ${id} to be confirmed`,
      );
    }
    await waitFor(
      () => (managerA.getConfig(tripId)?.compactedSeq ?? 0) > 0,
      "snapshot compaction with attribution",
    );
    await managerD.joinSharedTrip({
      tripId,
      shareKey: rotated.shareKey,
      writeToken: rotated.writeToken,
      relayUrl: RELAY_URL,
    });
    const graphD = await agentD.getHistoryGraph(tripId);
    assert.equal(graphD.nodes[graphD.headId].authorLabel, "Sam · Mac");
  } finally {
    managerA.suspend();
    managerB.suspend();
    managerC.suspend();
    managerD.suspend();
  }
});

// Verifies owner-only revocation, co-owner link pairing & upgrade, token rotation, and seenDevices tracking.
test("ownerToken enforces owner-only revoke, co-owner capability, rotation, and seenDevices", async () => {
  const relay = new MemoryRelay();
  const makeLabeled = (label: string) => {
    const store = new MemoryStore();
    const storage = new MemoryStorage();
    const agent = createAgent(store);
    const events: SyncEngineEvent[] = [];
    const manager = createSyncManager({
      store,
      agent,
      storage,
      createSocket: relay.createSocket,
      getLocalAuthorLabel: () => label,
      onEvent: (event) => events.push(event),
    });
    return { store, storage, agent, manager, events };
  };

  const owner = makeLabeled("Sam · Mac");
  const guest = makeLabeled("Alex · Laptop");
  const coOwner = makeLabeled("Sam · iPhone");

  try {
    const trip = await owner.agent.create("Owner Protected");
    const tripId = trip.id;
    const enabled = await owner.manager.enableTripSync(trip, RELAY_URL);
    assert.ok(enabled.ownerToken);
    assert.equal(owner.manager.isTripOwner(tripId), true);
    await waitFor(() => owner.manager.getConfig(tripId)?.pending.length === 0, "owner upload");

    const guestLink = owner.manager.getShareLink(tripId, "https://waybook.example") ?? "";
    const coOwnerLink = owner.manager.getCoOwnerLink(tripId, "https://waybook.example") ?? "";
    assert.ok(coOwnerLink.includes("?owner="));
    const parsedGuest = parseShareLink(guestLink.slice(guestLink.indexOf("#")));
    const parsedCoOwner = parseShareLink(coOwnerLink.slice(coOwnerLink.indexOf("#")));
    assert.ok(parsedGuest && parsedGuest.ownerToken === undefined);
    assert.ok(parsedCoOwner && parsedCoOwner.ownerToken === enabled.ownerToken);

    await guest.manager.joinSharedTrip({
      tripId,
      shareKey: parsedGuest.key,
      writeToken: parsedGuest.writeToken,
      relayUrl: RELAY_URL,
    });
    assert.equal(guest.manager.isTripOwner(tripId), false);
    assert.equal(guest.manager.getCoOwnerLink(tripId, "https://waybook.example"), null);

    // Guest cannot revoke or rotate the room.
    await assert.rejects(() => guest.manager.stopSharingForEveryone(tripId), /Only the trip owner/);
    await assert.rejects(
      () => guest.manager.rotateShareLink(tripId, "https://waybook.example"),
      /Only the trip owner/,
    );
    assert.ok(guest.manager.getConfig(tripId));

    // Guest edits -> seenDevices records both Sam · Mac (owner) and Alex · Laptop on owner.
    await edit(guest, tripId, [addNote("alex-note")]);
    await guest.manager.flush(tripId);
    await waitFor(
      () => owner.manager.getSeenDevices(tripId).some((device) => device.label === "Alex · Laptop"),
      "owner sees Alex · Laptop",
    );
    const ownerDevices = owner.manager.getSeenDevices(tripId);
    assert.ok(ownerDevices.some((d) => d.label === "Sam · Mac" && d.isOwner === true));
    assert.ok(ownerDevices.some((d) => d.label === "Alex · Laptop" && d.isOwner !== true));

    // Owner rotates link: old room revoked with old ownerToken, new room gets fresh ownerToken.
    const rotated = await owner.manager.rotateShareLink(tripId, "https://waybook.example");
    assert.ok(rotated.ownerToken);
    assert.notEqual(rotated.ownerToken, enabled.ownerToken);
    assert.notEqual(rotated.shareKey, enabled.shareKey);
    await waitFor(
      () => guest.manager.getStatus(tripId)?.revoked === true,
      "guest kicked on owner rotate",
    );

    // Co-owner joins the rotated room using the co-owner link and can revoke it.
    const rotatedCoOwnerLink =
      owner.manager.getCoOwnerLink(tripId, "https://waybook.example") ?? "";
    const parsedRotatedCoOwner = parseShareLink(
      rotatedCoOwnerLink.slice(rotatedCoOwnerLink.indexOf("#")),
    );
    assert.ok(parsedRotatedCoOwner?.ownerToken);
    await coOwner.manager.joinSharedTrip({
      tripId,
      shareKey: parsedRotatedCoOwner.key,
      writeToken: parsedRotatedCoOwner.writeToken,
      ownerToken: parsedRotatedCoOwner.ownerToken,
      relayUrl: RELAY_URL,
    });
    assert.equal(coOwner.manager.isTripOwner(tripId), true);

    await coOwner.manager.stopSharingForEveryone(tripId);
    await waitFor(
      () => owner.manager.getStatus(tripId)?.revoked === true,
      "owner kicked by co-owner revoke",
    );
  } finally {
    suspendAll(owner, guest, coOwner);
  }
});

// Upgrading an existing guest join by reopening a co-owner link grants owner capability locally.
test("reopening a co-owner link upgrades a guest device to owner", async () => {
  const relay = new MemoryRelay();
  const owner = createDevice(relay);
  const second = createDevice(relay);

  try {
    const trip = await owner.agent.create("Upgrade Ownership");
    const tripId = trip.id;
    const enabled = await owner.manager.enableTripSync(trip, RELAY_URL);
    await waitFor(() => owner.manager.getConfig(tripId)?.pending.length === 0, "owner upload");

    const guestLink = owner.manager.getShareLink(tripId, "https://waybook.example") ?? "";
    const parsedGuest = parseShareLink(guestLink.slice(guestLink.indexOf("#")));
    assert.ok(parsedGuest);
    await second.manager.joinSharedTrip({
      tripId,
      shareKey: parsedGuest.key,
      writeToken: parsedGuest.writeToken,
      relayUrl: RELAY_URL,
    });
    assert.equal(second.manager.isTripOwner(tripId), false);

    // Reopen with co-owner token.
    await second.manager.joinSharedTrip({
      tripId,
      shareKey: parsedGuest.key,
      writeToken: parsedGuest.writeToken,
      ownerToken: enabled.ownerToken,
      relayUrl: RELAY_URL,
    });
    assert.equal(second.manager.isTripOwner(tripId), true);
    await second.manager.stopSharingForEveryone(tripId);
    await waitFor(
      () => owner.manager.getStatus(tripId)?.revoked === true,
      "owner kicked after upgraded co-owner revoke",
    );
  } finally {
    suspendAll(owner, second);
  }
});

test("dual edit/read-only share links enforce viewer role and encrypted ephemeral presence", async () => {
  const relay = new MemoryRelay();
  const owner = createDevice(relay);
  const viewer = createDevice(relay);

  try {
    const trip = await owner.agent.create("Presence Trip");
    const tripId = trip.id;
    const enabled = await owner.manager.enableTripSync(trip, RELAY_URL);
    assert.ok(enabled.writeToken);
    await waitFor(() => owner.manager.getConfig(tripId)?.pending.length === 0, "owner upload");

    const editLink = owner.manager.getShareLink(tripId, "https://waybook.example") ?? "";
    const viewLink = owner.manager.getReadOnlyShareLink(tripId, "https://waybook.example") ?? "";
    assert.ok(editLink.includes(enabled.writeToken));
    assert.ok(viewLink.includes("#view/"));
    assert.equal(viewLink.includes(enabled.writeToken), false);

    const parsedView = parseShareLink(viewLink.slice(viewLink.indexOf("#")));
    assert.ok(parsedView);
    assert.equal(parsedView.readOnly, true);
    assert.equal(parsedView.writeToken, undefined);

    await viewer.manager.joinSharedTrip({
      tripId,
      shareKey: parsedView.key,
      relayUrl: RELAY_URL,
      readOnly: true,
    });
    assert.equal(viewer.manager.getRole(tripId), "viewer");

    // Viewer sends presence whisper -> owner receives decrypted peer cursor + whisper.
    await waitFor(() => (viewer.manager.getStatus(tripId)?.peerCount ?? 0) >= 2, "2 peers");
    viewer.manager.sendPresence(tripId, {
      kind: "whisper",
      lat: 48.8566,
      lon: 2.3522,
      text: "Café de Flore?",
      name: "Maya",
    });
    await waitFor(() => owner.manager.getPeers(tripId).length === 1, "owner sees Maya");
    const peer = owner.manager.getPeers(tripId)[0];
    assert.equal(peer.name, "Maya");
    assert.equal(peer.whisperText, "Café de Flore?");
    assert.equal(peer.lat, 48.8566);

    // Sending an empty whisper clears peer's whisper immediately (Esc clear).
    viewer.manager.sendPresence(tripId, {
      kind: "whisper",
      lat: 48.8566,
      lon: 2.3522,
      text: "",
      name: "Maya",
    });
    await waitFor(
      () => owner.manager.getPeers(tripId)[0]?.whisperText === undefined,
      "owner sees cleared whisper",
    );

    // Local edit by viewer is NOT pushed to owner.
    const viewerTrip = await viewer.store.get(tripId);
    await viewer.agent.apply({
      tripId,
      revision: viewerTrip.revision,
      actions: [{ op: "trip.edit", fields: { title: "Unauthorized Title" } }],
    });
    await viewer.manager.flush(tripId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const ownerTrip = await owner.store.get(tripId);
    assert.equal(ownerTrip.title, "Presence Trip");
  } finally {
    suspendAll(owner, viewer);
  }
});
