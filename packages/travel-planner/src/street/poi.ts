// Smart POI filtering, Google-Maps-inspired category styling, density controls,
// and clickable basemap POI extraction for Waybook's MapLibre street map.

import type * as Maplibre from "maplibre-gl";
import type { LatLon } from "../geo.ts";
import type { MapProvider } from "../location.ts";
import { kindIconPrimitives, modeIconPrimitives, type IconPrimitive } from "../outline/icons.ts";
import type { Day, Entry, Place, Trip } from "../types.ts";
import { haversineMeters, validCoordinates } from "./camera.ts";

export type PoiCategoryId =
  | "sights"
  | "food"
  | "cafes"
  | "nightlife"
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

export interface AwsLayerConfig {
  readonly visibility: "visible" | "none";
  readonly minzoom?: number;
  readonly maxzoom?: number;
  readonly filter?: Maplibre.FilterSpecification;
  readonly textColor?: string | Maplibre.ExpressionSpecification;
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
    label: "Restaurants & Dining",
    shortLabel: "Dining",
    lightColor: "#c2410c",
    darkColor: "#fdba74",
    awsLayers: ["poi_100_food_drink"],
  },
  {
    id: "cafes",
    label: "Cafes & Coffee",
    shortLabel: "Cafes",
    lightColor: "#92400e",
    darkColor: "#fcd34d",
    awsLayers: ["poi_100_food_drink"],
  },
  {
    id: "nightlife",
    label: "Bars & Nightlife",
    shortLabel: "Bars",
    lightColor: "#be123c",
    darkColor: "#fda4af",
    awsLayers: ["poi_200_going_out_entertainment"],
  },
  {
    id: "stays",
    label: "Stays & Hotels",
    shortLabel: "Stays",
    lightColor: "#0f766e",
    darkColor: "#5eead4",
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

const POI_CATEGORY_BY_ID: Readonly<Record<PoiCategoryId, PoiCategoryMeta>> = Object.fromEntries(
  POI_CATEGORIES.map((category) => [category.id, category]),
) as Record<PoiCategoryId, PoiCategoryMeta>;

// Uniform 16x16 1.5px-stroke monochrome SVG icons matching Waybook's outline icon set.
const POI_ICON_PRIMITIVES: Readonly<Record<PoiCategoryId, readonly IconPrimitive[]>> = {
  // Classical landmark facade
  sights: [
    { tag: "path", attrs: { d: "M2 6.2L8 2.4l6 3.8H2z" } },
    { tag: "path", attrs: { d: "M3.8 6.2v5.4M8 6.2v5.4M12.2 6.2v5.4" } },
    { tag: "path", attrs: { d: "M2 13h12" } },
  ],
  // Fork & knife (shared with outline meal icon)
  food: kindIconPrimitives("meal"),
  // Coffee cup with handle & saucer
  cafes: [
    {
      tag: "path",
      attrs: { d: "M3 5.5h7.6v4.1a3.2 3.2 0 0 1-3.2 3.2H6.2A3.2 3.2 0 0 1 3 9.6V5.5z" },
    },
    { tag: "path", attrs: { d: "M10.6 6.4h1.3a1.7 1.7 0 0 1 0 3.4h-1.3" } },
    { tag: "path", attrs: { d: "M2.4 13.6h9.6" } },
    { tag: "path", attrs: { d: "M5.5 2.4v1.4M8.1 2.4v1.4" } },
  ],
  // Cocktail glass
  nightlife: [
    { tag: "path", attrs: { d: "M2.8 3.2h10.4L8 8.7 2.8 3.2z" } },
    { tag: "path", attrs: { d: "M8 8.7v4.6M5.2 13.3h5.6" } },
    { tag: "path", attrs: { d: "M4.8 5.4h6.4" } },
  ],
  // Bed (shared with outline stay icon)
  stays: kindIconPrimitives("stay"),
  // Simple tree
  parks: [
    { tag: "path", attrs: { d: "M8 2.2L4.2 7.2h2.2L3.4 11h9.2l-3-3.8h2.2L8 2.2z" } },
    { tag: "path", attrs: { d: "M8 11v2.8" } },
  ],
  // Train (shared with outline train icon)
  transit: modeIconPrimitives("train"),
  // Shopping bag
  shops: [
    { tag: "path", attrs: { d: "M3.2 5.4h9.6l-.8 8H4l-.8-8z" } },
    { tag: "path", attrs: { d: "M5.6 5.4V4.2a2.4 2.4 0 0 1 4.8 0v1.2" } },
  ],
  // Essentials cross inside rounded square
  essentials: [
    { tag: "rect", attrs: { x: "2.4", y: "2.4", width: "11.2", height: "11.2", rx: "2.6" } },
    { tag: "path", attrs: { d: "M8 5.2v5.6M5.2 8h5.6" } },
  ],
};

export function poiCategoryIconPrimitives(id: PoiCategoryId): readonly IconPrimitive[] {
  return POI_ICON_PRIMITIVES[id];
}

export const POI_DENSITY_LABELS: Readonly<Record<PoiDensity, string>> = {
  0: "Off",
  1: "Top",
  2: "Normal",
  3: "All",
};

const ALL_AWS_LAYERS = new Set<string>();
const AWS_SHARED_LAYERS = new Set(["poi_100_food_drink", "poi_200_going_out_entertainment"]);
const AWS_SINGLE_LAYER_TO_CATEGORY = new Map<string, PoiCategoryMeta>();
for (const category of POI_CATEGORIES) {
  for (const layerId of category.awsLayers) {
    ALL_AWS_LAYERS.add(layerId);
    if (!AWS_SHARED_LAYERS.has(layerId)) {
      AWS_SINGLE_LAYER_TO_CATEGORY.set(layerId, category);
    }
  }
}

export function allPoiCategories(enabled: boolean): Record<PoiCategoryId, boolean> {
  return {
    sights: enabled,
    food: enabled,
    cafes: enabled,
    nightlife: enabled,
    stays: enabled,
    parks: enabled,
    transit: enabled,
    shops: enabled,
    essentials: enabled,
  };
}

export function defaultPoiPreferences(): PoiPreferences {
  return {
    mode: "smart",
    density: 2,
    categories: {
      sights: true,
      food: true,
      cafes: true,
      nightlife: false,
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
    const hasLegacyFood = typeof rawCats.food === "boolean";
    const legacyFood = rawCats.food === true;

    for (const meta of POI_CATEGORIES) {
      if (typeof rawCats[meta.id] === "boolean") {
        categories[meta.id] = rawCats[meta.id] as boolean;
      } else if (hasLegacyFood && (meta.id === "cafes" || meta.id === "nightlife")) {
        // Migrate legacy combined `food` toggle so previously visible cafes and
        // bars do not suddenly vanish (or re-appear when `food` was turned off).
        categories[meta.id] = legacyFood;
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
  const wantsCafes = wantsFood;
  const wantsTransit = true;
  const wantsShops = selected?.kind === "visit" && isNormalDay(focusedDay);

  const reasons: string[] = [];
  if (selected?.kind === "leg") {
    reasons.push("Highlighting transit stations for selected leg");
  } else if (selected?.kind === "stay") {
    reasons.push("Showing hotels near selected stay");
  } else if (selected?.kind === "meal") {
    reasons.push("Showing dining & cafes for selected meal");
  } else if (isNormalDay(focusedDay)) {
    if (!hasStay && !hasMeal) {
      reasons.push("Auto: stays, dining & cafes for open day");
    } else if (!hasStay) {
      reasons.push("Auto: stays (none booked on day)");
    } else if (!hasMeal) {
      reasons.push("Auto: dining & cafes for day");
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
      cafes: wantsCafes,
      nightlife: false,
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

const AWS_CAFE_PDS_FILTER: unknown[] = ["in", "100-1100", ["get", "pds_category"]];
const AWS_DINING_PDS_FILTER: unknown[] = [
  "all",
  ["in", "100-1", ["get", "pds_category"]],
  ["!", AWS_CAFE_PDS_FILTER],
];
const AWS_NIGHTLIFE_PDS_FILTER: unknown[] = ["in", "200-2000", ["get", "pds_category"]];
const AWS_SIGHTS_CINEMA_THEATER_FILTER: unknown[] = [
  "any",
  ["in", "200-2100", ["get", "pds_category"]],
  ["in", "200-2200", ["get", "pds_category"]],
];
const AWS_SIGHTS_ALL_NON_NIGHTLIFE_FILTER: unknown[] = [
  "all",
  ["in", "200-2", ["get", "pds_category"]],
  ["!", AWS_NIGHTLIFE_PDS_FILTER],
];

// Per-layer zoom & filter tuning matching AWS Maps v2 `vector.basemap` schema.
// Shared layers (`poi_100_food_drink`, `poi_200_going_out_entertainment`) are
// split cleanly so Dining, Cafes, Sights, and Bars & Nightlife toggle and tint
// independently with zero overlap.
function resolveAwsFoodDrinkConfig(
  effectiveCategories: Record<PoiCategoryId, boolean>,
  density: Exclude<PoiDensity, 0>,
  finish: "light" | "dark",
): AwsLayerConfig {
  const showFood = effectiveCategories.food === true;
  const showCafes = effectiveCategories.cafes === true;
  if (!showFood && !showCafes) {
    return { visibility: "none" };
  }

  const foodColor =
    finish === "dark" ? POI_CATEGORY_BY_ID.food.darkColor : POI_CATEGORY_BY_ID.food.lightColor;
  const cafeColor =
    finish === "dark" ? POI_CATEGORY_BY_ID.cafes.darkColor : POI_CATEGORY_BY_ID.cafes.lightColor;

  const foodMinZoom = density === 1 ? 16.9 : density === 2 ? 14.5 : 13.5;
  const cafeMinZoom = density === 1 ? 16 : density === 2 ? 14.2 : 13.2;

  const foodFilter: unknown[] =
    density === 1
      ? ["step", ["zoom"], false, 17.5, AWS_DINING_PDS_FILTER]
      : density === 2
        ? ["step", ["zoom"], false, 15, AWS_DINING_PDS_FILTER]
        : AWS_DINING_PDS_FILTER;

  const cafeFilter: unknown[] =
    density === 1
      ? ["step", ["zoom"], false, 16, AWS_CAFE_PDS_FILTER]
      : density === 2
        ? ["step", ["zoom"], false, 14.2, AWS_CAFE_PDS_FILTER]
        : AWS_CAFE_PDS_FILTER;

  if (showFood && showCafes) {
    return {
      visibility: "visible",
      minzoom: Math.min(foodMinZoom, cafeMinZoom),
      maxzoom: 24,
      filter: ["any", foodFilter, cafeFilter] as unknown as Maplibre.FilterSpecification,
      textColor: [
        "case",
        AWS_CAFE_PDS_FILTER,
        cafeColor,
        foodColor,
      ] as unknown as Maplibre.ExpressionSpecification,
    };
  }

  if (showCafes) {
    return {
      visibility: "visible",
      minzoom: cafeMinZoom,
      maxzoom: 24,
      filter: cafeFilter as unknown as Maplibre.FilterSpecification,
      textColor: cafeColor,
    };
  }

  return {
    visibility: "visible",
    minzoom: foodMinZoom,
    maxzoom: 24,
    filter: foodFilter as unknown as Maplibre.FilterSpecification,
    textColor: foodColor,
  };
}

function resolveAwsEntertainmentConfig(
  effectiveCategories: Record<PoiCategoryId, boolean>,
  density: Exclude<PoiDensity, 0>,
  finish: "light" | "dark",
): AwsLayerConfig {
  const showSights = effectiveCategories.sights === true;
  const showNightlife = effectiveCategories.nightlife === true;
  if (!showSights && !showNightlife) {
    return { visibility: "none" };
  }

  const sightsColor =
    finish === "dark" ? POI_CATEGORY_BY_ID.sights.darkColor : POI_CATEGORY_BY_ID.sights.lightColor;
  const nightlifeColor =
    finish === "dark"
      ? POI_CATEGORY_BY_ID.nightlife.darkColor
      : POI_CATEGORY_BY_ID.nightlife.lightColor;

  const sightsMinZoom = density === 1 ? 13.5 : density === 2 ? 12.5 : 12;
  const nightlifeMinZoom = density === 1 ? 16 : density === 2 ? 14.2 : 13.2;

  const sightsFilter: unknown[] =
    density === 1
      ? ["all", ["has", "has_national_importance"], AWS_SIGHTS_CINEMA_THEATER_FILTER]
      : density === 2
        ? [
            "step",
            ["zoom"],
            ["all", ["has", "has_national_importance"], AWS_SIGHTS_CINEMA_THEATER_FILTER],
            14.5,
            AWS_SIGHTS_CINEMA_THEATER_FILTER,
            16,
            AWS_SIGHTS_ALL_NON_NIGHTLIFE_FILTER,
          ]
        : [
            "step",
            ["zoom"],
            ["all", ["has", "has_national_importance"], AWS_SIGHTS_CINEMA_THEATER_FILTER],
            13.5,
            AWS_SIGHTS_ALL_NON_NIGHTLIFE_FILTER,
          ];

  const nightlifeFilter: unknown[] =
    density === 1
      ? ["step", ["zoom"], false, 16, AWS_NIGHTLIFE_PDS_FILTER]
      : density === 2
        ? ["step", ["zoom"], false, 14.2, AWS_NIGHTLIFE_PDS_FILTER]
        : AWS_NIGHTLIFE_PDS_FILTER;

  if (showSights && showNightlife) {
    return {
      visibility: "visible",
      minzoom: Math.min(sightsMinZoom, nightlifeMinZoom),
      maxzoom: 24,
      filter: ["any", sightsFilter, nightlifeFilter] as unknown as Maplibre.FilterSpecification,
      textColor: [
        "case",
        AWS_NIGHTLIFE_PDS_FILTER,
        nightlifeColor,
        sightsColor,
      ] as unknown as Maplibre.ExpressionSpecification,
    };
  }

  if (showNightlife) {
    return {
      visibility: "visible",
      minzoom: nightlifeMinZoom,
      maxzoom: 24,
      filter: nightlifeFilter as unknown as Maplibre.FilterSpecification,
      textColor: nightlifeColor,
    };
  }

  return {
    visibility: "visible",
    minzoom: sightsMinZoom,
    maxzoom: 24,
    filter: sightsFilter as unknown as Maplibre.FilterSpecification,
    textColor: sightsColor,
  };
}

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

export function resolveAwsLayerConfig(
  layerId: string,
  effectiveCategories: Record<PoiCategoryId, boolean>,
  density: PoiDensity,
  finish: "light" | "dark",
): AwsLayerConfig | null {
  if (!ALL_AWS_LAYERS.has(layerId)) {
    return null;
  }
  if (density === 0) {
    return { visibility: "none" };
  }
  if (layerId === "poi_100_food_drink") {
    return resolveAwsFoodDrinkConfig(effectiveCategories, density, finish);
  }
  if (layerId === "poi_200_going_out_entertainment") {
    return resolveAwsEntertainmentConfig(effectiveCategories, density, finish);
  }
  const category = AWS_SINGLE_LAYER_TO_CATEGORY.get(layerId);
  if (category === undefined) {
    return null;
  }
  if (effectiveCategories[category.id] !== true) {
    return { visibility: "none" };
  }
  const rule = awsLayerRuleForDensity(layerId, density);
  return {
    visibility: "visible",
    minzoom: rule?.minzoom,
    maxzoom: rule !== null ? (rule.maxzoom ?? 24) : undefined,
    filter: rule?.filter,
    textColor: finish === "dark" ? category.darkColor : category.lightColor,
  };
}

// Broad OpenMapTiles `class` buckets (strictly disjoint across all categories).
export const OPENMAPTILES_CLASSES: Readonly<Record<PoiCategoryId, readonly string[]>> = {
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
  food: ["restaurant", "fast_food", "food_court", "ice_cream", "bakery", "deli"],
  cafes: ["cafe", "coffee", "coffee_shop", "tea"],
  // In OpenMapTiles, `bar` groups bar + nightclub and `beer` groups pub + biergarten.
  nightlife: [
    "bar",
    "beer",
    "pub",
    "biergarten",
    "nightclub",
    "winery",
    "brewery",
    "wine_bar",
    "cocktail_bar",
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

// Granular OpenMapTiles `subclass` overrides that take precedence over broader `class`
// values (for example `class: "shop", subclass: "bakery"` -> Dining, and
// `class: "beer", subclass: "pub"` -> Bars & Nightlife). Strictly disjoint.
export const OPENMAPTILES_SUBCLASS_OVERRIDES: Readonly<
  Partial<Record<PoiCategoryId, readonly string[]>>
> = {
  cafes: ["cafe", "coffee", "coffee_shop", "tea", "tea_house", "espresso_bar", "roastery"],
  nightlife: [
    "bar",
    "pub",
    "biergarten",
    "nightclub",
    "wine_bar",
    "cocktail_bar",
    "brewery",
    "winery",
    "music_venue",
    "live_music",
    "taproom",
    "karaoke_box",
    "lounge",
  ],
  food: [
    "restaurant",
    "fast_food",
    "food_court",
    "ice_cream",
    "bakery",
    "pastry",
    "deli",
    "delicatessen",
    "confectionery",
    "bistro",
    "diner",
  ],
};

const OPENMAPTILES_ALL_SUBCLASS_OVERRIDES: readonly string[] = Object.values(
  OPENMAPTILES_SUBCLASS_OVERRIDES,
).flat();

const OPENMAPTILES_SUBCLASS_TO_CATEGORY = new Map<string, PoiCategoryMeta>();
for (const meta of POI_CATEGORIES) {
  for (const subclass of OPENMAPTILES_SUBCLASS_OVERRIDES[meta.id] ?? []) {
    OPENMAPTILES_SUBCLASS_TO_CATEGORY.set(subclass, meta);
  }
}

const OPENMAPTILES_CLASS_TO_CATEGORY = new Map<string, PoiCategoryMeta>();
for (const meta of POI_CATEGORIES) {
  for (const cls of OPENMAPTILES_CLASSES[meta.id]) {
    OPENMAPTILES_CLASS_TO_CATEGORY.set(cls, meta);
  }
}

export function buildOpenFreeMapCategoryMatchExpression(
  effectiveCategories: Record<PoiCategoryId, boolean>,
): Maplibre.ExpressionSpecification {
  const enabledSubclasses: string[] = [];
  const enabledClasses: string[] = [];
  for (const meta of POI_CATEGORIES) {
    if (effectiveCategories[meta.id] === true) {
      enabledSubclasses.push(...(OPENMAPTILES_SUBCLASS_OVERRIDES[meta.id] ?? []));
      enabledClasses.push(...OPENMAPTILES_CLASSES[meta.id]);
    }
  }
  if (enabledSubclasses.length === 0 && enabledClasses.length === 0) {
    return false as unknown as Maplibre.ExpressionSpecification;
  }

  const classMatch: unknown[] = [
    "all",
    ["!", ["in", ["get", "subclass"], ["literal", OPENMAPTILES_ALL_SUBCLASS_OVERRIDES]]],
    ["in", ["get", "class"], ["literal", enabledClasses]],
  ];

  if (enabledSubclasses.length === 0) {
    return classMatch as unknown as Maplibre.ExpressionSpecification;
  }

  return [
    "any",
    ["in", ["get", "subclass"], ["literal", enabledSubclasses]],
    classMatch,
  ] as unknown as Maplibre.ExpressionSpecification;
}

export function buildOpenFreeMapColorExpression(
  finish: "light" | "dark",
): Maplibre.ExpressionSpecification {
  const classBranches: Array<string | string[]> = [];
  for (const meta of POI_CATEGORIES) {
    classBranches.push([...OPENMAPTILES_CLASSES[meta.id]]);
    classBranches.push(finish === "dark" ? meta.darkColor : meta.lightColor);
  }
  const fallbackColor = finish === "dark" ? "#cbd5e1" : "#475569";
  const classMatch = ["match", ["get", "class"], ...classBranches, fallbackColor];

  const subclassBranches: Array<string | string[]> = [];
  for (const meta of POI_CATEGORIES) {
    const overrides = OPENMAPTILES_SUBCLASS_OVERRIDES[meta.id];
    if (overrides !== undefined && overrides.length > 0) {
      subclassBranches.push([...overrides]);
      subclassBranches.push(finish === "dark" ? meta.darkColor : meta.lightColor);
    }
  }

  return [
    "match",
    ["get", "subclass"],
    ...subclassBranches,
    classMatch,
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
  const hasEnabled = density > 0 && POI_CATEGORIES.some((meta) => effectiveCategories[meta.id]);
  const transitEnabled = density > 0 && effectiveCategories.transit === true;
  const colorExpr = buildOpenFreeMapColorExpression(finish);
  const categoryFilter = buildOpenFreeMapCategoryMatchExpression(effectiveCategories);
  const transitColor =
    finish === "dark"
      ? POI_CATEGORY_BY_ID.transit.darkColor
      : POI_CATEGORY_BY_ID.transit.lightColor;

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
          categoryFilter,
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

  for (const layerId of ALL_AWS_LAYERS) {
    const existing = map.getLayer(layerId);
    if (existing === undefined) {
      continue;
    }
    const config = resolveAwsLayerConfig(layerId, effectiveCategories, density, finish);
    if (config === null) {
      continue;
    }

    try {
      map.setLayoutProperty(layerId, "visibility", config.visibility);
      if (config.visibility !== "visible") {
        continue;
      }

      if (config.minzoom !== undefined) {
        map.setLayerZoomRange(layerId, config.minzoom, config.maxzoom ?? 24);
      }
      if (config.filter !== undefined) {
        map.setFilter(layerId, config.filter);
      }
      if (existing.type === "symbol" && config.textColor !== undefined) {
        map.setPaintProperty(layerId, "text-color", config.textColor);
        map.setPaintProperty(layerId, "text-halo-color", haloColor);
        map.setPaintProperty(layerId, "text-halo-width", 1.5);
      }
    } catch {
      // Ignore individual layer mismatches across style revisions.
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
      if (ALL_AWS_LAYERS.has(layer.id)) {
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

function readToken(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function humanizeCategory(category: PoiCategoryMeta, props: Record<string, unknown>): string {
  const pds = typeof props.pds_category === "string" ? props.pds_category : "";
  const subclass = readToken(props.subclass);
  const cls = readToken(props.class);
  const kind = readToken(props.kind);
  const token = subclass || cls || kind;

  if (pds.startsWith("300-3100") || pds.startsWith("300-3200")) {
    return "Museum & Landmark";
  }
  if (pds === "100-1100-0331" || token === "tea_house" || token === "tea") {
    return "Tea House";
  }
  if (pds.startsWith("100-1100") || category.id === "cafes") {
    return "Cafe";
  }
  if (pds === "100-1000-0009" || token === "fast_food") {
    return "Fast Food";
  }
  if (token === "food_court") {
    return "Food Court";
  }
  if (token === "bakery" || token === "pastry") {
    return "Bakery";
  }
  if (token === "ice_cream") {
    return "Ice Cream";
  }
  if (token === "deli" || token === "delicatessen") {
    return "Deli";
  }
  if (pds.startsWith("100-1000") || token === "restaurant") {
    return "Restaurant";
  }
  if (pds === "200-2000-0011" || token === "bar" || token === "pub" || token === "taproom") {
    return "Bar / Pub";
  }
  if (token === "biergarten") {
    return "Biergarten";
  }
  if (token === "brewery") {
    return "Brewery";
  }
  if (token === "wine_bar" || token === "winery") {
    return "Wine Bar";
  }
  if (token === "cocktail_bar" || token === "lounge") {
    return "Cocktail Lounge";
  }
  if (pds === "200-2000-0015" || token === "live_music" || token === "music_venue") {
    return "Live Music";
  }
  if (pds === "200-2000-0012" || pds.startsWith("200-2000") || token === "nightclub") {
    return "Nightlife";
  }
  if (pds.startsWith("200-2200") || token === "theatre" || token === "arts_centre") {
    return "Arts & Theater";
  }
  if (pds.startsWith("200-2100") || token === "cinema") {
    return "Cinema";
  }
  if (pds.startsWith("500-5000") || token === "hotel") {
    return "Hotel";
  }
  if (pds === "400-4100-0037") {
    return "Metro Station";
  }
  if (pds === "400-4100-0035") {
    return "Train Station";
  }
  if (kind === "airport" || cls === "airport") {
    return "Airport";
  }
  if (kind === "park" || kind === "garden" || kind === "national_park") {
    return "Park & Garden";
  }
  return category.label;
}

function categoryForFeature(layerId: string, props: Record<string, unknown>): PoiCategoryMeta {
  // Check exact HERE PDS category prefixes first so shared AWS layers split cleanly.
  const pds = typeof props.pds_category === "string" ? props.pds_category : "";
  if (pds.startsWith("100-1100")) {
    return POI_CATEGORY_BY_ID.cafes;
  }
  if (pds.startsWith("100-")) {
    return POI_CATEGORY_BY_ID.food;
  }
  if (pds.startsWith("200-2000")) {
    return POI_CATEGORY_BY_ID.nightlife;
  }
  if (pds.startsWith("200-") || pds.startsWith("300-")) {
    return POI_CATEGORY_BY_ID.sights;
  }
  if (pds.startsWith("500-")) {
    return POI_CATEGORY_BY_ID.stays;
  }
  if (pds.startsWith("550-")) {
    return POI_CATEGORY_BY_ID.parks;
  }
  if (pds.startsWith("400-")) {
    return POI_CATEGORY_BY_ID.transit;
  }
  if (pds.startsWith("600-")) {
    return POI_CATEGORY_BY_ID.shops;
  }
  if (pds.startsWith("700-") || pds.startsWith("800-") || pds.startsWith("900-")) {
    return POI_CATEGORY_BY_ID.essentials;
  }

  const byLayer = AWS_SINGLE_LAYER_TO_CATEGORY.get(layerId);
  if (byLayer !== undefined) {
    return byLayer;
  }

  // Exact OpenMapTiles subclass override -> class -> kind token lookup
  // (avoids substring false positives such as "barber" matching "bar").
  const subclass = readToken(props.subclass);
  const bySubclass = OPENMAPTILES_SUBCLASS_TO_CATEGORY.get(subclass);
  if (bySubclass !== undefined) {
    return bySubclass;
  }

  const cls = readToken(props.class);
  const byClass = OPENMAPTILES_CLASS_TO_CATEGORY.get(cls);
  if (byClass !== undefined) {
    return byClass;
  }

  const kind = readToken(props.kind);
  const byKindOverride = OPENMAPTILES_SUBCLASS_TO_CATEGORY.get(kind);
  if (byKindOverride !== undefined) {
    return byKindOverride;
  }
  const byKind = OPENMAPTILES_CLASS_TO_CATEGORY.get(kind);
  if (byKind !== undefined) {
    return byKind;
  }

  if (layerId === "poi_100_food_drink") {
    return POI_CATEGORY_BY_ID.food;
  }
  if (layerId === "poi_transit") {
    return POI_CATEGORY_BY_ID.transit;
  }
  return POI_CATEGORY_BY_ID.sights;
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
