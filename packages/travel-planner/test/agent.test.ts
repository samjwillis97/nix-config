import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createAgent } from "../src/agent.ts";
import { warnings as tripWarnings } from "../src/model.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import type { Batch, Trip } from "../src/types.ts";

// In-memory implementation of the store contract used to test agent behavior
// without IndexedDB or the browser.
class StubStore implements Store {
  trips = new Map<string, Trip>();
  writes = 0;
  listeners = new Set<() => void>();

  async list(): Promise<Trip[]> {
    return Array.from(this.trips.values(), (trip) => structuredClone(trip));
  }

  async get(id: string): Promise<Trip> {
    const trip = this.trips.get(id);
    if (!trip) {
      throw new Error(`Unknown trip: ${id}`);
    }
    return structuredClone(trip);
  }

  async put(trip: Trip, expectedRevision: number | null): Promise<void> {
    const current = this.trips.get(trip.id);
    if (expectedRevision === null) {
      if (current) {
        throw new Error(`Trip already exists: ${trip.id}`);
      }
    } else {
      if (!current) {
        throw new Error(`Unknown trip: ${trip.id}`);
      }
      if (current.revision !== expectedRevision) {
        throw new Error(`Stale revision: expected ${expectedRevision}, found ${current.revision}`);
      }
    }
    this.writes += 1;
    this.trips.set(trip.id, structuredClone(trip));
    for (const listener of this.listeners) {
      listener();
    }
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const current = this.trips.get(id);
    if (!current) {
      throw new Error(`Unknown trip: ${id}`);
    }
    if (current.revision !== expectedRevision) {
      throw new Error(`Stale revision: expected ${expectedRevision}, found ${current.revision}`);
    }
    this.trips.delete(id);
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// A stub store that also persists undo history and undo graphs the way IndexedDB does.
class PersistentStubStore extends StubStore {
  histories = new Map<string, HistoryRecord>();
  graphs = new Map<string, UndoGraph>();

  async getHistory(tripId: string): Promise<HistoryRecord | null> {
    const record = this.histories.get(tripId);
    return record ? structuredClone(record) : null;
  }

  async putHistory(tripId: string, record: HistoryRecord): Promise<void> {
    this.histories.set(tripId, structuredClone(record));
  }

  async getGraph(tripId: string): Promise<UndoGraph | null> {
    const graph = this.graphs.get(tripId);
    return graph ? structuredClone(graph) : null;
  }

  async putGraph(tripId: string, graph: UndoGraph): Promise<void> {
    this.graphs.set(tripId, structuredClone(graph));
  }
}

// Creates an agent backed by a fresh stub store.
function setup() {
  const store = new StubStore();
  return { store, agent: createAgent(store) };
}

// Creates an agent backed by a stub store that persists undo history.
function persistentSetup() {
  const store = new PersistentStubStore();
  return { store, agent: createAgent(store) };
}

// Creates a batch with the given actions against a trip's current revision.
function batchFor(trip: Trip, actions: Batch["actions"]): Batch {
  return { tripId: trip.id, revision: trip.revision, actions };
}

test("create, list, read and warnings expose trips through the store", async () => {
  const { agent } = setup();
  const created = await agent.create("Kyoto in spring");

  assert.equal(created.title, "Kyoto in spring");
  assert.equal(created.revision, 1);
  assert.ok(created.id.length > 0);

  const listed = await agent.list();
  assert.deepEqual(listed, [created]);

  const read = await agent.read(created.id);
  assert.deepEqual(read, created);
  read.title = "Mutated copy";
  assert.equal((await agent.read(created.id)).title, "Kyoto in spring");

  assert.deepEqual(await agent.warnings(created.id), tripWarnings(created));

  const untitled = await agent.create();
  assert.equal(typeof untitled.title, "string");
  assert.equal((await agent.list()).length, 2);
});

test("undo cannot roll back someone else's intervening edit", async () => {
  // Use two agents sharing storage, as in two browser tabs.
  const { agent, store } = setup();
  const other = createAgent(store);
  const first = await agent.create();
  const rename = (trip: Trip, title: string) =>
    batchFor(trip, [{ op: "trip.edit", fields: { title } }]);
  const local = await agent.apply(rename(first, "Local"));
  const remote = await other.apply(rename(local, "Remote"));
  await assert.rejects(agent.undo(remote.id, remote.revision), /undo/i);
  const resumed = await agent.apply(rename(remote, "Resumed"));
  const restored = await agent.undo(remote.id, resumed.revision);
  assert.equal(restored.title, "Remote");
  await assert.rejects(agent.undo(remote.id, restored.revision), /undo/i);
});

test("preview proposes changes without writing to the store", async () => {
  const { agent, store } = setup();
  const trip = await agent.create("Original");
  const beforeWrites = store.writes;
  const preview = await agent.preview(
    batchFor(trip, [{ op: "trip.edit", fields: { title: "Preview" } }]),
  );

  assert.equal(preview.title, "Preview");
  assert.equal(preview.revision, trip.revision + 1);
  assert.equal(store.writes, beforeWrites);
  assert.deepEqual(await agent.read(trip.id), trip);
});

test("apply commits a validated batch and rejects stale rewrites", async () => {
  const { agent, store } = setup();
  const trip = await agent.create("Original");
  const batch = batchFor(trip, [{ op: "trip.edit", fields: { title: "Applied" } }]);
  const applied = await agent.apply(batch);

  assert.equal(applied.title, "Applied");
  assert.equal(applied.revision, trip.revision + 1);
  assert.deepEqual(await agent.read(trip.id), applied);

  const writes = store.writes;
  await assert.rejects(agent.apply(batch), /revision|stale/i);
  assert.equal(store.writes, writes);
  assert.deepEqual(await agent.read(trip.id), applied);
});

test("undo restores prior state by explicit trip ID and revision", async () => {
  const { agent } = setup();
  const first = await agent.create("First");
  const second = await agent.create("Second");

  const editedFirst = await agent.apply(
    batchFor(first, [{ op: "trip.edit", fields: { title: "First edited" } }]),
  );
  const editedSecond = await agent.apply(
    batchFor(second, [{ op: "trip.edit", fields: { title: "Second edited" } }]),
  );

  // Stale, wrong-trip and missing-history undos do not write.
  await assert.rejects(agent.undo(first.id, first.revision), /revision|stale/i);
  await assert.rejects(agent.undo(first.id, editedFirst.revision + 1), /revision|stale/i);

  const restored = await agent.undo(first.id, editedFirst.revision);
  assert.equal(restored.title, "First");
  assert.equal(restored.revision, editedFirst.revision + 1);
  assert.equal((await agent.read(second.id)).title, editedSecond.title);

  await assert.rejects(agent.undo(first.id, editedFirst.revision), /revision|stale/i);
  await assert.rejects(agent.undo(first.id, restored.revision), /undo|history/i);
});

test("undo unwinds multiple applied batches for the same trip", async () => {
  const { agent } = setup();
  const created = await agent.create("Base");
  const second = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Second" } }]),
  );
  const third = await agent.apply(
    batchFor(second, [{ op: "trip.edit", fields: { title: "Third" } }]),
  );

  const backToSecond = await agent.undo(created.id, third.revision);
  assert.equal(backToSecond.title, "Second");
  assert.equal(backToSecond.revision, third.revision + 1);

  const backToBase = await agent.undo(created.id, backToSecond.revision);
  assert.equal(backToBase.title, "Base");
  assert.equal(backToBase.revision, backToSecond.revision + 1);
});

test("duplicate creates a separate copy with fresh IDs", async () => {
  const { agent, store } = setup();
  const trip = await agent.create("Original");
  const dayId = randomUUID();
  const entryId = randomUUID();
  const populated = await agent.apply(
    batchFor(trip, [
      { op: "day.add", day: { id: dayId, title: "Day one" } },
      {
        op: "entry.add",
        entry: { id: entryId, kind: "note", title: "Idea", dayId },
      },
    ]),
  );

  const copy = await agent.duplicate(populated.id);
  assert.notEqual(copy.id, populated.id);
  assert.equal(copy.title, populated.title);
  assert.notEqual(copy.days[0].id, populated.days[0].id);
  assert.notEqual(copy.entries[0].id, populated.entries[0].id);
  assert.equal(copy.entries[0].dayId, copy.days[0].id);
  assert.equal(store.trips.size, 2);

  // Editing the copy leaves the original untouched.
  const edited = await agent.apply(
    batchFor(copy, [{ op: "trip.edit", fields: { title: "Copy" } }]),
  );
  assert.equal(edited.title, "Copy");
  assert.equal((await agent.read(populated.id)).title, "Original");
});

test("export and import round-trip through store encoding with fresh IDs", async () => {
  const { agent, store } = setup();
  const trip = await agent.create("Backup");
  const dayId = randomUUID();
  const updated = await agent.apply(
    batchFor(trip, [{ op: "day.add", day: { id: dayId, title: "Day one" } }]),
  );

  const exported = await agent.exportTrip(updated.id);
  assert.equal(typeof exported, "string");
  const imported = await agent.importTrip(exported);
  assert.notEqual(imported.id, updated.id);
  assert.equal(imported.title, "Backup");
  assert.equal(imported.days.length, 1);
  assert.notEqual(imported.days[0].id, dayId);
  assert.equal(store.trips.size, 2);
  assert.deepEqual(await agent.read(updated.id), updated);

  // Importing the same bytes again creates another distinct copy.
  const again = await agent.importTrip(exported);
  assert.notEqual(again.id, imported.id);
  assert.notEqual(again.days[0].id, imported.days[0].id);
  assert.equal(store.trips.size, 3);

  await assert.rejects(agent.importTrip("{not json"));
  await assert.rejects(agent.importTrip(JSON.stringify({ id: "incomplete" })));
  assert.equal(store.trips.size, 3);
});

test("remove deletes only the addressed trip at the expected revision", async () => {
  const { agent, store } = setup();
  const first = await agent.create("First");
  const second = await agent.create("Second");
  const edited = await agent.apply(
    batchFor(first, [{ op: "trip.edit", fields: { title: "First edited" } }]),
  );

  await assert.rejects(agent.remove(first.id, first.revision), /revision|stale/i);
  assert.equal(store.trips.size, 2);

  await agent.remove(first.id, edited.revision);
  assert.equal(store.trips.size, 1);
  await assert.rejects(agent.read(first.id));
  assert.equal((await agent.read(second.id)).title, "Second");
});

test("describe publishes the action schema and a JSON sample batch", async () => {
  const { agent } = setup();
  const description = agent.describe();
  const ops = new Set(description.actions.map((action) => action.op));

  for (const op of [
    "trip.edit",
    "day.add",
    "day.edit",
    "day.move",
    "day.delete",
    "entry.add",
    "entry.edit",
    "entry.move",
    "entry.delete",
    "place.add",
    "place.edit",
    "place.delete",
  ] as const) {
    assert.ok(ops.has(op), `missing schema for ${op}`);
  }

  assert.equal(typeof description.sample.tripId, "string");
  assert.equal(typeof description.sample.revision, "number");
  assert.ok(description.sample.actions.length > 0);
  assert.doesNotThrow(() => JSON.stringify(description));
  for (const action of description.sample.actions) {
    assert.ok(ops.has(action.op));
  }
});

test("undo history survives an agent reload through persisted store history", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const edited = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Edited" } }]),
  );

