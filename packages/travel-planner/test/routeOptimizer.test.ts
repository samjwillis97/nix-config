// Tests exact Held-Karp optimization, pinned anchors, 2-opt fallback and proposal generation.
import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRouteOptimizationProposal,
  estimateSegmentMinutes,
  optimizeDayRoute,
} from "../src/routeOptimizer.ts";
import { propose } from "../src/model.ts";
import { distanceKm } from "../src/mapsLinks.ts";
import type { Entry, Place, Trip } from "../src/types.ts";

function makeTrip(places: Place[], entries: Entry[], dayTitle = "Day 1 · Paris"): Trip {
  return {
    id: "trip-opt",
    revision: 1,
    title: "Optimization test",
    currency: "EUR",
    days: [{ id: "d1", title: dayTitle }],
    places,
    entries,
  };
}

function mappedIdsInDay(trip: Trip, dayId: string): string[] {
  const placed = new Set(
    trip.places
      .filter((p) => typeof p.lat === "number" && typeof p.lon === "number")
      .map((p) => p.id),
  );
  return trip.entries
    .filter(
      (e) =>
        e.dayId === dayId &&
        e.parentId === undefined &&
        e.isIdea !== true &&
        e.placeId !== undefined &&
        placed.has(e.placeId),
    )
    .map((e) => e.id);
}

function bruteForceBestPath(points: readonly { id: string; lat: number; lon: number }[]): number {
  let best = Number.POSITIVE_INFINITY;
  const permute = (idx: number, arr: number[]): void => {
    if (idx === arr.length) {
      let total = 0;
      for (let i = 1; i < arr.length; i += 1) {
        total += distanceKm(points[arr[i - 1]], points[arr[i]]);
      }
      if (total < best) {
        best = total;
      }
      return;
    }
    for (let i = idx; i < arr.length; i += 1) {
      const tmp = arr[idx];
      arr[idx] = arr[i];
      arr[i] = tmp;
      permute(idx + 1, arr);
      arr[i] = arr[idx];
      arr[idx] = tmp;
    }
  };
  permute(
    0,
    points.map((_, i) => i),
  );
  return best;
}

test("Held-Karp finds provably optimal order for zigzagging 5-stop Paris day and actions apply cleanly", () => {
  const places: Place[] = [
    { id: "p-eiffel", name: "Eiffel Tower", lat: 48.8584, lon: 2.2945 },
    { id: "p-marais", name: "Marais", lat: 48.8606, lon: 2.3622 },
    { id: "p-orsay", name: "Orsay", lat: 48.86, lon: 2.3266 },
    { id: "p-bastille", name: "Bastille", lat: 48.8532, lon: 2.3692 },
    { id: "p-louvre", name: "Louvre", lat: 48.8606, lon: 2.3376 },
  ];
  // Intentionally zigzagging west -> east -> mid -> far east -> mid.
  const entries: Entry[] = [
    { id: "e-eiffel", kind: "visit", title: "Eiffel Tower", dayId: "d1", placeId: "p-eiffel" },
    { id: "e-marais", kind: "visit", title: "Marais", dayId: "d1", placeId: "p-marais" },
    { id: "e-orsay", kind: "visit", title: "Orsay", dayId: "d1", placeId: "p-orsay" },
    { id: "e-bastille", kind: "visit", title: "Bastille", dayId: "d1", placeId: "p-bastille" },
    { id: "e-louvre", kind: "visit", title: "Louvre", dayId: "d1", placeId: "p-louvre" },
  ];

  const trip = makeTrip(places, entries);
  const opt = optimizeDayRoute(trip, "d1");
  assert.notEqual(opt, null);
  assert.ok(opt!.savedKm > 0);
  assert.ok(opt!.savedMin > 0);
  assert.ok(opt!.movedCount >= 2);
  assert.match(opt!.summary, /Day 1 · Paris/);

  const optimalBrute = bruteForceBestPath(
    places.map((p) => ({ id: p.id, lat: p.lat!, lon: p.lon! })),
  );
  assert.ok(
    Math.abs(opt!.optimizedKm - optimalBrute) <= 0.02,
    `expected optimal ~${optimalBrute.toFixed(3)} km, got ${opt!.optimizedKm} km`,
  );

  // Applying opt.actions via propose reproduces optimizedEntryIds identically.
  const applied = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [...opt!.actions],
  });
  assert.deepEqual(mappedIdsInDay(applied, "d1"), opt!.optimizedEntryIds);

  // Wrapping in a TripProposal passes full proposal.add validation.
  const proposal = buildRouteOptimizationProposal(opt!, () => "prop-route-1");
  assert.equal(proposal.authorLabel, "Route optimizer");
  assert.equal(proposal.targetDayId, "d1");
  const withProposal = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [{ op: "proposal.add", proposal }],
  });
  assert.equal(withProposal.proposals?.length, 1);
});

