// Tests for smart POI context resolution, category splitting (Dining / Cafes /
// Bars & Nightlife), MapLibre filter & color expressions for both Amazon Location
// (HERE) and OpenFreeMap (OpenMapTiles), legacy localStorage migration, clickable
// basemap POI extraction, and AWS Storage enrichment on POI save.

import assert from "node:assert/strict";
import test from "node:test";

import {
  confirmActionsForAwsStorage,
  rememberBasemapPoiForSave,
  resetLocationClientState,
} from "../src/location.ts";
import {
  OPENMAPTILES_CLASSES,
  OPENMAPTILES_SUBCLASS_OVERRIDES,
  POI_CATEGORIES,
  POI_STORAGE_KEY,
  allPoiCategories,
  buildOpenFreeMapCategoryMatchExpression,
  buildOpenFreeMapColorExpression,
  defaultPoiPreferences,
  extractClickedBasemapPoi,
  loadPoiPreferences,
  resolveAwsLayerConfig,
  resolveEffectivePoiCategories,
  resolveSmartPoiContext,
  savePoiPreferences,
  type PoiCategoryId,
} from "../src/street/poi.ts";
import type { Trip } from "../src/types.ts";

// Minimal MapLibre expression evaluator supporting the operators used in poi.ts.
function evalExpr(expr: unknown, props: Record<string, unknown>, zoom: number): unknown {
  if (!Array.isArray(expr)) {
    return expr;
  }
  const [op, ...args] = expr;
  switch (op) {
    case "literal":
      return args[0];
    case "zoom":
      return zoom;
    case "get":
      return props[String(args[0])];
    case "has": {
      const key = String(args[0]);
      return Object.prototype.hasOwnProperty.call(props, key) && props[key] !== undefined;
    }
    case "!":
      return !evalExpr(args[0], props, zoom);
    case "all":
      return args.every((arg) => Boolean(evalExpr(arg, props, zoom)));
    case "any":
      return args.some((arg) => Boolean(evalExpr(arg, props, zoom)));
    case "in": {
      const needle = evalExpr(args[0], props, zoom);
      const haystack = evalExpr(args[1], props, zoom);
      if (Array.isArray(haystack)) {
        return haystack.includes(needle);
      }
      if (typeof haystack === "string" && typeof needle === "string") {
        return haystack.includes(needle);
      }
      return false;
    }
    case "step": {
      const input = Number(evalExpr(args[0], props, zoom));
      let result = args[1];
      for (let i = 2; i < args.length; i += 2) {
        if (input >= Number(args[i])) {
          result = args[i + 1];
        }
      }
      return evalExpr(result, props, zoom);
    }
    case "case": {
      for (let i = 0; i < args.length - 1; i += 2) {
        if (evalExpr(args[i], props, zoom)) {
          return evalExpr(args[i + 1], props, zoom);
        }
      }
      return evalExpr(args[args.length - 1], props, zoom);
    }
    case "match": {
      const input = evalExpr(args[0], props, zoom);
      for (let i = 1; i < args.length - 1; i += 2) {
        const label = args[i];
        const matches = Array.isArray(label) ? label.includes(input) : label === input;
        if (matches) {
          return evalExpr(args[i + 1], props, zoom);
        }
      }
      return evalExpr(args[args.length - 1], props, zoom);
    }
    default:
      throw new Error(`Unsupported MapLibre operator in test evaluator: ${String(op)}`);
  }
}

function onlyCategory(id: PoiCategoryId): Record<PoiCategoryId, boolean> {
  return { ...allPoiCategories(false), [id]: true };
}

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

test("OPENMAPTILES class and subclass mappings are strictly disjoint across all categories", () => {
  const seenClasses = new Map<string, PoiCategoryId>();
  const seenSubclasses = new Map<string, PoiCategoryId>();

  for (const meta of POI_CATEGORIES) {
    for (const cls of OPENMAPTILES_CLASSES[meta.id]) {
      assert.equal(
        seenClasses.get(cls),
        undefined,
        `Duplicate OpenMapTiles class "${cls}" in ${meta.id} and ${seenClasses.get(cls)}`,
      );
      seenClasses.set(cls, meta.id);
    }
    for (const sub of OPENMAPTILES_SUBCLASS_OVERRIDES[meta.id] ?? []) {
      assert.equal(
        seenSubclasses.get(sub),
        undefined,
        `Duplicate OpenMapTiles subclass "${sub}" in ${meta.id} and ${seenSubclasses.get(sub)}`,
      );
      seenSubclasses.set(sub, meta.id);
    }
  }
});

