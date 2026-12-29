// Tests map geometry: projection, date-line handling, trip-derived route order and pin layout.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Entry, Place, Trip } from "../src/types.ts";
import {
  AREA_PALETTE,
  DAY_PALETTE,
  distanceKm,
  estimateLegMinutes,
  legColor,
} from "../src/mapsLinks.ts";
import {
  IDEA_CLUSTER_KM,
  MAX_FIT_ZOOM,
  MAX_ZOOM,
  MIN_PIN_DISTANCE,
  NEARBY_IDEA_KM,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  boundsOf,
  buildMapData,
  buildMapProjection,
  fitView,
  layoutPins,
  minimumZoom,
  normalizeLon,
  orderedEntries,
  project,
  screenToWorld,
  unproject,
  unwrapLongitudes,
  viewScale,
  worldToScreen,
  zoomViewAt,
} from "../src/geo.ts";

function approx(actual: number, expected: number, epsilon = 1e-6): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

function makeTrip(parts: Partial<Pick<Trip, "days" | "entries" | "places">> = {}): Trip {
  return {
    id: "trip-1",
    revision: 1,
    title: "Test trip",
    currency: "EUR",
    days: parts.days ?? [],
    entries: parts.entries ?? [],
    places: parts.places ?? [],
  };
}

function entry(id: string, fields: Partial<Entry> = {}): Entry {
  return { id, kind: "visit", title: id, ...fields };
}

function place(id: string, name: string, lat?: number, lon?: number): Place {
  const result: Place = { id, name };
  if (lat !== undefined) {
    result.lat = lat;
  }
  if (lon !== undefined) {
    result.lon = lon;
  }
  return result;
}

// Builds a bucket day without depending on the optional Day.kind field already existing.
function bucketDay(id: string, title: string): Trip["days"][number] {
  return { id, title, kind: "bucket" } as unknown as Trip["days"][number];
}

// Builds an option group entry with an active child id through a structural cast.
function optionGroup(
  id: string,
  activeOptionId: string | undefined,
  fields: Partial<Entry> = {},
): Entry {
  const result = entry(id, { ...fields, kind: "group" as Entry["kind"] });
  if (activeOptionId !== undefined) {
    (result as Entry & { activeOptionId?: string }).activeOptionId = activeOptionId;
  }
  return result;
}

// Projection is an equirectangular 1000 x 500 frame and round-trips valid coordinates.
test("projection maps the world into a 1000 by 500 frame and round-trips", () => {
  assert.deepEqual(project(0, 0), { x: 500, y: 250 });
  approx(unproject(500, 250).lat, 0);
  approx(unproject(500, 250).lon, 0);

  const paris = project(48.8566, 2.3522);
  approx(paris.x, 506.5339, 0.001);
  approx(paris.y, 114.2872, 0.001);
  const back = unproject(paris.x, paris.y);
  approx(back.lat, 48.8566, 1e-9);
  approx(back.lon, 2.3522, 1e-9);

  // Longitude 180 wraps onto the antimeridian edge while latitude clamps at the poles.
  approx(project(0, 180).x, 0);
  assert.equal(normalizeLon(-180), -180);
  assert.equal(normalizeLon(180), -180);
  assert.equal(unproject(500, -100).lat, 90);
  assert.equal(unproject(500, WORLD_HEIGHT + 100).lat, -90);
  approx(unproject(project(0, -179.5).x, project(0, -179.5).y).lon, -179.5);
});

// Unwrapping picks the shortest circular arc so date-line trips stay contiguous.
test("longitudes unwrap across the international date line without a world-wide jump", () => {
  const unwrapped = unwrapLongitudes([139.6917, -157.8583, -118.2437]);
  approx(unwrapped[0], 139.6917);
  approx(unwrapped[1], 202.1417);
  approx(unwrapped[2], 241.7563);
  assert.ok(Math.max(...unwrapped) - Math.min(...unwrapped) < 180);

  const pair = unwrapLongitudes([179, -179]);
  approx(pair[0], 179);
  approx(pair[1], 181);

  const regular = unwrapLongitudes([2.3522, 28.9784]);
  approx(regular[0], 2.3522);
  approx(regular[1], 28.9784);

  assert.deepEqual(unwrapLongitudes([]), []);
  approx(unwrapLongitudes([-73.9857])[0], -73.9857);
});

// The outline order follows trip.days, then each entry tree, and puts the notebook last.
test("orderedEntries walks days, outline children, then notebook with cycle safety", () => {
  const trip = makeTrip({
    days: [
      { id: "day-b", title: "Second" },
      { id: "day-a", title: "First" },
    ],
    entries: [
      entry("notebook-root", { kind: "note" }),
      entry("leg", { dayId: "day-b" }),
      entry("louvre", { dayId: "day-a", parentId: "paris" }),
      entry("paris", { dayId: "day-a" }),
      entry("louvre-child", { dayId: "day-a", parentId: "louvre" }),
      entry("notebook-child", { parentId: "notebook-root" }),
      entry("orphan-day", { dayId: "missing-day" }),
    ],
  });
  assert.deepEqual(
    orderedEntries(trip).map((item) => item.id),
    ["leg", "paris", "louvre", "louvre-child", "notebook-root", "notebook-child", "orphan-day"],
  );

  // Cross-linked parents in one day must not recurse forever; unvisited entries fall back to list order.
  const cyclic = makeTrip({
    days: [{ id: "d1", title: "Day" }],
    entries: [
      entry("a", { dayId: "d1", parentId: "b" }),
      entry("b", { dayId: "d1", parentId: "a" }),
    ],
  });
  const cyclicOrder = orderedEntries(cyclic).map((item) => item.id);
  assert.deepEqual([...cyclicOrder].sort(), ["a", "b"]);
});

// Map data numbers located entries in outline order and retains destination coordinates on the route.
test("buildMapData numbers stops, dedupes route points, and keeps leg destinations", () => {
  const trip = makeTrip({
    days: [
      { id: "day-b", title: "Second" },
      { id: "day-a", title: "First" },
    ],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("louvre", "Louvre", 48.8606, 2.3376),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("istanbul", "Istanbul", 41.0082, 28.9784),
      place("tokyo", "Tokyo", 35.6762, 139.6503),
      place("unlocated", "Nowhere"),
      place("pairless", "Only latitude", 12.3),
    ],
    entries: [
      entry("notebook-idea", { kind: "note", placeId: "tokyo" }),
      entry("leg", {
        kind: "leg",
        title: "Fly to Istanbul",
        dayId: "day-b",
        placeId: "lyon",
        toPlaceId: "istanbul",
        mode: "flight",
      }),
      entry("louvre", {
        title: "Museum",
        dayId: "day-a",
        parentId: "paris",
        placeId: "louvre",
      }),
      entry("paris", { title: "Arrive", dayId: "day-a", placeId: "paris" }),
      entry("paris-child", {
        kind: "note",
        title: "Walk",
        dayId: "day-a",
        parentId: "louvre",
        placeId: "paris",
      }),
      entry("unlocated", {
        title: "No coordinates",
        dayId: "day-b",
        placeId: "unlocated",
      }),
      entry("pairless", {
        title: "Missing longitude",
        dayId: "day-b",
        placeId: "pairless",
      }),
      entry("missing-place", {
        title: "Missing place",
        dayId: "day-b",
        placeId: "nope",
      }),
      entry("notebook-child", {
        kind: "note",
        parentId: "notebook-idea",
        placeId: "unlocated",
      }),
    ],
  });
  const data = buildMapData(trip);

  assert.deepEqual(
    data.stops.map((stop) => stop.id),
    ["leg", "paris", "louvre", "paris-child", "notebook-idea"],
  );
  assert.deepEqual(
    data.stops.map((stop) => stop.number),
    [1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    data.stops.map((stop) => stop.label),
    ["Lyon", "Paris", "Louvre", "Paris", "Tokyo"],
  );

  // The leg includes Istanbul, but the unscheduled Tokyo idea is only a pin.
  assert.equal(data.route.length, 5);
  const routeCoords = data.route.map((point) => unproject(point.x, point.y));
  approx(routeCoords[0].lat, 45.764, 1e-6);
  approx(routeCoords[0].lon, 4.8357, 1e-6);
  approx(routeCoords[1].lat, 41.0082, 1e-6);
  approx(routeCoords[1].lon, 28.9784, 1e-6);
  approx(routeCoords[4].lat, 48.8566, 1e-6);
  approx(routeCoords[4].lon, 2.3522, 1e-6);

  // Istanbul is a destination marker without a numbered stop; Paris is anchored by a pin.
  assert.deepEqual(
    data.extras.map((extra) => extra.id),
    ["istanbul"],
  );
  assert.equal(data.stops[0].placeId, "lyon");

  assert.ok(data.bounds);
  const expected = boundsOf([
    ...data.route,
    ...data.stops.map((stop) => ({ x: stop.x, y: stop.y })),
    ...data.extras.map((extra) => ({ x: extra.x, y: extra.y })),
  ]);
  assert.deepEqual(data.bounds, expected);
  assert.ok(data.bounds.maxX >= data.stops[0].x - 1e-6);
});

