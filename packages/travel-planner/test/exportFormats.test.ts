// Unit tests for .ics calendar export, GPX 1.1 route export, print dossier data, and filenames.
import test from "node:test";
import assert from "node:assert/strict";
import { exampleTrip } from "../src/example.ts";
import {
  buildPrintDossierData,
  countGpxWaypoints,
  countIcsEvents,
  exportTripToGpx,
  exportTripToIcs,
  sanitizeExportFilename,
} from "../src/exportFormats.ts";
import type { Trip } from "../src/types.ts";

const GENERATED_AT = "2026-05-01T12:00:00Z";
const ENCODER = new TextEncoder();

function unfoldIcs(ics: string): string[] {
  return ics.replaceAll("\r\n ", "").split("\r\n");
}

function makeRichDatedTrip(): Trip {
  return {
    id: "trip-rich",
    revision: 3,
    title: "Sydney, Paris & Beyond; 2026",
    currency: "EUR",
    startDate: "2026-06-10",
    fxRates: {
      AUD: { rate: 0.6, source: "manual", updatedAt: GENERATED_AT },
    },
    places: [
      {
        id: "p-syd",
        name: "Sydney Airport",
        address: "Terminal 1, Mascot NSW 2020",
        lat: -33.9461,
        lon: 151.1772,
      },
      {
        id: "p-cdg",
        name: "Paris CDG",
        address: "Terminal 2E, Roissy",
        lat: 49.0097,
        lon: 2.5479,
      },
      {
        id: "p-hotel-a",
        name: "Hotel Paris Lafayette",
        address: "23 rue des Messageries, 75010 Paris",
        lat: 48.8733,
        lon: 2.3542,
      },
      {
        id: "p-hotel-b",
        name: "Hôtel du Nord",
        address: "102 quai de Jemmapes, 75010 Paris",
        lat: 48.8729,
        lon: 2.3652,
      },
      {
        id: "p-louvre",
        name: "Louvre & Tuileries <West>",
        address: "Rue de Rivoli, 75001 Paris",
        lat: 48.8606,
        lon: 2.3376,
      },
      {
        id: "p-cafe",
        name: "Café Kitsuné",
        lat: 48.8635,
        lon: 2.3369,
      },
    ],
    days: [
      { id: "d1", title: "Before · Sydney → Paris" },
      { id: "d2", title: "Day 1 · Paris", note: "Long walking day in central Paris." },
      { id: "d3", title: "Day 2 · Paris" },
      { id: "bucket", title: "Ideas", kind: "bucket" },
    ],
    entries: [
      {
        id: "e-flight",
        kind: "leg",
        title: "QF1 Sydney → Paris",
        dayId: "d1",
        placeId: "p-syd",
        toPlaceId: "p-cdg",
        mode: "flight",
        date: "2026-06-10",
        time: "16:00",
        zone: "Australia/Sydney",
        endDate: "2026-06-11",
        endTime: "07:00",
        endZone: "Europe/Paris",
        number: "PNR-QF99",
        booked: true,
        costMinor: 180000,
        costCurrency: "AUD",
        source: "https://example.com/booking/qf1",
        note: "Window seat 24A, vegetarian meal;\ncheck-in opens 3h before departure.",
      },
      {
        id: "e-hotel-group",
        kind: "group",
        title: "Paris hotel options",
        dayId: "d2",
        activeOptionId: "e-hotel-a",
      },
      {
        id: "e-hotel-a",
        kind: "stay",
        title: "Hotel Paris Lafayette",
        dayId: "d2",
        parentId: "e-hotel-group",
        placeId: "p-hotel-a",
        date: "2026-06-11",
        endDate: "2026-06-13",
        number: "HTL-442",
        booked: true,
        costMinor: 37000,
        costCurrency: "EUR",
        note: "Check-in after 15:00",
      },
      {
        id: "e-hotel-b",
        kind: "stay",
        title: "Hôtel du Nord",
        dayId: "d2",
        parentId: "e-hotel-group",
        placeId: "p-hotel-b",
        date: "2026-06-11",
        endDate: "2026-06-13",
        number: "HTL-SKIP",
        booked: true,
        costMinor: 42000,
        costCurrency: "EUR",
      },
      {
        id: "e-louvre",
        kind: "visit",
        title: "Louvre, Denon Wing; Morning Tour",
        dayId: "d2",
        placeId: "p-louvre",
        time: "09:30",
        zone: "Europe/Paris",
        durationMin: 120,
        number: "LVR-101",
        booked: true,
        costMinor: 2200,
        costCurrency: "EUR",
        note: "Bring passport, skip line at Richelieu.",
      },
      {
        id: "e-floating",
        kind: "meal",
        title: "Floating lunch",
        dayId: "d2",
        placeId: "p-cafe",
        time: "13:00",
      },
      {
        id: "e-allday",
        kind: "note",
        title: "Museum pass active",
        dayId: "d2",
      },
      {
        id: "e-one-night",
        kind: "stay",
        title: "One-night stay",
        dayId: "d3",
        placeId: "p-hotel-a",
      },
      {
        id: "e-leg-default-dur",
        kind: "leg",
        title: "Train to airport",
        dayId: "d3",
        placeId: "p-hotel-a",
        toPlaceId: "p-cdg",
        mode: "train",
        time: "10:00",
      },
      {
        id: "e-idea",
        kind: "visit",
        title: "Optional Louvre night",
        dayId: "d2",
        placeId: "p-louvre",
        isIdea: true,
        number: "IDEA-1",
        booked: true,
        costMinor: 1500,
        costCurrency: "EUR",
      },
      {
        id: "e-bucket",
        kind: "meal",
        title: "Bucket café",
        dayId: "bucket",
        placeId: "p-cafe",
        date: "2026-06-12",
      },
      {
        id: "e-long-note",
        kind: "note",
        title: "Long multi-byte description test",
        dayId: "d3",
        note: "Café crème & croissant near Château d'Eau — très délicieux! ".repeat(5),
      },
    ],
  };
}