test("resolveSmartPoiContext adapts categories including cafes and nightlife", () => {
  const trip = makeTrip();

  // Day 1 already has stay + meal + 1 visit -> stays, dining, cafes & nightlife auto-hide.
  const day1 = resolveSmartPoiContext(trip, "day-1", "");
  assert.equal(day1.categories.sights, true);
  assert.equal(day1.categories.parks, true);
  assert.equal(day1.categories.transit, true);
  assert.equal(day1.categories.stays, false);
  assert.equal(day1.categories.food, false);
  assert.equal(day1.categories.cafes, false);
  assert.equal(day1.categories.nightlife, false);
  assert.equal(day1.categories.essentials, false);

  // Day 2 has no entries -> stays, dining, and cafes auto-enable; nightlife stays opt-in.
  const day2 = resolveSmartPoiContext(trip, "day-2", "");
  assert.equal(day2.categories.stays, true);
  assert.equal(day2.categories.food, true);
  assert.equal(day2.categories.cafes, true);
  assert.equal(day2.categories.nightlife, false);
  assert.match(day2.reasons[0] ?? "", /stays, dining & cafes/i);

  // Selecting a stay on Day 1 re-enables stays for comparison.
  const selectedStay = resolveSmartPoiContext(trip, "day-1", "entry-stay-1");
  assert.equal(selectedStay.categories.stays, true);
  assert.match(selectedStay.reasons[0] ?? "", /selected stay/i);

  // Selecting a meal on Day 1 re-enables dining & cafes without flooding nightlife.
  const selectedMeal = resolveSmartPoiContext(trip, "day-1", "entry-meal-1");
  assert.equal(selectedMeal.categories.food, true);
  assert.equal(selectedMeal.categories.cafes, true);
  assert.equal(selectedMeal.categories.nightlife, false);
  assert.match(selectedMeal.reasons[0] ?? "", /dining & cafes/i);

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
      nightlife: true,
      cafes: false,
      food: false,
    },
  };
  assert.deepEqual(resolveEffectivePoiCategories(custom, day1), custom.categories);
});

