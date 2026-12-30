// Tests for smart POI context resolution, preference persistence, clickable
// basemap POI extraction, and AWS Storage enrichment on POI save.

import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmActionsForAwsStorage,
  rememberBasemapPoiForSave,
  resetLocationClientState,
} from "../src/location.ts";
import {
  POI_STORAGE_KEY,
  defaultPoiPreferences,
  extractClickedBasemapPoi,
  loadPoiPreferences,
  resolveEffectivePoiCategories,
  resolveSmartPoiContext,
  savePoiPreferences,
} from "../src/street/poi.ts";
import type { Trip } from "../src/types.ts";

function makeTrip(): Trip {
  return {
    id: "trip-paris",
    revision: 1,
    title: "Paris Weekend",
    currency: "EUR",
    days: [
      { id: "day-1", title: "Day 1" },
      { id: "day-2", title: "Day 2" },
    ],
    places: [
      {
        id: "place-louvre",
        name: "Musée du Louvre",
        lat: 48.8606,
        lon: 2.3376,
      },
      {
        id: "place-hotel",
        name: "Hôtel Ritz Paris",
        lat: 48.8681,
        lon: 2.3289,
      },
    ],
    entries: [
      {
        id: "entry-visit-1",
        dayId: "day-1",
        kind: "visit",
        title: "Louvre",
        placeId: "place-louvre",
      },
      {
        id: "entry-stay-1",
        dayId: "day-1",
        kind: "stay",
        title: "Ritz Paris",
        placeId: "place-hotel",
      },
      {
        id: "entry-meal-1",
        dayId: "day-1",
        kind: "meal",
        title: "Cafe de Flore",
      },
      {
        id: "entry-leg-1",
        dayId: "day-1",
        kind: "leg",
        title: "Metro to Louvre",
        mode: "train",
      },
    ],
  };
}

test("resolveSmartPoiContext adapts categories to focused day gaps and active selection", () => {
  const trip = makeTrip();

  // Day 1 already has stay + meal + 1 visit -> stays & food auto-hide to reduce clutter.
  const day1 = resolveSmartPoiContext(trip, "day-1", "");
  assert.equal(day1.categories.sights, true);
  assert.equal(day1.categories.parks, true);
  assert.equal(day1.categories.transit, true);
  assert.equal(day1.categories.stays, false);
  assert.equal(day1.categories.food, false);
  assert.equal(day1.categories.essentials, false);

  // Day 2 has no entries -> stays and food auto-enable to help fill the open day.
  const day2 = resolveSmartPoiContext(trip, "day-2", "");
  assert.equal(day2.categories.stays, true);
  assert.equal(day2.categories.food, true);
  assert.match(day2.reasons[0] ?? "", /stays & dining/i);

  // Selecting a stay on Day 1 re-enables stays for comparison.
  const selectedStay = resolveSmartPoiContext(trip, "day-1", "entry-stay-1");
  assert.equal(selectedStay.categories.stays, true);
  assert.match(selectedStay.reasons[0] ?? "", /selected stay/i);

  // Selecting a meal on Day 1 re-enables food & drink.
  const selectedMeal = resolveSmartPoiContext(trip, "day-1", "entry-meal-1");
  assert.equal(selectedMeal.categories.food, true);
  assert.match(selectedMeal.reasons[0] ?? "", /selected meal/i);

  // Selecting a transit leg highlights transit context.
  const selectedLeg = resolveSmartPoiContext(trip, "day-1", "entry-leg-1");
  assert.equal(selectedLeg.categories.transit, true);
  assert.match(selectedLeg.reasons[0] ?? "", /transit/i);

  // resolveEffectivePoiCategories honors smart vs custom mode.
  const defaults = defaultPoiPreferences();
  assert.deepEqual(resolveEffectivePoiCategories(defaults, day1), day1.categories);

  const custom = {
    ...defaults,
    mode: "custom" as const,
    categories: {
      ...defaults.categories,
      shops: true,
      essentials: true,
      food: false,
    },
  };
  assert.deepEqual(resolveEffectivePoiCategories(custom, day1), custom.categories);
});