  assert.ok(store.histories.has(created.id));
  const reloaded = createAgent(store);
  await reloaded.list();
  assert.equal(reloaded.canUndo(created.id, edited.revision), true);

  const restored = await reloaded.undo(created.id, edited.revision);
  assert.equal(restored.title, "Base");
  assert.equal(reloaded.canUndo(created.id, restored.revision), false);

  const afterReload = createAgent(store);
  await afterReload.list();
  assert.equal(afterReload.canUndo(created.id, restored.revision), false);
});

test("a reloaded agent hydrates undo history on direct undo and stacks edits", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const second = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Second" } }]),
  );
  const third = await agent.apply(
    batchFor(second, [{ op: "trip.edit", fields: { title: "Third" } }]),
  );

  const reloaded = createAgent(store);
  const backToSecond = await reloaded.undo(created.id, third.revision);
  assert.equal(backToSecond.title, "Second");
  assert.equal(backToSecond.revision, third.revision + 1);
  const backToBase = await reloaded.undo(created.id, backToSecond.revision);
  assert.equal(backToBase.title, "Base");
});

test("persisted history still refuses to undo across another agent's edit", async () => {
  const { store, agent } = persistentSetup();
  const other = createAgent(store);
  const first = await agent.create();
  const local = await agent.apply(
    batchFor(first, [{ op: "trip.edit", fields: { title: "Local" } }]),
  );
  const remote = await other.apply(
    batchFor(local, [{ op: "trip.edit", fields: { title: "Remote" } }]),
  );

  await assert.rejects(agent.undo(remote.id, remote.revision), /undo/i);
});

