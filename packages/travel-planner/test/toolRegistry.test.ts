import assert from "node:assert/strict";
import test from "node:test";

import { WAYBOOK_TOOLS, executeWaybookTool } from "../src/toolRegistry.ts";
import type { WaybookToolApi } from "../src/toolRegistry.ts";
import type { Store } from "../src/store.ts";
import type { Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";

class MemoryStore implements Store {
  trips = new Map<string, Trip>();
  graphs = new Map<string, UndoGraph>();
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
    } else if (!current) {
      throw new Error(`Unknown trip: ${trip.id}`);
    } else if (current.revision !== expectedRevision) {
      throw new Error(`Stale revision: expected ${expectedRevision}, found ${current.revision}`);
    }
    this.trips.set(trip.id, structuredClone(trip));
    for (const listener of this.listeners) {
      listener();
    }
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const current = this.trips.get(id);
    if (!current || current.revision !== expectedRevision) {
      throw new Error(`Cannot remove trip: ${id}`);
    }
    this.trips.delete(id);
  }

  async getGraph(tripId: string): Promise<UndoGraph | null> {
    const graph = this.graphs.get(tripId);
    return graph ? structuredClone(graph) : null;
  }

  async putGraph(tripId: string, graph: UndoGraph): Promise<void> {
    this.graphs.set(tripId, structuredClone(graph));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

function makeApi(): WaybookToolApi {
  return { store: new MemoryStore() };
}

function toolByName(name: string) {
  const tool = WAYBOOK_TOOLS.find((entry) => entry.name === name);
  assert.ok(tool, `missing tool ${name}`);
  return tool;
}

test("deduplicated batch action schemas are compact and list valid op enums", () => {
  const serializedSize = JSON.stringify(WAYBOOK_TOOLS).length;
  assert.ok(
    serializedSize < 40_000,
    `expected compact tool registry (<40KB), got ${serializedSize}`,
  );

  for (const name of ["waybook_preview_batch", "waybook_apply_batch", "waybook_propose_batch"]) {
    const tool = toolByName(name);
    const actionsProp = (
      tool.inputSchema.properties as Record<
        string,
        {
          items?: {
            oneOf?: unknown[];
            description?: string;
            properties?: { op?: { enum?: string[] } };
          };
        }
      >
    ).actions;
    assert.equal(actionsProp.items?.oneOf, undefined, `${name} should not inline giant oneOf`);
    const ops = actionsProp.items?.properties?.op?.enum ?? [];
    assert.ok(ops.includes("entry.add"));
    assert.ok(ops.includes("checklist.add"));
    assert.match(actionsProp.items?.description ?? "", /waybook_describe/);
    if (name === "waybook_propose_batch") {
      assert.equal(ops.includes("proposal.add"), false);
      assert.equal(ops.includes("proposal.dismiss"), false);
    } else {
      assert.equal(ops.includes("proposal.add"), true);
      assert.equal(ops.includes("proposal.dismiss"), true);
    }
  }
});

test("tool annotations mark openWorld, readOnly, and non-destructive tools accurately", () => {
  const proposeBatch = toolByName("waybook_propose_batch");
  assert.equal(proposeBatch.readOnlyHint, false);
  assert.equal(proposeBatch.destructiveHint, false);

  for (const name of [
    "waybook_search_places",
    "waybook_join_trip",
    "waybook_enable_sync",
    "waybook_sync_status",
    "waybook_sync_now",
    "waybook_disable_sync",
  ]) {
    assert.equal(toolByName(name).openWorldHint, true, `${name} should be openWorldHint: true`);
  }

  for (const name of [
    "waybook_import_trip",
    "waybook_join_trip",
    "waybook_enable_sync",
    "waybook_apply_route_branch",
    "waybook_checkout",
  ]) {
    assert.equal(toolByName(name).destructiveHint, false, `${name} should be non-destructive`);
  }

  assert.equal(toolByName("waybook_remove_trip").destructiveHint, true);
  assert.equal(toolByName("waybook_disable_sync").destructiveHint, true);
});

test("discovery hints appear in list_trips, create_trip, and search_places descriptions", () => {
  assert.match(toolByName("waybook_list_trips").description, /waybook_describe/);
  assert.match(toolByName("waybook_create_trip").description, /waybook_describe/);
  assert.match(toolByName("waybook_search_places").description, /limit >= 3/);
});

test("all 6 branching and history tools describe every input property", () => {
  const names = [
    "waybook_preview_route_branch",
    "waybook_apply_route_branch",
    "waybook_fork_branch",
    "waybook_checkout",
    "waybook_compare_branches",
    "waybook_get_history",
  ];
  for (const name of names) {
    const tool = toolByName(name);
    const properties = tool.inputSchema.properties as Record<string, { description?: string }>;
    for (const [propName, propSchema] of Object.entries(properties)) {
      assert.ok(
        typeof propSchema.description === "string" && propSchema.description.trim().length > 0,
        `${name}.${propName} is missing a description`,
      );
    }
  }

  const previewProps = toolByName("waybook_preview_route_branch").inputSchema.properties as Record<
    string,
    { description?: string; items?: { properties?: { nights?: { description?: string } } } }
  >;
  assert.match(previewProps.mode.description ?? "", /splice/i);
  assert.match(previewProps.mode.description ?? "", /KEPT/);
  assert.match(previewProps.stops.items?.properties?.nights?.description ?? "", /nights/i);

  assert.match(toolByName("waybook_apply_route_branch").description, /activeBranch/);
  assert.match(toolByName("waybook_apply_route_branch").description, /waybook_checkout/);

  const compareProps = toolByName("waybook_compare_branches").inputSchema.properties as Record<
    string,
    { description?: string }
  >;
  assert.match(compareProps.leftNodeId.description ?? "", /right - left/);
  assert.match(compareProps.rightNodeId.description ?? "", /right - left/);

  const forkProps = toolByName("waybook_fork_branch").inputSchema.properties as Record<
    string,
    { description?: string }
  >;
  assert.match(forkProps.fromNodeId.description ?? "", /headId/);
});

test("waybook_describe supports all topics and overview is MCP-native", async () => {
  const api = makeApi();
  const overview = (await executeWaybookTool(api, "waybook_describe", {})) as Record<
    string,
    unknown
  >;
  assert.equal(overview.topic, "overview");
  const overviewText = JSON.stringify(overview);
  assert.match(overviewText, /waybook_query_summary/);
  assert.match(overviewText, /waybook_propose_batch/);
  assert.doesNotMatch(overviewText, /acceptProposal|tryProposalOnBranch|proposeSuggestion/);

  const batch = (await executeWaybookTool(api, "waybook_describe", { topic: "batch" })) as {
    topic: string;
    actions: Array<{ op: string }>;
    sample: unknown;
  };
  assert.equal(batch.topic, "batch");
  assert.equal(batch.actions.length, 17);
  assert.ok(batch.sample);

  for (const topic of ["proposals", "branching", "readiness", "exports", "sync"]) {
    const doc = (await executeWaybookTool(api, "waybook_describe", { topic })) as {
      topic: string;
    };
    assert.equal(doc.topic, topic);
  }

  await assert.rejects(
    () => executeWaybookTool(api, "waybook_describe", { topic: "unknown" }),
    /topic/,
  );
});

test("waybook_propose_batch persists verifiedAt and sources provenance", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Rome",
    startDate: "2026-09-01",
  })) as { trip: Trip };
  assert.equal(created.trip.startDate, "2026-09-01");

  const sources = [{ label: "Colosseum Official", url: "https://ticketing.colosseo.it" }];
  const proposed = (await executeWaybookTool(api, "waybook_propose_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    title: "Verify Colosseum hours",
    verifiedAt: "2026-12-27",
    sources,
    actions: [{ op: "trip.edit", fields: { window: "September" } }],
  })) as { proposal: { id: string; verifiedAt?: string; sources?: typeof sources } };

  assert.equal(proposed.proposal.verifiedAt, "2026-12-27");
  assert.deepEqual(proposed.proposal.sources, sources);

  const fetched = (await executeWaybookTool(api, "waybook_get_trip", {
    tripId: created.trip.id,
  })) as { trip: Trip };
  const stored = fetched.trip.proposals?.find((item) => item.id === proposed.proposal.id);
  assert.equal(stored?.verifiedAt, "2026-12-27");
  assert.deepEqual(stored?.sources, sources);

  await assert.rejects(
    () =>
      executeWaybookTool(api, "waybook_propose_batch", {
        tripId: created.trip.id,
        revision: fetched.trip.revision,
        title: "Bad sources",
        sources: [{ label: "Missing url" }],
        actions: [{ op: "trip.edit", fields: { window: "Oct" } }],
      }),
    /url/,
  );
});

