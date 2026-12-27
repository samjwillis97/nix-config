// Tests city-aware Photon geocoding, distance sanity checks, and day anchor resolution.
import test from "node:test";
import assert from "node:assert/strict";
import type { PhotonFetch } from "../src/photon.ts";
import type { Trip } from "../src/types.ts";
import {
  extractCityNameFromDayTitle,
  findUnlocatedTripPlaces,
  geocodePlaceInCity,
  hasValidCoordinates,
  locateUnlocatedPlaces,
  resolveCityContextForDay,
  type GeoPoint,
} from "../src/geocode.ts";

interface MockFeature {
  name: string;
  lat: number;
  lon: number;
  city?: string;
  state?: string;
  country?: string;
  street?: string;
  osmId?: number;
}

function photonResponse(features: MockFeature[]): {
  ok: true;
  status: number;
  json(): Promise<unknown>;
} {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      features: features.map((feature, index) => ({
        geometry: { coordinates: [feature.lon, feature.lat] },
        properties: {
          osm_type: "node",
          osm_id: feature.osmId ?? index + 1,
          name: feature.name,
          ...(feature.street ? { street: feature.street } : {}),
          ...(feature.city ? { city: feature.city } : {}),
          ...(feature.state ? { state: feature.state } : {}),
          ...(feature.country ? { country: feature.country } : {}),
        },
      })),
    }),
  };
}

function makeTrip(parts: Partial<Pick<Trip, "days" | "entries" | "places">> = {}): Trip {
  return {
    id: "trip-geo",
    revision: 1,
    title: "Orient Express",
    currency: "EUR",
    days: parts.days ?? [],
    entries: parts.entries ?? [],
    places: parts.places ?? [],
  };
}

function approx(actual: number, expected: number, epsilon = 1e-4): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

test("hasValidCoordinates validates finite in-range lat/lon pairs", () => {
  assert.equal(hasValidCoordinates({ lat: 52.52, lon: 13.405 }), true);
  assert.equal(hasValidCoordinates({ lat: -90, lon: 180 }), true);
  assert.equal(hasValidCoordinates({}), false);
  assert.equal(hasValidCoordinates({ lat: 52.52 }), false);
  assert.equal(hasValidCoordinates({ lat: Number.NaN, lon: 13.405 }), false);
  assert.equal(hasValidCoordinates({ lat: 95, lon: 13.405 }), false);
  assert.equal(hasValidCoordinates({ lat: 52.52, lon: 181 }), false);
  assert.equal(hasValidCoordinates(null), false);
});

test("extractCityNameFromDayTitle handles day prefixes, arrows, transport words, and parentheticals", () => {
  assert.equal(extractCityNameFromDayTitle("Day 5 · Berlin"), "Berlin");
  assert.equal(extractCityNameFromDayTitle("Day 13 · Novi Sad → Belgrade"), "Belgrade");
  assert.equal(extractCityNameFromDayTitle("Day 18 · Plovdiv → Overnight Train"), "Plovdiv");
  assert.equal(extractCityNameFromDayTitle("Day 21 · Istanbul (Departure)"), "Istanbul");
  assert.equal(extractCityNameFromDayTitle("Transit · Sydney -> London"), "London");
  assert.equal(extractCityNameFromDayTitle("Day 4 - Vienna"), "Vienna");
  assert.equal(extractCityNameFromDayTitle("Free day"), undefined);
  assert.equal(extractCityNameFromDayTitle("   "), undefined);
});