test("remove clears persisted undo history for the deleted trip", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const edited = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Edited" } }]),
  );

  await agent.remove(created.id, edited.revision);
  assert.deepEqual(store.histories.get(created.id), { head: 0, stack: [] });
});

test("resolve fuzzy-matches days, places and entries case-insensitively", async () => {
  const { agent } = setup();
  const created = await agent.create("Trip");
  const trip = await agent.apply(
    batchFor(created, [
      { op: "day.add", day: { id: "day-1", title: "Day 1 · Paris" } },
      {
        op: "place.add",
        place: { id: "p1", name: "Paris", lat: 48.86, lon: 2.35 },
      },
      {
        op: "entry.add",
        entry: {
          id: "e1",
          kind: "visit",
          title: "Uncommon Paris walk",
          dayId: "day-1",
          placeId: "p1",
        },
      },
      {
        op: "entry.add",
        entry: { id: "e2", kind: "note", title: "Pack raincoat" },
      },
    ]),
  );

  const found = await agent.resolve(trip.id, "PARIS");
  assert.deepEqual(
    found.days.map((day) => day.id),
    ["day-1"],
  );
  assert.deepEqual(
    found.places.map((place) => place.id),
    ["p1"],
  );
  assert.deepEqual(
    found.entries.map((entry) => entry.id),
    ["e1"],
  );

  const fuzzy = await agent.resolve(trip.id, "pars");
  assert.ok(fuzzy.places.some((place) => place.id === "p1"));

  assert.deepEqual(await agent.resolve(trip.id, "   "), {
    days: [],
    places: [],
    entries: [],
  });
});