test("waybook_reality_check filters by severity='problems' and caps via limit with counts", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Reality check trip",
    startDate: "2026-06-01", // Monday
  })) as { trip: Trip };

  const applied = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    actions: [
      { op: "day.add", day: { id: "d1", title: "Day 1", date: "2026-06-01" } },
      {
        op: "place.add",
        place: {
          id: "p1",
          name: "Closed Museum",
          hoursNote: "Closed Mondays",
          closedDays: [1],
        },
      },
      {
        op: "place.add",
        place: { id: "p2", name: "Unverified Cafe A" },
      },
      {
        op: "place.add",
        place: { id: "p3", name: "Unverified Cafe B" },
      },
      {
        op: "entry.add",
        entry: { id: "e1", kind: "visit", title: "Closed Museum", dayId: "d1", placeId: "p1" },
      },
      {
        op: "entry.add",
        entry: { id: "e2", kind: "meal", title: "Cafe A", dayId: "d1", placeId: "p2" },
      },
      {
        op: "entry.add",
        entry: { id: "e3", kind: "meal", title: "Cafe B", dayId: "d1", placeId: "p3" },
      },
    ],
  })) as { revision: number };

  const all = (await executeWaybookTool(api, "waybook_reality_check", {
    tripId: created.trip.id,
    todayIso: "2026-05-01",
  })) as {
    severity: string;
    counts: { total: number; error: number; warn: number; info: number };
    truncatedCount: number;
    issues: Array<{ severity: string }>;
  };
  assert.equal(all.severity, "all");
  assert.ok(all.counts.error >= 1);
  assert.ok(all.counts.info >= 2);
  assert.equal(all.issues.length, all.counts.total);
  assert.equal(all.truncatedCount, 0);

  const problems = (await executeWaybookTool(api, "waybook_reality_check", {
    tripId: created.trip.id,
    todayIso: "2026-05-01",
    severity: "problems",
  })) as typeof all;
  assert.equal(problems.severity, "problems");
  assert.deepEqual(problems.counts, all.counts);
  assert.ok(problems.issues.every((issue) => issue.severity !== "info"));

  const limited = (await executeWaybookTool(api, "waybook_reality_check", {
    tripId: created.trip.id,
    todayIso: "2026-05-01",
    limit: 1,
  })) as typeof all;
  assert.equal(limited.issues.length, 1);
  assert.equal(limited.truncatedCount, all.counts.total - 1);
  assert.deepEqual(limited.counts, all.counts);

  assert.equal(applied.revision, 2);
});

