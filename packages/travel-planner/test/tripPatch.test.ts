// Tests for field-level trip patches: a diff must reproduce its target, and
// patches from concurrent edits must merge into a valid trip.

import test from "node:test";
import assert from "node:assert/strict";

import { applyPatch, diffTrips, isEmptyPatch } from "../src/tripPatch.ts";
import type { Entry, Trip } from "../src/types.ts";

const RANDOM_ROUNDS = 300;
const POOL_SIZE = 9;
const LCG_MULTIPLIER = 1_103_515_245;
const LCG_INCREMENT = 12_345;
const LCG_MODULUS = 2 ** 31;

// Builds a trip whose notebook holds the given entries in order.
function tripWith(entries: Entry[], days: Trip["days"] = []): Trip {
  return {
    id: "trip",
    revision: 1,
    title: "Trip",
    currency: "AUD",
    days,
    entries,
    places: [],
  };
}

function note(id: string, fields: Partial<Entry> = {}): Entry {
  return { id, kind: "note", title: id, ...fields };
}

// Creates a seeded random source so a failing round can be repeated.
function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * LCG_MULTIPLIER + LCG_INCREMENT) % LCG_MODULUS;
    return state / LCG_MODULUS;
  };
}

// Round-trips random adds, removals, edits and reorders through diff and apply.
test("a patch reproduces any target order and content", () => {
  const random = createRandom(7);
  const pick = (): Entry[] =>
    Array.from({ length: POOL_SIZE }, (_, index) => `e${index}`)
      .filter(() => random() > 0.3)
      .map((id) => ({ id, rank: random() }))
      .sort((left, right) => left.rank - right.rank)
      .map(({ id }) => note(id, random() > 0.5 ? { note: `${random()}` } : {}));

  for (let round = 0; round < RANDOM_ROUNDS; round += 1) {
    const before = tripWith(pick());
    const after = tripWith(pick());
    const patch = JSON.parse(JSON.stringify(diffTrips(before, after)));
    assert.deepEqual(applyPatch(before, patch), after);
  }
});

// Compares trips that differ only in revision, which each device counts itself.
test("a revision change alone is an empty patch", () => {
  const trip = tripWith([note("a")]);
  assert.equal(isEmptyPatch(diffTrips(trip, { ...trip, revision: 9 })), true);
});

// Applies two edits of one line, made from the same base, one after the other.
test("concurrent edits to different fields both survive", () => {
  const base = tripWith([note("a")]);
  const timed = tripWith([note("a", { time: "10:00" })]);
  const renamed = tripWith([note("a", { title: "Coffee" })]);
  const merged = applyPatch(applyPatch(base, diffTrips(base, timed)), diffTrips(base, renamed));
  assert.deepEqual(merged.entries, [note("a", { title: "Coffee", time: "10:00" })]);
});

// Deletes a day on one device while the other adds a line to the same day.
test("a line added to a concurrently deleted day moves to the notebook", () => {
  const days = [{ id: "day", title: "Day 1" }];
  const base = tripWith([], days);
  const added = tripWith([note("a", { dayId: "day" })], days);
  const deleted = tripWith([]);
  const merged = applyPatch(applyPatch(base, diffTrips(base, deleted)), diffTrips(base, added));
  assert.deepEqual(merged.entries, [note("a")]);
});

// Nests two lines under each other from the same base, which forms a cycle.
test("concurrent nesting that forms a cycle is broken", () => {
  const base = tripWith([note("a"), note("b")]);
  const left = tripWith([note("a", { parentId: "b" }), note("b")]);
  const right = tripWith([note("a"), note("b", { parentId: "a" })]);
  const merged = applyPatch(applyPatch(base, diffTrips(base, left)), diffTrips(base, right));
  assert.equal(merged.entries.length, 2);
});