test("Amazon Location (HERE) shared layers split Dining, Cafes, Sights, and Bars cleanly", () => {
  const restaurant = { pds_category: "100-1000-0000" };
  const fastFood = { pds_category: "100-1000-0009" };
  const coffeeShop = { pds_category: "100-1100-0010" };
  const teaHouse = { pds_category: "100-1100-0331" };

  const diningOnly = resolveAwsLayerConfig("poi_100_food_drink", onlyCategory("food"), 2, "light");
  assert.equal(diningOnly?.visibility, "visible");
  assert.equal(evalExpr(diningOnly?.filter, restaurant, 15.5), true);
  assert.equal(evalExpr(diningOnly?.filter, fastFood, 15.5), true);
  assert.equal(evalExpr(diningOnly?.filter, coffeeShop, 15.5), false);
  assert.equal(evalExpr(diningOnly?.filter, teaHouse, 15.5), false);

  const cafesOnly = resolveAwsLayerConfig("poi_100_food_drink", onlyCategory("cafes"), 2, "light");
  assert.equal(cafesOnly?.visibility, "visible");
  assert.equal(evalExpr(cafesOnly?.filter, coffeeShop, 14.5), true);
  assert.equal(evalExpr(cafesOnly?.filter, teaHouse, 14.5), true);
  assert.equal(evalExpr(cafesOnly?.filter, restaurant, 15.5), false);
  assert.equal(evalExpr(cafesOnly?.filter, fastFood, 15.5), false);

  const foodAndCafes = resolveAwsLayerConfig(
    "poi_100_food_drink",
    { ...allPoiCategories(false), food: true, cafes: true },
    2,
    "light",
  );
  assert.equal(foodAndCafes?.visibility, "visible");
  assert.equal(evalExpr(foodAndCafes?.textColor, coffeeShop, 15.5), "#92400e");
  assert.equal(evalExpr(foodAndCafes?.textColor, restaurant, 15.5), "#c2410c");

  const neitherFoodNorCafes = resolveAwsLayerConfig(
    "poi_100_food_drink",
    onlyCategory("sights"),
    2,
    "light",
  );
  assert.equal(neitherFoodNorCafes?.visibility, "none");

  const bar = { pds_category: "200-2000-0011" };
  const nightclub = { pds_category: "200-2000-0012" };
  const theater = { pds_category: "200-2200-0000" };
  const cinema = { pds_category: "200-2100-0000" };

  const sightsOnly = resolveAwsLayerConfig(
    "poi_200_going_out_entertainment",
    onlyCategory("sights"),
    2,
    "light",
  );
  assert.equal(sightsOnly?.visibility, "visible");
  assert.equal(evalExpr(sightsOnly?.filter, theater, 16.5), true);
  assert.equal(evalExpr(sightsOnly?.filter, cinema, 16.5), true);
  assert.equal(evalExpr(sightsOnly?.filter, bar, 16.5), false);
  assert.equal(evalExpr(sightsOnly?.filter, nightclub, 16.5), false);

  const barsOnly = resolveAwsLayerConfig(
    "poi_200_going_out_entertainment",
    onlyCategory("nightlife"),
    2,
    "light",
  );
  assert.equal(barsOnly?.visibility, "visible");
  assert.equal(evalExpr(barsOnly?.filter, bar, 14.5), true);
  assert.equal(evalExpr(barsOnly?.filter, nightclub, 14.5), true);
  assert.equal(evalExpr(barsOnly?.filter, theater, 16.5), false);
  assert.equal(evalExpr(barsOnly?.filter, cinema, 16.5), false);

  const sightsAndBars = resolveAwsLayerConfig(
    "poi_200_going_out_entertainment",
    { ...allPoiCategories(false), sights: true, nightlife: true },
    3,
    "dark",
  );
  assert.equal(sightsAndBars?.visibility, "visible");
  assert.equal(evalExpr(sightsAndBars?.textColor, bar, 15), "#fda4af");
  assert.equal(evalExpr(sightsAndBars?.textColor, theater, 15), "#c4b5fd");

  assert.equal(
    resolveAwsLayerConfig("poi_200_going_out_entertainment", allPoiCategories(true), 0, "light")
      ?.visibility,
    "none",
  );
});

