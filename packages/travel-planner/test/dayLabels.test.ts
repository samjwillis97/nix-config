// Tests day label computation, transit detection, date notes and duration summaries.
import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Place, Trip } from "../src/types.ts";
import { exampleTrip } from "../src/example.ts";
import {
  computeDayLabels,
  isTransitDay,
  tripDurationSummary,
} from "../src/dayLabels.ts";

function makeTrip(
  days: Day[],
  entries: Entry[] = [],
  places: Place[] = [],
): Trip {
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

function labelOf(trip: Trip, dayId: string) {
  const label = computeDayLabels(trip).get(dayId);
  assert.ok(label, `missing label for day "${dayId}"`);
  return label;
}

// The Paris → Istanbul sample labels Before/After as Transit and numbers the 15 tour days.
test("Paris → Istanbul example labels transit brackets and Day 1..15 cleanly", () => {
  const trip = exampleTrip();
  const labels = computeDayLabels(trip);
  const before = trip.days.find((day) => day.title.startsWith("Before"));
  const after = trip.days.find((day) => day.title.startsWith("After"));
  const day1 = trip.days.find((day) => day.title === "Day 1 · Paris");
  const day15 = trip.days.find((day) => day.title === "Day 15 · Istanbul");
  assert.ok(before && after && day1 && day15);

  assert.deepEqual(labels.get(before.id), {
    dayId: before.id,
    kind: "transit",
    dayNumber: null,
    shortLabel: "Transit",
    chipLabel: "Transit · Sydney → Paris",
  });
  assert.deepEqual(labels.get(day1.id), {
    dayId: day1.id,
    kind: "day",
    dayNumber: 1,
    shortLabel: "Day 1",
    chipLabel: "Day 1 · Paris",
  });
  assert.deepEqual(labels.get(day15.id), {
    dayId: day15.id,
    kind: "day",
    dayNumber: 15,
    shortLabel: "Day 15",
    chipLabel: "Day 15 · Istanbul",
  });
  assert.deepEqual(labels.get(after.id), {
    dayId: after.id,
    kind: "transit",
    dayNumber: null,
    shortLabel: "Transit",
    chipLabel: "Transit · Istanbul → Sydney",
  });

  assert.equal(isTransitDay(trip, before), true);
  assert.equal(isTransitDay(trip, day1), false);
  assert.equal(isTransitDay(trip, day15), false);
  assert.equal(isTransitDay(trip, after), true);

  assert.deepEqual(tripDurationSummary(trip), {
    days: 15,
    nights: 14,
    transitDays: 2,
    label: "15 days · 2 transit",
  });
});

// Bucket days stay unnumbered and never steal a Day N from scheduled days.
test("bucket days label as Ideas and do not increment day numbers", () => {
  const trip = makeTrip([
    { id: "bucket-1", title: "Ideas", kind: "bucket" },
    { id: "d1", title: "Paris" },
    { id: "bucket-2", title: "Loose thoughts", kind: "bucket" },
    { id: "d2", title: "Day 2 · Lyon" },
  ]);

  assert.deepEqual(labelOf(trip, "bucket-1"), {
    dayId: "bucket-1",
    kind: "bucket",
    dayNumber: null,
    shortLabel: "Ideas",
    chipLabel: "Ideas",
  });
  assert.deepEqual(labelOf(trip, "bucket-2"), {
    dayId: "bucket-2",
    kind: "bucket",
    dayNumber: null,
    shortLabel: "Ideas",
    chipLabel: "Ideas · Loose thoughts",
  });
  assert.deepEqual(labelOf(trip, "d1"), {
    dayId: "d1",
    kind: "day",
    dayNumber: 1,
    shortLabel: "Day 1",
    chipLabel: "Day 1 · Paris",
  });
  assert.deepEqual(labelOf(trip, "d2"), {
    dayId: "d2",
    kind: "day",
    dayNumber: 2,
    shortLabel: "Day 2",
    chipLabel: "Day 2 · Lyon",
  });

  assert.equal(isTransitDay(trip, trip.days[0]), false);
  assert.deepEqual(tripDurationSummary(trip), {
    days: 2,
    nights: 1,
    transitDays: 0,
    label: "2 days",
  });
});

// Transit detection accepts title prefixes and all-long-haul days only, never mixed city days.
test("isTransitDay classifies prefixes and long-haul-only days but not city days", () => {
  const days: Day[] = [
    { id: "before", title: "Before · Sydney → Paris" },
    { id: "after", title: "After · Istanbul → Sydney" },
    { id: "transit", title: "Transit" },
    { id: "travel", title: "Travel day" },
    { id: "fly", title: "Fly to Paris" },
    { id: "flight", title: "Flight home" },
    { id: "beforehand", title: "Beforehand in Paris" },
    { id: "flight-leg", title: "Sydney to Paris" },
    { id: "ferry-leg", title: "Island hop" },
    { id: "long-duration-leg", title: "Long ride" },
    { id: "short-leg", title: "Morning train" },
    { id: "city", title: "Paris" },
    { id: "empty", title: "Empty day" },
    { id: "ideas-only", title: "Idea flight" },
    { id: "flight-plus-idea", title: "Flight with idea" },
  ];
  const entries: Entry[] = [
    {
      id: "e-flight",
      kind: "leg",
      title: "Fly to Paris",
      dayId: "flight-leg",
      mode: "flight",
    },
    {
      id: "e-ferry",
      kind: "leg",
      title: "Ferry to island",
      dayId: "ferry-leg",
      mode: "ferry",
    },
    {
      id: "e-long",
      kind: "leg",
      title: "Overnight coach",
      dayId: "long-duration-leg",
      mode: "bus",
      durationMin: 300,
    },
    {
      id: "e-short",
      kind: "leg",
      title: "Train to Lyon",
      dayId: "short-leg",
      mode: "train",
      durationMin: 90,
    },
    {
      id: "e-visit",
      kind: "visit",
      title: "Louvre",
      dayId: "city",
    },
    {
      id: "e-stay",
      kind: "stay",
      title: "Hotel",
      dayId: "city",
    },
    {
      id: "e-idea-flight",
      kind: "leg",
      title: "Maybe fly",
      dayId: "ideas-only",
      mode: "flight",
      isIdea: true,
    },
    {
      id: "e-active-flight",
      kind: "leg",
      title: "Fly to Paris",
      dayId: "flight-plus-idea",
      mode: "flight",
    },
    {
      id: "e-idea-visit",
      kind: "visit",
      title: "Maybe museum",
      dayId: "flight-plus-idea",
      isIdea: true,
    },
  ];
  const trip = makeTrip(days, entries);

  for (const id of [
    "before",
    "after",
    "transit",
    "travel",
    "fly",
    "flight",
    "flight-leg",
    "ferry-leg",
    "long-duration-leg",
    "flight-plus-idea",
  ]) {
    const day = days.find((candidate) => candidate.id === id);
    assert.ok(day);
    assert.equal(isTransitDay(trip, day), true, `expected ${id} to be transit`);
  }
  for (const id of ["beforehand", "short-leg", "city", "empty", "ideas-only"]) {
    const day = days.find((candidate) => candidate.id === id);
    assert.ok(day);
    assert.equal(
      isTransitDay(trip, day),
      false,
      `expected ${id} not to be transit`,
    );
  }

  // A bucket day never becomes transit even when its title starts like travel.
  const bucket: Day = {
    id: "bucket-traffic",
    title: "Travel ideas",
    kind: "bucket",
  };
  assert.equal(isTransitDay(trip, bucket), false);
});

// Long-haul flights between normal days are transit and do not consume a day number.
test("transit sections between tour days do not increment numbering", () => {
  const trip = makeTrip(
    [
      { id: "before", title: "Before · Sydney → Paris" },
      { id: "d1", title: "Day 1 · Paris" },
      { id: "long", title: "Paris → Istanbul" },
      { id: "d2", title: "Day 2 · Strasbourg" },
      { id: "after", title: "After · Istanbul → Sydney" },
    ],
    [
      {
        id: "long-flight",
        kind: "leg",
        title: "Fly to Istanbul",
        dayId: "long",
        mode: "flight",
      },
    ],
  );

  assert.equal(labelOf(trip, "before").dayNumber, null);
  assert.equal(labelOf(trip, "d1").dayNumber, 1);
  assert.equal(labelOf(trip, "long").kind, "transit");
  assert.equal(labelOf(trip, "long").dayNumber, null);
  assert.equal(labelOf(trip, "long").shortLabel, "Transit");
  assert.equal(labelOf(trip, "long").chipLabel, "Transit · Paris → Istanbul");
  assert.equal(labelOf(trip, "d2").dayNumber, 2);
  assert.equal(labelOf(trip, "d2").shortLabel, "Day 2");
  assert.equal(labelOf(trip, "after").kind, "transit");
  assert.deepEqual(tripDurationSummary(trip), {
    days: 2,
    nights: 1,
    transitDays: 3,
    label: "2 days · 3 transit",
  });
});

// Overnight and multi-day legs annotate their day with the arrival offset.
test("dateRangeNote explains overnight and multi-day arrivals", () => {
  const trip = makeTrip(
    [
      { id: "overnight", title: "Sydney → Paris" },
      { id: "multi", title: "Day 1 · Paris" },
      { id: "same-day", title: "Day 2 · Lyon" },
      { id: "open-ended", title: "Day 3 · Nice" },
    ],
    [
      {
        id: "e-overnight",
        kind: "leg",
        title: "Fly to Paris",
        dayId: "overnight",
        mode: "flight",
        date: "2026-10-10",
        endDate: "2026-10-11",
      },
      {
        id: "e-multi",
        kind: "leg",
        title: "Train to Paris",
        dayId: "multi",
        mode: "train",
        durationMin: 120,
        date: "2026-10-12",
        endDate: "2026-10-14",
      },
      {
        id: "e-same-day",
        kind: "leg",
        title: "Train to Lyon",
        dayId: "same-day",
        mode: "train",
        durationMin: 120,
        date: "2026-10-15",
        endDate: "2026-10-15",
      },
      {
        id: "e-open-ended",
        kind: "leg",
        title: "Train to Nice",
        dayId: "open-ended",
        mode: "train",
        durationMin: 120,
        date: "2026-10-16",
      },
    ],
  );

  const overnight = labelOf(trip, "overnight");
  assert.equal(overnight.kind, "transit");
  assert.equal(overnight.dateRangeNote, "+1 day arrival");
  assert.equal(labelOf(trip, "multi").dateRangeNote, "+2 days arrival");
  assert.equal(labelOf(trip, "same-day").dateRangeNote, undefined);
  assert.equal(labelOf(trip, "open-ended").dateRangeNote, undefined);
});

// Duplicate Day N prefixes and exact duplicate titles never repeat in chip labels.
test("chip labels strip redundant Day N prefixes cleanly", () => {
  const trip = makeTrip([
    { id: "d1", title: "Day 1 · Day 1" },
    { id: "d2", title: "Day 2 · Day 2 · Paris" },
    { id: "d3", title: "Day 3" },
    { id: "d4", title: "Day 4 · Lyon" },
    { id: "d5", title: "Day 99 · Nice" },
  ]);

  assert.equal(labelOf(trip, "d1").shortLabel, "Day 1");
  assert.equal(labelOf(trip, "d1").chipLabel, "Day 1");
  assert.equal(labelOf(trip, "d2").dayNumber, 2);
  assert.equal(labelOf(trip, "d2").chipLabel, "Day 2 · Paris");
  assert.equal(labelOf(trip, "d3").chipLabel, "Day 3");
  assert.equal(labelOf(trip, "d4").chipLabel, "Day 4 · Lyon");
  assert.equal(labelOf(trip, "d5").dayNumber, 5);
  assert.equal(labelOf(trip, "d5").shortLabel, "Day 5");
  assert.equal(labelOf(trip, "d5").chipLabel, "Day 5 · Nice");
});

// Duration summaries handle single days, no-transit trips and transit-only trips.
test("tripDurationSummary formats singular, plural and transit labels", () => {
  const single = makeTrip([{ id: "d1", title: "Paris" }]);
  assert.deepEqual(tripDurationSummary(single), {
    days: 1,
    nights: 0,
    transitDays: 0,
    label: "1 day",
  });

  const fourDays = makeTrip([
    { id: "d1", title: "Paris" },
    { id: "d2", title: "Lyon" },
    { id: "d3", title: "Nice" },
    { id: "d4", title: "Marseille" },
  ]);
  assert.deepEqual(tripDurationSummary(fourDays), {
    days: 4,
    nights: 3,
    transitDays: 0,
    label: "4 days",
  });

  const oneTransitDay = makeTrip([
    { id: "before", title: "Before · Sydney → Paris" },
    { id: "d1", title: "Paris" },
    { id: "d2", title: "Lyon" },
  ]);
  assert.deepEqual(tripDurationSummary(oneTransitDay), {
    days: 2,
    nights: 1,
    transitDays: 1,
    label: "2 days · 1 transit",
  });

  const transitOnly = makeTrip([
    { id: "before", title: "Before · Sydney → Paris" },
    { id: "bucket", title: "Ideas", kind: "bucket" },
    { id: "after", title: "After · Istanbul → Sydney" },
  ]);
  assert.deepEqual(tripDurationSummary(transitOnly), {
    days: 0,
    nights: 0,
    transitDays: 2,
    label: "0 days · 2 transit",
  });
});
