// Tests the pure paste/quick-import parser across itineraries, maps links, bookings, and edge cases.
import test from "node:test";
import assert from "node:assert/strict";
import { createTrip, propose } from "../src/model.ts";
import { parsePastedItinerary } from "../src/pasteImport.ts";
import type { Action, Day, Entry, Place, Trip } from "../src/types.ts";

function makeTrip(overrides?: Partial<Trip>): Trip {
  const base = createTrip("Europe Spring");
  base.currency = "AUD";
  base.startDate = "2027-04-10";
  return { ...base, ...overrides };
}

function entriesFrom(actions: readonly Action[]): Entry[] {
  return actions
    .filter((action): action is Extract<Action, { op: "entry.add" }> => action.op === "entry.add")
    .map((action) => action.entry);
}

function daysFrom(actions: readonly Action[]): Day[] {
  return actions
    .filter((action): action is Extract<Action, { op: "day.add" }> => action.op === "day.add")
    .map((action) => action.day);
}

function placesFrom(actions: readonly Action[]): Place[] {
  return actions
    .filter((action): action is Extract<Action, { op: "place.add" }> => action.op === "place.add")
    .map((action) => action.place);
}

function assertValidProposal(trip: Trip, result: ReturnType<typeof parsePastedItinerary>) {
  assert.ok(result.actions.length > 0, "expected at least one action");
  const updated = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: result.actions,
  });
  const withCard = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: [
      {
        op: "proposal.add",
        proposal: {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          authorLabel: "Quick import",
          title: result.title,
          rationale: result.rationale,
          ...(result.targetDayId !== undefined ? { targetDayId: result.targetDayId } : {}),
          createdAt: "2027-01-01T00:00:00.000Z",
          actions: result.actions,
        },
      },
    ],
  });
  assert.equal(withCard.proposals?.length, 1);
  return updated;
}

test("parsePastedItinerary returns empty result for blank or whitespace input", () => {
  const trip = makeTrip();
  assert.deepEqual(parsePastedItinerary("", trip), {
    title: "",
    rationale: "",
    actions: [],
    summaryLines: [],
    warnings: [],
  });
  assert.deepEqual(parsePastedItinerary("   \n\n  ---  \n", trip), {
    title: "",
    rationale: "",
    actions: [],
    summaryLines: [],
    warnings: [],
  });
});

test("parsePastedItinerary parses bullet and numbered rough itineraries with day headings", () => {
  const trip = makeTrip();
  const text = `
Day 1: Paris
- 9am Coffee at Café Kitsuné €12
1. Louvre Museum 2h €22
* Dinner at Le Relais 19:30

Day 2 - Kyoto
- Nishiki Market morning
- Shinkansen to Tokyo 14:00
`;
  const result = parsePastedItinerary(text, trip);
  const updated = assertValidProposal(trip, result);

  const days = daysFrom(result.actions);
  assert.equal(days.length, 2);
  assert.equal(days[0].title, "Day 1: Paris");
  assert.equal(days[1].title, "Day 2: Kyoto");
  // New days are created inside the batch, so proposal targetDayId stays omitted.
  assert.equal(result.targetDayId, undefined);

  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 5);
  assert.equal(entries[0].kind, "meal");
  assert.equal(entries[0].title, "Coffee at Café Kitsuné");
  assert.equal(entries[0].time, "09:00");
  assert.equal(entries[0].costMinor, 1200);
  assert.equal(entries[0].costCurrency, "EUR");
  assert.equal(entries[0].dayId, days[0].id);

  assert.equal(entries[1].kind, "visit");
  assert.equal(entries[1].title, "Louvre Museum");
  assert.equal(entries[1].durationMin, 120);
  assert.equal(entries[1].costMinor, 2200);
  assert.equal(entries[1].costCurrency, "EUR");

  assert.equal(entries[2].kind, "meal");
  assert.equal(entries[2].time, "19:30");

  assert.equal(entries[3].softTime, "morning");
  assert.equal(entries[3].dayId, days[1].id);

  assert.equal(entries[4].kind, "leg");
  assert.equal(entries[4].mode, "train");
  assert.equal(entries[4].time, "14:00");

  assert.equal(updated.days.length, 2);
  assert.equal(updated.entries.length, 5);
  assert.ok(result.summaryLines.length === 5);
});

test("parsePastedItinerary targets an existing day when options.targetDayId is supplied", () => {
  const dayId = "11111111-1111-4111-8111-111111111111";
  const trip = makeTrip({
    days: [{ id: dayId, title: "Day 1: Tokyo", date: "2027-04-10" }],
  });
  const result = parsePastedItinerary("- Senso-ji Temple 9:00\n- Ramen dinner $25", trip, {
    targetDayId: dayId,
  });
  assertValidProposal(trip, result);

  assert.equal(result.targetDayId, dayId);
  assert.equal(daysFrom(result.actions).length, 0);
  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].dayId, dayId);
  assert.equal(entries[1].dayId, dayId);
  // Dollar symbol honors trip currency (AUD) and omits redundant costCurrency.
  assert.equal(entries[1].costMinor, 2500);
  assert.equal(entries[1].costCurrency, undefined);
});

