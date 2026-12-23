import assert from "node:assert/strict";
import test from "node:test";
import { createTrip, propose } from "../src/model.ts";
import { savePlaceActions } from "../src/savePlace.ts";
import type { Batch, Day, Trip } from "../src/types.ts";

// Applies save actions through propose so the model validates every generated action.
function applySave(
  trip: Trip,
  actions: ReturnType<typeof savePlaceActions>,
): Trip {
  const batch: Batch = { tripId: trip.id, revision: trip.revision, actions };
  return propose(trip, batch);
}

// Builds a trip with one day and a known place to exercise reuse and address preservation.
function sampleTrip(): Trip {
  const trip = createTrip("Paris");
  return propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [
      { op: "day.add", day: { id: "day-paris", title: "Paris" } },
      {
        op: "place.add",
        place: {
          id: "place-louvre",
          name: "Louvre",
          address: "Rue de Rivoli",
          lat: 48.8606,
          lon: 2.3376,
        },
      },
      {
        op: "place.add",
        place: {
          id: "place-cafe",
          name: "Cafe",
          lat: 48.8584,
          lon: 2.2945,
        },
      },
    ],
  });
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Saving a new place creates a place and a visit on the requested day with fresh UUIDs.
test("savePlaceActions adds a new place and visit to the chosen day", () => {
  const trip = sampleTrip();
  const actions = savePlaceActions(trip, {
    lat: 48.8584,
    lon: 2.2945,
    name: "Eiffel Tower",
    address: "Champ de Mars",
    dayId: "day-paris",
  });
  assert.deepEqual(
    actions.map((action) => action.op),
    ["place.add", "entry.add"],
  );
  const next = applySave(trip, actions);
  const place = next.places.find(
    (candidate) => candidate.name === "Eiffel Tower",
  );
  const entry = next.entries.find(
    (candidate) => candidate.title === "Eiffel Tower",
  );
  assert.ok(place);
  assert.ok(entry);
  assert.equal(place.address, "Champ de Mars");
  assert.equal(place.lat, 48.8584);
  assert.equal(place.lon, 2.2945);
  assert.match(place.id, UUID_PATTERN);
  assert.match(entry.id, UUID_PATTERN);
  assert.notEqual(place.id, entry.id);
  assert.equal(entry.kind, "visit");
  assert.equal(entry.dayId, "day-paris");
  assert.equal(entry.placeId, place.id);
  assert.equal(trip.places.length, 2);
  assert.equal(trip.entries.length, 0);
});

// An empty dayId saves the visit to the notebook, where dayId is absent.
test("savePlaceActions saves to the notebook when dayId is empty", () => {
  const trip = sampleTrip();
  const next = applySave(
    trip,
    savePlaceActions(trip, {
      lat: 48.85,
      lon: 2.35,
      name: "Notebook idea",
      address: "",
      dayId: "",
    }),
  );
  const entry = next.entries.find(
    (candidate) => candidate.title === "Notebook idea",
  );
  assert.ok(entry);
  assert.equal(entry.dayId, undefined);
  assert.equal(Object.hasOwn(entry, "dayId"), false);
  const place = next.places.find((candidate) => candidate.id === entry.placeId);
  assert.ok(place);
  assert.equal(place.address, undefined);
  assert.equal(Object.hasOwn(place, "address"), false);
});

// Matching coordinates and name reuse the place while each save adds a repeat visit.
test("savePlaceActions reuses an identical place and allows repeat visits", () => {
  const trip = sampleTrip();
  const input = {
    lat: 48.8606,
    lon: 2.3376,
    name: "Louvre",
    address: "Different address text",
    dayId: "day-paris",
  };
  const firstActions = savePlaceActions(trip, input);
  assert.equal(
    firstActions.some((action) => action.op === "place.add"),
    false,
  );
  assert.equal(
    firstActions.some((action) => action.op === "place.edit"),
    false,
  );
  const first = applySave(trip, firstActions);
  assert.equal(first.places.length, trip.places.length);
  assert.equal(
    first.places.find((place) => place.id === "place-louvre")?.address,
    "Rue de Rivoli",
  );
  const firstEntry = first.entries.at(-1);
  assert.ok(firstEntry);
  assert.equal(firstEntry.placeId, "place-louvre");
  assert.match(firstEntry.id, UUID_PATTERN);

  const secondActions = savePlaceActions(first, input);
  const second = applySave(first, secondActions);
  assert.equal(second.places.length, first.places.length);
  assert.equal(second.entries.length, 2);
  const secondEntry = second.entries.at(-1);
  assert.ok(secondEntry);
  assert.equal(secondEntry.placeId, "place-louvre");
  assert.notEqual(secondEntry.id, firstEntry.id);
});

// Reusing a place without an address adds the supplied address without overwriting known ones.
test("savePlaceActions fills a missing address on a reused place but preserves known ones", () => {
  const trip = sampleTrip();
  const filled = applySave(
    trip,
    savePlaceActions(trip, {
      lat: 48.8584,
      lon: 2.2945,
      name: "Cafe",
      address: "1 Quai",
      dayId: "",
    }),
  );
  assert.equal(
    filled.places.find((place) => place.id === "place-cafe")?.address,
    "1 Quai",
  );
  assert.equal(filled.places.length, trip.places.length);

  const preserved = applySave(
    filled,
    savePlaceActions(filled, {
      lat: 48.8584,
      lon: 2.2945,
      name: "Cafe",
      address: "",
      dayId: "day-paris",
    }),
  );
  assert.equal(
    preserved.places.find((place) => place.id === "place-cafe")?.address,
    "1 Quai",
  );
});

