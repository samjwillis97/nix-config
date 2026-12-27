// Tests timeline gap detection and non-blocking draft clash warnings over handcrafted trips.
import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Place, Trip } from "../src/types.ts";
import { checkDraftClashes, timelineGaps } from "../src/gaps.ts";
import { distanceKm, formatDistance } from "../src/mapsLinks.ts";

function approx(actual: number, expected: number, epsilon = 1e-3): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

function makeTrip(days: Day[], entries: Entry[], places: Place[]): Trip {
  return {
    id: "trip-1",
    revision: 1,
    title: "Test trip",
    currency: "EUR",
    days,
    entries,
    places,
  };
}

const PARIS = { lat: 48.8566, lon: 2.3522 };
const STRASBOURG = { lat: 48.5819, lon: 7.751 };
const STUTTGART = { lat: 48.8566, lon: 7.2 };

function parisFixtures(): { places: Place[]; days: Day[] } {
  return {
    places: [
      { id: "p-paris", name: "Paris", ...PARIS },
      { id: "p-stuttgart", name: "Stuttgart", ...STUTTGART },
      {
        id: "p-hotel",
        name: "Hotel Paris Lafayette",
        lat: 48.8733,
        lon: 2.3542,
      },
      { id: "p-nord", name: "Hôtel du Nord", lat: 48.8729, lon: 2.3652 },
      { id: "p-airport", name: "CDG Airport", lat: 49.0097, lon: 2.5479 },
      { id: "p-strasbourg", name: "Strasbourg", ...STRASBOURG },
    ],
    days: [
      { id: "d1", title: "Day 1 · Paris", date: "2026-10-12" },
      { id: "d2", title: "Day 2 · Strasbourg", date: "2026-10-13" },
      { id: "d3", title: "Day 3 · Paris", date: "2026-10-14" },
    ],
  };
}

// Draft stays on a booked night clash only at a different place; drafts overlap only with booked timed windows.
test("checkDraftClashes flags booked stay and booked flight clashes for idea drafts", () => {
  const { places, days } = parisFixtures();
  const entries: Entry[] = [
    {
      id: "stay-booked",
      kind: "stay",
      title: "Hotel Paris Lafayette",
      dayId: "d1",
      placeId: "p-hotel",
      date: "2026-10-12",
      booked: true,
    },
    {
      id: "flight-booked",
      kind: "leg",
      title: "Fly to Paris",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "flight",
      date: "2026-10-12",
      time: "09:00",
      endTime: "11:00",
      booked: true,
    },
  ];
  const trip = makeTrip(days, entries, places);

  const stayClashes = checkDraftClashes(trip, {
    kind: "stay",
    title: "Hôtel du Nord",
    dayId: "d1",
    placeId: "p-nord",
    date: "2026-10-12",
    isIdea: true,
  });
  assert.equal(stayClashes.length, 1);
  assert.equal(stayClashes[0].kind, "booked-clash");
  assert.equal(stayClashes[0].severity, "warn");
  assert.equal(
    stayClashes[0].message,
    "Clashes with booked stay Hotel Paris Lafayette (2026-10-12)",
  );
  assert.equal(stayClashes[0].toEntryId, "stay-booked");

  const samePlace = checkDraftClashes(trip, {
    kind: "stay",
    title: "Hotel Paris Lafayette",
    dayId: "d1",
    placeId: "p-hotel",
    date: "2026-10-12",
    isIdea: true,
  });
  assert.equal(samePlace.length, 0);

  const nextNight = checkDraftClashes(trip, {
    kind: "stay",
    title: "Hôtel du Nord",
    dayId: "d2",
    placeId: "p-nord",
    date: "2026-10-13",
    isIdea: true,
  });
  assert.equal(nextNight.length, 0);

  const flightClashes = checkDraftClashes(trip, {
    kind: "leg",
    title: "Draft train",
    mode: "train",
    dayId: "d1",
    date: "2026-10-12",
    time: "10:00",
    endTime: "12:00",
    isIdea: true,
  });
  assert.equal(flightClashes.length, 1);
  assert.match(flightClashes[0].message, /Clashes with booked flight Fly to Paris/);
  assert.match(flightClashes[0].message, /2026-10-12/);

  const boundary = checkDraftClashes(trip, {
    kind: "leg",
    title: "Draft train later",
    mode: "train",
    dayId: "d1",
    date: "2026-10-12",
    time: "11:00",
    endTime: "12:00",
    isIdea: true,
  });
  assert.equal(boundary.length, 0);
});

