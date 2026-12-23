// Tests timezone offset, local-to-UTC conversion, short labels and flight leg timing.
import test from "node:test";
import assert from "node:assert/strict";
import {
  COMMON_TIMEZONES,
  computeLegTiming,
  formatZoneShort,
  localToUtcMs,
  zoneOffsetMinutes,
} from "../src/timezones.ts";

const JUNE_INSTANT = Date.parse("2026-06-10T12:00:00Z");
const JANUARY_INSTANT = Date.parse("2026-01-10T12:00:00Z");

// The common list exposes every major zone users expect and each entry resolves through Intl.
test("COMMON_TIMEZONES lists major zones that resolve as valid IANA identifiers", () => {
  for (const zone of [
    "Australia/Sydney",
    "Australia/Melbourne",
    "Pacific/Auckland",
    "Asia/Tokyo",
    "Asia/Seoul",
    "Asia/Singapore",
    "Asia/Bangkok",
    "Asia/Hong_Kong",
    "Europe/London",
    "Europe/Paris",
    "Europe/Berlin",
    "Europe/Amsterdam",
    "Europe/Zurich",
    "Europe/Vienna",
    "Europe/Budapest",
    "Europe/Belgrade",
    "Europe/Sofia",
    "Europe/Istanbul",
    "America/New_York",
    "America/Los_Angeles",
    "America/Chicago",
    "America/Vancouver",
    "UTC",
  ]) {
    assert.ok(COMMON_TIMEZONES.includes(zone), zone);
  }

  for (const zone of COMMON_TIMEZONES) {
    assert.notEqual(zoneOffsetMinutes(zone, JUNE_INSTANT), null, zone);
  }
});

// Offset lookup returns exact whole-minute UTC offsets including DST and half-hour zones.
test("zoneOffsetMinutes computes exact offsets across DST and rejects invalid zones", () => {
  assert.equal(zoneOffsetMinutes("Australia/Sydney", JUNE_INSTANT), 600);
  assert.equal(zoneOffsetMinutes("Australia/Sydney", JANUARY_INSTANT), 660);
  assert.equal(zoneOffsetMinutes("Europe/Paris", JUNE_INSTANT), 120);
  assert.equal(zoneOffsetMinutes("Europe/Paris", JANUARY_INSTANT), 60);
  assert.equal(zoneOffsetMinutes("America/Los_Angeles", JUNE_INSTANT), -420);
  assert.equal(zoneOffsetMinutes("America/Los_Angeles", JANUARY_INSTANT), -480);
  assert.equal(zoneOffsetMinutes("Asia/Kolkata", JUNE_INSTANT), 330);
  assert.equal(zoneOffsetMinutes("UTC", JUNE_INSTANT), 0);
  assert.equal(zoneOffsetMinutes("Invalid/Zone", JUNE_INSTANT), null);
  assert.equal(zoneOffsetMinutes("Australia/Sydney", Number.NaN), null);
});

// Local midnight is formatted as hour 00 by the parts-based offset computation.
test("zoneOffsetMinutes handles a local midnight instant", () => {
  const sydneyMidnightUtc = Date.parse("2026-06-09T14:00:00Z");
  assert.equal(zoneOffsetMinutes("Australia/Sydney", sydneyMidnightUtc), 600);
});

// Local-to-UTC handles UTC defaults, named zones and zero-minute clock times.
test("localToUtcMs converts local wall times in UTC and named zones", () => {
  assert.equal(
    localToUtcMs("2026-06-10", "09:00"),
    Date.parse("2026-06-10T09:00:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-06-10", "09:00", "UTC"),
    Date.parse("2026-06-10T09:00:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-06-10", "21:00", "Australia/Sydney"),
    Date.parse("2026-06-10T11:00:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-01-10", "21:00", "Australia/Sydney"),
    Date.parse("2026-01-10T10:00:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-06-10", "00:00", "Australia/Sydney"),
    Date.parse("2026-06-09T14:00:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-06-10", "14:00", "Europe/Paris"),
    Date.parse("2026-06-10T12:00:00Z"),
  );
});

// Two-pass offset refinement resolves wall times on both sides of a DST transition.
test("localToUtcMs converges across DST boundaries", () => {
  // Europe/Paris springs forward at 02:00 CET on 2026-03-29 to 03:00 CEST.
  assert.equal(
    localToUtcMs("2026-03-29", "01:30", "Europe/Paris"),
    Date.parse("2026-03-29T00:30:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-03-29", "03:30", "Europe/Paris"),
    Date.parse("2026-03-29T01:30:00Z"),
  );
  // Australia/Sydney springs forward at 02:00 AEST on 2026-10-04 to 03:00 AEDT.
  assert.equal(
    localToUtcMs("2026-10-04", "01:30", "Australia/Sydney"),
    Date.parse("2026-10-03T15:30:00Z"),
  );
  assert.equal(
    localToUtcMs("2026-10-04", "06:00", "Australia/Sydney"),
    Date.parse("2026-10-03T19:00:00Z"),
  );
});

