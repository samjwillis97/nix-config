import type { Mode } from "./types.ts";
import type { LatLon } from "./geo.ts";

const EARTH_RADIUS_KM = 6371;
const MINUTES_PER_HOUR = 60;
const METERS_PER_KM = 1000;
const METER_DISPLAY_LIMIT_KM = 1;
const DECIMAL_DISTANCE_LIMIT_KM = 100;
const DECIMAL_DISTANCE_FACTOR = 10;
const FLIGHT_BOARDING_BUFFER_MIN = 60;

const WALK_SPEED_KMH = 5;
const CYCLE_SPEED_KMH = 15;
const BUS_SPEED_KMH = 45;
const DRIVE_SPEED_KMH = 60;
const FERRY_SPEED_KMH = 30;
const TRAIN_SPEED_KMH = 90;
const FLIGHT_SPEED_KMH = 750;
const OTHER_SPEED_KMH = 50;

const GOOGLE_MAPS_PLACE_BASE = "https://www.google.com/maps/search/?api=1";
const GOOGLE_MAPS_DIRECTIONS_BASE = "https://www.google.com/maps/dir/?api=1";
const APPLE_MAPS_BASE = "https://maps.apple.com/";

const MODE_EMOJI: Record<Mode, string> = {
  walk: "🚶",
  cycle: "🚲",
  drive: "🚗",
  train: "🚆",
  flight: "✈️",
  ferry: "⛴️",
  bus: "🚌",
  other: "🧭",
};

const MODE_LABEL: Record<Mode, string> = {
  walk: "Walk",
  cycle: "Cycle",
  drive: "Drive",
  train: "Train",
  flight: "Flight",
  ferry: "Ferry",
  bus: "Bus",
  other: "Other",
};

// Line colors and dash patterns shared by both the world map and the street map.
const LEG_COLOR: Record<Mode, string> = {
  walk: "#1f7a5c",
  cycle: "#0f766e",
  drive: "#334155",
  train: "#2456a6",
  bus: "#b45309",
  ferry: "#0369a1",
  flight: "#6d4996",
  other: "#52525b",
};

const LEG_DASH: Record<Mode, string | undefined> = {
  walk: "2 6",
  cycle: "6 5",
  drive: undefined,
  train: "10 4 2 4",
  bus: "8 5",
  ferry: "12 7",
  flight: "4 7",
  other: "6 6",
};

export const AREA_PALETTE: readonly string[] = [
  "#0d9488",
  "#d97706",
  "#e11d48",
  "#4f46e5",
  "#15803d",
  "#7c3aed",
  "#0284c7",
  "#c2410c",
];

export const DAY_PALETTE: readonly string[] = [
  "#2563eb",
  "#dc2626",
  "#059669",
  "#d97706",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#65a30d",
];

const ENTRY_KIND_EMOJI: Record<string, string> = {
  visit: "📍",
  meal: "🍽️",
  stay: "🏨",
  note: "📝",
  group: "🔀",
};

const DEFAULT_ENTRY_EMOJI = "📍";

type TravelKind = "walk" | "cycle" | "drive" | "transit" | null;

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function travelKind(mode: Mode): TravelKind {
  switch (mode) {
    case "walk": {
      return "walk";
    }
    case "cycle": {
      return "cycle";
    }
    case "drive": {
      return "drive";
    }
    case "bus":
    case "train":
    case "ferry": {
      return "transit";
    }
    case "flight":
    case "other": {
      return null;
    }
  }
}

function speedKmh(mode: Mode): number {
  switch (mode) {
    case "walk": {
      return WALK_SPEED_KMH;
    }
    case "cycle": {
      return CYCLE_SPEED_KMH;
    }
    case "bus": {
      return BUS_SPEED_KMH;
    }
    case "drive": {
      return DRIVE_SPEED_KMH;
    }
    case "ferry": {
      return FERRY_SPEED_KMH;
    }
    case "train": {
      return TRAIN_SPEED_KMH;
    }
    case "flight": {
      return FLIGHT_SPEED_KMH;
    }
    case "other": {
      return OTHER_SPEED_KMH;
    }
  }
}

function formatCoordinate(value: number): string {
  const fixed = value.toFixed(6);
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

function coordinatePair(point: LatLon): string {
  return `${formatCoordinate(point.lat)},${formatCoordinate(point.lon)}`;
}

// Great-circle distance in kilometers between two coordinates.
export function distanceKm(from: LatLon, to: LatLon): number {
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const deltaLat = toRadians(to.lat - from.lat);
  const deltaLon = toRadians(to.lon - from.lon);
  const sinLat = Math.sin(deltaLat / 2);
  const sinLon = Math.sin(deltaLon / 2);
  const haversine =
    sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  const clamped = clampUnit(haversine);
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(clamped)));
}

