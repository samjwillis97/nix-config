// Tests street-map logic: stop grouping, projected roles, scope dimming, leg styling, dateline alignment, safe links and offline tile tracking.
import test from "node:test";
import assert from "node:assert/strict";
import type { Entry, Place, Trip } from "../src/types.ts";
import { distanceKm, estimateLegMinutes, formatDurationMin } from "../src/mapsLinks.ts";
import { fillPinDisc, markerZOffset } from "../src/street/markers.ts";
import { buildLegPopupContent, buildPlacePopupContent } from "../src/street/popups.ts";
import { extractProposalGhostPins, legVisualFeatures } from "../src/street/geometry.ts";
import type { MapStop, ProjectedLeg } from "../src/geo.ts";
import { buildMapData, buildMapProjection, normalizeLon, shouldFitMapCamera } from "../src/geo.ts";
import {
  GHOST_OPACITY,
  INITIAL_TILE_HEALTH,
  OUT_OF_SCOPE_OPACITY,
  TILE_ERROR_THRESHOLD,
  alignLonToReference,
  arcLatLngs,
  describeProjectedPin,
  describeStop,
  directionsUrl,
  groupMapStops,
  groupProjectedPins,
  legVisualStyle,
  pinOpacity,
  resolveDerivedLegModes,
  stayMarkerOffset,
  tileFailed,
  tileLoaded,
  validCoordinates,
  worldPointToLatLng,
} from "../src/StreetMap.ts";

function makeTrip(
  parts: Partial<Pick<Trip, "days" | "entries" | "places" | "proposals">> = {},
): Trip {
  return {
    id: "trip-1",
    revision: 1,
    title: "Test trip",
    currency: "EUR",
    days: parts.days ?? [],
    entries: parts.entries ?? [],
    places: parts.places ?? [],
    ...(parts.proposals !== undefined ? { proposals: parts.proposals } : {}),
  };
}

function stop(
  id: string,
  placeId: string,
  lat: number,
  lon: number,
  title = id,
  label = placeId,
): MapStop {
  const x = ((lon + 180) / 360) * 1000;
  const y = ((90 - lat) / 180) * 500;
  return {
    id,
    number: 1,
    title,
    label,
    placeId,
    lat,
    lon,
    x,
    y,
  };
}

// Identical and nearby places share one numbered marker while distant places stay separate.
test("groupMapStops groups identical and nearby stops and cycles selection", () => {
  const stops = [
    stop("a", "p1", 48.8566, 2.3522, "Arrive", "Paris"),
    stop("b", "p2", 48.8568, 2.3524, "Dinner", "Paris dinner"),
    stop("c", "p3", 45.764, 4.8357, "Lyon", "Lyon"),
    stop("d", "p1", 48.8566, 2.3522, "Return", "Paris"),
  ];
  const groups = groupMapStops(stops, "");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].number, 1);
  assert.equal(groups[1].number, 2);
  assert.deepEqual(
    groups[0].stops.map((item) => item.id),
    ["a", "b", "d"],
  );
  assert.equal(groups[0].targetId, "a");
  assert.equal(groups[0].selected, null);

  // Selecting a member keeps its group highlighted and advances to the next visit on click.
  const selected = groupMapStops(stops, "a");
  assert.equal(selected[0].selected?.id, "a");
  assert.equal(selected[0].targetId, "b");
  assert.equal(groupMapStops(stops, "b")[0].targetId, "d");
  assert.equal(groupMapStops(stops, "d")[0].targetId, "a");

  // A larger threshold can merge two otherwise separate places.
  const merged = groupMapStops(stops, "", 500_000);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].stops.length, 4);
});