// Concurrent FX updates to distinct currencies merge per key instead of overwriting the whole map.
test("fxRates merges per currency key across concurrent patches", () => {
  const base: Trip = {
    ...tripWith([]),
    fxRates: {
      EUR: { rate: 1.08, source: "live", updatedAt: "2027-01-01T00:00:00Z" },
    },
  };
  const jpyAdded: Trip = {
    ...base,
    fxRates: {
      ...base.fxRates,
      JPY: { rate: 0.0067, source: "live", updatedAt: "2027-01-02T00:00:00Z" },
    },
  };
  const gbpAdded: Trip = {
    ...base,
    fxRates: {
      ...base.fxRates,
      GBP: { rate: 1.27, source: "manual", updatedAt: "2027-01-02T00:00:00Z" },
    },
  };

  const merged = applyPatch(applyPatch(base, diffTrips(base, jpyAdded)), diffTrips(base, gbpAdded));
  assert.deepEqual(merged.fxRates, {
    EUR: { rate: 1.08, source: "live", updatedAt: "2027-01-01T00:00:00Z" },
    JPY: { rate: 0.0067, source: "live", updatedAt: "2027-01-02T00:00:00Z" },
    GBP: { rate: 1.27, source: "manual", updatedAt: "2027-01-02T00:00:00Z" },
  });

  // Clearing one currency removes only that key; clearing all removes fxRates.
  const withoutEur: Trip = {
    ...merged,
    fxRates: {
      JPY: merged.fxRates!.JPY as NonNullable<Trip["fxRates"]>[string],
      GBP: merged.fxRates!.GBP as NonNullable<Trip["fxRates"]>[string],
    },
  };
  const afterEurRemoved = applyPatch(merged, diffTrips(merged, withoutEur));
  assert.equal(afterEurRemoved.fxRates?.EUR, undefined);
  assert.ok(afterEurRemoved.fxRates?.JPY);
  assert.ok(afterEurRemoved.fxRates?.GBP);

  const cleared = applyPatch(merged, diffTrips(merged, tripWith([])));
  assert.equal(cleared.fxRates, undefined);
});

test("proposals merge per proposal ID and clear dangling targetDayId on day delete", () => {
  const days = [{ id: "day-1", title: "Day 1" }];
  const base = tripWith([], days);
  const p1 = {
    id: "prop-1",
    authorLabel: "Agent A",
    title: "Add café",
    targetDayId: "day-1",
    createdAt: "2026-12-23T21:00:00.000Z",
    actions: [
      { op: "entry.add" as const, entry: { id: "e1", kind: "meal" as const, title: "Café" } },
    ],
  };
  const p2 = {
    id: "prop-2",
    authorLabel: "Agent B",
    title: "Add museum",
    targetDayId: "day-1",
    createdAt: "2026-12-23T21:01:00.000Z",
    actions: [
      { op: "entry.add" as const, entry: { id: "e2", kind: "visit" as const, title: "Museum" } },
    ],
  };

  const withP1: Trip = { ...base, proposals: [p1] };
  const withP2: Trip = { ...base, proposals: [p2] };
  assert.equal(isEmptyPatch(diffTrips(withP1, withP1)), true);

  // Concurrent additions merge cleanly without clobbering either proposal.
  const merged = applyPatch(applyPatch(base, diffTrips(base, withP1)), diffTrips(base, withP2));
  assert.deepEqual(
    merged.proposals?.map((proposal) => proposal.id),
    ["prop-1", "prop-2"],
  );

  // Concurrent dismiss of prop-1 leaves prop-2 intact.
  const onlyP1Dismissed = applyPatch(merged, diffTrips(merged, { ...merged, proposals: [p2] }));
  assert.deepEqual(
    onlyP1Dismissed.proposals?.map((proposal) => proposal.id),
    ["prop-2"],
  );

  // Concurrent day delete clears dangling targetDayId instead of failing validation.
  const dayDeleted = tripWith([], []);
  const afterDayDelete = applyPatch(
    applyPatch(base, diffTrips(base, dayDeleted)),
    diffTrips(base, withP1),
  );
  assert.equal(afterDayDelete.proposals?.length, 1);
  assert.equal(afterDayDelete.proposals?.[0].targetDayId, undefined);

  // Dismissing the final proposal removes the property cleanly.
  const cleared = applyPatch(onlyP1Dismissed, diffTrips(onlyP1Dismissed, base));
  assert.equal(cleared.proposals, undefined);
});

