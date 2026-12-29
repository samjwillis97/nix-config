// Unit tests for pure disposable Lenses and live spend formula calculations.
import test from "node:test";
import assert from "node:assert/strict";
import {
  LENS_COMMAND_PREFIX,
  LENS_PRESETS,
  availableFormulaCurrencies,
  computeSpendFormula,
  defaultLensConfig,
  evaluateLens,
  loadKeptLens,
  parseLensCommandId,
  saveKeptLens,
} from "../src/lenses.ts";
import type { Trip } from "../src/types.ts";

function fixtureTrip(): Trip {
  return {
    id: "trip-lens-1",
    title: "Paris & Munich",
    window: "4 days",
    currency: "EUR",
    startDate: "2026-06-01",
    revision: 1,
    fxRates: {
      USD: { rate: 0.9, source: "manual", updatedAt: "2026-06-01" },
    },
    travelers: [
      { id: "t1", name: "Sam" },
      { id: "t2", name: "Maya" },
    ],
    days: [
      { id: "d1", title: "Paris arrival", date: "2026-06-01" },
      { id: "d2", title: "Paris museum day", date: "2026-06-02" },
      { id: "bucket", title: "Ideas", kind: "bucket" },
    ],
    places: [
      { id: "p-hotel", name: "Hotel Fabric", lat: 48.864, lon: 2.371 },
      { id: "p-cafe", name: "Cafe Oberkampf", lat: 48.865, lon: 2.372 },
      { id: "p-far", name: "Versailles", lat: 48.8049, lon: 2.1204 },
      { id: "p-munich", name: "Marienplatz", lat: 48.137, lon: 11.576 },
    ],
    entries: [
      {
        id: "e-stay",
        kind: "stay",
        title: "Hotel Fabric",
        dayId: "d1",
        placeId: "p-hotel",
        booked: true,
        costMinor: 20000,
        costCurrency: "EUR",
      },
      {
        id: "e-dinner",
        kind: "meal",
        title: "Clamato",
        note: "Reserve counter seats",
        dayId: "d1",
        booked: false,
        costMinor: 9000,
        costCurrency: "EUR",
      },
      {
        id: "e-museum",
        kind: "visit",
        title: "Louvre",
        dayId: "d2",
        booked: true,
        costMinor: 2000,
        costCurrency: "EUR",
      },
      {
        id: "e-taxi",
        kind: "leg",
        title: "Airport train",
        dayId: "d1",
        booked: false,
        costMinor: 2000,
        costCurrency: "USD",
      },
      {
        id: "e-idea-near",
        kind: "visit",
        title: "Morning espresso",
        dayId: "bucket",
        placeId: "p-cafe",
        isIdea: true,
        costMinor: 500,
        costCurrency: "EUR",
      },
      {
        id: "e-idea-far",
        kind: "visit",
        title: "Palace of Versailles",
        dayId: "bucket",
        placeId: "p-far",
        isIdea: true,
        costMinor: 3000,
        costCurrency: "EUR",
      },
    ],
  };
}

test("parseLensCommandId parses known lens command identifiers only", () => {
  for (const preset of LENS_PRESETS) {
    assert.equal(parseLensCommandId(`${LENS_COMMAND_PREFIX}${preset.id}`), preset.id);
  }
  assert.equal(parseLensCommandId("lens:unknown"), null);
  assert.equal(parseLensCommandId("add-day"), null);
});

test("evaluateLens unbooked returns unbooked stays, legs, and meals only", () => {
  const trip = fixtureTrip();
  const result = evaluateLens(trip, defaultLensConfig("unbooked", trip.currency));
  assert.equal(result.tag, "Unbooked");
  assert.equal(result.totalCount, 2);
  assert.deepEqual(result.items.map((item) => item.entryId).sort(), ["e-dinner", "e-taxi"]);
});

test("evaluateLens gaps surfaces timeline gaps cleanly", () => {
  const trip = fixtureTrip();
  // Create a time overlap on day 2 so timelineGaps emits a concrete clash.
  trip.entries = trip.entries.map((entry) =>
    entry.id === "e-museum" ? { ...entry, time: "10:00", endTime: "12:00" } : entry,
  );
  trip.entries.push({
    id: "e-overlap",
    kind: "visit",
    title: "Orsay",
    dayId: "d2",
    time: "11:00",
    endTime: "13:00",
  });
  const result = evaluateLens(trip, defaultLensConfig("gaps", trip.currency));
  assert.equal(result.tag, "Gaps");
  assert.ok(result.totalCount >= 1);
  assert.equal(result.items.length, result.totalCount);
  assert.ok(result.items.some((item) => /overlap/i.test(item.title)));
});

