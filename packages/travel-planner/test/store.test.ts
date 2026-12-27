// Tests for the versioned backup codec exported from src/store.ts. A backup is
// an envelope carrying a schema version and one trip with explicit nulls for
// optional fields; decoding must validate through the model contract.

import test from "node:test";
import assert from "node:assert/strict";

import { decode, encode, openStore } from "../src/store.ts";
import { validateTrip } from "../src/model.ts";
import type { Trip } from "../src/types.ts";

const DAY_ID = "11111111-1111-4111-8111-111111111111";
const NOTE_ID = "22222222-2222-4222-8222-222222222222";
const VISIT_ID = "33333333-3333-4333-8333-333333333333";
const PLACE_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_PLACE_ID = "55555555-5555-4555-8555-555555555555";
const TRIP_ID = "66666666-6666-4666-8666-666666666666";

// Build a trip that exercises every optional field and nested relation.
function fullTrip(): Trip {
  return {
    id: TRIP_ID,
    revision: 7,
    title: "Kyoto ☔ if it rains",
    currency: "JPY",
    startDate: "2027-04-01",
    source: "https://example.test/notes",
    days: [
      {
        id: DAY_ID,
        title: "Tuesday",
        date: "2027-04-02",
        note: "Museum first",
      },
    ],
    entries: [
      {
        id: NOTE_ID,
        kind: "note",
        title: "Kyoto if it rains",
        dayId: DAY_ID,
      },
      {
        id: VISIT_ID,
        kind: "visit",
        title: "禾目美術館",
        note: "Reservation under Sam",
        dayId: DAY_ID,
        parentId: NOTE_ID,
        placeId: PLACE_ID,
        toPlaceId: OTHER_PLACE_ID,
        mode: "train",
        date: "2027-04-02",
        time: "09:30",
        zone: "Asia/Tokyo",
        endDate: "2027-04-02",
        endTime: "11:00",
        endZone: "Asia/Tokyo",
        number: "No. 12",
        booked: true,
        done: false,
        costMinor: 1234,
        source: "https://example.test/visit",
      },
    ],
    places: [
      {
        id: PLACE_ID,
        name: "Museum",
        address: "1 Chome, Kyoto",
        lat: 35.0116,
        lon: 135.7681,
      },
      { id: OTHER_PLACE_ID, name: "Cafe" },
    ],
  };
}

// A saved backup keeps its version separate from the trip revision and
// round-trips through validation.
test("backup round-trips a complete trip with every optional field", () => {
  const trip = fullTrip();
  const json = encode(trip);
  const raw = JSON.parse(json) as {
    version: number;
    trip: Record<string, unknown>;
  };

  assert.equal(raw.version, 1);
  assert.equal(raw.trip.revision, 7);
  const decoded = decode(json);

  assert.deepEqual(decoded, validateTrip(trip));
  assert.equal(decoded.title, "Kyoto ☔ if it rains");
  assert.equal(decoded.entries[1].note, "Reservation under Sam");
  assert.equal(decoded.entries[1].time, "09:30");
  assert.equal(decoded.entries[1].costMinor, 1234);
  assert.equal(decoded.places[0].lat, 35.0116);
});