// timelineGaps reports booked clashes for scheduled entries and explicit-date ideas, but ignores undated ideas.
test("timelineGaps reports booked clashes for planned entries and explicit idea dates", () => {
  const { places, days } = parisFixtures();
  const entries: Entry[] = [
    {
      id: "stay-booked",
      kind: "stay",
      title: "Hotel Paris Lafayette",
      dayId: "d1",
      placeId: "p-hotel",
      date: "2026-10-12",
      booked: true,
    },
    {
      id: "flight-booked",
      kind: "leg",
      title: "Fly to Paris",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "flight",
      date: "2026-10-12",
      time: "09:00",
      endTime: "11:00",
      booked: true,
    },
    {
      id: "idea-dated",
      kind: "stay",
      title: "Hôtel du Nord",
      dayId: "d2",
      placeId: "p-nord",
      date: "2026-10-12",
      isIdea: true,
    },
    {
      id: "idea-undated",
      kind: "stay",
      title: "Undated idea",
      dayId: "d1",
      placeId: "p-nord",
      isIdea: true,
    },
    {
      id: "planned-visit",
      kind: "visit",
      title: "Louvre highlights",
      dayId: "d1",
      placeId: "p-paris",
      date: "2026-10-12",
      time: "10:00",
      endTime: "11:30",
    },
  ];
  const trip = makeTrip(days, entries, places);
  const clashes = timelineGaps(trip).filter((gap) => gap.kind === "booked-clash");

  assert.equal(clashes.length, 2);
  const stayClash = clashes.find((gap) => gap.toEntryId === "stay-booked");
  assert.ok(stayClash);
  assert.equal(stayClash.message, "Clashes with booked stay Hotel Paris Lafayette (2026-10-12)");
  assert.equal(stayClash.fromEntryId, "idea-dated");

  const flightClash = clashes.find((gap) => gap.toEntryId === "flight-booked");
  assert.ok(flightClash);
  assert.match(flightClash.message, /Clashes with booked flight Fly to Paris/);
  assert.equal(flightClash.fromEntryId, "planned-visit");
  assert.ok(!clashes.some((gap) => gap.fromEntryId === "idea-undated"));
});

// Missing stays cover every scheduled day except the last, including multi-night date ranges.
test("timelineGaps reports missing stays except on the last scheduled day and honors date ranges", () => {
  const { places, days } = parisFixtures();
  const singleNight = makeTrip(
    days,
    [
      {
        id: "stay-d1",
        kind: "stay",
        title: "Hotel Paris Lafayette",
        dayId: "d1",
        placeId: "p-hotel",
        date: "2026-10-12",
        booked: true,
      },
    ],
    places,
  );
  const singleNightGaps = timelineGaps(singleNight).filter((gap) => gap.kind === "missing-stay");
  assert.deepEqual(
    singleNightGaps.map((gap) => gap.dayId),
    ["d2"],
  );
  assert.equal(singleNightGaps[0].severity, "warn");
  assert.equal(singleNightGaps[0].message, "No accommodation planned");
  assert.equal(singleNightGaps[0].actionLabel, "Add stay");

  const multiNight = makeTrip(
    days,
    [
      {
        id: "stay-d1",
        kind: "stay",
        title: "Hotel Paris Lafayette",
        dayId: "d1",
        placeId: "p-hotel",
        date: "2026-10-12",
        endDate: "2026-10-14",
        booked: true,
      },
    ],
    places,
  );
  assert.equal(timelineGaps(multiNight).filter((gap) => gap.kind === "missing-stay").length, 0);
});

