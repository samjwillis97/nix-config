import test from "node:test";
import assert from "node:assert/strict";
import type { Action, Batch, Entry, Trip } from "../src/types.ts";
import {
  activeOptionOf,
  createTrip,
  dayDate,
  daySummary,
  duplicateTrip,
  formatCost,
  costInput,
  isActiveEntry,
  isValidTimeZone,
  parseCostMinor,
  propose,
  resolveEntryCost,
  tripBudget,
  validateTrip,
  warnings,
} from "../src/model.ts";

test("currency input round-trips without rounding away fractional units", () => {
  // Compare zero, two and three digit currencies including an unsafe float conversion.
  for (const [currency, cost, minor] of [
    ["JPY", "280", 280],
    ["AUD", "12.03", 1203],
    ["KWD", "5.001", 5001],
    ["EUR", "90071992547409.91", Number.MAX_SAFE_INTEGER],
  ] as const) {
    assert.equal(parseCostMinor(cost, currency).value, minor);
    assert.equal(costInput(minor, currency), cost);
  }
  assert.ok(parseCostMinor("0.01", "JPY").error);
  assert.ok(parseCostMinor("12.001", "AUD").error);
  assert.deepEqual(parseCostMinor("", "AUD"), {});
});

// Build a small trip through the same action contract the editor uses.
function sampleTrip(): Trip {
  let trip = createTrip("Sample");
  trip = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [
      { op: "trip.edit", fields: { startDate: "2027-05-01", currency: "EUR" } },
      {
        op: "place.add",
        place: { id: "p1", name: "Museum", lat: 48.86, lon: 2.35 },
      },
      { op: "place.add", place: { id: "p2", name: "Cafe" } },
      { op: "day.add", day: { id: "d1", title: "First", date: "2027-05-02" } },
      { op: "day.add", day: { id: "d2", title: "Second" } },
      {
        op: "entry.add",
        entry: {
          id: "e1",
          kind: "visit",
          title: "Museum visit",
          dayId: "d1",
          placeId: "p1",
        },
      },
      {
        op: "entry.add",
        entry: {
          id: "e2",
          kind: "note",
          title: "Bring ticket",
          dayId: "d1",
          parentId: "e1",
        },
      },
      {
        op: "entry.add",
        entry: { id: "e3", kind: "meal", title: "Lunch", dayId: "d1" },
      },
      { op: "entry.add", entry: { id: "e4", kind: "note", title: "Idea" } },
    ],
  });
  return trip;
}

function run(trip: Trip, actions: Action[]): Trip {
  const batch: Batch = { tripId: trip.id, revision: trip.revision, actions };
  return propose(trip, batch);
}

// Build a trip with a competing option group, bucket ideas and notebook entries.
function createOptionTrip(): Trip {
  return run(createTrip("Options"), [
    { op: "trip.edit", fields: { window: "Late Oct · ~5 days" } },
    { op: "day.add", day: { id: "d1", title: "Day 1" } },
    {
      op: "day.add",
      day: { id: "d2", title: "Ideas", kind: "bucket", flex: "rainy day" },
    },
    {
      op: "entry.add",
      entry: {
        id: "g1",
        kind: "group",
        title: "Hotels",
        dayId: "d1",
        activeOptionId: "o2",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o1",
        kind: "stay",
        title: "Option one",
        dayId: "d1",
        parentId: "g1",
        costMinor: 50000,
        booked: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o2",
        kind: "stay",
        title: "Option two",
        dayId: "d1",
        parentId: "g1",
        costMinor: 38000,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o2c",
        kind: "note",
        title: "Breakfast",
        dayId: "d1",
        parentId: "o2",
        costMinor: 1200,
        durationMin: 30,
        done: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "bk1",
        kind: "meal",
        title: "Dinner",
        dayId: "d1",
        costMinor: 1000,
        booked: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "b1",
        kind: "visit",
        title: "Rain plan",
        dayId: "d2",
        costMinor: 2500,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "n1",
        kind: "visit",
        title: "Notebook idea",
        costMinor: 700,
      },
    },
  ]);
}

// createTrip creates an empty, independent trip with stable defaults.
test("createTrip returns a valid empty trip with a fresh id", () => {
  const first = createTrip();
  const second = createTrip("Kyoto");
  assert.equal(first.title, "Untitled trip");
  assert.equal(second.title, "Kyoto");
  assert.match(first.currency, /^[A-Z]{3}$/);
  assert.equal(first.revision, 1);
  assert.deepEqual(first.days, []);
  assert.deepEqual(first.entries, []);
  assert.deepEqual(first.places, []);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(validateTrip(first), first);
  assert.throws(() => createTrip(""));
});

// Validation accepts null wire optionals and normalizes them to absent fields.
test("validateTrip normalizes null and empty optional fields and clones input", () => {
  const input = {
    id: "trip-1",
    revision: 3,
    title: "Trip",
    currency: "USD",
    startDate: "2027-01-01",
    source: null,
    days: [{ id: "d1", title: "Day", date: "2027-01-02", note: null }],
    places: [{ id: "p1", name: "Place", address: "", lat: null, lon: 12.5 }],
    entries: [
      {
        id: "e1",
        kind: "note",
        title: "Note",
        note: null,
        dayId: "d1",
        parentId: null,
        placeId: "",
        toPlaceId: null,
        mode: null,
        date: null,
        time: "",
        zone: null,
        endDate: null,
        endTime: "",
        endZone: null,
        number: null,
        booked: null,
        done: null,
        costMinor: null,
        source: "",
      },
    ],
  };
  const trip = validateTrip(input);
  assert.equal(trip.source, undefined);
  assert.equal(trip.days[0].note, undefined);
  assert.equal(trip.places[0].address, undefined);
  assert.equal(trip.places[0].lat, undefined);
  assert.equal(trip.entries[0].note, undefined);
  assert.equal(trip.entries[0].dayId, "d1");
  assert.equal(trip.entries[0].booked, undefined);
  assert.equal(trip.entries[0].costMinor, undefined);
  assert.equal(Object.hasOwn(trip.entries[0], "note"), false);
  input.title = "Changed";
  assert.equal(trip.title, "Trip");
});

// Validation rejects malformed shapes, unknown fields, bad values and broken invariants.
test("validateTrip rejects unknown fields, bad values, duplicates and broken references", () => {
  const base = () => ({
    ...sampleTrip(),
  });

  const extraTop = { ...base(), extra: true };
  assert.throws(() => validateTrip(extraTop), /unknown/i);

  const badId = base();
  badId.days[0].id = "bad id";
  assert.throws(() => validateTrip(badId), /id/i);

  const duplicate = base();
  duplicate.places.push({ id: "d1", name: "Clash" });
  assert.throws(() => validateTrip(duplicate), /unique|duplicate/i);

  const badDate = base();
  badDate.days[0].date = "2027-02-30";
  assert.throws(() => validateTrip(badDate), /date/i);

  const badTime = base();
  badTime.entries[0].time = "24:00";
  assert.throws(() => validateTrip(badTime), /time/i);

  const badCoord = base();
  badCoord.places[0].lat = 91;
  assert.throws(() => validateTrip(badCoord), /lat|coord/i);

  const badLon = base();
  badLon.places[0].lon = -181;
  assert.throws(() => validateTrip(badLon), /lon|coord/i);

  const badMoney = base();
  badMoney.entries[0].costMinor = -1;
  assert.throws(() => validateTrip(badMoney), /cost|money/i);

  const fractionalMoney = base();
  fractionalMoney.entries[0].costMinor = 10.5;
  assert.throws(() => validateTrip(fractionalMoney), /cost|money/i);

  const unknownEntryField = base();
  (unknownEntryField.entries[0] as unknown as Record<string, unknown>).extra = 1;
  assert.throws(() => validateTrip(unknownEntryField), /unknown/i);

  const badKind = base();
  (badKind.entries[0] as unknown as Record<string, unknown>).kind = "flight";
  assert.throws(() => validateTrip(badKind), /kind/i);

  const danglingDay = base();
  danglingDay.entries[0].dayId = "missing";
  assert.throws(() => validateTrip(danglingDay), /day/i);

  const danglingPlace = base();
  danglingPlace.entries[0].placeId = "missing";
  assert.throws(() => validateTrip(danglingPlace), /place/i);

  const danglingParent = base();
  danglingParent.entries[0].parentId = "missing";
  assert.throws(() => validateTrip(danglingParent), /parent/i);

  const crossDayParent = base();
  crossDayParent.entries.find((entry) => entry.id === "e2")!.dayId = "d2";
  assert.throws(() => validateTrip(crossDayParent), /day/i);

  const cycle = base();
  cycle.entries[0].parentId = "e2";
  assert.throws(() => validateTrip(cycle), /cycle|circular/i);

  const selfParent = base();
  selfParent.entries[0].parentId = "e1";
  assert.throws(() => validateTrip(selfParent), /cycle|parent/i);

  assert.throws(() => validateTrip(null));
  assert.throws(() => validateTrip({ ...base(), revision: -1 }), /revision/i);
  assert.throws(() => validateTrip({ ...base(), currency: "usd" }), /currency/i);
});