// Invalid dates, times and zones fail closed with null.
test("localToUtcMs rejects malformed dates, times and zones", () => {
  assert.equal(localToUtcMs("2026-02-30", "09:00", "UTC"), null);
  assert.equal(localToUtcMs("2026-13-01", "09:00", "UTC"), null);
  assert.equal(localToUtcMs("2026-06-10", "24:00", "UTC"), null);
  assert.equal(localToUtcMs("2026-06-10", "09:60", "UTC"), null);
  assert.equal(localToUtcMs("2026-06-10", "09:00", "Invalid/Zone"), null);
});

// Short zone labels prefer real abbreviations and fall back to the city segment.
test("formatZoneShort returns crisp abbreviations and city fallbacks", () => {
  assert.equal(formatZoneShort("Australia/Sydney", JUNE_INSTANT), "AEST");
  assert.equal(formatZoneShort("Australia/Sydney", JANUARY_INSTANT), "AEDT");
  assert.equal(formatZoneShort("Europe/Paris", JUNE_INSTANT), "CEST");
  assert.equal(formatZoneShort("Europe/Paris", JANUARY_INSTANT), "CET");
  assert.equal(formatZoneShort("Asia/Tokyo", JUNE_INSTANT), "JST");
  assert.equal(formatZoneShort("UTC", JUNE_INSTANT), "UTC");
  assert.equal(formatZoneShort("Asia/Seoul", JUNE_INSTANT), "Seoul");
  assert.equal(formatZoneShort("Europe/Istanbul", JUNE_INSTANT), "Istanbul");
  assert.equal(formatZoneShort("Invalid/Zone", JUNE_INSTANT), "Invalid/Zone");
});

// Cross-timezone SYD to CDG in June crosses the date line in local dates and uses AEST/CEST.
test("computeLegTiming computes SYD to CDG in June with inferred arrival date", () => {
  const result = computeLegTiming({
    date: "2026-06-10",
    time: "21:00",
    zone: "Australia/Sydney",
    endTime: "06:30",
    endZone: "Europe/Paris",
  });
  assert.notEqual(result, null);
  assert.equal(result!.durationMin, 1050);
  assert.equal(result!.dayShift, 1);
  assert.equal(result!.departureZoneLabel, "AEST");
  assert.equal(result!.arrivalZoneLabel, "CEST");
  assert.equal(result!.invalidOrder, false);
  assert.equal(result!.formatted, "17h 30m");
  assert.equal(result!.dayShiftLabel, "+1 day");
});

// January exercises northern winter CET and southern summer AEDT for the same route.
test("computeLegTiming computes SYD to CDG in January across both DST states", () => {
  const result = computeLegTiming({
    date: "2026-01-10",
    time: "21:00",
    zone: "Australia/Sydney",
    endTime: "06:30",
    endZone: "Europe/Paris",
  });
  assert.notEqual(result, null);
  assert.equal(result!.durationMin, 1170);
  assert.equal(result!.dayShift, 1);
  assert.equal(result!.departureZoneLabel, "AEDT");
  assert.equal(result!.arrivalZoneLabel, "CET");
  assert.equal(result!.formatted, "19h 30m");
  assert.equal(result!.dayShiftLabel, "+1 day");
});

// Westbound across the dateline can arrive on the same local calendar date.
test("computeLegTiming computes SYD to LAX westbound across the dateline", () => {
  const result = computeLegTiming({
    date: "2026-06-10",
    time: "10:00",
    zone: "Australia/Sydney",
    endTime: "07:00",
    endZone: "America/Los_Angeles",
  });
  assert.notEqual(result, null);
  assert.equal(result!.durationMin, 840);
  assert.equal(result!.dayShift, 0);
  assert.equal(result!.departureZoneLabel, "AEST");
  assert.equal(result!.arrivalZoneLabel, "PDT");
  assert.equal(result!.formatted, "14h");
  assert.equal(result!.dayShiftLabel, "");
  assert.equal(result!.invalidOrder, false);
});

// Eastbound overnight across the dateline arrives two local calendar days later.
test("computeLegTiming computes LAX to SYD with a +2 day shift", () => {
  const result = computeLegTiming({
    date: "2026-06-10",
    time: "22:00",
    zone: "America/Los_Angeles",
    endTime: "06:00",
    endZone: "Australia/Sydney",
  });
  assert.notEqual(result, null);
  assert.equal(result!.durationMin, 900);
  assert.equal(result!.dayShift, 2);
  assert.equal(result!.departureZoneLabel, "PDT");
  assert.equal(result!.arrivalZoneLabel, "AEST");
  assert.equal(result!.formatted, "15h");
  assert.equal(result!.dayShiftLabel, "+2 days");
  assert.equal(result!.invalidOrder, false);
});