// World points from geo.ts keep unwrapped longitudes across the antimeridian so routes stay short.
test("worldPointToLatLng preserves an unwrapped dateline frame", () => {
  const days = [{ id: "d1", title: "Day 1" }];
  const places: Place[] = [
    { id: "p1", name: "Taveuni", lat: -16.8, lon: 179.9 },
    { id: "p2", name: "Apia", lat: -13.8, lon: -171.8 },
  ];
  const entries: Entry[] = [
    {
      id: "e1",
      kind: "visit",
      title: "Taveuni",
      dayId: "d1",
      placeId: "p1",
      toPlaceId: "p2",
    },
    { id: "e2", kind: "visit", title: "Apia", dayId: "d1", placeId: "p2" },
  ];
  const trip = makeTrip({ days, places, entries });
  const map = buildMapData(trip);
  assert.equal(map.route.length, 2);
  const route = map.route.map(worldPointToLatLng);
  assert.ok(Math.abs(route[0][1] - 179.9) < 1e-4);
  assert.ok(Math.abs(route[1][1] - (-171.8 + 360)) < 1e-4);
  assert.ok(Math.abs(route[1][1] - route[0][1]) < 20);
  assert.ok(Math.abs(route[0][0] - -16.8) < 1e-4);

  // buildMapProjection preserves the same unwrapped frame on derived legs.
  const projection = buildMapProjection(trip);
  assert.equal(projection.legs.length, 1);
  const from = worldPointToLatLng({
    x: projection.legs[0].fromX,
    y: projection.legs[0].fromY,
  });
  const to = worldPointToLatLng({
    x: projection.legs[0].toX,
    y: projection.legs[0].toY,
  });
  assert.ok(Math.abs(to[1] - from[1]) < 20);
});

// Search and clicked pins align to the map's current longitude frame.
test("alignLonToReference chooses the nearest longitude copy", () => {
  assert.equal(alignLonToReference(-171.8, 184), 188.2);
  assert.ok(Math.abs(alignLonToReference(179.9, 184) - 179.9) < 1e-9);
  assert.ok(Math.abs(alignLonToReference(-179, 184) - 181) < 1e-9);
  assert.ok(Math.abs(alignLonToReference(2.35, 0) - 2.35) < 1e-9);
});

// Invalid coordinates are rejected and valid longitudes normalize into [-180, 180).
test("validCoordinates rejects non-finite and out-of-range values", () => {
  assert.deepEqual(validCoordinates(48.8566, 2.3522), {
    lat: 48.8566,
    lon: 2.3522,
  });
  assert.deepEqual(validCoordinates(10, 190), { lat: 10, lon: -170 });
  assert.equal(validCoordinates(91, 2), null);
  assert.equal(validCoordinates(-91, 2), null);
  assert.equal(validCoordinates(Number.NaN, 2), null);
  assert.equal(validCoordinates(10, Number.POSITIVE_INFINITY), null);
  assert.equal(validCoordinates(null, 2), null);
  assert.equal(normalizeLon(180), validCoordinates(0, 180)?.lon);
});

// Directions links use numeric coordinates only and escape the query value safely.
test("directionsUrl builds a Google Maps directions link from numbers", () => {
  assert.equal(
    directionsUrl(48.8566, 2.3522),
    "https://www.google.com/maps/dir/?api=1&destination=48.8566,2.3522",
  );
  assert.equal(
    directionsUrl(-33.8688, 151.2093),
    "https://www.google.com/maps/dir/?api=1&destination=-33.8688,151.2093",
  );
  assert.equal(
    directionsUrl(10, 190),
    "https://www.google.com/maps/dir/?api=1&destination=10,-170",
  );
});

// Repeated tile errors report offline once per failure streak, and a loaded tile resets the streak.
test("tile failures emit once per streak and reset after a successful tile", () => {
  let health = INITIAL_TILE_HEALTH;
  for (let index = 1; index < TILE_ERROR_THRESHOLD; index += 1) {
    const outcome = tileFailed(health);
    health = outcome.state;
    assert.equal(outcome.offline, false);
  }
  const first = tileFailed(health);
  assert.equal(first.offline, true);
  health = first.state;
  // A fourth failure in the same streak must not emit a second Offline event.
  const repeated = tileFailed(health);
  assert.equal(repeated.offline, false);
  health = repeated.state;

  health = tileLoaded();
  assert.equal(health.errors, 0);
  assert.equal(health.reported, false);

  let again = INITIAL_TILE_HEALTH;
  for (let index = 0; index < TILE_ERROR_THRESHOLD; index += 1) {
    again = tileFailed(again).state;
  }
  assert.equal(again.reported, true);
});