// Field cards round-trip, update, and clear cleanly through diffTrips and applyPatch.
test("fieldCard syncs and clears through trip patches", () => {
  const base = tripWith([]);
  const withCard: Trip = {
    ...base,
    fieldCard: {
      category: "allergy",
      headline: "Severe peanut allergy",
      detail: "No peanuts or peanut oil.",
    },
  };
  const addedPatch = diffTrips(base, withCard);
  assert.equal(isEmptyPatch(addedPatch), false);
  const applied = applyPatch(base, addedPatch);
  assert.deepEqual(applied.fieldCard, withCard.fieldCard);

  const edited: Trip = {
    ...withCard,
    fieldCard: {
      category: "dietary",
      headline: "Gluten-free / Celiac",
    },
  };
  const afterEdit = applyPatch(applied, diffTrips(applied, edited));
  assert.deepEqual(afterEdit.fieldCard, edited.fieldCard);

  const cleared = applyPatch(afterEdit, diffTrips(afterEdit, base));
  assert.equal(cleared.fieldCard, undefined);
});

test("provenance, deadlines, proposal sources, and checklist items merge concurrently", () => {
  const base: Trip = {
    ...tripWith(
      [{ id: "e-1", kind: "visit", title: "Museum", placeId: "p-1" }],
      [{ id: "d-1", title: "Day 1", date: "2026-06-15" }],
    ),
    places: [{ id: "p-1", name: "Museum" }],
    checklist: [
      { id: "chk-1", text: "Passport", category: "packing", done: false, quantity: 1 },
      { id: "chk-2", text: "Museum pass", category: "booking", done: false, entryId: "e-1" },
    ],
  };

  // Concurrent edits to place provenance fields merge without clobbering each other.
  const placeHours: Trip = {
    ...base,
    places: [{ ...base.places[0], hoursNote: "Closed Mondays", closedDays: [1] }],
  };
  const placeVerified: Trip = {
    ...base,
    places: [
      {
        ...base.places[0],
        officialUrl: "https://example.org",
        verifiedAt: "2026-06-01",
      },
    ],
  };
  const mergedPlace = applyPatch(
    applyPatch(base, diffTrips(base, placeHours)),
    diffTrips(base, placeVerified),
  );
  assert.deepEqual(mergedPlace.places[0], {
    id: "p-1",
    name: "Museum",
    hoursNote: "Closed Mondays",
    closedDays: [1],
    officialUrl: "https://example.org",
    verifiedAt: "2026-06-01",
  });

  // Concurrent entry booking and cancellation deadlines both survive.
  const withBookBy: Trip = {
    ...mergedPlace,
    entries: [{ ...mergedPlace.entries[0], bookBy: "2026-06-05" }],
  };
  const withCancelBy: Trip = {
    ...mergedPlace,
    entries: [{ ...mergedPlace.entries[0], cancelBy: "2026-06-12" }],
  };
  const mergedEntry = applyPatch(
    applyPatch(mergedPlace, diffTrips(mergedPlace, withBookBy)),
    diffTrips(mergedPlace, withCancelBy),
  );
  assert.equal(mergedEntry.entries[0].bookBy, "2026-06-05");
  assert.equal(mergedEntry.entries[0].cancelBy, "2026-06-12");

  // Proposal sources and verifiedAt round-trip cleanly.
  const withProposal: Trip = {
    ...mergedEntry,
    proposals: [
      {
        id: "prop-src",
        authorLabel: "Agent",
        title: "Verify hours",
        createdAt: "2026-06-01T12:00:00.000Z",
        verifiedAt: "2026-06-01",
        sources: [{ label: "Official site", url: "https://example.org/hours" }],
        actions: [{ op: "place.edit", id: "p-1", fields: { verifiedAt: "2026-06-01" } }],
      },
    ],
  };
  const proposalPatch = JSON.parse(JSON.stringify(diffTrips(mergedEntry, withProposal)));
  const appliedProposal = applyPatch(mergedEntry, proposalPatch);
  assert.deepEqual(appliedProposal.proposals?.[0].sources, [
    { label: "Official site", url: "https://example.org/hours" },
  ]);
  assert.equal(appliedProposal.proposals?.[0].verifiedAt, "2026-06-01");

  // Two offline devices checking off distinct checklist items and editing note merge cleanly.
  const aliceChecksPassport: Trip = {
    ...base,
    checklist: [{ ...base.checklist![0], done: true }, base.checklist![1]],
  };
  const bobEditsPassportAndChecksPass: Trip = {
    ...base,
    checklist: [
      { ...base.checklist![0], note: "Check expiry" },
      { ...base.checklist![1], done: true },
    ],
  };
  const mergedChecklist = applyPatch(
    applyPatch(base, diffTrips(base, aliceChecksPassport)),
    diffTrips(base, bobEditsPassportAndChecksPass),
  );
  assert.deepEqual(mergedChecklist.checklist, [
    {
      id: "chk-1",
      text: "Passport",
      category: "packing",
      done: true,
      quantity: 1,
      note: "Check expiry",
    },
    {
      id: "chk-2",
      text: "Museum pass",
      category: "booking",
      done: true,
      entryId: "e-1",
    },
  ]);

  // Deleting an entry clears dangling checklist entryId instead of failing validation.
  const entryDeleted: Trip = { ...base, entries: [] };
  const afterEntryDelete = applyPatch(base, diffTrips(base, entryDeleted));
  assert.equal(afterEntryDelete.checklist?.[1].entryId, undefined);

  // Removing all checklist items drops the property cleanly.
  const clearedChecklist = applyPatch(base, diffTrips(base, { ...base, checklist: undefined }));
  assert.equal(clearedChecklist.checklist, undefined);
});

