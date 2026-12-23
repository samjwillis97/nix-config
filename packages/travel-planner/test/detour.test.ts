// Tests detour preview scoring, consecutive-city dedupe, ranking and booked-anchor warnings.
import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Place, Trip } from "../src/types.ts";
import type { RouteBranchStop } from "../src/detour.ts";
import {
  formatBranchLabel,
  listBranchAnchorDays,
  previewDetour,
  previewRouteBranch,
  suggestRejoinDayId,
} from "../src/detour.ts";
import { distanceKm, estimateLegMinutes } from "../src/mapsLinks.ts";

function approx(actual: number, expected: number, epsilon = 1e-3): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

function makeTrip(days: Day[], entries: Entry[], places: Place[]): Trip {
  return {
    id: "trip-detour",
    revision: 1,
    title: "Detour trip",
    currency: "EUR",
    days,
    entries,
    places,
  };
}

const PARIS = { lat: 48.8566, lon: 2.3522 };
const STRASBOURG = { lat: 48.5819, lon: 7.751 };
const MUNICH_DAY3 = { lat: 48.1374, lon: 11.5755 };
const MUNICH_DAY4 = { lat: 48.13, lon: 11.5835 };
const BUDAPEST = { lat: 47.5, lon: 19.04 };
const BELGRADE = { lat: 44.81, lon: 20.46 };
const VIENNA = { lat: 48.21, lon: 16.37 };
const BERLIN = { name: "Berlin", lat: 52.52, lon: 13.405 };
const AMSTERDAM = { name: "Amsterdam", lat: 52.3676, lon: 4.9041 };