function clampUnit(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

// Rough travel time from a straight-line distance and average mode speed.
export function estimateLegMinutes(distanceKm: number, mode: Mode): number {
  const safeDistance = Number.isFinite(distanceKm)
    ? Math.max(0, distanceKm)
    : 0;
  const minutes = (safeDistance / speedKmh(mode)) * MINUTES_PER_HOUR;
  if (mode === "flight") {
    return minutes + FLIGHT_BOARDING_BUFFER_MIN;
  }
  return minutes;
}

// Short human-readable distance with meters below a kilometer and one decimal below 100 km.
export function formatDistance(km: number): string {
  if (!Number.isFinite(km) || km <= 0) {
    return "0 m";
  }
  if (km < METER_DISPLAY_LIMIT_KM) {
    const meters = Math.round(km * METERS_PER_KM);
    if (meters < METERS_PER_KM) {
      return `${meters} m`;
    }
  }
  if (km < DECIMAL_DISTANCE_LIMIT_KM) {
    const rounded =
      Math.round(km * DECIMAL_DISTANCE_FACTOR) / DECIMAL_DISTANCE_FACTOR;
    const text = rounded.toFixed(1).replace(/\.0$/, "");
    return `${text} km`;
  }
  return `${Math.round(km)} km`;
}

// Compact duration such as "25 min", "1h 20m" or "2h".
export function formatDurationMin(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) {
    return "0 min";
  }
  const total = Math.round(minutes);
  if (total < MINUTES_PER_HOUR) {
    return `${total} min`;
  }
  const hours = Math.floor(total / MINUTES_PER_HOUR);
  const remainder = total % MINUTES_PER_HOUR;
  if (remainder === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${remainder}m`;
}

// Google Maps search link anchored at the exact coordinate and optional label.
export function googlePlaceUrl(
  lat: number,
  lon: number,
  label?: string,
): string {
  const coords = `${formatCoordinate(lat)},${formatCoordinate(lon)}`;
  const trimmedLabel = label?.trim() ?? "";
  const query = trimmedLabel === "" ? coords : `${trimmedLabel} ${coords}`;
  return `${GOOGLE_MAPS_PLACE_BASE}&query=${encodeURIComponent(query)}`;
}

// Apple Maps pin link anchored at the exact coordinate and optional label.
export function applePlaceUrl(
  lat: number,
  lon: number,
  label?: string,
): string {
  const coords = `${formatCoordinate(lat)},${formatCoordinate(lon)}`;
  const trimmedLabel = label?.trim() ?? "";
  const base = `${APPLE_MAPS_BASE}?ll=${coords}`;
  if (trimmedLabel === "") {
    return base;
  }
  return `${base}&q=${encodeURIComponent(trimmedLabel)}`;
}

// Google Maps directions between two coordinates with the closest available travel mode.
export function googleLegUrl(from: LatLon, to: LatLon, mode: Mode): string {
  const base = `${GOOGLE_MAPS_DIRECTIONS_BASE}&origin=${coordinatePair(from)}&destination=${coordinatePair(to)}`;
  const kind = travelKind(mode);
  if (kind === null) {
    return base;
  }
  switch (kind) {
    case "walk": {
      return `${base}&travelmode=walking`;
    }
    case "cycle": {
      return `${base}&travelmode=bicycling`;
    }
    case "drive": {
      return `${base}&travelmode=driving`;
    }
    case "transit": {
      return `${base}&travelmode=transit`;
    }
  }
}

// Apple Maps directions between two coordinates with walking, driving or transit flags.
// Apple's URL scheme has no cycling dirflg, so cycle falls back to the plain route form.
export function appleLegUrl(from: LatLon, to: LatLon, mode: Mode): string {
  const base = `${APPLE_MAPS_BASE}?saddr=${coordinatePair(from)}&daddr=${coordinatePair(to)}`;
  const kind = travelKind(mode);
  if (kind === "walk") {
    return `${base}&dirflg=w`;
  }
  if (kind === "drive") {
    return `${base}&dirflg=d`;
  }
  if (kind === "transit") {
    return `${base}&dirflg=r`;
  }
  return base;
}

export function modeEmoji(mode: Mode): string {
  return MODE_EMOJI[mode];
}

export function modeLabel(mode: Mode): string {
  return MODE_LABEL[mode];
}

export function legColor(mode: Mode): string {
  return LEG_COLOR[mode];
}

// Drive legs stay solid, so the dash pattern is undefined; every other mode draws dashes.
export function legDash(mode: Mode): string | undefined {
  return LEG_DASH[mode];
}

// Pin glyph for an entry kind; travel legs reuse the emoji for their transport mode.
export function entryEmoji(kind: string, mode?: Mode): string {
  if (kind === "leg") {
    return modeEmoji(mode ?? "other");
  }
  return ENTRY_KIND_EMOJI[kind] ?? DEFAULT_ENTRY_EMOJI;
}
