import assert from "node:assert/strict";
import test from "node:test";
import { distanceKm } from "../src/mapsLinks.ts";
import {
  MAX_AUTO_NODES,
  appendUndoNode,
  checkoutUndoNode,
  compareUndoNodes,
  computeTripMetrics,
  createUndoGraph,
  forkUndoBranch,
  listUndoTimeline,
  migrateLegacyHistory,
  saveCheckpoint,
} from "../src/undoTree.ts";
import type { Trip } from "../src/types.ts";

const PARIS = { lat: 48.8566, lon: 2.3522 };
const BERLIN = { lat: 52.52, lon: 13.405 };
const TRIP_ID = "trip-1";
const DAY_ONE = "day-1";
const DAY_TWO = "day-2";
const BUCKET_DAY = "bucket-1";
const PLACE_PARIS = "place-paris";
const PLACE_BERLIN = "place-berlin";
const PARIS_COST_MINOR = 1000;
const BERLIN_COST_MINOR = 2400;
const IDEA_COST_MINOR = 300;
const UNSCHEDULED_COST_MINOR = 200;

// Builds a minimal valid trip that tests can extend with days, entries or places.
function makeTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: TRIP_ID,
    revision: 1,
    title: "Base trip",
    currency: "USD",
    days: [],
    entries: [],
    places: [],
    ...overrides,
  };
}

// Builds the base Paris trip with one scheduled visit and one located place.
function parisTrip(revision = 1): Trip {
  return makeTrip({
    revision,
    days: [
      { id: DAY_ONE, title: "Day 1" },
      { id: DAY_TWO, title: "Day 2" },
    ],
    places: [
      { id: PLACE_PARIS, name: "Paris", lat: PARIS.lat, lon: PARIS.lon },
    ],
    entries: [
      {
        id: "entry-paris",
        kind: "visit",
        title: "Louvre",
        dayId: DAY_ONE,
        placeId: PLACE_PARIS,
        costMinor: PARIS_COST_MINOR,
      },
    ],
  });
}

// Adds a located Berlin visit to the Paris trip.
function parisBerlinTrip(revision = 2): Trip {
  const base = parisTrip(revision);
  return makeTrip({
    ...base,
    places: [
      ...base.places,
      { id: PLACE_BERLIN, name: "Berlin", lat: BERLIN.lat, lon: BERLIN.lon },
    ],
    entries: [
      ...base.entries,
      {
        id: "entry-berlin",
        kind: "visit",
        title: "Museum Island",
        dayId: DAY_TWO,
        placeId: PLACE_BERLIN,
        costMinor: BERLIN_COST_MINOR,
        booked: true,
      },
    ],
  });
}

test("computeTripMetrics counts scheduled stops, ideas, budget and haversine km", () => {
  const trip = makeTrip({
    days: [
      { id: DAY_ONE, title: "Day 1", kind: "day" },
      { id: DAY_TWO, title: "Day 2" },
      { id: BUCKET_DAY, title: "Ideas", kind: "bucket" },
    ],
    places: [
      { id: PLACE_PARIS, name: "Paris", lat: PARIS.lat, lon: PARIS.lon },
      { id: PLACE_BERLIN, name: "Berlin", lat: BERLIN.lat, lon: BERLIN.lon },
    ],
    entries: [
      {
        id: "e-paris",
        kind: "visit",
        title: "Louvre",
        dayId: DAY_ONE,
        placeId: PLACE_PARIS,
        costMinor: PARIS_COST_MINOR,
        booked: true,
      },
      {
        id: "e-berlin",
        kind: "visit",
        title: "Museum Island",
        dayId: DAY_TWO,
        placeId: PLACE_BERLIN,
        costMinor: BERLIN_COST_MINOR,
      },
      {
        id: "e-idea",
        kind: "visit",
        title: "Maybe cafe",
        dayId: DAY_TWO,
        isIdea: true,
        costMinor: IDEA_COST_MINOR,
      },
      {
        id: "e-unscheduled",
        kind: "visit",
        title: "Someday",
        costMinor: UNSCHEDULED_COST_MINOR,
      },
      {
        id: "e-bucket",
        kind: "visit",
        title: "Bucket item",
        dayId: BUCKET_DAY,
        costMinor: 400,
      },
    ],
  });

  const metrics = computeTripMetrics(trip);
  assert.equal(metrics.days, 3);
  assert.equal(metrics.stops, 2);
  assert.equal(metrics.ideas, 3);
  assert.equal(metrics.bookedMinor, PARIS_COST_MINOR);
  assert.equal(metrics.plannedMinor, BERLIN_COST_MINOR);
  assert.equal(
    metrics.ideasMinor,
    IDEA_COST_MINOR + UNSCHEDULED_COST_MINOR + 400,
  );
  assert.ok(
    Math.abs(metrics.km - distanceKm(PARIS, BERLIN)) < 0.0001,
    `expected Paris-Berlin distance, got ${metrics.km}`,
  );
});