function baseRouteTrip(): Trip {
  const places: Place[] = [
    { id: "p-paris", name: "Paris", ...PARIS },
    { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
    { id: "p-munich-1", name: "Marienplatz", ...MUNICH_DAY3 },
    { id: "p-munich-2", name: "Deutsches Museum", ...MUNICH_DAY4 },
    { id: "p-budapest", name: "Budapest", ...BUDAPEST },
    { id: "p-belgrade", name: "Belgrade", ...BELGRADE },
  ];
  const days: Day[] = [
    { id: "d1", title: "Day 1 · Paris", date: "2026-10-12" },
    { id: "d2", title: "Day 2 · Strasbourg", date: "2026-10-13" },
    { id: "d3", title: "Day 3 · Munich", date: "2026-10-14" },
    { id: "d4", title: "Day 4 · Munich", date: "2026-10-15" },
    { id: "d5", title: "Day 5 · Budapest", date: "2026-10-16" },
    { id: "d6", title: "Day 6 · Belgrade", date: "2026-10-17" },
  ];
  const entries: Entry[] = [
    {
      id: "e1",
      kind: "visit",
      title: "Paris walk",
      dayId: "d1",
      placeId: "p-paris",
    },
    {
      id: "e2",
      kind: "visit",
      title: "Strasbourg walk",
      dayId: "d2",
      placeId: "p-strasbourg",
    },
    {
      id: "e3",
      kind: "visit",
      title: "Marienplatz",
      dayId: "d3",
      placeId: "p-munich-1",
    },
    {
      id: "e4",
      kind: "visit",
      title: "Deutsches Museum",
      dayId: "d4",
      placeId: "p-munich-2",
    },
    {
      id: "e5",
      kind: "visit",
      title: "Buda Castle",
      dayId: "d5",
      placeId: "p-budapest",
    },
    {
      id: "e6",
      kind: "visit",
      title: "Kalemegdan",
      dayId: "d6",
      placeId: "p-belgrade",
    },
  ];
  return makeTrip(days, entries, places);
}

// Berlin detours cheaper between Strasbourg and Munich than between Budapest and Belgrade, and Munich days collapse.
test("previewDetour ranks Berlin lower between Strasbourg-Munich than Budapest-Belgrade", () => {
  const trip = baseRouteTrip();
  const slots = previewDetour(trip, { ...BERLIN, nights: 2 });

  assert.equal(slots.length, 4);
  for (let index = 1; index < slots.length; index += 1) {
    assert.ok(slots[index - 1].addedKm <= slots[index].addedKm);
  }

  const strasbourgMunich = slots.find(
    (slot) => slot.fromLabel === "Strasbourg" && slot.toLabel === "Munich",
  );
  const budapestBelgrade = slots.find(
    (slot) => slot.fromLabel === "Budapest" && slot.toLabel === "Belgrade",
  );
  assert.ok(strasbourgMunich);
  assert.ok(budapestBelgrade);

  // Munich Day 3-4 dedupes into one anchor ending on d4 and inserting before Budapest on d5.
  assert.equal(strasbourgMunich.insertAfterDayId, "d2");
  assert.equal(strasbourgMunich.insertBeforeDayId, "d3");
  assert.equal(slots.filter((slot) => slot.toLabel === "Munich").length, 1);
  assert.equal(
    slots.filter(
      (slot) => slot.fromLabel === "Munich" && slot.toLabel === "Budapest",
    )[0].insertAfterDayId,
    "d4",
  );

  assert.ok(strasbourgMunich.addedKm < budapestBelgrade.addedKm);

  const expectedReplaced = distanceKm(STRASBOURG, MUNICH_DAY3);
  const expectedNew =
    distanceKm(STRASBOURG, BERLIN) + distanceKm(BERLIN, MUNICH_DAY3);
  approx(strasbourgMunich.replacedKm, expectedReplaced, 0.01);
  approx(strasbourgMunich.newKm, expectedNew, 0.01);
  approx(strasbourgMunich.addedKm, expectedNew - expectedReplaced, 0.01);
  approx(
    strasbourgMunich.addedTrainMin,
    estimateLegMinutes(strasbourgMunich.addedKm, "train"),
    0.01,
  );
  assert.equal(strasbourgMunich.suggestedNights, 2);
  assert.equal(strasbourgMunich.candidateName, "Berlin");
  assert.equal(strasbourgMunich.candidateLat, BERLIN.lat);
  assert.equal(strasbourgMunich.candidateLon, BERLIN.lon);
  assert.deepEqual(strasbourgMunich.bookedAnchorWarnings, []);
});

// Amsterdam slots into the Paris-Strasbourg gap with scored distance, train time and default one night.
test("previewDetour scores Amsterdam in the Paris-Strasbourg gap", () => {
  const trip = baseRouteTrip();
  const slots = previewDetour(trip, AMSTERDAM);
  const parisStrasbourg = slots.find(
    (slot) => slot.fromLabel === "Paris" && slot.toLabel === "Strasbourg",
  );
  assert.ok(parisStrasbourg);
  assert.equal(parisStrasbourg.insertAfterDayId, "d1");
  assert.equal(parisStrasbourg.insertBeforeDayId, "d2");
  assert.equal(parisStrasbourg.suggestedNights, 1);
  assert.equal(parisStrasbourg.candidateName, "Amsterdam");

  const expectedReplaced = distanceKm(PARIS, STRASBOURG);
  const expectedNew =
    distanceKm(PARIS, AMSTERDAM) + distanceKm(AMSTERDAM, STRASBOURG);
  approx(parisStrasbourg.replacedKm, expectedReplaced, 0.01);
  approx(parisStrasbourg.newKm, expectedNew, 0.01);
  approx(parisStrasbourg.addedKm, expectedNew - expectedReplaced, 0.01);
  assert.ok(parisStrasbourg.addedKm > 0);
  approx(
    parisStrasbourg.addedTrainMin,
    estimateLegMinutes(parisStrasbourg.addedKm, "train"),
    0.01,
  );
  approx(parisStrasbourg.fromLat, PARIS.lat, 1e-9);
  approx(parisStrasbourg.fromLon, PARIS.lon, 1e-9);
  approx(parisStrasbourg.toLat, STRASBOURG.lat, 1e-9);
  approx(parisStrasbourg.toLon, STRASBOURG.lon, 1e-9);
});

// Booked entries with explicit dates on later days produce warnings; earlier, undated or unbooked items do not.
test("previewDetour lists booked-anchor warnings only for later explicit-date booked entries", () => {
  const places: Place[] = [
    { id: "p-paris", name: "Paris", ...PARIS },
    { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
    { id: "p-munich", name: "Munich", ...MUNICH_DAY3 },
    { id: "p-vienna", name: "Vienna", ...VIENNA },
  ];
  const days: Day[] = [
    { id: "d1", title: "Day 1 · Paris", date: "2026-10-12" },
    { id: "d2", title: "Day 2 · Strasbourg", date: "2026-10-13" },
    { id: "d3", title: "Day 3 · Munich", date: "2026-10-14" },
    { id: "d4", title: "Day 4 · Vienna", date: "2026-10-15" },
  ];
  const entries: Entry[] = [
    {
      id: "e1",
      kind: "visit",
      title: "Paris walk",
      dayId: "d1",
      placeId: "p-paris",
    },
    {
      id: "e2",
      kind: "visit",
      title: "Strasbourg walk",
      dayId: "d2",
      placeId: "p-strasbourg",
    },
    {
      id: "e3",
      kind: "visit",
      title: "Munich walk",
      dayId: "d3",
      placeId: "p-munich",
    },
    {
      id: "e4",
      kind: "visit",
      title: "Vienna walk",
      dayId: "d4",
      placeId: "p-vienna",
    },
    {
      id: "booked-before",
      kind: "stay",
      title: "Hotel Paris",
      dayId: "d1",
      placeId: "p-paris",
      date: "2026-10-12",
      booked: true,
    },
    {
      id: "booked-undated",
      kind: "visit",
      title: "Hofbräuhaus dinner",
      dayId: "d3",
      placeId: "p-munich",
      booked: true,
    },
    {
      id: "booked-museum",
      kind: "visit",
      title: "Museum timed entry",
      dayId: "d3",
      placeId: "p-munich",
      date: "2026-10-14",
      booked: true,
    },
    {
      id: "booked-vienna-stay",
      kind: "stay",
      title: "Hotel Sacher Vienna",
      dayId: "d4",
      placeId: "p-vienna",
      date: "2026-10-15",
      booked: true,
    },
  ];
  const trip = makeTrip(days, entries, places);
  const slots = previewDetour(trip, BERLIN);

  const parisStrasbourg = slots.find(
    (slot) => slot.fromLabel === "Paris" && slot.toLabel === "Strasbourg",
  );
  const strasbourgMunich = slots.find(
    (slot) => slot.fromLabel === "Strasbourg" && slot.toLabel === "Munich",
  );
  const munichVienna = slots.find(
    (slot) => slot.fromLabel === "Munich" && slot.toLabel === "Vienna",
  );
  assert.ok(parisStrasbourg);
  assert.ok(strasbourgMunich);
  assert.ok(munichVienna);

  assert.equal(parisStrasbourg.bookedAnchorWarnings.length, 2);
  assert.equal(strasbourgMunich.bookedAnchorWarnings.length, 2);
  assert.equal(munichVienna.bookedAnchorWarnings.length, 1);

  const viennaWarning = munichVienna.bookedAnchorWarnings[0];
  assert.match(viennaWarning, /Hotel Sacher Vienna/);
  assert.match(viennaWarning, /2026-10-15/);
  assert.match(viennaWarning, /Day 4 · Vienna/);

  const laterWarnings = strasbourgMunich.bookedAnchorWarnings.join("\n");
  assert.match(laterWarnings, /Museum timed entry/);
  assert.match(laterWarnings, /Hotel Sacher Vienna/);
  assert.ok(!laterWarnings.includes("Hofbräuhaus dinner"));
  assert.ok(!laterWarnings.includes("Hotel Paris"));
});

// previewDetour caps results at five best slots and returns nothing for fewer than two city anchors.
test("previewDetour returns at most five sorted slots and handles short trips", () => {
  const sofia = { lat: 42.7, lon: 23.32 };
  const istanbul = { lat: 41.01, lon: 28.98 };
  const places: Place[] = [
    { id: "p-paris", name: "Paris", ...PARIS },
    { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
    { id: "p-munich", name: "Munich", ...MUNICH_DAY3 },
    { id: "p-budapest", name: "Budapest", ...BUDAPEST },
    { id: "p-belgrade", name: "Belgrade", ...BELGRADE },
    { id: "p-sofia", name: "Sofia", ...sofia },
    { id: "p-istanbul", name: "Istanbul", ...istanbul },
  ];
  const citySpecs = [
    { dayId: "d1", title: "Day 1 · Paris", placeId: "p-paris" },
    { dayId: "d2", title: "Day 2 · Strasbourg", placeId: "p-strasbourg" },
    { dayId: "d3", title: "Day 3 · Munich", placeId: "p-munich" },
    { dayId: "d4", title: "Day 4 · Budapest", placeId: "p-budapest" },
    { dayId: "d5", title: "Day 5 · Belgrade", placeId: "p-belgrade" },
    { dayId: "d6", title: "Day 6 · Sofia", placeId: "p-sofia" },
    { dayId: "d7", title: "Day 7 · Istanbul", placeId: "p-istanbul" },
  ];
  const days: Day[] = citySpecs.map((spec) => ({
    id: spec.dayId,
    title: spec.title,
  }));
  const entries: Entry[] = citySpecs.map((spec) => ({
    id: `e-${spec.dayId}`,
    kind: "visit",
    title: `${spec.title} stop`,
    dayId: spec.dayId,
    placeId: spec.placeId,
  }));
  const trip = makeTrip(days, entries, places);
  const slots = previewDetour(trip, BERLIN);

  assert.equal(slots.length, 5);
  for (let index = 1; index < slots.length; index += 1) {
    assert.ok(slots[index - 1].addedKm <= slots[index].addedKm);
  }

  const singleDay = makeTrip([days[0]], [entries[0]], places);
  assert.deepEqual(previewDetour(singleDay, BERLIN), []);
  assert.deepEqual(previewDetour(trip, { name: "  ", lat: 1, lon: 2 }), []);
});

const PRAGUE = { lat: 50.0755, lon: 14.4378 };
const FRANKFURT = { lat: 50.1109, lon: 8.6821 };

const AMSTERDAM_STOP: RouteBranchStop = {
  name: "Amsterdam",
  lat: AMSTERDAM.lat,
  lon: AMSTERDAM.lon,
  nights: 2,
};
const BERLIN_STOP: RouteBranchStop = {
  name: "Berlin",
  lat: BERLIN.lat,
  lon: BERLIN.lon,
  nights: 3,
};
const PRAGUE_STOP: RouteBranchStop = {
  name: "Prague",
  lat: PRAGUE.lat,
  lon: PRAGUE.lon,
  nights: 2,
};

// Builds a Paris-Vienna route with a positioning transit day and booked Paris and Vienna stays.
function branchRouteTrip(): Trip {
  const places: Place[] = [
    { id: "p-paris", name: "Paris", ...PARIS },
    { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
    { id: "p-munich", name: "Munich", ...MUNICH_DAY3 },
    { id: "p-vienna", name: "Vienna", ...VIENNA },
    { id: "p-budapest", name: "Budapest", ...BUDAPEST },
  ];
  const days: Day[] = [
    { id: "t0", title: "Before · Sydney -> Paris", date: "2026-10-11" },
    { id: "d1", title: "Day 1 · Paris", date: "2026-10-12" },
    { id: "d2", title: "Day 2 · Strasbourg", date: "2026-10-13" },
    { id: "d3", title: "Day 3 · Munich", date: "2026-10-14" },
    { id: "d4", title: "Day 4 · Vienna", date: "2026-10-15" },
    { id: "d5", title: "Day 5 · Budapest", date: "2026-10-16" },
    { id: "b0", title: "Ideas", kind: "bucket" },
  ];
  const entries: Entry[] = [
    {
      id: "e-leg",
      kind: "leg",
      title: "Flight Sydney to Paris",
      dayId: "t0",
      mode: "flight",
    },
    {
      id: "e-paris",
      kind: "visit",
      title: "Paris walk",
      dayId: "d1",
      placeId: "p-paris",
    },
    {
      id: "e-strasbourg",
      kind: "visit",
      title: "Strasbourg walk",
      dayId: "d2",
      placeId: "p-strasbourg",
    },
    {
      id: "e-munich",
      kind: "visit",
      title: "Munich walk",
      dayId: "d3",
      placeId: "p-munich",
    },
    {
      id: "e-vienna",
      kind: "visit",
      title: "Vienna walk",
      dayId: "d4",
      placeId: "p-vienna",
    },
    {
      id: "e-budapest",
      kind: "visit",
      title: "Budapest walk",
      dayId: "d5",
      placeId: "p-budapest",
    },
    {
      id: "booked-paris",
      kind: "stay",
      title: "Hotel Paris",
      dayId: "d1",
      placeId: "p-paris",
      date: "2026-10-12",
      booked: true,
    },
    {
      id: "booked-vienna",
      kind: "stay",
      title: "Hotel Vienna",
      dayId: "d4",
      placeId: "p-vienna",
      date: "2026-10-15",
      booked: true,
    },
  ];
  return makeTrip(days, entries, places);
}

// replace-start removes early city days, starts the polyline at Amsterdam and warns about booked anchors.
test("previewRouteBranch replace-start branches Amsterdam-Berlin before Vienna", () => {
  const trip = branchRouteTrip();
  const preview = previewRouteBranch(trip, {
    mode: "replace-start",
    stops: [AMSTERDAM_STOP, BERLIN_STOP],
    rejoinDayId: "d4",
  });
  assert.ok(preview);

  assert.equal(preview.mode, "replace-start");
  assert.equal(preview.fromDayId, undefined);
  assert.equal(preview.rejoinDayId, "d4");
  assert.equal(preview.fromLabel, "Amsterdam");
  assert.equal(preview.rejoinLabel, "Vienna");
  assert.deepEqual(preview.removedDayIds, ["d1", "d2", "d3"]);
  assert.ok(!preview.removedDayIds.includes("t0"));
  assert.equal(preview.removedDays, 3);
  assert.equal(preview.removedStops, 4);

  assert.deepEqual(
    preview.polyline.map((node) => node.label),
    ["Amsterdam", "Berlin", "Vienna"],
  );
  assert.deepEqual(
    preview.polyline.map((node) => node.kind),
    ["stop", "stop", "anchor"],
  );
  approx(preview.polyline[0].lat, AMSTERDAM.lat, 1e-9);
  approx(preview.polyline[0].lon, AMSTERDAM.lon, 1e-9);
  assert.ok(!preview.polyline.some((node) => node.label === "Paris"));

  const expectedRemoved =
    distanceKm(PARIS, STRASBOURG) +
    distanceKm(STRASBOURG, MUNICH_DAY3) +
    distanceKm(MUNICH_DAY3, VIENNA);
  const expectedAdded =
    distanceKm(AMSTERDAM, BERLIN) + distanceKm(BERLIN, VIENNA);
  approx(preview.removedKm, expectedRemoved, 0.01);
  approx(preview.addedKm, expectedAdded, 0.01);
  approx(preview.netKm, expectedAdded - expectedRemoved, 0.01);
  assert.equal(preview.addedDays, 5);
  assert.equal(preview.netDays, 2);
  approx(
    preview.addedTrainMin,
    estimateLegMinutes(expectedAdded, "train"),
    0.01,
  );
  approx(
    preview.netTrainMin,
    estimateLegMinutes(expectedAdded, "train") -
      estimateLegMinutes(expectedRemoved, "train"),
    0.01,
  );

  assert.equal(preview.bookedAnchorWarnings.length, 2);
  assert.ok(
    preview.bookedAnchorWarnings.includes(
      "Replaces booked Hotel Paris on Day 1 · Paris",
    ),
  );
  assert.ok(
    preview.bookedAnchorWarnings.includes(
      "Shifts booked Hotel Vienna (2026-10-15) by +2 days",
    ),
  );
});

// splice keeps Paris, swaps the between-city days for Amsterdam and Berlin, and warns about Vienna shifting.
test("previewRouteBranch splice branches between Paris and Vienna", () => {
  const trip = branchRouteTrip();
  const preview = previewRouteBranch(trip, {
    mode: "splice",
    stops: [AMSTERDAM_STOP, BERLIN_STOP],
    fromDayId: "d1",
    rejoinDayId: "d4",
  });
  assert.ok(preview);

  assert.equal(preview.mode, "splice");
  assert.equal(preview.fromDayId, "d1");
  assert.equal(preview.rejoinDayId, "d4");
  assert.equal(preview.fromLabel, "Paris");
  assert.equal(preview.rejoinLabel, "Vienna");
  assert.deepEqual(preview.removedDayIds, ["d2", "d3"]);
  assert.equal(preview.removedDays, 2);
  assert.equal(preview.removedStops, 2);

  assert.deepEqual(
    preview.polyline.map((node) => node.label),
    ["Paris", "Amsterdam", "Berlin", "Vienna"],
  );
  assert.deepEqual(
    preview.polyline.map((node) => node.kind),
    ["anchor", "stop", "stop", "anchor"],
  );

  const expectedRemoved =
    distanceKm(PARIS, STRASBOURG) +
    distanceKm(STRASBOURG, MUNICH_DAY3) +
    distanceKm(MUNICH_DAY3, VIENNA);
  const expectedAdded =
    distanceKm(PARIS, AMSTERDAM) +
    distanceKm(AMSTERDAM, BERLIN) +
    distanceKm(BERLIN, VIENNA);
  approx(preview.removedKm, expectedRemoved, 0.01);
  approx(preview.addedKm, expectedAdded, 0.01);
  approx(preview.netKm, expectedAdded - expectedRemoved, 0.01);
  assert.equal(preview.addedDays, 5);
  assert.equal(preview.netDays, 3);
  assert.equal(preview.bookedAnchorWarnings.length, 1);
  assert.equal(
    preview.bookedAnchorWarnings[0],
    "Shifts booked Hotel Vienna (2026-10-15) by +3 days",
  );
});

// replace-end keeps Vienna, replaces Budapest with Prague and Berlin, and flags the booked Budapest stay.
test("previewRouteBranch replace-end branches after Vienna", () => {
  const base = branchRouteTrip();
  const budapestStay: Entry = {
    id: "booked-budapest",
    kind: "stay",
    title: "Hotel Budapest",
    dayId: "d5",
    placeId: "p-budapest",
    date: "2026-10-16",
    booked: true,
  };
  const trip = makeTrip(
    base.days,
    [...base.entries, budapestStay],
    base.places,
  );
  const preview = previewRouteBranch(trip, {
    mode: "replace-end",
    stops: [PRAGUE_STOP, BERLIN_STOP],
    fromDayId: "d4",
  });
  assert.ok(preview);

  assert.equal(preview.mode, "replace-end");
  assert.equal(preview.fromDayId, "d4");
  assert.equal(preview.rejoinDayId, undefined);
  assert.equal(preview.fromLabel, "Vienna");
  assert.equal(preview.rejoinLabel, "Berlin");
  assert.deepEqual(preview.removedDayIds, ["d5"]);
  assert.equal(preview.removedDays, 1);
  assert.equal(preview.removedStops, 2);

  assert.deepEqual(
    preview.polyline.map((node) => node.label),
    ["Vienna", "Prague", "Berlin"],
  );
  assert.deepEqual(
    preview.polyline.map((node) => node.kind),
    ["anchor", "stop", "stop"],
  );

  const expectedRemoved = distanceKm(VIENNA, BUDAPEST);
  const expectedAdded = distanceKm(VIENNA, PRAGUE) + distanceKm(PRAGUE, BERLIN);
  approx(preview.removedKm, expectedRemoved, 0.01);
  approx(preview.addedKm, expectedAdded, 0.01);
  assert.equal(preview.addedDays, 5);
  assert.equal(preview.netDays, 4);
  assert.deepEqual(preview.bookedAnchorWarnings, [
    "Replaces booked Hotel Budapest on Day 5 · Budapest",
  ]);
});

// listBranchAnchorDays keeps located non-bucket days, marks transit days and excludes anchorless and bucket days.
test("listBranchAnchorDays flags transit anchors and skips bucket or unlocated days", () => {
  const places: Place[] = [
    { id: "p-frankfurt", name: "Frankfurt", ...FRANKFURT },
    { id: "p-paris", name: "Paris", ...PARIS },
    { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
  ];
  const days: Day[] = [
    { id: "b0", title: "Ideas", kind: "bucket" },
    { id: "t0", title: "Transit · Frankfurt" },
    { id: "d1", title: "Day 1 · Paris" },
    { id: "d-noanchor", title: "Day 2 · Somewhere" },
    { id: "d2", title: "Day 2 · Strasbourg" },
  ];
  const entries: Entry[] = [
    {
      id: "e-frankfurt",
      kind: "visit",
      title: "Frankfurt stop",
      dayId: "t0",
      placeId: "p-frankfurt",
    },
    {
      id: "e-paris",
      kind: "visit",
      title: "Paris walk",
      dayId: "d1",
      placeId: "p-paris",
    },
    {
      id: "e-strasbourg",
      kind: "visit",
      title: "Strasbourg walk",
      dayId: "d2",
      placeId: "p-strasbourg",
    },
    {
      id: "e-bucket",
      kind: "visit",
      title: "Idea stop",
      dayId: "b0",
      placeId: "p-paris",
    },
  ];
  const trip = makeTrip(days, entries, places);
  const anchors = listBranchAnchorDays(trip);

  assert.deepEqual(
    anchors.map((anchor) => anchor.dayId),
    ["t0", "d1", "d2"],
  );
  assert.deepEqual(
    anchors.map((anchor) => anchor.isTransit),
    [true, false, false],
  );
  assert.deepEqual(
    anchors.map((anchor) => anchor.label),
    ["Frankfurt", "Paris", "Strasbourg"],
  );
  assert.equal(anchors[1].title, "Day 1 · Paris");
  approx(anchors[1].lat, PARIS.lat, 1e-9);
  approx(anchors[1].lon, PARIS.lon, 1e-9);
});

// suggestRejoinDayId skips the first city day and transit days and picks the city closest to the last stop.
test("suggestRejoinDayId picks the nearest later non-transit city for Berlin", () => {
  const trip = branchRouteTrip();
  assert.equal(suggestRejoinDayId(trip, [AMSTERDAM_STOP, BERLIN_STOP]), "d3");

  // A stop at Paris still cannot rejoin at the first city day itself.
  assert.equal(
    suggestRejoinDayId(trip, [
      AMSTERDAM_STOP,
      { name: "Paris", lat: PARIS.lat, lon: PARIS.lon, nights: 1 },
    ]),
    "d2",
  );

  const singleCity = makeTrip(
    [{ id: "d1", title: "Day 1 · Paris" }],
    [
      {
        id: "e1",
        kind: "visit",
        title: "Paris walk",
        dayId: "d1",
        placeId: "p-paris",
      },
    ],
    [{ id: "p-paris", name: "Paris", ...PARIS }],
  );
  assert.equal(suggestRejoinDayId(singleCity, [BERLIN_STOP]), undefined);
  assert.equal(suggestRejoinDayId(trip, []), undefined);
});

// formatBranchLabel trims names, caps long stop lists and falls back for empty stops.
test("formatBranchLabel formats single and multi-stop branch labels", () => {
  assert.equal(formatBranchLabel([]), "Alt route");
  assert.equal(formatBranchLabel([AMSTERDAM_STOP]), "Alt: Amsterdam");
  assert.equal(
    formatBranchLabel([
      AMSTERDAM_STOP,
      { name: "  ", lat: 0, lon: 0, nights: 1 },
      BERLIN_STOP,
    ]),
    "Alt: Amsterdam → Berlin",
  );
  assert.equal(
    formatBranchLabel([
      AMSTERDAM_STOP,
      BERLIN_STOP,
      PRAGUE_STOP,
      { name: "Vienna", lat: VIENNA.lat, lon: VIENNA.lon, nights: 1 },
    ]),
    "Alt: Amsterdam → Berlin → Prague +1",
  );
});

// previewRouteBranch rounds fractional nights and keeps transit bookends out of removed tour days.
test("previewRouteBranch counts rounded multi-night stays and ignores transit bookends", () => {
  const base = branchRouteTrip();
  const endTransit: Day = { id: "t1", title: "After · Budapest -> Sydney" };
  const trip = makeTrip([...base.days, endTransit], base.entries, base.places);
  const preview = previewRouteBranch(trip, {
    mode: "replace-start",
    stops: [
      { ...AMSTERDAM_STOP, nights: 2.4 },
      { ...BERLIN_STOP, nights: 0 },
    ],
    rejoinDayId: "d4",
  });
  assert.ok(preview);
  assert.equal(preview.addedDays, 3);
  assert.equal(preview.removedDays, 3);
  assert.deepEqual(preview.removedDayIds, ["d1", "d2", "d3"]);
  assert.ok(!preview.removedDayIds.includes("t0"));
  assert.ok(!preview.removedDayIds.includes("t1"));
});

// previewRouteBranch rejects missing or out-of-order boundaries and transit day ids.
test("previewRouteBranch returns null for invalid mode boundaries and stops", () => {
  const trip = branchRouteTrip();
  const stops = [AMSTERDAM_STOP, BERLIN_STOP];

  assert.equal(
    previewRouteBranch(trip, {
      mode: "replace-start",
      stops,
      rejoinDayId: "t0",
    }),
    null,
  );
  assert.equal(
    previewRouteBranch(trip, { mode: "replace-start", stops }),
    null,
  );
  assert.equal(
    previewRouteBranch(trip, {
      mode: "splice",
      stops,
      fromDayId: "d4",
      rejoinDayId: "d1",
    }),
    null,
  );
  assert.equal(
    previewRouteBranch(trip, {
      mode: "splice",
      stops,
      fromDayId: "d1",
      rejoinDayId: "d1",
    }),
    null,
  );
  assert.equal(
    previewRouteBranch(trip, { mode: "splice", stops, fromDayId: "d1" }),
    null,
  );
  assert.equal(previewRouteBranch(trip, { mode: "replace-end", stops }), null);
  assert.equal(
    previewRouteBranch(trip, {
      mode: "replace-start",
      stops: [],
      rejoinDayId: "d4",
    }),
    null,
  );
  assert.equal(
    previewRouteBranch(trip, {
      mode: "replace-start",
      stops: [{ name: "  ", lat: 1, lon: 2, nights: 1 }],
      rejoinDayId: "d4",
    }),
    null,
  );
});