// Date-line trips keep increasing x across the seam, so fit never spans the long way around.
test("date-line trips stay continuous through fit and view transforms", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Pacific" }],
    places: [
      place("tokyo", "Tokyo", 35.6762, 139.6503),
      place("honolulu", "Honolulu", 21.3069, -157.8583),
    ],
    entries: [
      entry("tokyo-stay", { dayId: "d1", placeId: "tokyo" }),
      entry("flight", {
        kind: "leg",
        dayId: "d1",
        placeId: "tokyo",
        toPlaceId: "honolulu",
        mode: "flight",
      }),
      entry("honolulu-stay", { dayId: "d1", placeId: "honolulu" }),
    ],
  });
  const data = buildMapData(trip);
  assert.equal(data.route.length, 2);
  assert.equal(data.stops.length, 3);
  assert.ok(data.stops[2].x > data.stops[0].x);
  assert.ok(data.stops[2].x - data.stops[0].x < WORLD_WIDTH / 2);
  approx(unproject(data.stops[2].x, data.stops[2].y).lon, -157.8583, 1e-6);

  const size = { width: 640, height: 520 };
  const view = fitView(data.bounds, size);
  const points = [...data.route, ...data.stops.map((stop) => ({ x: stop.x, y: stop.y }))];
  for (const point of points) {
    const screen = worldToScreen(point, view, size);
    assert.ok(screen.x >= 0 && screen.x <= size.width, `x ${screen.x} outside view`);
    assert.ok(screen.y >= 0 && screen.y <= size.height, `y ${screen.y} outside view`);
  }
  const first = worldToScreen(data.route[0], view, size);
  const last = worldToScreen(data.route[1], view, size);
  assert.ok(last.x - first.x > 120);
  assert.ok(last.x - first.x <= size.width);

  // Transform round-trip and zoom clamps keep the view valid.
  const probe = { x: 213.5, y: 187.25 };
  const back = screenToWorld(probe, view, size);
  const roundTrip = worldToScreen(back, view, size);
  approx(roundTrip.x, probe.x, 1e-6);
  approx(roundTrip.y, probe.y, 1e-6);

  const maxZoomed = zoomViewAt(view, size, view.zoom * 1000, probe);
  assert.ok(maxZoomed.zoom <= MAX_ZOOM + 1e-9);
  const minZoomed = zoomViewAt(view, size, 0.0001, probe);
  assert.ok(minZoomed.zoom >= minimumZoom(size) - 1e-9);
  assert.ok(view.zoom <= MAX_FIT_ZOOM + 1e-9);
  assert.ok(viewScale(view, size) > 0);
});

// A single located city fits with comfortable context and stays centered.
test("single-place fit centers the place at a regional zoom", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Paris" }],
    places: [place("paris", "Paris", 48.8566, 2.3522)],
    entries: [entry("arrive", { dayId: "d1", placeId: "paris" })],
  });
  const data = buildMapData(trip);
  const size = { width: 600, height: 650 };
  const view = fitView(data.bounds, size);
  assert.ok(view.zoom > 1);
  const screen = worldToScreen({ x: data.stops[0].x, y: data.stops[0].y }, view, size);
  approx(screen.x, size.width / 2, 0.01);
  approx(screen.y, size.height / 2, 0.01);

  const emptyView = fitView(null, size);
  assert.equal(emptyView.centerX, WORLD_WIDTH / 2);
  assert.equal(emptyView.centerY, WORLD_HEIGHT / 2);
});

// Pin layout preserves input order, anchors the priority pin, separates overlaps and stays in bounds.
test("layoutPins separates coincident and nearby markers deterministically", () => {
  const coincident = Array.from({ length: 6 }, (_, index) => ({
    id: `p${index}`,
    x: 200,
    y: 200,
  }));
  const bounds = { width: 400, height: 400, margin: 24 };
  const placements = layoutPins(coincident, MIN_PIN_DISTANCE, bounds, "p3");

  assert.deepEqual(
    placements.map((placement) => placement.id),
    coincident.map((point) => point.id),
  );
  const priority = placements.find((placement) => placement.id === "p3");
  assert.ok(priority);
  assert.equal(priority.x, 200);
  assert.equal(priority.y, 200);
  assert.equal(priority.moved, false);
  assert.equal(placements.filter((placement) => placement.moved).length, 5);

  for (const placement of placements) {
    assert.ok(placement.x >= bounds.margin && placement.x <= bounds.width - bounds.margin);
    assert.ok(placement.y >= bounds.margin && placement.y <= bounds.height - bounds.margin);
  }
  for (let i = 0; i < placements.length; i += 1) {
    for (let j = i + 1; j < placements.length; j += 1) {
      const distance = Math.hypot(
        placements[i].x - placements[j].x,
        placements[i].y - placements[j].y,
      );
      assert.ok(distance >= MIN_PIN_DISTANCE - 0.01, `pair ${i}/${j} distance ${distance}`);
    }
  }

  // Stable across repeated calls and preserves origins for leader lines.
  assert.deepEqual(layoutPins(coincident, MIN_PIN_DISTANCE, bounds, "p3"), placements);
  for (const placement of placements) {
    assert.equal(placement.originX, 200);
    assert.equal(placement.originY, 200);
  }

  // Points far apart do not move at all.
  const spread = layoutPins(
    [
      { id: "a", x: 100, y: 100 },
      { id: "b", x: 300, y: 300 },
    ],
    MIN_PIN_DISTANCE,
    bounds,
  );
  assert.equal(spread[0].moved, false);
  assert.equal(spread[0].x, 100);
  assert.equal(spread[1].moved, false);
  assert.equal(spread[1].y, 300);

  // Nearby distinct pins push apart; the first stays put and later pins move.
  const nearby = layoutPins(
    [
      { id: "a", x: 100, y: 100 },
      { id: "b", x: 108, y: 102 },
      { id: "c", x: 96, y: 105 },
    ],
    MIN_PIN_DISTANCE,
  );
  assert.equal(nearby[0].x, 100);
  assert.equal(nearby[0].y, 100);
  assert.equal(nearby[0].moved, false);
  assert.ok(nearby[1].moved);
  assert.ok(nearby[2].moved);
  for (let i = 0; i < nearby.length; i += 1) {
    for (let j = i + 1; j < nearby.length; j += 1) {
      assert.ok(
        Math.hypot(nearby[i].x - nearby[j].x, nearby[i].y - nearby[j].y) >= MIN_PIN_DISTANCE - 0.01,
      );
    }
  }
  assert.deepEqual(layoutPins([], MIN_PIN_DISTANCE), []);
});