// Places only match when both coordinates and name are identical.
test("savePlaceActions creates a new place for different coordinates or names", () => {
  const trip = sampleTrip();
  const differentCoords = applySave(
    trip,
    savePlaceActions(trip, {
      lat: 48.8607,
      lon: 2.3376,
      name: "Louvre",
      address: "",
      dayId: "day-paris",
    }),
  );
  assert.equal(differentCoords.places.length, trip.places.length + 1);

  const differentName = applySave(
    trip,
    savePlaceActions(trip, {
      lat: 48.8606,
      lon: 2.3376,
      name: "Louvre Pyramid",
      address: "",
      dayId: "day-paris",
    }),
  );
  assert.equal(differentName.places.length, trip.places.length + 1);
});

// A non-empty dayId that no longer exists is rejected as stale before any actions return.
test("savePlaceActions rejects a missing day as stale", () => {
  const trip = sampleTrip();
  assert.throws(
    () =>
      savePlaceActions(trip, {
        lat: 48.85,
        lon: 2.35,
        name: "Late cafe",
        address: "",
        dayId: "deleted-day",
      }),
    /stale/i,
  );
  assert.throws(
    () =>
      savePlaceActions(trip, {
        lat: 48.85,
        lon: 2.35,
        name: "Late cafe",
        address: "",
        dayId: "deleted-day",
      }),
    /day/i,
  );
});

// Adding a saved Notebook idea to a day moves that idea instead of cloning it.
test("savePlaceActions schedules an existing unscheduled visit", () => {
  const trip = sampleTrip();
  const input = {
    lat: 48.8584,
    lon: 2.2945,
    name: "Cafe",
    address: "",
    dayId: "",
  };
  const saved = applySave(trip, savePlaceActions(trip, input));
  const entry = saved.entries[0];
  assert.ok(entry);
  const moved = applySave(
    saved,
    savePlaceActions(saved, { ...input, dayId: "day-paris" }),
  );
  assert.equal(moved.entries.length, 1);
  assert.equal(moved.entries[0]?.id, entry.id);
  assert.equal(moved.entries[0]?.dayId, "day-paris");
  assert.equal(moved.entries[0]?.placeId, entry.placeId);
});

// Scheduling an unscheduled note on a normal day moves it and promotes it to a visit.
test("savePlaceActions moves and promotes an unscheduled note onto a normal day", () => {
  const trip = sampleTrip();
  const withNote = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [
      {
        op: "entry.add",
        entry: {
          id: "louvre-note",
          kind: "note",
          title: "Louvre idea",
          placeId: "place-louvre",
        },
      },
    ],
  });
  const input = {
    lat: 48.8606,
    lon: 2.3376,
    name: "Louvre",
    address: "",
    dayId: "day-paris",
  };
  const actions = savePlaceActions(withNote, input);
  assert.deepEqual(
    actions.map((action) => action.op),
    ["entry.move", "entry.edit"],
  );
  assert.deepEqual(actions[0], {
    op: "entry.move",
    id: "louvre-note",
    dayId: "day-paris",
  });
  assert.deepEqual(actions[1], {
    op: "entry.edit",
    id: "louvre-note",
    fields: { kind: "visit" },
  });
  const next = applySave(withNote, actions);
  assert.equal(next.entries.length, 1);
  assert.equal(next.entries[0]?.id, "louvre-note");
  assert.equal(next.entries[0]?.kind, "visit");
  assert.equal(next.entries[0]?.dayId, "day-paris");
});

// Bucket days accept moves and new saves without promoting an unscheduled note.
test("savePlaceActions targets a bucket day without promoting a note", () => {
  const trip = sampleTrip();
  const bucket = { id: "bucket-rain", title: "Kyoto if it rains" } as Day & {
    kind?: string;
  };
  bucket.kind = "bucket";
  const withBucket: Trip = {
    ...trip,
    days: [...trip.days, bucket],
    entries: [
      ...trip.entries,
      {
        id: "louvre-note",
        kind: "note",
        title: "Louvre idea",
        placeId: "place-louvre",
      },
    ],
  };
  const moved = savePlaceActions(withBucket, {
    lat: 48.8606,
    lon: 2.3376,
    name: "Louvre",
    address: "",
    dayId: "bucket-rain",
  });
  assert.deepEqual(moved, [
    { op: "entry.move", id: "louvre-note", dayId: "bucket-rain" },
  ]);

  const added = savePlaceActions(withBucket, {
    lat: 48.8584,
    lon: 2.2945,
    name: "Cafe bucket idea",
    address: "",
    dayId: "bucket-rain",
  });
  assert.equal(
    added.some((action) => action.op === "entry.add"),
    true,
  );
  const addAction = added.find((action) => action.op === "entry.add");
  assert.ok(addAction && addAction.op === "entry.add");
  assert.equal(addAction.entry.dayId, "bucket-rain");
  assert.equal(addAction.entry.kind, "visit");
});