// Unbooked stays and booked-transit legs raise info prompts; walk legs and booked transit stay quiet.
test("timelineGaps reports unbooked stays and unbooked flight, train, ferry and bus legs", () => {
  const { places, days } = parisFixtures();
  const oneDay = [days[0]];
  const entries: Entry[] = [
    {
      id: "stay-unbooked",
      kind: "stay",
      title: "Hotel Paris Lafayette",
      dayId: "d1",
      placeId: "p-hotel",
      date: "2026-10-12",
    },
    {
      id: "leg-flight",
      kind: "leg",
      title: "Flight",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "flight",
    },
    {
      id: "leg-train",
      kind: "leg",
      title: "Train",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-strasbourg",
      mode: "train",
      booked: false,
    },
    {
      id: "leg-ferry",
      kind: "leg",
      title: "Ferry",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "ferry",
    },
    {
      id: "leg-bus",
      kind: "leg",
      title: "Bus",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "bus",
    },
    {
      id: "leg-walk",
      kind: "leg",
      title: "Walk",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-airport",
      mode: "walk",
    },
    {
      id: "leg-train-booked",
      kind: "leg",
      title: "Booked train",
      dayId: "d1",
      placeId: "p-paris",
      toPlaceId: "p-strasbourg",
      mode: "train",
      booked: true,
    },
  ];
  const trip = makeTrip(oneDay, entries, places);
  const gaps = timelineGaps(trip);

  const stayGaps = gaps.filter((gap) => gap.kind === "unbooked-stay");
  assert.equal(stayGaps.length, 1);
  assert.equal(stayGaps[0].severity, "info");
  assert.equal(stayGaps[0].message, "Stay not booked yet");
  assert.equal(stayGaps[0].actionLabel, "Mark booked");

  const legGaps = gaps.filter((gap) => gap.kind === "unbooked-leg");
  assert.deepEqual(legGaps.map((gap) => gap.message).sort(), [
    "Bus not booked yet",
    "Ferry not booked yet",
    "Flight not booked yet",
    "Train not booked yet",
  ]);
  assert.ok(legGaps.every((gap) => gap.severity === "info"));
  assert.ok(legGaps.every((gap) => gap.actionLabel === "Mark booked"));
});

// A 355 km gap between days without an active bridging leg warns, and adding a leg clears it.
test("timelineGaps reports a missing 355 km cross-day leg and within-day leg gaps", () => {
  const { places, days } = parisFixtures();
  const parisDay = days[0];
  const stuttgartDay: Day = {
    id: "d-stuttgart",
    title: "Day 2 · Stuttgart",
    date: "2026-10-13",
  };
  const entries: Entry[] = [
    {
      id: "visit-paris",
      kind: "visit",
      title: "Eiffel Tower",
      dayId: "d1",
      placeId: "p-paris",
    },
    {
      id: "visit-stuttgart",
      kind: "visit",
      title: "Old town",
      dayId: "d-stuttgart",
      placeId: "p-stuttgart",
    },
  ];
  const trip = makeTrip([parisDay, stuttgartDay], entries, places);
  const expectedKm = distanceKm(PARIS, STUTTGART);
  const missing = timelineGaps(trip).filter((gap) => gap.kind === "missing-leg");
  assert.equal(missing.length, 1);
  assert.equal(missing[0].dayId, "d-stuttgart");
  assert.equal(missing[0].fromEntryId, "visit-paris");
  assert.equal(missing[0].toEntryId, "visit-stuttgart");
  assert.equal(missing[0].fromLabel, "Paris");
  assert.equal(missing[0].toLabel, "Stuttgart");
  approx(missing[0].distanceKm ?? 0, expectedKm, 0.01);
  assert.equal(formatDistance(expectedKm), "355 km");
  assert.equal(
    missing[0].message,
    `No transport between Paris and Stuttgart (${formatDistance(expectedKm)})`,
  );
  assert.equal(missing[0].actionLabel, "Add leg");

  const bridged = makeTrip(
    [parisDay, stuttgartDay],
    [
      ...entries,
      {
        id: "leg-bridge",
        kind: "leg",
        title: "Train to Stuttgart",
        dayId: "d-stuttgart",
        placeId: "p-paris",
        toPlaceId: "p-stuttgart",
        mode: "train",
        booked: true,
      },
    ],
    places,
  );
  assert.equal(timelineGaps(bridged).filter((gap) => gap.kind === "missing-leg").length, 0);

  const sameDay = makeTrip(
    [parisDay],
    entries.map((entry) => ({ ...entry, dayId: "d1" })),
    places,
  );
  const sameDayMissing = timelineGaps(sameDay).filter((gap) => gap.kind === "missing-leg");
  assert.equal(sameDayMissing.length, 1);
  assert.equal(sameDayMissing[0].dayId, "d1");

  const nearPlace: Place = {
    id: "p-near",
    name: "Versailles",
    lat: 48.8049,
    lon: 2.12,
  };
  const nearTrip = makeTrip(
    [parisDay],
    [
      {
        id: "visit-a",
        kind: "visit",
        title: "A",
        dayId: "d1",
        placeId: "p-paris",
      },
      {
        id: "visit-b",
        kind: "visit",
        title: "B",
        dayId: "d1",
        placeId: "p-near",
      },
    ],
    [...places, nearPlace],
  );
  assert.equal(timelineGaps(nearTrip).filter((gap) => gap.kind === "missing-leg").length, 0);
});