test("waybook_propose_checklist accepts up to 50 items and rejects 51", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Big checklist",
  })) as { trip: Trip };

  const items50 = Array.from({ length: 50 }, (_, index) => ({
    text: `Pack item ${index + 1}`,
    category: "packing",
  }));
  const proposed = (await executeWaybookTool(api, "waybook_propose_checklist", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    items: items50,
  })) as { proposed: boolean; addedCount: number; revision: number };
  assert.equal(proposed.proposed, true);
  assert.equal(proposed.addedCount, 50);

  const items51 = Array.from({ length: 51 }, (_, index) => ({
    text: `Extra item ${index + 1}`,
    category: "packing",
  }));
  await assert.rejects(
    () =>
      executeWaybookTool(api, "waybook_propose_checklist", {
        tripId: created.trip.id,
        revision: proposed.revision,
        items: items51,
      }),
    /between 1 and 50/,
  );
});

test("waybook_export_ics emits warning when trip has zero calendar events", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Undated ideas",
  })) as { trip: Trip };
  const exported = (await executeWaybookTool(api, "waybook_export_ics", {
    tripId: created.trip.id,
  })) as { eventCount: number; warning?: string };
  assert.equal(exported.eventCount, 0);
  assert.match(exported.warning ?? "", /startDate/);
});