test("extractClickedBasemapPoi extracts localized AWS POI metadata and matches existing trip places", () => {
  const trip = makeTrip();

  // Clicking a museum not in the trip.
  const orsay = extractClickedBasemapPoi(
    [
      {
        layer: { id: "legs-line" },
        properties: { name: "Ignored Leg" },
      },
      {
        layer: { id: "poi_300_sights_museums" },
        properties: {
          "name:en": "Musée d'Orsay",
          pds_category: "300-3100-0000",
        },
        geometry: {
          type: "Point",
          coordinates: [2.3266, 48.86],
        },
      },
    ],
    { lat: 48.8601, lon: 2.3267 },
    trip,
    "light",
  );
  assert.ok(orsay !== null);
  assert.equal(orsay.name, "Musée d'Orsay");
  assert.equal(orsay.categoryId, "sights");
  assert.equal(orsay.categoryLabel, "Museum & Landmark");
  assert.equal(orsay.lat, 48.86);
  assert.equal(orsay.lon, 2.3266);
  assert.equal(orsay.existingPlaceId, null);
  assert.equal(orsay.existingEntryId, null);

  // Clicking a POI matching an existing trip place within 85m links to it.
  const louvre = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_300_sights_museums" },
        properties: {
          name: "Musee du Louvre",
          pds_category: "300-3100-0000",
        },
        geometry: {
          type: "Point",
          coordinates: [2.3377, 48.8607],
        },
      },
    ],
    { lat: 48.8607, lon: 2.3377 },
    trip,
    "dark",
  );
  assert.ok(louvre !== null);
  assert.equal(louvre.existingPlaceId, "place-louvre");
  assert.equal(louvre.existingEntryId, "entry-visit-1");
  assert.equal(louvre.accentColor, "#c4b5fd");

  // OpenFreeMap fallback classification by class property.
  const cafe = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_r1" },
        properties: { name: "Café Kitsuné", class: "restaurant" },
      },
    ],
    { lat: 48.864, lon: 2.337 },
    trip,
    "light",
  );
  assert.ok(cafe !== null);
  assert.equal(cafe.categoryId, "food");
  assert.equal(cafe.lat, 48.864);
});

test("loadPoiPreferences and savePoiPreferences persist cleanly to localStorage", () => {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    },
  });

  try {
    assert.deepEqual(loadPoiPreferences(), defaultPoiPreferences());

    const custom = {
      mode: "custom" as const,
      density: 3 as const,
      categories: {
        sights: true,
        food: false,
        stays: true,
        parks: true,
        transit: false,
        shops: true,
        essentials: true,
      },
    };
    savePoiPreferences(custom);
    assert.ok(store.has(POI_STORAGE_KEY));
    assert.deepEqual(loadPoiPreferences(), custom);

    store.set(POI_STORAGE_KEY, "{invalid json");
    assert.deepEqual(loadPoiPreferences(), defaultPoiPreferences());
  } finally {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: original,
    });
  }
});

test("rememberBasemapPoiForSave enriches address and confirms AWS Storage on save", async () => {
  resetLocationClientState();

  rememberBasemapPoiForSave({
    name: "Musée d'Orsay",
    lat: 48.86,
    lon: 2.3266,
  });

  const seenUrls: string[] = [];
  const fakeFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    seenUrls.push(url);
    if (url === "/api/places/search") {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        bias?: { lat: number; lon: number };
      };
      assert.equal(body.query, "Musée d'Orsay");
      assert.deepEqual(body.bias, { lat: 48.86, lon: 2.3266 });
      return new Response(
        JSON.stringify({
          results: [
            {
              id: "aws:place-orsay",
              name: "Musée d'Orsay",
              address: "Esplanade Valéry Giscard d'Estaing, 75007 Paris",
              lat: 48.8601,
              lon: 2.3265,
              origin: "remote",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url === "/api/places/save") {
      assert.deepEqual(JSON.parse(String(init?.body)), { placeId: "place-orsay" });
      return new Response(
        JSON.stringify({
          place: {
            id: "aws:place-orsay",
            name: "Musée d'Orsay",
            address: "Esplanade Valéry Giscard d'Estaing, 75007 Paris, France",
            lat: 48.8601,
            lon: 2.3265,
            origin: "remote",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  };

  const confirmed = await confirmActionsForAwsStorage(
    [
      {
        op: "place.add",
        place: {
          id: "local-orsay",
          name: "Musée d'Orsay",
          lat: 48.86,
          lon: 2.3266,
        },
      },
    ],
    fakeFetch,
  );

  assert.deepEqual(seenUrls, ["/api/places/search", "/api/places/save"]);
  assert.equal(
    confirmed[0]?.op === "place.add" ? confirmed[0].place.address : undefined,
    "Esplanade Valéry Giscard d'Estaing, 75007 Paris, France",
  );
});