test("agent maintains a persistent undo graph across edits and reloads", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const renamed = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Renamed" } }]),
  );
  const graph = await agent.getHistoryGraph(created.id);
  assert.equal(graph.nodes[graph.headId].snapshot.title, "Renamed");

  const timeline = Object.values(graph.nodes);
  assert.equal(timeline.length, 2);
  assert.ok(store.graphs.has(created.id));

  const reloaded = createAgent(store);
  const reloadedGraph = await reloaded.getHistoryGraph(created.id);
  assert.equal(reloadedGraph.headId, graph.headId);
  assert.equal(renamed.title, "Renamed");
});

test("agent checkpoint, fork, compare and checkout preserve alternative branches", async () => {
  const { agent } = persistentSetup();
  const created = await agent.create("Base");
  const edited = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Edited" } }]),
  );
  const checkpointed = await agent.checkpoint(created.id, "Checkpoint");
  const checkpointId = checkpointed.headId;
  assert.equal(checkpointed.nodes[checkpointId].kind, "checkpoint");

  const base = await agent.getHistoryGraph(created.id);
  const rootId = Object.values(base.nodes).find((node) => node.kind === "root")?.id;
  assert.ok(rootId);

  const forked = await agent.forkBranch(created.id, "alternate", rootId);
  assert.ok(Object.hasOwn(forked.branches, "alternate"));
  const altHeadId = forked.headId;

  const restored = await agent.checkout(created.id, edited.revision, altHeadId);
  assert.equal(restored.title, "Base");
  assert.equal(restored.revision, edited.revision + 1);
  const afterCheckout = await agent.getHistoryGraph(created.id);
  assert.equal(afterCheckout.headId, altHeadId);
  assert.ok(Object.hasOwn(afterCheckout.branches, "main"));

  const deltas = await agent.compareBranches(created.id, rootId, checkpointId);
  assert.equal(deltas.daysDelta, 0);
});