// A leg with only a destination still anchors there, and zoom keeps the cursor's world point fixed.
test("destination-only entries anchor at their destination and zoom preserves the anchor", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Kyoto" }],
    places: [place("kyoto", "Kyoto", 35.0116, 135.7681)],
    entries: [
      entry("arrival", {
        kind: "leg",
        dayId: "d1",
        toPlaceId: "kyoto",
        mode: "flight",
      }),
    ],
  });
  const data = buildMapData(trip);
  assert.equal(data.stops.length, 1);
  assert.equal(data.stops[0].placeId, "kyoto");
  assert.equal(data.stops[0].label, "Kyoto");
  assert.equal(data.route.length, 1);
  assert.equal(data.extras.length, 0);

  const size = { width: 400, height: 300 };
  const view = fitView(data.bounds, size);
  const anchor = { x: 317, y: 142 };
  const before = screenToWorld(anchor, view, size);
  const zoomed = zoomViewAt(view, size, view.zoom * 2, anchor);
  assert.ok(zoomed.zoom > view.zoom);
  const after = screenToWorld(anchor, zoomed, size);
  approx(after.x, before.x, 1e-6);
  approx(after.y, before.y, 1e-6);
});

// The shipped basemap is a compact local two-to-one SVG with only vector country paths.
test("world.svg is a compact local 2:1 country basemap", () => {
  const svg = readFileSync(new URL("../public/world.svg", import.meta.url), "utf8");
  assert.match(svg, /viewBox="0 0 1000 500"/);
  assert.ok((svg.match(/<path /g) ?? []).length > 150);
  assert.ok(svg.length < 500_000);
  assert.doesNotMatch(svg, /<script|<image|href=["']https?:/i);
});
import { mapTrip, placeMarkers } from "../src/geo.ts";
import { exampleTrip } from "../src/example.ts";

test("land overview groups visits while preserving flight and visit selection", () => {
  // The optional example has many landmarks per city plus long-haul flights.
  const trip = exampleTrip();
  const ground = buildMapData(mapTrip(trip, false));
  const all = buildMapData(mapTrip(trip, true));
  assert.ok(ground.route.length > 12, "Notebook ideas do not add return legs");
  const groundMarkers = placeMarkers(ground.stops, "");
  const allMarkers = placeMarkers(all.stops, "");
  assert.ok(groundMarkers.length > 12);
  const selected = ground.stops[1];
  const selectedMarkers = placeMarkers(ground.stops, selected.id);
  assert.equal(selectedMarkers.length, groundMarkers.length);
  assert.ok(selectedMarkers.some((p) => p.id === selected.id));
  assert.equal(allMarkers.length, groundMarkers.length + 1);
});

// Unscheduled and bucket entries never enter routes or stop numbering, even with no days.
test("buildMapProjection keeps unscheduled and bucket ideas unnumbered and unrouted", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }, bucketDay("rain", "Rain ideas")],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("tokyo", "Tokyo", 35.6762, 139.6503),
      place("kyoto", "Kyoto", 35.0116, 135.7681),
    ],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("unscheduled-idea", { kind: "note", placeId: "tokyo" }),
      entry("bucket-idea", { dayId: "rain", placeId: "kyoto" }),
      entry("unscheduled-leg", {
        kind: "leg",
        placeId: "tokyo",
        toPlaceId: "paris",
        mode: "train",
      }),
      entry("lyon-stop", { dayId: "d1", placeId: "lyon" }),
    ],
  });
  const projection = buildMapProjection(trip);
  const stops = projection.pins.filter((pin) => pin.role === "stop");
  const ideas = projection.pins.filter((pin) => pin.role === "idea");
  assert.deepEqual(
    stops.map((pin) => [pin.entryId, pin.number]),
    [
      ["paris-stop", 1],
      ["lyon-stop", 2],
    ],
  );
  assert.deepEqual(
    ideas.map((pin) => pin.entryId),
    ["bucket-idea", "unscheduled-idea"],
  );
  assert.ok(ideas.every((pin) => pin.number === undefined));
  assert.equal(projection.legs.length, 1);
  assert.equal(projection.legs[0].mode, "other");

  // Days with no scheduled stops still reject unscheduled route vertices.
  const noDays = makeTrip({
    places: [place("tokyo", "Tokyo", 35.6762, 139.6503)],
    entries: [entry("idea", { kind: "note", placeId: "tokyo" })],
  });
  assert.equal(buildMapData(noDays).route.length, 0);
  const noDayProjection = buildMapProjection(noDays);
  assert.equal(noDayProjection.legs.length, 0);
  assert.equal(noDayProjection.pins[0].role, "idea");
  assert.equal(noDayProjection.pins[0].number, undefined);

  // Bucket entries contribute no buildMapData route vertices either.
  const bucketTrip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }, bucketDay("rain", "Rain")],
    places: [place("paris", "Paris", 48.8566, 2.3522)],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("bucket-stop", { dayId: "rain", placeId: "paris" }),
    ],
  });
  assert.equal(buildMapData(bucketTrip).route.length, 1);
});

// Repeated visits group only within one place, role and day; nearby cross-day places stay separate.
test("buildMapProjection groups same-day-repeat visits without merging close cross-day places", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
    ],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("paris-close", "Paris annex", 48.8582, 2.3522),
    ],
    entries: [
      entry("paris-a", { dayId: "d1", placeId: "paris" }),
      entry("paris-b", { dayId: "d1", placeId: "paris" }),
      entry("stay-a", { kind: "stay", dayId: "d1", placeId: "paris" }),
      entry("stay-b", { kind: "stay", dayId: "d1", placeId: "paris" }),
      entry("annex-day2", { dayId: "d2", placeId: "paris-close" }),
      entry("paris-day2", { dayId: "d2", placeId: "paris" }),
    ],
  });
  const projection = buildMapProjection(trip);
  const stopPins = projection.pins.filter((pin) => pin.role === "stop");
  assert.equal(stopPins.length, 3);
  const parisDay1 = stopPins.find((pin) => pin.dayId === "d1");
  assert.ok(parisDay1);
  assert.equal(parisDay1.placeId, "paris");
  assert.deepEqual(parisDay1.visitIds, ["paris-a", "paris-b"]);
  assert.equal(parisDay1.number, 1);
  assert.ok(stopPins.some((pin) => pin.entryId === "annex-day2"));
  assert.ok(stopPins.some((pin) => pin.entryId === "paris-day2"));
  assert.equal(stopPins.find((pin) => pin.entryId === "annex-day2")?.placeId, "paris-close");

  const stayPins = projection.pins.filter((pin) => pin.role === "stay");
  assert.equal(stayPins.length, 1);
  assert.equal(stayPins[0].number, undefined);
  assert.deepEqual(stayPins[0].visitIds, ["stay-a", "stay-b"]);

  // Derived legs connect only consecutive same-day stop pins, skipping stays and cross-day gaps.
  assert.equal(projection.legs.length, 1);
  assert.equal(projection.legs[0].dayId, "d2");
  assert.ok(projection.legs.every((leg) => leg.ghost === false));
});

// Adjacent-day stops in the same city collapse into one numbered pin with all visits while stays stay separate.
test("buildMapProjection merges consecutive same-place stops across adjacent days", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
      { id: "d3", title: "Day 3" },
      { id: "d4", title: "Day 4" },
    ],
    places: [place("paris", "Paris", 48.8566, 2.3522), place("lyon", "Lyon", 45.764, 4.8357)],
    entries: [
      entry("paris-a", { dayId: "d1", placeId: "paris" }),
      entry("paris-b", { dayId: "d1", placeId: "paris" }),
      entry("paris-stay", { kind: "stay", dayId: "d1", placeId: "paris" }),
      entry("paris-c", { dayId: "d2", placeId: "paris" }),
      entry("lyon-a", { dayId: "d3", placeId: "lyon" }),
      entry("paris-d", { dayId: "d4", placeId: "paris" }),
    ],
  });
  const projection = buildMapProjection(trip);
  const stops = projection.pins.filter((pin) => pin.role === "stop");
  assert.deepEqual(
    stops.map((pin) => ({
      number: pin.number,
      placeId: pin.placeId,
      visitIds: pin.visitIds,
    })),
    [
      {
        number: 1,
        placeId: "paris",
        visitIds: ["paris-a", "paris-b", "paris-c"],
      },
      { number: 2, placeId: "lyon", visitIds: ["lyon-a"] },
      { number: 3, placeId: "paris", visitIds: ["paris-d"] },
    ],
  );
  const stays = projection.pins.filter((pin) => pin.role === "stay");
  assert.equal(stays.length, 1);
  assert.deepEqual(stays[0].visitIds, ["paris-stay"]);
  assert.equal(projection.legs.length, 0);

  // The example trip's multi-day cities merge into numbered stops with no skipped numbers.
  const exampleStops = buildMapProjection(exampleTrip()).pins.filter((pin) => pin.role === "stop");
  assert.ok(exampleStops.length >= 20);
  assert.deepEqual(
    exampleStops.map((pin) => pin.number),
    Array.from({ length: exampleStops.length }, (_, index) => index + 1),
  );
  assert.ok(
    exampleStops.some((pin) => pin.label === "Buda Castle"),
    "expected a real Budapest landmark stop",
  );
  assert.ok(
    exampleStops.some((pin) => pin.label === "Roman Theatre Plovdiv"),
    "expected a real Plovdiv landmark stop",
  );
});