test("waybook_optimize_day_route respects explicit agentName and defaults to Route optimizer", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Optimize test",
  })) as { trip: Trip };
  const setup = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    actions: [
      { op: "day.add", day: { id: "d1", title: "Day 1", date: "2026-07-01" } },
      { op: "place.add", place: { id: "p-west", name: "West", lat: 48.85, lon: 2.28 } },
      { op: "place.add", place: { id: "p-east", name: "East", lat: 48.85, lon: 2.4 } },
      { op: "place.add", place: { id: "p-mid", name: "West 2", lat: 48.85, lon: 2.29 } },
      {
        op: "entry.add",
        entry: {
          id: "e1",
          kind: "visit",
          title: "Start West",
          dayId: "d1",
          placeId: "p-west",
          time: "09:00",
        },
      },
      {
        op: "entry.add",
        entry: { id: "e2", kind: "visit", title: "East", dayId: "d1", placeId: "p-east" },
      },
      {
        op: "entry.add",
        entry: { id: "e3", kind: "visit", title: "West 2", dayId: "d1", placeId: "p-mid" },
      },
    ],
  })) as { revision: number };

  const custom = (await executeWaybookTool(api, "waybook_optimize_day_route", {
    tripId: created.trip.id,
    dayId: "d1",
    revision: setup.revision,
    agentName: "RouteBot",
  })) as { proposalId: string; revision: number };
  const afterCustom = (await executeWaybookTool(api, "waybook_get_trip", {
    tripId: created.trip.id,
  })) as { trip: Trip };
  assert.equal(
    afterCustom.trip.proposals?.find((p) => p.id === custom.proposalId)?.authorLabel,
    "RouteBot",
  );

  const fallback = (await executeWaybookTool(api, "waybook_optimize_day_route", {
    tripId: created.trip.id,
    dayId: "d1",
    revision: custom.revision,
  })) as { proposalId: string };
  const afterFallback = (await executeWaybookTool(api, "waybook_get_trip", {
    tripId: created.trip.id,
  })) as { trip: Trip };
  assert.equal(
    afterFallback.trip.proposals?.find((p) => p.id === fallback.proposalId)?.authorLabel,
    "Route optimizer",
  );
});

test("waybook_propose_stay_options and flight_options return groupId and separate reusedExistingPlaces from createdPlaces", async () => {
  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Options test",
  })) as { trip: Trip };
  const setup = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    actions: [
      { op: "day.add", day: { id: "d1", title: "Day 1", date: "2026-08-01" } },
      { op: "entry.add", entry: { id: "g1", kind: "group", title: "Existing group", dayId: "d1" } },
      { op: "place.add", place: { id: "p-existing", name: "Existing Hotel" } },
    ],
  })) as { revision: number };

  // Two options sharing a NEW place ("Brand New Hotel") must NOT count intra-batch reuse as reusedExistingPlaces.
  const newGroup = (await executeWaybookTool(api, "waybook_propose_stay_options", {
    tripId: created.trip.id,
    revision: setup.revision,
    dayId: "d1",
    options: [
      { name: "Brand New Hotel" },
      { name: "Brand New Hotel" },
      { name: "Existing Hotel", recommended: true },
    ],
  })) as {
    groupId?: string;
    appendedToExistingGroup: boolean;
    reusedExistingPlaces: number;
    createdPlaces: number;
    reusedPlaces: number;
  };
  assert.ok(newGroup.groupId);
  assert.equal(newGroup.appendedToExistingGroup, false);
  assert.equal(newGroup.reusedExistingPlaces, 1);
  assert.equal(newGroup.reusedPlaces, 1);
  assert.equal(newGroup.createdPlaces, 1);

  const appended = (await executeWaybookTool(api, "waybook_propose_flight_options", {
    tripId: created.trip.id,
    revision: setup.revision + 1,
    dayId: "d1",
    existingGroupId: "g1",
    options: [
      { fromName: "NewOrigin", toName: "NewDest" },
      { fromName: "NewOrigin", toName: "NewDest" },
    ],
  })) as {
    groupId?: string;
    appendedToExistingGroup: boolean;
    reusedExistingPlaces: number;
    createdPlaces: number;
    reusedPlaces: number;
  };
  assert.equal(appended.groupId, "g1");
  assert.equal(appended.appendedToExistingGroup, true);
  assert.equal(appended.reusedExistingPlaces, 0);
  assert.equal(appended.reusedPlaces, 0);
  assert.equal(appended.createdPlaces, 2);
});