// Same-day timed entries overlap against the latest running prior entry while ideas are ignored.
test("timelineGaps reports time overlaps between active non-idea timed entries", () => {
  const { places, days } = parisFixtures();
  const entries: Entry[] = [
    {
      id: "louvre",
      kind: "visit",
      title: "Louvre",
      dayId: "d1",
      placeId: "p-paris",
      time: "10:00",
      endTime: "12:00",
    },
    {
      id: "lunch",
      kind: "visit",
      title: "Lunch",
      dayId: "d1",
      placeId: "p-paris",
      time: "11:30",
      durationMin: 30,
    },
    {
      id: "idea-coffee",
      kind: "visit",
      title: "Idea coffee",
      dayId: "d1",
      placeId: "p-paris",
      time: "10:30",
      durationMin: 120,
      isIdea: true,
    },
    {
      id: "afternoon",
      kind: "visit",
      title: "Afternoon walk",
      dayId: "d1",
      placeId: "p-paris",
      time: "12:00",
      endTime: "13:00",
    },
  ];
  const trip = makeTrip([days[0]], entries, places);
  const overlaps = timelineGaps(trip).filter((gap) => gap.kind === "time-overlap");
  assert.equal(overlaps.length, 1);
  assert.equal(overlaps[0].dayId, "d1");
  assert.equal(overlaps[0].fromEntryId, "louvre");
  assert.equal(overlaps[0].toEntryId, "lunch");
  assert.equal(overlaps[0].message, "Overlaps with Louvre");
  assert.equal(overlaps[0].actionLabel, "Adjust time");
});

// Bucket days and inactive option branches are skipped; empty scheduled days raise an info prompt.
test("timelineGaps skips bucket days and inactive branches and flag empty scheduled days", () => {
  const { places, days } = parisFixtures();
  const bucket: Day = { id: "bucket", title: "Ideas", kind: "bucket" };
  const entries: Entry[] = [
    {
      id: "group",
      kind: "group",
      title: "Hotel options",
      dayId: "d1",
      activeOptionId: "stay-active",
    },
    {
      id: "stay-active",
      kind: "stay",
      title: "Hotel Paris Lafayette",
      dayId: "d1",
      parentId: "group",
      placeId: "p-hotel",
      booked: true,
    },
    {
      id: "stay-inactive",
      kind: "stay",
      title: "Hôtel du Nord",
      dayId: "d1",
      parentId: "group",
      placeId: "p-nord",
    },
    {
      id: "bucket-visit",
      kind: "visit",
      title: "Bucket idea",
      dayId: "bucket",
      placeId: "p-paris",
      time: "10:00",
      endTime: "12:00",
    },
    {
      id: "bucket-stay",
      kind: "stay",
      title: "Bucket hotel",
      dayId: "bucket",
      placeId: "p-nord",
      date: "2026-10-12",
      booked: true,
    },
    {
      id: "stay-last",
      kind: "stay",
      title: "Hotel Strasbourg",
      dayId: "d3",
      placeId: "p-strasbourg",
      booked: true,
    },
  ];
  const trip = makeTrip([...days, bucket], entries, places);
  const gaps = timelineGaps(trip);

  assert.equal(gaps.filter((gap) => gap.kind === "unbooked-stay").length, 0);
  assert.equal(gaps.filter((gap) => gap.kind === "booked-clash").length, 0);
  assert.deepEqual(
    gaps.filter((gap) => gap.kind === "missing-stay").map((gap) => gap.dayId),
    ["d2"],
  );
  const empty = gaps.filter((gap) => gap.kind === "empty-day");
  assert.equal(empty.length, 1);
  assert.equal(empty[0].dayId, "d2");
  assert.equal(empty[0].severity, "info");
  assert.equal(empty[0].message, "Nothing planned yet");
  assert.equal(empty[0].actionLabel, "Add stop");
});