// AgentOptions defaults and per-call MutationMeta attribute applied edits,
// checkpoints, forks and undo restore nodes in the persistent undo graph.
test("apply, undo, checkpoint and forkBranch attribute author and authorLabel", async () => {
  const { store } = persistentSetup();
  const configured = createAgent(store, {
    defaultAuthor: "agent",
    defaultAuthorLabel: "Waybook MCP",
  });
  const created = await configured.create("Base");
  const agentEdit = await configured.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Agent edit" } }]),
  );
  let graph = await configured.getHistoryGraph(created.id);
  const agentHead = graph.nodes[graph.headId];
  assert.equal(agentHead.author, "agent");
  assert.equal(agentHead.authorLabel, "Waybook MCP");
  assert.equal(agentHead.label, "Rename trip to “Agent edit”");

  const userEdit = await configured.apply(
    batchFor(agentEdit, [{ op: "trip.edit", fields: { title: "User edit" } }]),
    { author: "user", authorLabel: "Sam", label: "Manual rename" },
  );
  graph = await configured.getHistoryGraph(created.id);
  const userHead = graph.nodes[graph.headId];
  assert.equal(userHead.author, "user");
  assert.equal(userHead.authorLabel, "Sam");
  assert.equal(userHead.label, "Manual rename");

  const checkpointed = await configured.checkpoint(created.id, "Agent checkpoint", {
    author: "system",
    authorLabel: "Auto save",
  });
  const checkpointNode = checkpointed.nodes[checkpointed.headId];
  assert.equal(checkpointNode.author, "system");
  assert.equal(checkpointNode.authorLabel, "Auto save");

  const forked = await configured.forkBranch(created.id, "default-meta");
  const forkNode = forked.nodes[forked.headId];
  assert.equal(forkNode.author, "agent");
  assert.equal(forkNode.authorLabel, "Waybook MCP");

  const undone = await configured.undo(created.id, userEdit.revision, {
    author: "agent",
    authorLabel: "Waybook MCP undo",
    label: "Agent undo",
  });
  assert.equal(undone.title, "Agent edit");
  graph = await configured.getHistoryGraph(created.id);
  const restoreNode = graph.nodes[graph.headId];
  assert.equal(restoreNode.kind, "restore");
  assert.equal(restoreNode.label, "Agent undo");
  assert.equal(restoreNode.author, "agent");
  assert.equal(restoreNode.authorLabel, "Waybook MCP undo");
});

// undoLastAgent walks the current parent chain to the newest agent node and
// restores its parent snapshot at revision + 1 while keeping all nodes intact.
test("undoLastAgent restores the parent snapshot non-destructively", async () => {
  const { agent } = persistentSetup();
  const created = await agent.create("Base");
  const agentEdit = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Agent edit" } }]),
    { author: "agent", authorLabel: "Waybook agent" },
  );
  const userEdit = await agent.apply(
    batchFor(agentEdit, [{ op: "trip.edit", fields: { title: "User edit" } }]),
    { author: "user", authorLabel: "Sam" },
  );
  const before = await agent.getHistoryGraph(created.id);
  const agentNode = Object.values(before.nodes).find((node) => node.author === "agent");
  assert.ok(agentNode);
  assert.equal(agentNode.snapshot.title, "Agent edit");
  assert.ok(agentNode.parentId !== null);
  const nodeCountBefore = Object.keys(before.nodes).length;

  const restored = await agent.undoLastAgent(userEdit.id, userEdit.revision);
  assert.equal(restored.title, "Base");
  assert.equal(restored.revision, userEdit.revision + 1);

  const after = await agent.getHistoryGraph(created.id);
  assert.equal(after.headId, agentNode.parentId);
  assert.equal(Object.keys(after.nodes).length, nodeCountBefore);
  assert.ok(Object.hasOwn(after.nodes, agentNode.id));
  assert.equal(after.nodes[agentNode.id].snapshot.title, "Agent edit");
  assert.equal(after.nodes[agentNode.id].authorLabel, "Waybook agent");

  // The undone agent node still has its parent link, so the tree stays connected.
  assert.equal(after.nodes[agentNode.id].parentId, agentNode.parentId);
});