test("geocodePlaceInCity appends city name, passes Photon bias, and rejects > 50 km wrong-continent matches", async () => {
  const requests: URL[] = [];
  const berlinAnchor: GeoPoint = { lat: 52.52, lon: 13.405 };

  const fetchImpl: PhotonFetch = async (url) => {
    requests.push(new URL(url));
    // Return a wrong-continent candidate first (Berlin, Texas ~8,300 km away), then real Berlin hotel.
    return photonResponse([
      {
        name: "Hotel Adlon",
        lat: 30.25,
        lon: -96.51,
        city: "Berlin",
        state: "Texas",
        country: "United States",
        osmId: 100,
      },
      {
        name: "Hotel Adlon Kempinski Berlin",
        lat: 52.5161,
        lon: 13.3802,
        street: "Unter den Linden",
        city: "Berlin",
        country: "Germany",
        osmId: 200,
      },
    ]);
  };

  const result = await geocodePlaceInCity({
    name: "Hotel Adlon",
    cityName: "Berlin",
    anchor: berlinAnchor,
    fetchImpl,
  });

  assert.ok(result);
  approx(result.lat, 52.5161);
  approx(result.lon, 13.3802);
  assert.match(result.address ?? "", /Berlin/);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].searchParams.get("q"), "Hotel Adlon, Berlin");
  assert.equal(requests[0].searchParams.get("lat"), "52.52");
  assert.equal(requests[0].searchParams.get("lon"), "13.405");
  assert.equal(requests[0].searchParams.get("zoom"), "12");

  // When only a > 50 km candidate is returned, geocodePlaceInCity must reject it and return null.
  const texasOnlyRequests: string[] = [];
  const texasOnlyFetch: PhotonFetch = async (url) => {
    texasOnlyRequests.push(new URL(url).searchParams.get("q") ?? "");
    return photonResponse([
      {
        name: "Lone Star Hotel",
        lat: 30.25,
        lon: -96.51,
        city: "Berlin",
        state: "Texas",
        country: "United States",
      },
    ]);
  };

  const rejected = await geocodePlaceInCity({
    name: "Lone Star Hotel",
    cityName: "Berlin",
    anchor: berlinAnchor,
    fetchImpl: texasOnlyFetch,
  });
  assert.equal(rejected, null);
  assert.ok(texasOnlyRequests.includes("Lone Star Hotel, Berlin"));

  // Already includes city name -> does not duplicate it.
  const dedupedQueries: string[] = [];
  const dedupedFetch: PhotonFetch = async (url) => {
    dedupedQueries.push(new URL(url).searchParams.get("q") ?? "");
    return photonResponse([
      {
        name: "Hotel Sacher Vienna",
        lat: 48.2039,
        lon: 16.3693,
        city: "Vienna",
        country: "Austria",
      },
    ]);
  };
  const sacher = await geocodePlaceInCity({
    name: "Hotel Sacher Vienna",
    cityName: "Vienna",
    fetchImpl: dedupedFetch,
  });
  assert.ok(sacher);
  assert.deepEqual(dedupedQueries, ["Hotel Sacher Vienna"]);

  // Without numeric anchor, candidate must still mention the city name.
  const mismatchFetch: PhotonFetch = async () =>
    photonResponse([
      {
        name: "Grand Hotel",
        lat: 48.8566,
        lon: 2.3522,
        city: "Paris",
        country: "France",
      },
    ]);
  assert.equal(
    await geocodePlaceInCity({
      name: "Grand Hotel",
      cityName: "Berlin",
      fetchImpl: mismatchFetch,
    }),
    null,
  );
});

test("geocodePlaceInCity falls back cleanly to null when Photon fails or is offline", async () => {
  const networkErrorFetch: PhotonFetch = async () => {
    throw new Error("offline");
  };
  assert.equal(
    await geocodePlaceInCity({
      name: "Some Hotel",
      cityName: "Berlin",
      anchor: { lat: 52.52, lon: 13.405 },
      fetchImpl: networkErrorFetch,
    }),
    null,
  );

  const serverErrorFetch: PhotonFetch = async () => ({
    ok: false,
    status: 503,
    json: async () => ({}),
  });
  assert.equal(
    await geocodePlaceInCity({
      name: "Some Hotel",
      cityName: "Berlin",
      fetchImpl: serverErrorFetch,
    }),
    null,
  );
});

