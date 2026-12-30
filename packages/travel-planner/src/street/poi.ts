// Smart POI filtering, Google-Maps-inspired category styling, density controls,
// and clickable basemap POI extraction for Waybook's MapLibre street map.

import type * as Maplibre from "maplibre-gl";
import type { LatLon } from "../geo.ts";
import type { MapProvider } from "../location.ts";
import type { Day, Entry, Place, Trip } from "../types.ts";
import { haversineMeters, validCoordinates } from "./camera.ts";

export type PoiCategoryId =
  | "sights"
  | "food"
  | "stays"
  | "parks"
  | "transit"
  | "shops"
  | "essentials";

export type PoiDensity = 0 | 1 | 2 | 3;

interface PoiCategoryMeta {
  readonly id: PoiCategoryId;
  readonly label: string;
  readonly shortLabel: string;
  readonly lightColor: string;
  readonly darkColor: string;
  readonly awsLayers: readonly string[];
}

export interface PoiPreferences {
  readonly mode: "smart" | "custom";
  readonly density: PoiDensity;
  readonly categories: Record<PoiCategoryId, boolean>;
}

interface SmartPoiContext {
  readonly categories: Record<PoiCategoryId, boolean>;
  readonly reasons: readonly string[];
}

export interface ClickedBasemapPoi {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly categoryId: PoiCategoryId;
  readonly categoryLabel: string;
  readonly accentColor: string;
  readonly existingPlaceId: string | null;
  readonly existingEntryId: string | null;
}

export const POI_STORAGE_KEY = "waybook-poi-prefs";
const EXISTING_PLACE_MATCH_METERS = 85;
const LABEL_HALO_LIGHT = "#ffffff";
const LABEL_HALO_DARK = "#141820";

export const POI_CATEGORIES: readonly PoiCategoryMeta[] = [
  {
    id: "sights",
    label: "Sights & Culture",
    shortLabel: "Sights",
    lightColor: "#6d28d9",
    darkColor: "#c4b5fd",
    awsLayers: ["poi_300_sights_museums", "poi_200_going_out_entertainment"],
  },
  {
    id: "food",
    label: "Food & Drink",
    shortLabel: "Food",
    lightColor: "#c2410c",
    darkColor: "#fdba74",
    awsLayers: ["poi_100_food_drink"],
  },
  {
    id: "stays",
    label: "Stays & Hotels",
    shortLabel: "Stays",
    lightColor: "#be185d",
    darkColor: "#f9a8d4",
    awsLayers: ["poi_500_accommodations"],
  },
  {
    id: "parks",
    label: "Parks & Outdoors",
    shortLabel: "Parks",
    lightColor: "#15803d",
    darkColor: "#86efac",
    awsLayers: [
      "poi_550_leisure_outdoor",
      "poi_landuse_park_lowzoom",
      "poi_landuse_park",
      "nationalpark_label_lowzoom",
      "nationalpark_label",
    ],
  },
  {
    id: "transit",
    label: "Transit & Stations",
    shortLabel: "Transit",
    lightColor: "#1d4ed8",
    darkColor: "#93c5fd",
    awsLayers: ["poi_400_transit", "poi_400_transit_small", "airport_label"],
  },
  {
    id: "shops",
    label: "Shopping",
    shortLabel: "Shops",
    lightColor: "#0369a1",
    darkColor: "#7dd3fc",
    awsLayers: ["poi_600_shopping"],
  },
  {
    id: "essentials",
    label: "Services & Essentials",
    shortLabel: "Essentials",
    lightColor: "#475569",
    darkColor: "#cbd5e1",
    awsLayers: [
      "poi_700_business_services",
      "poi_700_business_services_generic",
      "poi_800_facilities",
      "poi_800_facilities_generic",
      "poi_900_areas_buildings",
      "poi_landuse_public_complex",
    ],
  },
];

export const POI_DENSITY_LABELS: Readonly<Record<PoiDensity, string>> = {
  0: "Off",
  1: "Highlights",
  2: "Balanced",
  3: "Explore",
};

const AWS_LAYER_TO_CATEGORY = new Map<string, PoiCategoryMeta>();
for (const category of POI_CATEGORIES) {
  for (const layerId of category.awsLayers) {
    AWS_LAYER_TO_CATEGORY.set(layerId, category);
  }
}

