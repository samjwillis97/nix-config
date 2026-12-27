// Unit tests for booking-window radar, prep/packing checklists, and .ics VALARM export.
import test from "node:test";
import assert from "node:assert/strict";
import { exampleTrip } from "../src/example.ts";
import {
  LANDMARK_BOOKING_RULES,
  computeBookingRadar,
  exportBookingRadarToIcs,
  generatePackingChecklist,
  generatePrepChecklist,
  matchLandmarkBookingRule,
  type BookingRadarItem,
} from "../src/readiness.ts";
import type { Trip } from "../src/types.ts";

const ENCODER = new TextEncoder();

function unfoldIcs(ics: string): string[] {
  return ics.replaceAll("\r\n ", "").split("\r\n");
}

function makeRadarTestTrip(): Trip {
  return {
    id: "trip-radar",
    revision: 1,
    title: "Europe & Japan Check",
    currency: "EUR",
    startDate: "2026-07-01",
    places: [
      { id: "p-louvre", name: "Louvre Museum" },
      { id: "p-schonbrunn", name: "Schönbrunn Palace" },
      { id: "p-hagia", name: "Hagia Sophia" },
      { id: "p-hotel", name: "Hotel Central" },
      { id: "p-airport", name: "SYD Airport" },
      { id: "p-cdg", name: "CDG Airport" },
    ],
    days: [
      { id: "d1", title: "Day 1 · Paris", date: "2026-07-01" }, // overdue/urgent/soon test dates
      { id: "d2", title: "Day 2 · Vienna", date: "2026-08-15" },
      { id: "d3", title: "Day 3 · Istanbul", date: "2026-09-10" },
      { id: "d4", title: "Day 4 · Return", date: "2026-06-15" },
      { id: "bucket", title: "Ideas", kind: "bucket" },
    ],
    entries: [
      {
        id: "e-flight-booked",
        kind: "leg",
        title: "QF1 Sydney → Paris",
        dayId: "d4",
        placeId: "p-airport",
        toPlaceId: "p-cdg",
        mode: "flight",
        booked: true,
      },
      {
        id: "e-louvre",
        kind: "visit",
        title: "Morning at the Louvre",
        dayId: "d1",
        placeId: "p-louvre",
      },
      {
        id: "e-schonbrunn",
        kind: "visit",
        title: "Palace tour",
        dayId: "d2",
        placeId: "p-schonbrunn",
      },
      {
        id: "e-hotel-cancel",
        kind: "stay",
        title: "Hotel Central",
        dayId: "d1",
        placeId: "p-hotel",
        booked: true,
      },
      {
        id: "e-hotel-unbooked",
        kind: "stay",
        title: "Vienna Boutique Hotel",
        dayId: "d2",
      },
      {
        id: "e-train-unbooked",
        kind: "leg",
        title: "Railjet Vienna → Budapest",
        dayId: "d2",
        mode: "train",
      },
      {
        id: "e-explicit-bookby",
        kind: "visit",
        title: "Sagrada Familia climb",
        dayId: "d3",
      },
      {
        id: "e-idea-skip",
        kind: "visit",
        title: "Anne Frank House",
        dayId: "d1",
        isIdea: true,
      },
      {
        id: "e-bucket-skip",
        kind: "visit",
        title: "Eiffel Tower",
        dayId: "bucket",
      },
      {
        id: "e-note-skip",
        kind: "note",
        title: "Consider Colosseum or Louvre",
        dayId: "d1",
      },
    ],
  };
}

test("landmark catalog has ~25+ curated entries with strictly official HTTPS URLs", () => {
  assert.ok(LANDMARK_BOOKING_RULES.length >= 25);
  const blockedResellers = ["viator", "getyourguide", "klook", "tiqets", "tripadvisor"];
  for (const rule of LANDMARK_BOOKING_RULES) {
    assert.ok(rule.officialUrl.startsWith("https://"), `${rule.id} URL must be HTTPS`);
    assert.ok(rule.leadDays > 0, `${rule.id} leadDays must be positive`);
    const lower = rule.officialUrl.toLowerCase();
    for (const reseller of blockedResellers) {
      assert.ok(!lower.includes(reseller), `${rule.id} URL must not link to reseller ${reseller}`);
    }
  }
});

