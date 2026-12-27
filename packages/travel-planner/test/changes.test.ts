// Tests plain-language summaries for reviewing proposed agent edits.
import test from "node:test";
import assert from "node:assert/strict";
import { createTrip, propose } from "../src/model.ts";
import { describeChanges, summarizeChanges } from "../src/changes.ts";
import type { Action, Trip } from "../src/types.ts";

// Applies actions through propose to get the validated after-trip.
function change(trip: Trip, actions: Action[]): Trip {
  return propose(trip, { tripId: trip.id, revision: trip.revision, actions });
}

test("summarizeChanges names added visits by their destination day", () => {
  const trip = createTrip("Weekend");
  const after = change(trip, [
    { op: "day.add", day: { id: "day-1", title: "Saturday" } },
    {
      op: "entry.add",
      entry: { id: "e1", kind: "visit", title: "Market", dayId: "day-1" },
    },
    {
      op: "entry.add",
      entry: { id: "e2", kind: "note", title: "Pack raincoat" },
    },
  ]);
  assert.deepEqual(summarizeChanges(trip, after), [
    "Add day “Saturday”",
    "Add visit “Market” to Saturday",
    "Add note “Pack raincoat” to Loose thoughts",
  ]);
});

test("summarizeChanges describes moves, edits, removals and no-ops", () => {
  const trip = change(createTrip("Weekend"), [
    { op: "day.add", day: { id: "day-1", title: "Saturday" } },
    { op: "entry.add", entry: { id: "e1", kind: "visit", title: "Market" } },
    { op: "place.add", place: { id: "p1", name: "Old town", lat: 1, lon: 2 } },
  ]);
  const after = change(trip, [
    { op: "entry.move", id: "e1", dayId: "day-1" },
    {
      op: "entry.edit",
      id: "e1",
      fields: { title: "Night market", time: "19:00" },
    },
    { op: "place.delete", id: "p1" },
  ]);
  const lines = summarizeChanges(trip, after);
  assert.ok(lines.some((line) => line.includes("Move visit “Market”: Loose thoughts → Saturday")));
  assert.ok(lines.some((line) => line.includes("Update visit “Night market”")));
  assert.ok(lines.some((line) => line.includes("Remove place “Old town”")));
  assert.deepEqual(summarizeChanges(trip, trip), ["No changes"]);
});

// Builds a weekend trip in euros with one day and one timed, priced visit.
function pricedTrip(): Trip {
  return change(createTrip("Weekend"), [
    { op: "trip.edit", fields: { currency: "EUR" } },
    { op: "day.add", day: { id: "day-1", title: "Saturday" } },
    {
      op: "entry.add",
      entry: {
        id: "e1",
        kind: "visit",
        title: "Market",
        dayId: "day-1",
        time: "10:00",
        costMinor: 2000,
      },
    },
  ]);
}

test("describeChanges shows explicit old and new values for edited fields", () => {
  const before = pricedTrip();
  const after = change(before, [
    {
      op: "entry.edit",
      id: "e1",
      fields: { title: "Night market", time: "14:00", costMinor: 3500 },
    },
  ]);
  const items = describeChanges(before, after);
  const edit = items.find((item) => item.id === "entry-edit-e1");

  assert.ok(edit, "expected an edit item for the visit");
  assert.equal(edit.kind, "edit");
  assert.match(edit.summary, /title: "Market" → "Night market"/);
  assert.match(edit.summary, /time: 10:00 → 14:00/);
  assert.match(edit.summary, /cost: €20 → €35/);
  assert.match(edit.detail ?? "", /cost: €20 → €35/);
});

test("describeChanges detects same-day reparenting", () => {
  const before = change(pricedTrip(), [
    {
      op: "entry.add",
      entry: { id: "p1", kind: "visit", title: "Parent", dayId: "day-1" },
    },
    {
      op: "entry.add",
      entry: { id: "c1", kind: "note", title: "Child", dayId: "day-1" },
    },
  ]);
  const after = change(before, [{ op: "entry.move", id: "c1", dayId: "day-1", parentId: "p1" }]);
  const items = describeChanges(before, after);
  const move = items.find((item) => item.id === "entry-move-c1");

  assert.ok(move, "expected a move item for the reparented note");
  assert.equal(move.kind, "move");
  assert.match(move.summary, /Move note “Child”/);
  assert.match(move.summary, /parent/);
  assert.match(move.summary, /→ “Parent”/);
});

test("describeChanges detects sibling reordering within the same day", () => {
  const before = change(pricedTrip(), [
    {
      op: "entry.add",
      entry: { id: "a", kind: "note", title: "Alpha", dayId: "day-1" },
    },
    {
      op: "entry.add",
      entry: { id: "b", kind: "note", title: "Beta", dayId: "day-1" },
    },
    {
      op: "entry.add",
      entry: { id: "c", kind: "note", title: "Gamma", dayId: "day-1" },
    },
  ]);
  const after = change(before, [{ op: "entry.move", id: "c", dayId: "day-1", beforeId: "a" }]);
  const items = describeChanges(before, after);
  const reorder = items.filter((item) => item.id === "entry-move-c");

  assert.equal(reorder.length, 1);
  assert.equal(reorder[0].kind, "move");
  assert.match(reorder[0].summary, /Reorder note “Gamma”/);
});