// duplicateTrip clones content and remaps every reference to fresh unique IDs.
test("duplicateTrip creates an independent copy with remapped IDs", () => {
  const source = sampleTrip();
  const copy = duplicateTrip(source);
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.revision, 1);
  assert.equal(copy.title, source.title);
  assert.equal(copy.startDate, source.startDate);
  assert.equal(copy.days.length, source.days.length);
  assert.equal(copy.entries.length, source.entries.length);
  assert.equal(copy.places.length, source.places.length);

  const oldIds = new Set([
    source.id,
    ...source.days.map((day) => day.id),
    ...source.entries.map((entry) => entry.id),
    ...source.places.map((place) => place.id),
  ]);
  const newIds = [
    copy.id,
    ...copy.days.map((day) => day.id),
    ...copy.entries.map((entry) => entry.id),
    ...copy.places.map((place) => place.id),
  ];
  assert.equal(new Set(newIds).size, newIds.length);
  for (const id of newIds) {
    assert.equal(oldIds.has(id), false);
  }

  const dayById = new Map(source.days.map((day) => [day.id, day]));
  const placeById = new Map(source.places.map((place) => [place.id, place]));
  const entryById = new Map(source.entries.map((entry) => [entry.id, entry]));
  for (const entry of copy.entries) {
    const old = source.entries.find((candidate) => candidate.title === entry.title);
    if (!old) {
      throw new Error(`Missing source entry for ${entry.title}`);
    }
    if (old.dayId) {
      assert.notEqual(entry.dayId, old.dayId);
      assert.equal(
        copy.days.some((day) => day.id === entry.dayId),
        true,
      );
      assert.equal(dayById.has(old.dayId), true);
    }
    if (old.parentId) {
      assert.notEqual(entry.parentId, old.parentId);
      const parent = copy.entries.find((candidate) => candidate.id === entry.parentId);
      if (!parent) {
        throw new Error(`Missing copied parent for ${entry.id}`);
      }
      assert.equal(parent.dayId, entry.dayId);
      assert.equal(entryById.has(old.parentId), true);
    }
    if (old.placeId) {
      assert.notEqual(entry.placeId, old.placeId);
      assert.equal(
        copy.places.some((place) => place.id === entry.placeId),
        true,
      );
      assert.equal(placeById.has(old.placeId), true);
    }
  }

  copy.days[0].title = "Changed";
  copy.entries[0].title = "Changed";
  assert.notEqual(source.days[0].title, "Changed");
  assert.notEqual(source.entries[0].title, "Changed");
  assert.equal(validateTrip(copy).title, source.title);
});

// propose applies each action atomically and increments revision without mutating input.
test("propose edits, adds, moves and deletes while preserving order and tree invariants", () => {
  const trip = sampleTrip();
  const next = run(trip, [
    {
      op: "trip.edit",
      fields: { title: "Renamed", startDate: "", source: "notes" },
    },
    {
      op: "place.edit",
      id: "p2",
      fields: { address: "1 Road", lat: 1.5, lon: -2.5 },
    },
    {
      op: "day.edit",
      id: "d2",
      fields: { note: "Bring water", date: "2027-05-03" },
    },
    {
      op: "entry.edit",
      id: "e3",
      fields: {
        note: "Quiet place",
        time: "12:30",
        costMinor: 1500,
        booked: true,
        done: false,
      },
    },
  ]);
  assert.equal(next.revision, trip.revision + 1);
  assert.equal(trip.title, "Sample");
  assert.equal(trip.entries.find((entry) => entry.id === "e3")?.note, undefined);
  assert.equal(next.title, "Renamed");
  assert.equal(next.startDate, undefined);
  assert.equal(next.source, "notes");
  assert.equal(next.entries.find((entry) => entry.id === "e3")?.costMinor, 1500);
  assert.equal(next.entries.find((entry) => entry.id === "e3")?.booked, true);
  assert.equal(next.days.find((day) => day.id === "d2")?.date, "2027-05-03");
  assert.equal(next.places.find((place) => place.id === "p2")?.address, "1 Road");

  const cleared = run(next, [
    {
      op: "entry.edit",
      id: "e3",
      fields: { note: "", booked: null, costMinor: null } as never,
    },
    {
      op: "place.edit",
      id: "p2",
      fields: { lat: null, lon: null, address: "" } as never,
    },
  ]);
  const clearedEntry = cleared.entries.find((entry) => entry.id === "e3");
  assert.equal(clearedEntry?.note, undefined);
  assert.equal(clearedEntry?.booked, undefined);
  assert.equal(clearedEntry?.costMinor, undefined);
  const clearedPlace = cleared.places.find((place) => place.id === "p2");
  assert.equal(clearedPlace?.lat, undefined);
  assert.equal(clearedPlace?.lon, undefined);
  assert.equal(clearedPlace?.address, undefined);
});

// Adding and reordering days keeps explicit fixed dates and relative day positions.
test("day add, move and edit preserve fixed dates and order", () => {
  const trip = sampleTrip();
  const added = run(trip, [
    {
      op: "day.add",
      day: { id: "d3", title: "Inserted", date: "2027-05-10" },
      beforeId: "d1",
    },
    { op: "day.move", id: "d2", beforeId: "d1" },
  ]);
  assert.deepEqual(
    added.days.map((day) => day.id),
    ["d3", "d2", "d1"],
  );
  assert.equal(added.days.find((day) => day.id === "d1")?.date, "2027-05-02");
  assert.equal(dayDate(added, "d1"), "2027-05-02");
  assert.equal(dayDate(added, "d2"), "2027-05-02");
  assert.equal(dayDate(added, "d3"), "2027-05-10");
  assert.equal(dayDate(added, "missing"), "");

  assert.throws(
    () => run(trip, [{ op: "day.add", day: { id: "d1", title: "Dup" } }]),
    /id|duplicate/i,
  );
  assert.throws(
    () => run(trip, [{ op: "day.add", day: { id: "d3", title: "Bad", date: "2027-13-01" } }]),
    /date/i,
  );
  assert.throws(() => run(trip, [{ op: "day.move", id: "d1", beforeId: "missing" }]), /before/i);
  assert.throws(() => run(trip, [{ op: "day.move", id: "d1", beforeId: "d1" }]), /before/i);
});

