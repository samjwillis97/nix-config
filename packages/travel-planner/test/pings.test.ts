import assert from "node:assert/strict";
import test from "node:test";
import { describeChanges } from "../src/changes.ts";
import { createTrip, duplicateTrip, propose, validateTrip } from "../src/model.ts";
import { decode, encode } from "../src/store.ts";
import { applyPatch, diffTrips, isEmptyPatch, type TripPatch } from "../src/tripPatch.ts";
import type { MapPing, Trip } from "../src/types.ts";

function makePing(overrides: Partial<MapPing> = {}): MapPing {
  return {
    id: "ping-1",
    title: "Canal bakery",
    desc: "Worth detouring for morning croissants?",
    lat: 48.8705,
    lon: 2.3652,
    author: "Sam",
    createdAt: "2026-04-01T09:00:00.000Z",
    comments: [],
    ...overrides,
  };
}

function makeTrip(): Trip {
  return createTrip("Paris spring");
}

test("ping.add, ping.edit, ping.comment, ping.delete mutate and validate cleanly", () => {
  let trip = makeTrip();
  assert.equal(trip.pings, undefined);

  trip = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [{ op: "ping.add", ping: makePing() }],
  });
  assert.equal(trip.pings?.length, 1);
  assert.equal(trip.pings?.[0]?.title, "Canal bakery");
  assert.equal(trip.pings?.[0]?.comments.length, 0);

  trip = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [
      {
        op: "ping.edit",
        id: "ping-1",
        patch: { title: "Canal Saint-Martin bakery", desc: "" },
      },
      {
        op: "ping.comment",
        id: "ping-1",
        comment: {
          id: "cmt-1",
          author: "Maya",
          text: "Pistachio escargot!",
          createdAt: "2026-04-01T09:15:00.000Z",
        },
      },
    ],
  });
  assert.equal(trip.pings?.[0]?.title, "Canal Saint-Martin bakery");
  assert.equal(trip.pings?.[0]?.desc, undefined);
  assert.equal(trip.pings?.[0]?.comments.length, 1);
  assert.equal(trip.pings?.[0]?.comments[0]?.text, "Pistachio escargot!");

  trip = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [{ op: "ping.delete", id: "ping-1" }],
  });
  assert.equal(trip.pings, undefined);
});

test("ping validation rejects bad coordinates, duplicates, and dangling elevatedEntryId", () => {
  const trip = makeTrip();

  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "ping.add", ping: makePing({ lat: 99 }) }],
      }),
    /coordinate/,
  );

  assert.throws(
    () =>
      propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "ping.add", ping: makePing({ title: "   " }) }],
      }),
    /title/,
  );

  const withPing = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [{ op: "ping.add", ping: makePing() }],
  });

  assert.throws(
    () =>
      propose(withPing, {
        tripId: withPing.id,
        revision: withPing.revision,
        actions: [{ op: "ping.add", ping: makePing() }],
      }),
    /Duplicate ping ID/,
  );

  assert.throws(
    () =>
      propose(withPing, {
        tripId: withPing.id,
        revision: withPing.revision,
        actions: [
          {
            op: "ping.edit",
            id: "ping-1",
            patch: { elevatedEntryId: "missing-entry" },
          },
        ],
      }),
    /Unknown entry/,
  );
});

test("atomic Elevate to Idea batch creates place + idea entry + elevatedEntryId and clears on entry delete", () => {
  const trip0 = makeTrip();
  const withPing = propose(trip0, {
    tripId: trip0.id,
    revision: trip0.revision,
    actions: [
      {
        op: "ping.add",
        ping: makePing({
          comments: [
            {
              id: "cmt-1",
              author: "Maya",
              text: "Pistachio escargot!",
              createdAt: "2026-04-01T09:15:00.000Z",
            },
          ],
        }),
      },
    ],
  });

  const elevated = propose(withPing, {
    tripId: withPing.id,
    revision: withPing.revision,
    actions: [
      {
        op: "place.add",
        place: { id: "plc-1", name: "Canal bakery", lat: 48.8705, lon: 2.3652 },
      },
      {
        op: "entry.add",
        entry: {
          id: "idea-1",
          kind: "visit",
          title: "Canal bakery",
          note: "Worth detouring for morning croissants?",
          placeId: "plc-1",
          isIdea: true,
        },
      },
      {
        op: "ping.edit",
        id: "ping-1",
        patch: { elevatedEntryId: "idea-1" },
      },
    ],
  });

  assert.equal(elevated.places.length, 1);
  assert.equal(elevated.entries.length, 1);
  assert.equal(elevated.entries[0]?.isIdea, true);
  assert.equal(elevated.pings?.[0]?.elevatedEntryId, "idea-1");

  const changes = describeChanges(withPing, elevated);
  assert.ok(changes.some((item) => item.summary.includes("Elevate ping")));

  const duplicated = duplicateTrip(elevated);
  assert.equal(duplicated.pings?.length, 1);
  assert.notEqual(duplicated.pings?.[0]?.id, "ping-1");
  assert.notEqual(duplicated.pings?.[0]?.comments[0]?.id, "cmt-1");
  assert.equal(duplicated.pings?.[0]?.elevatedEntryId, duplicated.entries[0]?.id);
  assert.doesNotThrow(() => validateTrip(duplicated));

  const afterDelete = propose(elevated, {
    tripId: elevated.id,
    revision: elevated.revision,
    actions: [{ op: "entry.delete", id: "idea-1" }],
  });
  assert.equal(afterDelete.pings?.[0]?.elevatedEntryId, undefined);
});