test("exportTripToIcs produces RFC 5545 calendar with UTC flights, stays, escaping, and folding", () => {
  const trip = makeRichDatedTrip();
  const ics = exportTripToIcs(trip, { generatedAtIso: GENERATED_AT });

  // Strict CRLF endings and trailing CRLF.
  assert.ok(ics.endsWith("\r\n"));
  const withoutCrlf = ics.replaceAll("\r\n", "");
  assert.equal(withoutCrlf.includes("\n"), false);
  assert.equal(withoutCrlf.includes("\r"), false);

  // Every folded physical line is <= 75 UTF-8 octets.
  for (const line of ics.split("\r\n")) {
    assert.ok(
      ENCODER.encode(line).length <= 75,
      `line exceeds 75 octets (${ENCODER.encode(line).length}): ${line}`,
    );
  }

  const lines = unfoldIcs(ics);
  assert.equal(lines[0], "BEGIN:VCALENDAR");
  assert.ok(lines.includes("VERSION:2.0"));
  assert.ok(lines.includes("PRODID:-//Waybook//Travel Planner//EN"));
  assert.ok(lines.includes("CALSCALE:GREGORIAN"));
  assert.ok(lines.includes("X-WR-CALNAME:Sydney\\, Paris & Beyond\\; 2026"));
  assert.equal(lines.at(-2), "END:VCALENDAR");

  // Exact event count matches countIcsEvents (skips group container, inactive option, idea, bucket).
  const eventCount = lines.filter((line) => line === "BEGIN:VEVENT").length;
  assert.equal(eventCount, 8);
  assert.equal(countIcsEvents(trip), 8);
  assert.equal(ics.includes("HTL-SKIP"), false);
  assert.equal(ics.includes("Hôtel du Nord"), false);
  assert.equal(ics.includes("IDEA-1"), false);
  assert.equal(ics.includes("Bucket café"), false);

  // Cross-timezone flight: 2026-06-10 16:00 AEST (UTC+10) = 06:00Z; 2026-06-11 07:00 CEST (UTC+2) = 05:00Z.
  assert.ok(lines.includes("UID:e-flight@waybook"));
  assert.ok(lines.includes("DTSTAMP:20260501T120000Z"));
  assert.ok(lines.includes("DTSTART:20260610T060000Z"));
  assert.ok(lines.includes("DTEND:20260611T050000Z"));
  assert.ok(lines.includes("GEO:-33.9461;151.1772"));
  assert.ok(lines.includes("URL:https://example.com/booking/qf1"));
  assert.ok(
    lines.some(
      (line) =>
        line.startsWith("DESCRIPTION:") &&
        line.includes("Window seat 24A\\, vegetarian meal\\;\\ncheck-in opens 3h") &&
        line.includes("Ref: PNR-QF99") &&
        line.includes("Status: Booked"),
    ),
  );

  // Multi-night stay: VALUE=DATE from check-in to exclusive check-out endDate.
  assert.ok(lines.includes("UID:e-hotel-a@waybook"));
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20260611"));
  assert.ok(lines.includes("DTEND;VALUE=DATE:20260613"));

  // Timed entry in Europe/Paris summer time (CEST, UTC+2): 09:30 local = 07:30Z, +120m = 09:30Z.
  assert.ok(lines.includes("UID:e-louvre@waybook"));
  assert.ok(lines.includes("DTSTART:20260611T073000Z"));
  assert.ok(lines.includes("DTEND:20260611T093000Z"));
  assert.ok(lines.includes("SUMMARY:Louvre\\, Denon Wing\\; Morning Tour"));

  // Floating local time with default 60m duration for meals.
  assert.ok(lines.includes("UID:e-floating@waybook"));
  assert.ok(lines.includes("DTSTART:20260611T130000"));
  assert.ok(lines.includes("DTEND:20260611T140000"));

  // All-day note on day 2 (2026-06-11).
  assert.ok(lines.includes("UID:e-allday@waybook"));

  // 1-night stay without endDate on day 3 (2026-06-12 -> 2026-06-13).
  assert.ok(lines.includes("UID:e-one-night@waybook"));
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20260612"));

  // Leg without endTime or durationMin defaults to 90 minutes (10:00 -> 11:30 floating).
  assert.ok(lines.includes("UID:e-leg-default-dur@waybook"));
  assert.ok(lines.includes("DTSTART:20260612T100000"));
  assert.ok(lines.includes("DTEND:20260612T113000"));

  // Multi-byte UTF-8 line folding survives unfold cleanly without mojibake.
  assert.ok(
    lines.some(
      (line) => line.startsWith("DESCRIPTION:") && line.includes("Château d'Eau — très délicieux!"),
    ),
  );
});