// Deleting a day moves all its entries to the notebook and keeps subtrees valid.
test("day delete moves entries to notebook without leaving dangling parents", () => {
  const trip = sampleTrip();
  const next = run(trip, [{ op: "day.delete", id: "d1" }]);
  assert.deepEqual(
    next.days.map((day) => day.id),
    ["d2"],
  );
  const e1 = next.entries.find((entry) => entry.id === "e1");
  const e2 = next.entries.find((entry) => entry.id === "e2");
  const e3 = next.entries.find((entry) => entry.id === "e3");
  assert.equal(e1?.dayId, undefined);
  assert.equal(e2?.dayId, undefined);
  assert.equal(e2?.parentId, "e1");
  assert.equal(e3?.dayId, undefined);
  assert.equal(validateTrip(next).id, trip.id);
  assert.throws(() => run(trip, [{ op: "day.delete", id: "missing" }]), /unknown|day/i);
});

// Deleting an entry promotes children and moving an entry carries its subtree.
test("entry delete promotes children and entry move carries the subtree", () => {
  const trip = sampleTrip();
  const promoted = run(trip, [{ op: "entry.delete", id: "e1" }]);
  assert.equal(
    promoted.entries.some((entry) => entry.id === "e1"),
    false,
  );
  const child = promoted.entries.find((entry) => entry.id === "e2");
  assert.equal(child?.parentId, undefined);
  assert.equal(child?.dayId, "d1");

  const moved = run(trip, [{ op: "entry.move", id: "e1", dayId: "d2" }]);
  const root = moved.entries.find((entry) => entry.id === "e1");
  const nested = moved.entries.find((entry) => entry.id === "e2");
  assert.equal(root?.dayId, "d2");
  assert.equal(nested?.dayId, "d2");
  assert.equal(nested?.parentId, "e1");

  const toNotebook = run(trip, [{ op: "entry.move", id: "e1" }]);
  assert.equal(toNotebook.entries.find((entry) => entry.id === "e1")?.dayId, undefined);
  assert.equal(toNotebook.entries.find((entry) => entry.id === "e2")?.dayId, undefined);

  const reordered = run(trip, [{ op: "entry.move", id: "e3", dayId: "d1", beforeId: "e1" }]);
  const siblings = reordered.entries.filter((entry) => entry.dayId === "d1" && !entry.parentId);
  assert.deepEqual(
    siblings.map((entry) => entry.id),
    ["e3", "e1"],
  );

  assert.throws(
    () => run(trip, [{ op: "entry.move", id: "e1", parentId: "e2" }]),
    /cycle|descendant/i,
  );
  assert.throws(() => run(trip, [{ op: "entry.move", id: "e1", parentId: "e1" }]), /cycle|self/i);
  assert.throws(
    () => run(trip, [{ op: "entry.move", id: "e3", dayId: "d2", beforeId: "e1" }]),
    /before|sibling/i,
  );
  assert.throws(
    () => run(trip, [{ op: "entry.move", id: "e1", dayId: "d2", parentId: "e3" }]),
    /day|parent/i,
  );
});

// Entry and place additions enforce unique IDs, references and shared day placement.
test("entry and place actions validate references and parent child placement", () => {
  const trip = sampleTrip();
  const nested = run(trip, [
    {
      op: "entry.add",
      entry: { id: "e5", kind: "note", title: "Child", parentId: "e1" },
      beforeId: "e2",
    },
  ]);
  assert.equal(nested.entries.find((entry) => entry.id === "e5")?.dayId, "d1");
  const children = nested.entries.filter((entry) => entry.parentId === "e1");
  assert.deepEqual(
    children.map((entry) => entry.id),
    ["e5", "e2"],
  );

  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: {
            id: "e5",
            kind: "note",
            title: "Child",
            parentId: "e1",
            dayId: "d2",
          },
        },
      ]),
    /day/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e1", kind: "note", title: "Duplicate" },
        },
      ]),
    /id|duplicate/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e5", kind: "note", title: "X", dayId: "nope" },
        },
      ]),
    /day/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e5", kind: "note", title: "X", placeId: "nope" },
        },
      ]),
    /place/i,
  );

  const deletedPlace = run(trip, [{ op: "place.delete", id: "p1" }]);
  assert.equal(
    deletedPlace.places.some((place) => place.id === "p1"),
    false,
  );
  assert.equal(deletedPlace.entries.find((entry) => entry.id === "e1")?.placeId, undefined);

  const deletedEntry = run(trip, [{ op: "entry.delete", id: "e2" }]);
  assert.equal(
    deletedEntry.entries.some((entry) => entry.id === "e2"),
    false,
  );
  assert.throws(
    () => run(trip, [{ op: "entry.edit", id: "e1", fields: { dayId: "d2" } as never }]),
    /unknown|field/i,
  );
  assert.throws(
    () => run(trip, [{ op: "entry.edit", id: "e1", fields: { placeId: "nope" } }]),
    /place/i,
  );
});

// Batches are validated strictly, revision checked and atomic on failure.
test("propose rejects bad batches and leaves the original untouched on error", () => {
  const trip = sampleTrip();
  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision + 1,
        actions: [{ op: "day.delete", id: "d1" }],
      }),
    /revision|stale/i,
  );
  assert.throws(
    () =>
      propose(trip, {
        tripId: "other",
        revision: trip.revision,
        actions: [{ op: "day.delete", id: "d1" }],
      }),
    /trip/i,
  );
  assert.throws(
    () => propose(trip, { tripId: trip.id, revision: trip.revision, actions: [] }),
    /action/i,
  );
  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "nope" }] as never,
      }),
    /op|unknown/i,
  );
  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "trip.edit", fields: { title: "X" }, extra: true }] as never,
      }),
    /unknown/i,
  );
  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "trip.edit", fields: { nope: 1 } }] as never,
      }),
    /unknown|field/i,
  );
  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [
          { op: "day.delete", id: "d1" },
          { op: "day.delete", id: "missing" },
        ],
      }),
    /unknown|day/i,
  );
  assert.equal(trip.days.length, 2);
  assert.equal(trip.entries.filter((entry) => entry.dayId === "d1").length, 3);
});

// dayDate prefers fixed day dates and otherwise derives relative dates from startDate.
test("dayDate returns fixed dates, derived dates or empty", () => {
  const trip = createTrip("Dates");
  const withStart = run(trip, [{ op: "trip.edit", fields: { startDate: "2027-12-30" } }]);
  const withDays = run(withStart, [
    { op: "day.add", day: { id: "d1", title: "A" } },
    { op: "day.add", day: { id: "d2", title: "B" } },
    { op: "day.add", day: { id: "d3", title: "C", date: "2027-01-05" } },
  ]);
  assert.equal(dayDate(withDays, "d1"), "2027-12-30");
  assert.equal(dayDate(withDays, "d2"), "2027-12-31");
  assert.equal(dayDate(withDays, "d3"), "2027-01-05");
  assert.equal(dayDate(withStart, "missing"), "");
  assert.equal(dayDate(trip, "d1"), "");
});

// formatCost uses the trip currency and integer minor units.
test("formatCost formats minor units with the trip currency", () => {
  const trip = createTrip();
  const usd = run(trip, [{ op: "trip.edit", fields: { currency: "USD" } }]);
  const eur = run(trip, [{ op: "trip.edit", fields: { currency: "EUR" } }]);
  const jpy = run(trip, [{ op: "trip.edit", fields: { currency: "JPY" } }]);
  assert.equal(formatCost(usd, 0), "$0.00");
  assert.equal(formatCost(usd, 1234), "$12.34");
  assert.equal(formatCost(eur, 1234), "€12.34");
  assert.equal(formatCost(jpy, 1234), "¥1,234");
  assert.throws(() => formatCost(usd, -1));
  assert.throws(() => formatCost(usd, 1.5));
});