test("matchLandmarkBookingRule folds diacritics and matches key global landmarks", () => {
  assert.equal(matchLandmarkBookingRule("Louvre Museum")?.id, "louvre");
  assert.equal(matchLandmarkBookingRule("Sagrada Familia")?.id, "sagrada-familia");
  assert.equal(matchLandmarkBookingRule("Sagrada Família")?.id, "sagrada-familia");
  assert.equal(matchLandmarkBookingRule("Schönbrunn Palace")?.id, "schonbrunn");
  assert.equal(matchLandmarkBookingRule("Schonbrunn")?.id, "schonbrunn");
  assert.equal(matchLandmarkBookingRule("Hagia Sophia")?.id, "hagia-sophia");
  assert.equal(matchLandmarkBookingRule("Topkapı Palace")?.id, "topkapi-palace");
  assert.equal(matchLandmarkBookingRule("Topkapi Palace")?.id, "topkapi-palace");
  assert.equal(matchLandmarkBookingRule("Sainte-Chapelle")?.id, "sainte-chapelle");
  assert.equal(matchLandmarkBookingRule("Eurostar London to Paris")?.id, "eurostar");
  assert.equal(matchLandmarkBookingRule("Warner Bros Studio Tour")?.id, "warner-bros-studio");
  assert.equal(matchLandmarkBookingRule("Local neighborhood bakery"), undefined);
});

test("exampleTrip landmarks match official rules in catalog", () => {
  const trip = exampleTrip();
  const matchedIds = new Set(
    trip.places.map((place) => matchLandmarkBookingRule(place.name)?.id).filter(Boolean),
  );
  assert.ok(matchedIds.has("louvre"));
  assert.ok(matchedIds.has("schonbrunn"));
  assert.ok(matchedIds.has("hagia-sophia"));
  assert.ok(matchedIds.has("sainte-chapelle"));
  assert.ok(matchedIds.has("eiffel-tower"));
  assert.ok(matchedIds.has("topkapi-palace"));
});

test("computeBookingRadar sorts urgencies, handles overrides, check-in, and skips ideas/notes", () => {
  const trip = makeRadarTestTrip();
  const overrides = new Map([
    ["e-hotel-cancel", { cancelBy: "2026-06-18" }], // 8 days away -> soon
    ["e-explicit-bookby", { bookBy: "2026-06-12" }], // 2 days away -> urgent
  ]);
  const radar = computeBookingRadar(trip, "2026-06-10", overrides);

  const byId = new Map(radar.map((item) => [item.id, item]));
  // Overdue: Louvre on 2026-07-01 minus 30d = 2026-06-01 (-9 days)
  assert.equal(byId.get("radar:landmark:e-louvre")?.dueDate, "2026-06-01");
  assert.equal(byId.get("radar:landmark:e-louvre")?.daysUntilDue, -9);
  assert.equal(byId.get("radar:landmark:e-louvre")?.urgency, "overdue");
  assert.equal(byId.get("radar:landmark:e-louvre")?.officialUrl, "https://www.ticketlouvre.fr/");

  // Urgent: explicit bookBy 2026-06-12 (2 days) & booked flight check-in 2026-06-14 (4 days)
  assert.equal(byId.get("radar:book-by:e-explicit-bookby")?.urgency, "urgent");
  assert.equal(byId.get("radar:book-by:e-explicit-bookby")?.kind, "book-by");
  assert.equal(
    byId.get("radar:book-by:e-explicit-bookby")?.officialUrl,
    "https://sagradafamilia.org/en/tickets",
  );
  assert.equal(byId.get("radar:landmark:e-explicit-bookby"), undefined);
  assert.equal(byId.get("radar:checkin:e-flight-booked")?.dueDate, "2026-06-14");
  assert.equal(byId.get("radar:checkin:e-flight-booked")?.urgency, "urgent");

  // Soon: cancelBy 2026-06-18 (8 days)
  assert.equal(byId.get("radar:cancel-by:e-hotel-cancel")?.urgency, "soon");
  assert.equal(byId.get("radar:cancel-by:e-hotel-cancel")?.reason, "Free cancellation ends");

  // Upcoming: Schönbrunn (2026-08-15 - 30d = 2026-07-16, 36d), hotel (2026-07-16), train (2026-07-25)
  assert.equal(byId.get("radar:landmark:e-schonbrunn")?.dueDate, "2026-07-16");
  assert.equal(byId.get("radar:landmark:e-schonbrunn")?.urgency, "upcoming");
  assert.equal(byId.get("radar:core:e-hotel-unbooked")?.dueDate, "2026-07-16");
  assert.equal(byId.get("radar:core:e-train-unbooked")?.dueDate, "2026-07-25");

  // Skipped items: idea, bucket, note
  assert.ok(!radar.some((item) => item.entryId === "e-idea-skip"));
  assert.ok(!radar.some((item) => item.entryId === "e-bucket-skip"));
  assert.ok(!radar.some((item) => item.entryId === "e-note-skip"));

  // Check strict urgency ordering
  const order = { overdue: 0, urgent: 1, soon: 2, upcoming: 3, undated: 4 };
  for (let i = 1; i < radar.length; i += 1) {
    const prev = radar[i - 1];
    const curr = radar[i];
    assert.ok(order[prev.urgency] <= order[curr.urgency]);
    if (
      order[prev.urgency] === order[curr.urgency] &&
      prev.daysUntilDue !== undefined &&
      curr.daysUntilDue !== undefined
    ) {
      assert.ok(prev.daysUntilDue <= curr.daysUntilDue);
    }
  }
});