test("resolveCityContextForDay prefers arriving leg toPlaceId and caches city Photon lookups", async () => {
  const trip = makeTrip({
    days: [
      { id: "d4", title: "Day 4 · Amsterdam" },
      { id: "d5", title: "Day 5 · Berlin" },
      { id: "d6", title: "Day 6 · Vienna" },
      { id: "d7", title: "Day 7 · Vienna" },
    ],
    places: [
      { id: "ams", name: "Amsterdam", lat: 52.3676, lon: 4.9041 },
      { id: "ber", name: "Berlin Airport", lat: 52.3667, lon: 13.5033 },
      { id: "hotel-vie", name: "Hotel Sacher" },
    ],
    entries: [
      { id: "e-ams", dayId: "d4", kind: "visit", title: "Rijksmuseum", placeId: "ams" },
      {
        id: "e-leg",
        dayId: "d5",
        kind: "leg",
        title: "AMS → BER",
        mode: "flight",
        placeId: "ams",
        toPlaceId: "ber",
      },
      { id: "e-vie", dayId: "d6", kind: "stay", title: "Stay in Vienna", placeId: "hotel-vie" },
    ],
  });

  const day5Context = await resolveCityContextForDay(trip, "d5");
  assert.equal(day5Context.cityName, "Berlin");
  assert.ok(day5Context.anchor);
  approx(day5Context.anchor.lat, 52.3667);
  approx(day5Context.anchor.lon, 13.5033);

  // Days 6 and 7 both resolve Vienna via Photon, but the cache ensures only 1 network call.
  const queried: URL[] = [];
  const cache = new Map<string, GeoPoint | null>();
  const fetchImpl: PhotonFetch = async (url) => {
    queried.push(new URL(url));
    return photonResponse([
      {
        name: "Vienna",
        lat: 48.2082,
        lon: 16.3738,
        city: "Vienna",
        country: "Austria",
      },
    ]);
  };

  const day6Context = await resolveCityContextForDay(trip, "d6", {
    fetchImpl,
    cityAnchorCache: cache,
  });
  const day7Context = await resolveCityContextForDay(trip, "d7", {
    fetchImpl,
    cityAnchorCache: cache,
  });

  assert.equal(queried.length, 1);
  assert.equal(queried[0].searchParams.get("q"), "Vienna");
  assert.equal(queried[0].searchParams.get("zoom"), "5");
  assert.equal(day6Context.cityName, "Vienna");
  assert.ok(day6Context.anchor);
  approx(day6Context.anchor.lat, 48.2082);
  assert.deepEqual(day7Context, day6Context);
});

test("findUnlocatedTripPlaces and locateUnlocatedPlaces batch-locate hotels across multiple days", async () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d5", title: "Day 5 · Berlin" },
      { id: "d7", title: "Day 7 · Vienna" },
    ],
    places: [
      { id: "paris", name: "Louvre", lat: 48.8606, lon: 2.3376 },
      { id: "berlin-hotel", name: "Motel One" },
      { id: "vienna-hotel", name: "Hotel Sacher", address: "Philharmoniker Str. 4" },
      { id: "mystery", name: "Nonexistent Inn" },
    ],
    entries: [
      { id: "e1", dayId: "d1", kind: "visit", title: "Louvre", placeId: "paris" },
      { id: "e2", dayId: "d5", kind: "stay", title: "Berlin stay", placeId: "berlin-hotel" },
      { id: "e3", dayId: "d7", kind: "stay", title: "Vienna stay", placeId: "vienna-hotel" },
      { id: "e4", dayId: "d7", kind: "stay", title: "Mystery stay", placeId: "mystery" },
    ],
  });

  const unlocated = findUnlocatedTripPlaces(trip);
  assert.deepEqual(
    unlocated.map((item) => [item.placeId, item.dayId]),
    [
      ["berlin-hotel", "d5"],
      ["vienna-hotel", "d7"],
      ["mystery", "d7"],
    ],
  );

  const queries: string[] = [];
  const fetchImpl: PhotonFetch = async (url) => {
    const q = new URL(url).searchParams.get("q") ?? "";
    queries.push(q);
    if (q === "Berlin") {
      return photonResponse([
        { name: "Berlin", lat: 52.52, lon: 13.405, city: "Berlin", country: "Germany" },
      ]);
    }
    if (q === "Vienna") {
      return photonResponse([
        { name: "Vienna", lat: 48.2082, lon: 16.3738, city: "Vienna", country: "Austria" },
      ]);
    }
    if (q === "Motel One, Berlin") {
      return photonResponse([
        {
          name: "Motel One Berlin-Alexanderplatz",
          lat: 52.5219,
          lon: 13.4132,
          street: "Grunerstraße 11",
          city: "Berlin",
          country: "Germany",
        },
      ]);
    }
    if (q === "Hotel Sacher, Vienna") {
      return photonResponse([
        {
          name: "Hotel Sacher",
          lat: 48.2039,
          lon: 16.3693,
          street: "Philharmoniker Str. 4",
          city: "Vienna",
          country: "Austria",
        },
      ]);
    }
    return photonResponse([]);
  };

  const result = await locateUnlocatedPlaces(trip, { fetchImpl });
  assert.deepEqual(
    result.located.map((patch) => patch.placeId),
    ["berlin-hotel", "vienna-hotel"],
  );
  // Missing address is populated from Photon; existing address is preserved (omitted from patch).
  assert.match(result.located[0].address ?? "", /Berlin/);
  assert.equal(result.located[1].address, undefined);
  assert.deepEqual(result.failed, [{ placeId: "mystery", name: "Nonexistent Inn", dayId: "d7" }]);
  // Vienna city anchor lookup happened once even though Day 7 had two unlocated places.
  assert.equal(queries.filter((q) => q === "Vienna").length, 1);
});