test("Bundle C: travelers merge concurrently and entry votes merge per voter key", () => {
  const base: Trip = {
    ...tripWith([note("hotel", { kind: "stay", title: "Hotel A" })]),
    travelers: [{ id: "t-alice", name: "Alice" }],
  };

  // Concurrent traveler additions from the same base both survive.
  const bobAdded: Trip = {
    ...base,
    travelers: [...base.travelers!, { id: "t-bob", name: "Bob" }],
  };
  const carolAdded: Trip = {
    ...base,
    travelers: [...base.travelers!, { id: "t-carol", name: "Carol" }],
  };
  const mergedTravelers = applyPatch(
    applyPatch(base, JSON.parse(JSON.stringify(diffTrips(base, bobAdded)))),
    JSON.parse(JSON.stringify(diffTrips(base, carolAdded))),
  );
  assert.deepEqual(mergedTravelers.travelers, [
    { id: "t-alice", name: "Alice" },
    { id: "t-carol", name: "Carol" },
    { id: "t-bob", name: "Bob" },
  ]);

  // Concurrent rename of Alice + rename of Bob both survive.
  const aliceRenamed: Trip = {
    ...mergedTravelers,
    travelers: [
      { id: "t-alice", name: "Alicia" },
      mergedTravelers.travelers![1],
      mergedTravelers.travelers![2],
    ],
  };
  const bobRenamed: Trip = {
    ...mergedTravelers,
    travelers: [
      mergedTravelers.travelers![0],
      mergedTravelers.travelers![1],
      { id: "t-bob", name: "Robert" },
    ],
  };
  const mergedRenames = applyPatch(
    applyPatch(mergedTravelers, diffTrips(mergedTravelers, aliceRenamed)),
    diffTrips(mergedTravelers, bobRenamed),
  );
  assert.deepEqual(mergedRenames.travelers, [
    { id: "t-alice", name: "Alicia" },
    { id: "t-carol", name: "Carol" },
    { id: "t-bob", name: "Robert" },
  ]);

  // Clearing all travelers removes the property cleanly.
  const clearedTravelers = applyPatch(
    mergedRenames,
    diffTrips(mergedRenames, { ...mergedRenames, travelers: undefined }),
  );
  assert.equal(Object.hasOwn(clearedTravelers, "travelers"), false);

  // Two companions voting concurrently on the same entry NEVER overwrite each other.
  const aliceVotes: Trip = {
    ...base,
    entries: [{ ...base.entries[0], votes: { Alice: "up" } }],
  };
  const bobVotes: Trip = {
    ...base,
    entries: [{ ...base.entries[0], votes: { Bob: "veto" } }],
  };
  const mergedVotes = applyPatch(
    applyPatch(base, JSON.parse(JSON.stringify(diffTrips(base, aliceVotes)))),
    JSON.parse(JSON.stringify(diffTrips(base, bobVotes))),
  );
  assert.deepEqual(mergedVotes.entries[0].votes, { Alice: "up", Bob: "veto" });

  // Concurrent vote flip (Alice up -> veto) and removal (Bob removed) merge cleanly.
  const aliceFlips: Trip = {
    ...mergedVotes,
    entries: [{ ...mergedVotes.entries[0], votes: { Alice: "veto", Bob: "veto" } }],
  };
  const bobClears: Trip = {
    ...mergedVotes,
    entries: [{ ...mergedVotes.entries[0], votes: { Alice: "up" } }],
  };
  const afterConcurrentVoteEdit = applyPatch(
    applyPatch(mergedVotes, diffTrips(mergedVotes, aliceFlips)),
    diffTrips(mergedVotes, bobClears),
  );
  assert.deepEqual(afterConcurrentVoteEdit.entries[0].votes, { Alice: "veto" });

  // Clearing Alice's vote concurrently with Carol voting keeps Carol's vote.
  const aliceCleared: Trip = {
    ...afterConcurrentVoteEdit,
    entries: [{ ...afterConcurrentVoteEdit.entries[0], votes: undefined }],
  };
  const carolVotes: Trip = {
    ...afterConcurrentVoteEdit,
    entries: [{ ...afterConcurrentVoteEdit.entries[0], votes: { Alice: "veto", Carol: "up" } }],
  };
  const afterClearAndAdd = applyPatch(
    applyPatch(afterConcurrentVoteEdit, diffTrips(afterConcurrentVoteEdit, aliceCleared)),
    diffTrips(afterConcurrentVoteEdit, carolVotes),
  );
  assert.deepEqual(afterClearAndAdd.entries[0].votes, { Carol: "up" });

  // Removing the final vote deletes the votes property.
  const noVotes = applyPatch(
    afterClearAndAdd,
    diffTrips(afterClearAndAdd, {
      ...afterClearAndAdd,
      entries: [{ ...afterClearAndAdd.entries[0], votes: undefined }],
    }),
  );
  assert.equal(Object.hasOwn(noVotes.entries[0], "votes"), false);

  // actualCostMinor (including 0), paidBy, splitMode, and splitAmong round-trip cleanly.
  const withExpense: Trip = {
    ...base,
    entries: [
      {
        ...base.entries[0],
        actualCostMinor: 0,
        paidBy: "t-alice",
        splitMode: "equal",
        splitAmong: [{ travelerId: "t-alice" }, { travelerId: "t-bob" }],
      },
    ],
  };
  const expensePatch = JSON.parse(JSON.stringify(diffTrips(base, withExpense)));
  const appliedExpense = applyPatch(base, expensePatch);
  assert.equal(appliedExpense.entries[0].actualCostMinor, 0);
  assert.equal(appliedExpense.entries[0].paidBy, "t-alice");
  assert.equal(appliedExpense.entries[0].splitMode, "equal");
  assert.deepEqual(appliedExpense.entries[0].splitAmong, [
    { travelerId: "t-alice" },
    { travelerId: "t-bob" },
  ]);

  const clearedExpense = applyPatch(appliedExpense, diffTrips(appliedExpense, base));
  for (const field of ["actualCostMinor", "paidBy", "splitMode", "splitAmong"]) {
    assert.equal(Object.hasOwn(clearedExpense.entries[0], field), false);
  }
});