// computeTripMetrics sums km across ordered non-transit day anchors only, ignoring later entries on the same day.
test("computeTripMetrics uses ordered non-transit day anchors for km", () => {
  const transitDay = "transit-1";
  const trip = makeTrip({
    days: [
      { id: transitDay, title: "Before · Frankfurt" },
      { id: DAY_ONE, title: "Day 1 · Paris" },
      { id: DAY_TWO, title: "Day 2 · Berlin" },
      { id: BUCKET_DAY, title: "Ideas", kind: "bucket" },
    ],
    places: [
      { id: PLACE_PARIS, name: "Paris", lat: PARIS.lat, lon: PARIS.lon },
      { id: PLACE_BERLIN, name: "Berlin", lat: BERLIN.lat, lon: BERLIN.lon },
      { id: "place-frankfurt", name: "Frankfurt", lat: 50.1109, lon: 8.6821 },
    ],
    entries: [
      {
        id: "e-transit",
        kind: "visit",
        title: "Frankfurt stop",
        dayId: transitDay,
        placeId: "place-frankfurt",
      },
      {
        id: "e-paris",
        kind: "visit",
        title: "Louvre",
        dayId: DAY_ONE,
        placeId: PLACE_PARIS,
      },
      {
        id: "e-berlin-first",
        kind: "visit",
        title: "Reichstag",
        dayId: DAY_ONE,
        placeId: PLACE_BERLIN,
      },
      {
        id: "e-berlin",
        kind: "visit",
        title: "Museum Island",
        dayId: DAY_TWO,
        placeId: PLACE_BERLIN,
      },
      {
        id: "e-bucket",
        kind: "visit",
        title: "Bucket item",
        dayId: BUCKET_DAY,
        placeId: PLACE_PARIS,
      },
    ],
  });

  const metrics = computeTripMetrics(trip);
  assert.ok(
    Math.abs(metrics.km - distanceKm(PARIS, BERLIN)) < 0.0001,
    `expected Paris-Berlin distance, got ${metrics.km}`,
  );
});

test("undo then edit keeps the old branch reachable and can switch back", () => {
  const base = makeTrip({ title: "Base" });
  let graph = createUndoGraph(base);
  const rootId = graph.headId;

  const firstEdit = makeTrip({ title: "Edited once", revision: 2 });
  graph = appendUndoNode(graph, firstEdit, { label: "Edit once" });
  const oldHeadId = graph.headId;

  // Undo through checkout, then make a divergent edit on the same branch.
  const undone = checkoutUndoNode(graph, rootId);
  assert.equal(undone.snapshot.title, "Base");
  graph = undone.graph;
  assert.equal(graph.headId, rootId);

  const secondEdit = makeTrip({ title: "Edited twice", revision: 3 });
  graph = appendUndoNode(graph, secondEdit, { label: "Edit twice" });
  const newHeadId = graph.headId;

  // The old edit node survived the divergent edit on its own branch.
  assert.ok(Object.hasOwn(graph.nodes, oldHeadId));
  assert.equal(graph.nodes[oldHeadId].snapshot.title, "Edited once");
  assert.equal(graph.nodes[oldHeadId].branch, "main");
  assert.equal(graph.branches.main, oldHeadId);
  assert.equal(graph.nodes[newHeadId].branch, "branch-2");
  assert.equal(graph.branches["branch-2"], newHeadId);

  // Switching back still restores the previous timeline.
  const switchedBack = checkoutUndoNode(graph, oldHeadId);
  assert.equal(switchedBack.snapshot.title, "Edited once");
  assert.notEqual(newHeadId, oldHeadId);
  assert.ok(Object.hasOwn(switchedBack.graph.nodes, newHeadId));
});