export function defaultPoiPreferences(): PoiPreferences {
  return {
    mode: "smart",
    density: 2,
    categories: {
      sights: true,
      food: true,
      stays: true,
      parks: true,
      transit: true,
      shops: false,
      essentials: false,
    },
  };
}

function isPoiDensity(value: unknown): value is PoiDensity {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export function loadPoiPreferences(): PoiPreferences {
  const fallback = defaultPoiPreferences();
  if (typeof localStorage === "undefined") {
    return fallback;
  }
  try {
    const raw = localStorage.getItem(POI_STORAGE_KEY);
    if (raw === null || raw.trim() === "") {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const mode = parsed.mode === "custom" ? "custom" : "smart";
    const density = isPoiDensity(parsed.density) ? parsed.density : fallback.density;
    const rawCats =
      typeof parsed.categories === "object" && parsed.categories !== null
        ? (parsed.categories as Record<string, unknown>)
        : {};
    const categories: Record<PoiCategoryId, boolean> = { ...fallback.categories };
    for (const meta of POI_CATEGORIES) {
      if (typeof rawCats[meta.id] === "boolean") {
        categories[meta.id] = rawCats[meta.id] as boolean;
      }
    }
    return { mode, density, categories };
  } catch {
    return fallback;
  }
}

export function savePoiPreferences(prefs: PoiPreferences): void {
  if (typeof localStorage === "undefined") {
    return;
  }
  try {
    localStorage.setItem(POI_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota / private mode failures.
  }
}

function isNormalDay(day: Day | undefined): boolean {
  return day !== undefined && day.kind !== "bucket";
}

function activeEntryOf(trip: Trip, selectedId: string): Entry | undefined {
  if (selectedId === "") {
    return undefined;
  }
  return trip.entries.find((entry) => entry.id === selectedId);
}

// Computes trip-aware default POI categories from what the user is actively
// planning (focused day gaps, selected stay/meal/leg, or overview mode).
export function resolveSmartPoiContext(
  trip: Trip,
  scopeId: string,
  selectedId: string,
): SmartPoiContext {
  const selected = activeEntryOf(trip, selectedId);
  const effectiveDayId =
    scopeId !== "" ? scopeId : selected?.dayId !== undefined ? selected.dayId : "";
  const focusedDay =
    effectiveDayId !== "" ? trip.days.find((day) => day.id === effectiveDayId) : undefined;
  const focusedEntries =
    effectiveDayId !== ""
      ? trip.entries.filter((entry) => entry.dayId === effectiveDayId)
      : trip.entries;

  const hasStay = focusedEntries.some((entry) => entry.kind === "stay");
  const hasMeal = focusedEntries.some((entry) => entry.kind === "meal");
  const busySightseeingDay = focusedEntries.filter((entry) => entry.kind === "visit").length >= 3;
  const hasNormalDays = trip.days.some((day) => isNormalDay(day));

  const wantsStays =
    selected?.kind === "stay" || (isNormalDay(focusedDay) ? !hasStay : hasNormalDays && !hasStay);
  const wantsFood =
    selected?.kind === "meal" ||
    (isNormalDay(focusedDay) && (!hasMeal || busySightseeingDay)) ||
    effectiveDayId === "";
  const wantsTransit = true;
  const wantsShops = selected?.kind === "visit" && isNormalDay(focusedDay);

  const reasons: string[] = [];
  if (selected?.kind === "leg") {
    reasons.push("Highlighting transit stations for selected leg");
  } else if (selected?.kind === "stay") {
    reasons.push("Showing hotels near selected stay");
  } else if (selected?.kind === "meal") {
    reasons.push("Showing food & drink for selected meal");
  } else if (isNormalDay(focusedDay)) {
    if (!hasStay && !hasMeal) {
      reasons.push("Auto: showing stays & dining for open day");
    } else if (!hasStay) {
      reasons.push("Auto: showing stays (none booked on day)");
    } else if (!hasMeal) {
      reasons.push("Auto: showing food & drink for day");
    } else {
      reasons.push("Auto: sights, parks & transit for focused day");
    }
  } else if (hasNormalDays && !hasStay) {
    reasons.push("Auto: sights, stays & transit for trip overview");
  } else {
    reasons.push("Auto: major sights, parks & transit");
  }

  return {
    categories: {
      sights: true,
      food: wantsFood,
      stays: wantsStays,
      parks: true,
      transit: wantsTransit,
      shops: wantsShops,
      essentials: false,
    },
    reasons,
  };
}

export function resolveEffectivePoiCategories(
  prefs: PoiPreferences,
  context: SmartPoiContext,
): Record<PoiCategoryId, boolean> {
  return prefs.mode === "smart" ? context.categories : prefs.categories;
}

interface LayerRule {
  readonly minzoom: number;
  readonly maxzoom?: number;
  readonly filter?: Maplibre.FilterSpecification;
}

// Per-layer zoom & filter tuning matching AWS Maps v2 `vector.basemap` schema.
// Lower densities prioritize `has_national_importance`; higher densities surface
// neighborhood sights, metro stops, hotels, and restaurants earlier (Google-style).
function awsLayerRuleForDensity(
  layerId: string,
  density: Exclude<PoiDensity, 0>,
): LayerRule | null {
  switch (layerId) {
    case "poi_300_sights_museums": {
      if (density === 1) {
        return {
          minzoom: 12.5,
          filter: [
            "all",
            ["has", "has_national_importance"],
            ["in", "300-3", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 11.5,
          filter: [
            "all",
            [
              "step",
              ["zoom"],
              ["all", ["has", "has_national_importance"], ["in", "300-3", ["get", "pds_category"]]],
              13.5,
              [
                "any",
                [
                  "all",
                  ["has", "has_national_importance"],
                  ["in", "300-3", ["get", "pds_category"]],
                ],
                ["in", "300-3100", ["get", "pds_category"]],
                ["in", "300-3200", ["get", "pds_category"]],
              ],
              15,
              ["in", "300-3", ["get", "pds_category"]],
            ],
            ["has", "pds_category"],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 11,
        filter: [
          "all",
          [
            "step",
            ["zoom"],
            ["all", ["has", "has_national_importance"], ["in", "300-3", ["get", "pds_category"]]],
            12.5,
            ["in", "300-3", ["get", "pds_category"]],
          ],
          ["has", "pds_category"],
        ] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_200_going_out_entertainment": {
      if (density === 1) {
        return {
          minzoom: 13.5,
          filter: [
            "all",
            ["has", "has_national_importance"],
            [
              "any",
              ["in", "200-2100", ["get", "pds_category"]],
              ["in", "200-2200", ["get", "pds_category"]],
            ],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 12.5,
          filter: [
            "step",
            ["zoom"],
            [
              "all",
              ["has", "has_national_importance"],
              [
                "any",
                ["in", "200-2100", ["get", "pds_category"]],
                ["in", "200-2200", ["get", "pds_category"]],
              ],
            ],
            14.5,
            [
              "any",
              ["in", "200-2100", ["get", "pds_category"]],
              ["in", "200-2200", ["get", "pds_category"]],
            ],
            16,
            ["in", "200-2", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 12,
        filter: [
          "step",
          ["zoom"],
          [
            "all",
            ["has", "has_national_importance"],
            [
              "any",
              ["in", "200-2100", ["get", "pds_category"]],
              ["in", "200-2200", ["get", "pds_category"]],
            ],
          ],
          13.5,
          ["in", "200-2", ["get", "pds_category"]],
        ] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_100_food_drink": {
      if (density === 1) {
        return {
          minzoom: 16.9,
          filter: [
            "step",
            ["zoom"],
            false,
            17.5,
            ["in", "100-1", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 14.5,
          filter: [
            "step",
            ["zoom"],
            false,
            15,
            ["in", "100-1", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 13.5,
        filter: ["in", "100-1", ["get", "pds_category"]] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_500_accommodations": {
      if (density === 1) {
        return {
          minzoom: 15,
          filter: [
            "in",
            "500-5000",
            ["get", "pds_category"],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 13.5,
          filter: [
            "step",
            ["zoom"],
            ["in", "500-5000", ["get", "pds_category"]],
            15.5,
            ["in", "500-5", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 12.5,
        filter: ["in", "500-5", ["get", "pds_category"]] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_550_leisure_outdoor": {
      if (density === 1) {
        return {
          minzoom: 14,
          filter: [
            "all",
            ["in", "550-5", ["get", "pds_category"]],
            ["!=", ["get", "pds_category"], "550-5510-0202"],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 12.5,
          filter: [
            "step",
            ["zoom"],
            false,
            13,
            [
              "all",
              ["in", "550-5", ["get", "pds_category"]],
              ["!=", ["get", "pds_category"], "550-5510-0202"],
            ],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 12,
        filter: [
          "all",
          ["in", "550-5", ["get", "pds_category"]],
          ["!=", ["get", "pds_category"], "550-5510-0202"],
        ] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_400_transit": {
      if (density === 1) {
        return {
          minzoom: 12,
          filter: [
            "all",
            ["in", "400-4100-0035", ["get", "pds_category"]],
            ["!=", ["get", "stop_type"], "platform"],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      const metroZoom = density === 3 ? 12.5 : 13.5;
      const allZoom = density === 3 ? 14.5 : 15.5;
      return {
        minzoom: 11.5,
        filter: [
          "all",
          [
            "step",
            ["zoom"],
            ["in", "400-4100-0035", ["get", "pds_category"]],
            metroZoom,
            ["in", ["get", "pds_category"], ["literal", ["400-4100-0035", "400-4100-0037"]]],
            allZoom,
            ["in", "400-4", ["get", "pds_category"]],
          ],
          ["match", ["get", "pds_category"], ["400-4100-0225", "400-4100-0226"], false, true],
          ["has", "pds_category"],
          ["!=", ["get", "stop_type"], "platform"],
        ] as unknown as Maplibre.FilterSpecification,
      };
    }

    case "poi_600_shopping": {
      if (density === 1) {
        return {
          minzoom: 13,
          filter: [
            "all",
            ["has", "has_national_importance"],
            ["in", "600-6100", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      if (density === 2) {
        return {
          minzoom: 12.5,
          filter: [
            "step",
            ["zoom"],
            [
              "all",
              ["has", "has_national_importance"],
              ["in", "600-6100", ["get", "pds_category"]],
            ],
            14.5,
            ["in", "600-6100", ["get", "pds_category"]],
            16,
            ["in", "600-6", ["get", "pds_category"]],
          ] as unknown as Maplibre.FilterSpecification,
        };
      }
      return {
        minzoom: 12,
        filter: [
          "step",
          ["zoom"],
          ["in", "600-6100", ["get", "pds_category"]],
          14,
          ["in", "600-6", ["get", "pds_category"]],
        ] as unknown as Maplibre.FilterSpecification,
      };
    }

    default:
      return null;
  }
}

const OPENMAPTILES_CLASSES: Readonly<Record<PoiCategoryId, readonly string[]>> = {
  sights: [
    "museum",
    "gallery",
    "attraction",
    "monument",
    "castle",
    "ruins",
    "artwork",
    "theatre",
    "cinema",
    "theme_park",
    "zoo",
    "aquarium",
    "stadium",
    "place_of_worship",
    "library",
    "arts_centre",
    "town_hall",
    "college",
    "university",
  ],
  food: [
    "restaurant",
    "cafe",
    "fast_food",
    "bar",
    "pub",
    "biergarten",
    "ice_cream",
    "bakery",
    "winery",
    "brewery",
    "nightclub",
  ],
  stays: ["lodging", "hotel", "hostel", "motel", "guest_house", "campsite", "camp_site", "chalet"],
  parks: [
    "park",
    "garden",
    "cemetery",
    "pitch",
    "playground",
    "golf",
    "swimming_pool",
    "dog_park",
    "nature_reserve",
    "viewpoint",
  ],
  transit: [
    "rail",
    "bus",
    "airport",
    "railway",
    "ferry_terminal",
    "aerialway",
    "harbor",
    "parking",
    "bicycle_rental",
  ],
  shops: [
    "shop",
    "grocery",
    "clothing_store",
    "department_store",
    "shopping_mall",
    "books",
    "gift",
    "jewelry",
    "shoe",
    "florist",
    "beverages",
    "alcohol",
    "butcher",
    "convenience",
    "hardware",
    "furniture",
    "electronics",
    "kiosk",
    "marketplace",
    "supermarket",
  ],
  essentials: [
    "hospital",
    "clinic",
    "pharmacy",
    "doctors",
    "dentist",
    "bank",
    "atm",
    "post",
    "police",
    "fire_station",
    "embassy",
    "fuel",
    "toilets",
    "laundry",
    "hairdresser",
    "school",
    "kindergarten",
    "veterinary",
    "office",
    "car",
  ],
};

function buildOpenFreeMapColorExpression(
  finish: "light" | "dark",
): Maplibre.ExpressionSpecification {
  const branches: Array<string | string[]> = [];
  for (const meta of POI_CATEGORIES) {
    branches.push([...OPENMAPTILES_CLASSES[meta.id]]);
    branches.push(finish === "dark" ? meta.darkColor : meta.lightColor);
  }
  return [
    "match",
    ["get", "class"],
    ...branches,
    finish === "dark" ? "#cbd5e1" : "#475569",
  ] as unknown as Maplibre.ExpressionSpecification;
}

function applyOpenFreeMapPoiStyle(
  map: Maplibre.Map,
  style: Maplibre.StyleSpecification,
  effectiveCategories: Record<PoiCategoryId, boolean>,
  density: PoiDensity,
  finish: "light" | "dark",
  haloColor: string,
): void {
  const enabledClasses: string[] = [];
  for (const meta of POI_CATEGORIES) {
    if (effectiveCategories[meta.id] === true) {
      enabledClasses.push(...OPENMAPTILES_CLASSES[meta.id]);
    }
  }
  const hasEnabled = density > 0 && enabledClasses.length > 0;
  const transitEnabled = density > 0 && effectiveCategories.transit === true;
  const colorExpr = buildOpenFreeMapColorExpression(finish);
  const transitColor = finish === "dark" ? "#93c5fd" : "#1d4ed8";

  for (const layer of style.layers) {
    const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
    const isPoiLayer = sourceLayer === "poi" || layer.id.toLowerCase().includes("poi");
    if (!isPoiLayer) {
      continue;
    }

    try {
      if (layer.id === "poi_transit") {
        map.setLayoutProperty(layer.id, "visibility", transitEnabled ? "visible" : "none");
        if (transitEnabled && layer.type === "symbol") {
          map.setLayerZoomRange(layer.id, density === 1 ? 13 : density === 2 ? 12 : 11.5, 24);
          map.setPaintProperty(layer.id, "text-color", transitColor);
          map.setPaintProperty(layer.id, "text-halo-color", haloColor);
          map.setPaintProperty(layer.id, "text-halo-width", 1.5);
        }
        continue;
      }

      if (layer.id === "poi_r1" || layer.id === "poi_r7" || layer.id === "poi_r20") {
        const tierVisible =
          hasEnabled &&
          (layer.id === "poi_r1" ||
            (layer.id === "poi_r7" && density >= 2) ||
            (layer.id === "poi_r20" && density >= 3));
        map.setLayoutProperty(layer.id, "visibility", tierVisible ? "visible" : "none");
        if (!tierVisible) {
          continue;
        }
        const rankClauses: unknown[] =
          layer.id === "poi_r1"
            ? [
                [">=", ["get", "rank"], 1],
                ["<", ["get", "rank"], 7],
              ]
            : layer.id === "poi_r7"
              ? [
                  [">=", ["get", "rank"], 7],
                  ["<", ["get", "rank"], 20],
                ]
              : [[">=", ["get", "rank"], 20]];
        const minZoom =
          layer.id === "poi_r1"
            ? density === 1
              ? 13.5
              : density === 2
                ? 12.5
                : 12
            : layer.id === "poi_r7"
              ? density === 2
                ? 14.5
                : 13.5
              : 15;
        map.setLayerZoomRange(layer.id, minZoom, 24);
        map.setFilter(layer.id, [
          "all",
          ["match", ["geometry-type"], ["MultiPoint", "Point"], true, false],
          ["has", "rank"],
          ...rankClauses,
          ["in", ["get", "class"], ["literal", enabledClasses]],
        ] as unknown as Maplibre.FilterSpecification);
        if (layer.type === "symbol") {
          map.setPaintProperty(layer.id, "text-color", colorExpr);
          map.setPaintProperty(layer.id, "text-halo-color", haloColor);
          map.setPaintProperty(layer.id, "text-halo-width", 1.5);
        }
        continue;
      }

      map.setLayoutProperty(layer.id, "visibility", hasEnabled ? "visible" : "none");
    } catch {
      // Skip non-standard layers.
    }
  }
}

// Applies dynamic category visibility, density zoom thresholds, and Google-style
// color-coded label tints to the live MapLibre style with zero network calls.
export function applyPoiStyleToMap(
  map: Maplibre.Map,
  effectiveCategories: Record<PoiCategoryId, boolean>,
  density: PoiDensity,
  finish: "light" | "dark",
  provider: MapProvider,
): void {
  const style = map.getStyle();
  if (style === undefined || !Array.isArray(style.layers)) {
    return;
  }

  const haloColor = finish === "dark" ? LABEL_HALO_DARK : LABEL_HALO_LIGHT;

  if (provider === "openfreemap") {
    applyOpenFreeMapPoiStyle(map, style, effectiveCategories, density, finish, haloColor);
    return;
  }

  for (const meta of POI_CATEGORIES) {
    const visible = density > 0 && effectiveCategories[meta.id] === true;
    const textColor = finish === "dark" ? meta.darkColor : meta.lightColor;

    for (const layerId of meta.awsLayers) {
      const existing = map.getLayer(layerId);
      if (existing === undefined) {
        continue;
      }

      try {
        map.setLayoutProperty(layerId, "visibility", visible ? "visible" : "none");
        if (!visible || density === 0) {
          continue;
        }

        const rule = awsLayerRuleForDensity(layerId, density);
        if (rule !== null) {
          const maxZoom = rule.maxzoom ?? 24;
          map.setLayerZoomRange(layerId, rule.minzoom, maxZoom);
          if (rule.filter !== undefined) {
            map.setFilter(layerId, rule.filter);
          }
        }

        if (existing.type === "symbol") {
          map.setPaintProperty(layerId, "text-color", textColor);
          map.setPaintProperty(layerId, "text-halo-color", haloColor);
          map.setPaintProperty(layerId, "text-halo-width", 1.5);
        }
      } catch {
        // Ignore individual layer mismatches across style revisions.
      }
    }
  }
}

// Returns all currently present interactive basemap POI layer IDs on the map.
export function interactiveBasemapPoiLayers(map: Maplibre.Map, provider: MapProvider): string[] {
  const style = map.getStyle();
  if (style === undefined || !Array.isArray(style.layers)) {
    return [];
  }
  const layers: string[] = [];
  for (const layer of style.layers) {
    if (layer.type !== "symbol") {
      continue;
    }
    if (provider === "amazon-location") {
      if (AWS_LAYER_TO_CATEGORY.has(layer.id)) {
        layers.push(layer.id);
      }
      continue;
    }
    const sourceLayer = "source-layer" in layer ? layer["source-layer"] : undefined;
    if (sourceLayer === "poi" || layer.id.toLowerCase().includes("poi")) {
      layers.push(layer.id);
    }
  }
  return layers;
}

function humanizeCategory(category: PoiCategoryMeta, props: Record<string, unknown>): string {
  const pds = typeof props.pds_category === "string" ? props.pds_category : "";
  const kind = typeof props.kind === "string" ? props.kind : "";

  if (pds.startsWith("300-3100") || pds.startsWith("300-3200")) {
    return "Museum & Landmark";
  }
  if (pds.startsWith("100-1100")) {
    return "Cafe & Coffee";
  }
  if (pds.startsWith("100-1000")) {
    return "Restaurant";
  }
  if (pds.startsWith("200-2000")) {
    return "Bar & Nightlife";
  }
  if (pds.startsWith("200-2200")) {
    return "Arts & Theater";
  }
  if (pds.startsWith("500-5000")) {
    return "Hotel";
  }
  if (pds === "400-4100-0037") {
    return "Metro Station";
  }
  if (pds === "400-4100-0035") {
    return "Train Station";
  }
  if (kind === "airport") {
    return "Airport";
  }
  if (kind === "park" || kind === "garden" || kind === "national_park") {
    return "Park & Garden";
  }
  return category.label;
}

function categoryForFeature(layerId: string, props: Record<string, unknown>): PoiCategoryMeta {
  const byLayer = AWS_LAYER_TO_CATEGORY.get(layerId);
  if (byLayer !== undefined) {
    return byLayer;
  }
  const cls = String(props.class ?? props.subclass ?? props.kind ?? "").toLowerCase();
  if (cls.includes("museum") || cls.includes("attraction") || cls.includes("monument")) {
    return POI_CATEGORIES[0]!;
  }
  if (
    cls.includes("restaurant") ||
    cls.includes("cafe") ||
    cls.includes("bar") ||
    cls.includes("food")
  ) {
    return POI_CATEGORIES[1]!;
  }
  if (cls.includes("hotel") || cls.includes("hostel") || cls.includes("lodging")) {
    return POI_CATEGORIES[2]!;
  }
  if (cls.includes("park") || cls.includes("garden") || cls.includes("nature")) {
    return POI_CATEGORIES[3]!;
  }
  if (
    cls.includes("station") ||
    cls.includes("rail") ||
    cls.includes("bus") ||
    cls.includes("airport")
  ) {
    return POI_CATEGORIES[4]!;
  }
  if (cls.includes("shop") || cls.includes("mall") || cls.includes("market")) {
    return POI_CATEGORIES[5]!;
  }
  return POI_CATEGORIES[0]!;
}

function readFeatureName(props: Record<string, unknown>): string {
  const candidates = [props["name:en"], props.name, props["name:latin"], props["name:short"]];
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim() !== "") {
      return candidate.trim();
    }
  }
  return "";
}

function normalizeName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function matchExistingPlace(
  trip: Trip,
  name: string,
  coords: LatLon,
): { readonly place: Place; readonly entryId: string | null } | null {
  const needle = normalizeName(name);
  if (needle === "") {
    return null;
  }
  for (const place of trip.places) {
    const placeCoords = validCoordinates(place.lat, place.lon);
    if (placeCoords === null) {
      continue;
    }
    if (haversineMeters(placeCoords, coords) > EXISTING_PLACE_MATCH_METERS) {
      continue;
    }
    const existingName = normalizeName(place.name);
    if (existingName === needle || existingName.includes(needle) || needle.includes(existingName)) {
      const entry = trip.entries.find((item) => item.placeId === place.id);
      return { place, entryId: entry?.id ?? null };
    }
  }
  return null;
}

export interface RenderedFeatureLike {
  readonly layer?: { readonly id?: string };
  readonly sourceLayer?: string;
  readonly properties?: Record<string, unknown> | null;
  readonly geometry?: {
    readonly type?: string;
    readonly coordinates?: unknown;
  } | null;
}

// Extracts the best clickable basemap POI from MapLibre rendered features.
export function extractClickedBasemapPoi(
  features: ReadonlyArray<RenderedFeatureLike>,
  fallbackCoords: LatLon,
  trip: Trip,
  finish: "light" | "dark" = "light",
): ClickedBasemapPoi | null {
  for (const feature of features) {
    const layerId = feature.layer?.id ?? "";
    if (layerId.startsWith("legs-") || layerId.startsWith("detour-") || layerId === "") {
      continue;
    }
    const props = feature.properties;
    if (props === null || props === undefined) {
      continue;
    }
    const name = readFeatureName(props);
    if (name === "") {
      continue;
    }

    let coords = fallbackCoords;
    if (
      feature.geometry?.type === "Point" &&
      Array.isArray(feature.geometry.coordinates) &&
      feature.geometry.coordinates.length >= 2 &&
      typeof feature.geometry.coordinates[0] === "number" &&
      typeof feature.geometry.coordinates[1] === "number"
    ) {
      const parsed = validCoordinates(
        feature.geometry.coordinates[1],
        feature.geometry.coordinates[0],
      );
      if (parsed !== null) {
        coords = parsed;
      }
    }

    const category = categoryForFeature(layerId, props);
    const existing = matchExistingPlace(trip, name, coords);
    return {
      name,
      lat: coords.lat,
      lon: coords.lon,
      categoryId: category.id,
      categoryLabel: humanizeCategory(category, props),
      accentColor: finish === "dark" ? category.darkColor : category.lightColor,
      existingPlaceId: existing?.place.id ?? null,
      existingEntryId: existing?.entryId ?? null,
    };
  }
  return null;
}