test("OpenFreeMap (OpenMapTiles) filters isolate Dining, Cafes, and Bars & Nightlife by class and subclass", () => {
  const samples: Array<{
    readonly name: string;
    readonly props: Record<string, unknown>;
    readonly expected: PoiCategoryId;
  }> = [
    { name: "cafe", props: { class: "cafe", subclass: "cafe" }, expected: "cafes" },
    {
      name: "coffee_shop override",
      props: { class: "restaurant", subclass: "coffee_shop" },
      expected: "cafes",
    },
    { name: "tea_house", props: { class: "cafe", subclass: "tea_house" }, expected: "cafes" },
    {
      name: "restaurant",
      props: { class: "restaurant", subclass: "restaurant" },
      expected: "food",
    },
    { name: "fast_food", props: { class: "fast_food", subclass: "fast_food" }, expected: "food" },
    { name: "bakery under shop", props: { class: "shop", subclass: "bakery" }, expected: "food" },
    { name: "deli under grocery", props: { class: "grocery", subclass: "deli" }, expected: "food" },
    { name: "ice_cream", props: { class: "ice_cream", subclass: "ice_cream" }, expected: "food" },
    { name: "bar", props: { class: "bar", subclass: "bar" }, expected: "nightlife" },
    { name: "nightclub", props: { class: "bar", subclass: "nightclub" }, expected: "nightlife" },
    { name: "pub under beer", props: { class: "beer", subclass: "pub" }, expected: "nightlife" },
    {
      name: "biergarten under beer",
      props: { class: "beer", subclass: "biergarten" },
      expected: "nightlife",
    },
    { name: "brewery", props: { class: "brewery", subclass: "brewery" }, expected: "nightlife" },
    { name: "clothing shop", props: { class: "shop", subclass: "clothes" }, expected: "shops" },
    { name: "barber shop", props: { class: "shop", subclass: "barber" }, expected: "shops" },
    { name: "museum", props: { class: "museum", subclass: "museum" }, expected: "sights" },
  ];

  const lightColorExpr = buildOpenFreeMapColorExpression("light");
  const darkColorExpr = buildOpenFreeMapColorExpression("dark");

  for (const sample of samples) {
    for (const meta of POI_CATEGORIES) {
      const expr = buildOpenFreeMapCategoryMatchExpression(onlyCategory(meta.id));
      const matched = Boolean(evalExpr(expr, sample.props, 15));
      assert.equal(
        matched,
        meta.id === sample.expected,
        `OpenFreeMap sample "${sample.name}" matched ${meta.id}=${matched}, expected ${sample.expected}`,
      );
    }
    const expectedMeta = POI_CATEGORIES.find((meta) => meta.id === sample.expected)!;
    assert.equal(evalExpr(lightColorExpr, sample.props, 15), expectedMeta.lightColor);
    assert.equal(evalExpr(darkColorExpr, sample.props, 15), expectedMeta.darkColor);
  }
});

test("extractClickedBasemapPoi classifies AWS and OpenFreeMap POIs with accurate labels", () => {
  const trip = makeTrip();

  // Clicking a museum not in the trip.
  const orsay = extractClickedBasemapPoi(
    [
      { layer: { id: "legs-line" }, properties: { name: "Ignored Leg" } },
      {
        layer: { id: "poi_300_sights_museums" },
        properties: { "name:en": "Musée d'Orsay", pds_category: "300-3100-0000" },
        geometry: { type: "Point", coordinates: [2.3266, 48.86] },
      },
    ],
    { lat: 48.8601, lon: 2.3267 },
    trip,
    "light",
  );
  assert.ok(orsay !== null);
  assert.equal(orsay.categoryId, "sights");
  assert.equal(orsay.categoryLabel, "Museum & Landmark");
  assert.equal(orsay.existingPlaceId, null);

  // Clicking a POI matching an existing trip place within 85m links to it.
  const louvre = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_300_sights_museums" },
        properties: { name: "Musee du Louvre", pds_category: "300-3100-0000" },
        geometry: { type: "Point", coordinates: [2.3377, 48.8607] },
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

  // AWS split categories on shared layers.
  const awsCafe = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_100_food_drink" },
        properties: { name: "Boot Café", pds_category: "100-1100-0010" },
      },
    ],
    { lat: 48.863, lon: 2.362 },
    trip,
    "light",
  );
  assert.equal(awsCafe?.categoryId, "cafes");
  assert.equal(awsCafe?.categoryLabel, "Cafe");

  const awsTea = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_100_food_drink" },
        properties: { name: "Mariage Frères", pds_category: "100-1100-0331" },
      },
    ],
    { lat: 48.857, lon: 2.356 },
    trip,
    "light",
  );
  assert.equal(awsTea?.categoryId, "cafes");
  assert.equal(awsTea?.categoryLabel, "Tea House");

  const awsRestaurant = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_100_food_drink" },
        properties: { name: "Bistrot Paul Bert", pds_category: "100-1000-0000" },
      },
    ],
    { lat: 48.852, lon: 2.384 },
    trip,
    "light",
  );
  assert.equal(awsRestaurant?.categoryId, "food");
  assert.equal(awsRestaurant?.categoryLabel, "Restaurant");

  const awsBar = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_200_going_out_entertainment" },
        properties: { name: "Little Red Door", pds_category: "200-2000-0011" },
      },
    ],
    { lat: 48.862, lon: 2.36 },
    trip,
    "light",
  );
  assert.equal(awsBar?.categoryId, "nightlife");
  assert.equal(awsBar?.categoryLabel, "Bar / Pub");

  const awsClub = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_200_going_out_entertainment" },
        properties: { name: "Rex Club", pds_category: "200-2000-0012" },
      },
    ],
    { lat: 48.87, lon: 2.347 },
    trip,
    "light",
  );
  assert.equal(awsClub?.categoryId, "nightlife");
  assert.equal(awsClub?.categoryLabel, "Nightlife");

  // OpenFreeMap classification with class/subclass nuance.
  const osmCafe = extractClickedBasemapPoi(
    [{ layer: { id: "poi_r1" }, properties: { name: "Café Kitsuné", class: "cafe" } }],
    { lat: 48.864, lon: 2.337 },
    trip,
    "light",
  );
  assert.equal(osmCafe?.categoryId, "cafes");
  assert.equal(osmCafe?.categoryLabel, "Cafe");

  const osmPub = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_r7" },
        properties: { name: "The Bombardier", class: "beer", subclass: "pub" },
      },
    ],
    { lat: 48.847, lon: 2.346 },
    trip,
    "light",
  );
  assert.equal(osmPub?.categoryId, "nightlife");
  assert.equal(osmPub?.categoryLabel, "Bar / Pub");

  const osmBiergarten = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_r7" },
        properties: { name: "Augustiner-Keller", class: "beer", subclass: "biergarten" },
      },
    ],
    { lat: 48.143, lon: 11.551 },
    trip,
    "light",
  );
  assert.equal(osmBiergarten?.categoryId, "nightlife");
  assert.equal(osmBiergarten?.categoryLabel, "Biergarten");

  const osmBakery = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_r7" },
        properties: { name: "Du Pain et des Idées", class: "shop", subclass: "bakery" },
      },
    ],
    { lat: 48.871, lon: 2.362 },
    trip,
    "light",
  );
  assert.equal(osmBakery?.categoryId, "food");
  assert.equal(osmBakery?.categoryLabel, "Bakery");

  const osmBarber = extractClickedBasemapPoi(
    [
      {
        layer: { id: "poi_r20" },
        properties: { name: "Classic Barber", class: "shop", subclass: "barber" },
      },
    ],
    { lat: 48.86, lon: 2.35 },
    trip,
    "light",
  );
  assert.equal(osmBarber?.categoryId, "shops");
});

