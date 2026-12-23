import type { LatLon, MapProjection, ScreenPoint, WorldPoint } from "../geo.ts";
import {
  WORLD_HEIGHT,
  WORLD_WIDTH,
  buildMapProjection,
  clamp,
  normalizeLon,
} from "../geo.ts";
import type { Trip } from "../types.ts";
import {
  COORD_EPSILON,
  DEFAULT_FIT_VIEWPORT_HEIGHT,
  DEFAULT_FIT_VIEWPORT_WIDTH,
  EARTH_RADIUS_METERS,
  FIT_PADDING_BOTTOM,
  FIT_PADDING_LEFT,
  FIT_PADDING_RIGHT,
  FIT_PADDING_TOP,
  FLIGHT_ARC_BEND,
  FLIGHT_ARC_SEGMENTS,
  FULL_TURN_DEGREES,
  FULL_TURN_RADIANS,
  GOOGLE_DIRECTIONS_URL,
  HALF_WORLD_DEGREES,
  IDEA_NUDGE_EPSILON,
  IDEA_STOP_NUDGE_CLEARANCE_PX,
  IDEA_STOP_NUDGE_RADIUS_PX,
  MAX_HORIZONTAL_FIT_PADDING_RATIO,
  MAX_LATITUDE,
  MAX_VERTICAL_FIT_PADDING_RATIO,
  MOBILE_FIT_BREAKPOINT,
  MOBILE_FIT_PADDING_BOTTOM,
  POPUP_HORIZONTAL_MARGIN,
  POPUP_MAX_WIDTH,
  type MapFitPadding,
  type ScreenOffset,
  type ViewBounds,
} from "./types.ts";

// Cache the latest immutable projection so StreetMap view and mount do not compute it twice per render.
let cachedProjection: {
  trip: Trip;
  scopeId: string;
  showFlights: boolean;
  projection: MapProjection;
} | null = null;

export function getCachedMapProjection(
  trip: Trip,
  scopeId: string,
  showFlights: boolean,
): MapProjection {
  if (
    cachedProjection !== null &&
    cachedProjection.trip === trip &&
    cachedProjection.scopeId === scopeId &&
    cachedProjection.showFlights === showFlights
  ) {
    return cachedProjection.projection;
  }
  const projection = buildMapProjection(trip, {
    scopeId,
    showFlights,
  });
  cachedProjection = { trip, scopeId, showFlights, projection };
  return projection;
}

function deterministicSeedAngle(seed: string): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return ((hash % FULL_TURN_DEGREES) * FULL_TURN_RADIANS) / FULL_TURN_DEGREES;
}

// Deterministically nudges an idea pin away from any stop center within the proximity radius.
export function ideaPinNudge(
  idea: ScreenPoint,
  stops: readonly ScreenPoint[],
  seed: string,
  radiusPx: number = IDEA_STOP_NUDGE_RADIUS_PX,
): ScreenOffset {
  let pushX = 0;
  let pushY = 0;
  for (const stop of stops) {
    const dx = idea.x - stop.x;
    const dy = idea.y - stop.y;
    const distance = Math.hypot(dx, dy);
    if (distance >= radiusPx) {
      continue;
    }
    if (distance < IDEA_NUDGE_EPSILON) {
      const angle = deterministicSeedAngle(seed);
      const nudge = radiusPx + IDEA_STOP_NUDGE_CLEARANCE_PX;
      pushX += Math.cos(angle) * nudge;
      pushY += Math.sin(angle) * nudge;
      continue;
    }
    const nudge = radiusPx + IDEA_STOP_NUDGE_CLEARANCE_PX - distance;
    pushX += (dx / distance) * nudge;
    pushY += (dy / distance) * nudge;
  }
  const magnitude = Math.hypot(pushX, pushY);
  if (magnitude < IDEA_NUDGE_EPSILON) {
    return { x: 0, y: 0 };
  }
  const maxNudge = radiusPx + IDEA_STOP_NUDGE_CLEARANCE_PX;
  if (magnitude <= maxNudge) {
    return { x: pushX, y: pushY };
  }
  return {
    x: (pushX / magnitude) * maxNudge,
    y: (pushY / magnitude) * maxNudge,
  };
}

export function fitPaddingForWidth(
  viewportWidth: number,
  viewportHeight: number = DEFAULT_FIT_VIEWPORT_HEIGHT,
): MapFitPadding {
  const width =
    Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : DEFAULT_FIT_VIEWPORT_WIDTH;
  const height =
    Number.isFinite(viewportHeight) && viewportHeight > 0
      ? viewportHeight
      : DEFAULT_FIT_VIEWPORT_HEIGHT;
  const baseBottom =
    width <= MOBILE_FIT_BREAKPOINT
      ? MOBILE_FIT_PADDING_BOTTOM
      : FIT_PADDING_BOTTOM;
  const baseHorizontalTotal = FIT_PADDING_LEFT + FIT_PADDING_RIGHT;
  const baseVerticalTotal = FIT_PADDING_TOP + baseBottom;
  const maxHorizontalTotal = width * MAX_HORIZONTAL_FIT_PADDING_RATIO;
  const maxVerticalTotal = height * MAX_VERTICAL_FIT_PADDING_RATIO;
  const horizontalScale = Math.min(1, maxHorizontalTotal / baseHorizontalTotal);
  const verticalScale = Math.min(1, maxVerticalTotal / baseVerticalTotal);
  const scalePx = (value: number, scale: number): number =>
    Math.max(0, Math.floor(value * scale));
  return {
    topLeft: [
      scalePx(FIT_PADDING_LEFT, horizontalScale),
      scalePx(FIT_PADDING_TOP, verticalScale),
    ],
    bottomRight: [
      scalePx(FIT_PADDING_RIGHT, horizontalScale),
      scalePx(baseBottom, verticalScale),
    ],
  };
}