// Forking at a freshly forked head reuses the marker instead of stacking duplicate branch nodes.
test("forkUndoBranch and appendUndoNode skip redundant freshly forked duplicates", () => {
  const base = parisTrip(1);
  let graph = createUndoGraph(base);
  graph = forkUndoBranch(graph, "alt");
  const altHeadId = graph.headId;
  const nodeCount = Object.keys(graph.nodes).length;

  graph = forkUndoBranch(graph, "alt-2");
  assert.equal(graph.headId, altHeadId);
  assert.equal(Object.keys(graph.nodes).length, nodeCount);
  assert.equal(graph.branches["alt-2"], altHeadId);

  graph = appendUndoNode(graph, parisTrip(1), { label: "Same snapshot" });
  assert.equal(graph.headId, altHeadId);
  assert.equal(Object.keys(graph.nodes).length, nodeCount);
});

test("forking and comparing branches reports Berlin deltas", () => {
  const base = parisTrip(1);
  const withBerlin = parisBerlinTrip(2);
  let graph = createUndoGraph(base);
  const rootId = graph.headId;

  // Main branch receives the Berlin edit.
  graph = appendUndoNode(graph, withBerlin, { label: "Add Berlin" });
  const mainBerlinId = graph.headId;

  // Fork from base and add Berlin independently on the named branch.
  graph = forkUndoBranch(graph, "berlin", rootId);
  const branchMarkerId = graph.headId;
  assert.equal(graph.branches.berlin, branchMarkerId);
  assert.equal(graph.nodes[branchMarkerId].kind, "branch");
  graph = appendUndoNode(graph, withBerlin, {
    label: "Berlin branch edit",
    branch: "berlin",
  });
  const branchBerlinId = graph.headId;

  // Both branch heads remain in the graph.
  assert.ok(Object.hasOwn(graph.nodes, mainBerlinId));
  assert.ok(Object.hasOwn(graph.nodes, branchBerlinId));
  assert.equal(graph.branches.main, mainBerlinId);
  assert.equal(graph.branches.berlin, branchBerlinId);

  const deltas = compareUndoNodes(
    graph.nodes[rootId],
    graph.nodes[branchBerlinId],
  );
  assert.equal(deltas.daysDelta, 0);
  assert.equal(deltas.stopsDelta, 1);
  assert.equal(deltas.ideasDelta, 0);
  assert.ok(
    Math.abs(deltas.kmDelta - distanceKm(PARIS, BERLIN)) < 0.0001,
    `expected Berlin distance delta, got ${deltas.kmDelta}`,
  );
  assert.equal(deltas.bookedDeltaMinor, BERLIN_COST_MINOR);
  assert.equal(deltas.plannedDeltaMinor, 0);
});

test("checkpoint is never pruned while disposable nodes are trimmed", () => {
  const base = parisTrip(1);
  let graph = createUndoGraph(base);
  graph = saveCheckpoint(graph, base, "Booked baseline");
  const checkpointId = graph.headId;
  assert.equal(graph.nodes[checkpointId].kind, "checkpoint");

  for (let index = 0; index < MAX_AUTO_NODES + 20; index += 1) {
    const snapshot = makeTrip({
      title: `Edit ${index}`,
      revision: index + 2,
      days: base.days,
      entries: base.entries,
      places: base.places,
    });
    graph = appendUndoNode(graph, snapshot, { label: `Edit ${index}` });
  }

  assert.ok(Object.keys(graph.nodes).length <= MAX_AUTO_NODES);
  assert.ok(Object.hasOwn(graph.nodes, "root"));
  assert.ok(Object.hasOwn(graph.nodes, checkpointId));
  assert.ok(Object.hasOwn(graph.nodes, graph.headId));
  assert.equal(graph.nodes[checkpointId].kind, "checkpoint");
});

test("branch heads survive trimming and sibling branches are never deleted", () => {
  const base = parisTrip(1);
  let graph = createUndoGraph(base);
  const rootId = graph.headId;
  graph = forkUndoBranch(graph, "keep", rootId);
  const keepBranchHead = graph.headId;
  graph = checkoutUndoNode(graph, rootId).graph;

  for (let index = 0; index < MAX_AUTO_NODES + 10; index += 1) {
    graph = appendUndoNode(graph, parisTrip(index + 2), {
      label: `Main edit ${index}`,
    });
  }

  assert.ok(Object.hasOwn(graph.nodes, keepBranchHead));
  assert.equal(graph.branches.keep, keepBranchHead);
  assert.equal(graph.nodes[keepBranchHead].kind, "branch");
});