// Place details prioritize the place name, keep visit text separate and never alter markup characters.
test("describeStop derives safe popup text from the trip", () => {
  const place: Place = {
    id: "p1",
    name: "Paris",
    address: "Gare de Lyon",
    lat: 48.8443,
    lon: 2.3744,
  };
  const day = { id: "d1", title: "Day 1" };
  const entry: Entry = {
    id: "e1",
    kind: "visit",
    title: "Arrive in <Paris>",
    note: "Meet at the clock  & bring tickets",
    dayId: "d1",
    placeId: "p1",
    time: "18:00",
  };
  const trip = makeTrip({ days: [day], entries: [entry], places: [place] });
  const map = buildMapData(trip);
  const details = describeStop(trip, map.stops[0]);
  assert.equal(details.kicker, "Stop 1");
  assert.equal(details.title, "Paris");
  assert.equal(details.visit, "Arrive in <Paris>");
  assert.equal(details.note, "Meet at the clock  & bring tickets");
  assert.equal(details.address, "Gare de Lyon");
  assert.match(details.meta, /Day 1/);
  assert.match(details.meta, /18:00/);
  assert.equal(
    details.directions,
    "https://www.google.com/maps/dir/?api=1&destination=48.8443,2.3744",
  );

  // Fallbacks use the entry title, then the stop label.
  const titleOnly = makeTrip({
    entries: [{ id: "e2", kind: "visit", title: "Louvre", placeId: "p2" }],
    places: [{ id: "p2", name: "  ", lat: 48.8606, lon: 2.3376 }],
  });
  const stopOnly = buildMapData(titleOnly).stops[0];
  assert.equal(describeStop(titleOnly, stopOnly).title, "Louvre");
  assert.equal(
    describeStop(makeTrip(), {
      ...stopOnly,
      title: "Market",
      label: "Old town",
    }).title,
    "Market",
  );
});

// Out-of-scope dimming always overrides ghost opacity while active roles stay fully opaque.
test("pinOpacity applies scope dimming and ghost translucency", () => {
  assert.equal(pinOpacity({ role: "stop", inScope: true }), 1);
  assert.equal(pinOpacity({ role: "stay", inScope: true }), 1);
  assert.equal(pinOpacity({ role: "idea", inScope: true }), 1);
  assert.equal(pinOpacity({ role: "option-inactive", inScope: true }), GHOST_OPACITY);
  assert.equal(pinOpacity({ role: "stop", inScope: false }), OUT_OF_SCOPE_OPACITY);
  assert.equal(pinOpacity({ role: "option-inactive", inScope: false }), OUT_OF_SCOPE_OPACITY);
});

// Legs map each transit mode, ghost flag, and scope flag to distinct cartographic styles.
test("legVisualStyle differentiates modes, ghost legs, and out-of-scope dimming", () => {
  const walk = legVisualStyle({ mode: "walk", ghost: false, inScope: true });
  assert.equal(walk.dashArray, "2 6");
  assert.equal(walk.curved, false);
  assert.equal(walk.showCasing, true);

  const cycle = legVisualStyle({ mode: "cycle", ghost: false, inScope: true });
  assert.equal(cycle.dashArray, "6 5");
  assert.equal(cycle.curved, false);

  const drive = legVisualStyle({ mode: "drive", ghost: false, inScope: true });
  assert.equal(drive.dashArray, null);
  assert.equal(drive.curved, false);

  const train = legVisualStyle({ mode: "train", ghost: false, inScope: true });
  assert.equal(train.dashArray, "10 4 2 4");

  const flight = legVisualStyle({
    mode: "flight",
    ghost: false,
    inScope: true,
  });
  assert.equal(flight.curved, true);
  assert.equal(flight.showCasing, false);
  assert.ok(flight.dashArray !== null);

  const ghost = legVisualStyle({ mode: "drive", ghost: true, inScope: true });
  assert.equal(ghost.opacity, GHOST_OPACITY);
  assert.equal(ghost.showCasing, false);
  assert.ok(ghost.dashArray !== null);

  const dimmed = legVisualStyle({ mode: "walk", ghost: false, inScope: false });
  assert.equal(dimmed.opacity, OUT_OF_SCOPE_OPACITY);
  assert.equal(dimmed.showCasing, false);
});