test("evaluateLens under-budget respects configured threshold in trip currency", () => {
  const trip = fixtureTrip();
  // Default €25 threshold includes Louvre (€20), Airport train ($20 = €18), and Morning espresso (€5).
  const defaultResult = evaluateLens(trip, defaultLensConfig("under-budget", trip.currency));
  assert.deepEqual(defaultResult.items.map((item) => item.entryId).sort(), [
    "e-idea-near",
    "e-museum",
    "e-taxi",
  ]);

  // Tighter €10 threshold keeps only Morning espresso (€5).
  const tightResult = evaluateLens(trip, { preset: "under-budget", maxCostMinor: 1000 });
  assert.deepEqual(
    tightResult.items.map((item) => item.entryId),
    ["e-idea-near"],
  );
});

test("evaluateLens nearby-ideas ranks ideas within configured radius of stays", () => {
  const trip = fixtureTrip();
  const near = evaluateLens(trip, { preset: "nearby-ideas", maxDistanceKm: 2 });
  assert.deepEqual(
    near.items.map((item) => item.entryId),
    ["e-idea-near"],
  );
  assert.match(near.items[0].badge ?? "", /km$/);

  const wide = evaluateLens(trip, { preset: "nearby-ideas", maxDistanceKm: 30 });
  assert.deepEqual(
    wide.items.map((item) => item.entryId),
    ["e-idea-near", "e-idea-far"],
  );
});

test("evaluateLens split computes exact 50/50 and 60/40 shares with traveler names", () => {
  const trip = fixtureTrip();
  // Booked + planned base total = 20000 + 9000 + 2000 + round(2000*0.9)=1800 => 32800 (€328.00)
  const split50 = evaluateLens(trip, { preset: "split", splitRatio: 0.5 });
  assert.equal(split50.splitRows?.length, 2);
  assert.equal(split50.splitRows?.[0].label, "Sam");
  assert.equal(split50.splitRows?.[1].label, "Maya");
  assert.equal(split50.splitRows?.[0].amountMinor, 16400);
  assert.equal(split50.splitRows?.[1].amountMinor, 16400);

  const split60 = evaluateLens(trip, { preset: "split", splitRatio: 0.6 });
  assert.equal(split60.title, "Split 60/40");
  assert.equal(split60.splitRows?.[0].amountMinor, 19680);
  assert.equal(split60.splitRows?.[1].amountMinor, 13120);
  assert.equal(
    (split60.splitRows?.[0].amountMinor ?? 0) + (split60.splitRows?.[1].amountMinor ?? 0),
    32800,
  );
});

test("evaluateLens search matches titles, notes, places, and day titles case-insensitively", () => {
  const trip = fixtureTrip();
  const noteHit = evaluateLens(trip, { preset: "search", keyword: "counter" });
  assert.deepEqual(
    noteHit.items.map((item) => item.entryId),
    ["e-dinner"],
  );
  const placeHit = evaluateLens(trip, { preset: "search", keyword: "oberkampf" });
  assert.deepEqual(
    placeHit.items.map((item) => item.entryId),
    ["e-idea-near"],
  );
  const empty = evaluateLens(trip, { preset: "search", keyword: "   " });
  assert.equal(empty.totalCount, 0);
});

test("computeSpendFormula builds category equation, toggles ideas, splits, and flips currency", () => {
  const trip = fixtureTrip();
  assert.deepEqual(availableFormulaCurrencies(trip), ["EUR", "USD"]);

  const base = computeSpendFormula(trip, {
    includeIdeas: false,
    splitPercent: 100,
    displayCurrency: "EUR",
  });
  assert.equal(base.totalMinor, 32800);
  assert.equal(base.perPersonMinor, 32800);
  assert.match(base.expression, /stays/);
  assert.match(base.expression, /meals/);
  assert.match(base.expression, /visits/);
  assert.match(base.expression, /transport/);
  assert.equal(base.nativeLines.length, 1);
  assert.equal(base.nativeLines[0].currency, "USD");

  const withIdeasAndSplit = computeSpendFormula(trip, {
    includeIdeas: true,
    splitPercent: 60,
    displayCurrency: "EUR",
  });
  assert.equal(withIdeasAndSplit.totalMinor, 36300); // + 500 + 3000 ideas
  assert.equal(withIdeasAndSplit.perPersonMinor, Math.round(36300 * 0.6));

  const flippedUsd = computeSpendFormula(trip, {
    includeIdeas: false,
    splitPercent: 100,
    displayCurrency: "USD",
  });
  assert.equal(flippedUsd.currency, "USD");
  assert.equal(flippedUsd.isConverted, true);
  assert.equal(flippedUsd.totalMinor, Math.round(32800 / 0.9));

  const day1 = computeSpendFormula(trip, {
    dayId: "d1",
    includeIdeas: false,
    splitPercent: 100,
    displayCurrency: "EUR",
  });
  assert.equal(day1.scopeLabel, "Paris arrival");
  assert.equal(day1.totalMinor, 30800);
});

test("loadKeptLens and saveKeptLens safely no-op when localStorage is absent", () => {
  assert.equal(loadKeptLens("trip-lens-1"), null);
  assert.doesNotThrow(() => saveKeptLens("trip-lens-1", { preset: "unbooked", kept: true }));
  assert.doesNotThrow(() => saveKeptLens("trip-lens-1", null));
});
