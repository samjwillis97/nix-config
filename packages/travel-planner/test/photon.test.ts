// Tests Photon URL building, response parsing, local place matching and the
// explicit remote request wrapper using pure calls and an injected fetch stub.
import test from "node:test";
import assert from "node:assert/strict";
import type { Place } from "../src/types.ts";
import {
  PHOTON_LIMIT,
  buildPhotonUrl,
  parsePhotonResponse,
  searchLocalPlaces,
  searchPhoton,
  mergeSearchResults,
} from "../src/photon.ts";

function feature(
  coordinates: unknown,
  properties: Record<string, unknown>,
): unknown {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates },
    properties,
  };
}

function payload(features: unknown[]): unknown {
  return { type: "FeatureCollection", features };
}

test("buildPhotonUrl adds Photon bias parameters and clamps zoom", () => {
  assert.equal(
    buildPhotonUrl("Eiffel Tower", { lat: 48.8584, lon: 2.2945, zoom: 11 }),
    "https://photon.komoot.io/api/?q=Eiffel+Tower&limit=6&lat=48.8584&lon=2.2945&zoom=11&location_bias_scale=0.5",
  );
  assert.equal(
    buildPhotonUrl("Eiffel Tower", { lat: 48.8584, lon: 2.2945, zoom: 99 }),
    "https://photon.komoot.io/api/?q=Eiffel+Tower&limit=6&lat=48.8584&lon=2.2945&zoom=18&location_bias_scale=0.5",
  );
  assert.equal(
    buildPhotonUrl("Eiffel Tower", { lat: 48.8584, lon: 2.2945, zoom: -3 }),
    "https://photon.komoot.io/api/?q=Eiffel+Tower&limit=6&lat=48.8584&lon=2.2945&zoom=1&location_bias_scale=0.5",
  );
  assert.equal(
    buildPhotonUrl("Paris", {
      lat: 48.8566,
      lon: 2.3522,
      zoom: 12.6,
      lang: "fr",
    }),
    "https://photon.komoot.io/api/?q=Paris&limit=6&lat=48.8566&lon=2.3522&zoom=13&location_bias_scale=0.5&lang=fr",
  );
  assert.equal(
    buildPhotonUrl("Paris", { lat: 48.8566, lon: 2.3522 }),
    "https://photon.komoot.io/api/?q=Paris&limit=6&lat=48.8566&lon=2.3522&zoom=14&location_bias_scale=0.5",
  );
  // Invalid bias coordinates fall back to the plain URL shape.
  assert.equal(
    buildPhotonUrl("Paris", { lat: 999, lon: 2 }),
    "https://photon.komoot.io/api/?q=Paris&limit=6",
  );
  assert.equal(
    buildPhotonUrl("Paris", { lat: Number.NaN, lon: 2 }),
    "https://photon.komoot.io/api/?q=Paris&limit=6",
  );
});

test("buildPhotonUrl trims and encodes a non-empty query with six results", () => {
  assert.equal(
    buildPhotonUrl("  Eiffel Tower "),
    "https://photon.komoot.io/api/?q=Eiffel+Tower&limit=6",
  );
  assert.equal(
    buildPhotonUrl("café de flore"),
    "https://photon.komoot.io/api/?q=caf%C3%A9+de+flore&limit=6",
  );
  assert.equal(PHOTON_LIMIT, 6);
  assert.equal(buildPhotonUrl(""), null);
  assert.equal(buildPhotonUrl("   \t "), null);
});