// Scope selectors mark in-scope pins and legs while scopeBounds excludes dimmed geometry.
test("buildMapProjection scopes by inbox, day or entry subtree without dropping pins", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }, { id: "d2", title: "Day 2" }, bucketDay("rain", "Rain")],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("nice", "Nice", 43.7102, 7.262),
      place("tokyo", "Tokyo", 35.6762, 139.6503),
    ],
    entries: [
      entry("parent", { dayId: "d1", placeId: "paris" }),
      entry("child", { dayId: "d1", parentId: "parent", placeId: "lyon" }),
      entry("day2-stop", { dayId: "d2", placeId: "nice" }),
      entry("inbox-idea", { kind: "note", placeId: "tokyo" }),
      entry("bucket-idea", { dayId: "rain", placeId: "paris" }),
    ],
  });

  const overview = buildMapProjection(trip);
  assert.ok(overview.pins.every((pin) => pin.inScope));
  assert.ok(overview.legs.every((leg) => leg.inScope));
  assert.deepEqual(overview.scopeBounds, overview.bounds);

  const inbox = buildMapProjection(trip, { scopeId: "inbox" });
  assert.deepEqual(
    inbox.pins.filter((pin) => pin.inScope).map((pin) => pin.entryId),
    ["inbox-idea"],
  );
  assert.ok(inbox.legs.every((leg) => leg.inScope === false));
  const inboxPin = inbox.pins.find((pin) => pin.entryId === "inbox-idea");
  assert.ok(inboxPin);
  assert.deepEqual(inbox.scopeBounds, boundsOf([{ x: inboxPin.x, y: inboxPin.y }]));

  const day1 = buildMapProjection(trip, { scopeId: "d1" });
  assert.equal(day1.pins.find((pin) => pin.entryId === "parent")?.inScope, true);
  assert.equal(day1.pins.find((pin) => pin.entryId === "child")?.inScope, true);
  assert.equal(day1.pins.find((pin) => pin.entryId === "day2-stop")?.inScope, false);
  assert.equal(day1.pins.find((pin) => pin.entryId === "inbox-idea")?.inScope, false);
  const bucketNearDay = day1.pins.find((pin) => pin.entryId === "bucket-idea");
  assert.equal(bucketNearDay?.inScope, true);
  assert.equal(bucketNearDay?.nearby, true);

  const subtree = buildMapProjection(trip, { scopeId: "parent" });
  assert.equal(subtree.pins.find((pin) => pin.entryId === "parent")?.inScope, true);
  assert.equal(subtree.pins.find((pin) => pin.entryId === "child")?.inScope, true);
  assert.equal(subtree.pins.find((pin) => pin.entryId === "day2-stop")?.inScope, false);
  assert.equal(subtree.legs.length, 1);
  assert.equal(subtree.legs[0].fromLat, 48.8566);
  assert.equal(subtree.legs[0].inScope, true);
});

// Option groups expose the active branch as stops and hide inactive branches as ghosts.
test("buildMapProjection marks inactive option-group branches as ghost pins and legs", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
    places: [
      place("hotel-a", "Hotel A", 48.8566, 2.3522),
      place("hotel-b", "Hotel B", 48.8606, 2.3376),
      place("spa", "Hotel spa", 48.861, 2.338),
      place("stop", "Museum", 48.8606, 2.3376),
    ],
    entries: [
      optionGroup("hotels", "option-a", { dayId: "d1" }),
      entry("option-a", {
        dayId: "d1",
        parentId: "hotels",
        placeId: "hotel-a",
      }),
      entry("option-b", {
        dayId: "d1",
        parentId: "hotels",
        placeId: "hotel-b",
      }),
      entry("option-b-child", {
        dayId: "d1",
        parentId: "option-b",
        placeId: "spa",
      }),
      entry("ghost-leg", {
        kind: "leg",
        dayId: "d1",
        parentId: "option-b",
        placeId: "hotel-b",
        toPlaceId: "hotel-a",
        mode: "drive",
      }),
      entry("museum", { dayId: "d1", placeId: "stop" }),
    ],
  });
  const projection = buildMapProjection(trip);
  assert.equal(
    projection.pins.some((pin) => pin.entryId === "hotels"),
    false,
  );
  const active = projection.pins.find((pin) => pin.entryId === "option-a");
  assert.ok(active);
  assert.equal(active.role, "stop");
  assert.equal(active.number, 1);
  const ghosts = projection.pins.filter((pin) => pin.role === "option-inactive");
  assert.deepEqual(
    ghosts.map((pin) => pin.entryId),
    ["option-b", "option-b-child"],
  );
  assert.ok(ghosts.every((pin) => pin.number === undefined));

  const ghostLeg = projection.legs.find((leg) => leg.id === "ghost-leg");
  assert.ok(ghostLeg);
  assert.equal(ghostLeg.ghost, true);
  assert.equal(ghostLeg.mode, "drive");
  assert.equal(
    projection.legs.filter((leg) => leg.id !== "ghost-leg").every((leg) => leg.ghost === false),
    true,
  );

  // Scoping to the group lights the group's active and ghost descendants.
  const grouped = buildMapProjection(trip, { scopeId: "hotels" });
  assert.equal(grouped.pins.find((pin) => pin.entryId === "option-a")?.inScope, true);
  assert.equal(grouped.pins.find((pin) => pin.entryId === "option-b")?.inScope, true);
  assert.equal(grouped.pins.find((pin) => pin.entryId === "museum")?.inScope, false);
});

// Projected legs carry endpoint labels and place ids for leg popovers on derived and explicit links.
test("buildMapProjection enriches derived and explicit legs with endpoint labels and place ids", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
    ],
    places: [place("paris", "Paris", 48.8566, 2.3522), place("lyon", "Lyon", 45.764, 4.8357)],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("lyon-stop", { dayId: "d1", placeId: "lyon" }),
      entry("ferry-leg", {
        kind: "leg",
        dayId: "d2",
        placeId: "lyon",
        toPlaceId: "paris",
        mode: "ferry",
      }),
    ],
  });
  const projection = buildMapProjection(trip);
  const derived = projection.legs.find((leg) => leg.id.startsWith("link:"));
  assert.ok(derived);
  assert.equal(derived.fromLabel, "Paris");
  assert.equal(derived.toLabel, "Lyon");
  assert.equal(derived.fromPlaceId, "paris");
  assert.equal(derived.toPlaceId, "lyon");
  assert.equal(derived.fromEntryId, "paris-stop");
  assert.equal(derived.toEntryId, "lyon-stop");

  const explicit = projection.legs.find((leg) => leg.id === "ferry-leg");
  assert.ok(explicit);
  assert.equal(explicit.fromLabel, "Lyon");
  assert.equal(explicit.toLabel, "Paris");
  assert.equal(explicit.fromPlaceId, "lyon");
  assert.equal(explicit.toPlaceId, "paris");
  assert.equal(explicit.entryId, "ferry-leg");
});