// warnings reports generic date and booking conflicts without travel-specific rules.
test("warnings reports date conflicts, reversed spans and dateless bookings", () => {
  const trip = sampleTrip();
  assert.deepEqual(warnings(trip), []);

  const conflicting = run(trip, [
    {
      op: "entry.edit",
      id: "e1",
      fields: { date: "2027-05-04", booked: true },
    },
  ]);
  assert.ok(warnings(conflicting).some((message) => /date/i.test(message)));
  assert.ok(warnings(conflicting).some((message) => /booked/i.test(message)));

  const reversed = run(trip, [
    {
      op: "entry.edit",
      id: "e1",
      fields: { date: "2027-05-02", endDate: "2027-05-01" },
    },
    {
      op: "entry.edit",
      id: "e3",
      fields: {
        date: "2027-05-02",
        time: "12:00",
        endDate: "2027-05-02",
        endTime: "11:00",
      },
    },
  ]);
  assert.ok(warnings(reversed).some((message) => /before|end/i.test(message)));

  const datelessBooking = run(trip, [
    {
      op: "entry.add",
      entry: { id: "e5", kind: "stay", title: "Night", booked: true },
    },
  ]);
  assert.ok(warnings(datelessBooking).some((message) => /booked/i.test(message)));
  assert.ok(warnings(datelessBooking).some((message) => /date/i.test(message)));
});

// New fuzzy fields, buckets and option groups validate and edit through actions.
test("new trip day and entry fields validate strictly and clear on edit", () => {
  const trip = createTrip("Fuzzy");
  const next = run(trip, [
    { op: "trip.edit", fields: { window: "Late Oct · ~5 days" } },
    {
      op: "day.add",
      day: {
        id: "d1",
        title: "Kyoto if rain",
        kind: "bucket",
        flex: "rainy day",
      },
    },
    {
      op: "day.add",
      day: { id: "d2", title: "Flexible", kind: "day", flex: "3 nights" },
    },
    {
      op: "entry.add",
      entry: {
        id: "g1",
        kind: "group",
        title: "Hotels",
        dayId: "d1",
        activeOptionId: "o2",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o1",
        kind: "stay",
        title: "Ryokan",
        dayId: "d1",
        parentId: "g1",
        durationMin: 90,
        softTime: "afternoon",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o2",
        kind: "stay",
        title: "Hotel",
        dayId: "d1",
        parentId: "g1",
      },
    },
  ]);
  assert.equal(next.window, "Late Oct · ~5 days");
  assert.equal(next.days.find((day) => day.id === "d1")?.kind, "bucket");
  assert.equal(next.days.find((day) => day.id === "d1")?.flex, "rainy day");
  assert.equal(next.days.find((day) => day.id === "d2")?.kind, "day");
  assert.equal(next.entries.find((entry) => entry.id === "g1")?.kind, "group");
  assert.equal(next.entries.find((entry) => entry.id === "g1")?.activeOptionId, "o2");
  assert.equal(next.entries.find((entry) => entry.id === "o1")?.durationMin, 90);
  assert.equal(next.entries.find((entry) => entry.id === "o1")?.softTime, "afternoon");
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(next))), next);

  const cleared = run(next, [
    { op: "trip.edit", fields: { window: "" } },
    { op: "day.edit", id: "d1", fields: { kind: "", flex: "" } as never },
    { op: "entry.edit", id: "g1", fields: { activeOptionId: "" } },
    {
      op: "entry.edit",
      id: "o1",
      fields: { durationMin: null, softTime: "" } as never,
    },
  ]);
  assert.equal(cleared.window, undefined);
  assert.equal(cleared.days.find((day) => day.id === "d1")?.kind, undefined);
  assert.equal(cleared.days.find((day) => day.id === "d1")?.flex, undefined);
  assert.equal(cleared.entries.find((entry) => entry.id === "g1")?.activeOptionId, undefined);
  assert.equal(cleared.entries.find((entry) => entry.id === "o1")?.durationMin, undefined);
  assert.equal(cleared.entries.find((entry) => entry.id === "o1")?.softTime, undefined);

  assert.throws(() => run(trip, [{ op: "trip.edit", fields: { window: 3 } as never }]), /window/i);
  assert.throws(
    () =>
      run(trip, [
        {
          op: "day.add",
          day: { id: "d1", title: "Bad", kind: "week" as never },
        },
      ]),
    /kind/i,
  );
  assert.throws(
    () => run(next, [{ op: "day.edit", id: "d2", fields: { flex: 3 } as never }]),
    /flex/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e1", kind: "invalid" as never, title: "Bad" },
        },
      ]),
    /kind/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e1", kind: "note", title: "Bad", durationMin: -1 },
        },
      ]),
    /duration/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e1", kind: "note", title: "Bad", durationMin: 1.5 },
        },
      ]),
    /duration/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: {
            id: "e1",
            kind: "group",
            title: "Bad",
            activeOptionId: "bad id",
          },
        },
      ]),
    /id/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: { id: "e1", kind: "note", title: "Bad", softTime: 4 as never },
        },
      ]),
    /softTime/i,
  );
});

// IANA validation accepts known zones and rejects malformed or unknown names.
test("isValidTimeZone validates IANA zone names with Intl", () => {
  assert.equal(isValidTimeZone("Europe/Paris"), true);
  assert.equal(isValidTimeZone("America/New_York"), true);
  assert.equal(isValidTimeZone("UTC"), true);
  assert.equal(isValidTimeZone("Mars/Olympus"), false);
  assert.equal(isValidTimeZone("not a zone"), false);
  assert.equal(isValidTimeZone(""), false);
});

// Option groups resolve active direct children and fall back to the first child.
test("activeOptionOf returns the matching child or first direct child", () => {
  const trip = createOptionTrip();
  assert.equal(activeOptionOf(trip, "g1"), "o2");
  assert.equal(activeOptionOf(trip, "missing"), undefined);

  const dangling = run(trip, [{ op: "entry.edit", id: "g1", fields: { activeOptionId: "o9" } }]);
  assert.equal(activeOptionOf(dangling, "g1"), "o1");

  const emptyGroup = run(trip, [
    {
      op: "entry.add",
      entry: { id: "g2", kind: "group", title: "Empty", dayId: "d1" },
    },
  ]);
  assert.equal(activeOptionOf(emptyGroup, "g2"), undefined);
});

// isActiveEntry excludes inactive option branches and their descendants.
test("isActiveEntry walks parent groups to the active option branch", () => {
  const trip = createOptionTrip();
  const entry = (id: string): Entry => trip.entries.find((candidate) => candidate.id === id)!;
  assert.equal(isActiveEntry(trip, entry("g1")), true);
  assert.equal(isActiveEntry(trip, entry("o1")), false);
  assert.equal(isActiveEntry(trip, entry("o2")), true);
  assert.equal(isActiveEntry(trip, entry("o2c")), true);
  assert.equal(isActiveEntry(trip, entry("n1")), true);

  const switched = run(trip, [{ op: "entry.edit", id: "g1", fields: { activeOptionId: "o1" } }]);
  const switchedEntry = (id: string): Entry =>
    switched.entries.find((candidate) => candidate.id === id)!;
  assert.equal(isActiveEntry(switched, switchedEntry("o1")), true);
  assert.equal(isActiveEntry(switched, switchedEntry("o2")), false);
  assert.equal(isActiveEntry(switched, switchedEntry("o2c")), false);
});

// tripBudget single-counts active options and separates ideas from plans.
test("tripBudget counts active scheduled entries and unscheduled ideas once", () => {
  const trip = createOptionTrip();
  assert.deepEqual(tripBudget(trip), {
    bookedMinor: 1000,
    plannedMinor: 39200,
    ideasMinor: 3200,
    missingCurrencies: [],
    unconvertedCount: 0,
  });

  const switched = run(trip, [{ op: "entry.edit", id: "g1", fields: { activeOptionId: "o1" } }]);
  assert.deepEqual(tripBudget(switched), {
    bookedMinor: 51000,
    plannedMinor: 0,
    ideasMinor: 3200,
    missingCurrencies: [],
    unconvertedCount: 0,
  });
});