test("listUndoTimeline returns newest nodes first", () => {
  let graph = createUndoGraph(makeTrip({ title: "Root" }));
  const rootId = graph.headId;
  graph = appendUndoNode(graph, makeTrip({ title: "First" }), {
    label: "First",
  });
  const firstId = graph.headId;
  graph = saveCheckpoint(graph, makeTrip({ title: "Second" }), "Second");
  const secondId = graph.headId;

  const timeline = listUndoTimeline(graph);
  assert.equal(timeline.length, 3);
  assert.equal(timeline[0].id, secondId);
  assert.equal(timeline[1].id, firstId);
  assert.equal(timeline[2].id, rootId);
});

test("migrateLegacyHistory preserves the stack and ends at the current trip", () => {
  const base = makeTrip({ title: "Base", revision: 1 });
  const current = makeTrip({ title: "Current", revision: 2 });
  const graph = migrateLegacyHistory("trip-1", current, {
    head: 2,
    stack: [base],
  });

  assert.equal(graph.tripId, "trip-1");
  assert.equal(Object.keys(graph.nodes).length, 2);
  assert.equal(graph.nodes[graph.headId].snapshot.title, "Current");
  assert.equal(graph.nodes[graph.headId].snapshot.revision, 2);
  const root = Object.values(graph.nodes).find((node) => node.kind === "root");
  assert.ok(root);
  assert.equal(root.snapshot.title, "Base");

  const timeline = listUndoTimeline(graph);
  assert.equal(timeline[0].id, graph.headId);
  assert.equal(timeline[1].kind, "root");

  const noLegacy = migrateLegacyHistory("trip-1", current, null);
  assert.equal(Object.keys(noLegacy.nodes).length, 1);
  assert.equal(noLegacy.nodes[noLegacy.headId].snapshot.title, "Current");
});

// Appending, checkpointing and forking keep author and authorLabel on nodes,
// and timeline clones plus graph pruning preserve them on protected nodes.
test("author and authorLabel survive append, checkpoint, fork, timeline and pruning", () => {
  const base = parisTrip(1);
  let graph = createUndoGraph(base);

  graph = appendUndoNode(graph, parisTrip(2), {
    label: "Agent edit",
    author: "agent",
    authorLabel: "Waybook agent",
  });
  const agentNodeId = graph.headId;
  assert.equal(graph.nodes[agentNodeId].author, "agent");
  assert.equal(graph.nodes[agentNodeId].authorLabel, "Waybook agent");

  graph = saveCheckpoint(graph, parisTrip(3), "Agent checkpoint", {
    author: "agent",
    authorLabel: "MCP checkpoint",
  });
  const checkpointId = graph.headId;
  assert.equal(graph.nodes[checkpointId].author, "agent");
  assert.equal(graph.nodes[checkpointId].authorLabel, "MCP checkpoint");

  graph = forkUndoBranch(graph, "agent-branch", checkpointId, {
    author: "agent",
    authorLabel: "MCP fork",
  });
  const forkId = graph.headId;
  assert.equal(graph.nodes[forkId].author, "agent");
  assert.equal(graph.nodes[forkId].authorLabel, "MCP fork");

  const timeline = listUndoTimeline(graph);
  const timelineFork = timeline.find((node) => node.id === forkId);
  const timelineCheckpoint = timeline.find((node) => node.id === checkpointId);
  assert.equal(timelineFork?.authorLabel, "MCP fork");
  assert.equal(timelineCheckpoint?.authorLabel, "MCP checkpoint");

  // Mutating returned timeline clones must not leak back into the graph.
  if (timelineFork !== undefined) {
    timelineFork.authorLabel = "Mutated clone";
  }
  assert.equal(graph.nodes[forkId].authorLabel, "MCP fork");

  // Trim main-branch edits while the fork branch head stays protected.
  graph = checkoutUndoNode(graph, checkpointId).graph;
  for (let index = 0; index < MAX_AUTO_NODES + 10; index += 1) {
    graph = appendUndoNode(graph, parisTrip(index + 4), {
      label: `Trim edit ${index}`,
    });
  }
  assert.ok(Object.hasOwn(graph.nodes, checkpointId));
  assert.ok(Object.hasOwn(graph.nodes, forkId));
  assert.equal(graph.nodes[checkpointId].authorLabel, "MCP checkpoint");
  assert.equal(graph.nodes[forkId].authorLabel, "MCP fork");
});
