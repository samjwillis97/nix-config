// Tests NOAA sunrise, sunset, golden hour, polar extremes and dayDaylight integration.
import test from "node:test";
import assert from "node:assert/strict";
import { computeDaylight, dayDaylight } from "../src/sunlight.ts";
import { exampleTrip } from "../src/example.ts";
import type { Trip } from "../src/types.ts";

function assertCloseMinutes(
  actual: number | null,
  expected: number,
  tolerance: number,
  label: string,
): void {
  assert.notEqual(actual, null, `${label} should not be null`);
  const diff = Math.abs(actual! - expected);
  assert.ok(
    diff <= tolerance,
    `${label}: expected ~${expected} min, got ${actual} min (diff ${diff})`,
  );
}

test("computeDaylight matches Paris summer solstice (CEST)", () => {
  const info = computeDaylight(48.8566, 2.3522, "2026-06-21", "Europe/Paris");
  assert.notEqual(info, null);
  assert.equal(info!.polarState, undefined);
  assert.equal(info!.timeZoneUsed, "Europe/Paris");
  // ~05:47 sunrise, ~21:57 sunset, ~16.2h daylight.
  assertCloseMinutes(info!.sunriseMin, 5 * 60 + 47, 4, "Paris sunrise");
  assertCloseMinutes(info!.sunsetMin, 21 * 60 + 57, 4, "Paris sunset");
  assert.ok(info!.goldenHourMin !== null && info!.goldenHourMin < info!.sunsetMin!);
  assert.ok(
    info!.daylightHours >= 16.0 && info!.daylightHours <= 16.4,
    `got ${info!.daylightHours}`,
  );
  assert.match(info!.sunriseLabel, /^05:4\d$/);
  assert.match(info!.sunsetLabel, /^21:5\d$/);
  assert.match(info!.goldenHourLabel, /^\d{2}:\d{2}$/);
});

test("computeDaylight matches Tokyo winter solstice (JST)", () => {
  const info = computeDaylight(35.6762, 139.6503, "2026-12-21", "Asia/Tokyo");
  assert.notEqual(info, null);
  assert.equal(info!.polarState, undefined);
  assert.equal(info!.timeZoneUsed, "Asia/Tokyo");
  // ~06:47 sunrise, ~16:32 sunset, ~9.8h daylight.
  assertCloseMinutes(info!.sunriseMin, 6 * 60 + 47, 4, "Tokyo sunrise");
  assertCloseMinutes(info!.sunsetMin, 16 * 60 + 32, 4, "Tokyo sunset");
  assert.ok(info!.goldenHourMin !== null && info!.goldenHourMin < info!.sunsetMin!);
  assert.ok(
    info!.daylightHours >= 9.6 && info!.daylightHours <= 10.0,
    `got ${info!.daylightHours}`,
  );
});

test("computeDaylight matches Sydney summer (AEDT)", () => {
  const info = computeDaylight(-33.8688, 151.2093, "2026-01-15", "Australia/Sydney");
  assert.notEqual(info, null);
  assert.equal(info!.polarState, undefined);
  assert.equal(info!.timeZoneUsed, "Australia/Sydney");
  // ~06:00 sunrise, ~20:09 sunset, ~14.1h–14.2h daylight.
  assertCloseMinutes(info!.sunriseMin, 6 * 60, 4, "Sydney sunrise");
  assertCloseMinutes(info!.sunsetMin, 20 * 60 + 9, 4, "Sydney sunset");
  assert.ok(info!.goldenHourMin !== null && info!.goldenHourMin < info!.sunsetMin!);
  assert.ok(
    info!.daylightHours >= 14.0 && info!.daylightHours <= 14.3,
    `got ${info!.daylightHours}`,
  );
});

test("computeDaylight detects polar day and polar night in Svalbard", () => {
  const summer = computeDaylight(78.2232, 15.6267, "2026-06-21", "Arctic/Longyearbyen");
  assert.notEqual(summer, null);
  assert.equal(summer!.polarState, "polar-day");
  assert.equal(summer!.sunriseMin, null);
  assert.equal(summer!.sunsetMin, null);
  assert.equal(summer!.goldenHourMin, null);
  assert.equal(summer!.sunriseLabel, "");
  assert.equal(summer!.sunsetLabel, "");
  assert.equal(summer!.goldenHourLabel, "");
  assert.equal(summer!.daylightHours, 24);

  const winter = computeDaylight(78.2232, 15.6267, "2026-12-21", "Arctic/Longyearbyen");
  assert.notEqual(winter, null);
  assert.equal(winter!.polarState, "polar-night");
  assert.equal(winter!.sunriseMin, null);
  assert.equal(winter!.sunsetMin, null);
  assert.equal(winter!.goldenHourMin, null);
  assert.equal(winter!.sunriseLabel, "");
  assert.equal(winter!.sunsetLabel, "");
  assert.equal(winter!.goldenHourLabel, "");
  assert.equal(winter!.daylightHours, 0);
});