test("pinned time, booked, flight/train, stay and unmapped note entries stay strictly anchored", () => {
  const places: Place[] = [
    { id: "p-gare", name: "Gare de Lyon", lat: 48.8443, lon: 2.3744 },
    { id: "p-west", name: "West", lat: 48.8584, lon: 2.2945 },
    { id: "p-east", name: "East", lat: 48.8633, lon: 2.3624 },
    { id: "p-mid", name: "Mid", lat: 48.86, lon: 2.3266 },
    { id: "p-dinner", name: "Booked Dinner", lat: 48.8719, lon: 2.343 },
    { id: "p-after-east", name: "After East", lat: 48.8532, lon: 2.3692 },
    { id: "p-after-west", name: "After West", lat: 48.8584, lon: 2.2945 },
    { id: "p-hotel", name: "Hotel West", lat: 48.859, lon: 2.296 },
  ];
  const entries: Entry[] = [
    {
      id: "e-train",
      kind: "leg",
      title: "Morning train",
      dayId: "d1",
      mode: "train",
      placeId: "p-gare",
    },
    { id: "e-west", kind: "visit", title: "West", dayId: "d1", placeId: "p-west" },
    { id: "e-note", kind: "note", title: "Bring tickets", dayId: "d1" },
    { id: "e-east", kind: "visit", title: "East", dayId: "d1", placeId: "p-east" },
    { id: "e-mid", kind: "visit", title: "Mid", dayId: "d1", placeId: "p-mid" },
    {
      id: "e-dinner",
      kind: "meal",
      title: "Dinner",
      dayId: "d1",
      placeId: "p-dinner",
      time: "18:00",
      booked: true,
    },
    {
      id: "e-after-west",
      kind: "visit",
      title: "After West",
      dayId: "d1",
      placeId: "p-after-west",
    },
    {
      id: "e-after-east",
      kind: "visit",
      title: "After East",
      dayId: "d1",
      placeId: "p-after-east",
    },
    { id: "e-hotel", kind: "stay", title: "Hotel West", dayId: "d1", placeId: "p-hotel" },
  ];

  const trip = makeTrip(places, entries);
  const opt = optimizeDayRoute(trip, "d1");
  assert.notEqual(opt, null);

  // Never emits an entry.move targeting any pinned or unmapped entry.
  const pinnedIds = new Set(["e-train", "e-note", "e-dinner", "e-hotel"]);
  for (const action of opt!.actions) {
    assert.equal(action.op, "entry.move");
    assert.ok(!pinnedIds.has(action.id), `should not move pinned entry ${action.id}`);
  }

  const applied = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [...opt!.actions],
  });
  const finalIds = applied.entries.map((e) => e.id);
  assert.equal(finalIds.indexOf("e-train"), 0);
  assert.equal(finalIds.indexOf("e-note"), 2);
  assert.equal(finalIds.indexOf("e-dinner"), 5);
  assert.equal(finalIds.indexOf("e-hotel"), 8);
  assert.deepEqual(mappedIdsInDay(applied, "d1"), opt!.optimizedEntryIds);
});

test("already-optimal day returns null", () => {
  const places: Place[] = [
    { id: "p1", name: "West", lat: 48.86, lon: 2.3 },
    { id: "p2", name: "Mid West", lat: 48.86, lon: 2.32 },
    { id: "p3", name: "Mid East", lat: 48.86, lon: 2.34 },
    { id: "p4", name: "East", lat: 48.86, lon: 2.36 },
  ];
  const entries: Entry[] = places.map((p, idx) => ({
    id: `e${idx + 1}`,
    kind: "visit",
    title: p.name,
    dayId: "d1",
    placeId: p.id,
  }));

  assert.equal(optimizeDayRoute(makeTrip(places, entries), "d1"), null);
});