// Projected legs carry computed distance, estimated duration and the shared mode color.
test("buildMapProjection annotates derived and explicit legs with distance, time and color", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
      { id: "d3", title: "Day 3" },
    ],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("marseille", "Marseille", 43.2965, 5.3698),
    ],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("lyon-stop", {
        kind: "leg",
        dayId: "d2",
        placeId: "paris",
        toPlaceId: "lyon",
        mode: "train",
      }),
      entry("lyon-visit", { dayId: "d2", placeId: "lyon" }),
      entry("marseille-visit", { dayId: "d2", placeId: "marseille" }),
    ],
  });
  const projection = buildMapProjection(trip);
  // The explicit train leg replaces the derived link between Paris and Lyon.
  assert.equal(
    projection.legs.some(
      (leg) =>
        leg.id.startsWith("link:") && leg.fromPlaceId === "paris" && leg.toPlaceId === "lyon",
    ),
    false,
  );
  const derived = projection.legs.find((leg) => leg.id.startsWith("link:"));
  assert.ok(derived);
  assert.equal(derived.fromPlaceId, "lyon");
  assert.equal(derived.toPlaceId, "marseille");
  const unbridgedKm = distanceKm({ lat: 45.764, lon: 4.8357 }, { lat: 43.2965, lon: 5.3698 });
  approx(derived.distanceKm ?? Number.NaN, unbridgedKm, 1e-6);
  approx(derived.estimatedMin ?? Number.NaN, estimateLegMinutes(unbridgedKm, "other"), 1e-6);
  assert.equal(derived.color, legColor("other"));

  const explicit = projection.legs.find((leg) => leg.id === "lyon-stop");
  assert.ok(explicit);
  const straightKm = distanceKm({ lat: 48.8566, lon: 2.3522 }, { lat: 45.764, lon: 4.8357 });
  approx(explicit.distanceKm ?? Number.NaN, straightKm, 1e-6);
  approx(straightKm, 392.3, 1);
  approx(explicit.estimatedMin ?? Number.NaN, estimateLegMinutes(straightKm, "train"), 1e-6);
  assert.equal(explicit.color, legColor("train"));
  assert.ok(projection.legs.every((leg) => (leg.estimatedMin ?? 0) > 0));
});

// Short derived links between nearby stops default to walking so their time estimate stays realistic.
test("buildMapProjection defaults a 1.3 km derived link to walk mode", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
    places: [
      place("paris-a", "Paris center", 48.8566, 2.3522),
      place("paris-b", "Paris east", 48.8566, 2.37),
    ],
    entries: [
      entry("center-stop", { dayId: "d1", placeId: "paris-a" }),
      entry("east-stop", { dayId: "d1", placeId: "paris-b" }),
    ],
  });
  const projection = buildMapProjection(trip);
  const derived = projection.legs.find((leg) => leg.id.startsWith("link:"));
  assert.ok(derived);
  approx(derived.distanceKm ?? Number.NaN, 1.3, 0.05);
  assert.equal(derived.mode, "walk");
  approx(
    derived.estimatedMin ?? Number.NaN,
    estimateLegMinutes(derived.distanceKm ?? Number.NaN, "walk"),
    1e-6,
  );
  assert.equal(derived.color, legColor("walk"));
});

// Scheduled pins take day-indexed hues, stays use plum and ideas label their bucket or loose area.
test("buildMapProjection assigns per-day colors, stay plum and pin metadata", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Lyon" },
      bucketDay("rain", "Rain ideas"),
    ],
    places: [
      place("paris-a", "Louvre", 48.8606, 2.3376),
      place("paris-b", "Orsay", 48.86, 2.3266),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("hotel", "Hotel", 48.8566, 2.3522),
      place("tokyo", "Tokyo", 35.6762, 139.6503),
      place("kyoto", "Kyoto", 35.0116, 135.7681),
    ],
    entries: [
      entry("louvre", { dayId: "d1", placeId: "paris-a" }),
      entry("orsay", { dayId: "d1", placeId: "paris-b" }),
      entry("lyon-stop", { dayId: "d2", placeId: "lyon" }),
      entry("hotel-stay", {
        kind: "stay",
        dayId: "d1",
        placeId: "hotel",
      }),
      entry("meal-stop", {
        kind: "meal",
        dayId: "d2",
        placeId: "hotel",
      }),
      entry("loose-idea", { kind: "note", placeId: "tokyo" }),
      entry("bucket-idea", { dayId: "rain", placeId: "kyoto" }),
    ],
  });
  const projection = buildMapProjection(trip);
  const louvre = projection.pins.find((pin) => pin.entryId === "louvre");
  const orsay = projection.pins.find((pin) => pin.entryId === "orsay");
  const lyon = projection.pins.find((pin) => pin.entryId === "lyon-stop");
  const stay = projection.pins.find((pin) => pin.entryId === "hotel-stay");
  const meal = projection.pins.find((pin) => pin.entryId === "meal-stop");
  const loose = projection.pins.find((pin) => pin.entryId === "loose-idea");
  const bucket = projection.pins.find((pin) => pin.entryId === "bucket-idea");
  assert.ok(louvre && orsay && lyon && stay && meal && loose && bucket);

  assert.equal(louvre.dayIndex, 0);
  assert.equal(orsay.dayIndex, 0);
  assert.equal(lyon.dayIndex, 1);
  assert.equal(louvre.color, DAY_PALETTE[0]);
  assert.equal(orsay.color, DAY_PALETTE[0]);
  assert.equal(lyon.color, DAY_PALETTE[1]);
  assert.notEqual(louvre.color, lyon.color);
  assert.equal(louvre.kind, "visit");
  assert.equal(louvre.emoji, "📍");
  assert.equal(louvre.areaLabel, "Day 1 · Paris");
  assert.equal(meal.kind, "meal");
  assert.equal(meal.emoji, "🍽️");
  assert.equal(meal.dayIndex, 1);

  assert.equal(stay.color, "#6d4996");
  assert.equal(stay.emoji, "🏨");
  assert.equal(stay.dayIndex, 0);

  assert.ok(loose.areaGroup !== undefined);
  assert.equal(loose.color, AREA_PALETTE[loose.areaGroup % AREA_PALETTE.length]);
  assert.equal(loose.dayIndex, undefined);
  assert.equal(loose.areaLabel, "Loose idea");
  assert.equal(loose.emoji, "📝");
  assert.ok(bucket.areaGroup !== undefined);
  assert.equal(bucket.color, AREA_PALETTE[bucket.areaGroup % AREA_PALETTE.length]);
  assert.notEqual(bucket.areaGroup, loose.areaGroup);
  assert.equal(bucket.areaLabel, "Rain ideas");
  assert.equal(bucket.dayIndex, undefined);
});