test("computeBookingRadar marks undated entries as undated and places them last", () => {
  const trip = exampleTrip();
  const radar = computeBookingRadar(trip, "2026-06-10");
  assert.ok(radar.length > 0);
  assert.ok(radar.every((item) => item.urgency === "undated"));
  assert.ok(radar.every((item) => item.dueDate === undefined));
});

test("generatePrepChecklist scales due dates relative to trip startDate", () => {
  const trip = makeRadarTestTrip();
  const items = generatePrepChecklist(trip, "2026-05-15");
  const byId = new Map(items.map((item) => [item.id, item]));

  assert.equal(byId.get("prep-passport")?.dueDate, "2026-04-02"); // 2026-07-01 - 90d
  assert.ok(byId.get("prep-passport")?.note?.includes("passed"));
  assert.equal(byId.get("prep-visa")?.dueDate, "2026-05-02");
  assert.equal(byId.get("prep-insurance")?.dueDate, "2026-06-01");
  assert.equal(byId.get("prep-esim")?.dueDate, "2026-06-17");
  assert.equal(byId.get("prep-bank")?.dueDate, "2026-06-24");
  assert.equal(byId.get("prep-maps")?.dueDate, "2026-06-28");
  assert.equal(byId.get("prep-dossier")?.dueDate, "2026-06-29");
  assert.ok(items.every((item) => item.category === "prep" && item.done === false));

  const undated = generatePrepChecklist(exampleTrip());
  assert.ok(undated.every((item) => item.dueDate === undefined));
});

test("generatePackingChecklist scales quantities and detects route plugs & water caution", () => {
  const trip = exampleTrip();
  const packing = generatePackingChecklist(trip);
  const byId = new Map(packing.map((item) => [item.id, item]));

  // 15 non-bucket non-transit days -> clamped caps
  assert.equal(byId.get("pack-tops")?.quantity, 8);
  assert.equal(byId.get("pack-underwear")?.quantity, 10);
  assert.equal(byId.get("pack-socks")?.quantity, 8);
  assert.equal(byId.get("pack-bottoms")?.quantity, 5);
  assert.ok(byId.get("pack-tops")?.note?.includes("laundry"));

  const adapter = byId.get("pack-adapter");
  assert.ok(adapter);
  assert.equal(adapter.text, "Power adapter (Type C / E / F · 230V)");
  assert.ok(adapter.note?.includes("France"));
  assert.ok(adapter.note?.includes("Turkey"));

  const water = byId.get("pack-water-filter");
  assert.ok(water);
  assert.ok(water.note?.includes("Turkey"));

  assert.ok(byId.has("pack-passport"));
  assert.ok(byId.has("pack-charger"));
  assert.ok(byId.has("pack-shoes"));
  assert.ok(byId.has("pack-rain-layer"));
  assert.ok(byId.has("pack-toiletries"));
  assert.ok(byId.has("pack-water-bottle"));

  // Short 2-day trip scales down
  const shortTrip: Trip = {
    id: "short",
    revision: 1,
    title: "Weekend Paris",
    currency: "EUR",
    places: [{ id: "p1", name: "Paris" }],
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Paris" },
    ],
    entries: [],
  };
  const shortPacking = new Map(generatePackingChecklist(shortTrip).map((item) => [item.id, item]));
  assert.equal(shortPacking.get("pack-tops")?.quantity, 3);
  assert.equal(shortPacking.get("pack-underwear")?.quantity, 4);
  assert.equal(shortPacking.get("pack-socks")?.quantity, 3);
  assert.equal(shortPacking.get("pack-water-filter"), undefined);
});

