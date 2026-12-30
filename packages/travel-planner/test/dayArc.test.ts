import assert from "node:assert/strict";
import test from "node:test";
import { computeDayLabels } from "../src/dayLabels.ts";
import {
  buildDayArcItems,
  clampDayJumpIndex,
  computeArcFadeState,
  computeArcStepDelta,
  filterDayArcItems,
  formatCompactArcTitle,
  groupDayJumpItems,
  resolveDayJumpKeyIndex,
  shouldShowDayJumpFilter,
  shouldShowDayJumpTrigger,
} from "../src/dayArc.ts";
import type { Day, Entry, Trip } from "../src/types.ts";

function buildStressTrip(count: number): Trip {
  const cities = ["Sydney", "Strasbourg", "Budapest", "Prague", "Kyoto", "Yogyakarta"];
  const days: Day[] = Array.from({ length: count }, (_, idx) => {
    const city = cities[Math.floor(idx / 3) % cities.length];
    return {
      id: `d${idx + 1}`,
      title: `Day ${idx + 1} · ${city}`,
      date: `2027-05-${String((idx % 28) + 1).padStart(2, "0")}`,
    };
  });
  days.push({ id: "bucket-ideas", title: "Ideas", kind: "bucket" });

  const entries: Entry[] = [
    {
      id: "e1",
      dayId: "d1",
      kind: "visit",
      title: "Opera House",
      booked: true,
    },
    {
      id: "e2",
      dayId: "d1",
      kind: "meal",
      title: "Harbour lunch",
      isIdea: true,
    },
    {
      id: "e3",
      dayId: "d42",
      kind: "visit",
      title: "Fushimi Inari",
      booked: true,
    },
  ];

  return {
    id: "trip-stress-45",
    revision: 1,
    title: "Stress 45 Days",
    currency: "EUR",
    days,
    entries,
    places: [],
  };
}

test("formatCompactArcTitle strips Day/Before prefixes and truncates long names", () => {
  assert.equal(formatCompactArcTitle("Day 1 · Paris"), "Paris");
  assert.equal(formatCompactArcTitle("Before · Pack bags"), "Pack bags");
  assert.equal(formatCompactArcTitle("Day 12 · Yogyakarta Old Town"), "Yogyakarta Ol…");
  assert.equal(formatCompactArcTitle("  Budapest  "), "Budapest");
});

test("threshold helpers stay quiet on short trips and activate on long trips", () => {
  assert.equal(shouldShowDayJumpTrigger(3, false), false);
  assert.equal(shouldShowDayJumpTrigger(5, false), false);
  assert.equal(shouldShowDayJumpTrigger(5, true), true);
  assert.equal(shouldShowDayJumpTrigger(8, false), true);
  assert.equal(shouldShowDayJumpFilter(9), false);
  assert.equal(shouldShowDayJumpFilter(10), true);
});

test("computeArcFadeState and computeArcStepDelta behave cleanly across scroll positions", () => {
  assert.deepEqual(computeArcFadeState(0, 500, 600), {
    canLeft: false,
    canRight: false,
    isOverflowing: false,
  });
  assert.deepEqual(computeArcFadeState(0, 1200, 400), {
    canLeft: false,
    canRight: true,
    isOverflowing: true,
  });
  assert.deepEqual(computeArcFadeState(300, 1200, 400), {
    canLeft: true,
    canRight: true,
    isOverflowing: true,
  });
  assert.deepEqual(computeArcFadeState(800, 1200, 400), {
    canLeft: true,
    canRight: false,
    isOverflowing: true,
  });
  assert.equal(computeArcStepDelta(200, 1), 180);
  assert.equal(computeArcStepDelta(500, 1), 300);
  assert.equal(computeArcStepDelta(500, -1), -300);
});

test("buildDayArcItems excludes bucket days and counts active non-idea stops", () => {
  const trip = buildStressTrip(45);
  const items = buildDayArcItems(trip);
  assert.equal(items.length, 45);
  assert.equal(items[0].numText, "D1");
  assert.equal(items[0].shortName, "Sydney");
  assert.equal(items[0].hasBooked, true);
  assert.equal(items[0].stopCount, 1);
  assert.equal(items[41].numText, "D42");
  assert.equal(items[41].hasBooked, true);
  assert.equal(
    items.some((item) => item.dayId === "bucket-ideas"),
    false,
  );
});

test("filterDayArcItems matches day numbers, D-prefixes, cities, and multi-term queries", () => {
  const trip = buildStressTrip(45);
  const items = buildDayArcItems(trip);

  assert.deepEqual(
    filterDayArcItems(items, "42").map((item) => item.dayId),
    ["d42"],
  );
  assert.deepEqual(
    filterDayArcItems(items, "d42").map((item) => item.dayId),
    ["d42"],
  );
  assert.deepEqual(
    filterDayArcItems(items, "day 42").map((item) => item.dayId),
    ["d42"],
  );
  assert.equal(filterDayArcItems(items, "strasbourg").length, 9);
  assert.deepEqual(
    filterDayArcItems(items, "day 13 kyoto").map((item) => item.dayId),
    ["d13"],
  );
  assert.equal(filterDayArcItems(items, "nonexistent-city").length, 0);
  assert.equal(filterDayArcItems(items, "   ").length, 45);
});

test("groupDayJumpItems collapses consecutive cities when unfiltered and flattens when filtered", () => {
  const trip = buildStressTrip(12);
  const labels = computeDayLabels(trip);
  const items = buildDayArcItems(trip, labels);
  const scheduledDays = trip.days.filter((day) => day.kind !== "bucket");

  const grouped = groupDayJumpItems(scheduledDays, items, labels, "");
  assert.equal(grouped.length, 4);
  assert.equal(grouped[0].city, "Sydney");
  assert.equal(grouped[0].rangeLabel, "D1–3");
  assert.equal(grouped[1].city, "Strasbourg");
  assert.equal(grouped[1].rangeLabel, "D4–6");

  const filtered = filterDayArcItems(items, "budapest");
  const flat = groupDayJumpItems(scheduledDays, filtered, labels, "budapest");
  assert.equal(flat.length, 1);
  assert.equal(flat[0].key, "filtered");
  assert.equal(flat[0].items.length, 3);
});

test("resolveDayJumpKeyIndex and clampDayJumpIndex handle wrapping and edge bounds", () => {
  assert.equal(resolveDayJumpKeyIndex(0, "ArrowDown", 5), 1);
  assert.equal(resolveDayJumpKeyIndex(4, "ArrowDown", 5), 0);
  assert.equal(resolveDayJumpKeyIndex(0, "ArrowUp", 5), 4);
  assert.equal(resolveDayJumpKeyIndex(2, "Home", 5), 0);
  assert.equal(resolveDayJumpKeyIndex(2, "End", 5), 4);
  assert.equal(resolveDayJumpKeyIndex(2, "Enter", 5), null);
  assert.equal(resolveDayJumpKeyIndex(0, "ArrowDown", 0), null);
  assert.equal(clampDayJumpIndex(-3, 5), 0);
  assert.equal(clampDayJumpIndex(9, 5), 4);
  assert.equal(clampDayJumpIndex(3, 0), 0);
});
