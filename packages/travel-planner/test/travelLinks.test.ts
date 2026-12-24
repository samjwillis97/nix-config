// Tests smart hotel and flight deep-link context derivation and URL builders.
import test from "node:test";
import assert from "node:assert/strict";
import { createTrip } from "../src/model.ts";
import {
  buildFlightSearchLinks,
  buildHotelSearchLinks,
  deriveFlightSearchContext,
  deriveStaySearchContext,
} from "../src/travelLinks.ts";
import type { Entry, Trip } from "../src/types.ts";

function makeTrip(overrides?: Partial<Trip>): Trip {
  const base = createTrip("Europe & Japan");
  base.currency = "AUD";
  base.startDate = "2027-04-10";
  return { ...base, ...overrides };
}

test("deriveStaySearchContext spans consecutive days in the same city and falls back cleanly", () => {
  const d1 = "11111111-1111-4111-8111-111111111111";
  const d2 = "22222222-2222-4222-8222-222222222222";
  const d3 = "33333333-3333-4333-8333-333333333333";
  const d4 = "44444444-4444-4444-8444-444444444444";
  const d5 = "55555555-5555-4555-8555-555555555555";
  const trip = makeTrip({
    days: [
      { id: d1, title: "Day 1: Paris" },
      { id: d2, title: "Day 2 · Paris explore" },
      { id: d3, title: "Day 3: Paris" },
      { id: d4, title: "Day 4: Lyon" },
      { id: d5, title: "Day 5" },
    ],
  });

  const parisCtx = deriveStaySearchContext(trip, d1);
  assert.deepEqual(parisCtx, {
    city: "Paris",
    checkIn: "2027-04-10",
    checkOut: "2027-04-13",
    nights: 3,
    currency: "AUD",
  });

  const lyonCtx = deriveStaySearchContext(trip, d4);
  assert.deepEqual(lyonCtx, {
    city: "Lyon",
    checkIn: "2027-04-13",
    checkOut: "2027-04-14",
    nights: 1,
    currency: "AUD",
  });

  // Generic title with no city inherits the previous day's city.
  const fallbackCtx = deriveStaySearchContext(trip, d5);
  assert.equal(fallbackCtx.city, "Lyon");
  assert.equal(fallbackCtx.checkIn, "2027-04-14");
  assert.equal(fallbackCtx.checkOut, "2027-04-15");
  assert.equal(fallbackCtx.nights, 1);
});

test("buildHotelSearchLinks generates Google Hotels, Booking.com, and Airbnb URLs", () => {
  const links = buildHotelSearchLinks({
    city: "Paris",
    checkIn: "2027-04-10",
    checkOut: "2027-04-13",
    nights: 3,
    currency: "AUD",
  });
  assert.equal(links.length, 3);
  assert.deepEqual(
    links.map((link) => link.id),
    ["google-hotels", "booking", "airbnb"],
  );

  const google = new URL(links[0].url);
  assert.equal(google.origin, "https://www.google.com");
  assert.equal(google.pathname, "/travel/search");
  assert.equal(google.searchParams.get("q"), "hotels in Paris");
  assert.equal(google.searchParams.get("checkin"), "2027-04-10");
  assert.equal(google.searchParams.get("checkout"), "2027-04-13");
  assert.equal(google.searchParams.get("curr"), "AUD");

  const booking = new URL(links[1].url);
  assert.equal(booking.origin, "https://www.booking.com");
  assert.equal(booking.searchParams.get("ss"), "Paris");
  assert.equal(booking.searchParams.get("group_adults"), "2");
  assert.equal(booking.searchParams.get("no_rooms"), "1");
  assert.equal(booking.searchParams.get("selected_currency"), "AUD");

  const airbnb = new URL(links[2].url);
  assert.equal(airbnb.origin, "https://www.airbnb.com");
  assert.equal(airbnb.pathname, "/s/Paris/homes");
  assert.equal(airbnb.searchParams.get("checkin"), "2027-04-10");
  assert.equal(airbnb.searchParams.get("checkout"), "2027-04-13");
  assert.equal(airbnb.searchParams.get("adults"), "2");

  // Omitting optional fields drops unset query parameters cleanly.
  const minimal = buildHotelSearchLinks({ city: "New York" });
  const minGoogle = new URL(minimal[0].url);
  assert.equal(minGoogle.searchParams.get("checkin"), null);
  assert.equal(minGoogle.searchParams.get("curr"), null);
  assert.equal(new URL(minimal[2].url).pathname, "/s/New%20York/homes");

  assert.deepEqual(buildHotelSearchLinks({ city: "   " }), []);
});