// Popup width never exceeds the canvas minus its horizontal breathing room.
export function popupMaxWidthForCanvas(canvasWidth: number): number {
  if (!Number.isFinite(canvasWidth) || canvasWidth <= 0) {
    return POPUP_MAX_WIDTH;
  }
  return Math.max(
    0,
    Math.min(POPUP_MAX_WIDTH, canvasWidth - POPUP_HORIZONTAL_MARGIN),
  );
}

export function arcLatLngs(
  from: [number, number],
  to: [number, number],
  segments: number = FLIGHT_ARC_SEGMENTS,
): [number, number][] {
  const [fromLat, fromLon] = from;
  const [toLat, toLon] = to;
  const dx = toLon - fromLon;
  const dy = toLat - fromLat;
  const distance = Math.hypot(dx, dy);
  if (distance < COORD_EPSILON || segments < 2) {
    return [from, to];
  }

  // Bend the quadratic midpoint perpendicular to the chord; bias poleward slightly.
  const midLat = (fromLat + toLat) / 2;
  const midLon = (fromLon + toLon) / 2;
  let normalX = -dy / distance;
  let normalY = dx / distance;
  if (normalY < 0 && midLat >= 0) {
    normalX = -normalX;
    normalY = -normalY;
  }
  const offset = distance * FLIGHT_ARC_BEND;
  const controlLat = clamp(midLat + normalY * offset, -85, 85);
  const controlLon = midLon + normalX * offset;

  const points: [number, number][] = [];
  for (let index = 0; index <= segments; index += 1) {
    const t = index / segments;
    const inv = 1 - t;
    const lat = inv * inv * fromLat + 2 * inv * t * controlLat + t * t * toLat;
    const lon = inv * inv * fromLon + 2 * inv * t * controlLon + t * t * toLon;
    points.push([clamp(lat, -MAX_LATITUDE, MAX_LATITUDE), lon]);
  }
  return points;
}

export function haversineMeters(a: LatLon, b: LatLon): number {
  const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const dLat = lat2 - lat1;
  const dLon = toRadians(
    ((((b.lon - a.lon + HALF_WORLD_DEGREES) % FULL_TURN_DEGREES) +
      FULL_TURN_DEGREES) %
      FULL_TURN_DEGREES) -
      HALF_WORLD_DEGREES,
  );
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Converts geo.ts world coordinates while preserving unwrapped longitudes across the dateline.
export function worldPointToLatLng(point: WorldPoint): [number, number] {
  return [
    clamp(90 - (point.y / WORLD_HEIGHT) * 180, -MAX_LATITUDE, MAX_LATITUDE),
    (point.x / WORLD_WIDTH) * FULL_TURN_DEGREES - HALF_WORLD_DEGREES,
  ];
}

export function alignLonToReference(lon: number, reference: number): number {
  const delta =
    ((((lon - reference) % FULL_TURN_DEGREES) +
      FULL_TURN_DEGREES +
      HALF_WORLD_DEGREES) %
      FULL_TURN_DEGREES) -
    HALF_WORLD_DEGREES;
  return reference + delta;
}

export function validCoordinates(
  lat: number | null | undefined,
  lon: number | null | undefined,
): LatLon | null {
  if (typeof lat !== "number" || typeof lon !== "number") {
    return null;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < -MAX_LATITUDE || lat > MAX_LATITUDE) {
    return null;
  }
  // Keep already-normalized longitudes exact so strings and links do not pick up rounding noise.
  const normalizedLon =
    lon >= -HALF_WORLD_DEGREES && lon < HALF_WORLD_DEGREES
      ? Object.is(lon, -0)
        ? 0
        : lon
      : normalizeLon(lon);
  return { lat, lon: normalizedLon };
}

function formatCoordinate(value: number): string {
  const fixed = value.toFixed(6);
  const trimmed = fixed.replace(/0+$/, "").replace(/\.$/, "");
  return trimmed === "-0" ? "0" : trimmed;
}

export function directionsUrl(lat: number, lon: number): string {
  const coords = validCoordinates(lat, lon) ?? { lat: 0, lon: 0 };
  return `${GOOGLE_DIRECTIONS_URL}${formatCoordinate(coords.lat)},${formatCoordinate(coords.lon)}`;
}


export function boundsFromLatLons(points: readonly LatLon[]): ViewBounds | null {
  if (points.length === 0) {
    return null;
  }
  let south = Number.POSITIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  let west = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    south = Math.min(south, point.lat);
    north = Math.max(north, point.lat);
    west = Math.min(west, point.lon);
    east = Math.max(east, point.lon);
  }
  if (
    !Number.isFinite(south) ||
    !Number.isFinite(north) ||
    !Number.isFinite(west) ||
    !Number.isFinite(east)
  ) {
    return null;
  }
  return { south, north, west, east };
}

export function boundsToLngLatBounds(
  bounds: ViewBounds,
): [[number, number], [number, number]] {
  return [
    [bounds.west, bounds.south],
    [bounds.east, bounds.north],
  ];
}
