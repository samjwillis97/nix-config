import assert from "node:assert/strict";
import test from "node:test";
import { exampleTrip } from "../src/example.ts";
import {
  computePassportStats,
  decodeReadOnlySnapshot,
  encodeReadOnlySnapshot,
  isReadOnlyShareHash,
  renderPassportCardSvg,
  toReadOnlyShareUrl,
} from "../src/passport.ts";
import type { Entry, Trip } from "../src/types.ts";

function makeMinimalTrip(overrides: Partial<Trip> = {}): Trip {
  return {
    id: "trip-minimal",
    revision: 1,
    title: "Minimal getaway",
    currency: "USD",
    days: [{ id: "d1", title: "Day 1 · Kyoto" }],
    entries: [],
    places: [],
    ...overrides,
  };
}

test("toReadOnlyShareUrl appends mode=view while preserving origin, path, and fragment params", () => {
  assert.equal(
    toReadOnlyShareUrl("https://waybook.app/plan/#share/trip123/key456"),
    "https://waybook.app/plan/#share/trip123/key456?mode=view",
  );
  assert.equal(
    toReadOnlyShareUrl("https://waybook.app/?lang=en#share/trip123/key456?tab=map"),
    "https://waybook.app/?lang=en#share/trip123/key456?tab=map&mode=view",
  );
  assert.equal(
    toReadOnlyShareUrl("#share/trip123/key456?mode=edit"),
    "#share/trip123/key456?mode=view",
  );
  assert.equal(
    toReadOnlyShareUrl("#share/trip123/key456?mode=view"),
    "#share/trip123/key456?mode=view",
  );
  assert.equal(toReadOnlyShareUrl("https://waybook.app/"), "https://waybook.app/");
});

test("isReadOnlyShareHash detects view-mode share links and snapshot hashes", () => {
  assert.equal(isReadOnlyShareHash("#share/trip123/key456?mode=view"), true);
  assert.equal(isReadOnlyShareHash("#share/trip123/key456?tab=map&mode=view"), true);
  assert.equal(isReadOnlyShareHash("#snapshot/z1.abc123"), true);
  assert.equal(isReadOnlyShareHash("#snapshot/j1.abc123"), true);

  assert.equal(isReadOnlyShareHash("#share/trip123/key456"), false);
  assert.equal(isReadOnlyShareHash("#share/trip123/key456?mode=edit"), false);
  assert.equal(isReadOnlyShareHash("#share/onlyone?mode=view"), false);
  assert.equal(isReadOnlyShareHash("#snapshot/"), false);
  assert.equal(isReadOnlyShareHash("#other"), false);
});

test("encodeReadOnlySnapshot and decodeReadOnlySnapshot round-trip with z1 compression", async () => {
  const trip = exampleTrip();
  trip.proposals = [
    {
      id: "prop-1",
      authorLabel: "AI",
      title: "Optional detour",
      createdAt: "2026-05-01T00:00:00Z",
      actions: [],
    },
  ];
  const encoded = await encodeReadOnlySnapshot(trip);
  assert.equal(encoded.hash.startsWith("#snapshot/z1."), true);
  assert.equal(encoded.encodedBytes > 0, true);
  assert.equal(encoded.tooLargeForUrl, encoded.hash.length > 24_000);

  const decoded = await decodeReadOnlySnapshot(encoded.hash);
  assert.equal(decoded.id, trip.id);
  assert.equal(decoded.title, trip.title);
  assert.equal(decoded.days.length, trip.days.length);
  assert.equal(decoded.entries.length, trip.entries.length);
  assert.equal(decoded.proposals, undefined);

  // Also accepts raw payload without #snapshot/ prefix.
  const decodedFromRaw = await decodeReadOnlySnapshot(encoded.hash.slice("#snapshot/".length));
  assert.equal(decodedFromRaw.id, trip.id);
});