// Newer optional fields are explicit nulls on the wire and round-trip when set.
test("backup preserves newer optional fields and nulls them when absent", () => {
  const trip: Trip = {
    id: TRIP_ID,
    revision: 2,
    title: "Kyoto in spring",
    currency: "JPY",
    window: "Late March · ~5 days",
    days: [
      {
        id: DAY_ID,
        title: "Rainy day ideas",
        kind: "bucket",
        flex: "1–2 days",
      },
    ],
    entries: [
      {
        id: NOTE_ID,
        kind: "group",
        title: "Hotel options",
        dayId: DAY_ID,
        activeOptionId: VISIT_ID,
        durationMin: 90,
        softTime: "afternoon",
      },
      {
        id: VISIT_ID,
        kind: "stay",
        title: "Machiya townhouse",
        dayId: DAY_ID,
      },
    ],
    places: [],
  };
  const raw = JSON.parse(encode(trip)) as {
    trip: {
      window: unknown;
      days: Array<Record<string, unknown>>;
      entries: Array<Record<string, unknown>>;
    };
  };

  assert.equal(raw.trip.window, "Late March · ~5 days");
  assert.equal(raw.trip.days[0].kind, "bucket");
  assert.equal(raw.trip.days[0].flex, "1–2 days");
  assert.equal(raw.trip.entries[0].activeOptionId, VISIT_ID);
  assert.equal(raw.trip.entries[0].durationMin, 90);
  assert.equal(raw.trip.entries[0].softTime, "afternoon");
  assert.deepEqual(decode(encode(trip)), validateTrip(trip));

  const plain: Trip = {
    id: TRIP_ID,
    revision: 1,
    title: "Plain",
    currency: "EUR",
    days: [{ id: DAY_ID, title: "Day" }],
    entries: [{ id: NOTE_ID, kind: "note", title: "Idea", dayId: DAY_ID }],
    places: [],
  };
  const plainRaw = JSON.parse(encode(plain)) as {
    trip: {
      window: unknown;
      days: Array<Record<string, unknown>>;
      entries: Array<Record<string, unknown>>;
    };
  };
  assert.equal(plainRaw.trip.window, null);
  assert.equal(plainRaw.trip.days[0].kind, null);
  assert.equal(plainRaw.trip.days[0].flex, null);
  assert.equal(plainRaw.trip.entries[0].activeOptionId, null);
  assert.equal(plainRaw.trip.entries[0].durationMin, null);
  assert.equal(plainRaw.trip.entries[0].softTime, null);
});

// Optional fields are explicit nulls on the wire and become undefined inside
// the model again after decoding.
test("backup writes nulls for optional fields and decodes notebook entries", () => {
  const trip: Trip = {
    id: TRIP_ID,
    revision: 1,
    title: "Untitled",
    currency: "EUR",
    days: [],
    entries: [{ id: NOTE_ID, kind: "note", title: "Rainy day idea" }],
    places: [],
  };
  const raw = JSON.parse(encode(trip)) as {
    version: number;
    trip: {
      startDate: unknown;
      source: unknown;
      fxRates: unknown;
      entries: Record<string, unknown>[];
    };
  };

  assert.equal(raw.version, 1);
  assert.equal(raw.trip.startDate, null);
  assert.equal(raw.trip.source, null);
  assert.equal(raw.trip.fxRates, null);
  const wireEntry = raw.trip.entries[0];
  for (const key of [
    "note",
    "dayId",
    "parentId",
    "placeId",
    "toPlaceId",
    "mode",
    "date",
    "time",
    "zone",
    "endDate",
    "endTime",
    "endZone",
    "number",
    "booked",
    "done",
    "isIdea",
    "costMinor",
    "source",
    "costCurrency",
    "fxRateFixed",
  ]) {
    assert.equal(wireEntry[key], null, `${key} should be null on the wire`);
  }

  const decoded = decode(encode(trip));
  assert.deepEqual(decoded, validateTrip(trip));
  assert.equal(decoded.entries[0].dayId, undefined);
  assert.equal(decoded.entries[0].parentId, undefined);
  assert.equal(decoded.startDate, undefined);
});

test("backup round-trips pending proposals and nulls them when absent", () => {
  const proposalId = "77777777-7777-4777-8777-777777777777";
  const suggestedPlaceId = "88888888-8888-4888-8888-888888888888";
  const trip: Trip = {
    id: TRIP_ID,
    revision: 4,
    title: "Osaka weekend",
    currency: "JPY",
    days: [{ id: DAY_ID, title: "Day 1" }],
    entries: [],
    places: [],
    proposals: [
      {
        id: proposalId,
        authorLabel: "Claude",
        title: "Add Dotonbori evening walk",
        rationale: "Great street food right by Namba.",
        targetDayId: DAY_ID,
        createdAt: "2027-04-01T10:00:00.000Z",
        actions: [
          {
            op: "place.add",
            place: {
              id: suggestedPlaceId,
              name: "Dotonbori",
              lat: 34.6687,
              lon: 135.5013,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: VISIT_ID,
              kind: "visit",
              title: "Dotonbori walk",
              dayId: DAY_ID,
              placeId: suggestedPlaceId,
            },
          },
        ],
      },
    ],
  };

  const encoded = encode(trip);
  const raw = JSON.parse(encoded) as { trip: { proposals: unknown } };
  assert.ok(Array.isArray(raw.trip.proposals));
  const decoded = decode(encoded);
  assert.deepEqual(decoded, validateTrip(trip));
  assert.deepEqual(decoded.proposals, trip.proposals);

  const withoutProposals: Trip = { ...trip };
  delete withoutProposals.proposals;
  const rawEmpty = JSON.parse(encode(withoutProposals)) as { trip: { proposals: unknown } };
  assert.equal(rawEmpty.trip.proposals, null);
  assert.equal(decode(encode(withoutProposals)).proposals, undefined);
});