// Loose ideas within 4 km of any cluster member share an area hue; far groups get another.
test("buildMapProjection clusters loose ideas spatially into area groups", () => {
  assert.equal(IDEA_CLUSTER_KM, 4);
  const eastBase = { lat: 35.0116, lon: 135.7681 };
  const westBase = { lat: 35.0094, lon: 135.6768 };
  const places: Place[] = [];
  const entries: Entry[] = [];
  const addIdea = (id: string, base: { lat: number; lon: number }, step: number) => {
    places.push(place(`place-${id}`, id, base.lat + step * 0.001, base.lon + step * 0.001));
    entries.push(entry(id, { kind: "note", placeId: `place-${id}` }));
  };
  for (let index = 0; index < 10; index += 1) {
    addIdea(`east-${index}`, eastBase, index % 4);
  }
  for (let index = 0; index < 5; index += 1) {
    addIdea(`west-${index}`, westBase, index % 3);
  }
  const trip = makeTrip({ places, entries });
  const projection = buildMapProjection(trip);
  const ideas = projection.pins.filter((pin) => pin.role === "idea");
  const east = ideas.filter((pin) => pin.entryId.startsWith("east-"));
  const west = ideas.filter((pin) => pin.entryId.startsWith("west-"));
  assert.equal(east.length, 10);
  assert.equal(west.length, 5);

  assert.equal(new Set(east.map((pin) => pin.areaGroup)).size, 1);
  assert.equal(new Set(west.map((pin) => pin.areaGroup)).size, 1);
  assert.notEqual(east[0].areaGroup, west[0].areaGroup);
  assert.equal(east[0].color, AREA_PALETTE[0]);
  assert.equal(west[0].color, AREA_PALETTE[1]);
  assert.ok(east.every((pin) => pin.color === east[0].color));
  assert.ok(west.every((pin) => pin.color === west[0].color));
  assert.ok(east.every((pin) => pin.areaLabel === "Loose idea"));

  // Single-linkage bridges a 3.5 km chain into one cluster, while anything beyond 4 km splits.
  const chainTrip = makeTrip({
    places: [
      place("chain-a", "A", 35.0, 135.0),
      place("chain-b", "B", 35.0, 135.04),
      place("chain-c", "C", 35.0, 135.08),
      place("chain-far", "Far", 35.0, 135.2),
    ],
    entries: [
      entry("chain-a", { kind: "note", placeId: "chain-a" }),
      entry("chain-b", { kind: "note", placeId: "chain-b" }),
      entry("chain-c", { kind: "note", placeId: "chain-c" }),
      entry("chain-far", { kind: "note", placeId: "chain-far" }),
    ],
  });
  const chain = buildMapProjection(chainTrip).pins;
  const chainGroup = (id: string) => chain.find((pin) => pin.entryId === id)?.areaGroup;
  assert.equal(chainGroup("chain-a"), chainGroup("chain-b"));
  assert.equal(chainGroup("chain-b"), chainGroup("chain-c"));
  assert.notEqual(chainGroup("chain-a"), chainGroup("chain-far"));

  // Clustering is deterministic across repeated projections.
  assert.deepEqual(
    buildMapProjection(trip).pins.map((pin) => [pin.entryId, pin.areaGroup, pin.color]),
    projection.pins.map((pin) => [pin.entryId, pin.areaGroup, pin.color]),
  );
});

// Explicit isIdea entries stay idea pins even when scheduled inside a day, and never enter routes.
test("buildMapProjection treats isIdea entries as unnumbered, unrouted idea pins", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Lyon" },
      bucketDay("rain", "Rain ideas"),
    ],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("cafe", "Paris café", 48.861, 2.334),
      place("lyon", "Lyon", 45.764, 4.8357),
    ],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("day-idea", {
        dayId: "d1",
        placeId: "cafe",
        isIdea: true,
        title: "Scheduled idea",
      }),
      entry("loose-idea", {
        placeId: "cafe",
        isIdea: true,
        title: "Loose idea",
      }),
      entry("bucket-idea", {
        dayId: "rain",
        placeId: "cafe",
        isIdea: true,
        title: "Bucket idea",
      }),
      entry("lyon-stop", { dayId: "d1", placeId: "lyon" }),
    ],
  });

  const projection = buildMapProjection(trip);
  const ideaPins = projection.pins.filter((pin) => pin.role === "idea");
  assert.deepEqual(ideaPins.map((pin) => pin.entryId).sort(), [
    "bucket-idea",
    "day-idea",
    "loose-idea",
  ]);
  assert.ok(ideaPins.every((pin) => pin.number === undefined));
  assert.ok(ideaPins.every((pin) => pin.areaGroup !== undefined));
  assert.ok(ideaPins.every((pin) => pin.color !== undefined));

  const dayIdea = ideaPins.find((pin) => pin.entryId === "day-idea");
  assert.ok(dayIdea);
  assert.equal(dayIdea.dayId, "d1");
  assert.equal(dayIdea.areaLabel, "Day 1 · Paris");
  const looseIdea = ideaPins.find((pin) => pin.entryId === "loose-idea");
  assert.ok(looseIdea);
  assert.equal(looseIdea.areaLabel, "Loose idea");

  // Only the two real stops form the derived link; the scheduled idea stays unrouted.
  assert.equal(projection.legs.length, 1);
  assert.ok(projection.legs.every((leg) => leg.mode === "other"));
  assert.equal(projection.legs[0].fromEntryId, "paris-stop");
  assert.equal(projection.legs[0].toEntryId, "lyon-stop");

  // The land overview route also drops isIdea entries even when they carry a dayId.
  const mapData = buildMapData(trip);
  assert.equal(mapData.route.length, 2);
  assert.deepEqual(
    mapData.stops.map((stop) => stop.placeId),
    ["paris", "cafe", "lyon", "cafe", "cafe"],
  );
});

// Day focus pulls nearby ideas into scope while leaving distant ideas dimmed.
test("buildMapProjection day focus includes ideas within NEARBY_IDEA_KM of that day's stops or stays", () => {
  assert.equal(NEARBY_IDEA_KM, 15);
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Lyon" },
      bucketDay("rain", "Rain ideas"),
    ],
    places: [
      place("paris-stop-place", "Paris stop", 48.8566, 2.3522),
      place("paris-stay-place", "Paris stay", 48.93, 2.35),
      place("near-stop-place", "Near stop", 48.865, 2.36),
      place("near-stay-only-place", "Near stay only", 48.995, 2.35),
      place("lyon-place", "Lyon", 45.764, 4.8357),
    ],
    entries: [
      entry("day1-stop", { dayId: "d1", placeId: "paris-stop-place" }),
      entry("day1-stay", {
        kind: "stay",
        dayId: "d1",
        placeId: "paris-stay-place",
      }),
      entry("day1-own-idea", {
        dayId: "d1",
        placeId: "lyon-place",
        isIdea: true,
      }),
      entry("day2-stop", { dayId: "d2", placeId: "lyon-place" }),
      entry("day2-near-idea", {
        dayId: "d2",
        placeId: "near-stop-place",
        isIdea: true,
      }),
      entry("loose-near-stop", {
        placeId: "near-stop-place",
        isIdea: true,
      }),
      entry("loose-near-stay", {
        placeId: "near-stay-only-place",
        isIdea: true,
      }),
      entry("loose-far", {
        placeId: "lyon-place",
        isIdea: true,
      }),
      entry("bucket-near-stop", {
        dayId: "rain",
        placeId: "near-stop-place",
        isIdea: true,
      }),
    ],
  });

  const day1 = buildMapProjection(trip, { scopeId: "d1" });
  const pin = (id: string) => day1.pins.find((item) => item.entryId === id);
  const ownIdea = pin("day1-own-idea");
  const looseNearStop = pin("loose-near-stop");
  const looseNearStay = pin("loose-near-stay");
  const day2Near = pin("day2-near-idea");
  const bucketNear = pin("bucket-near-stop");
  const looseFar = pin("loose-far");
  assert.ok(ownIdea && looseNearStop && looseNearStay && day2Near);
  assert.ok(bucketNear && looseFar);

  assert.equal(ownIdea.inScope, true);
  assert.equal(ownIdea.nearby, undefined);
  assert.equal(looseNearStop.inScope, true);
  assert.equal(looseNearStop.nearby, true);
  assert.equal(looseNearStay.inScope, true);
  assert.equal(looseNearStay.nearby, true);
  assert.equal(day2Near.inScope, true);
  assert.equal(day2Near.nearby, true);
  assert.equal(bucketNear.inScope, true);
  assert.equal(bucketNear.nearby, true);
  assert.equal(looseFar.inScope, false);
  assert.equal(looseFar.nearby, undefined);
  assert.equal(pin("day2-stop")?.inScope, false);

  // Scope bounds include nearby ideas pulled into the focused day.
  const scoped = day1.pins.filter((item) => item.inScope);
  assert.deepEqual(day1.scopeBounds, boundsOf(scoped.map((item) => ({ x: item.x, y: item.y }))));

  // Under day 2, its own idea stays in scope without the nearby flag.
  const day2 = buildMapProjection(trip, { scopeId: "d2" });
  const day2Own = day2.pins.find((item) => item.entryId === "day2-near-idea");
  assert.ok(day2Own);
  assert.equal(day2Own.inScope, true);
  assert.equal(day2Own.nearby, undefined);

  // Bucket and inbox scopes do not apply the day-focus proximity rule.
  const bucket = buildMapProjection(trip, { scopeId: "rain" });
  assert.equal(bucket.pins.find((item) => item.entryId === "loose-near-stop")?.inScope, false);
  assert.equal(bucket.pins.find((item) => item.entryId === "bucket-near-stop")?.inScope, true);
  assert.ok(bucket.pins.every((item) => item.nearby === undefined));

  const inbox = buildMapProjection(trip, { scopeId: "inbox" });
  assert.equal(inbox.pins.find((item) => item.entryId === "day2-near-idea")?.inScope, false);
  assert.ok(inbox.pins.every((item) => item.nearby === undefined));
});