test("Bundle C tools: waybook_get_expenses, waybook_get_passport, waybook_query_summary spend/travelers, and batch edits", async () => {
  for (const name of ["waybook_get_expenses", "waybook_get_passport"]) {
    const tool = toolByName(name);
    assert.equal(tool.readOnlyHint, true, `${name} should be readOnlyHint: true`);
    assert.equal(tool.destructiveHint, false, `${name} should be destructiveHint: false`);
    assert.equal(tool.idempotentHint, true, `${name} should be idempotentHint: true`);
  }

  const api = makeApi();
  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Euro Rail Loop",
    currency: "EUR",
    startDate: "2027-06-01",
  })) as { trip: Trip };

  const applied = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    actions: [
      {
        op: "trip.edit",
        fields: {
          travelers: [
            { id: "alice", name: "Alice" },
            { id: "bob", name: "Bob" },
            { id: "carol", name: "Carol" },
          ],
          fxRates: {
            GBP: { rate: 1.2, source: "manual", updatedAt: "2027-05-01T00:00:00Z" },
          },
        },
      },
      { op: "day.add", day: { id: "d1", title: "Day 1 · Paris", date: "2027-06-01" } },
      { op: "day.add", day: { id: "d2", title: "Day 2 · London", date: "2027-06-02" } },
      { op: "place.add", place: { id: "p-paris", name: "Paris", lat: 48.8566, lon: 2.3522 } },
      { op: "place.add", place: { id: "p-london", name: "London", lat: 51.5072, lon: -0.1276 } },
      {
        op: "entry.add",
        entry: {
          id: "e-paris-visit",
          kind: "visit",
          title: "Louvre",
          dayId: "d1",
          placeId: "p-paris",
          booked: true,
        },
      },
      {
        op: "entry.add",
        entry: {
          id: "e-train",
          kind: "leg",
          mode: "train",
          title: "Eurostar Paris → London",
          dayId: "d1",
          placeId: "p-paris",
          toPlaceId: "p-london",
          booked: true,
          costMinor: 30000,
        },
      },
      {
        op: "entry.add",
        entry: {
          id: "e-dinner",
          kind: "meal",
          title: "Soho Dinner",
          dayId: "d2",
          placeId: "p-london",
          booked: false,
          costMinor: 10000,
          costCurrency: "GBP",
        },
      },
      {
        op: "entry.add",
        entry: { id: "g-stay", kind: "group", title: "London hotel options", dayId: "d2" },
      },
      {
        op: "entry.add",
        entry: {
          id: "e-opt-1",
          kind: "stay",
          title: "Hotel A",
          dayId: "d2",
          parentId: "g-stay",
          placeId: "p-london",
        },
      },
    ],
  })) as { revision: number };

  // Record actual costs, splits, payer, and Choice Group votes via batch edits.
  const edited = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: applied.revision,
    actions: [
      {
        op: "entry.edit",
        id: "e-train",
        fields: {
          actualCostMinor: 36000,
          paidBy: "alice",
          splitMode: "equal",
          splitAmong: [{ travelerId: "alice" }, { travelerId: "bob" }, { travelerId: "carol" }],
        },
      },
      {
        op: "entry.edit",
        id: "e-dinner",
        fields: {
          // 150.00 GBP * 1.2 = 180.00 EUR actual vs 100.00 GBP * 1.2 = 120.00 EUR planned
          actualCostMinor: 15000,
          paidBy: "bob",
          splitMode: "exact",
          splitAmong: [
            { travelerId: "alice", amountMinor: 5000 },
            { travelerId: "bob", amountMinor: 5000 },
            { travelerId: "carol", amountMinor: 5000 },
          ],
        },
      },
      {
        op: "entry.edit",
        id: "e-opt-1",
        fields: {
          votes: { alice: "up", bob: "veto" },
        },
      },
    ],
  })) as { revision: number };
  assert.ok(edited.revision > applied.revision);

  const fetched = (await executeWaybookTool(api, "waybook_get_trip", {
    tripId: created.trip.id,
  })) as { trip: Trip };
  assert.deepEqual(fetched.trip.entries.find((e) => e.id === "e-opt-1")?.votes, {
    alice: "up",
    bob: "veto",
  });

  // waybook_get_expenses verifies multi-currency conversion and simplified transfers.
  // Total shared = 360 EUR (train) + 180 EUR (dinner) = 540 EUR -> 180 EUR each.
  // Alice paid 360 -> net +180 EUR. Bob paid 180 -> net 0 EUR. Carol paid 0 -> net -180 EUR.
  // Simplified transfer: Carol pays Alice 180.00 EUR (1 transfer!).
  const expenses = (await executeWaybookTool(api, "waybook_get_expenses", {
    tripId: created.trip.id,
  })) as {
    tripId: string;
    currency: string;
    spend: {
      actualMinor: number;
      estimatedOnActualizedMinor: number;
      varianceOnActualizedMinor: number;
      actualizedCount: number;
    };
    balances: {
      totalSharedMinor: number;
      travelers: Array<{ id: string; paidMinor: number; owedMinor: number; netMinor: number }>;
      transfers: Array<{ fromId: string; toId: string; amountMinor: number }>;
    };
    settleUpText: string;
  };
  assert.equal(expenses.tripId, created.trip.id);
  assert.equal(expenses.currency, "EUR");
  assert.equal(expenses.spend.actualMinor, 54000);
  assert.equal(expenses.spend.estimatedOnActualizedMinor, 42000);
  assert.equal(expenses.spend.varianceOnActualizedMinor, 12000);
  assert.equal(expenses.spend.actualizedCount, 2);
  assert.equal(expenses.balances.totalSharedMinor, 54000);
  assert.equal(expenses.balances.travelers.length, 3);
  assert.deepEqual(
    expenses.balances.transfers.map((t) => ({
      fromId: t.fromId,
      toId: t.toId,
      amountMinor: t.amountMinor,
    })),
    [{ fromId: "carol", toId: "alice", amountMinor: 18000 }],
  );
  assert.match(expenses.settleUpText, /Carol pays Alice/);

  // waybook_query_summary includes lean spend + travelers.
  const summary = (await executeWaybookTool(api, "waybook_query_summary", {
    tripId: created.trip.id,
  })) as {
    spend: {
      actualMinor: number;
      estimatedOnActualizedMinor: number;
      varianceOnActualizedMinor: number;
      actualizedCount: number;
      travelerCount: number;
      totalSharedMinor: number;
      transferCount: number;
    };
    travelers: Array<{ id: string; name: string }>;
  };
  assert.deepEqual(summary.spend, {
    actualMinor: 54000,
    estimatedOnActualizedMinor: 42000,
    varianceOnActualizedMinor: 12000,
    actualizedCount: 2,
    travelerCount: 3,
    totalSharedMinor: 54000,
    transferCount: 1,
  });
  assert.deepEqual(summary.travelers, [
    { id: "alice", name: "Alice" },
    { id: "bob", name: "Bob" },
    { id: "carol", name: "Carol" },
  ]);

  // waybook_get_passport returns countries, cities, km, transportCounts, bookedPercent, actualMinor.
  const passportRes = (await executeWaybookTool(api, "waybook_get_passport", {
    tripId: created.trip.id,
  })) as {
    tripId: string;
    passport: {
      countries: Array<{ code: string }>;
      cities: string[];
      totalKm: number;
      transportCounts: Record<string, number>;
      bookedPercent: number;
      actualMinor: number;
    };
  };
  assert.equal(passportRes.tripId, created.trip.id);
  assert.ok(passportRes.passport.countries.some((c) => c.code === "FR"));
  assert.ok(passportRes.passport.countries.some((c) => c.code === "GB"));
  assert.deepEqual(passportRes.passport.cities, ["Paris", "London"]);
  assert.ok(passportRes.passport.totalKm > 300);
  assert.equal(passportRes.passport.transportCounts.train, 1);
  assert.equal(passportRes.passport.actualMinor, 54000);
  assert.ok(passportRes.passport.bookedPercent > 0);
});