// Decoding rejects unreadable JSON, other envelope shapes, missing versions
// and versions the codec does not know.
test("backup rejects malformed, unversioned and future envelopes", () => {
  const trip = fullTrip();

  assert.throws(() => decode("{not json"), /JSON|parse/i);
  assert.throws(() => decode("null"));
  assert.throws(() => decode("[]"));
  assert.throws(() => decode(JSON.stringify({ trip })));
  assert.throws(() => decode(JSON.stringify({ version: 2, trip })));
  assert.throws(() => decode(JSON.stringify({ version: "1", trip })));
  assert.throws(() => decode(JSON.stringify({ version: 1 })));
  assert.throws(() => decode(JSON.stringify({ version: 1, trip: null })));
});

// FX rates, per-entry currency conversion and cycle legs are newer optional
// fields; encoding writes them verbatim and decoding restores them losslessly.
test("backup round-trips FX rates, cost currency, fixed rates and cycle legs", () => {
  const trip: Trip = {
    id: TRIP_ID,
    revision: 3,
    title: "Cycling around Lake Biwa",
    currency: "USD",
    startDate: "2027-05-01",
    fxRates: {
      JPY: {
        rate: 0.0067,
        source: "live",
        updatedAt: "2027-04-30T18:00:00.000Z",
      },
      EUR: {
        rate: 1.09,
        source: "manual",
        updatedAt: "2027-04-29T09:15:00.000Z",
      },
    },
    days: [{ id: DAY_ID, title: "Ride day", date: "2027-05-02" }],
    entries: [
      {
        id: NOTE_ID,
        kind: "note",
        title: "Luggage plan",
        dayId: DAY_ID,
      },
      {
        id: VISIT_ID,
        kind: "leg",
        title: "Ride to Hikone",
        dayId: DAY_ID,
        parentId: NOTE_ID,
        mode: "cycle",
        costMinor: 1800,
        costCurrency: "JPY",
        fxRateFixed: 0.0067,
      },
    ],
    places: [],
  };

  const raw = JSON.parse(encode(trip)) as {
    version: number;
    trip: {
      fxRates: unknown;
      entries: Array<Record<string, unknown>>;
    };
  };
  assert.equal(raw.version, 1);
  assert.deepEqual(raw.trip.fxRates, trip.fxRates);
  assert.equal(raw.trip.entries[1].mode, "cycle");
  assert.equal(raw.trip.entries[1].costCurrency, "JPY");
  assert.equal(raw.trip.entries[1].fxRateFixed, 0.0067);

  const decoded = decode(encode(trip));
  assert.deepEqual(decoded, validateTrip(trip));
  assert.deepEqual(decoded.fxRates, trip.fxRates);
  assert.equal(decoded.entries[1].mode, "cycle");
  assert.equal(decoded.entries[1].costCurrency, "JPY");
  assert.equal(decoded.entries[1].fxRateFixed, 0.0067);
});

// Existing v1 backups never wrote FX fields, so decoding them must still work
// and expose the new optional properties as undefined.
test("backup decodes legacy v1 JSON that omits FX fields", () => {
  const legacy = {
    version: 1,
    trip: {
      id: TRIP_ID,
      revision: 1,
      title: "Legacy backup",
      currency: "EUR",
      days: [],
      entries: [{ id: NOTE_ID, kind: "note", title: "Old note" }],
      places: [],
    },
  };

  const decoded = decode(JSON.stringify(legacy));
  assert.equal(decoded.fxRates, undefined);
  assert.equal(decoded.entries[0].costCurrency, undefined);
  assert.equal(decoded.entries[0].fxRateFixed, undefined);
});

// Encoding and decoding both rely on validateTrip instead of accepting an
// incomplete trip.
test("backup rejects trips that fail model validation", () => {
  const malformed = {
    id: TRIP_ID,
    revision: 1,
    title: "Broken",
    currency: "EUR",
  };

  assert.throws(() =>
    encode({
      ...malformed,
      days: "not a list",
      entries: [],
      places: [],
    } as unknown as Trip),
  );
  assert.throws(() => decode(JSON.stringify({ version: 1, trip: malformed })));
});