test("exportTripToIcs returns a clean empty calendar for undated trips", () => {
  const trip = exampleTrip();
  const ics = exportTripToIcs(trip, { generatedAtIso: GENERATED_AT });
  const lines = unfoldIcs(ics);

  assert.equal(countIcsEvents(trip), 0);
  assert.ok(lines.includes("BEGIN:VCALENDAR"));
  assert.ok(lines.includes("END:VCALENDAR"));
  assert.ok(lines.includes("X-WR-CALNAME:Paris → Istanbul"));
  assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 0);
});

test("exportTripToGpx emits valid GPX 1.1 with escaped XML, waypoints, and per-day tracks", () => {
  const trip = makeRichDatedTrip();
  const gpx = exportTripToGpx(trip);

  assert.ok(gpx.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(gpx.includes('creator="Waybook"'));
  assert.ok(gpx.includes('xmlns="http://www.topografix.com/GPX/1/1"'));
  assert.ok(gpx.includes("<name>Sydney, Paris &amp; Beyond; 2026</name>"));
  assert.ok(gpx.includes("Louvre &amp; Tuileries &lt;West&gt;"));

  // Waypoint count matches countGpxWaypoints and skips inactive option & group container.
  const wptMatches = gpx.match(/<wpt /g) ?? [];
  assert.equal(wptMatches.length, countGpxWaypoints(trip));
  assert.equal(gpx.includes("Hôtel du Nord"), false);
  assert.equal(gpx.includes("HTL-SKIP"), false);

  // Check numbered stop, stay, and idea labels + types + desc metadata.
  assert.ok(gpx.includes("<name>1. QF1 Sydney → Paris — Sydney Airport</name>"));
  assert.ok(gpx.includes("<type>leg</type>"));
  assert.ok(gpx.includes("Ref: PNR-QF99"));
  assert.ok(gpx.includes("<name>Stay: Hotel Paris Lafayette</name>"));
  assert.ok(gpx.includes("<type>stay</type>"));
  assert.ok(
    gpx.includes("<name>Idea: Optional Louvre night — Louvre &amp; Tuileries &lt;West&gt;</name>"),
  );
  assert.ok(gpx.includes("<type>idea</type>"));
  assert.ok(gpx.includes("Optional idea"));

  // Tracks emitted for days with >=2 mapped active points (d1 has SYD->CDG, d2 has hotel/louvre/cafe, d3 has hotel->cdg).
  const trkMatches = gpx.match(/<trk>/g) ?? [];
  assert.equal(trkMatches.length, 3);
  assert.ok(gpx.includes('<trkpt lat="-33.9461" lon="151.1772" />'));
  assert.ok(gpx.includes('<trkpt lat="49.0097" lon="2.5479" />'));
});

test("exportTripToGpx works on Paris → Istanbul example trip", () => {
  const trip = exampleTrip();
  const gpx = exportTripToGpx(trip);
  const wptCount = countGpxWaypoints(trip);

  assert.ok(wptCount > 50, `expected >50 waypoints, got ${wptCount}`);
  assert.equal((gpx.match(/<wpt /g) ?? []).length, wptCount);
  assert.ok(gpx.includes("<name>Paris → Istanbul</name>"));
  assert.ok(gpx.includes("Welcome meeting — Hotel Paris Lafayette"));
  assert.equal(gpx.includes("Hôtel du Nord"), false);
  assert.ok((gpx.match(/<trk>/g) ?? []).length >= 10);
});

test("buildPrintDossierData builds confirmations summary, budget, and ordered days", () => {
  const trip = makeRichDatedTrip();
  const dossier = buildPrintDossierData(trip, { generatedAtIso: GENERATED_AT });

  assert.equal(dossier.title, trip.title);
  assert.equal(dossier.dateRange, "2026-06-10 – 2026-06-12");
  assert.equal(dossier.currency, "EUR");
  assert.equal(dossier.generatedAtIso, "2026-05-01T12:00:00.000Z");

  // Confirmations include active booked/numbered entries only (excludes inactive option & idea).
  assert.deepEqual(
    dossier.confirmations.map((c) => c.entryId),
    ["e-flight", "e-hotel-a", "e-louvre"],
  );
  assert.equal(dossier.confirmations[0]?.number, "PNR-QF99");
  assert.equal(dossier.confirmations[0]?.address, "Terminal 1, Mascot NSW 2020");
  assert.equal(dossier.confirmations[0]?.coords, "-33.94610, 151.17720");

  // Bucket day excluded; 3 real/transit days kept in order.
  assert.equal(dossier.days.length, 3);
  assert.equal(dossier.days[0]?.isTransit, true);
  assert.equal(dossier.days[1]?.shortLabel, "Day 1");
  assert.equal(dossier.days[1]?.date, "2026-06-11");

  // Day 1 excludes group container, inactive hotel, and idea.
  const day1Ids = dossier.days[1]?.stops.map((s) => s.entryId);
  assert.deepEqual(day1Ids, ["e-hotel-a", "e-louvre", "e-floating", "e-allday"]);
  assert.equal(dossier.days[1]?.stops[1]?.bookingRef, "LVR-101");
  assert.equal(dossier.days[1]?.stops[1]?.booked, true);

  // Budget excludes inactive option and separates booked vs ideas.
  assert.ok(dossier.budget.bookedMinor > 0);
  assert.equal(dossier.budget.ideasMinor, 1500);
});

test("sanitizeExportFilename produces clean ASCII slugs for all extensions", () => {
  assert.equal(sanitizeExportFilename("Paris → Istanbul", "ics"), "paris-istanbul.ics");
  assert.equal(sanitizeExportFilename("Café & Crème: 2026!", "gpx"), "cafe-creme-2026.gpx");
  assert.equal(sanitizeExportFilename("   ", "json"), "waybook-trip.json");
  assert.equal(sanitizeExportFilename("東京", "ics"), "waybook-trip.ics");
  assert.equal(sanitizeExportFilename("A".repeat(120), "gpx"), `${"a".repeat(64)}.gpx`);
});