test("describeChanges assigns unique IDs across add, edit, move and delete actions", () => {
  const before = pricedTrip();
  const after = change(before, [
    { op: "place.add", place: { id: "p1", name: "Old town" } },
    { op: "entry.edit", id: "e1", fields: { title: "New market" } },
    { op: "entry.add", entry: { id: "e2", kind: "note", title: "Later" } },
    { op: "entry.move", id: "e2", dayId: "day-1" },
    { op: "entry.delete", id: "e1" },
  ]);
  const items = describeChanges(before, after);
  const ids = items.map((item) => item.id);

  assert.equal(new Set(ids).size, ids.length);
  assert.ok(items.some((item) => item.kind === "add"));
  assert.ok(items.some((item) => item.kind === "delete"));
  assert.deepEqual(describeChanges(before, before), []);
});

// isIdea changes are labeled as status transitions between idea and planned.
test("describeChanges labels isIdea changes as status transitions", () => {
  const before = change(createTrip("Weekend"), [
    { op: "day.add", day: { id: "day-1", title: "Saturday" } },
    {
      op: "entry.add",
      entry: { id: "e1", kind: "visit", title: "Maybe market", dayId: "day-1" },
    },
  ]);
  const asIdea = change(before, [{ op: "entry.edit", id: "e1", fields: { isIdea: true } }]);
  const ideaItems = describeChanges(before, asIdea);
  const ideaEdit = ideaItems.find((item) => item.id === "entry-edit-e1");
  assert.ok(ideaEdit);
  assert.match(ideaEdit.summary, /status: planned → idea/);

  const asPlanned = change(asIdea, [
    { op: "entry.edit", id: "e1", fields: { isIdea: null } as never },
  ]);
  const plannedItems = describeChanges(asIdea, asPlanned);
  const plannedEdit = plannedItems.find((item) => item.id === "entry-edit-e1");
  assert.ok(plannedEdit);
  assert.match(plannedEdit.summary, /status: idea → planned/);
});

test("describeChanges formats costMinor with entry.costCurrency and fxRates cleanly", () => {
  const before = change(createTrip("FX trip"), [
    { op: "trip.edit", fields: { currency: "JPY" } },
    { op: "day.add", day: { id: "day-1", title: "Day 1" } },
    {
      op: "entry.add",
      entry: {
        id: "e1",
        kind: "visit",
        title: "Museum",
        dayId: "day-1",
        costCurrency: "USD",
        costMinor: 1500,
      },
    },
  ]);

  const after = change(before, [
    {
      op: "trip.edit",
      fields: {
        fxRates: {
          USD: {
            rate: 150,
            source: "manual",
            updatedAt: "2026-04-01T00:00:00.000Z",
          },
        },
      },
    },
    { op: "entry.edit", id: "e1", fields: { costMinor: 2500 } },
  ]);

  const items = describeChanges(before, after);
  const costEdit = items.find((item) => item.id === "entry-edit-e1");
  assert.ok(costEdit);
  assert.match(costEdit.summary, /cost: \$15 → \$25/);

  const fxEdit = items.find((item) => item.id === "trip-fields");
  assert.ok(fxEdit);
  assert.doesNotMatch(fxEdit.summary, /\[object Object\]/);
  assert.match(fxEdit.summary, /FX rates: \(empty\) → USD: 150 \(manual\)/);

  // Re-setting identical fxRates emits no spurious diff.
  const sameFx = change(after, [
    {
      op: "trip.edit",
      fields: {
        fxRates: {
          USD: {
            rate: 150,
            source: "manual",
            updatedAt: "2026-04-01T00:00:00.000Z",
          },
        },
      },
    },
  ]);
  assert.deepEqual(describeChanges(after, sameFx), []);
});

test("describeChanges formats proposal.add and proposal.dismiss cleanly", () => {
  const before = change(createTrip("Weekend"), [
    { op: "day.add", day: { id: "day-1", title: "Saturday" } },
  ]);
  const added = change(before, [
    {
      op: "proposal.add",
      proposal: {
        id: "prop-1",
        authorLabel: "Claude Code",
        title: "Add Nishiki Market",
        rationale: "Great rainy-day lunch",
        targetDayId: "day-1",
        createdAt: "2026-12-23T21:00:00.000Z",
        actions: [
          {
            op: "entry.add",
            entry: { id: "e-market", kind: "meal", title: "Nishiki Market", dayId: "day-1" },
          },
        ],
      },
    },
  ]);

  const addItems = describeChanges(before, added);
  assert.deepEqual(addItems, [
    {
      id: "proposal-add-prop-1",
      kind: "add",
      summary: "Suggest “Add Nishiki Market”",
      detail: "Great rainy-day lunch",
    },
  ]);
  assert.deepEqual(summarizeChanges(before, added), ["Suggest “Add Nishiki Market”"]);

  const dismissed = change(added, [{ op: "proposal.dismiss", id: "prop-1" }]);
  assert.deepEqual(describeChanges(added, dismissed), [
    {
      id: "proposal-dismiss-prop-1",
      kind: "delete",
      summary: "Dismiss suggestion “Add Nishiki Market”",
    },
  ]);
  assert.deepEqual(summarizeChanges(added, dismissed), ["Dismiss suggestion “Add Nishiki Market”"]);
});