// isIdea is written as a nullable boolean and older backups that omit it decode
// to undefined while true values round-trip.
test("backup round-trips isIdea and treats omitted values as planned", () => {
  const trip: Trip = {
    id: TRIP_ID,
    revision: 2,
    title: "Idea status",
    currency: "EUR",
    days: [{ id: DAY_ID, title: "Day" }],
    entries: [
      {
        id: NOTE_ID,
        kind: "visit",
        title: "Maybe",
        dayId: DAY_ID,
        isIdea: true,
      },
      { id: VISIT_ID, kind: "visit", title: "Planned", dayId: DAY_ID },
    ],
    places: [],
  };
  const raw = JSON.parse(encode(trip)) as {
    trip: { entries: Array<Record<string, unknown>> };
  };
  assert.equal(raw.trip.entries[0].isIdea, true);
  assert.equal(raw.trip.entries[1].isIdea, null);
  assert.deepEqual(decode(encode(trip)), validateTrip(trip));

  const legacy = {
    version: 1,
    trip: {
      id: TRIP_ID,
      revision: 1,
      title: "Legacy without idea status",
      currency: "EUR",
      days: [{ id: DAY_ID, title: "Day" }],
      entries: [{ id: NOTE_ID, kind: "visit", title: "Old visit", dayId: DAY_ID }],
      places: [],
    },
  };
  const decoded = decode(JSON.stringify(legacy));
  assert.equal(decoded.entries[0].isIdea, undefined);
  assert.equal(Object.hasOwn(decoded.entries[0], "isIdea"), false);
});

// openStore() works without BroadcastChannel and list() skips corrupt records instead of failing.
test("openStore tolerates missing BroadcastChannel and skips corrupt records in list()", async () => {
  const valid = validateTrip(fullTrip());
  const corrupt = { id: "corrupt-id", broken: true };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    onversionchange: null as (() => void) | null,
    close: () => undefined,
    transaction: () => {
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort: () => {
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore: () => ({
          getAll: () => {
            const req = {
              result: [valid, corrupt],
              onsuccess: null as (() => void) | null,
            };
            queueMicrotask(() => {
              req.onsuccess?.();
              tx.oncomplete?.();
            });
            return req;
          },
        }),
      };
      return tx;
    },
  };

  const originalIndexedDb = globalThis.indexedDB;
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  const originalWarn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const req = {
          result: fakeDb,
          error: null,
          onupgradeneeded: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", {
    configurable: true,
    value: undefined,
  });

  try {
    const store = await openStore();
    const trips = await store.list();
    assert.equal(trips.length, 1);
    assert.equal(trips[0].id, valid.id);
    assert.equal(warnings.length, 1);
  } finally {
    console.warn = originalWarn;
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: originalIndexedDb,
    });
    Object.defineProperty(globalThis, "BroadcastChannel", {
      configurable: true,
      value: originalBroadcastChannel,
    });
  }
});

// deleteGraph() and remove() both clean up graph:<tripId> so deleted trips never leak undo graphs.
test("IndexedDbStore deleteGraph and remove delete graph:<tripId> records", async () => {
  const trip = validateTrip(fullTrip());
  const deletedKeys: Array<{ storeName: string; key: unknown }> = [];
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    onversionchange: null as (() => void) | null,
    close: () => undefined,
    transaction: (storeNames: string | string[]) => {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx = {
        error: null as Error | null,
        oncomplete: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onabort: null as (() => void) | null,
        abort: () => {
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore: (storeName: string) => {
          assert.ok(names.includes(storeName), `unexpected store ${storeName}`);
          return {
            get: () => {
              const req = {
                result: trip,
                onsuccess: null as (() => void) | null,
              };
              queueMicrotask(() => {
                req.onsuccess?.();
                tx.oncomplete?.();
              });
              return req;
            },
            delete: (key: unknown) => {
              deletedKeys.push({ storeName, key });
              if (names.length === 1) {
                queueMicrotask(() => tx.oncomplete?.());
              }
            },
          };
        },
      };
      return tx;
    },
  };

  const originalIndexedDb = globalThis.indexedDB;
  const originalBroadcastChannel = globalThis.BroadcastChannel;
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {
      open: () => {
        const req = {
          result: fakeDb,
          error: null,
          onupgradeneeded: null as (() => void) | null,
          onerror: null as (() => void) | null,
          onblocked: null as (() => void) | null,
          onsuccess: null as (() => void) | null,
        };
        queueMicrotask(() => req.onsuccess?.());
        return req;
      },
    },
  });
  Object.defineProperty(globalThis, "BroadcastChannel", {
    configurable: true,
    value: undefined,
  });

  try {
    const store = await openStore();
    assert.equal(typeof store.deleteGraph, "function");
    await store.deleteGraph!(trip.id);
    assert.deepEqual(deletedKeys, [{ storeName: "undo", key: `graph:${trip.id}` }]);

    deletedKeys.length = 0;
    await store.remove(trip.id, trip.revision);
    assert.deepEqual(deletedKeys, [
      { storeName: "trips", key: trip.id },
      { storeName: "undo", key: trip.id },
      { storeName: "undo", key: `graph:${trip.id}` },
    ]);
  } finally {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: originalIndexedDb,
    });
    Object.defineProperty(globalThis, "BroadcastChannel", {
      configurable: true,
      value: originalBroadcastChannel,
    });
  }
});