// Flight arcs keep endpoints exact, curve gently off the chord, and handle zero distance.
test("arcLatLngs builds a smooth curve between distant coordinates", () => {
  const from: [number, number] = [35.6762, 139.6503];
  const to: [number, number] = [37.7749, -122.4194 + 360];
  const arc = arcLatLngs(from, to, 12);
  assert.equal(arc.length, 13);
  assert.deepEqual(arc[0], from);
  assert.deepEqual(arc[arc.length - 1], to);
  const mid = arc[6];
  const chordMidLat = (from[0] + to[0]) / 2;
  assert.ok(Math.abs(mid[0] - chordMidLat) > 0.5);

  const same = arcLatLngs(from, from);
  assert.deepEqual(same, [from, from]);
});

// Projected pin grouping keeps stays, ideas, ghosts, and out-of-scope stops distinct while merging nearby in-scope stops.
test("groupProjectedPins preserves roles and scope visibility and cycles visits", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
    ],
    places: [
      { id: "p1", name: "Louvre", lat: 48.8606, lon: 2.3376 },
      { id: "p2", name: "Hotel", lat: 48.8608, lon: 2.3378 },
      // Distant idea outside NEARBY_IDEA_KM so day-scope dimming applies.
      { id: "p3", name: "Idea Spot", lat: 45.764, lon: 4.8357 },
      // Nearby idea within NEARBY_IDEA_KM of Day 1 stays visible when Day 1 is focused.
      { id: "p4", name: "Nearby Cafe", lat: 48.8615, lon: 2.34 },
    ],
    entries: [
      {
        id: "s1",
        kind: "visit",
        title: "Morning Louvre",
        dayId: "d1",
        placeId: "p1",
      },
      {
        id: "s2",
        kind: "visit",
        title: "Afternoon Louvre",
        dayId: "d1",
        placeId: "p1",
      },
      {
        id: "s3",
        kind: "visit",
        title: "Return Day 2",
        dayId: "d2",
        placeId: "p1",
      },
      { id: "st1", kind: "stay", title: "Night 1", dayId: "d1", placeId: "p2" },
      { id: "i1", kind: "visit", title: "Far cafe", placeId: "p3" },
      { id: "i2", kind: "visit", title: "Nearby cafe", placeId: "p4" },
      {
        id: "g1",
        kind: "group",
        title: "Afternoon choice",
        dayId: "d1",
        activeOptionId: "optA",
      },
      {
        id: "optA",
        kind: "visit",
        title: "Option A",
        dayId: "d1",
        parentId: "g1",
        placeId: "p1",
      },
      {
        id: "optB",
        kind: "visit",
        title: "Option B",
        dayId: "d1",
        parentId: "g1",
        placeId: "p2",
      },
    ],
  });

  const projection = buildMapProjection(trip, { scopeId: "d1" });
  const groups = groupProjectedPins(projection.pins, "s1");

  // Stay, idea, inactive option, and out-of-scope Day 2 stop must remain separate groups.
  assert.ok(groups.some((g) => g.role === "stay" && g.inScope));
  assert.ok(groups.some((g) => g.role === "idea" && !g.inScope));
  assert.ok(groups.some((g) => g.role === "option-inactive" && g.inScope));
  assert.ok(groups.some((g) => g.role === "stop" && !g.inScope));

  const day1StopGroup = groups.find((g) => g.role === "stop" && g.inScope);
  assert.ok(day1StopGroup !== undefined);
  assert.equal(day1StopGroup.selectedId, "s1");
  assert.equal(day1StopGroup.targetId, "s2");
  assert.deepEqual(day1StopGroup.visitIds, ["s1", "s2", "optA"]);

  // describeProjectedPin reports role-specific kickers and selected visit metadata.
  const stayPin = projection.pins.find((p) => p.role === "stay")!;
  assert.equal(describeProjectedPin(trip, stayPin).kicker, "Stay");
  const ideaPin = projection.pins.find((p) => p.role === "idea")!;
  assert.equal(describeProjectedPin(trip, ideaPin).kicker, "Idea");
  const ghostPin = projection.pins.find((p) => p.role === "option-inactive")!;
  assert.equal(describeProjectedPin(trip, ghostPin).kicker, "Option · inactive");
  const stopPin = projection.pins.find((p) => p.role === "stop" && p.inScope)!;
  const secondVisitDetails = describeProjectedPin(trip, stopPin, "s2", 3);
  assert.equal(secondVisitDetails.kicker, "Stop 1 · 3 visits");
  assert.equal(secondVisitDetails.visit, "Afternoon Louvre");
});