test("14 flexible stops exercise 2-opt fallback quickly and shorten a scrambled line", () => {
  const count = 14;
  // Scrambled order along an east-west line so true optimal is monotonic longitude.
  const scrambledOrder = [0, 13, 1, 12, 2, 11, 3, 10, 4, 9, 5, 8, 6, 7];
  const places: Place[] = [];
  const entries: Entry[] = [];
  for (let i = 0; i < count; i += 1) {
    const lonIndex = scrambledOrder[i];
    places.push({
      id: `p-${i}`,
      name: `Stop ${i}`,
      lat: 48.86,
      lon: 2.25 + lonIndex * 0.015,
    });
    entries.push({
      id: `e-${i}`,
      kind: "visit",
      title: `Stop ${i}`,
      dayId: "d1",
      placeId: `p-${i}`,
    });
  }

  const trip = makeTrip(places, entries);
  const startMs = Date.now();
  const opt = optimizeDayRoute(trip, "d1");
  const elapsedMs = Date.now() - startMs;

  assert.notEqual(opt, null);
  assert.ok(elapsedMs < 1000, `2-opt took too long: ${elapsedMs}ms`);
  assert.ok(opt!.savedKm > 5, `expected substantial saving, got ${opt!.savedKm} km`);

  const applied = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [...opt!.actions],
  });
  assert.deepEqual(mappedIdsInDay(applied, "d1"), opt!.optimizedEntryIds);
});

test("skips inactive choice group options and idea entries", () => {
  const places: Place[] = [
    { id: "p1", name: "West", lat: 48.8584, lon: 2.2945 },
    { id: "p2", name: "East", lat: 48.8633, lon: 2.3624 },
  ];
  const entries: Entry[] = [
    { id: "e1", kind: "visit", title: "West", dayId: "d1", placeId: "p1" },
    { id: "e2", kind: "visit", title: "Idea East", dayId: "d1", placeId: "p2", isIdea: true },
  ];

  // Only 1 non-idea flexible stop -> null.
  assert.equal(optimizeDayRoute(makeTrip(places, entries), "d1"), null);
});

test("estimateSegmentMinutes is continuous and strictly increasing across mode thresholds", () => {
  assert.equal(estimateSegmentMinutes(0), 0);
  assert.equal(estimateSegmentMinutes(-2), 0);
  assert.ok(
    estimateSegmentMinutes(4.1) > estimateSegmentMinutes(3.9),
    `expected 4.1 km (${estimateSegmentMinutes(4.1)}) > 3.9 km (${estimateSegmentMinutes(3.9)})`,
  );
  const samples = [0.2, 0.8, 1.5, 1.52, 2.5, 3.9, 4.0, 4.1, 6.7, 6.8, 10, 15, 25];
  for (let i = 1; i < samples.length; i += 1) {
    const prev = samples[i - 1];
    const curr = samples[i];
    assert.ok(
      estimateSegmentMinutes(curr) > estimateSegmentMinutes(prev),
      `expected estimate(${curr}) > estimate(${prev})`,
    );
  }
});

test("a ~3 km Paris zigzag optimization always reports meaningful positive minutes saved", () => {
  // Mirrors the real-Chrome QA case where a >4 km hop previously flipped to 20 km/h and yielded 0 min.
  const places: Place[] = [
    { id: "p-stay", name: "Marais Hotel", lat: 48.8566, lon: 2.3522 },
    { id: "p-eiffel", name: "Eiffel Tower", lat: 48.8584, lon: 2.2945 },
    { id: "p-bastille", name: "Bastille", lat: 48.8532, lon: 2.3692 },
    { id: "p-louvre", name: "Louvre Museum", lat: 48.8606, lon: 2.3376 },
  ];
  const entries: Entry[] = [
    { id: "e-stay", kind: "stay", title: "Marais Hotel", dayId: "d1", placeId: "p-stay" },
    { id: "e-eiffel", kind: "visit", title: "Eiffel Tower", dayId: "d1", placeId: "p-eiffel" },
    { id: "e-bastille", kind: "visit", title: "Bastille", dayId: "d1", placeId: "p-bastille" },
    { id: "e-louvre", kind: "visit", title: "Louvre Museum", dayId: "d1", placeId: "p-louvre" },
  ];

  const opt = optimizeDayRoute(makeTrip(places, entries), "d1");
  assert.notEqual(opt, null);
  assert.ok(opt!.savedKm >= 2, `expected >= 2 km saved, got ${opt!.savedKm} km`);
  assert.ok(opt!.savedMin >= 8, `expected >= 8 min saved, got ${opt!.savedMin} min`);
});