test("parsePhotonResponse extracts portable names, addresses and lon/lat order", () => {
  const results = parsePhotonResponse(
    payload([
      feature([2.2945, 48.8584], {
        osm_id: 5013364,
        osm_type: "W",
        name: "Eiffel Tower",
        street: "Avenue Gustave Eiffel",
        postcode: "75007",
        city: "Paris",
        state: "Île-de-France",
        country: "France",
      }),
      feature([2.3376, 48.8606], {
        osm_id: 127,
        osm_type: "N",
        name: "Louvre Museum",
        housenumber: "93",
        street: "Rue de Rivoli",
        postcode: "75001",
        city: "Paris",
        country: "France",
      }),
    ]),
  );

  assert.deepEqual(results[0], {
    id: "photon:W/5013364",
    name: "Eiffel Tower",
    address: "Avenue Gustave Eiffel, 75007 Paris, Île-de-France, France",
    lat: 48.8584,
    lon: 2.2945,
    origin: "remote",
  });
  assert.equal(results[1]?.name, "Louvre Museum");
  assert.equal(results[1]?.address, "93 Rue de Rivoli, 75001 Paris, France");
  assert.equal(results[1]?.lat, 48.8606);
  assert.equal(results[1]?.lon, 2.3376);
  assert.equal(results[1]?.origin, "remote");
});

test("parsePhotonResponse falls back to a street name and skips bad features", () => {
  const results = parsePhotonResponse(
    payload([
      null,
      { type: "Feature", geometry: null, properties: { name: "No geometry" } },
      feature(["bad", 47], { name: "Bad longitude" }),
      feature([2, 200], { name: "Bad latitude" }),
      feature([2, 47], null),
      feature([2, 47], { name: "   " }),
      feature([2, 47], {
        street: "Main Street",
        housenumber: "12",
        city: "Springfield",
        country: "USA",
      }),
      feature([-0.1276, 51.5072], {
        name: "London",
        city: "London",
        country: "United Kingdom",
      }),
    ]),
  );

  assert.equal(results.length, 2);
  assert.equal(results[0]?.name, "12 Main Street");
  assert.equal(results[0]?.address, "Springfield, USA");
  assert.equal(results[0]?.id, "photon:2.000000,47.000000");
  assert.equal(results[1]?.name, "London");
  assert.equal(results[1]?.address, "United Kingdom");
});

test("parsePhotonResponse deduplicates ids and caps results at six", () => {
  const features: unknown[] = [
    feature([10, 45], { osm_id: 0, osm_type: "N", name: "Stop 0" }),
    feature([11, 46], { osm_id: 0, osm_type: "N", name: "Duplicate stop" }),
    ...Array.from({ length: 7 }, (_, index) =>
      feature([12 + index, 47 + index], {
        osm_id: index + 1,
        osm_type: "N",
        name: `Stop ${index + 1}`,
      }),
    ),
  ];

  const results = parsePhotonResponse(payload(features));

  assert.equal(results.length, 6);
  assert.equal(results[0]?.name, "Stop 0");
  assert.equal(results[1]?.name, "Stop 1");
  assert.equal(results[5]?.name, "Stop 5");
  assert.equal(
    results.filter((result) => result.name === "Duplicate stop").length,
    0,
  );
});

test("parsePhotonResponse rejects payloads that are not feature collections", () => {
  assert.throws(() => parsePhotonResponse(null), /Photon/i);
  assert.throws(() => parsePhotonResponse({ features: "nope" }), /Photon/i);
  assert.throws(() => parsePhotonResponse({ type: "Feature" }), /Photon/i);
});

test("searchLocalPlaces matches saved place names and addresses as you type", () => {
  const places: Place[] = [
    {
      id: "p1",
      name: "Café de Flore",
      address: "172 Boulevard Saint-Germain, Paris",
      lat: 48.854,
      lon: 2.3325,
    },
    {
      id: "p2",
      name: "Louvre",
      address: "Rue de Rivoli, Paris",
    },
    {
      id: "p3",
      name: "Jardin du Luxembourg",
      address: "75006 Paris",
      lat: 48.8462,
      lon: 2.3372,
    },
  ];

  assert.deepEqual(searchLocalPlaces(places, "cafe"), [
    {
      id: "place:p1",
      name: "Café de Flore",
      address: "172 Boulevard Saint-Germain, Paris",
      lat: 48.854,
      lon: 2.3325,
      origin: "local",
    },
  ]);
  assert.equal(searchLocalPlaces(places, "saint germain")[0]?.id, "place:p1");
  assert.equal(searchLocalPlaces(places, "LUXEMBOURG")[0]?.id, "place:p3");
  assert.deepEqual(searchLocalPlaces(places, "louvre"), []);
  assert.deepEqual(searchLocalPlaces(places, "   "), []);
});