// Explicit inter-city legs suppress duplicate derived stop-to-stop links on the example trip.
test("buildMapProjection suppresses duplicate derived legs bridged by explicit transit on exampleTrip", () => {
  const projection = buildMapProjection(exampleTrip(), { showFlights: false });
  const derivedLegs = projection.legs.filter((leg) => leg.id.startsWith("link:"));
  const explicitLegs = projection.legs.filter((leg) => !leg.id.startsWith("link:"));
  assert.equal(explicitLegs.length, 15);

  const intercityDerived = derivedLegs.filter(
    (leg) =>
      (leg.fromLabel === "Louvre Museum" && leg.toLabel === "Strasbourg Cathedral") ||
      (leg.distanceKm ?? 0) > 10,
  );
  assert.deepEqual(intercityDerived, []);

  // Day 1 intra-city derived walking links remain intact.
  const hasParisWalk1 = derivedLegs.some(
    (leg) => leg.fromLabel === "Hotel Paris Lafayette" && leg.toLabel === "Bouillon Chartier",
  );
  const hasParisWalk2 = derivedLegs.some(
    (leg) => leg.fromLabel === "Bouillon Chartier" && leg.toLabel === "Louvre Museum",
  );
  assert.equal(hasParisWalk1, true);
  assert.equal(hasParisWalk2, true);

  // The outbound ferry suppresses Spice Bazaar -> Kadıköy Market, and Kadıköy Market -> Istanbul
  // spans Day 14 -> Day 15 so no cross-day derived link is drawn.
  assert.equal(
    derivedLegs.some((leg) => leg.fromLabel === "Spice Bazaar" && leg.toLabel === "Kadıköy Market"),
    false,
  );
  assert.equal(
    derivedLegs.some((leg) => leg.fromLabel === "Kadıköy Market" && leg.toLabel === "Istanbul"),
    false,
  );
});

// Same-day multi-city trips without explicit transit entries keep their derived connecting leg.
test("buildMapProjection emits derived leg between cities on the same day when no explicit transit leg exists", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
    places: [place("paris", "Paris", 48.8566, 2.3522), place("lyon", "Lyon", 45.764, 4.8357)],
    entries: [
      entry("paris-stop", { dayId: "d1", placeId: "paris" }),
      entry("lyon-stop", { dayId: "d1", placeId: "lyon" }),
    ],
  });
  const projection = buildMapProjection(trip);
  assert.equal(projection.legs.length, 1);
  assert.equal(projection.legs[0].id, "link:paris-stop:lyon-stop");
  assert.equal(projection.legs[0].fromPlaceId, "paris");
  assert.equal(projection.legs[0].toPlaceId, "lyon");
  assert.equal(projection.legs[0].dayId, "d1");
});

// Derived stop-to-stop links never bridge different days even for nearby stops; explicit legs still do.
test("buildMapProjection never draws derived links across different days", () => {
  const noExplicitTrip = makeTrip({
    days: [
      { id: "sat", title: "Saturday" },
      { id: "sun", title: "Sunday" },
    ],
    places: [
      place("aami-park", "AAMI Park", -37.8251, 144.9838),
      place("mcg", "MCG", -37.82, 144.9834),
      place("station", "Flinders Street", -37.8183, 144.9671),
    ],
    entries: [
      entry("sat-aami", { dayId: "sat", placeId: "aami-park" }),
      entry("sun-mcg", { dayId: "sun", placeId: "mcg" }),
      entry("sun-station", { dayId: "sun", placeId: "station" }),
    ],
  });
  const withoutExplicit = buildMapProjection(noExplicitTrip);
  // 1. Cross-day nearby stops (AAMI Park on Sat -> MCG on Sun, ~600m apart) produce zero derived links.
  assert.equal(
    withoutExplicit.legs.some(
      (leg) =>
        leg.id.startsWith("link:") && leg.fromPlaceId === "aami-park" && leg.toPlaceId === "mcg",
    ),
    false,
  );
  // 2. Same-day stops (MCG -> Flinders Street on Sun) still get a derived walking link.
  assert.equal(withoutExplicit.legs.length, 1);
  assert.equal(withoutExplicit.legs[0].id, "link:sun-mcg:sun-station");
  assert.equal(withoutExplicit.legs[0].dayId, "sun");
  assert.equal(withoutExplicit.legs[0].mode, "walk");

  // 3. Explicit cross-day transport legs still render normally.
  const withExplicitTrip = makeTrip({
    ...noExplicitTrip,
    entries: [
      ...noExplicitTrip.entries,
      entry("cross-day-train", {
        kind: "leg",
        dayId: "sun",
        placeId: "aami-park",
        toPlaceId: "mcg",
        mode: "train",
      }),
    ],
  });
  const withExplicit = buildMapProjection(withExplicitTrip);
  const explicit = withExplicit.legs.find((leg) => leg.id === "cross-day-train");
  assert.ok(explicit);
  assert.equal(explicit.fromPlaceId, "aami-park");
  assert.equal(explicit.toPlaceId, "mcg");
  assert.equal(explicit.mode, "train");
  assert.equal(explicit.dayId, "sun");
  assert.equal(withExplicit.legs.filter((leg) => leg.id.startsWith("link:")).length, 1);
});

// An inactive option-group explicit leg must not suppress the active derived stop-to-stop link.
test("buildMapProjection does not suppress derived leg for an inactive ghost explicit leg", () => {
  const trip = makeTrip({
    days: [{ id: "d2", title: "Day 2" }],
    places: [
      place("paris", "Paris", 48.8566, 2.3522),
      place("lyon", "Lyon", 45.764, 4.8357),
      place("gare-lyon", "Paris Gare de Lyon", 48.8443, 2.3744),
      place("part-dieu", "Lyon Part-Dieu", 45.7606, 4.8594),
    ],
    entries: [
      entry("paris-stop", { dayId: "d2", placeId: "paris" }),
      optionGroup("transit-choice", "opt-drive", { dayId: "d2" }),
      entry("opt-drive", { dayId: "d2", parentId: "transit-choice", kind: "note" }),
      entry("opt-train", { dayId: "d2", parentId: "transit-choice", kind: "note" }),
      entry("ghost-train", {
        kind: "leg",
        dayId: "d2",
        parentId: "opt-train",
        placeId: "gare-lyon",
        toPlaceId: "part-dieu",
        mode: "train",
      }),
      entry("lyon-stop", { dayId: "d2", placeId: "lyon" }),
    ],
  });
  const projection = buildMapProjection(trip);
  assert.equal(projection.legs.find((leg) => leg.id === "ghost-train")?.ghost, true);
  assert.equal(
    projection.legs.some(
      (leg) =>
        leg.id.startsWith("link:") && leg.fromPlaceId === "paris" && leg.toPlaceId === "lyon",
    ),
    true,
  );
});