test("exportBookingRadarToIcs emits valid folded RFC 5545 VCALENDAR with VALARMs and official URLs", () => {
  const trip = makeRadarTestTrip();
  const items: BookingRadarItem[] = [
    {
      id: "radar:landmark:e-louvre",
      entryId: "e-louvre",
      title: "Morning at the Louvre",
      reason: "Opens 30 days ahead — official Louvre Museum timed entry",
      dueDate: "2026-06-01",
      daysUntilDue: -9,
      urgency: "overdue",
      kind: "landmark-window",
      officialUrl: "https://www.ticketlouvre.fr/",
    },
    {
      id: "radar:undated:skip",
      title: "Undated item",
      reason: "Should be omitted from calendar export",
      urgency: "undated",
      kind: "unbooked-core",
    },
  ];

  const ics = exportBookingRadarToIcs(trip, items, "2026-05-01T12:00:00Z");
  assert.ok(ics.endsWith("\r\n"));

  const rawLines = ics.slice(0, -2).split("\r\n");
  for (const line of rawLines) {
    assert.ok(ENCODER.encode(line).length <= 75, `Line exceeds 75 octets: ${line}`);
  }

  const lines = unfoldIcs(ics);
  assert.ok(lines.includes("BEGIN:VCALENDAR"));
  assert.ok(lines.includes("END:VCALENDAR"));
  assert.ok(lines.includes("BEGIN:VEVENT"));
  assert.ok(lines.includes("END:VEVENT"));
  assert.ok(lines.includes("DTSTART;VALUE=DATE:20260601"));
  assert.ok(lines.includes("DTEND;VALUE=DATE:20260602"));
  assert.ok(lines.includes("DTSTAMP:20260501T120000Z"));
  assert.ok(lines.includes("URL:https://www.ticketlouvre.fr/"));
  assert.ok(lines.includes("BEGIN:VALARM"));
  assert.ok(lines.includes("ACTION:DISPLAY"));
  assert.ok(lines.includes("TRIGGER:-P1D"));
  assert.ok(lines.includes("DESCRIPTION:Waybook reminder"));
  assert.ok(lines.includes("END:VALARM"));
  assert.ok(!lines.some((line) => line.includes("Undated item")));
});