test("encodeReadOnlySnapshot falls back cleanly to j1 without CompressionStream", async () => {
  const original = globalThis.CompressionStream;
  const trip = makeMinimalTrip({
    entries: [
      {
        id: "e1",
        kind: "visit",
        title: "Fushimi Inari",
        dayId: "d1",
        note: "Private booking note",
      },
    ],
  });

  try {
    Object.defineProperty(globalThis, "CompressionStream", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const encoded = await encodeReadOnlySnapshot(trip);
    assert.equal(encoded.hash.startsWith("#snapshot/j1."), true);
    assert.equal(encoded.tooLargeForUrl, false);

    const decoded = await decodeReadOnlySnapshot(encoded.hash);
    assert.equal(decoded.title, "Minimal getaway");
    assert.equal(decoded.entries[0]?.note, "Private booking note");
  } finally {
    Object.defineProperty(globalThis, "CompressionStream", {
      value: original,
      configurable: true,
      writable: true,
    });
  }
});

test("encodeReadOnlySnapshot stripNotes removes private entry notes and proposals", async () => {
  const trip = makeMinimalTrip({
    proposals: [
      {
        id: "p1",
        authorLabel: "Helper",
        title: "Draft proposal",
        createdAt: "2026-05-01T00:00:00Z",
        actions: [],
      },
    ],
    entries: [
      {
        id: "e1",
        kind: "stay",
        title: "Ryokan",
        dayId: "d1",
        note: "Gate code 1234",
      },
    ],
  });

  const encoded = await encodeReadOnlySnapshot(trip, { stripNotes: true });
  const decoded = await decodeReadOnlySnapshot(encoded.hash);
  assert.equal(decoded.proposals, undefined);
  assert.equal(decoded.entries[0]?.note, undefined);
});

test("decodeReadOnlySnapshot rejects invalid payloads", async () => {
  await assert.rejects(() => decodeReadOnlySnapshot(""), /empty/i);
  await assert.rejects(() => decodeReadOnlySnapshot("#snapshot/"), /empty/i);
  await assert.rejects(() => decodeReadOnlySnapshot("#snapshot/x9.abc"), /prefix/i);
  await assert.rejects(() => decodeReadOnlySnapshot("#snapshot/j1.not valid!"), /base64url/i);
  await assert.rejects(() => decodeReadOnlySnapshot("#snapshot/z1.!!!"), /base64url/i);
});

test("computePassportStats summarizes exampleTrip accurately", () => {
  const trip = exampleTrip();
  const stats = computePassportStats(trip);

  assert.equal(stats.title, "Paris → Istanbul");
  assert.equal(stats.currency, "EUR");
  assert.equal(stats.dayCount, 15);
  assert.equal(stats.nightCount, 14);
  assert.equal(stats.totalKm > 2000, true);
  assert.deepEqual(
    stats.countries.map((c) => c.code),
    ["FR", "DE", "AT", "HU", "RS", "BG", "TR"],
  );
  assert.equal(
    stats.countries.some((c) => c.code === "AU"),
    false,
  );
  assert.equal(stats.transportCounts.flight, 2);
  assert.equal(stats.transportCounts.train, 8);
  assert.equal(stats.transportCounts.ferry, 1);
  assert.equal(stats.bookedStopCount, 19);
  assert.equal(stats.bookedPercent > 0 && stats.bookedPercent <= 100, true);
  assert.equal(stats.bookedMinor > 0, true);
  assert.equal(stats.plannedMinor > 0, true);
  assert.equal(stats.actualMinor, 0);
  assert.equal(stats.cities.includes("Paris"), true);
  assert.equal(stats.cities.includes("Istanbul"), true);
  assert.equal(stats.routePoints.length >= 10, true);
  assert.equal(stats.routePoints[0]?.label, "Paris");
  assert.equal(stats.routePoints.at(-1)?.label, "Istanbul");
});

test("computePassportStats excludes outbound-only home airport and sums actualCostMinor structurally", () => {
  const entryWithActual: Entry & { actualCostMinor?: number } = {
    id: "e-hotel",
    kind: "stay",
    title: "Hotel",
    dayId: "d1",
    placeId: "p-paris",
    booked: true,
    costMinor: 20_000,
    actualCostMinor: 18_500,
  };
  const trip = makeMinimalTrip({
    currency: "EUR",
    startDate: "2026-06-01",
    days: [{ id: "d1", title: "Day 1 · Paris" }],
    places: [
      { id: "p-syd", name: "Sydney Airport SYD", lat: -33.94, lon: 151.17 },
      { id: "p-paris", name: "Paris", lat: 48.86, lon: 2.35 },
    ],
    entries: [
      {
        id: "e-flight",
        kind: "leg",
        mode: "flight",
        title: "SYD → CDG",
        dayId: "d1",
        placeId: "p-syd",
        toPlaceId: "p-paris",
      },
      entryWithActual,
    ],
  });

  const stats = computePassportStats(trip);
  assert.deepEqual(
    stats.countries.map((c) => c.code),
    ["FR"],
  );
  assert.equal(stats.actualMinor, 18_500);
  assert.equal(stats.dateRangeLabel, "Jun 1, 2026");
});

test("renderPassportCardSvg renders valid light and dark 1200x630 editorial cards", () => {
  const trip = exampleTrip();
  const lightSvg = renderPassportCardSvg(trip, { theme: "light" });
  const darkSvg = renderPassportCardSvg(trip, { theme: "dark" });

  for (const svg of [lightSvg, darkSvg]) {
    assert.equal(svg.startsWith("<svg "), true);
    assert.equal(svg.includes('viewBox="0 0 1200 630"'), true);
    assert.equal(svg.includes("WAYBOOK PASSPORT"), true);
    assert.equal(svg.includes("2 Flights"), true);
    assert.equal(svg.includes("8 Trains"), true);
    assert.equal(svg.includes("NaN"), false);
    assert.equal(svg.includes("<script"), false);
    assert.equal(svg.includes("<foreignObject"), false);
  }
  assert.equal(lightSvg.includes("#f7f6f3"), true);
  assert.equal(darkSvg.includes("#141517"), true);
});

test("renderPassportCardSvg escapes XML characters and handles zero-coordinate trips without NaN", () => {
  const trip = makeMinimalTrip({
    title: `AT&T <Escape> "Test" 'Trip'`,
    days: [{ id: "d1", title: "Day 1" }],
    entries: [{ id: "e1", kind: "note", title: "Think about dates", dayId: "d1" }],
  });

  const svg = renderPassportCardSvg(trip);
  assert.equal(svg.includes('viewBox="0 0 1200 630"'), true);
  assert.equal(svg.includes("AT&amp;T &lt;Escape&gt; &quot;Test&quot; &apos;Trip&apos;"), true);
  assert.equal(svg.includes("<Escape>"), false);
  assert.equal(svg.includes("Add mapped stops to draw your route"), true);
  assert.equal(svg.includes("NaN"), false);
});