// undoLastAgent rejects trips whose branch contains no non-root agent edit.
test("undoLastAgent rejects when no agent edit exists on the current branch", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const userEdit = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "User edit" } }]),
  );

  await assert.rejects(
    agent.undoLastAgent(userEdit.id, userEdit.revision),
    /No agent edits to undo on the current branch/,
  );
  assert.deepEqual(await agent.read(userEdit.id), userEdit);
  assert.equal(store.writes, 2);

  // A stale revision is rejected before any history walk or write.
  await assert.rejects(agent.undoLastAgent(created.id, created.revision), /revision|stale/i);
  assert.deepEqual(await agent.read(userEdit.id), userEdit);
});

// checkout with MutationMeta moves the head without creating duplicate nodes.
test("checkout accepts metadata without duplicating graph nodes", async () => {
  const { agent } = persistentSetup();
  const created = await agent.create("Base");
  const edited = await agent.apply(
    batchFor(created, [{ op: "trip.edit", fields: { title: "Edited" } }]),
  );
  const before = await agent.getHistoryGraph(created.id);
  const rootId = Object.values(before.nodes).find((node) => node.kind === "root")?.id;
  assert.ok(rootId);
  const nodeCountBefore = Object.keys(before.nodes).length;

  const restored = await agent.checkout(created.id, edited.revision, rootId, {
    author: "agent",
    authorLabel: "Waybook agent",
    label: "Checkout root",
  });
  assert.equal(restored.title, "Base");
  const after = await agent.getHistoryGraph(created.id);
  assert.equal(after.headId, rootId);
  assert.equal(Object.keys(after.nodes).length, nodeCountBefore);
  assert.ok(Object.hasOwn(after.nodes, before.headId));
});

test("ACTION_DOCS matches model fields and SAMPLE_BATCH starts at revision 1", () => {
  const { agent } = setup();
  const described = agent.describe();
  assert.equal(described.sample.revision, 1);

  const tripEdit = described.actions.find((a) => a.op === "trip.edit");
  assert.ok(tripEdit?.fields?.fxRates);
  assert.ok(tripEdit?.fields?.fieldCard);
  assert.ok(tripEdit?.fields?.travelers);
  assert.match(described.workflow, /waybook_query_summary/);
  assert.match(described.workflow, /waybook_get_readiness/);
  assert.match(described.workflow, /waybook_reality_check/);
  assert.match(described.workflow, /waybook_propose_checklist/);
  assert.match(described.workflow, /waybook_optimize_day_route/);
  assert.match(described.workflow, /waybook_propose_batch/);

  const entryAdd = described.actions.find((a) => a.op === "entry.add");
  assert.match(entryAdd?.fields?.entry ?? "", /isIdea/);
  assert.match(entryAdd?.fields?.entry ?? "", /costCurrency/);
  assert.match(entryAdd?.fields?.entry ?? "", /fxRateFixed/);
  assert.match(entryAdd?.fields?.entry ?? "", /actualCostMinor/);
  assert.match(entryAdd?.fields?.entry ?? "", /paidBy/);
  assert.match(entryAdd?.fields?.entry ?? "", /splitMode/);
  assert.match(entryAdd?.fields?.entry ?? "", /splitAmong/);
  assert.match(entryAdd?.fields?.entry ?? "", /votes/);

  const entryEdit = described.actions.find((a) => a.op === "entry.edit");
  assert.match(entryEdit?.fields?.mode ?? "", /\bcycle\b/);
  assert.ok(entryEdit?.fields?.isIdea);
  assert.ok(entryEdit?.fields?.costCurrency);
  assert.ok(entryEdit?.fields?.fxRateFixed);
  assert.ok(entryEdit?.fields?.actualCostMinor);
  assert.ok(entryEdit?.fields?.paidBy);
  assert.ok(entryEdit?.fields?.splitMode);
  assert.ok(entryEdit?.fields?.splitAmong);
  assert.ok(entryEdit?.fields?.votes);
});