// Same-zone legs infer same-day or next-day arrival without applying cross-zone shifts.
test("computeLegTiming handles same-zone day trains and overnight trains", () => {
  const dayTrain = computeLegTiming({
    date: "2026-06-10",
    time: "09:00",
    zone: "Europe/Paris",
    endTime: "10:45",
  });
  assert.notEqual(dayTrain, null);
  assert.equal(dayTrain!.durationMin, 105);
  assert.equal(dayTrain!.dayShift, 0);
  assert.equal(dayTrain!.formatted, "1h 45m");
  assert.equal(dayTrain!.dayShiftLabel, "");
  assert.equal(dayTrain!.departureZoneLabel, "CEST");
  assert.equal(dayTrain!.arrivalZoneLabel, "CEST");

  const nightTrain = computeLegTiming({
    date: "2026-06-10",
    time: "22:00",
    zone: "Europe/Paris",
    endTime: "06:30",
  });
  assert.notEqual(nightTrain, null);
  assert.equal(nightTrain!.durationMin, 510);
  assert.equal(nightTrain!.dayShift, 1);
  assert.equal(nightTrain!.formatted, "8h 30m");
  assert.equal(nightTrain!.dayShiftLabel, "+1 day");
  assert.equal(nightTrain!.invalidOrder, false);
});

// Explicit dates are respected and impossible or overlong legs are flagged invalid.
test("computeLegTiming flags arrival-before-departure, zero duration and over-48h legs", () => {
  const backwards = computeLegTiming({
    date: "2026-06-10",
    time: "10:00",
    zone: "UTC",
    endDate: "2026-06-10",
    endTime: "09:00",
  });
  assert.notEqual(backwards, null);
  assert.equal(backwards!.durationMin, -60);
  assert.equal(backwards!.invalidOrder, true);
  assert.equal(backwards!.formatted, "0m");

  const zeroDuration = computeLegTiming({
    date: "2026-06-10",
    time: "10:00",
    zone: "UTC",
    endDate: "2026-06-10",
    endTime: "10:00",
  });
  assert.notEqual(zeroDuration, null);
  assert.equal(zeroDuration!.durationMin, 0);
  assert.equal(zeroDuration!.invalidOrder, true);
  assert.equal(zeroDuration!.formatted, "0m");

  const tooLong = computeLegTiming({
    date: "2026-06-10",
    time: "10:00",
    zone: "UTC",
    endDate: "2026-06-12",
    endTime: "11:00",
  });
  assert.notEqual(tooLong, null);
  assert.equal(tooLong!.durationMin, 2940);
  assert.equal(tooLong!.invalidOrder, true);
  assert.equal(tooLong!.formatted, "49h");
});

// Midnight and zero-minute clock inputs round-trip through formatting.
test("computeLegTiming handles midnight and zero-minute times", () => {
  const result = computeLegTiming({
    date: "2026-06-10",
    time: "00:00",
    zone: "UTC",
    endDate: "2026-06-10",
    endTime: "02:00",
  });
  assert.notEqual(result, null);
  assert.equal(result!.durationMin, 120);
  assert.equal(result!.dayShift, 0);
  assert.equal(result!.formatted, "2h");
  assert.equal(result!.dayShiftLabel, "");
  assert.equal(result!.departureZoneLabel, "UTC");
  assert.equal(result!.arrivalZoneLabel, "UTC");
  assert.equal(result!.invalidOrder, false);
});

// Missing fields, unknown zones and malformed dates return null instead of throwing.
test("computeLegTiming returns null for missing fields and invalid inputs", () => {
  assert.equal(
    computeLegTiming({
      date: "2026-06-10",
      time: "10:00",
      zone: "UTC",
    }),
    null,
  );
  assert.equal(
    computeLegTiming({
      time: "10:00",
      zone: "UTC",
      endTime: "11:00",
    }),
    null,
  );
  assert.equal(
    computeLegTiming({
      date: "2026-06-10",
      time: "10:00",
      zone: "Invalid/Zone",
      endTime: "11:00",
    }),
    null,
  );
  assert.equal(
    computeLegTiming({
      date: "2026-06-10",
      time: "10:00",
      zone: "UTC",
      endTime: "11:00",
      endZone: "Invalid/Zone",
    }),
    null,
  );
  assert.equal(
    computeLegTiming({
      date: "2026-02-30",
      time: "10:00",
      zone: "UTC",
      endTime: "11:00",
    }),
    null,
  );
});