// daySummary counts only active day entries and reports that day's time/zone warnings.
test("daySummary sums active stops, duration, costs and timezone warnings", () => {
  const trip = createOptionTrip();
  assert.deepEqual(daySummary(trip, "d1"), {
    stopCount: 4,
    doneCount: 1,
    durationMin: 30,
    bookedMinor: 1000,
    plannedMinor: 39200,
    ideaCount: 0,
    missingCurrencies: [],
    warnings: [],
  });
  assert.deepEqual(daySummary(trip, "d2"), {
    stopCount: 1,
    doneCount: 0,
    durationMin: 0,
    bookedMinor: 0,
    plannedMinor: 2500,
    ideaCount: 0,
    missingCurrencies: [],
    warnings: [],
  });
  assert.deepEqual(daySummary(trip, "missing"), {
    stopCount: 0,
    doneCount: 0,
    durationMin: 0,
    bookedMinor: 0,
    plannedMinor: 0,
    ideaCount: 0,
    missingCurrencies: [],
    warnings: [],
  });

  const flagged = run(trip, [
    {
      op: "entry.edit",
      id: "o2c",
      fields: {
        date: "2027-05-02",
        time: "14:00",
        endDate: "2027-05-02",
        endTime: "13:00",
        zone: "Mars/Olympus",
        endZone: "Nowhere/Zone",
      },
    },
  ]);
  const summary = daySummary(flagged, "d1");
  assert.ok(summary.warnings.some((message) => /before|end/i.test(message)));
  assert.ok(summary.warnings.some((message) => /zone/i.test(message)));
});

// warnings flags invalid zones and skips schedule/bookings on inactive option branches.
test("warnings flags invalid zones and ignores inactive option schedules", () => {
  const trip = run(createTrip("Warnings"), [
    { op: "day.add", day: { id: "d1", title: "Day", date: "2027-05-01" } },
    {
      op: "entry.add",
      entry: {
        id: "g1",
        kind: "group",
        title: "Hotels",
        dayId: "d1",
        activeOptionId: "o1",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o1",
        kind: "stay",
        title: "Active",
        dayId: "d1",
        parentId: "g1",
        date: "2027-05-02",
        zone: "Europe/Paris",
        endZone: "Mars/Olympus",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "o2",
        kind: "stay",
        title: "Inactive",
        dayId: "d1",
        parentId: "g1",
        date: "2027-05-03",
        booked: true,
        endDate: "2027-05-01",
      },
    },
  ]);
  const messages = warnings(trip);
  assert.ok(messages.some((message) => /end time zone/i.test(message)));
  assert.equal(
    messages.some((message) => /"Inactive"/.test(message)),
    false,
  );
});

// duplicateTrip preserves new fields and remaps active option references.
test("duplicateTrip preserves fuzzy fields and remaps active option IDs", () => {
  const trip = createOptionTrip();
  const copy = duplicateTrip(trip);
  assert.equal(copy.window, "Late Oct · ~5 days");
  const bucket = copy.days.find((day) => day.title === "Ideas");
  assert.equal(bucket?.kind, "bucket");
  assert.equal(bucket?.flex, "rainy day");
  assert.equal(copy.entries.find((entry) => entry.title === "Hotels")?.kind, "group");
  const group = copy.entries.find((entry) => entry.title === "Hotels")!;
  const active = copy.entries.find((entry) => entry.id === group.activeOptionId);
  assert.equal(active?.title, "Option two");
  assert.equal(copy.entries.filter((entry) => entry.parentId === group.id).length, 2);
});

// Entry and day nested data survives strict import validation after a round trip.
test("validated trips survive a JSON wire round trip with null optionals", () => {
  const trip = sampleTrip();
  const wire = JSON.parse(JSON.stringify(trip));
  const wireWithNulls = {
    ...wire,
    startDate: wire.startDate ?? null,
    source: null,
    days: wire.days.map((day: Record<string, unknown>) => ({
      ...day,
      date: day.date ?? null,
      note: null,
    })),
    places: wire.places.map((place: Record<string, unknown>) => ({
      ...place,
      address: null,
      lat: place.lat ?? null,
      lon: place.lon ?? null,
    })),
    entries: wire.entries.map((entry: Record<string, unknown>) => ({
      ...entry,
      note: null,
      parentId: entry.parentId ?? null,
      placeId: entry.placeId ?? null,
      costMinor: entry.costMinor ?? null,
    })),
  };
  const restored = validateTrip(wireWithNulls);
  assert.deepEqual(restored, trip);
});

// Build a multi-currency AUD trip exercising fixed, dynamic, same and missing cost resolution.
function createFxTrip(): Trip {
  return run(createTrip("FX"), [
    {
      op: "trip.edit",
      fields: {
        currency: "AUD",
        fxRates: {
          JPY: { rate: 0.02, source: "live", updatedAt: "2026-12-22" },
          USD: { rate: 1.5, source: "manual", updatedAt: "2026-12-20" },
        },
      },
    },
    { op: "day.add", day: { id: "d1", title: "Day 1" } },
    {
      op: "day.add",
      day: { id: "d2", title: "Ideas", kind: "bucket" },
    },
    {
      op: "entry.add",
      entry: {
        id: "same",
        kind: "meal",
        title: "Local",
        dayId: "d1",
        costMinor: 1234,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "sameExplicit",
        kind: "meal",
        title: "Local explicit",
        dayId: "d1",
        costMinor: 500,
        costCurrency: "AUD",
        fxRateFixed: 99,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "fixed",
        kind: "stay",
        title: "Fixed JPY",
        dayId: "d1",
        costMinor: 1500,
        costCurrency: "JPY",
        fxRateFixed: 0.01,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "fixedOverride",
        kind: "stay",
        title: "Fixed override",
        dayId: "d1",
        costMinor: 1500,
        costCurrency: "JPY",
        fxRateFixed: 0.03,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "dynamic",
        kind: "stay",
        title: "Dynamic JPY",
        dayId: "d1",
        costMinor: 1500,
        costCurrency: "JPY",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "dynamicUsd",
        kind: "stay",
        title: "Dynamic USD",
        dayId: "d1",
        costMinor: 1000,
        costCurrency: "USD",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "missing",
        kind: "stay",
        title: "Missing GBP",
        dayId: "d1",
        costMinor: 2000,
        costCurrency: "GBP",
        booked: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "noCost",
        kind: "note",
        title: "Zero cost foreign",
        dayId: "d1",
        costCurrency: "JPY",
      },
    },
  ]);
}

// resolveEntryCost prefers same-currency, then fixed, then dynamic rates, else marks missing.
test("resolveEntryCost resolves same, fixed, dynamic and missing currency modes", () => {
  const trip = createFxTrip();
  const entry = (id: string): Entry => trip.entries.find((candidate) => candidate.id === id)!;

  assert.deepEqual(resolveEntryCost(trip, entry("same")), {
    baseMinor: 1234,
    nativeMinor: 1234,
    currency: "AUD",
    rate: 1,
    mode: "same",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("sameExplicit")), {
    baseMinor: 500,
    nativeMinor: 500,
    currency: "AUD",
    rate: 1,
    mode: "same",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("fixed")), {
    baseMinor: 1500,
    nativeMinor: 1500,
    currency: "JPY",
    rate: 0.01,
    mode: "fixed",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("fixedOverride")), {
    baseMinor: 4500,
    nativeMinor: 1500,
    currency: "JPY",
    rate: 0.03,
    mode: "fixed",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("dynamic")), {
    baseMinor: 3000,
    nativeMinor: 1500,
    currency: "JPY",
    rate: 0.02,
    mode: "dynamic",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("dynamicUsd")), {
    baseMinor: 1500,
    nativeMinor: 1000,
    currency: "USD",
    rate: 1.5,
    mode: "dynamic",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("missing")), {
    baseMinor: null,
    nativeMinor: 2000,
    currency: "GBP",
    rate: null,
    mode: "missing",
  });
  assert.deepEqual(resolveEntryCost(trip, entry("noCost")), {
    baseMinor: 0,
    nativeMinor: 0,
    currency: "JPY",
    rate: 0.02,
    mode: "dynamic",
  });
});