test("adopt skips un-rebaseable undo snapshots instead of throwing post-write", async () => {
  const { store, agent } = persistentSetup();
  const created = await agent.create("Base");
  const withDay = await agent.apply(
    batchFor(created, [
      { op: "day.add", day: { id: "d1", title: "Day 1" } },
      { op: "entry.add", entry: { id: "e1", kind: "visit", title: "Stop 1", dayId: "d1" } },
    ]),
  );

  // Remote edit modifies the entry that did not exist in the root snapshot on
  // the undo stack, which fails applyPatch when rebasing the older snapshot.
  const merged: Trip = {
    ...structuredClone(withDay),
    entries: [{ ...withDay.entries[0], title: "Remote stop 1" }],
  };
  const adopted = await agent.adopt(merged, withDay.revision, {
    author: "user",
    authorLabel: "Peer",
  });
  assert.equal(adopted.revision, withDay.revision + 1);
  assert.equal(adopted.entries[0].title, "Remote stop 1");
  assert.equal((await store.get(created.id)).entries[0].title, "Remote stop 1");
});

test("remove calls store.deleteGraph when supported", async () => {
  const deletedGraphs: string[] = [];
  const store = new PersistentStubStore();
  (store as PersistentStubStore & { deleteGraph: (id: string) => Promise<void> }).deleteGraph =
    async (tripId: string) => {
      deletedGraphs.push(tripId);
      store.graphs.delete(tripId);
    };
  const agent = createAgent(store);
  const created = await agent.create("Delete me");
  assert.ok(store.graphs.has(created.id));
  await agent.remove(created.id, created.revision);
  assert.deepEqual(deletedGraphs, [created.id]);
  assert.equal(store.graphs.has(created.id), false);
});

test("resolve ranks strong matches first and caps subsequence fallback at 15", async () => {
  const { agent } = setup();
  const created = await agent.create("Rank trip");
  const actions: Batch["actions"] = [];
  for (let index = 0; index < 25; index += 1) {
    actions.push({
      op: "entry.add",
      entry: {
        id: `sub-${index}`,
        kind: "note",
        // Ordered subsequence match for "abc", but NOT a substring match.
        title: `alpha ${index} beta gamma charlie`,
      },
    });
  }
  actions.push({
    op: "entry.add",
    entry: { id: "exact-sub", kind: "note", title: "abc" },
  });
  actions.push({
    op: "entry.add",
    entry: { id: "contains-sub", kind: "note", title: "the abc spot" },
  });
  await agent.apply(batchFor(created, actions));

  const found = await agent.resolve(created.id, "abc");
  assert.equal(found.entries[0].id, "exact-sub");
  assert.equal(found.entries[1].id, "contains-sub");
  // 2 strong matches + top 15 subsequence matches = 17.
  assert.equal(found.entries.length, 17);
});