// Camera auto-fit triggers only on mount, first located pin, or flight visibility changes.
test("shouldFitMapCamera stays calm across scope and edit updates", () => {
  assert.equal(shouldFitMapCamera(null, { hasLocations: true, flights: true }), true);
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: false, flights: true },
      { hasLocations: true, flights: true },
    ),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: true },
      { hasLocations: true, flights: false },
    ),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: true },
      { hasLocations: true, flights: true },
    ),
    false,
  );
});

// Derived inter-city link legs inherit the actual transit mode when a trip leg connects nearby stations.
test("resolveDerivedLegModes derives train mode from matching inter-city station leg", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Strasbourg" },
    ],
    places: [
      { id: "p-louvre", name: "Louvre", lat: 48.8606, lon: 2.3376 },
      { id: "p-est", name: "Gare de l'Est", lat: 48.8768, lon: 2.3592 },
      { id: "p-sgare", name: "Gare de Strasbourg", lat: 48.5851, lon: 7.734 },
      { id: "p-cath", name: "Cathedral", lat: 48.5819, lon: 7.751 },
    ],
    entries: [
      {
        id: "v1",
        kind: "visit",
        title: "Louvre",
        dayId: "d1",
        placeId: "p-louvre",
      },
      {
        id: "leg1",
        kind: "leg",
        title: "TGV",
        dayId: "d2",
        placeId: "p-est",
        toPlaceId: "p-sgare",
        mode: "train",
      },
      {
        id: "v2",
        kind: "visit",
        title: "Cathedral",
        dayId: "d2",
        placeId: "p-cath",
      },
    ],
  });
  // buildMapProjection now suppresses the duplicate derived link, so exercise resolveDerivedLegModes
  // directly with a generic derived link connecting the two stops.
  const projection = buildMapProjection(trip);
  assert.equal(
    projection.legs.some((leg) => leg.id.startsWith("link:")),
    false,
  );
  const v1 = projection.pins.find((pin) => pin.entryId === "v1");
  const v2 = projection.pins.find((pin) => pin.entryId === "v2");
  assert.ok(v1 && v2);
  const derived: ProjectedLeg[] = [
    {
      id: `link:${v1.id}:${v2.id}`,
      fromX: v1.x,
      fromY: v1.y,
      toX: v2.x,
      toY: v2.y,
      fromLat: v1.lat,
      fromLon: v1.lon,
      toLat: v2.lat,
      toLon: v2.lon,
      fromPlaceId: v1.placeId,
      toPlaceId: v2.placeId,
      mode: "other",
      inScope: true,
      ghost: false,
      distanceKm: distanceKm(v1, v2),
      estimatedMin: estimateLegMinutes(distanceKm(v1, v2), "other"),
    },
  ];
  const resolved = resolveDerivedLegModes(derived, trip);
  assert.ok(resolved.length >= 1);
  assert.equal(resolved[0].mode, "train");
  // Derived leg duration must be recomputed using train speed (~4h 24m), not "other" speed (~7h 58m).
  const expectedMin = estimateLegMinutes(
    distanceKm(
      { lat: resolved[0].fromLat, lon: resolved[0].fromLon },
      { lat: resolved[0].toLat, lon: resolved[0].toLon },
    ),
    "train",
  );
  assert.ok(
    Math.abs((resolved[0].estimatedMin ?? 0) - expectedMin) < 1,
    `expected ~${formatDurationMin(expectedMin)}, got ${formatDurationMin(resolved[0].estimatedMin ?? 0)}`,
  );
  assert.notEqual(formatDurationMin(resolved[0].estimatedMin ?? 0), "7h 58m");
});