test("waybook_describe topics cover Bundle C tools and fields", async () => {
  const api = makeApi();
  for (const [topic, patterns] of [
    [
      "overview",
      [
        /waybook_get_expenses/,
        /waybook_get_passport/,
        /travelers/,
        /actualCostMinor/,
        /paidBy/,
        /splitMode/,
        /splitAmong/,
        /votes/,
        /WAYBOOK_OWNER/,
      ],
    ],
    ["batch", [/travelers/, /actualCostMinor/, /paidBy/, /splitMode/, /splitAmong/, /votes/]],
    [
      "readiness",
      [
        /waybook_get_expenses/,
        /travelers/,
        /actualCostMinor/,
        /paidBy/,
        /splitMode/,
        /splitAmong/,
        /votes/,
      ],
    ],
    ["exports", [/waybook_get_passport/, /waybook_get_expenses/]],
    ["sync", [/ownerName/, /agentName/, /WAYBOOK_OWNER/]],
  ] as const) {
    const doc = await executeWaybookTool(api, "waybook_describe", { topic });
    const text = JSON.stringify(doc);
    for (const pattern of patterns) {
      assert.match(text, pattern, `topic "${topic}" missing ${pattern}`);
    }
  }
});

test("ownerName composes named agent attribution without double-prefixing", async () => {
  const api: WaybookToolApi = {
    store: new MemoryStore(),
    ownerName: "Sam",
    defaultAgentName: "Antigravity",
  };

  const created = (await executeWaybookTool(api, "waybook_create_trip", {
    title: "Named Agent Trip",
  })) as { trip: Trip; authorLabel: string };
  assert.equal(created.authorLabel, "Sam's Antigravity");

  const alreadyPrefixed = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: created.trip.revision,
    agentName: "Sam's Antigravity",
    actions: [{ op: "trip.edit", fields: { window: "Spring" } }],
  })) as { revision: number; authorLabel: string };
  assert.equal(alreadyPrefixed.authorLabel, "Sam's Antigravity");

  const override = (await executeWaybookTool(api, "waybook_apply_batch", {
    tripId: created.trip.id,
    revision: alreadyPrefixed.revision,
    agentName: "Claude Code",
    actions: [{ op: "trip.edit", fields: { window: "Autumn" } }],
  })) as { revision: number; authorLabel: string };
  assert.equal(override.authorLabel, "Sam's Claude Code");

  // Without ownerName, raw agent names are preserved unchanged.
  const unownedApi: WaybookToolApi = { store: new MemoryStore(), defaultAgentName: "Claude Code" };
  const unownedCreated = (await executeWaybookTool(unownedApi, "waybook_create_trip", {
    title: "Unowned Trip",
  })) as { authorLabel: string };
  assert.equal(unownedCreated.authorLabel, "Claude Code");
});

