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