// Outbound and return flights curve to opposite sides of the chord so round-trip arcs separate cleanly.
test("arcLatLngs bends outbound and return flights to opposite sides", () => {
  const sydney: [number, number] = [-33.87, 151.21];
  const paris: [number, number] = [48.86, 2.35];
  const outbound = arcLatLngs(sydney, paris, 12);
  const inbound = arcLatLngs(paris, sydney, 12);
  const outMid = outbound[6];
  const inMid = inbound[6];
  const chordMidLat = (sydney[0] + paris[0]) / 2;
  assert.ok(
    (outMid[0] - chordMidLat) * (inMid[0] - chordMidLat) < 0,
    `expected opposite arc curvature around ${chordMidLat}, got ${outMid[0]} and ${inMid[0]}`,
  );
  assert.ok(Math.abs(outMid[0] - inMid[0]) > 10);
});

// Co-located stays receive a diagonal pixel offset and earlier stops stack above later stops.
test("stayMarkerOffset nudges co-located stays and markerZOffset prioritizes earlier stops", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1 · Paris" }],
    places: [
      { id: "hotel", name: "Hotel Paris Lafayette", lat: 48.876, lon: 2.352 },
      { id: "louvre", name: "Louvre", lat: 48.8606, lon: 2.3376 },
    ],
    entries: [
      { id: "v1", kind: "visit", title: "Check in", dayId: "d1", placeId: "hotel" },
      { id: "s1", kind: "stay", title: "Night 1", dayId: "d1", placeId: "hotel" },
      { id: "v2", kind: "visit", title: "Louvre", dayId: "d1", placeId: "louvre" },
    ],
  });
  const projection = buildMapProjection(trip);
  const groups = groupProjectedPins(projection.pins, "");
  const stayGroup = groups.find((g) => g.role === "stay")!;
  const stop1Group = groups.find((g) => g.role === "stop" && g.number === 1)!;
  const stop2Group = groups.find((g) => g.role === "stop" && g.number === 2)!;

  const offset = stayMarkerOffset(stayGroup, groups);
  assert.ok(offset[0] !== 0 && offset[1] !== 0);
  assert.deepEqual(stayMarkerOffset(stop1Group, groups), [0, 0]);
  assert.ok(markerZOffset(stop1Group) > markerZOffset(stop2Group));
  assert.ok(markerZOffset(stayGroup, true) > markerZOffset(stop1Group));
});

test("extractProposalGhostPins extracts geotagged place.add ops and filters by active scope day", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Strasbourg" },
    ],
    entries: [{ id: "e1", kind: "visit", title: "Louvre", dayId: "d1" }],
    proposals: [
      {
        id: "p1",
        authorLabel: "Claude",
        title: "Add Montmartre",
        targetDayId: "d1",
        createdAt: "2027-04-01T10:00:00.000Z",
        actions: [
          { op: "place.add", place: { id: "pl1", name: "Sacré-Cœur", lat: 48.8867, lon: 2.3431 } },
          { op: "place.add", place: { id: "pl-nocoord", name: "No coords" } },
        ],
      },
      {
        id: "p2",
        authorLabel: "Planner",
        title: "Add Petite France",
        targetDayId: "d2",
        createdAt: "2027-04-01T10:05:00.000Z",
        actions: [
          { op: "place.add", place: { id: "pl2", name: "Petite France", lat: 48.581, lon: 7.741 } },
        ],
      },
      {
        id: "p3",
        authorLabel: "Atlas",
        title: "Trip-wide stop",
        createdAt: "2027-04-01T10:10:00.000Z",
        actions: [
          { op: "place.add", place: { id: "pl3", name: "Café Central", lat: 48.21, lon: 16.365 } },
        ],
      },
    ],
  });

  const allPins = extractProposalGhostPins(trip, "");
  assert.deepEqual(
    allPins.map((pin) => pin.label),
    [
      "Suggested by Claude: Sacré-Cœur",
      "Suggested by Planner: Petite France",
      "Suggested by Atlas: Café Central",
    ],
  );

  const day1Pins = extractProposalGhostPins(trip, "d1");
  assert.deepEqual(
    day1Pins.map((pin) => pin.placeId),
    ["pl1", "pl3"],
  );

  const entry1Pins = extractProposalGhostPins(trip, "e1");
  assert.deepEqual(
    entry1Pins.map((pin) => pin.placeId),
    ["pl1", "pl3"],
  );
});