test("computeDaylight falls back to longitude-based offset when timezone is missing or invalid", () => {
  const fallback = computeDaylight(35.6762, 139.6503, "2026-12-21");
  assert.notEqual(fallback, null);
  assert.equal(fallback!.timeZoneUsed, "UTC+9");
  assertCloseMinutes(fallback!.sunriseMin, 6 * 60 + 47, 4, "Tokyo fallback sunrise");

  const invalidZone = computeDaylight(35.6762, 139.6503, "2026-12-21", "Not/AZone");
  assert.notEqual(invalidZone, null);
  assert.equal(invalidZone!.timeZoneUsed, "UTC+9");
});

test("computeDaylight rejects invalid coordinates and dates", () => {
  assert.equal(computeDaylight(95, 2.35, "2026-06-21"), null);
  assert.equal(computeDaylight(48.85, Number.NaN, "2026-06-21"), null);
  assert.equal(computeDaylight(48.85, 2.35, "2026-02-30"), null);
  assert.equal(computeDaylight(48.85, 2.35, ""), null);
});

test("dayDaylight returns null for undated and bucket days and computes daylight when dated", () => {
  const undated = exampleTrip();
  const parisDay = undated.days.find((d) => d.title.includes("Paris"))!;
  assert.equal(dayDaylight(undated, parisDay), null);

  const dated: Trip = {
    id: "trip-sun",
    revision: 1,
    title: "Solstice",
    currency: "EUR",
    startDate: "2026-06-21",
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "b1", title: "Ideas", kind: "bucket", date: "2026-06-22" },
    ],
    places: [{ id: "p1", name: "Louvre", lat: 48.8606, lon: 2.3376 }],
    entries: [
      {
        id: "e1",
        kind: "visit",
        title: "Louvre",
        dayId: "d1",
        placeId: "p1",
        zone: "Europe/Paris",
      },
      { id: "e2", kind: "visit", title: "Bucket idea", dayId: "b1", placeId: "p1" },
    ],
  };

  assert.equal(dayDaylight(dated, dated.days[1]), null);
  const info = dayDaylight(dated, dated.days[0]);
  assert.notEqual(info, null);
  assert.equal(info!.timeZoneUsed, "Europe/Paris");
  assertCloseMinutes(info!.sunriseMin, 5 * 60 + 47, 4, "Day 1 Paris sunrise");
});

test("dayDaylight infers nearest airport IANA timezone when entry.zone is omitted", () => {
  const parisNoZone: Trip = {
    id: "trip-paris-inferred",
    revision: 1,
    title: "Paris June",
    currency: "EUR",
    startDate: "2026-06-15",
    days: [{ id: "d1", title: "Day 1 · Paris" }],
    places: [{ id: "p1", name: "Louvre", lat: 48.8606, lon: 2.3376 }],
    entries: [{ id: "e1", kind: "visit", title: "Louvre", dayId: "d1", placeId: "p1" }],
  };

  const info = dayDaylight(parisNoZone, parisNoZone.days[0]);
  const expected = computeDaylight(48.8606, 2.3376, "2026-06-15", "Europe/Paris");
  assert.notEqual(info, null);
  assert.notEqual(expected, null);
  assert.equal(info!.timeZoneUsed, "Europe/Paris");
  assert.equal(info!.sunriseLabel, expected!.sunriseLabel);
  assert.equal(info!.sunsetLabel, expected!.sunsetLabel);
  assertCloseMinutes(info!.sunriseMin, 5 * 60 + 46, 2, "Inferred Paris CEST sunrise");
  assertCloseMinutes(info!.sunsetMin, 21 * 60 + 56, 2, "Inferred Paris CEST sunset");

  // Mid-ocean (>600 km from any bundled airport) falls back to longitude-derived UTC offset.
  const midOcean: Trip = {
    id: "trip-ocean",
    revision: 1,
    title: "Open ocean",
    currency: "USD",
    startDate: "2026-06-15",
    days: [{ id: "d1", title: "Day 1 · At sea" }],
    places: [{ id: "p1", name: "Atlantic", lat: 30.0, lon: -45.0 }],
    entries: [{ id: "e1", kind: "visit", title: "Deck", dayId: "d1", placeId: "p1" }],
  };
  const oceanInfo = dayDaylight(midOcean, midOcean.days[0]);
  assert.notEqual(oceanInfo, null);
  assert.equal(oceanInfo!.timeZoneUsed, "UTC-3");
});

