import assert from "node:assert/strict";
import test from "node:test";
import { exampleTrip } from "../src/example.ts";
import { buildMapProjection } from "../src/geo.ts";
import { resolveEntryCost, validateTrip } from "../src/model.ts";

// Collects every ID a trip uses so uniqueness can be checked across entity types.
function allIds(trip: ReturnType<typeof exampleTrip>): string[] {
  return [
    trip.id,
    ...trip.days.map((day) => day.id),
    ...trip.entries.map((entry) => entry.id),
    ...trip.places.map((place) => place.id),
  ];
}

// Finds a place by its exact display name, failing loudly when the fixture is incomplete.
function placeId(trip: ReturnType<typeof exampleTrip>, name: string): string {
  const place = trip.places.find((candidate) => candidate.name === name);
  assert.ok(place, `expected a place named ${name}`);
  return place.id;
}

// Resolves a place id back to its display name for readable assertions.
function placeName(
  trip: ReturnType<typeof exampleTrip>,
  id: string | undefined,
): string | undefined {
  if (id === undefined) {
    return undefined;
  }
  return trip.places.find((place) => place.id === id)?.name;
}

test("exampleTrip produces a valid, undated Intrepid fixture", () => {
  const trip = exampleTrip();
  const checked = validateTrip(trip);
  assert.equal(checked.id, trip.id);
  assert.equal(trip.currency, "EUR");
  assert.equal(trip.revision, 0);
  assert.match(trip.source ?? "", /^https:\/\/www\.intrepidtravel\.com\//);
  assert.equal(trip.startDate, undefined);
  assert.equal(trip.days.length, 17);
  assert.equal(trip.entries.length > 0, true);
  assert.ok(trip.places.length >= 40, "expected 40+ real distinct places");

  for (const day of trip.days) {
    assert.equal(day.date, undefined);
    assert.ok(day.title.trim().length > 0);
  }
  for (const entry of trip.entries) {
    assert.equal(entry.date, undefined);
    assert.equal(entry.endDate, undefined);
    assert.ok(entry.title.trim().length > 0);
  }
});

test("exampleTrip places cover real landmarks with distinct names and GPS coordinates", () => {
  const trip = exampleTrip();
  const names = new Set(trip.places.map((place) => place.name));
  assert.equal(names.size, trip.places.length, "place names must be unique");
  const coordinates = new Set<string>();
  for (const place of trip.places) {
    assert.equal(
      typeof place.lat,
      "number",
      `missing latitude on ${place.name}`,
    );
    assert.equal(
      typeof place.lon,
      "number",
      `missing longitude on ${place.name}`,
    );
    assert.ok(
      Number.isFinite(place.lat) && place.lat >= -90 && place.lat <= 90,
      `invalid latitude on ${place.name}`,
    );
    assert.ok(
      Number.isFinite(place.lon) && place.lon >= -180 && place.lon <= 180,
      `invalid longitude on ${place.name}`,
    );
    coordinates.add(`${place.lat},${place.lon}`);
  }
  assert.equal(
    coordinates.size,
    trip.places.length,
    "every fixture place needs distinct coordinates",
  );

  const landmarks = [
    "Hotel Paris Lafayette",
    "Louvre Museum",
    "Gare de l'Est",
    "Strasbourg Cathedral",
    "Marienplatz Glockenspiel",
    "Hohensalzburg Fortress",
    "St. Stephen's Cathedral",
    "Buda Castle",
    "Kalemegdan Park",
    "Niš Fortress",
    "Alexander Nevsky Cathedral",
    "Roman Theatre Plovdiv",
    "Blue Mosque",
  ];
  for (const name of landmarks) {
    assert.ok(names.has(name), `missing landmark place ${name}`);
  }
});

test("exampleTrip uses fresh UUIDs on every load", () => {
  const first = exampleTrip();
  const second = exampleTrip();
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const firstIds = allIds(first);
  const secondIds = allIds(second);

  assert.equal(new Set(firstIds).size, firstIds.length);
  assert.equal(new Set(secondIds).size, secondIds.length);
  for (const id of [...firstIds, ...secondIds]) {
    assert.match(id, uuid);
  }
  for (const id of firstIds) {
    assert.equal(secondIds.includes(id), false);
  }
  assert.notEqual(first.entries[0]?.id, second.entries[0]?.id);
});

test("exampleTrip follows Sydney to Paris, all 15 tour days, and back to Sydney", () => {
  const trip = exampleTrip();
  const sydney = placeId(trip, "Sydney");
  const paris = placeId(trip, "Paris");
  const istanbul = placeId(trip, "Istanbul");

  const tourDays = trip.days.filter((day) => /^Day \d+ · /.test(day.title));
  assert.equal(tourDays.length, 15);
  assert.deepEqual(
    tourDays.map((day) => day.title),
    [
      "Day 1 · Paris",
      "Day 2 · Strasbourg",
      "Day 3 · Munich",
      "Day 4 · Munich",
      "Day 5 · Salzburg / Vienna",
      "Day 6 · Vienna",
      "Day 7 · Budapest",
      "Day 8 · Budapest",
      "Day 9 · Novi Sad / Belgrade",
      "Day 10 · Belgrade",
      "Day 11 · Niš",
      "Day 12 · Sofia / Plovdiv",
      "Day 13 · Plovdiv / Overnight train",
      "Day 14 · Istanbul",
      "Day 15 · Istanbul",
    ],
  );

  const arrivalDay = trip.days[0];
  const departureDay = trip.days.at(-1);
  assert.ok(arrivalDay && departureDay);
  assert.match(arrivalDay.title, /Sydney → Paris/);
  assert.match(departureDay.title, /Istanbul → Sydney/);
  assert.equal(trip.days[1]?.title, tourDays[0]?.title);
  assert.equal(trip.days[15]?.title, tourDays[14]?.title);

  const arrivalFlight = trip.entries.find(
    (entry) =>
      entry.kind === "leg" &&
      entry.mode === "flight" &&
      entry.dayId === arrivalDay.id,
  );
  const departureFlight = trip.entries.find(
    (entry) =>
      entry.kind === "leg" &&
      entry.mode === "flight" &&
      entry.dayId === departureDay.id,
  );
  assert.equal(arrivalFlight?.placeId, sydney);
  assert.equal(arrivalFlight?.toPlaceId, paris);
  assert.equal(departureFlight?.placeId, istanbul);
  assert.equal(departureFlight?.toPlaceId, sydney);
});

test("exampleTrip links every reference and nests children within their parent's day", () => {
  const trip = exampleTrip();
  const dayIds = new Set(trip.days.map((day) => day.id));
  const placeIds = new Set(trip.places.map((place) => place.id));
  const entriesById = new Map(trip.entries.map((entry) => [entry.id, entry]));

  for (const entry of trip.entries) {
    if (entry.dayId !== undefined) {
      assert.equal(
        dayIds.has(entry.dayId),
        true,
        `unknown day on ${entry.title}`,
      );
    }
    if (entry.placeId !== undefined) {
      assert.equal(
        placeIds.has(entry.placeId),
        true,
        `unknown place on ${entry.title}`,
      );
    }
    if (entry.toPlaceId !== undefined) {
      assert.equal(
        placeIds.has(entry.toPlaceId),
        true,
        `unknown destination on ${entry.title}`,
      );
    }
    if (entry.parentId !== undefined) {
      const parent = entriesById.get(entry.parentId);
      assert.ok(parent, `unknown parent on ${entry.title}`);
      assert.equal(
        parent.dayId,
        entry.dayId,
        `parent and child must share a day: ${entry.title}`,
      );
    }
    if (entry.kind === "leg") {
      assert.ok(entry.mode, `leg without a mode: ${entry.title}`);
    }
  }

  const notebook = trip.entries.filter((entry) => entry.dayId === undefined);
  assert.ok(notebook.length >= 12, "expected rich trip-wide loose thoughts");
  assert.ok(notebook.every((entry) => entry.isIdea === true));
  const walk = notebook.find((entry) => entry.title === "Uncommon Paris walk");
  assert.equal(walk?.costMinor, 5500);
  assert.equal(walk?.placeId, placeId(trip, "Paris"));
  assert.ok(notebook.some((entry) => entry.title === "Extra night in Paris"));
  assert.ok(
    notebook.some((entry) => entry.title === "Stay longer in Istanbul"),
  );
});

test("exampleTrip models rich ideas inside days and as loose thoughts across cities", () => {
  const trip = exampleTrip();
  const ideas = trip.entries.filter((entry) => entry.isIdea === true);
  assert.ok(ideas.length >= 18, "expected at least 18 rich ideas");

  const scheduledIdeas = ideas.filter((entry) => entry.dayId !== undefined);
  const looseIdeas = ideas.filter((entry) => entry.dayId === undefined);
  assert.ok(scheduledIdeas.length > 0, "expected ideas inside specific days");
  assert.ok(looseIdeas.length > 0, "expected trip-wide loose thoughts");
  assert.ok(ideas.some((entry) => entry.kind === "meal"));
  assert.ok(ideas.some((entry) => entry.kind === "visit"));

  const loosePlaces = new Set(
    looseIdeas.map((entry) => placeName(trip, entry.placeId)),
  );
  const cityLooseIdeas: Array<[string, string[]]> = [
    ["Paris", ["Paris", "Musée d'Orsay", "Café de Flore", "Sacré-Cœur"]],
    ["Munich", ["Café Tambosi", "Isar River"]],
    ["Vienna", ["Kunsthistorisches Museum", "Donaukanal"]],
    ["Budapest", ["Citadella", "Rudas Baths", "Instant-Fogas"]],
    [
      "Belgrade",
      ["Ada Ciganlija", "Zemun", "Museum of Contemporary Art Belgrade"],
    ],
    ["Istanbul", ["Ortaköy Mosque", "Moda Çay Bahçesi", "Topkapi Palace"]],
  ];
  for (const [city, candidates] of cityLooseIdeas) {
    assert.ok(
      candidates.some((name) => loosePlaces.has(name)),
      `expected a loose idea in ${city}`,
    );
  }

  // Idea pins cluster by neighbourhood across the expanded fixture.
  const ideaPins = buildMapProjection(trip).pins.filter(
    (pin) => pin.role === "idea",
  );
  assert.ok(ideaPins.length >= 18);
  assert.ok(ideaPins.every((pin) => pin.number === undefined));
  assert.ok(ideaPins.every((pin) => pin.color !== undefined));
  const areaGroups = new Set(ideaPins.map((pin) => pin.areaGroup));
  assert.ok(areaGroups.size >= 6, "expected several neighbourhood clusters");
});

test("exampleTrip models cities, legs, stays, meals, visits and all rich modes", () => {
  const trip = exampleTrip();
  const kinds = new Set(trip.entries.map((entry) => entry.kind));
  for (const kind of ["note", "visit", "stay", "leg", "meal", "group"]) {
    assert.equal(kinds.has(kind as never), true, `missing ${kind} entry`);
  }
  const modes = new Set(
    trip.entries.flatMap((entry) => (entry.mode ? [entry.mode] : [])),
  );
  for (const mode of ["walk", "cycle", "train", "bus", "ferry", "flight"]) {
    assert.equal(modes.has(mode as never), true, `missing ${mode} mode`);
  }

  const expectedCoordinates: Record<string, [number, number]> = {
    Sydney: [-33.87, 151.21],
    Paris: [48.86, 2.35],
    Strasbourg: [48.58, 7.75],
    Munich: [48.14, 11.58],
    Salzburg: [47.8, 13.05],
    Vienna: [48.21, 16.37],
    Budapest: [47.5, 19.04],
    "Novi Sad": [45.25, 19.84],
    Belgrade: [44.81, 20.46],
    Niš: [43.32, 21.9],
    Sofia: [42.7, 23.32],
    Plovdiv: [42.14, 24.75],
    Istanbul: [41.01, 28.98],
  };
  for (const [name, [lat, lon]] of Object.entries(expectedCoordinates)) {
    const place = trip.places.find((candidate) => candidate.name === name);
    assert.ok(place, `missing place ${name}`);
    assert.equal(place.lat, lat);
    assert.equal(place.lon, lon);
  }

  const timed = trip.entries.filter((entry) => entry.time !== undefined);
  assert.equal(timed.length, 1);
  assert.equal(timed[0]?.title, "Welcome meeting");
  assert.equal(timed[0]?.time, "18:00");

  const sleeper = trip.entries.find((entry) =>
    entry.title.toLowerCase().includes("sleeper"),
  );
  assert.equal(sleeper?.kind, "leg");
  assert.equal(sleeper?.mode, "train");
  assert.equal(sleeper?.placeId, placeId(trip, "Plovdiv"));
  assert.equal(sleeper?.toPlaceId, placeId(trip, "Istanbul"));
});

test("exampleTrip compares two priced Paris options in a group", () => {
  const trip = exampleTrip();
  const groups = trip.entries.filter((entry) => entry.kind === "group");
  assert.ok(groups.length >= 1);
  const compare = groups.find((entry) =>
    entry.title.includes("Compare options"),
  );
  assert.ok(compare, "expected a Compare options group");
  const options = trip.entries.filter((entry) => entry.parentId === compare.id);
  assert.ok(options.length >= 2, "expected two or more options");
  assert.ok(
    options.some((option) => option.id === compare.activeOptionId),
    "activeOptionId must point at an option child",
  );
  for (const option of options) {
    assert.equal(option.dayId, compare.dayId);
    assert.ok(
      option.costMinor !== undefined && option.costMinor > 0,
      `option ${option.title} needs a real cost`,
    );
    assert.ok(option.placeId, `option ${option.title} needs a place`);
  }
});

test("exampleTrip uses valid FX rates and mixed fixed and dynamic foreign costs", () => {
  const trip = exampleTrip();
  assert.equal(trip.currency, "EUR");
  assert.ok(trip.fxRates, "expected trip fxRates");
  for (const code of ["HUF", "RSD", "TRY", "AUD"]) {
    const rate = trip.fxRates[code];
    assert.ok(rate, `missing FX rate for ${code}`);
    assert.ok(
      Number.isFinite(rate.rate) && rate.rate > 0,
      `invalid FX rate for ${code}`,
    );
    assert.ok(rate.source === "manual" || rate.source === "live");
    assert.ok(rate.updatedAt.length > 0);
  }

  const costEntries = trip.entries.filter(
    (entry) => entry.costMinor !== undefined,
  );
  assert.ok(costEntries.length >= 10);
  const currencies = new Set(
    costEntries.map((entry) => entry.costCurrency ?? trip.currency),
  );
  for (const code of ["EUR", "HUF", "RSD", "TRY", "AUD"]) {
    assert.ok(currencies.has(code), `expected a cost in ${code}`);
  }

  const modes = new Set<string>();
  for (const entry of costEntries) {
    const resolved = resolveEntryCost(trip, entry);
    assert.notEqual(
      resolved.mode,
      "missing",
      `missing FX rate for ${entry.title}`,
    );
    modes.add(resolved.mode);
  }
  assert.ok(modes.has("same"));
  assert.ok(modes.has("fixed"));
  assert.ok(modes.has("dynamic"));

  const fixedEntries = costEntries.filter(
    (entry) => entry.fxRateFixed !== undefined,
  );
  assert.ok(fixedEntries.length >= 5);
  assert.ok(
    fixedEntries.some((entry) => entry.booked === true),
    "expected booked entries with fixed FX rates",
  );
  const dynamicForeign = costEntries.filter(
    (entry) =>
      entry.costCurrency !== undefined &&
      entry.costCurrency !== trip.currency &&
      entry.fxRateFixed === undefined,
  );
  assert.ok(dynamicForeign.length >= 5);
  assert.ok(
    dynamicForeign.every(
      (entry) => resolveEntryCost(trip, entry).baseMinor !== null,
    ),
  );
});

test("exampleTrip adds a flexible trip window and realistic visit durations", () => {
  const trip = exampleTrip();
  assert.equal(trip.window, "Flexible dates · 15-day tour");

  const visits = trip.entries.filter((entry) => entry.kind === "visit");
  assert.ok(visits.length > 0);
  for (const visit of visits) {
    assert.equal(
      typeof visit.durationMin,
      "number",
      `missing duration on ${visit.title}`,
    );
    assert.ok(
      (visit.durationMin ?? 0) > 0,
      `invalid duration on ${visit.title}`,
    );
  }
  assert.equal(
    trip.entries.find((entry) => entry.title === "Welcome meeting")
      ?.durationMin,
    60,
  );
});