test("agent proposeSuggestion, acceptProposal, tryProposalOnBranch, and dismissProposal", async () => {
  const { agent } = persistentSetup();
  const created = await agent.create("Proposal trip");
  const withDay = await agent.apply(
    batchFor(created, [{ op: "day.add", day: { id: "d1", title: "Day 1" } }]),
  );

  // Invalid proposal fails immediately without mutating trip revision.
  await assert.rejects(
    () =>
      agent.proposeSuggestion(withDay.id, withDay.revision, {
        title: "Broken suggestion",
        actions: [
          {
            op: "entry.add",
            entry: { id: "bad-entry", kind: "visit", title: "Bad", dayId: "no-such-day" },
          },
        ],
      }),
    /Unknown day/i,
  );
  assert.equal((await agent.read(withDay.id)).revision, withDay.revision);

  // Valid suggestion persists card and returns previewChanges.
  const proposed = await agent.proposeSuggestion(withDay.id, withDay.revision, {
    id: "prop-accept",
    authorLabel: "Claude Code",
    title: "Add Fushimi Inari",
    rationale: "Early morning avoids crowds",
    targetDayId: "d1",
    actions: [
      {
        op: "entry.add",
        entry: {
          id: "e-inari",
          kind: "visit",
          title: "Fushimi Inari",
          dayId: "d1",
          time: "07:00",
        },
      },
    ],
  });
  assert.equal(proposed.trip.entries.length, 0);
  assert.equal(proposed.proposal.authorLabel, "Claude Code");
  assert.equal(proposed.previewChanges.length, 1);
  assert.match(proposed.previewChanges[0].summary, /Add visit “Fushimi Inari” to Day 1/);

  // acceptProposal applies actions + dismisses atomically in ONE revision attributed to proposal author.
  const accepted = await agent.acceptProposal(
    withDay.id,
    proposed.trip.revision,
    proposed.proposal.id,
  );
  assert.equal(accepted.revision, proposed.trip.revision + 1);
  assert.equal(accepted.entries.length, 1);
  assert.equal(accepted.entries[0].title, "Fushimi Inari");
  assert.equal(accepted.proposals, undefined);
  const acceptGraph = await agent.getHistoryGraph(withDay.id);
  const acceptHead = acceptGraph.nodes[acceptGraph.headId];
  assert.equal(acceptHead.author, "agent");
  assert.equal(acceptHead.authorLabel, "Claude Code");
  assert.equal(acceptHead.label, "Add Fushimi Inari");

  // tryProposalOnBranch forks a new branch and leaves main untouched for side-by-side compare.
  const proposed2 = await agent.proposeSuggestion(withDay.id, accepted.revision, {
    id: "prop-branch-1234",
    authorLabel: "OpenCode",
    title: "Add Uji tea detour",
    actions: [
      {
        op: "entry.add",
        entry: { id: "e-uji", kind: "visit", title: "Uji tea", dayId: "d1", costMinor: 2500 },
      },
    ],
  });
  const tried = await agent.tryProposalOnBranch(
    withDay.id,
    proposed2.trip.revision,
    proposed2.proposal.id,
  );
  assert.equal(tried.branchName, "proposal-prop-bra");
  assert.equal(tried.trip.entries.length, 2);
  assert.equal(tried.trip.proposals, undefined);
  assert.equal(tried.graph.nodes[tried.baseNodeId].snapshot.entries.length, 1);
  const diff = await agent.compareBranches(withDay.id, tried.baseNodeId, tried.graph.headId);
  assert.equal(diff.stopsDelta, 1);
  assert.equal(diff.plannedDeltaMinor, 2500);

  // dismissProposal removes a suggestion without altering entries.
  const proposed3 = await agent.proposeSuggestion(withDay.id, tried.trip.revision, {
    id: "prop-dismiss",
    authorLabel: "Antigravity",
    title: "Maybe skip Uji",
    actions: [{ op: "entry.delete", id: "e-uji" }],
  });
  const dismissed = await agent.dismissProposal(
    withDay.id,
    proposed3.trip.revision,
    proposed3.proposal.id,
    { author: "user", authorLabel: "Sam" },
  );
  assert.equal(dismissed.entries.length, 2);
  assert.equal(dismissed.proposals, undefined);

  const actionOps = agent.describe().actions.map((action) => action.op);
  assert.ok(actionOps.includes("proposal.add"));
  assert.ok(actionOps.includes("proposal.dismiss"));
});

test("agent.proposeSuggestion persists verifiedAt and sources provenance", async () => {
  const { agent } = setup();
  const created = await agent.create("Verified trip");
  const sources = [
    { label: "Official Museum Site", url: "https://example.com/museum" },
    { label: "Transit Timetable", url: "https://example.com/transit" },
  ];
  const { trip, proposal } = await agent.proposeSuggestion(created.id, created.revision, {
    title: "Update museum hours",
    verifiedAt: "2026-12-27",
    sources,
    actions: [{ op: "trip.edit", fields: { window: "Spring" } }],
  });
  assert.equal(proposal.verifiedAt, "2026-12-27");
  assert.deepEqual(proposal.sources, sources);

  const reloaded = await agent.read(trip.id);
  const saved = reloaded.proposals?.find((item) => item.id === proposal.id);
  assert.ok(saved);
  assert.equal(saved.verifiedAt, "2026-12-27");
  assert.deepEqual(saved.sources, sources);
});