test("trip.attachments merge concurrently, remove cleanly, and prune on entry delete", () => {
  const base: Trip = tripWith([
    note("e-flight", { kind: "leg", title: "Flight" }),
    note("e-hotel", { kind: "stay", title: "Hotel" }),
  ]);
  const boardingPass = {
    id: "att-1",
    entryId: "e-flight",
    name: "boarding.pdf",
    mimeType: "application/pdf",
    sizeBytes: 12_345,
    addedAt: "2026-12-27T01:00:00.000Z",
    addedBy: "Sam's Claude",
  };
  const hotelVoucher = {
    id: "att-2",
    entryId: "e-hotel",
    name: "voucher.png",
    mimeType: "image/png",
    sizeBytes: 6_789,
    addedAt: "2026-12-27T01:05:00.000Z",
    addedBy: "Alex",
  };

  // Concurrent additions from two devices both survive diffTrips + applyPatch.
  const deviceA: Trip = { ...base, attachments: [boardingPass] };
  const deviceB: Trip = { ...base, attachments: [hotelVoucher] };
  assert.equal(isEmptyPatch(diffTrips(deviceA, deviceA)), true);

  const patchA = JSON.parse(JSON.stringify(diffTrips(base, deviceA)));
  const patchB = JSON.parse(JSON.stringify(diffTrips(base, deviceB)));
  const merged = applyPatch(applyPatch(base, patchA), patchB);
  assert.equal(merged.attachments?.length, 2);
  assert.deepEqual(merged.attachments?.map((att) => att.id).sort(), ["att-1", "att-2"]);
  assert.deepEqual(
    merged.attachments?.find((att) => att.id === "att-1"),
    boardingPass,
  );
  assert.deepEqual(
    merged.attachments?.find((att) => att.id === "att-2"),
    hotelVoucher,
  );

  // Removing one attachment leaves the other intact.
  const onlyVoucher = applyPatch(
    merged,
    JSON.parse(JSON.stringify(diffTrips(merged, { ...merged, attachments: [hotelVoucher] }))),
  );
  assert.deepEqual(onlyVoucher.attachments, [hotelVoucher]);

  // Removing the final attachment deletes the property cleanly.
  const cleared = applyPatch(onlyVoucher, diffTrips(onlyVoucher, base));
  assert.equal(Object.hasOwn(cleared, "attachments"), false);

  // Deleting an entry prunes only that entry's attachments.
  const flightDeleted: Trip = {
    ...merged,
    entries: merged.entries.filter((entry) => entry.id !== "e-flight"),
  };
  const afterFlightDelete = applyPatch(merged, diffTrips(merged, flightDeleted));
  assert.deepEqual(afterFlightDelete.attachments, [hotelVoucher]);

  // Deleting the remaining entry drops the attachments property entirely.
  const bothDeleted: Trip = { ...afterFlightDelete, entries: [] };
  const afterBothDeleted = applyPatch(afterFlightDelete, diffTrips(afterFlightDelete, bothDeleted));
  assert.equal(Object.hasOwn(afterBothDeleted, "attachments"), false);
});