// tripBudget converts active foreign costs and reports unique missing currencies and counts.
test("tripBudget converts fixed and dynamic costs and reports missing currencies", () => {
  const base = createFxTrip();
  const trip = run(base, [
    {
      op: "entry.add",
      entry: {
        id: "g1",
        kind: "group",
        title: "Hotels",
        dayId: "d1",
        activeOptionId: "active",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "active",
        kind: "stay",
        title: "Active plan",
        dayId: "d1",
        parentId: "g1",
        costMinor: 1000,
        costCurrency: "USD",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "inactive",
        kind: "stay",
        title: "Inactive plan",
        dayId: "d1",
        parentId: "g1",
        costMinor: 500,
        costCurrency: "CHF",
        booked: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "missingIdea",
        kind: "meal",
        title: "Missing idea",
        dayId: "d2",
        costMinor: 700,
        costCurrency: "GBP",
      },
    },
  ]);

  assert.deepEqual(tripBudget(trip), {
    bookedMinor: 0,
    plannedMinor: 1234 + 500 + 1500 + 4500 + 3000 + 1500 + 1500,
    ideasMinor: 0,
    missingCurrencies: ["GBP"],
    unconvertedCount: 2,
  });
});

// daySummary converts day costs and skips missing currencies without NaN or throwing.
test("daySummary converts foreign costs and lists missing currencies", () => {
  const trip = createFxTrip();
  const summary = daySummary(trip, "d1");
  assert.equal(summary.stopCount, 8);
  assert.equal(summary.doneCount, 0);
  assert.equal(summary.bookedMinor, 0);
  assert.equal(summary.plannedMinor, 1234 + 500 + 1500 + 4500 + 3000 + 1500);
  assert.deepEqual(summary.missingCurrencies, ["GBP"]);
  assert.equal(Number.isFinite(summary.bookedMinor), true);
  assert.equal(Number.isFinite(summary.plannedMinor), true);
  assert.deepEqual(summary.warnings, []);

  const bookedTrip = run(trip, [
    { op: "entry.edit", id: "missing", fields: { booked: true } },
    { op: "entry.edit", id: "fixed", fields: { booked: true } },
  ]);
  const bookedSummary = daySummary(bookedTrip, "d1");
  assert.equal(bookedSummary.bookedMinor, 1500);
  assert.equal(bookedSummary.plannedMinor, 1234 + 500 + 4500 + 3000 + 1500);
  assert.deepEqual(bookedSummary.missingCurrencies, ["GBP"]);
});

// cycle mode validates through add/edit and malformed modes still fail.
test("cycle mode validates on entries and edits round-trip", () => {
  const trip = run(createTrip("Cycle"), [
    {
      op: "entry.add",
      entry: {
        id: "e1",
        kind: "leg",
        title: "Ride",
        mode: "cycle",
        durationMin: 45,
      },
    },
  ]);
  assert.equal(trip.entries[0].mode, "cycle");
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(trip))), trip);

  const edited = run(trip, [{ op: "entry.edit", id: "e1", fields: { mode: "cycle" } }]);
  assert.equal(edited.entries[0].mode, "cycle");

  assert.throws(
    () =>
      run(trip, [
        {
          op: "entry.add",
          entry: {
            id: "e2",
            kind: "leg",
            title: "Bad",
            mode: "teleport" as never,
          },
        },
      ]),
    /mode/i,
  );
});

// Currency and fixed-rate fields validate strictly, persist, and clear via edit.
test("costCurrency and fxRateFixed validate, persist and clear on edit", () => {
  const trip = run(createTrip("Foreign"), [
    {
      op: "entry.add",
      entry: {
        id: "e1",
        kind: "meal",
        title: "Ramen",
        costMinor: 1200,
        costCurrency: "JPY",
        fxRateFixed: 0.0125,
      },
    },
  ]);
  const entry = trip.entries.find((candidate) => candidate.id === "e1")!;
  assert.equal(entry.costCurrency, "JPY");
  assert.equal(entry.fxRateFixed, 0.0125);
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(trip))), trip);

  const edited = run(trip, [
    {
      op: "entry.edit",
      id: "e1",
      fields: {
        costCurrency: "EUR",
        fxRateFixed: 1.65,
      } as never,
    },
  ]);
  const editedEntry = edited.entries.find((candidate) => candidate.id === "e1")!;
  assert.equal(editedEntry.costCurrency, "EUR");
  assert.equal(editedEntry.fxRateFixed, 1.65);

  const cleared = run(trip, [
    {
      op: "entry.edit",
      id: "e1",
      fields: { costCurrency: "", fxRateFixed: null } as never,
    },
  ]);
  const clearedEntry = cleared.entries.find((candidate) => candidate.id === "e1")!;
  assert.equal(clearedEntry.costCurrency, undefined);
  assert.equal(clearedEntry.fxRateFixed, undefined);
  assert.equal(Object.hasOwn(clearedEntry, "costCurrency"), false);
  assert.equal(Object.hasOwn(clearedEntry, "fxRateFixed"), false);

  for (const badCurrency of ["jpy", "JP", "JPYY", 123, " JP"]) {
    assert.throws(
      () =>
        run(trip, [
          {
            op: "entry.edit",
            id: "e1",
            fields: { costCurrency: badCurrency as never },
          },
        ]),
      /currency/i,
    );
  }
  for (const badRate of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "1"]) {
    assert.throws(
      () =>
        run(trip, [
          {
            op: "entry.edit",
            id: "e1",
            fields: { fxRateFixed: badRate as never },
          },
        ]),
      /fxRateFixed|rate|positive/i,
    );
  }
});

// fxRates validates keys, rates, sources and timestamps and can be replaced or cleared.
test("trip fxRates validates the map and edits replace or clear it", () => {
  const trip = createFxTrip();
  assert.deepEqual(trip.fxRates, {
    JPY: { rate: 0.02, source: "live", updatedAt: "2026-12-22" },
    USD: { rate: 1.5, source: "manual", updatedAt: "2026-12-20" },
  });
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(trip))), trip);

  const replaced = run(trip, [
    {
      op: "trip.edit",
      fields: {
        fxRates: {
          EUR: {
            rate: 1.6,
            source: "manual",
            updatedAt: "2026-12-22T10:00:00Z",
          },
        },
      },
    },
  ]);
  assert.deepEqual(replaced.fxRates, {
    EUR: { rate: 1.6, source: "manual", updatedAt: "2026-12-22T10:00:00Z" },
  });

  const cleared = run(replaced, [{ op: "trip.edit", fields: { fxRates: null } as never }]);
  assert.equal(cleared.fxRates, undefined);
  assert.equal(Object.hasOwn(cleared, "fxRates"), false);

  for (const fxRates of ["AUD", [], { jpy: { rate: 1, source: "manual", updatedAt: "x" } }]) {
    assert.throws(
      () => run(trip, [{ op: "trip.edit", fields: { fxRates: fxRates as never } }]),
      /fxRates|currency|keys|object/i,
    );
  }
  const validRate = { rate: 1.2, source: "manual", updatedAt: "2026-12-22" };
  for (const badRate of [0, -1, Number.POSITIVE_INFINITY, "1.2"]) {
    assert.throws(
      () =>
        run(trip, [
          {
            op: "trip.edit",
            fields: {
              fxRates: { EUR: { ...validRate, rate: badRate } } as never,
            },
          },
        ]),
      /rate|positive/i,
    );
  }
  assert.throws(
    () =>
      run(trip, [
        {
          op: "trip.edit",
          fields: {
            fxRates: {
              EUR: { ...validRate, source: "auto" },
            } as never,
          },
        },
      ]),
    /source/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "trip.edit",
          fields: {
            fxRates: {
              EUR: { ...validRate, updatedAt: 123 },
            } as never,
          },
        },
      ]),
    /updatedAt/i,
  );
  assert.throws(
    () =>
      run(trip, [
        {
          op: "trip.edit",
          fields: {
            fxRates: {
              EUR: { ...validRate, extra: true } as never,
            },
          },
        },
      ]),
    /unknown/i,
  );
  assert.throws(
    () =>
      validateTrip({
        ...trip,
        fxRates: { USD: { rate: 0, source: "manual", updatedAt: "x" } },
      }),
    /rate|positive/i,
  );
});