test("parsePastedItinerary extracts geotagged places from Google and Apple Maps URLs", () => {
  const trip = makeTrip();
  const text = `
https://www.google.com/maps/place/Caf%C3%A9+Kitsun%C3%A9/@48.8655,2.3372,17z
Nishiki Market https://maps.apple.com/?ll=35.0116,135.7681&q=Nishiki+Market
Viewpoint 48.8584, 2.2945
https://www.google.com/maps/place/Caf%C3%A9+Kitsun%C3%A9/@48.8655,2.3372,17z
`;
  const result = parsePastedItinerary(text, trip);
  assertValidProposal(trip, result);

  const places = placesFrom(result.actions);
  // Duplicate coordinate should reuse the first place.add action.
  assert.equal(places.length, 3);
  assert.equal(places[0].name, "Café Kitsuné");
  assert.equal(places[0].lat, 48.8655);
  assert.equal(places[0].lon, 2.3372);
  assert.equal(places[1].name, "Nishiki Market");
  assert.equal(places[1].lat, 35.0116);
  assert.equal(places[2].lat, 48.8584);

  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].placeId, places[0].id);
  assert.equal(entries[3].placeId, places[0].id);
  assert.equal(entries[1].title, "Nishiki Market");
  assert.equal(entries[1].source, "https://maps.apple.com/?ll=35.0116,135.7681&q=Nishiki+Market");
});

test("parsePastedItinerary warns on shortened Google Maps links without crashing", () => {
  const trip = makeTrip();
  const result = parsePastedItinerary("Cool cafe https://maps.app.goo.gl/abc123", trip);
  assertValidProposal(trip, result);

  assert.equal(placesFrom(result.actions).length, 0);
  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].title, "Cool cafe");
  assert.equal(entries[0].source, "https://maps.app.goo.gl/abc123");
  assert.equal(result.warnings.length, 1);
  assert.match(result.warnings[0], /Shortened map link/i);
});

test("parsePastedItinerary parses multi-line flight and hotel booking confirmations", () => {
  const trip = makeTrip();
  const text = `
Day 1: Departure
Flight AF168
Confirmation: ABC123
SYD → CDG
Departs: 2027-04-10 16:30
Arrives: 2027-04-11 05:15
Total: AUD 1,850

Hotel Le Meurice
Check-in: 2027-04-11 15:00
Check-out: 2027-04-14 11:00
Booking ref: HTL9988
Address: 228 Rue de Rivoli, Paris
Total: €1,200
`;
  const result = parsePastedItinerary(text, trip);
  assertValidProposal(trip, result);

  const days = daysFrom(result.actions);
  assert.equal(days.length, 1);
  assert.equal(days[0].title, "Day 1: Departure");

  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 2);

  const flight = entries[0];
  assert.equal(flight.kind, "leg");
  assert.equal(flight.mode, "flight");
  assert.equal(flight.number, "AF168");
  assert.equal(flight.date, "2027-04-10");
  assert.equal(flight.time, "16:30");
  assert.equal(flight.endDate, "2027-04-11");
  assert.equal(flight.endTime, "05:15");
  assert.equal(flight.booked, true);
  assert.equal(flight.costMinor, 185000);
  assert.equal(flight.costCurrency, undefined);
  assert.match(flight.note ?? "", /ABC123/);

  const stay = entries[1];
  assert.equal(stay.kind, "stay");
  assert.equal(stay.title, "Hotel Le Meurice");
  assert.equal(stay.date, "2027-04-11");
  assert.equal(stay.time, "15:00");
  assert.equal(stay.endDate, "2027-04-14");
  assert.equal(stay.endTime, "11:00");
  assert.equal(stay.booked, true);
  assert.equal(stay.number, "HTL9988");
  assert.equal(stay.costMinor, 120000);
  assert.equal(stay.costCurrency, "EUR");
  assert.ok(stay.placeId !== undefined);

  const places = placesFrom(result.actions);
  assert.equal(places.length, 1);
  assert.equal(places[0].address, "228 Rue de Rivoli, Paris");
});

test("parsePastedItinerary parses single-line flight confirmations and hedge ideas", () => {
  const trip = makeTrip();
  const text = `
- QF1 SYD -> LHR 2027-04-12 15:45 Confirmation: XYZ789
- Maybe Musée d'Orsay if it rains
`;
  const result = parsePastedItinerary(text, trip);
  assertValidProposal(trip, result);

  const entries = entriesFrom(result.actions);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].kind, "leg");
  assert.equal(entries[0].mode, "flight");
  assert.equal(entries[0].number, "QF1");
  assert.equal(entries[0].booked, true);
  assert.match(entries[0].note ?? "", /XYZ789/);

  assert.equal(entries[1].isIdea, true);
});