test("tripPatch repairs dangling elevatedEntryId when an entry is concurrently deleted", () => {
  const trip0 = makeTrip();
  const withPing = propose(trip0, {
    tripId: trip0.id,
    revision: trip0.revision,
    actions: [{ op: "ping.add", ping: makePing() }],
  });
  const elevated = propose(withPing, {
    tripId: withPing.id,
    revision: withPing.revision,
    actions: [
      {
        op: "entry.add",
        entry: { id: "idea-1", kind: "visit", title: "Canal bakery", isIdea: true },
      },
      { op: "ping.edit", id: "ping-1", patch: { elevatedEntryId: "idea-1" } },
    ],
  });
  const deleted = propose(elevated, {
    tripId: elevated.id,
    revision: elevated.revision,
    actions: [{ op: "entry.delete", id: "idea-1" }],
  });
  const patch = diffTrips(elevated, deleted);
  const patched = applyPatch(elevated, patch);
  assert.equal(patched.pings?.[0]?.elevatedEntryId, undefined);
});

test("store encode/decode round-trips pings and stays compatible with legacy backups", () => {
  const trip0 = makeTrip();
  const withPing = propose(trip0, {
    tripId: trip0.id,
    revision: trip0.revision,
    actions: [
      {
        op: "ping.add",
        ping: makePing({
          comments: [
            {
              id: "cmt-1",
              author: "Maya",
              text: "Pistachio escargot!",
              createdAt: "2026-04-01T09:15:00.000Z",
            },
          ],
        }),
      },
    ],
  });

  const encoded = encode(withPing);
  const decoded = decode(encoded);
  assert.deepEqual(decoded.pings, withPing.pings);

  // Legacy backup omitting pings altogether.
  const parsed = JSON.parse(encoded) as { version: number; trip: Record<string, unknown> };
  delete parsed.trip.pings;
  const legacyDecoded = decode(JSON.stringify(parsed));
  assert.equal(legacyDecoded.pings, undefined);

  // Explicit null pings on wire normalizes cleanly to undefined.
  parsed.trip.pings = null;
  const nullDecoded = decode(JSON.stringify(parsed));
  assert.equal(nullDecoded.pings, undefined);

  // tripPatch concurrent comment merge + legacy patch without pings.
  const alice = propose(withPing, {
    tripId: withPing.id,
    revision: withPing.revision,
    actions: [
      {
        op: "ping.comment",
        id: "ping-1",
        comment: {
          id: "cmt-a",
          author: "Alice",
          text: "Open from 7am!",
          createdAt: "2026-04-01T09:20:00.000Z",
        },
      },
    ],
  });
  const bob = propose(withPing, {
    tripId: withPing.id,
    revision: withPing.revision,
    actions: [
      {
        op: "ping.comment",
        id: "ping-1",
        comment: {
          id: "cmt-b",
          author: "Bob",
          text: "Let's grab coffee nearby too",
          createdAt: "2026-04-01T09:22:00.000Z",
        },
      },
    ],
  });

  const patchAlice = diffTrips(withPing, alice);
  const patchBob = diffTrips(withPing, bob);
  assert.equal(isEmptyPatch(patchAlice), false);
  const merged = applyPatch(applyPatch(withPing, patchAlice), patchBob);
  assert.deepEqual(
    merged.pings?.[0]?.comments.map((comment) => comment.id),
    ["cmt-1", "cmt-a", "cmt-b"],
  );

  // Legacy patch without `pings` property stays 100% valid.
  const legacyPatch: TripPatch = {
    fields: { title: "Renamed" },
    days: { removed: [], changed: [] },
    entries: { removed: [], changed: [] },
    places: { removed: [], changed: [] },
  };
  assert.equal(isEmptyPatch(legacyPatch), false);
  const patchedLegacy = applyPatch(withPing, legacyPatch);
  assert.equal(patchedLegacy.title, "Renamed");
  assert.equal(patchedLegacy.pings?.length, 1);
});