// duplicateTrip deep-copies fxRates and preserves per-entry currency settings.
test("duplicateTrip preserves fxRates and entry currency fields independently", () => {
  const source = createFxTrip();
  const copy = duplicateTrip(source);
  assert.deepEqual(copy.fxRates, source.fxRates);
  assert.notEqual(copy.fxRates, source.fxRates);

  copy.fxRates!.JPY.rate = 99;
  assert.equal(source.fxRates!.JPY.rate, 0.02);

  const sourceFixed = source.entries.find((entry) => entry.id === "fixed")!;
  const copiedFixed = copy.entries.find((entry) => entry.title === sourceFixed.title)!;
  assert.equal(copiedFixed.costCurrency, "JPY");
  assert.equal(copiedFixed.fxRateFixed, 0.01);
  assert.notEqual(copiedFixed.id, sourceFixed.id);
});

// isIdea validates strictly as a boolean, clears on edit, and survives duplication.
test("isIdea validates strictly, clears on edit and survives duplicateTrip", () => {
  const trip = run(createTrip("Ideas"), [
    { op: "day.add", day: { id: "d1", title: "Day", date: "2027-05-01" } },
    {
      op: "entry.add",
      entry: {
        id: "e1",
        kind: "visit",
        title: "Maybe temple",
        dayId: "d1",
        isIdea: true,
      },
    },
    {
      op: "entry.add",
      entry: { id: "e2", kind: "visit", title: "Definite stop", dayId: "d1" },
    },
  ]);
  assert.equal(trip.entries.find((entry) => entry.id === "e1")?.isIdea, true);
  assert.equal(trip.entries.find((entry) => entry.id === "e2")?.isIdea, undefined);
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(trip))), trip);

  for (const badValue of ["true", 1, {}]) {
    assert.throws(
      () =>
        run(trip, [
          {
            op: "entry.add",
            entry: {
              id: "e3",
              kind: "visit",
              title: "Bad",
              isIdea: badValue as never,
            },
          },
        ]),
      /isIdea/i,
    );
    assert.throws(
      () =>
        run(trip, [
          {
            op: "entry.edit",
            id: "e1",
            fields: { isIdea: badValue as never },
          },
        ]),
      /isIdea/i,
    );
  }

  const cleared = run(trip, [
    {
      op: "entry.edit",
      id: "e1",
      fields: { isIdea: null } as never,
    },
  ]);
  const clearedEntry = cleared.entries.find((entry) => entry.id === "e1")!;
  assert.equal(clearedEntry.isIdea, undefined);
  assert.equal(Object.hasOwn(clearedEntry, "isIdea"), false);

  const copy = duplicateTrip(trip);
  const copiedIdea = copy.entries.find((entry) => entry.title === "Maybe temple")!;
  assert.equal(copiedIdea.isIdea, true);
  assert.notEqual(copiedIdea.id, "e1");
});

// isIdea entries stay ideas for budget, day summary and schedule warnings.
test("isIdea entries count only as ideas and skip schedule warnings", () => {
  const trip = run(createTrip("Idea tray"), [
    { op: "day.add", day: { id: "d1", title: "Day", date: "2027-05-01" } },
    {
      op: "entry.add",
      entry: {
        id: "planned",
        kind: "visit",
        title: "Planned stop",
        dayId: "d1",
        costMinor: 1000,
        durationMin: 60,
        done: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "dayIdea",
        kind: "visit",
        title: "Loose idea",
        dayId: "d1",
        isIdea: true,
        costMinor: 500,
        durationMin: 30,
        booked: true,
        date: "2027-06-01",
        endDate: "2027-05-01",
        done: true,
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "notebookIdea",
        kind: "visit",
        title: "Notebook idea",
        isIdea: true,
        costMinor: 200,
        booked: true,
      },
    },
  ]);

  assert.deepEqual(tripBudget(trip), {
    bookedMinor: 0,
    plannedMinor: 1000,
    ideasMinor: 700,
    missingCurrencies: [],
    unconvertedCount: 0,
  });

  assert.deepEqual(daySummary(trip, "d1"), {
    stopCount: 1,
    doneCount: 1,
    durationMin: 60,
    bookedMinor: 0,
    plannedMinor: 1000,
    ideaCount: 1,
    missingCurrencies: [],
    warnings: [],
  });

  const messages = warnings(trip);
  assert.deepEqual(messages, []);
});

test("proposal.add and proposal.dismiss validate, persist, and clean up targetDayId", () => {
  const base = run(createTrip("Proposal trip"), [
    { op: "day.add", day: { id: "d1", title: "Day 1" } },
  ]);
  const proposal = {
    id: "prop-1",
    authorLabel: "Claude Code",
    title: "Add Nishiki Market lunch",
    rationale: "Fits between morning temples and Gion",
    targetDayId: "d1",
    createdAt: "2026-12-23T21:00:00.000Z",
    actions: [
      {
        op: "entry.add" as const,
        entry: { id: "e-lunch", kind: "meal" as const, title: "Nishiki Market", dayId: "d1" },
      },
    ],
  };

  const withProposal = run(base, [{ op: "proposal.add", proposal }]);
  assert.equal(withProposal.entries.length, 0);
  assert.deepEqual(withProposal.proposals, [proposal]);
  assert.deepEqual(validateTrip(JSON.parse(JSON.stringify(withProposal))), withProposal);

  // Deleting the target day clears proposal.targetDayId while keeping the proposal.
  const withoutDay = run(withProposal, [{ op: "day.delete", id: "d1" }]);
  assert.equal(withoutDay.proposals?.length, 1);
  assert.equal(withoutDay.proposals?.[0].targetDayId, undefined);

  // Dismissing the final proposal omits trip.proposals entirely.
  const dismissed = run(withProposal, [{ op: "proposal.dismiss", id: "prop-1" }]);
  assert.equal(Object.hasOwn(dismissed, "proposals"), false);

  // Empty proposals arrays are omitted by validateTrip.
  assert.equal(Object.hasOwn(validateTrip({ ...base, proposals: [] }), "proposals"), false);

  // Rejects recursive proposal ops, empty actions, invalid timestamps, duplicate IDs, bad refs.
  assert.throws(
    () =>
      run(base, [
        {
          op: "proposal.add",
          proposal: {
            ...proposal,
            id: "prop-recursive",
            actions: [{ op: "proposal.dismiss", id: "prop-1" }],
          },
        },
      ]),
    /not allowed inside a proposal/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "proposal.add",
          proposal: { ...proposal, id: "prop-empty", actions: [] },
        },
      ]),
    /non-empty array/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "proposal.add",
          proposal: { ...proposal, id: "prop-bad-time", createdAt: "not-a-timestamp" },
        },
      ]),
    /timestamp/i,
  );
  assert.throws(
    () => run(withProposal, [{ op: "proposal.add", proposal }]),
    /Duplicate proposal ID/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "proposal.add",
          proposal: { ...proposal, id: "prop-bad-day", targetDayId: "missing-day" },
        },
      ]),
    /Unknown day/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "proposal.add",
          proposal: {
            ...proposal,
            id: "prop-bad-action",
            actions: [
              {
                op: "entry.add",
                entry: { id: "e-bad", kind: "visit", title: "Bad", dayId: "missing-day" },
              },
            ],
          },
        },
      ]),
    /Unknown day/i,
  );
  assert.throws(() => run(base, [{ op: "proposal.dismiss", id: "missing" }]), /Unknown proposal/i);
  assert.throws(
    () => validateTrip({ ...withProposal, proposals: [proposal, proposal] }),
    /Duplicate proposal ID/i,
  );
  assert.throws(
    () =>
      validateTrip({
        ...base,
        proposals: [{ ...proposal, targetDayId: "missing-day" }],
      }),
    /targetDayId/i,
  );
});