// Smart flight filter hides long-haul arriving/departing bookend flights while keeping mid-trip flights visible.
test("smart flight filter hides SYD bookend flights but keeps intra-Europe flights and tight bounds", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · London" },
      { id: "d5", title: "Day 5 · Amsterdam → Berlin" },
      { id: "d7", title: "Day 7 · Berlin → Vienna" },
      { id: "d21", title: "Day 21 · Istanbul" },
    ],
    places: [
      place("syd", "Sydney", -33.8688, 151.2093),
      place("lhr", "London", 51.5074, -0.1278),
      place("ams", "Amsterdam", 52.3676, 4.9041),
      place("ber", "Berlin", 52.52, 13.405),
      place("vie", "Vienna", 48.2082, 16.3738),
      place("ist", "Istanbul", 41.0082, 28.9784),
    ],
    entries: [
      entry("arrive-syd-lhr", {
        kind: "leg",
        dayId: "d1",
        placeId: "syd",
        toPlaceId: "lhr",
        mode: "flight",
        title: "SYD → LHR",
      }),
      entry("london-stay", { kind: "stay", dayId: "d1", placeId: "lhr", title: "London hotel" }),
      entry("ams-berlin-flight", {
        kind: "leg",
        dayId: "d5",
        placeId: "ams",
        toPlaceId: "ber",
        mode: "flight",
        title: "AMS → BER",
      }),
      entry("berlin-visit", {
        kind: "visit",
        dayId: "d5",
        placeId: "ber",
        title: "Brandenburg Gate",
      }),
      entry("berlin-vienna-flight", {
        kind: "leg",
        dayId: "d7",
        placeId: "ber",
        toPlaceId: "vie",
        mode: "flight",
        title: "BER → VIE",
      }),
      entry("vienna-visit", {
        kind: "visit",
        dayId: "d7",
        placeId: "vie",
        title: "St. Stephen's Cathedral",
      }),
      entry("istanbul-visit", {
        kind: "visit",
        dayId: "d21",
        placeId: "ist",
        title: "Hagia Sophia",
      }),
      entry("depart-ist-syd", {
        kind: "leg",
        dayId: "d21",
        placeId: "ist",
        toPlaceId: "syd",
        mode: "flight",
        title: "IST → SYD",
      }),
    ],
  });

  const withoutBookends = buildMapProjection(trip, { showFlights: false });
  const hiddenLegIds = withoutBookends.legs.map((leg) => leg.id);
  assert.equal(hiddenLegIds.includes("arrive-syd-lhr"), false);
  assert.equal(hiddenLegIds.includes("depart-ist-syd"), false);
  assert.equal(hiddenLegIds.includes("ams-berlin-flight"), true);
  assert.equal(hiddenLegIds.includes("berlin-vienna-flight"), true);

  // Bounds stay tightly framed on Europe without pulling in Sydney.
  assert.ok(withoutBookends.bounds);
  const minCorner = unproject(withoutBookends.bounds.minX, withoutBookends.bounds.maxY);
  const maxCorner = unproject(withoutBookends.bounds.maxX, withoutBookends.bounds.minY);
  assert.ok(
    minCorner.lon > -5 && maxCorner.lon < 35,
    `unexpected lon span: ${minCorner.lon}..${maxCorner.lon}`,
  );
  assert.ok(
    minCorner.lat > 38 && maxCorner.lat < 55,
    `unexpected lat span: ${minCorner.lat}..${maxCorner.lat}`,
  );

  // mapTrip matches buildMapProjection behavior for world overview mode.
  const mappedNoFlights = mapTrip(trip, false);
  const mappedIds = mappedNoFlights.entries.map((item) => item.id);
  assert.equal(mappedIds.includes("arrive-syd-lhr"), false);
  assert.equal(mappedIds.includes("depart-ist-syd"), false);
  assert.equal(mappedIds.includes("ams-berlin-flight"), true);
  assert.equal(mappedIds.includes("berlin-vienna-flight"), true);
  assert.equal(
    mappedNoFlights.places.some((p) => p.id === "syd"),
    false,
  );

  // With showFlights: true, all 4 flights are visible in both projections.
  const withAllFlights = buildMapProjection(trip, { showFlights: true });
  for (const id of [
    "arrive-syd-lhr",
    "ams-berlin-flight",
    "berlin-vienna-flight",
    "depart-ist-syd",
  ]) {
    assert.equal(
      withAllFlights.legs.some((leg) => leg.id === id),
      true,
    );
    assert.equal(
      mapTrip(trip, true).entries.some((item) => item.id === id),
      true,
    );
  }
});

// Transit-day flights, bucket-day flights, and single-day external hub flights are bookends;
// short or internal first-day flights stay visible when showFlights is false.
test("smart flight filter classifies transit days, bucket days, and first-day regional flights", () => {
  const trip = makeTrip({
    days: [
      { id: "transit-in", title: "Transit · Sydney → London" },
      { id: "d1", title: "Day 1 · London" },
      { id: "d2", title: "Day 2 · Nice" },
      bucketDay("bucket", "Ideas"),
    ],
    places: [
      place("syd", "Sydney", -33.8688, 151.2093),
      place("lhr", "London", 51.5074, -0.1278),
      place("par", "Paris", 48.8566, 2.3522),
      place("nce", "Nice", 43.7102, 7.262),
    ],
    entries: [
      entry("transit-flight", {
        kind: "leg",
        dayId: "transit-in",
        placeId: "syd",
        toPlaceId: "lhr",
        mode: "flight",
      }),
      entry("london-visit", { dayId: "d1", placeId: "lhr" }),
      entry("short-regional-flight", {
        kind: "leg",
        dayId: "d1",
        placeId: "par",
        toPlaceId: "nce",
        mode: "flight",
      }),
      entry("nice-visit", { dayId: "d2", placeId: "nce" }),
      entry("bucket-flight", {
        kind: "leg",
        dayId: "bucket",
        placeId: "lhr",
        toPlaceId: "par",
        mode: "flight",
      }),
    ],
  });

  const mapped = mapTrip(trip, false);
  const ids = mapped.entries.map((item) => item.id);
  assert.equal(ids.includes("transit-flight"), false);
  assert.equal(ids.includes("bucket-flight"), false);
  assert.equal(ids.includes("short-regional-flight"), true);

  const projection = buildMapProjection(trip, { showFlights: false });
  assert.equal(
    projection.legs.some((leg) => leg.id === "transit-flight"),
    false,
  );
  assert.equal(
    projection.legs.some((leg) => leg.id === "short-regional-flight"),
    true,
  );

  // Single-day trip with long-haul flight from an external hub hides the bookend flight.
  const oneDay = makeTrip({
    days: [{ id: "only", title: "Day 1 · Tokyo" }],
    places: [place("syd", "Sydney", -33.8688, 151.2093), place("tyo", "Tokyo", 35.6762, 139.6503)],
    entries: [
      entry("one-day-flight", {
        kind: "leg",
        dayId: "only",
        placeId: "syd",
        toPlaceId: "tyo",
        mode: "flight",
      }),
      entry("tokyo-visit", { dayId: "only", placeId: "tyo" }),
    ],
  });
  assert.equal(
    buildMapProjection(oneDay, { showFlights: false }).legs.some(
      (leg) => leg.id === "one-day-flight",
    ),
    false,
  );
  assert.equal(
    buildMapProjection(oneDay, { showFlights: true }).legs.some(
      (leg) => leg.id === "one-day-flight",
    ),
    true,
  );

  // First-day long-haul flight stays visible when both endpoints have non-flight visits.
  const bothVisited = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · London" },
      { id: "d2", title: "Day 2 · New York" },
    ],
    places: [place("lhr", "London", 51.5074, -0.1278), place("nyc", "New York", 40.7128, -74.006)],
    entries: [
      entry("london-visit", { dayId: "d1", placeId: "lhr" }),
      entry("transatlantic", {
        kind: "leg",
        dayId: "d1",
        placeId: "lhr",
        toPlaceId: "nyc",
        mode: "flight",
      }),
      entry("nyc-visit", { dayId: "d2", placeId: "nyc" }),
    ],
  });
  assert.equal(
    buildMapProjection(bothVisited, { showFlights: false }).legs.some(
      (leg) => leg.id === "transatlantic",
    ),
    true,
  );
});