interface FakeNode {
  tagName: string;
  className: string;
  type: string;
  href: string;
  target: string;
  rel: string;
  textContent: string;
  attrs: Record<string, string>;
  styles: Record<string, string>;
  children: FakeNode[];
  style: {
    setProperty(k: string, v: string): void;
    removeProperty(k: string): void;
  };
  setAttribute(k: string, v: string): void;
  appendChild(child: FakeNode): FakeNode;
  append(...nodes: FakeNode[]): void;
  addEventListener(): void;
}

function makeFakeDoc(): Document {
  const makeNode = (tagName: string): FakeNode => {
    const node: FakeNode = {
      tagName,
      className: "",
      type: "",
      href: "",
      target: "",
      rel: "",
      textContent: "",
      attrs: {},
      styles: {},
      children: [],
      style: {
        setProperty(k: string, v: string) {
          node.styles[k] = v;
        },
        removeProperty(k: string) {
          delete node.styles[k];
        },
      },
      setAttribute(k: string, v: string) {
        node.attrs[k] = v;
        if (k === "class") {
          node.className = v;
        }
      },
      appendChild(child: FakeNode) {
        node.children.push(child);
        return child;
      },
      append(...nodes: FakeNode[]) {
        node.children.push(...nodes);
      },
      addEventListener() {},
    };
    return node;
  };
  return {
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeNode(tag),
  } as unknown as Document;
}

function collectText(node: FakeNode): string {
  return node.textContent + node.children.map(collectText).join("");
}

function findFirst(node: FakeNode, predicate: (n: FakeNode) => boolean): FakeNode | undefined {
  if (predicate(node)) {
    return node;
  }
  for (const child of node.children) {
    const found = findFirst(child, predicate);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

test("fillPinDisc renders monochrome 1.5px SVG icons with zero emoji for stay and idea pins", () => {
  const doc = makeFakeDoc();
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
    places: [
      { id: "p-hotel", name: "Hotel", lat: 48.86, lon: 2.35 },
      { id: "p-food", name: "Bistro", lat: 48.861, lon: 2.351 },
      { id: "p-train", name: "Gare de Lyon", lat: 48.844, lon: 2.374 },
      { id: "p-flight", name: "CDG", lat: 49.009, lon: 2.548 },
      { id: "p-note", name: "Park", lat: 48.862, lon: 2.352 },
    ],
    entries: [
      { id: "s1", kind: "stay", title: "Hotel", dayId: "d1", placeId: "p-hotel" },
      { id: "i1", kind: "meal", title: "Bistro", placeId: "p-food" },
      { id: "i2", kind: "leg", mode: "train", title: "TGV", placeId: "p-train" },
      { id: "i3", kind: "leg", mode: "flight", title: "AF168", placeId: "p-flight" },
      { id: "i4", kind: "note", title: "Park", placeId: "p-note" },
    ],
  });
  const projection = buildMapProjection(trip);
  const groups = groupProjectedPins(projection.pins, "");
  const emojiRe = /\p{Extended_Pictographic}/u;

  for (const role of ["stay", "idea"] as const) {
    const matches = groups.filter((g) => g.role === role);
    assert.ok(matches.length > 0, `expected ${role} pins`);
    for (const group of matches) {
      const entry = trip.entries.find((e) => e.id === group.primaryPin.entryId);
      const disc = doc.createElement("span") as unknown as FakeNode;
      fillPinDisc(doc, disc as unknown as HTMLElement, group, entry?.mode);
      const svg = findFirst(disc, (n) => n.tagName === "svg");
      assert.ok(svg !== undefined, `expected inline svg on ${role} pin ${group.primaryPin.title}`);
      assert.equal(svg.attrs["stroke"], "currentColor");
      assert.equal(svg.attrs["stroke-width"], "1.5");
      assert.equal(svg.attrs["fill"], "none");
      assert.ok(svg.children.length > 0, `expected svg primitives on ${group.primaryPin.title}`);
      const text = collectText(disc);
      assert.equal(
        emojiRe.test(text),
        false,
        `expected no emoji text on ${role} pin ${group.primaryPin.title}, got "${text}"`,
      );
    }
  }
});