test("Bundle C: travelers, actualCostMinor, paidBy, splitMode, splitAmong, and votes validate, clear, and duplicate", () => {
  const base = run(createTrip("Group trip"), [
    { op: "trip.edit", fields: { currency: "EUR" } },
    { op: "day.add", day: { id: "d1", title: "Day 1" } },
  ]);

  // Add travelers (with whitespace trimmed) and an entry with all Bundle C fields.
  const populated = run(base, [
    {
      op: "trip.edit",
      fields: {
        travelers: [
          { id: "t-alice", name: "  Alice  " },
          { id: "t-bob", name: "Bob" },
        ],
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-hotel",
        kind: "stay",
        title: "Hotel option",
        dayId: "d1",
        costMinor: 20000,
        actualCostMinor: 18550,
        paidBy: "t-alice",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "t-alice", amountMinor: 10000 },
          { travelerId: "t-bob", amountMinor: 8550 },
        ],
        votes: { "  Alice  ": "up", Bob: "veto" },
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-free",
        kind: "visit",
        title: "Comped museum",
        dayId: "d1",
        actualCostMinor: 0,
        splitMode: "percent",
        splitAmong: [
          { travelerId: "t-alice", percent: 0 },
          { travelerId: "t-bob", percent: 100 },
        ],
      },
    },
  ]);

  assert.deepEqual(populated.travelers, [
    { id: "t-alice", name: "Alice" },
    { id: "t-bob", name: "Bob" },
  ]);
  const hotel = populated.entries.find((e) => e.id === "e-hotel")!;
  assert.equal(hotel.actualCostMinor, 18550);
  assert.equal(hotel.paidBy, "t-alice");
  assert.equal(hotel.splitMode, "exact");
  assert.deepEqual(hotel.splitAmong, [
    { travelerId: "t-alice", amountMinor: 10000 },
    { travelerId: "t-bob", amountMinor: 8550 },
  ]);
  assert.deepEqual(hotel.votes, { Alice: "up", Bob: "veto" });

  // Zero actualCostMinor and 0/100 percents are preserved.
  const free = populated.entries.find((e) => e.id === "e-free")!;
  assert.equal(free.actualCostMinor, 0);
  assert.deepEqual(free.splitAmong, [
    { travelerId: "t-alice", percent: 0 },
    { travelerId: "t-bob", percent: 100 },
  ]);

  // duplicateTrip preserves traveler IDs and deep-clones Bundle C entry fields.
  const copy = duplicateTrip(populated);
  assert.deepEqual(copy.travelers, populated.travelers);
  const copyHotel = copy.entries.find((e) => e.title === "Hotel option")!;
  assert.equal(copyHotel.actualCostMinor, 18550);
  assert.equal(copyHotel.paidBy, "t-alice");
  assert.equal(copyHotel.splitMode, "exact");
  assert.deepEqual(copyHotel.splitAmong, hotel.splitAmong);
  assert.deepEqual(copyHotel.votes, hotel.votes);
  assert.notEqual(copyHotel.splitAmong, hotel.splitAmong);
  assert.notEqual(copyHotel.votes, hotel.votes);

  // Clear optional fields using empty string / empty array / empty object / null.
  const clearedByEmpty = run(populated, [
    { op: "trip.edit", fields: { travelers: [] } },
    {
      op: "entry.edit",
      id: "e-hotel",
      fields: {
        actualCostMinor: null as never,
        paidBy: "",
        splitMode: "" as never,
        splitAmong: [],
        votes: {},
      },
    },
  ]);
  assert.equal(Object.hasOwn(clearedByEmpty, "travelers"), false);
  const clearedHotel = clearedByEmpty.entries.find((e) => e.id === "e-hotel")!;
  for (const field of ["actualCostMinor", "paidBy", "splitMode", "splitAmong", "votes"]) {
    assert.equal(Object.hasOwn(clearedHotel, field), false, `${field} should be cleared`);
  }

  // Clear travelers, splitAmong, and votes via null.
  const clearedByNull = run(populated, [
    { op: "trip.edit", fields: { travelers: null as never } },
    {
      op: "entry.edit",
      id: "e-hotel",
      fields: { splitAmong: null as never, votes: null as never },
    },
  ]);
  assert.equal(Object.hasOwn(clearedByNull, "travelers"), false);
  const nullHotel = clearedByNull.entries.find((e) => e.id === "e-hotel")!;
  assert.equal(Object.hasOwn(nullHotel, "splitAmong"), false);
  assert.equal(Object.hasOwn(nullHotel, "votes"), false);

  // Invalid inputs are rejected cleanly.
  assert.throws(
    () =>
      run(base, [
        {
          op: "trip.edit",
          fields: {
            travelers: [
              { id: "dup", name: "Alice" },
              { id: "dup", name: "Bob" },
            ],
          },
        },
      ]),
    /Duplicate traveler ID/i,
  );
  assert.throws(
    () => run(base, [{ op: "trip.edit", fields: { travelers: [{ id: "t1", name: "   " }] } }]),
    /non-empty string/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "trip.edit",
          fields: { travelers: [{ id: "t1", name: "Alice", extra: true }] as never },
        },
      ]),
    /Unknown field/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: { id: "e-bad-cost", kind: "visit", title: "Bad", actualCostMinor: -1 },
        },
      ]),
    /non-negative integer/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: { id: "e-bad-cost-float", kind: "visit", title: "Bad", actualCostMinor: 12.5 },
        },
      ]),
    /non-negative integer/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: { id: "e-bad-paid", kind: "visit", title: "Bad", paidBy: "bad id!" },
        },
      ]),
    /Invalid ID/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: { id: "e-bad-mode", kind: "visit", title: "Bad", splitMode: "even" as never },
        },
      ]),
    /equal, exact, percent/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: {
            id: "e-bad-split-dup",
            kind: "visit",
            title: "Bad",
            splitAmong: [{ travelerId: "t1" }, { travelerId: "t1" }],
          },
        },
      ]),
    /Duplicate travelerId/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: {
            id: "e-bad-pct",
            kind: "visit",
            title: "Bad",
            splitAmong: [{ travelerId: "t1", percent: 101 }],
          },
        },
      ]),
    /between 0 and 100/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: {
            id: "e-bad-vote",
            kind: "visit",
            title: "Bad",
            votes: { Alice: "maybe" as never },
          },
        },
      ]),
    /up, veto/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: {
            id: "e-blank-voter",
            kind: "visit",
            title: "Bad",
            votes: { "   ": "up" },
          },
        },
      ]),
    /non-empty strings/i,
  );
  assert.throws(
    () =>
      run(base, [
        {
          op: "entry.add",
          entry: {
            id: "e-dup-voter",
            kind: "visit",
            title: "Bad",
            votes: { Alice: "up", " Alice ": "veto" },
          },
        },
      ]),
    /Duplicate voter/i,
  );
  // Setting actualCostMinor to 0 via entry.edit works (not treated as falsy/clear).
  const editedZero = run(populated, [
    { op: "entry.edit", id: "e-hotel", fields: { actualCostMinor: 0 } },
  ]);
  assert.equal(editedZero.entries.find((e) => e.id === "e-hotel")!.actualCostMinor, 0);
});