test("backup round-trips Bundle C fields, nulls them when absent, and decodes legacy v1 backups", () => {
  const trip: Trip = {
    id: TRIP_ID,
    revision: 3,
    title: "Group trip",
    currency: "EUR",
    travelers: [
      { id: "t-alice", name: "Alice" },
      { id: "t-bob", name: "Bob" },
    ],
    days: [{ id: DAY_ID, title: "Day 1" }],
    entries: [
      {
        id: VISIT_ID,
        kind: "stay",
        title: "Ryokan",
        dayId: DAY_ID,
        actualCostMinor: 0,
        paidBy: "t-alice",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "t-alice", amountMinor: 0 },
          { travelerId: "t-bob", amountMinor: 0 },
        ],
        votes: { Alice: "up", Bob: "veto" },
      },
    ],
    places: [],
  };

  const encoded = encode(trip);
  const wire = JSON.parse(encoded) as {
    trip: { travelers: unknown; entries: Array<Record<string, unknown>> };
  };
  assert.deepEqual(wire.trip.travelers, trip.travelers);
  assert.equal(wire.trip.entries[0].actualCostMinor, 0);
  assert.equal(wire.trip.entries[0].paidBy, "t-alice");
  assert.equal(wire.trip.entries[0].splitMode, "exact");
  assert.deepEqual(wire.trip.entries[0].splitAmong, trip.entries[0].splitAmong);
  assert.deepEqual(wire.trip.entries[0].votes, trip.entries[0].votes);
  assert.deepEqual(decode(encoded), validateTrip(trip));

  // Absent Bundle C fields encode as explicit nulls and decode as omitted.
  const minimal: Trip = {
    id: TRIP_ID,
    revision: 1,
    title: "Minimal",
    currency: "EUR",
    days: [],
    entries: [{ id: NOTE_ID, kind: "note", title: "Idea" }],
    places: [],
  };
  const minimalWire = JSON.parse(encode(minimal)) as {
    trip: { travelers: unknown; entries: Array<Record<string, unknown>> };
  };
  assert.equal(minimalWire.trip.travelers, null);
  for (const key of ["actualCostMinor", "paidBy", "splitMode", "splitAmong", "votes"]) {
    assert.equal(minimalWire.trip.entries[0][key], null, `${key} should be null on the wire`);
  }
  const decodedMinimal = decode(encode(minimal));
  assert.equal(Object.hasOwn(decodedMinimal, "travelers"), false);
  for (const key of ["actualCostMinor", "paidBy", "splitMode", "splitAmong", "votes"]) {
    assert.equal(Object.hasOwn(decodedMinimal.entries[0], key), false);
  }

  // Legacy v1 backup omitting Bundle C fields entirely still decodes cleanly.
  const legacyJson = JSON.stringify({
    version: 1,
    trip: {
      id: TRIP_ID,
      revision: 1,
      title: "Legacy",
      currency: "EUR",
      startDate: null,
      source: null,
      days: [],
      entries: [{ id: NOTE_ID, kind: "note", title: "Old note" }],
      places: [],
    },
  });
  const decodedLegacy = decode(legacyJson);
  assert.equal(decodedLegacy.title, "Legacy");
  assert.equal(Object.hasOwn(decodedLegacy, "travelers"), false);
  assert.equal(Object.hasOwn(decodedLegacy.entries[0], "votes"), false);
});