test("sync tools persist optional ownerName/agentName and report actorLabel", async () => {
  const setCalls: Array<{ ownerName?: string; agentName?: string }> = [];
  const api: WaybookToolApi = {
    store: new MemoryStore(),
    ownerName: undefined,
    defaultAgentName: undefined,
    setIdentity(input) {
      setCalls.push(input);
      if (input.ownerName !== undefined) {
        api.ownerName = input.ownerName;
      }
      if (input.agentName !== undefined) {
        api.defaultAgentName = input.agentName;
      }
      const actorLabel = api.ownerName
        ? `${api.ownerName}'s ${api.defaultAgentName ?? "mcp-agent"}`
        : (api.defaultAgentName ?? "mcp-agent");
      return {
        ...(api.ownerName ? { ownerName: api.ownerName } : {}),
        ...(api.defaultAgentName ? { agentName: api.defaultAgentName } : {}),
        actorLabel,
      };
    },
    sync: {
      getStatus: () => [],
      joinTrip: async () => ({
        tripId: "t1",
        relayUrl: "wss://relay.example",
        state: "synced",
        confirmedSeq: 1,
        pendingCount: 0,
      }),
      enableSync: async () => ({
        tripId: "t1",
        relayUrl: "wss://relay.example",
        state: "synced",
        confirmedSeq: 1,
        pendingCount: 0,
        shareLink: "https://waybook.example/#share/t1/key",
      }),
      disableSync: () => {},
      syncNow: async () => [],
    },
  };

  const joined = (await executeWaybookTool(api, "waybook_join_trip", {
    shareLink: "https://waybook.example/#share/t1/key",
    ownerName: "Sam",
    agentName: "Antigravity",
  })) as { actorLabel?: string };
  assert.equal(joined.actorLabel, "Sam's Antigravity");
  assert.deepEqual(setCalls, [{ ownerName: "Sam", agentName: "Antigravity" }]);

  const enabled = (await executeWaybookTool(api, "waybook_enable_sync", {
    tripId: "t1",
    ownerName: "Sam",
    agentName: "Claude Code",
  })) as { actorLabel?: string };
  assert.equal(enabled.actorLabel, "Sam's Claude Code");

  const status = (await executeWaybookTool(api, "waybook_sync_status", {})) as {
    count: number;
    actorLabel?: string;
  };
  assert.equal(status.count, 0);
  assert.equal(status.actorLabel, "Sam's Claude Code");
});