test("dayDaylight prefers destination stop and arrival timezone over departing flight zone", () => {
  const sydToTokyo: Trip = {
    id: "trip-syd-hnd",
    revision: 1,
    title: "Japan",
    currency: "JPY",
    startDate: "2026-06-15",
    days: [
      { id: "d1", title: "Day 1 · SYD → HND" },
      { id: "d2", title: "Day 2 · Arrival only" },
      { id: "d3", title: "Day 3 · Departure only" },
    ],
    places: [
      { id: "p-syd", name: "Sydney Airport", lat: -33.9461, lon: 151.1772 },
      { id: "p-hnd", name: "Tokyo Haneda", lat: 35.5494, lon: 139.7798 },
      { id: "p-shinjuku", name: "Shinjuku Hotel", lat: 35.6938, lon: 139.7034 },
    ],
    entries: [
      {
        id: "leg-d1",
        kind: "leg",
        mode: "flight",
        title: "QF25 SYD → HND",
        dayId: "d1",
        placeId: "p-syd",
        toPlaceId: "p-hnd",
        zone: "Australia/Sydney",
        endZone: "Asia/Tokyo",
      },
      {
        id: "stay-d1",
        kind: "stay",
        title: "Shinjuku Hotel",
        dayId: "d1",
        placeId: "p-shinjuku",
      },
      {
        id: "leg-d2",
        kind: "leg",
        mode: "flight",
        title: "QF25 SYD → HND",
        dayId: "d2",
        placeId: "p-syd",
        toPlaceId: "p-hnd",
        zone: "Australia/Sydney",
        endZone: "Asia/Tokyo",
      },
      {
        id: "leg-d3",
        kind: "leg",
        mode: "flight",
        title: "Depart Sydney",
        dayId: "d3",
        placeId: "p-syd",
        zone: "Australia/Sydney",
      },
    ],
  };

  // Day 1 uses Tokyo coordinates and Asia/Tokyo — never Australia/Sydney from the departing flight.
  const d1 = dayDaylight(sydToTokyo, sydToTokyo.days[0]);
  const expectedTokyo = computeDaylight(35.6938, 139.7034, "2026-06-15", "Asia/Tokyo");
  assert.notEqual(d1, null);
  assert.notEqual(expectedTokyo, null);
  assert.equal(d1!.timeZoneUsed, "Asia/Tokyo");
  assert.equal(d1!.sunriseLabel, expectedTokyo!.sunriseLabel);
  assert.equal(d1!.sunsetLabel, expectedTokyo!.sunsetLabel);
  assert.equal(d1!.sunriseMin, expectedTokyo!.sunriseMin);

  // Also verify without endZone on the leg: nearest airport still yields Asia/Tokyo.
  const noEndZone: Trip = {
    ...sydToTokyo,
    entries: sydToTokyo.entries.map((entry) => {
      if (entry.id === "leg-d1") {
        const { endZone: _drop, ...rest } = entry;
        return rest;
      }
      return entry;
    }),
  };
  const d1NoEndZone = dayDaylight(noEndZone, noEndZone.days[0]);
  assert.notEqual(d1NoEndZone, null);
  assert.equal(d1NoEndZone!.timeZoneUsed, "Asia/Tokyo");
  assert.equal(d1NoEndZone!.sunriseLabel, expectedTokyo!.sunriseLabel);

  // Day 2 has no stay/visit/meal, so it picks the arriving leg's destination (HND / Asia/Tokyo).
  const d2 = dayDaylight(sydToTokyo, sydToTokyo.days[1]);
  assert.notEqual(d2, null);
  assert.equal(d2!.timeZoneUsed, "Asia/Tokyo");

  // Day 3 has only a departing origin leg, so it falls back to SYD / Australia/Sydney.
  const d3 = dayDaylight(sydToTokyo, sydToTokyo.days[2]);
  assert.notEqual(d3, null);
  assert.equal(d3!.timeZoneUsed, "Australia/Sydney");
});

test("dayDaylight resolves Niš, Serbia to Europe/Belgrade instead of Europe/Sofia", () => {
  const serbiaTrip: Trip = {
    id: "trip-nis",
    revision: 1,
    title: "Serbia",
    currency: "RSD",
    startDate: "2026-06-15",
    days: [{ id: "d1", title: "Day 1 · Niš" }],
    places: [{ id: "p-nis", name: "Niš Fortress", lat: 43.3255, lon: 21.896 }],
    entries: [{ id: "e1", kind: "visit", title: "Niš Fortress", dayId: "d1", placeId: "p-nis" }],
  };

  const info = dayDaylight(serbiaTrip, serbiaTrip.days[0]);
  const expected = computeDaylight(43.3255, 21.896, "2026-06-15", "Europe/Belgrade");
  assert.notEqual(info, null);
  assert.notEqual(expected, null);
  assert.equal(info!.timeZoneUsed, "Europe/Belgrade");
  assert.equal(info!.sunriseLabel, expected!.sunriseLabel);
  assert.equal(info!.sunsetLabel, expected!.sunsetLabel);
});