test("describeChanges formats checklist additions and updates cleanly without [object Object]", () => {
  const before = createTrip("Checklist trip");
  const afterAdd = change(before, [
    {
      op: "checklist.add",
      item: { id: "c1", text: "Reserve tickets", category: "booking", done: false },
    },
    {
      op: "checklist.add",
      item: { id: "c2", text: "Pack adapter", category: "packing", done: false },
    },
  ]);

  const addDiffs = describeChanges(before, afterAdd);
  const checklistDiff = addDiffs.find((item) => item.id === "trip-fields");
  assert.ok(checklistDiff, "expected trip-fields diff for checklist");
  assert.doesNotMatch(checklistDiff.summary, /\[object Object\]/);
  assert.match(checklistDiff.summary, /checklist: 0 → 2 items/);
  assert.match(checklistDiff.detail ?? "", /checklist: 0 → 2 items/);

  const afterRemoveOne = change(afterAdd, [{ op: "checklist.delete", id: "c2" }]);
  const removeDiffs = describeChanges(afterAdd, afterRemoveOne);
  const singularDiff = removeDiffs.find((item) => item.id === "trip-fields");
  assert.ok(singularDiff);
  assert.match(singularDiff.summary, /checklist: 2 → 1 item\b/);
});

test("describeChanges formats Bundle C fields cleanly without [object Object]", () => {
  const before = pricedTrip();
  const after = change(before, [
    {
      op: "trip.edit",
      fields: {
        travelers: [
          { id: "t-alice", name: "Alice" },
          { id: "t-bob", name: "Bob" },
          { id: "t-carol", name: "Carol" },
        ],
      },
    },
    {
      op: "entry.edit",
      id: "e1",
      fields: {
        actualCostMinor: 18550,
        paidBy: "t-alice",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "t-alice", amountMinor: 10000 },
          { travelerId: "t-bob", amountMinor: 5000 },
          { travelerId: "t-carol", amountMinor: 3550 },
        ],
        votes: { Alice: "up", Bob: "veto" },
      },
    },
  ]);

  const items = describeChanges(before, after);
  const tripEdit = items.find((item) => item.id === "trip-fields");
  assert.ok(tripEdit);
  assert.doesNotMatch(tripEdit.summary, /\[object Object\]/);
  assert.match(tripEdit.summary, /travelers: 0 → 3 travelers/);

  const entryEdit = items.find((item) => item.id === "entry-edit-e1");
  assert.ok(entryEdit);
  assert.doesNotMatch(entryEdit.summary, /\[object Object\]/);
  assert.match(entryEdit.summary, /actual cost: \(empty\) → €185\.50/);
  assert.match(entryEdit.summary, /paid by: \(empty\) → Alice/);
  assert.match(entryEdit.summary, /split mode: \(empty\) → exact/);
  assert.match(entryEdit.summary, /split among: 0 → 3 travelers/);
  assert.match(entryEdit.summary, /votes: 0 → 2 votes/);

  // Same-count updates show readable details rather than "2 → 2" or "[object Object]".
  const edited = change(after, [
    {
      op: "trip.edit",
      fields: {
        travelers: [
          { id: "t-alice", name: "Alicia" },
          { id: "t-bob", name: "Bob" },
          { id: "t-carol", name: "Carol" },
        ],
      },
    },
    {
      op: "entry.edit",
      id: "e1",
      fields: {
        votes: { Alice: "up", Bob: "up" },
        splitAmong: [
          { travelerId: "t-alice", amountMinor: 8550 },
          { travelerId: "t-bob", amountMinor: 5000 },
          { travelerId: "t-carol", amountMinor: 5000 },
        ],
      },
    },
  ]);
  const sameCountItems = describeChanges(after, edited);
  const travelerRename = sameCountItems.find((item) => item.id === "trip-fields");
  assert.ok(travelerRename);
  assert.doesNotMatch(travelerRename.summary, /\[object Object\]/);
  assert.match(travelerRename.summary, /travelers: Alice, Bob, Carol → Alicia, Bob, Carol/);

  const entryUpdate = sameCountItems.find((item) => item.id === "entry-edit-e1");
  assert.ok(entryUpdate);
  assert.doesNotMatch(entryUpdate.summary, /\[object Object\]/);
  assert.match(entryUpdate.summary, /votes: Alice: up, Bob: veto → Alice: up, Bob: up/);
  assert.match(entryUpdate.summary, /split among:.*Alicia €85\.50/);

  // Reordered vote keys produce no spurious diff.
  const reorderedVotes: Trip = {
    ...edited,
    entries: [{ ...edited.entries[0], votes: { Bob: "up", Alice: "up" } }],
  };
  assert.deepEqual(describeChanges(edited, reorderedVotes), []);
});