// Inter-city transit legs whose station pins sit near the attractions suppress false-positive missing-leg gaps.
test("timelineGaps accepts nearby station legs for inter-city transitions", () => {
  const places: Place[] = [
    { id: "p-louvre", name: "Louvre Museum", lat: 48.8606, lon: 2.3376 },
    { id: "p-est", name: "Gare de l'Est", lat: 48.8768, lon: 2.3592 },
    { id: "p-stras-gare", name: "Gare de Strasbourg", lat: 48.5851, lon: 7.734 },
    { id: "p-cath", name: "Strasbourg Cathedral", lat: 48.5819, lon: 7.751 },
  ];
  const days: Day[] = [
    { id: "d1", title: "Day 1 · Paris", date: "2026-10-12" },
    { id: "d2", title: "Day 2 · Strasbourg", date: "2026-10-13" },
  ];
  const entries: Entry[] = [
    {
      id: "v1",
      kind: "visit",
      title: "Louvre",
      dayId: "d1",
      placeId: "p-louvre",
    },
    {
      id: "leg-train",
      kind: "leg",
      title: "High-speed train",
      dayId: "d2",
      placeId: "p-est",
      toPlaceId: "p-stras-gare",
      mode: "train",
      booked: true,
    },
    {
      id: "v2",
      kind: "visit",
      title: "Cathedral",
      dayId: "d2",
      placeId: "p-cath",
    },
  ];
  const trip = makeTrip(days, entries, places);
  assert.equal(timelineGaps(trip).filter((gap) => gap.kind === "missing-leg").length, 0);
});

// Fresh multi-day trips with zero entries stay calm without missing-stay warnings.
test("timelineGaps does not flag missing accommodation on completely empty days before planning starts", () => {
  const days: Day[] = [
    { id: "d1", title: "Day 1" },
    { id: "d2", title: "Day 2" },
    { id: "d3", title: "Day 3" },
    { id: "d4", title: "Day 4" },
  ];
  const blankTrip = makeTrip(days, [], []);
  assert.equal(timelineGaps(blankTrip).filter((gap) => gap.kind === "missing-stay").length, 0);

  // Adding activity on Day 1 only flags Day 1, leaving empty Days 2-4 quiet.
  const oneActivityTrip = makeTrip(
    days,
    [{ id: "v1", kind: "visit", title: "Louvre", dayId: "d1" }],
    [],
  );
  assert.deepEqual(
    timelineGaps(oneActivityTrip)
      .filter((gap) => gap.kind === "missing-stay")
      .map((gap) => gap.dayId),
    ["d1"],
  );
});

// Undecided choice groups with 2+ non-idea options prompt the user to pick; decided groups stay quiet.
test("timelineGaps emits undecided-choice only for groups with 2+ non-idea options and no valid activeOptionId", () => {
  const days: Day[] = [{ id: "d1", title: "Day 1 · Tokyo", date: "2026-10-12" }];
  const entries: Entry[] = [
    {
      id: "grp-undecided",
      kind: "group",
      title: "Tokyo hotel options",
      dayId: "d1",
    },
    { id: "opt-1", kind: "stay", title: "Option A", dayId: "d1", parentId: "grp-undecided" },
    { id: "opt-2", kind: "stay", title: "Option B", dayId: "d1", parentId: "grp-undecided" },
    { id: "opt-3", kind: "stay", title: "Option C", dayId: "d1", parentId: "grp-undecided" },
    {
      id: "opt-idea",
      kind: "stay",
      title: "Wildcard idea",
      dayId: "d1",
      parentId: "grp-undecided",
      isIdea: true,
    },
    {
      id: "grp-decided",
      kind: "group",
      title: "Kyoto ryokan",
      dayId: "d1",
      activeOptionId: "k-opt-1",
    },
    { id: "k-opt-1", kind: "stay", title: "Ryokan A", dayId: "d1", parentId: "grp-decided" },
    { id: "k-opt-2", kind: "stay", title: "Ryokan B", dayId: "d1", parentId: "grp-decided" },
    {
      id: "grp-single",
      kind: "group",
      title: "Single option",
      dayId: "d1",
    },
    { id: "s-opt-1", kind: "visit", title: "Only option", dayId: "d1", parentId: "grp-single" },
    {
      id: "s-opt-idea",
      kind: "visit",
      title: "Idea option",
      dayId: "d1",
      parentId: "grp-single",
      isIdea: true,
    },
    {
      id: "grp-stale-active",
      kind: "group",
      title: "Dinner choices",
      dayId: "d1",
      activeOptionId: "nonexistent-id",
    },
    { id: "d-opt-1", kind: "meal", title: "Sushi", dayId: "d1", parentId: "grp-stale-active" },
    { id: "d-opt-2", kind: "meal", title: "Ramen", dayId: "d1", parentId: "grp-stale-active" },
  ];

  const trip = makeTrip(days, entries, []);
  const undecided = timelineGaps(trip).filter((gap) => gap.kind === "undecided-choice");
  assert.equal(undecided.length, 2);

  const hotelGap = undecided.find((gap) => gap.fromEntryId === "grp-undecided");
  assert.ok(hotelGap);
  assert.equal(hotelGap.severity, "info");
  assert.equal(hotelGap.dayId, "d1");
  assert.equal(hotelGap.message, 'Pick 1 of 3 options in "Tokyo hotel options"');
  assert.equal(hotelGap.actionLabel, "Pick option");

  const dinnerGap = undecided.find((gap) => gap.fromEntryId === "grp-stale-active");
  assert.ok(dinnerGap);
  assert.equal(dinnerGap.message, 'Pick 1 of 2 options in "Dinner choices"');
  assert.equal(dinnerGap.actionLabel, "Pick option");
});