test("loadPoiPreferences persists preferences and migrates legacy food toggle gracefully", () => {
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
        cafes: true,
        nightlife: true,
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

    // Legacy record with food: true and missing cafes/nightlife inherits true for both.
    store.set(
      POI_STORAGE_KEY,
      JSON.stringify({
        mode: "custom",
        density: 2,
        categories: {
          sights: true,
          food: true,
          stays: false,
          parks: true,
          transit: true,
          shops: false,
          essentials: false,
        },
      }),
    );
    const migratedOn = loadPoiPreferences();
    assert.equal(migratedOn.categories.food, true);
    assert.equal(migratedOn.categories.cafes, true);
    assert.equal(migratedOn.categories.nightlife, true);
    assert.equal(migratedOn.categories.stays, false);

    // Legacy record with food: false and missing cafes/nightlife inherits false for both.
    store.set(
      POI_STORAGE_KEY,
      JSON.stringify({
        mode: "custom",
        density: 2,
        categories: {
          sights: true,
          food: false,
          stays: true,
          parks: true,
          transit: true,
          shops: false,
          essentials: false,
        },
      }),
    );
    const migratedOff = loadPoiPreferences();
    assert.equal(migratedOff.categories.food, false);
    assert.equal(migratedOff.categories.cafes, false);
    assert.equal(migratedOff.categories.nightlife, false);

    // Partially migrated record keeps explicit cafes choice while migrating nightlife.
    store.set(
      POI_STORAGE_KEY,
      JSON.stringify({
        mode: "custom",
        density: 2,
        categories: {
          food: true,
          cafes: false,
        },
      }),
    );
    const partial = loadPoiPreferences();
    assert.equal(partial.categories.food, true);
    assert.equal(partial.categories.cafes, false);
    assert.equal(partial.categories.nightlife, true);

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