test("searchLocalPlaces ranks exact and name matches ahead of address-only matches", () => {
  const places: Place[] = [
    {
      id: "address-only",
      name: "Harbour Hotel",
      address: "12 Museum Street",
      lat: 1,
      lon: 2,
    },
    {
      id: "name-match",
      name: "Museum of Modern Art",
      address: "Civic Centre",
      lat: 3,
      lon: 4,
    },
    {
      id: "exact",
      name: "Museum",
      address: "",
      lat: 5,
      lon: 6,
    },
  ];

  const results = searchLocalPlaces(places, "museum");

  assert.deepEqual(
    results.map((result) => result.id),
    ["place:exact", "place:name-match", "place:address-only"],
  );
});

test("searchPhoton fetches exactly the explicit URL once and parses its response", async () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const results = await searchPhoton("Eiffel Tower", async (url, init) => {
    calls.push({ url, headers: init.headers });
    return {
      ok: true,
      status: 200,
      json: async () =>
        payload([
          feature([2.2945, 48.8584], {
            osm_id: 5013364,
            osm_type: "W",
            name: "Eiffel Tower",
            city: "Paris",
            country: "France",
          }),
        ]),
    };
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0]?.url,
    "https://photon.komoot.io/api/?q=Eiffel+Tower&limit=6",
  );
  assert.equal(calls[0]?.headers.Accept, "application/json");
  assert.equal(results.length, 1);
  assert.equal(results[0]?.name, "Eiffel Tower");
});

test("searchPhoton forwards bias parameters and an abort signal to fetch", async () => {
  let seenUrl = "";
  let seenSignal: AbortSignal | undefined;
  const controller = new AbortController();
  const results = await searchPhoton(
    "Louvre",
    async (url, init) => {
      seenUrl = url;
      seenSignal = init.signal;
      return { ok: true, status: 200, json: async () => payload([]) };
    },
    { lat: 48.8606, lon: 2.3376, zoom: 12, lang: "fr" },
    controller.signal,
  );
  assert.equal(
    seenUrl,
    "https://photon.komoot.io/api/?q=Louvre&limit=6&lat=48.8606&lon=2.3376&zoom=12&location_bias_scale=0.5&lang=fr",
  );
  assert.equal(seenSignal, controller.signal);
  assert.deepEqual(results, []);
});

test("searchPhoton makes no request for a blank query and reports failures", async () => {
  let calls = 0;
  const blank = await searchPhoton("   ", async () => {
    calls += 1;
    return { ok: true, status: 200, json: async () => payload([]) };
  });
  assert.deepEqual(blank, []);
  assert.equal(calls, 0);

  await assert.rejects(
    searchPhoton("Paris", async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    })),
    /HTTP 503/,
  );

  await assert.rejects(
    searchPhoton("Paris", async () => {
      throw new TypeError("offline");
    }),
    /connection|Photon/i,
  );

  await assert.rejects(
    searchPhoton("Paris", async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("bad json");
      },
    })),
    /Photon/i,
  );
});

// Saved and remote copies of the same place collapse to the local saved row.
test("mergeSearchResults hides remote duplicates within search radius", () => {
  const local = [
    {
      id: "place:1",
      name: "Café de Flore",
      address: "Rue Saint-Benoît",
      lat: 48.8541,
      lon: 2.3325,
      origin: "local" as const,
    },
  ];
  const remote = [
    {
      id: "osm:1",
      name: "Cafe de Flore",
      address: "Rue Saint-Benoît",
      lat: 48.8541,
      lon: 2.3325,
      origin: "remote" as const,
    },
    {
      id: "osm:2",
      name: "Café de Flore",
      address: "Johor",
      lat: 1.552,
      lon: 103.77,
      origin: "remote" as const,
    },
  ];
  assert.deepEqual(mergeSearchResults(local, remote), [local[0], remote[1]]);
});