// Unlocated places on scheduled days collapse into one calm info gap per day and clear once coordinates exist.
test("timelineGaps emits one unlocated-place gap per day, deduplicates places, and clears once located", () => {
  const days: Day[] = [
    { id: "d1", title: "Day 1 · London", date: "2026-10-12" },
    { id: "d2", title: "Day 2 · Paris", date: "2026-10-13" },
    { id: "bucket", title: "Ideas", kind: "bucket" },
  ];
  const places: Place[] = [
    { id: "p-located", name: "King's Cross", lat: 51.5308, lon: -0.1238 },
    { id: "p-a", name: "Premier Inn London St Pancras" },
    { id: "p-b", name: "Pullman London St Pancras" },
    { id: "p-c", name: "Dishoom King's Cross" },
    { id: "p-single", name: "Mystery Cafe" },
    { id: "p-bucket", name: "Bucket Place" },
  ];
  const entries: Entry[] = [
    { id: "e-loc", kind: "visit", title: "Station", dayId: "d1", placeId: "p-located" },
    { id: "e-a1", kind: "stay", title: "Premier Inn", dayId: "d1", placeId: "p-a" },
    { id: "e-a2", kind: "stay", title: "Premier Inn backup", dayId: "d1", placeId: "p-a" },
    { id: "e-b", kind: "leg", title: "Walk", dayId: "d1", placeId: "p-located", toPlaceId: "p-b" },
    { id: "e-c", kind: "meal", title: "Dinner", dayId: "d1", placeId: "p-c" },
    { id: "e-single", kind: "meal", title: "Lunch", dayId: "d2", placeId: "p-single" },
    { id: "e-bucket", kind: "visit", title: "Someday", dayId: "bucket", placeId: "p-bucket" },
  ];

  const trip = makeTrip(days, entries, places);
  const unlocated = timelineGaps(trip).filter((gap) => gap.kind === "unlocated-place");
  assert.equal(unlocated.length, 2);

  const d1Gap = unlocated.find((gap) => gap.dayId === "d1");
  assert.ok(d1Gap);
  assert.equal(d1Gap.severity, "info");
  assert.equal(d1Gap.message, "3 places not on map");
  assert.equal(d1Gap.actionLabel, "Locate on map");
  assert.equal(d1Gap.hint, "Premier Inn London St Pancras, Pullman London St Pancras +1");

  const d2Gap = unlocated.find((gap) => gap.dayId === "d2");
  assert.ok(d2Gap);
  assert.equal(d2Gap.severity, "info");
  assert.equal(d2Gap.message, "Mystery Cafe not on map");
  assert.equal(d2Gap.fromLabel, "Mystery Cafe");
  assert.equal(d2Gap.actionLabel, "Locate on map");
  assert.equal(d2Gap.hint, undefined);

  // Setting coordinates removes the gap for that day.
  const locatedTrip = makeTrip(
    days,
    entries,
    places.map((place) =>
      place.id === "p-single" ? { ...place, lat: 48.8566, lon: 2.3522 } : place,
    ),
  );
  assert.deepEqual(
    timelineGaps(locatedTrip)
      .filter((gap) => gap.kind === "unlocated-place")
      .map((gap) => gap.dayId),
    ["d1"],
  );
});