test("street popups render monochrome 1.5px SVG kickers with zero emoji characters", () => {
  const doc = makeFakeDoc();
  const emojiRe = /\p{Extended_Pictographic}/u;
  const modes = ["walk", "cycle", "drive", "train", "flight", "ferry", "bus", "other"] as const;
  for (const mode of modes) {
    const leg: ProjectedLeg = {
      id: `leg-${mode}`,
      fromX: 0,
      fromY: 0,
      toX: 1,
      toY: 1,
      fromLat: 48.8566,
      fromLon: 2.3522,
      toLat: 48.8606,
      toLon: 2.3376,
      fromLabel: "Start",
      toLabel: "End",
      mode,
      color: "#2563eb",
      ghost: false,
      inScope: true,
    };
    const root = buildLegPopupContent(
      doc,
      leg,
      () => {},
      () => {},
    ) as unknown as FakeNode;
    const kicker = findFirst(root, (n) => n.className === "street-popup__kicker");
    assert.ok(kicker !== undefined);
    const svg = findFirst(kicker, (n) => n.tagName === "svg");
    assert.ok(svg !== undefined, `expected svg icon in leg popup kicker for ${mode}`);
    assert.equal(svg.attrs["stroke"], "currentColor");
    assert.equal(svg.attrs["stroke-width"], "1.5");
    assert.equal(emojiRe.test(collectText(kicker)), false);
  }

  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
    places: [
      { id: "p-stay", name: "Grand Hotel", lat: 48.86, lon: 2.35 },
      { id: "p-idea", name: "Ramen Bar", lat: 48.861, lon: 2.351 },
    ],
    entries: [
      { id: "e-stay", kind: "stay", title: "Grand Hotel", dayId: "d1", placeId: "p-stay" },
      { id: "e-idea", kind: "meal", title: "Ramen Bar", placeId: "p-idea" },
    ],
  });
  const projection = buildMapProjection(trip);
  for (const role of ["stay", "idea"] as const) {
    const pin = projection.pins.find((p) => p.role === role)!;
    const root = buildPlacePopupContent(
      doc,
      trip,
      pin,
      undefined,
      pin.entryId,
      () => {},
      () => {},
    ) as unknown as FakeNode;
    const kicker = findFirst(root, (n) => n.className === "street-popup__kicker");
    assert.ok(kicker !== undefined);
    const svg = findFirst(kicker, (n) => n.tagName === "svg");
    assert.ok(svg !== undefined, `expected svg icon in place popup kicker for ${role}`);
    assert.equal(svg.attrs["stroke"], "currentColor");
    assert.equal(svg.attrs["stroke-width"], "1.5");
    assert.equal(emojiRe.test(collectText(kicker)), false);
  }
});

test("legVisualFeatures softly dims legs from non-active days when scrollDayId is set", () => {
  const legs: ProjectedLeg[] = [
    {
      id: "leg-d1",
      fromX: 0,
      fromY: 0,
      toX: 1,
      toY: 1,
      fromLat: 48.86,
      fromLon: 2.35,
      toLat: 48.87,
      toLon: 2.36,
      mode: "walk",
      dayId: "d1",
      ghost: false,
      inScope: true,
    },
    {
      id: "leg-d2",
      fromX: 2,
      fromY: 2,
      toX: 3,
      toY: 3,
      fromLat: 48.58,
      fromLon: 7.75,
      toLat: 48.59,
      toLon: 7.76,
      mode: "walk",
      dayId: "d2",
      ghost: false,
      inScope: true,
    },
  ];
  const full = legVisualFeatures(legs, "", "", "light", "");
  assert.equal(full.legs.features[0]?.properties.opacity, 0.92);
  assert.equal(full.legs.features[1]?.properties.opacity, 0.92);

  const scrolled = legVisualFeatures(legs, "", "", "light", "d1");
  assert.equal(scrolled.legs.features[0]?.properties.opacity, 0.92);
  assert.equal(scrolled.legs.features[0]?.properties.showCasing, 1);
  assert.ok((scrolled.legs.features[1]?.properties.opacity ?? 1) < 0.4);
  assert.equal(scrolled.legs.features[1]?.properties.showCasing, 0);
});