test("prep and packing checklists exclude outbound origin-only country (SYD → HND Japan trip)", () => {
  const japanTrip: Trip = {
    id: "trip-jp",
    revision: 1,
    title: "Tokyo & Kyoto",
    currency: "JPY",
    startDate: "2026-06-15",
    places: [
      { id: "p-syd", name: "Sydney Airport (SYD)", lat: -33.9461, lon: 151.1772 },
      { id: "p-hnd", name: "Tokyo Haneda Airport (HND)", lat: 35.5494, lon: 139.7798 },
      { id: "p-tokyo", name: "Shinjuku Hotel", lat: 35.6938, lon: 139.7034 },
      { id: "p-kyoto", name: "Kiyomizu-dera, Kyoto", lat: 34.9949, lon: 135.785 },
    ],
    days: [
      { id: "d1", title: "Day 1 · Fly Sydney → Tokyo" },
      { id: "d2", title: "Day 2 · Tokyo" },
      { id: "d3", title: "Day 3 · Kyoto" },
    ],
    entries: [
      {
        id: "leg-out",
        kind: "leg",
        mode: "flight",
        title: "QF25 SYD → HND",
        dayId: "d1",
        placeId: "p-syd",
        toPlaceId: "p-hnd",
      },
      { id: "stay-tokyo", kind: "stay", title: "Shinjuku Hotel", dayId: "d1", placeId: "p-tokyo" },
      { id: "visit-kyoto", kind: "visit", title: "Kiyomizu-dera", dayId: "d3", placeId: "p-kyoto" },
    ],
  };

  const prep = new Map(generatePrepChecklist(japanTrip).map((item) => [item.id, item]));
  assert.ok(prep.get("prep-visa")?.note?.includes("Japan"));
  assert.ok(!prep.get("prep-visa")?.note?.includes("Australia"));
  assert.ok(prep.get("prep-esim")?.note?.includes("Japan"));
  assert.ok(!prep.get("prep-esim")?.note?.includes("Australia"));

  const packing = new Map(generatePackingChecklist(japanTrip).map((item) => [item.id, item]));
  const adapter = packing.get("pack-adapter");
  assert.ok(adapter);
  assert.equal(adapter.text, "Power adapter (Type A / B · 100V)");
  assert.equal(adapter.note, "Japan");
  assert.ok(!adapter.text.includes("Type I"));
  assert.ok(!adapter.note?.includes("Australia"));

  // Round-trip return flight landing back at home airport (HND -> SYD) still excludes Australia.
  const roundTripJapan: Trip = {
    ...japanTrip,
    entries: [
      ...japanTrip.entries,
      {
        id: "leg-return",
        kind: "leg",
        mode: "flight",
        title: "Return HND to SYD",
        dayId: "d1",
        placeId: "p-hnd",
        toPlaceId: "p-syd",
      },
    ],
  };
  const roundTripPrep = new Map(
    generatePrepChecklist(roundTripJapan).map((item) => [item.id, item]),
  );
  assert.ok(roundTripPrep.get("prep-visa")?.note?.includes("Japan"));
  assert.ok(!roundTripPrep.get("prep-visa")?.note?.includes("Australia"));
  const roundTripAdapter = generatePackingChecklist(roundTripJapan).find(
    (item) => item.id === "pack-adapter",
  );
  assert.ok(roundTripAdapter !== undefined);
  assert.ok(!roundTripAdapter.text.includes("Type I"));
  assert.ok(!roundTripAdapter.note?.includes("Australia"));

  // A trip that has an actual stay in Sydney still includes Australia.
  const bothCountries: Trip = {
    ...japanTrip,
    places: [
      ...japanTrip.places,
      { id: "p-bondi", name: "Bondi Beach", lat: -33.8915, lon: 151.2767 },
    ],
    entries: [
      ...japanTrip.entries,
      { id: "stay-syd", kind: "stay", title: "Bondi Hotel", dayId: "d1", placeId: "p-bondi" },
    ],
  };
  const bothAdapter = generatePackingChecklist(bothCountries).find(
    (item) => item.id === "pack-adapter",
  );
  assert.ok(bothAdapter?.note?.includes("Australia"));
  assert.ok(bothAdapter?.note?.includes("Japan"));

  // Fallback: trip with only an origin leg and no stays/visits/arrivals keeps all places.
  const originOnlyTrip: Trip = {
    id: "trip-origin-only",
    revision: 1,
    title: "Sydney hop",
    currency: "AUD",
    places: [{ id: "p-syd", name: "Sydney Airport", lat: -33.9461, lon: 151.1772 }],
    days: [{ id: "d1", title: "Day 1" }],
    entries: [
      {
        id: "leg-only",
        kind: "leg",
        mode: "flight",
        title: "Depart SYD",
        dayId: "d1",
        placeId: "p-syd",
      },
    ],
  };
  const fallbackPrep = new Map(
    generatePrepChecklist(originOnlyTrip).map((item) => [item.id, item]),
  );
  assert.ok(fallbackPrep.get("prep-visa")?.note?.includes("Australia"));
});