test("deriveFlightSearchContext resolves entry places, route titles, and previous-day city", () => {
  const d1 = "11111111-1111-4111-8111-111111111111";
  const d2 = "22222222-2222-4222-8222-222222222222";
  const pSyd = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const pCdg = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const flight: Entry = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    kind: "leg",
    mode: "flight",
    title: "QF1 to Europe",
    dayId: d1,
    placeId: pSyd,
    toPlaceId: pCdg,
    date: "2027-04-12",
  };
  const trip = makeTrip({
    days: [
      { id: d1, title: "Sydney → Paris" },
      { id: d2, title: "Day 2: Istanbul" },
    ],
    places: [
      { id: pSyd, name: "Sydney Kingsford Smith Airport (SYD)", lat: -33.9461, lon: 151.1772 },
      { id: pCdg, name: "Paris Charles de Gaulle Airport (CDG)", lat: 49.0097, lon: 2.5479 },
    ],
    entries: [flight],
  });

  const fromEntry = deriveFlightSearchContext(trip, d1, flight);
  assert.deepEqual(fromEntry, {
    from: "Sydney",
    to: "Paris",
    fromCode: "SYD",
    toCode: "CDG",
    departDate: "2027-04-12",
    currency: "AUD",
  });

  const fromDayArrow = deriveFlightSearchContext(trip, d1);
  assert.equal(fromDayArrow.from, "Sydney");
  assert.equal(fromDayArrow.to, "Paris");
  assert.equal(fromDayArrow.fromCode, "SYD");
  assert.equal(fromDayArrow.toCode, "CDG");
  assert.equal(fromDayArrow.departDate, "2027-04-10");

  const fromPrevDay = deriveFlightSearchContext(trip, d2);
  assert.equal(fromPrevDay.from, "Paris");
  assert.equal(fromPrevDay.to, "Istanbul");
  assert.equal(fromPrevDay.fromCode, "CDG");
  assert.equal(fromPrevDay.toCode, "IST");
});

test("buildFlightSearchLinks supports one-way, round-trip, airport codes, and adults", () => {
  const oneWay = buildFlightSearchLinks({
    from: "Sydney",
    to: "Paris",
    fromCode: "SYD",
    toCode: "CDG",
    departDate: "2027-04-10",
    currency: "AUD",
  });
  assert.equal(oneWay.length, 1);
  assert.equal(oneWay[0].id, "google-flights");
  const oneWayUrl = new URL(oneWay[0].url);
  assert.equal(oneWayUrl.origin, "https://www.google.com");
  assert.equal(oneWayUrl.pathname, "/travel/flights");
  assert.equal(oneWayUrl.searchParams.get("q"), "Flights to CDG from SYD on 2027-04-10");
  assert.equal(oneWayUrl.searchParams.get("curr"), "AUD");

  const roundTrip = buildFlightSearchLinks({
    from: "Sydney",
    to: "Tokyo",
    departDate: "2027-05-01",
    returnDate: "2027-05-14",
    adults: 3,
  });
  const roundTripUrl = new URL(roundTrip[0].url);
  assert.equal(
    roundTripUrl.searchParams.get("q"),
    "Flights to Tokyo from Sydney on 2027-05-01 through 2027-05-14 for 3 adults",
  );
  assert.equal(roundTripUrl.searchParams.get("curr"), null);

  assert.deepEqual(buildFlightSearchLinks({ from: "", to: "" }), []);
});
