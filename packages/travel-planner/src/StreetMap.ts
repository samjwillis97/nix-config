import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type * as Maplibre from "maplibre-gl";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import type { Mode, Trip } from "./types.ts";
import { TripData } from "./ui.ts";
import { bindPinMenu } from "./pinMenu.ts";
import type {
  LatLon,
  MapCameraState,
  MapStop,
  ProjectedLeg,
  ProjectedPin,
  ProjectedPinRole,
  ScreenPoint,
  WorldPoint,
} from "./geo.ts";
import {
  WORLD_HEIGHT,
  WORLD_WIDTH,
  buildMapProjection,
  clamp,
  normalizeLon,
  shouldFitMapCamera,
} from "./geo.ts";
import {
  AREA_PALETTE,
  DAY_PALETTE,
  appleLegUrl,
  applePlaceUrl,
  distanceKm,
  entryEmoji,
  estimateLegMinutes,
  formatDistance,
  formatDurationMin,
  googleLegUrl,
  legColor,
  legDash,
  modeEmoji,
  modeLabel,
} from "./mapsLinks.ts";

const LIGHT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
const DARK_STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
const OPENFREEMAP_URL = "https://openfreemap.org/";
const OPENMAPTILES_URL = "https://openmaptiles.org/";
const GOOGLE_DIRECTIONS_URL =
  "https://www.google.com/maps/dir/?api=1&destination=";
const EARTH_RADIUS_METERS = 6_371_000;
const HALF_WORLD_DEGREES = 180;
const FULL_TURN_DEGREES = 360;
const MAX_LATITUDE = 90;
// MapLibre center is [longitude, latitude] to match the world projection origin.
const DEFAULT_CENTER: [number, number] = [0, 20];
const DEFAULT_ZOOM = 2;
const MAP_MIN_ZOOM = 1;
const MAP_MAX_ZOOM = 19;
const SCOPE_FIT_MAX_ZOOM = 15;
const ALL_FIT_MAX_ZOOM = 14;
const FIT_MAX_ZOOM = SCOPE_FIT_MAX_ZOOM;
const STREET_ZOOM = 17;
const SEARCH_ZOOM = 14;
const FLY_DURATION_MS = 850;
const FOCUS_DURATION_MS = 480;
const ZOOM_BUTTON_DURATION_MS = 220;
const ICON_SIZE = 32;
const COMPACT_ICON_SIZE = 26;
const COMPACT_MAP_WIDTH = 600;
const SEARCH_ICON_SIZE = 24;
const MARKER_SELECTED_Z = 1000;
const MARKER_STOP_Z = 220;
const MARKER_STAY_Z = 210;
const MARKER_IDEA_Z = 140;
const MARKER_GHOST_Z = 80;
const INTERCITY_MODE_MATCH_KM = 60;
const SEARCH_MARKER_Z = MARKER_SELECTED_Z + 200;
const IDEA_LABEL_MIN_ZOOM = 11;
const IDEA_LABEL_FLIP_MARGIN = 120;
const IDEA_STOP_NUDGE_RADIUS_PX = 18;
const IDEA_STOP_NUDGE_CLEARANCE_PX = 4;
const IDEA_NUDGE_EPSILON = 1e-6;
const FULL_TURN_RADIANS = Math.PI * 2;
const POPUP_MIN_WIDTH = 224;
const POPUP_MAX_WIDTH = 272;
const POPUP_HORIZONTAL_MARGIN = 32;
const POPUP_OFFSET_PX = 14;
const POPUP_MIN_VISIBLE_HEIGHT = 96;
const POPUP_DOCK_GAP = 8;
const POPUP_COMPACT_HEIGHT = 460;
const POPUP_COMPACT_TOP_RATIO = 0.2;
const POPUP_COMPACT_BOTTOM_RATIO = 0.24;
const POPUP_COMPACT_SIDE_PADDING = 12;
const POPUP_COMPACT_SIDE_RATIO = 0.05;
const POPUP_PAN_EPSILON_PX = 1;
// Parent search occupies 65px at the top; parent controls occupy 55px at bottom left.
const RESERVED_TOP = 65;
const RESERVED_BOTTOM = 55;
const FIT_PADDING_LEFT = 40;
const FIT_PADDING_TOP = RESERVED_TOP + 28;
const FIT_PADDING_RIGHT = 64;
const FIT_PADDING_BOTTOM = RESERVED_BOTTOM + 40;
const MOBILE_FIT_BREAKPOINT = 800;
const MOBILE_FIT_PADDING_BOTTOM = 300;
const MAX_VERTICAL_FIT_PADDING_RATIO = 0.42;
const MAX_HORIZONTAL_FIT_PADDING_RATIO = 0.24;
const DEFAULT_FIT_VIEWPORT_WIDTH = 1024;
const DEFAULT_FIT_VIEWPORT_HEIGHT = 640;
const POPUP_PADDING_TOP = RESERVED_TOP + 20;
const POPUP_PADDING_BOTTOM = 84;
const POPUP_PADDING_SIDE = 24;
const NEARBY_THRESHOLD_METERS = 180;
const FLIGHT_ARC_SEGMENTS = 18;
const FLIGHT_ARC_BEND = 0.16;
const COORD_EPSILON = 1e-6;
const ROUTE_CASING_LIGHT = "#ffffff";
const ROUTE_CASING_DARK = "#0f1115";
const LABEL_HALO_LIGHT = "#ffffff";
const LABEL_HALO_DARK = "#15181e";
const LABEL_TEXT_LIGHT = "#17181c";
const LABEL_TEXT_DARK = "#f1efe9";
const ROUTE_GHOST_COLOR = "#676b76";
const DETOUR_COLOR_LIGHT = "#7c3aed";
const DETOUR_COLOR_DARK = "#ff7757";
const DETOUR_DASH_LENGTH = 5.2;
const DETOUR_GAP_LENGTH = 3.6;
const DETOUR_LINE_WIDTH = 2.8;
const DETOUR_CASING_WIDTH = 5.2;
const DETOUR_CASING_OPACITY = 0.82;
const DETOUR_LINE_OPACITY = 0.95;
const DETOUR_MARKER_BOX = 24;
const DETOUR_MARKER_Z = MARKER_SELECTED_Z + 400; // keep above selected pins
const DETOUR_KEY_DECIMALS = 5;
const DETOUR_MAYBE_PREFIX = "Maybe: ";
const DETOUR_NUMBERED_MAYBE_PREFIX = "Maybe ";
const DETOUR_NUMBER_LABEL_SEPARATOR = ": ";
const DETOUR_FALLBACK_LABEL = "Maybe";
const DETOUR_MIN_WAYPOINTS = 2;
const DETOUR_FIRST_STOP_NUMBER = 1;
const DETOUR_WAYPOINT_KIND_STOP = "stop";
const DETOUR_STOP_MARKER_KEY_PREFIX = "stop:";
const DETOUR_LEGACY_MARKER_KEY = "legacy";
const GHOST_DASH_ARRAY = "5 5";
const LEG_HIT_WEIGHT = 18;
const LEG_HIT_COLOR = "#000000";
const LEG_ROUTE_ARROW = " → ";
const LEG_ORIGIN_FALLBACK = "Start";
const LEG_DESTINATION_FALLBACK = "End";
const LEG_DISTANCE_SEPARATOR = " · ";
const LEG_ESTIMATE_PREFIX = "~";
const LEG_ESTIMATE_SUFFIX = " (straight-line est.)";
const LEG_FIT_PADDING = 64;
const LEG_ACTION_ZOOM = "Zoom to leg";
const LEG_ACTION_GOOGLE = "Google Maps";
const LEG_ACTION_APPLE = "Apple Maps";
const LEG_POPUP_CLASS = "street-popup street-popup--leg";
const LEG_POPUP_SHELL_CLASS = "street-popup-shell street-popup-shell--leg";
const PLACE_ACTION_GOOGLE = "Google Maps";
const PLACE_ACTION_APPLE = "Apple Maps";
const LEGEND_ID = "street-map-legend";
const LEGS_SOURCE_ID = "street-legs";
const LEG_LABELS_SOURCE_ID = "street-leg-labels";
const DETOUR_SOURCE_ID = "street-detour";
const LEGS_CASING_LAYER = "legs-casing";
const LEGS_LINE_LAYER = "legs-line";
const LEGS_HIT_LAYER = "legs-hit";
const LEGS_LABELS_LAYER = "legs-labels";
const DETOUR_CASING_LAYER = "detour-casing";
const DETOUR_LINE_LAYER = "detour-line";
const LEG_INTERACTIVE_LAYERS = [LEGS_HIT_LAYER, LEGS_LABELS_LAYER];
const LABEL_FONT = ["Noto Sans Regular"];
const DASHED_MODES: readonly Mode[] = [
  "walk",
  "cycle",
  "train",
  "bus",
  "ferry",
  "flight",
  "other",
];
const LEGEND_MODES: readonly Mode[] = [
  "walk",
  "cycle",
  "train",
  "drive",
  "bus",
  "ferry",
  "flight",
];
const MAP_LAYER_PROPERTY_LEG_ID = "legId";
const MAP_LAYER_PROPERTY_DASH_KEY = "dashKey";
const MAP_LAYER_PROPERTY_SORT_KEY = "sortKey";

export const OUT_OF_SCOPE_OPACITY = 0.24;
export const GHOST_OPACITY = 0.52;
export const TILE_ERROR_THRESHOLD = 3;

export interface ScreenOffset {
  readonly x: number;
  readonly y: number;
}

interface LegEntryLinks {
  readonly entryId?: string;
  readonly fromEntryId?: string;
  readonly toEntryId?: string;
}

interface PinProximity {
  readonly nearby?: boolean;
}

interface StreetThemePalette {
  readonly casingColor: string;
  readonly labelHaloColor: string;
  readonly labelTextColor: string;
  readonly detourColor: string;
}

interface ViewBounds {
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
}

interface StreetLegProperties {
  readonly legId: string;
  readonly mode: Mode;
  readonly color: string;
  readonly opacity: number;
  readonly weight: number;
  readonly dashKey: string;
  readonly showCasing: number;
  readonly active: number;
  readonly hovered: number;
}

interface StreetLegLabelProperties {
  readonly legId: string;
  readonly label: string;
  readonly opacity: number;
  readonly sortKey: number;
}

type StreetLegCollection = FeatureCollection<LineString, StreetLegProperties>;
type StreetLegLabelCollection = FeatureCollection<
  Point,
  StreetLegLabelProperties
>;

interface StreetLegCollections {
  readonly legs: StreetLegCollection;
  readonly labels: StreetLegLabelCollection;
}

type MapLibreLib = typeof import("maplibre-gl");

interface DetourMarkerRecord {
  readonly key: string;
  readonly marker: Maplibre.Marker;
  readonly element: HTMLElement;
  readonly label: HTMLSpanElement;
  readonly delta: HTMLSpanElement;
  lat: number;
  lon: number;
}

interface DetourMarkerParts {
  readonly element: HTMLElement;
  readonly label: HTMLSpanElement;
  readonly delta: HTMLSpanElement;
}

export interface StreetDetourStopMarker {
  readonly key: string;
  readonly lat: number;
  readonly lon: number;
  readonly label: string;
  readonly delta: string;
}

// Legs select the explicit transit entry first, then their endpoint entry fallback.
export function legSelectionTargetId(leg: ProjectedLeg): string {
  const links = leg as ProjectedLeg & LegEntryLinks;
  return links.entryId ?? links.fromEntryId ?? links.toEntryId ?? "";
}

// Nearby is optional in the projection model; absent means not marked nearby.
export function pinIsNearby(pin: ProjectedPin): boolean {
  return (pin as ProjectedPin & PinProximity).nearby === true;
}

// Prefer the place label, then fall back to the entry title.
export function projectedPinLabel(pin: ProjectedPin): string {
  const label = pin.label.trim();
  if (label !== "") {
    return label;
  }
  return pin.title.trim();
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

export interface MapFitPadding {
  readonly topLeft: readonly [number, number];
  readonly bottomRight: readonly [number, number];
}

// Mobile layouts overlay a bottom sheet on the map, so fit bounds reserves extra bottom space.
// Both axes clamp to a share of the pane so short mobile viewports never collapse the usable area.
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

export interface StopGroup {
  readonly number: number;
  readonly lat: number;
  readonly lon: number;
  readonly stops: readonly MapStop[];
  readonly selected: MapStop | null;
  readonly targetId: string;
}

export interface ProjectedPinGroup {
  readonly key: string;
  readonly role: ProjectedPinRole;
  readonly inScope: boolean;
  readonly number?: number;
  readonly lat: number;
  readonly lon: number;
  readonly primaryPin: ProjectedPin;
  readonly pins: readonly ProjectedPin[];
  readonly visitIds: readonly string[];
  readonly selectedId: string | null;
  readonly targetId: string;
}

export interface LegVisualStyle {
  readonly mode: Mode;
  readonly ghost: boolean;
  readonly inScope: boolean;
  readonly color: string;
  readonly dashArray: string | null;
  readonly weight: number;
  readonly opacity: number;
  readonly curved: boolean;
  readonly showCasing: boolean;
  readonly className: string;
}

export interface StopDetails {
  readonly kicker: string;
  readonly title: string;
  readonly visit: string;
  readonly note: string;
  readonly address: string;
  readonly meta: string;
  readonly directions: string;
}

export interface TileHealthState {
  readonly errors: number;
  readonly reported: boolean;
}

export interface TileErrorOutcome {
  readonly state: TileHealthState;
  readonly offline: boolean;
}

type FitTarget = "none" | "all" | "focus" | "detour";

// Repeated tile errors (without an intervening tile load) mean the tile host is unreachable.
export const INITIAL_TILE_HEALTH: TileHealthState = {
  errors: 0,
  reported: false,
};

export function tileFailed(
  state: TileHealthState,
  threshold: number = TILE_ERROR_THRESHOLD,
): TileErrorOutcome {
  const errors = state.errors + 1;
  const offline = !state.reported && errors >= threshold;
  return {
    state: { errors, reported: state.reported || offline },
    offline,
  };
}

export function tileLoaded(): TileHealthState {
  return INITIAL_TILE_HEALTH;
}

export function pinOpacity(
  pin: Pick<ProjectedPin, "role" | "inScope">,
): number {
  if (!pin.inScope) {
    return OUT_OF_SCOPE_OPACITY;
  }
  if (pin.role === "option-inactive") {
    return GHOST_OPACITY;
  }
  return 1;
}

export function legVisualStyle(
  leg: Pick<ProjectedLeg, "mode" | "ghost" | "inScope">,
): LegVisualStyle {
  const opacity = !leg.inScope
    ? OUT_OF_SCOPE_OPACITY
    : leg.ghost
      ? GHOST_OPACITY
      : 0.92;
  const scopeClass = leg.inScope ? "is-in-scope" : "is-out-of-scope";
  const ghostClass = leg.ghost ? "is-ghost" : "";

  if (leg.ghost) {
    return {
      mode: leg.mode,
      ghost: true,
      inScope: leg.inScope,
      color: ROUTE_GHOST_COLOR,
      dashArray: GHOST_DASH_ARRAY,
      weight: 2,
      opacity,
      curved: leg.mode === "flight",
      showCasing: false,
      className: `street-leg street-leg--${leg.mode} ${ghostClass} ${scopeClass}`,
    };
  }

  const dashArray = legDash(leg.mode) ?? null;
  let weight = 2.6;
  let curved = false;
  let showCasing = leg.inScope;

  switch (leg.mode) {
    case "walk": {
      weight = 2.4;
      break;
    }
    case "cycle": {
      weight = 2.6;
      break;
    }
    case "train": {
      weight = 2.8;
      break;
    }
    case "drive": {
      weight = 2.8;
      break;
    }
    case "bus": {
      weight = 2.6;
      break;
    }
    case "ferry": {
      weight = 2.6;
      break;
    }
    case "flight": {
      weight = 2.4;
      curved = true;
      showCasing = false;
      break;
    }
    case "other": {
      weight = 2.4;
      break;
    }
  }

  return {
    mode: leg.mode,
    ghost: false,
    inScope: leg.inScope,
    color: legColor(leg.mode),
    dashArray,
    weight,
    opacity,
    curved,
    showCasing,
    className: `street-leg street-leg--${leg.mode} ${scopeClass}`,
  };
}

// Produces a gentle curved path between two lat/lng points for flight legs.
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

// Groups repeated visits to the same place and places close enough to share one numbered marker.
export function groupMapStops(
  stops: readonly MapStop[],
  selectedId: string,
  nearbyMeters: number = NEARBY_THRESHOLD_METERS,
): StopGroup[] {
  const buckets: Array<{ anchor: MapStop; stops: MapStop[] }> = [];
  for (const stop of stops) {
    const bucket = buckets.find(
      (candidate) =>
        candidate.stops.some((existing) => existing.placeId === stop.placeId) ||
        haversineMeters(candidate.anchor, stop) <= nearbyMeters,
    );
    if (bucket !== undefined) {
      bucket.stops.push(stop);
    } else {
      buckets.push({ anchor: stop, stops: [stop] });
    }
  }
  return buckets.map((bucket, index) => {
    const selectedIndex = bucket.stops.findIndex(
      (item) => item.id === selectedId,
    );
    const selected = selectedIndex >= 0 ? bucket.stops[selectedIndex]! : null;
    const target =
      selectedIndex >= 0
        ? bucket.stops[(selectedIndex + 1) % bucket.stops.length]!
        : bucket.stops[0]!;
    const [lat, lon] = worldPointToLatLng({
      x: bucket.anchor.x,
      y: bucket.anchor.y,
    });
    return {
      number: index + 1,
      lat,
      lon,
      stops: bucket.stops,
      selected,
      targetId: target.id,
    };
  });
}

// Groups projected pins that share role and scope visibility without mixing stays, ideas, or ghosts.
export function groupProjectedPins(
  pins: readonly ProjectedPin[],
  selectedId: string,
  nearbyMeters: number = NEARBY_THRESHOLD_METERS,
): ProjectedPinGroup[] {
  const buckets: Array<{ anchor: ProjectedPin; pins: ProjectedPin[] }> = [];
  for (const pin of pins) {
    const canMerge = pin.role === "stop";
    const bucket = canMerge
      ? buckets.find(
          (candidate) =>
            candidate.anchor.role === pin.role &&
            candidate.anchor.inScope === pin.inScope &&
            (candidate.pins.some(
              (existing) => existing.placeId === pin.placeId,
            ) ||
              haversineMeters(candidate.anchor, pin) <= nearbyMeters),
        )
      : undefined;
    if (bucket !== undefined) {
      bucket.pins.push(pin);
    } else {
      buckets.push({ anchor: pin, pins: [pin] });
    }
  }

  return buckets.map((bucket) => {
    const visitIds: string[] = [];
    for (const pin of bucket.pins) {
      for (const id of pin.visitIds) {
        if (!visitIds.includes(id)) {
          visitIds.push(id);
        }
      }
    }
    const selectedVisitIndex =
      selectedId === "" ? -1 : visitIds.indexOf(selectedId);
    const activePin =
      selectedVisitIndex >= 0
        ? bucket.pins.find((pin) => pin.visitIds.includes(selectedId))
        : undefined;
    const primaryPin = activePin ?? bucket.anchor;
    const targetId =
      selectedVisitIndex >= 0
        ? visitIds[(selectedVisitIndex + 1) % visitIds.length]!
        : (visitIds[0] ?? bucket.anchor.entryId);
    const [lat, lon] = worldPointToLatLng({
      x: bucket.anchor.x,
      y: bucket.anchor.y,
    });
    const group: ProjectedPinGroup = {
      key: bucket.anchor.id,
      role: bucket.anchor.role,
      inScope: bucket.anchor.inScope,
      lat,
      lon,
      primaryPin,
      pins: bucket.pins,
      visitIds,
      selectedId: selectedVisitIndex >= 0 ? selectedId : null,
      targetId,
    };
    if (bucket.anchor.role === "stop" && bucket.anchor.number !== undefined) {
      return { ...group, number: bucket.anchor.number };
    }
    return group;
  });
}

function roleKickerLabel(
  role: ProjectedPinRole,
  number: number | undefined,
  visitCount: number,
): string {
  const visits = visitCount > 1 ? ` · ${visitCount} visits` : "";
  switch (role) {
    case "stop": {
      return `Stop ${number ?? 1}${visits}`;
    }
    case "stay": {
      return `Stay${visits}`;
    }
    case "idea": {
      return `Idea${visits}`;
    }
    case "option-inactive": {
      return `Option · inactive${visits}`;
    }
  }
}

export function describeProjectedPin(
  trip: Trip,
  pin: ProjectedPin,
  selectedId: string = "",
  visitCount: number = pin.visitIds.length,
): StopDetails {
  const entryId =
    selectedId !== "" && pin.visitIds.includes(selectedId)
      ? selectedId
      : pin.entryId;
  const entry = trip.entries.find((item) => item.id === entryId);
  const place = trip.places.find((item) => item.id === pin.placeId);
  const placeName = place?.name?.trim() ?? "";
  const entryTitle = entry?.title?.trim() ?? "";
  const title =
    placeName || entryTitle || pin.title.trim() || pin.label.trim() || "Place";
  const visit = entryTitle !== "" && entryTitle !== title ? entryTitle : "";
  const note = entry?.note?.trim() ?? "";
  const address = place?.address?.trim() ?? "";
  const metaParts: string[] = [];
  if (entry?.time?.trim()) {
    metaParts.push(entry.time.trim());
  }
  if (entry?.date?.trim()) {
    metaParts.push(entry.date.trim());
  } else if (entry?.dayId !== undefined) {
    const day = trip.days.find((candidate) => candidate.id === entry.dayId);
    const dayTitle = day?.title.trim() ?? "";
    if (dayTitle !== "") {
      metaParts.push(dayTitle);
    }
  }
  const coords = validCoordinates(pin.lat, pin.lon) ?? { lat: 0, lon: 0 };
  return {
    kicker: roleKickerLabel(pin.role, pin.number, visitCount),
    title,
    visit,
    note,
    address,
    meta: metaParts.join(" · "),
    directions: directionsUrl(coords.lat, coords.lon),
  };
}

export function describeStop(trip: Trip, stop: MapStop): StopDetails {
  const entry = trip.entries.find((item) => item.id === stop.id);
  const place = trip.places.find((item) => item.id === stop.placeId);
  const placeName = place?.name?.trim() ?? "";
  const entryTitle = entry?.title?.trim() ?? "";
  const title =
    placeName ||
    entryTitle ||
    stop.title.trim() ||
    stop.label.trim() ||
    "Place";
  const visit = entryTitle !== "" && entryTitle !== title ? entryTitle : "";
  const note = entry?.note?.trim() ?? "";
  const address = place?.address?.trim() ?? "";
  const metaParts: string[] = [];
  if (entry?.time?.trim()) {
    metaParts.push(entry.time.trim());
  }
  if (entry?.date?.trim()) {
    metaParts.push(entry.date.trim());
  } else if (entry?.dayId !== undefined) {
    const day = trip.days.find((candidate) => candidate.id === entry.dayId);
    const dayTitle = day?.title.trim() ?? "";
    if (dayTitle !== "") {
      metaParts.push(dayTitle);
    }
  }
  const coords = validCoordinates(stop.lat, stop.lon) ?? { lat: 0, lon: 0 };
  return {
    kicker: `Stop ${stop.number}`,
    title,
    visit,
    note,
    address,
    meta: metaParts.join(" · "),
    directions: directionsUrl(coords.lat, coords.lon),
  };
}

function legEndpoints(leg: ProjectedLeg): {
  from: LatLon;
  to: LatLon;
} {
  return {
    from: validCoordinates(leg.fromLat, leg.fromLon) ?? { lat: 0, lon: 0 },
    to: validCoordinates(leg.toLat, leg.toLon) ?? { lat: 0, lon: 0 },
  };
}

function legLabel(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? "";
  return trimmed === "" ? fallback : trimmed;
}

function legPopupContentKeyFor(leg: ProjectedLeg): string {
  return JSON.stringify([
    leg.id,
    leg.mode,
    leg.fromLat.toFixed(5),
    leg.fromLon.toFixed(5),
    leg.toLat.toFixed(5),
    leg.toLon.toFixed(5),
    leg.fromLabel ?? "",
    leg.toLabel ?? "",
  ]);
}

function legTravelMinutes(leg: ProjectedLeg): number {
  if (leg.estimatedMin !== undefined && Number.isFinite(leg.estimatedMin)) {
    return leg.estimatedMin;
  }
  const { from, to } = legEndpoints(leg);
  const km = leg.distanceKm ?? distanceKm(from, to);
  return estimateLegMinutes(km, leg.mode);
}

function dashArrayForLayer(dash: string, weight: number): number[] {
  const values = dash
    .trim()
    .split(/\s+/)
    .map((part) => Number(part))
    .filter((value) => Number.isFinite(value) && value > 0);
  if (values.length === 0) {
    return [2, 2];
  }
  const scale = weight > 0 ? weight : 1;
  return values.map((value) => Math.max(0.05, value / scale));
}

function styleUrlForFinish(finish: "light" | "dark"): string {
  return finish === "dark" ? DARK_STYLE_URL : LIGHT_STYLE_URL;
}

function currentFinish(doc: Document): "light" | "dark" {
  return doc.documentElement.dataset.finish === "dark" ? "dark" : "light";
}

function themePaletteForFinish(finish: "light" | "dark"): StreetThemePalette {
  if (finish === "dark") {
    return {
      casingColor: ROUTE_CASING_DARK,
      labelHaloColor: LABEL_HALO_DARK,
      labelTextColor: LABEL_TEXT_DARK,
      detourColor: DETOUR_COLOR_DARK,
    };
  }
  return {
    casingColor: ROUTE_CASING_LIGHT,
    labelHaloColor: LABEL_HALO_LIGHT,
    labelTextColor: LABEL_TEXT_LIGHT,
    detourColor: DETOUR_COLOR_LIGHT,
  };
}

function boundsFromLatLons(points: readonly LatLon[]): ViewBounds | null {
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

function boundsToLngLatBounds(
  bounds: ViewBounds,
): [[number, number], [number, number]] {
  return [
    [bounds.west, bounds.south],
    [bounds.east, bounds.north],
  ];
}

function emptyLegCollection(): StreetLegCollection {
  return { type: "FeatureCollection", features: [] };
}

function emptyLegLabelCollection(): StreetLegLabelCollection {
  return { type: "FeatureCollection", features: [] };
}

// Keeps only finite, in-range waypoints while preserving their route order.
export function validDetourWaypoints(
  detour: StreetDetour,
): StreetDetourWaypoint[] {
  const waypoints = detour.waypoints;
  if (waypoints === undefined) {
    return [];
  }
  const valid: StreetDetourWaypoint[] = [];
  for (const waypoint of waypoints) {
    const coordinates = validCoordinates(waypoint.lat, waypoint.lon);
    if (coordinates === null) {
      continue;
    }
    valid.push({
      lat: coordinates.lat,
      lon: coordinates.lon,
      label: waypoint.label,
      kind: waypoint.kind,
    });
  }
  return valid;
}

// Aligns waypoint or legacy detour vertices into one continuous longitude frame.
export function detourLinePoints(
  detour: StreetDetour,
  referenceLon: number,
): LatLon[] | null {
  const waypoints = validDetourWaypoints(detour);
  if (waypoints.length >= DETOUR_MIN_WAYPOINTS) {
    const aligned: LatLon[] = [];
    let previousLon = referenceLon;
    for (const waypoint of waypoints) {
      const alignedLon = alignLonToReference(waypoint.lon, previousLon);
      aligned.push({ lat: waypoint.lat, lon: alignedLon });
      previousLon = alignedLon;
    }
    return aligned;
  }
  const from = validCoordinates(detour.fromLat, detour.fromLon);
  const candidate = validCoordinates(detour.lat, detour.lon);
  const to = validCoordinates(detour.toLat, detour.toLon);
  if (from === null || candidate === null || to === null) {
    return null;
  }
  const fromLon = alignLonToReference(from.lon, referenceLon);
  const candidateLon = alignLonToReference(candidate.lon, fromLon);
  const toLon = alignLonToReference(to.lon, candidateLon);
  return [
    { lat: from.lat, lon: fromLon },
    { lat: candidate.lat, lon: candidateLon },
    { lat: to.lat, lon: toLon },
  ];
}

export function detourCandidateKeyFor(detour: StreetDetour | null): string {
  if (detour === null) {
    return "";
  }
  const parts = [
    detour.fromLat.toFixed(DETOUR_KEY_DECIMALS),
    detour.fromLon.toFixed(DETOUR_KEY_DECIMALS),
    detour.toLat.toFixed(DETOUR_KEY_DECIMALS),
    detour.toLon.toFixed(DETOUR_KEY_DECIMALS),
    detour.lat.toFixed(DETOUR_KEY_DECIMALS),
    detour.lon.toFixed(DETOUR_KEY_DECIMALS),
    detour.label,
  ];
  if (detour.waypoints === undefined) {
    return parts.join(":");
  }
  for (const waypoint of detour.waypoints) {
    parts.push(
      waypoint.lat.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.lon.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.kind,
      waypoint.label,
    );
  }
  return parts.join(":");
}

function maybeMarkerLabel(text: string): string {
  const label = text.trim();
  if (label === "") {
    return DETOUR_FALLBACK_LABEL;
  }
  return `${DETOUR_MAYBE_PREFIX}${label}`;
}

function numberedMaybeMarkerLabel(stopNumber: number, text: string): string {
  const label = text.trim();
  const prefix = `${DETOUR_NUMBERED_MAYBE_PREFIX}${stopNumber}`;
  if (label === "") {
    return prefix;
  }
  return `${prefix}${DETOUR_NUMBER_LABEL_SEPARATOR}${label}`;
}

export function detourMarkerLabel(detour: StreetDetour): string {
  return maybeMarkerLabel(detour.label);
}

// Builds one stop marker per route stop, carrying the delta only on the first stop.
export function detourStopMarkers(
  detour: StreetDetour,
): StreetDetourStopMarker[] {
  const waypoints = validDetourWaypoints(detour);
  if (waypoints.length >= DETOUR_MIN_WAYPOINTS) {
    const stops = waypoints.filter(
      (waypoint) => waypoint.kind === DETOUR_WAYPOINT_KIND_STOP,
    );
    const delta = detour.delta.trim();
    return stops.map((stop, index) => ({
      key: `${DETOUR_STOP_MARKER_KEY_PREFIX}${index}`,
      lat: stop.lat,
      lon: stop.lon,
      label:
        stops.length > DETOUR_FIRST_STOP_NUMBER
          ? numberedMaybeMarkerLabel(
              index + DETOUR_FIRST_STOP_NUMBER,
              stop.label,
            )
          : maybeMarkerLabel(stop.label),
      delta: index === 0 ? delta : "",
    }));
  }
  const candidate = validCoordinates(detour.lat, detour.lon);
  if (candidate === null) {
    return [];
  }
  return [
    {
      key: DETOUR_LEGACY_MARKER_KEY,
      lat: candidate.lat,
      lon: candidate.lon,
      label: detourMarkerLabel(detour),
      delta: detour.delta.trim(),
    },
  ];
}

// Replaces generic "other" mode on derived link: legs using a matching explicit transit leg in the trip.
export function resolveDerivedLegModes(
  legs: readonly ProjectedLeg[],
  trip: Trip,
): ProjectedLeg[] {
  const placeById = new Map<string, { lat: number; lon: number }>();
  for (const place of trip.places) {
    if (
      typeof place.lat === "number" &&
      typeof place.lon === "number" &&
      Number.isFinite(place.lat) &&
      Number.isFinite(place.lon)
    ) {
      placeById.set(place.id, { lat: place.lat, lon: place.lon });
    }
  }
  const explicitLegs = trip.entries
    .filter(
      (entry) =>
        entry.kind === "leg" &&
        entry.isIdea !== true &&
        entry.mode !== undefined &&
        entry.mode !== "other" &&
        entry.placeId !== undefined &&
        entry.toPlaceId !== undefined,
    )
    .map((entry) => ({
      mode: entry.mode as Mode,
      from: placeById.get(entry.placeId!),
      to: placeById.get(entry.toPlaceId!),
      fromPlaceId: entry.placeId!,
      toPlaceId: entry.toPlaceId!,
    }))
    .filter(
      (
        item,
      ): item is {
        mode: Mode;
        from: { lat: number; lon: number };
        to: { lat: number; lon: number };
        fromPlaceId: string;
        toPlaceId: string;
      } => item.from !== undefined && item.to !== undefined,
    );

  if (explicitLegs.length === 0) {
    return [...legs];
  }

  return legs.map((leg) => {
    if (leg.mode !== "other" || !leg.id.startsWith("link:")) {
      return leg;
    }
    const fromPt = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
    const toPt = worldPointToLatLng({ x: leg.toX, y: leg.toY });
    const legFrom = { lat: fromPt[0], lon: fromPt[1] };
    const legTo = { lat: toPt[0], lon: toPt[1] };
    const match = explicitLegs.find(
      (candidate) =>
        (candidate.fromPlaceId === leg.fromPlaceId &&
          candidate.toPlaceId === leg.toPlaceId) ||
        (distanceKm(candidate.from, legFrom) <= INTERCITY_MODE_MATCH_KM &&
          distanceKm(candidate.to, legTo) <= INTERCITY_MODE_MATCH_KM),
    );
    if (match === undefined) {
      return leg;
    }
    return { ...leg, mode: match.mode };
  });
}

function legVisualFeatures(
  legs: readonly ProjectedLeg[],
  activeLegId: string,
  hoveredLegId: string,
): StreetLegCollections {
  const legFeatures: Array<Feature<LineString, StreetLegProperties>> = [];
  const labelFeatures: Array<Feature<Point, StreetLegLabelProperties>> = [];
  for (const leg of legs) {
    const style = legVisualStyle(leg);
    const fromLatLng = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
    const toLatLng = worldPointToLatLng({ x: leg.toX, y: leg.toY });
    const points = style.curved
      ? arcLatLngs(fromLatLng, toLatLng)
      : [fromLatLng, toLatLng];
    const coordinates = points.map(([lat, lon]): [number, number] => [
      lon,
      lat,
    ]);
    const dashKey = style.ghost
      ? "ghost"
      : leg.mode === "drive"
        ? "solid"
        : leg.mode;
    const active = leg.id === activeLegId ? 1 : 0;
    const hovered = leg.id === hoveredLegId ? 1 : 0;
    legFeatures.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: {
        legId: leg.id,
        mode: leg.mode,
        color: style.color,
        opacity: style.opacity,
        weight: style.weight,
        dashKey,
        showCasing: style.showCasing ? 1 : 0,
        active,
        hovered,
      },
    });

    const midPoint = style.curved
      ? (points[Math.floor(points.length / 2)] ?? fromLatLng)
      : ([
          (fromLatLng[0] + toLatLng[0]) / 2,
          (fromLatLng[1] + toLatLng[1]) / 2,
        ] as [number, number]);
    const labelOpacity = !leg.inScope
      ? OUT_OF_SCOPE_OPACITY
      : leg.ghost
        ? GHOST_OPACITY
        : 1;
    const labelPriority =
      active === 1
        ? 60
        : hovered === 1
          ? 50
          : !leg.inScope
            ? 0
            : leg.ghost
              ? 10
              : leg.mode === "other" && leg.id.startsWith("link:")
                ? 20
                : 30;
    const minutesLabel = formatDurationMin(legTravelMinutes(leg));
    const isUnresolvedLink =
      leg.mode === "other" && leg.id.startsWith("link:");
    if (!isUnresolvedLink || active === 1 || hovered === 1) {
      labelFeatures.push({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [midPoint[1], midPoint[0]],
        },
        properties: {
          legId: leg.id,
          // OpenFreeMap SDF glyphs omit color emoji; keep text crisp with zero 404s.
          label: isUnresolvedLink
            ? minutesLabel
            : `${modeLabel(leg.mode)} ${minutesLabel}`,
          opacity: labelOpacity,
          sortKey: labelPriority,
        },
      });
    }
  }
  return {
    legs: { type: "FeatureCollection", features: legFeatures },
    labels: { type: "FeatureCollection", features: labelFeatures },
  };
}

export const StreetDetourWaypointSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  kind: Schema.Literals(["anchor", "stop"]),
});
export type StreetDetourWaypoint = typeof StreetDetourWaypointSchema.Type;

export const StreetDetourSchema = Schema.Struct({
  fromLat: Schema.Number,
  fromLon: Schema.Number,
  toLat: Schema.Number,
  toLon: Schema.Number,
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  delta: Schema.String,
  waypoints: Schema.optional(Schema.Array(StreetDetourWaypointSchema)),
});
export type StreetDetour = typeof StreetDetourSchema.Type;

const StreetMapProps = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  scopeId: Schema.String,
  flights: Schema.Boolean,
  lat: Schema.NullOr(Schema.Number),
  lon: Schema.NullOr(Schema.Number),
  label: Schema.String,
  detour: Schema.optional(Schema.NullOr(StreetDetourSchema)),
});

export const StreetMapEvents = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  Offline: {},
});

const StreetMapMessage = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  Offline: {},
  ClickedZoomIn: {},
  ClickedZoomOut: {},
  ClickedFit: {},
  ClickedFitFocus: {},
  ClickedToggleLegend: {},
});
type StreetMapMessage = typeof StreetMapMessage.Type;

const StreetMapModel = Schema.Struct({
  zoomIn: Schema.Number,
  zoomOut: Schema.Number,
  fit: Schema.Number,
  fitFocus: Schema.Number,
  legendOpen: Schema.Boolean,
});

const StreetMapMountArgs = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  scopeId: Schema.String,
  flights: Schema.Boolean,
  lat: Schema.NullOr(Schema.Number),
  lon: Schema.NullOr(Schema.Number),
  label: Schema.String,
  detour: Schema.optional(Schema.NullOr(StreetDetourSchema)),
  zoomIn: Schema.Number,
  zoomOut: Schema.Number,
  fit: Schema.Number,
  fitFocus: Schema.Number,
});

type PopupIcon = "close" | "street" | "external";

const POPUP_ICON_PATHS: Record<PopupIcon, readonly string[]> = {
  close: ["M3.5 3.5l9 9", "M12.5 3.5l-9 9"],
  street: ["M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9", "M10.4 10.4L14 14"],
  external: ["M9 3h4v4", "M13 3L7.5 8.5", "M11 9.5V13H3V5h3.5"],
};

const STAY_ICON_PATHS: readonly string[] = [
  "M2.5 7.6L8 3l5.5 4.6",
  "M4.2 6.8V13h7.6V6.8",
];

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

interface MarkerRecord {
  readonly marker: Maplibre.Marker;
  readonly element: HTMLElement;
  readonly disc: HTMLElement;
  readonly label: HTMLSpanElement;
  group: ProjectedPinGroup;
  renderedSignature: string;
}

let runtimePromise: Promise<MapLibreLib> | null = null;

// Load MapLibre, its CSS and the street styles together on first mount so views stay testable without a DOM.
function loadMapLibre(): Promise<MapLibreLib> {
  if (runtimePromise === null) {
    runtimePromise = Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl.css"),
      import("./street.css"),
    ])
      .then(([module]) => {
        const loaded = module as unknown as { default?: MapLibreLib };
        return loaded.default ?? (module as unknown as MapLibreLib);
      })
      .catch((error: unknown) => {
        runtimePromise = null;
        throw error;
      });
  }
  return runtimePromise;
}

function createSvgIcon(
  doc: Document,
  paths: readonly string[],
  size: number,
  strokeWidth: string,
): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NAMESPACE, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", strokeWidth);
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NAMESPACE, "path");
    path.setAttribute("d", d);
    svg.appendChild(path);
  }
  return svg;
}

function createPopupIcon(doc: Document, icon: PopupIcon): SVGSVGElement {
  return createSvgIcon(doc, POPUP_ICON_PATHS[icon], 14, "1.5");
}

function fillPinDisc(
  doc: Document,
  disc: HTMLElement,
  group: ProjectedPinGroup,
): void {
  const pin = group.primaryPin;
  disc.textContent = "";
  disc.className = `street-pin street-pin--${group.role}`;
  if (pin.color !== undefined && pin.color !== "") {
    disc.style.setProperty("--pin-color", pin.color);
  } else {
    disc.style.removeProperty("--pin-color");
  }
  if (group.role === "stop") {
    disc.textContent = String(group.number ?? pin.number ?? 1);
    return;
  }
  if (group.role === "stay") {
    disc.appendChild(createSvgIcon(doc, STAY_ICON_PATHS, 14, "1.7"));
    return;
  }
  if (group.role === "idea") {
    const emoji = doc.createElement("span");
    emoji.className = "street-pin__emoji";
    emoji.textContent = pin.emoji ?? entryEmoji(pin.kind ?? "note");
    disc.appendChild(emoji);
    return;
  }
  if (group.role === "option-inactive") {
    const dot = doc.createElement("span");
    dot.className = "street-pin__dot";
    disc.appendChild(dot);
  }
}

function pinGroupLabel(group: ProjectedPinGroup): string {
  const pin = group.primaryPin;
  const place = pin.label.trim() || pin.title.trim() || "Place";
  const count =
    group.visitIds.length > 1 ? `, ${group.visitIds.length} visits` : "";
  const dimmed = group.inScope ? "" : " (out of focus)";
  switch (group.role) {
    case "stop": {
      return `Stop ${group.number ?? pin.number ?? 1}: ${place}${count}${dimmed}`;
    }
    case "stay": {
      return `Stay: ${place}${count}${dimmed}`;
    }
    case "idea": {
      return `Idea: ${place}${count}${dimmed}`;
    }
    case "option-inactive": {
      return `Inactive option: ${place}${count}${dimmed}`;
    }
  }
}

function markerZOffset(group: ProjectedPinGroup): number {
  if (group.selectedId !== null) {
    return MARKER_SELECTED_Z;
  }
  const base = !group.inScope ? 0 : 40;
  switch (group.role) {
    case "stop": {
      return base + MARKER_STOP_Z;
    }
    case "stay": {
      return base + MARKER_STAY_Z;
    }
    case "idea": {
      return base + MARKER_IDEA_Z;
    }
    case "option-inactive": {
      return base + MARKER_GHOST_Z;
    }
  }
}

const StreetMapMount = Mount.makeStream(
  "StreetMap",
  { args: StreetMapMountArgs },
  (node: HTMLElement, initialArgs, changes) =>
    Stream.callback<StreetMapMessage>((queue) =>
      Effect.gen(function* () {
        const loaded = yield* Effect.tryPromise(() => loadMapLibre()).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (loaded === null) {
          Queue.offerUnsafe(queue, StreetMapMessage.Offline());
          return;
        }
        const Api: MapLibreLib = loaded;
        const doc = node.ownerDocument;
        const win = doc.defaultView;
        let disposed = false;
        let offlineEmitted = false;
        let tileHealth = INITIAL_TILE_HEALTH;
        let styleLoaded = false;
        let activeStyleUrl = styleUrlForFinish(currentFinish(doc));
        let routeLayersInstalled = false;
        let lastZoomIn = initialArgs.zoomIn;
        let lastZoomOut = initialArgs.zoomOut;
        let lastFit = initialArgs.fit;
        let lastFitFocus = initialArgs.fitFocus;
        let cameraState: MapCameraState | null = null;
        let pins: ProjectedPin[] = [];
        let pinGroups: ProjectedPinGroup[] = [];
        let visibleLegs: readonly ProjectedLeg[] = [];
        let legCollections: StreetLegCollections = {
          legs: emptyLegCollection(),
          labels: emptyLegLabelCollection(),
        };
        let currentDetour: StreetDetour | null = null;
        let lastDetourKey = "";
        let detourBounds: ViewBounds | null = null;
        let detourMarkers: DetourMarkerRecord[] = [];
        const markerRecords = new Map<string, MarkerRecord>();
        let allBounds: ViewBounds | null = null;
        let scopeBounds: ViewBounds | null = null;
        let lastPinSize = 0;
        let popup: Maplibre.Popup | null = null;
        let popupOpen = false;
        let popupKey = "";
        let popupLatLngKey = "";
        let legPopup: Maplibre.Popup | null = null;
        let legPopupOpen = false;
        let legPopupContentKey = "";
        let legPopupSelectedId = "";
        let activeLegId = "";
        let hoveredLegId = "";
        let lastPopupPinId = "";
        let lastSelectedId = "";
        let lastScopeId = "";
        let suppressedPopupSelection = "";
        let pendingFitTarget: FitTarget = "all";
        let pendingSearchFly: LatLon | null = null;
        let popupPanFrame = 0;
        let pendingPopupClamp = false;
        let searchMarker: Maplibre.Marker | null = null;
        let searchMarkerElement: HTMLElement | null = null;
        let searchLabelElement: HTMLSpanElement | null = null;
        let searchCoords: LatLon | null = null;
        let searchCoordKey = "";
        let searchLabel = "";
        let observer: ResizeObserver | null = null;
        let themeObserver: MutationObserver | null = null;
        let layerEventsBound = false;

        const offer = (message: StreetMapMessage): void => {
          if (!disposed) {
            Queue.offerUnsafe(queue, message);
          }
        };
        const emitOffline = (): void => {
          if (disposed || offlineEmitted) {
            return;
          }
          offlineEmitted = true;
          offer(StreetMapMessage.Offline());
        };
        const reducedMotion = (): boolean =>
          win?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;
        const hasUsableSize = (): boolean =>
          node.clientWidth > 0 && node.clientHeight > 0;

        if (win?.navigator?.onLine === false) {
          emitOffline();
          return;
        }

        let map: Maplibre.Map;
        try {
          map = new Api.Map({
            container: node,
            style: activeStyleUrl,
            center: DEFAULT_CENTER,
            zoom: DEFAULT_ZOOM,
            minZoom: MAP_MIN_ZOOM,
            maxZoom: MAP_MAX_ZOOM,
            maxPitch: 0,
            attributionControl: false,
            maplibreLogo: false,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            boxZoom: false,
            scrollZoom: true,
            dragPan: true,
            touchZoomRotate: true,
            doubleClickZoom: true,
            keyboard: true,
            renderWorldCopies: true,
            fadeDuration: 160,
          });
        } catch {
          emitOffline();
          return;
        }

        const handleMapError = (event: Maplibre.ErrorEvent): void => {
          if (disposed) {
            return;
          }
          const error = event.error as
            | (Error & { url?: string; status?: number })
            | undefined;
          const message = error?.message ?? "";
          const url = error?.url ?? "";
          if (/glyph/i.test(message) || url.includes("/fonts/")) {
            return;
          }
          if (
            !styleLoaded &&
            (url.includes("/styles/") ||
              /style/i.test(message) ||
              /Failed to fetch|NetworkError|AJAXError/i.test(message))
          ) {
            emitOffline();
            return;
          }
          const outcome = tileFailed(tileHealth);
          tileHealth = outcome.state;
          if (outcome.offline) {
            emitOffline();
          }
        };
        const handleMapLoad = (): void => {
          styleLoaded = true;
          tileHealth = tileLoaded();
          installRouteLayers();
        };
        const handleStyleLoad = (): void => {
          styleLoaded = true;
          installRouteLayers();
        };
        const handleStyleImageMissing = (event: { id: string }): void => {
          if (disposed || event.id === "" || map.hasImage(event.id)) {
            return;
          }
          // Register a transparent pixel for optional basemap sprites (e.g. circle-11) to avoid console warnings.
          map.addImage(event.id, {
            width: 1,
            height: 1,
            data: new Uint8Array([0, 0, 0, 0]),
          });
        };
        const handleIdle = (): void => {
          tileHealth = tileLoaded();
        };

        const addLineLayer = (
          layerId: string,
          filter: Maplibre.FilterSpecification,
          dash?: number[],
        ): void => {
          if (map.getLayer(layerId) !== undefined) {
            return;
          }
          const paint: Record<string, unknown> = {
            "line-color": ["get", "color"],
            "line-opacity": ["get", "opacity"],
            "line-width": [
              "+",
              ["get", "weight"],
              [
                "case",
                ["==", ["get", "active"], 1],
                1.8,
                ["==", ["get", "hovered"], 1],
                1,
                0,
              ],
            ],
          };
          if (dash !== undefined) {
            paint["line-dasharray"] = dash;
          }
          map.addLayer({
            id: layerId,
            type: "line",
            source: LEGS_SOURCE_ID,
            filter,
            layout: {
              "line-cap": "round",
              "line-join": "round",
            },
            paint,
          } as unknown as Maplibre.LineLayerSpecification);
        };

        function installRouteLayers(): void {
          if (disposed) {
            return;
          }
          const palette = themePaletteForFinish(currentFinish(doc));
          try {
            if (map.getSource(LEGS_SOURCE_ID) === undefined) {
              map.addSource(LEGS_SOURCE_ID, {
                type: "geojson",
                data: legCollections.legs,
              });
            }
            if (map.getSource(LEG_LABELS_SOURCE_ID) === undefined) {
              map.addSource(LEG_LABELS_SOURCE_ID, {
                type: "geojson",
                data: legCollections.labels,
              });
            }
            if (map.getSource(DETOUR_SOURCE_ID) === undefined) {
              map.addSource(DETOUR_SOURCE_ID, {
                type: "geojson",
                data: buildDetourCollection(),
              });
            }
            if (map.getLayer(LEGS_CASING_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_CASING_LAYER,
                type: "line",
                source: LEGS_SOURCE_ID,
                filter: ["==", ["get", "showCasing"], 1],
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.casingColor,
                  "line-opacity": 0.86,
                  "line-width": [
                    "+",
                    ["get", "weight"],
                    [
                      "case",
                      ["==", ["get", "active"], 1],
                      5,
                      ["==", ["get", "hovered"], 1],
                      4,
                      3.2,
                    ],
                  ],
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            addLineLayer(LEGS_LINE_LAYER, [
              "==",
              ["get", MAP_LAYER_PROPERTY_DASH_KEY],
              "solid",
            ]);
            for (const mode of DASHED_MODES) {
              const dash = legDash(mode) ?? "6 6";
              const baseStyle = legVisualStyle({
                mode,
                ghost: false,
                inScope: true,
              });
              addLineLayer(
                `${LEGS_LINE_LAYER}-${mode}`,
                ["==", ["get", MAP_LAYER_PROPERTY_DASH_KEY], mode],
                dashArrayForLayer(dash, baseStyle.weight),
              );
            }
            addLineLayer(
              `${LEGS_LINE_LAYER}-ghost`,
              ["==", ["get", MAP_LAYER_PROPERTY_DASH_KEY], "ghost"],
              dashArrayForLayer(GHOST_DASH_ARRAY, 2),
            );
            if (map.getLayer(DETOUR_CASING_LAYER) === undefined) {
              map.addLayer({
                id: DETOUR_CASING_LAYER,
                type: "line",
                source: DETOUR_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.casingColor,
                  "line-opacity": DETOUR_CASING_OPACITY,
                  "line-width": DETOUR_CASING_WIDTH,
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(DETOUR_LINE_LAYER) === undefined) {
              map.addLayer({
                id: DETOUR_LINE_LAYER,
                type: "line",
                source: DETOUR_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.detourColor,
                  "line-opacity": DETOUR_LINE_OPACITY,
                  "line-width": DETOUR_LINE_WIDTH,
                  "line-dasharray": [
                    DETOUR_DASH_LENGTH / DETOUR_LINE_WIDTH,
                    DETOUR_GAP_LENGTH / DETOUR_LINE_WIDTH,
                  ],
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(LEGS_HIT_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_HIT_LAYER,
                type: "line",
                source: LEGS_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": LEG_HIT_COLOR,
                  "line-opacity": 0,
                  "line-width": LEG_HIT_WEIGHT,
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(LEGS_LABELS_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_LABELS_LAYER,
                type: "symbol",
                source: LEG_LABELS_SOURCE_ID,
                minzoom: 5.5,
                layout: {
                  "text-field": ["get", "label"],
                  "text-font": LABEL_FONT,
                  "text-size": 11.5,
                  "text-allow-overlap": false,
                  "text-overlap": "never",
                  "text-ignore-placement": false,
                  "text-optional": true,
                  "text-padding": 10,
                  "text-max-width": 12,
                  "symbol-sort-key": ["get", MAP_LAYER_PROPERTY_SORT_KEY],
                },
                paint: {
                  "text-color": palette.labelTextColor,
                  "text-halo-color": palette.labelHaloColor,
                  "text-halo-width": 4,
                  "text-halo-blur": 0,
                  "text-opacity": ["get", "opacity"],
                },
              } as unknown as Maplibre.SymbolLayerSpecification);
            }
            routeLayersInstalled = true;
            publishLegData();
            publishDetourData();
          } catch {
            emitOffline();
          }
        }

        function buildDetourCollection(): FeatureCollection<LineString> {
          if (currentDetour === null) {
            return { type: "FeatureCollection", features: [] };
          }
          const points = detourLinePoints(currentDetour, map.getCenter().lng);
          if (points === null) {
            return { type: "FeatureCollection", features: [] };
          }
          return {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: points.map((point): [number, number] => [
                    point.lon,
                    point.lat,
                  ]),
                },
                properties: {},
              },
            ],
          };
        }

        function publishDetourData(): void {
          if (!routeLayersInstalled) {
            return;
          }
          const detourSource = map.getSource(DETOUR_SOURCE_ID) as
            | Maplibre.GeoJSONSource
            | undefined;
          if (detourSource !== undefined) {
            detourSource.setData(buildDetourCollection());
          }
        }

        const publishLegData = (): void => {
          legCollections = legVisualFeatures(
            visibleLegs,
            activeLegId,
            hoveredLegId,
          );
          if (!routeLayersInstalled) {
            return;
          }
          const legSource = map.getSource(LEGS_SOURCE_ID) as
            | Maplibre.GeoJSONSource
            | undefined;
          if (legSource !== undefined) {
            legSource.setData(legCollections.legs);
          }
          const labelSource = map.getSource(LEG_LABELS_SOURCE_ID) as
            | Maplibre.GeoJSONSource
            | undefined;
          if (labelSource !== undefined) {
            labelSource.setData(legCollections.labels);
          }
        };

        const updateZoomClass = (): void => {
          node.classList.toggle(
            "street-map--zoomed-out",
            map.getZoom() < IDEA_LABEL_MIN_ZOOM,
          );
        };

        const featureLegId = (event: Maplibre.MapLayerMouseEvent): string => {
          const feature = event.features?.[0];
          const legId = feature?.properties?.[MAP_LAYER_PROPERTY_LEG_ID];
          return typeof legId === "string" ? legId : "";
        };

        const syncPopupMaxWidths = (): void => {
          const maxWidth = `${popupMaxWidthForCanvas(node.clientWidth)}px`;
          if (popup !== null) {
            popup.setMaxWidth(maxWidth);
          }
          if (legPopup !== null) {
            legPopup.setMaxWidth(maxWidth);
          }
        };

        const openLegPopup = (
          leg: ProjectedLeg,
          anchor?: Maplibre.LngLatLike,
        ): void => {
          if (disposed) {
            return;
          }
          if (popupOpen) {
            closePopupProgrammatically();
          }
          const targetId = legSelectionTargetId(leg);
          legPopupSelectedId = targetId;
          suppressedPopupSelection = targetId;
          lastSelectedId = targetId;
          offer(StreetMapMessage.Select({ id: targetId }));
          const maxWidth = `${popupMaxWidthForCanvas(node.clientWidth)}px`;
          if (legPopup === null) {
            legPopup = new Api.Popup({
              closeButton: false,
              closeOnClick: false,
              closeOnMove: false,
              focusAfterOpen: false,
              maxWidth,
              className: LEG_POPUP_SHELL_CLASS,
              offset: POPUP_OFFSET_PX,
            });
          } else {
            legPopup.setMaxWidth(maxWidth);
          }
          const position = anchor ?? legMidpointLatLng(leg);
          legPopup.setLngLat(position).setDOMContent(buildLegPopupContent(leg));
          legPopupContentKey = legPopupContentKeyFor(leg);
          activeLegId = leg.id;
          if (!legPopupOpen) {
            legPopupOpen = true;
            legPopup.addTo(map);
          }
          refreshLegHighlights();
          schedulePopupPan();
        };

        const handleLegLayerClick = (
          event: Maplibre.MapLayerMouseEvent,
        ): void => {
          const legId = featureLegId(event);
          if (legId === "") {
            return;
          }
          const leg = visibleLegs.find((candidate) => candidate.id === legId);
          if (leg !== undefined) {
            openLegPopup(leg, event.lngLat);
          }
        };
        const handleLegLayerMove = (
          event: Maplibre.MapLayerMouseEvent,
        ): void => {
          const legId = featureLegId(event);
          if (legId !== "") {
            setHoveredLeg(legId);
          }
        };
        const handleLegLayerLeave = (): void => {
          clearHoveredLeg(hoveredLegId);
        };
        const handleLegLayerEnter = (): void => {
          if (!disposed) {
            map.getCanvas().style.cursor = "pointer";
          }
        };
        const handleLegLayerExit = (): void => {
          if (!disposed) {
            map.getCanvas().style.cursor = "";
          }
        };

        const setHoveredLeg = (id: string): void => {
          if (hoveredLegId === id) {
            return;
          }
          hoveredLegId = id;
          refreshLegHighlights();
        };
        const clearHoveredLeg = (id: string): void => {
          if (hoveredLegId !== id) {
            return;
          }
          hoveredLegId = "";
          refreshLegHighlights();
        };
        const refreshLegHighlights = (): void => {
          publishLegData();
        };

        const dismiss = () => offer(StreetMapMessage.Select({ id: "" }));
        const handleMapClick = (event: Maplibre.MapMouseEvent): void => {
          const target = event.originalEvent?.target;
          if (
            target instanceof Element &&
            target.closest(
              ".street-marker, .maplibregl-marker, .maplibregl-popup, .maplibregl-ctrl, button, a",
            ) !== null
          ) {
            return;
          }
          const hitLayers = [LEGS_HIT_LAYER, LEGS_LABELS_LAYER].filter(
            (layerId) => map.getLayer(layerId) !== undefined,
          );
          if (hitLayers.length > 0) {
            const features = map.queryRenderedFeatures(event.point, {
              layers: hitLayers,
            });
            if (features.length > 0) {
              return;
            }
          }
          closeLegPopup();
          dismiss();
        };

        const handleMapMoveEnd = (): void => {
          updateZoomClass();
          repositionDetourMarkers();
          if (pendingPopupClamp) {
            pendingPopupClamp = false;
            schedulePopupPan();
          }
        };
        const handleMapZoomEnd = (): void => {
          // Re-clamp popups after zoom gestures and fit animations settle.
          if (popupOpen || legPopupOpen) {
            schedulePopupPan();
          }
        };
        const handleZoom = (): void => {
          updateZoomClass();
        };

        map.on("error", handleMapError);
        map.on("load", handleMapLoad);
        map.on("style.load", handleStyleLoad);
        map.on("styleimagemissing", handleStyleImageMissing);
        map.on("idle", handleIdle);
        map.on("click", handleMapClick);
        map.on("zoom", handleZoom);
        map.on("zoomend", handleMapZoomEnd);
        map.on("moveend", handleMapMoveEnd);
        map.on("click", LEG_INTERACTIVE_LAYERS, handleLegLayerClick);
        map.on("mousemove", LEG_INTERACTIVE_LAYERS, handleLegLayerMove);
        map.on("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerLeave);
        map.on("mouseenter", LEG_INTERACTIVE_LAYERS, handleLegLayerEnter);
        map.on("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerExit);
        layerEventsBound = true;

        const handleWebglContextLost = (event: Event): void => {
          event.preventDefault();
          emitOffline();
        };
        map
          .getCanvas()
          .addEventListener("webglcontextlost", handleWebglContextLost);

        // Theme switches swap between OpenFreeMap light and dark vector styles.
        const handleThemeMutation = (): void => {
          if (disposed) {
            return;
          }
          const nextUrl = styleUrlForFinish(currentFinish(doc));
          if (nextUrl === activeStyleUrl) {
            return;
          }
          activeStyleUrl = nextUrl;
          styleLoaded = false;
          routeLayersInstalled = false;
          try {
            map.setStyle(nextUrl, { diff: false });
          } catch {
            emitOffline();
          }
        };
        if (typeof MutationObserver !== "undefined") {
          themeObserver = new MutationObserver(handleThemeMutation);
          themeObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ["data-finish"],
          });
        }

        const onResize = (): void => {
          if (disposed || !hasUsableSize()) {
            return;
          }
          map.resize();
          syncPopupMaxWidths();
          if (pendingFitTarget === "detour" && detourBounds !== null) {
            fitToBounds(detourBounds, false, "detour");
          } else if (pendingFitTarget === "focus" && scopeBounds !== null) {
            fitToBounds(scopeBounds, false, "focus");
          } else if (pendingFitTarget === "all") {
            fitToBounds(allBounds, false, "all");
          }
          if (pendingSearchFly !== null) {
            flyToSearch(pendingSearchFly);
          }
          updateZoomClass();
          repositionSearchMarker();
          schedulePopupPan();
        };
        const abort = new AbortController();
        bindPinMenu(node, abort.signal, ({ x, y }) => {
          const location = map.unproject([x, y]);
          const coords = validCoordinates(location.lat, location.lng);
          if (coords) {
            offer(StreetMapMessage.Locate(coords));
          }
        });
        // Escape closes the selected visit along with the native popup.
        doc.addEventListener(
          "keydown",
          (event) => {
            if (
              event.key !== "Escape" ||
              doc.querySelector("dialog[open]") !== null
            ) {
              return;
            }
            if (legPopupOpen) {
              closeLegPopup();
              return;
            }
            if (popupOpen || lastSelectedId !== "") {
              closePopupFromUser();
            }
          },
          { signal: abort.signal },
        );
        if (typeof ResizeObserver === "undefined") {
          win?.addEventListener("resize", onResize, { signal: abort.signal });
        } else {
          observer = new ResizeObserver(onResize);
          observer.observe(node);
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true;
            observer?.disconnect();
            observer = null;
            themeObserver?.disconnect();
            themeObserver = null;
            abort.abort();
            map.off("error", handleMapError);
            map.off("load", handleMapLoad);
            map.off("style.load", handleStyleLoad);
            map.off("styleimagemissing", handleStyleImageMissing);
            map.off("idle", handleIdle);
            map.off("click", handleMapClick);
            map.off("zoom", handleZoom);
            map.off("zoomend", handleMapZoomEnd);
            map.off("moveend", handleMapMoveEnd);
            map.off("click", LEG_INTERACTIVE_LAYERS, handleLegLayerClick);
            map.off("mousemove", LEG_INTERACTIVE_LAYERS, handleLegLayerMove);
            map.off("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerLeave);
            map.off("mouseenter", LEG_INTERACTIVE_LAYERS, handleLegLayerEnter);
            map.off("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerExit);
            map
              .getCanvas()
              .removeEventListener("webglcontextlost", handleWebglContextLost);
            if (popupPanFrame && win) {
              win.cancelAnimationFrame(popupPanFrame);
              popupPanFrame = 0;
            }
            for (const record of markerRecords.values()) {
              record.marker.remove();
            }
            markerRecords.clear();
            removeDetourMarkers();
            if (searchMarker !== null) {
              searchMarker.remove();
              searchMarker = null;
              searchMarkerElement = null;
              searchLabelElement = null;
            }
            if (legPopup !== null) {
              legPopup.remove();
              legPopup = null;
            }
            legPopupOpen = false;
            legPopupContentKey = "";
            activeLegId = "";
            hoveredLegId = "";
            if (popup !== null) {
              popup.remove();
              popup = null;
            }
            popupOpen = false;
            map.remove();
          }),
        );

        function fitToBounds(
          bounds: ViewBounds | null,
          animate: boolean,
          target: FitTarget,
        ): void {
          if (disposed) {
            return;
          }
          if (!hasUsableSize()) {
            pendingFitTarget = target;
            return;
          }
          pendingFitTarget = "none";
          pendingPopupClamp = true;
          if (bounds === null) {
            map.jumpTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM });
            return;
          }
          const padding = fitPaddingForWidth(
            node.clientWidth,
            node.clientHeight,
          );
          const maxZoom =
            target === "focus" || target === "detour"
              ? SCOPE_FIT_MAX_ZOOM
              : ALL_FIT_MAX_ZOOM;
          const duration =
            target === "detour" ? FLY_DURATION_MS : FOCUS_DURATION_MS;
          // Extra top headroom clears the search dock and Maybe-city readout pill.
          const topPad =
            target === "detour"
              ? Math.max(
                  padding.topLeft[1],
                  Math.min(148, Math.round(node.clientHeight * 0.28)),
                )
              : padding.topLeft[1];
          map.fitBounds(boundsToLngLatBounds(bounds), {
            padding: {
              top: topPad,
              left: padding.topLeft[0],
              bottom: padding.bottomRight[1],
              right: padding.bottomRight[0],
            },
            maxZoom,
            duration: animate && !reducedMotion() ? duration : 0,
          });
          repositionSearchMarker();
          repositionDetourMarkers();
        }

        function closePopupProgrammatically(): void {
          if (!popupOpen) {
            return;
          }
          if (popup !== null) {
            popup.remove();
          }
          popupOpen = false;
          popupKey = "";
          popupLatLngKey = "";
        }

        function closePopupFromUser(): void {
          closePopupProgrammatically();
          if (lastSelectedId !== "") {
            lastSelectedId = "";
            offer(StreetMapMessage.Select({ id: "" }));
          }
        }

        function zoomToStreet(pin: ProjectedPin): void {
          const coords = validCoordinates(pin.lat, pin.lon);
          if (coords === null) {
            return;
          }
          const targetLon = alignLonToReference(
            coords.lon,
            map.getCenter().lng,
          );
          pendingPopupClamp = true;
          map.flyTo({
            center: [targetLon, coords.lat],
            zoom: STREET_ZOOM,
            duration: reducedMotion() ? 0 : FLY_DURATION_MS,
          });
        }

        function legMidpointLatLng(leg: ProjectedLeg): [number, number] {
          const fromLatLng = worldPointToLatLng({
            x: leg.fromX,
            y: leg.fromY,
          });
          const toLatLng = worldPointToLatLng({ x: leg.toX, y: leg.toY });
          if (leg.mode === "flight") {
            const arc = arcLatLngs(fromLatLng, toLatLng);
            const mid = arc[Math.floor(arc.length / 2)] ?? fromLatLng;
            return [mid[1], mid[0]];
          }
          const centerLon = map.getCenter().lng;
          const fromLon = alignLonToReference(fromLatLng[1], centerLon);
          const toLon = alignLonToReference(toLatLng[1], fromLon);
          return [(fromLon + toLon) / 2, (fromLatLng[0] + toLatLng[0]) / 2];
        }

        function buildLegPopupContent(leg: ProjectedLeg): HTMLElement {
          const { from, to } = legEndpoints(leg);
          const fromLabel = legLabel(leg.fromLabel, LEG_ORIGIN_FALLBACK);
          const toLabel = legLabel(leg.toLabel, LEG_DESTINATION_FALLBACK);
          const distance = leg.distanceKm ?? distanceKm(from, to);
          const minutes =
            leg.estimatedMin ?? estimateLegMinutes(distance, leg.mode);
          const root = doc.createElement("article");
          root.className = LEG_POPUP_CLASS;
          root.setAttribute("role", "group");
          root.setAttribute(
            "aria-label",
            `Route leg from ${fromLabel} to ${toLabel}`,
          );

          const header = doc.createElement("header");
          header.className = "street-popup__head";
          const kicker = doc.createElement("span");
          kicker.className = "street-popup__kicker";
          kicker.textContent = `${modeEmoji(leg.mode)} ${modeLabel(leg.mode)}`;
          const closeButton = doc.createElement("button");
          closeButton.type = "button";
          closeButton.className = "street-popup__close";
          closeButton.setAttribute("aria-label", "Close route leg");
          closeButton.appendChild(createPopupIcon(doc, "close"));
          closeButton.addEventListener("click", closeLegPopup);
          header.append(kicker, closeButton);

          const title = doc.createElement("h3");
          title.className = "street-popup__title";
          title.textContent = `${fromLabel}${LEG_ROUTE_ARROW}${toLabel}`;

          const meta = doc.createElement("p");
          meta.className = "street-popup__meta";
          meta.textContent = `${formatDistance(distance)}${LEG_DISTANCE_SEPARATOR}${LEG_ESTIMATE_PREFIX}${formatDurationMin(minutes)}${LEG_ESTIMATE_SUFFIX}`;

          const actions = doc.createElement("div");
          actions.className = "street-popup__actions";
          const googleLink = doc.createElement("a");
          googleLink.className =
            "street-popup__action street-popup__action--primary";
          googleLink.href = googleLegUrl(from, to, leg.mode);
          googleLink.target = "_blank";
          googleLink.rel = "noopener noreferrer";
          googleLink.setAttribute(
            "aria-label",
            `Directions from ${fromLabel} to ${toLabel} in Google Maps`,
          );
          googleLink.appendChild(createPopupIcon(doc, "external"));
          const googleText = doc.createElement("span");
          googleText.textContent = LEG_ACTION_GOOGLE;
          googleLink.appendChild(googleText);

          const appleLink = doc.createElement("a");
          appleLink.className = "street-popup__action";
          appleLink.href = appleLegUrl(from, to, leg.mode);
          appleLink.target = "_blank";
          appleLink.rel = "noopener noreferrer";
          appleLink.setAttribute(
            "aria-label",
            `Directions from ${fromLabel} to ${toLabel} in Apple Maps`,
          );
          appleLink.appendChild(createPopupIcon(doc, "external"));
          const appleText = doc.createElement("span");
          appleText.textContent = LEG_ACTION_APPLE;
          appleLink.appendChild(appleText);

          const zoomButton = doc.createElement("button");
          zoomButton.type = "button";
          zoomButton.className = "street-popup__action";
          zoomButton.appendChild(createPopupIcon(doc, "street"));
          const zoomText = doc.createElement("span");
          zoomText.textContent = LEG_ACTION_ZOOM;
          zoomButton.appendChild(zoomText);
          zoomButton.addEventListener("click", () => zoomToLeg(leg));

          actions.append(googleLink, appleLink, zoomButton);
          root.append(header, title, meta, actions);
          return root;
        }

        function zoomToLeg(leg: ProjectedLeg): void {
          const { from, to } = legEndpoints(leg);
          const centerLon = map.getCenter().lng;
          const fromLon = alignLonToReference(from.lon, centerLon);
          const toLon = alignLonToReference(to.lon, fromLon);
          closeLegPopup();
          const bounds: ViewBounds = {
            south: Math.min(from.lat, to.lat),
            north: Math.max(from.lat, to.lat),
            west: Math.min(fromLon, toLon),
            east: Math.max(fromLon, toLon),
          };
          if (!hasUsableSize()) {
            pendingFitTarget = "focus";
            return;
          }
          pendingPopupClamp = true;
          map.fitBounds(boundsToLngLatBounds(bounds), {
            padding: LEG_FIT_PADDING,
            maxZoom: FIT_MAX_ZOOM,
            duration: reducedMotion() ? 0 : FOCUS_DURATION_MS,
          });
        }

        function closeLegPopup(): void {
          if (legPopup !== null && legPopupOpen) {
            legPopup.remove();
          }
          legPopupOpen = false;
          legPopupContentKey = "";
          legPopupSelectedId = "";
          suppressedPopupSelection = "";
          activeLegId = "";
          refreshLegHighlights();
        }

        function syncLegPopup(nextLegs: readonly ProjectedLeg[]): void {
          if (!legPopupOpen) {
            return;
          }
          const activeLeg = nextLegs.find((leg) => leg.id === activeLegId);
          if (activeLeg === undefined) {
            closeLegPopup();
            return;
          }
          const contentKey = legPopupContentKeyFor(activeLeg);
          if (contentKey === legPopupContentKey || legPopup === null) {
            return;
          }
          legPopup
            .setLngLat(legMidpointLatLng(activeLeg))
            .setDOMContent(buildLegPopupContent(activeLeg));
          legPopupContentKey = contentKey;
          schedulePopupPan();
        }

        function buildPopupContent(
          trip: Trip,
          pin: ProjectedPin,
          group: ProjectedPinGroup | undefined,
          selectedId: string,
        ): HTMLElement {
          const visitCount = group?.visitIds.length ?? pin.visitIds.length;
          const details = describeProjectedPin(
            trip,
            pin,
            selectedId,
            visitCount,
          );
          const root = doc.createElement("article");
          root.className = `street-popup street-popup--${pin.role}`;
          root.setAttribute("role", "group");
          root.setAttribute("aria-label", `Place details for ${details.title}`);

          const header = doc.createElement("header");
          header.className = "street-popup__head";
          const kicker = doc.createElement("span");
          kicker.className = "street-popup__kicker";
          kicker.textContent = details.kicker;
          const closeButton = doc.createElement("button");
          closeButton.type = "button";
          closeButton.className = "street-popup__close";
          closeButton.setAttribute("aria-label", "Close place details");
          closeButton.appendChild(createPopupIcon(doc, "close"));
          closeButton.addEventListener("click", closePopupFromUser);
          header.append(kicker, closeButton);

          const title = doc.createElement("h3");
          title.className = "street-popup__title";
          title.textContent = details.title;
          root.append(header, title);

          if (details.visit !== "") {
            const visit = doc.createElement("p");
            visit.className = "street-popup__visit";
            visit.textContent = details.visit;
            root.append(visit);
          }
          if (details.meta !== "") {
            const meta = doc.createElement("p");
            meta.className = "street-popup__meta";
            meta.textContent = details.meta;
            root.append(meta);
          }
          if (details.note !== "") {
            const note = doc.createElement("p");
            note.className = "street-popup__note";
            note.textContent = details.note;
            root.append(note);
          }
          if (details.address !== "") {
            const address = doc.createElement("p");
            address.className = "street-popup__address";
            address.textContent = details.address;
            root.append(address);
          }

          const actions = doc.createElement("div");
          actions.className = "street-popup__actions";
          const zoomButton = doc.createElement("button");
          zoomButton.type = "button";
          zoomButton.className = "street-popup__action";
          zoomButton.appendChild(createPopupIcon(doc, "street"));
          const zoomText = doc.createElement("span");
          zoomText.textContent = "Zoom to street";
          zoomButton.appendChild(zoomText);
          zoomButton.addEventListener("click", () => zoomToStreet(pin));

          const directions = doc.createElement("a");
          directions.className =
            "street-popup__action street-popup__action--primary";
          directions.href = details.directions;
          directions.target = "_blank";
          directions.rel = "noopener noreferrer";
          directions.setAttribute(
            "aria-label",
            `Directions to ${details.title} in Google Maps`,
          );
          directions.appendChild(createPopupIcon(doc, "external"));
          const directionsText = doc.createElement("span");
          directionsText.textContent = PLACE_ACTION_GOOGLE;
          directions.appendChild(directionsText);

          const placeCoords = validCoordinates(pin.lat, pin.lon) ?? {
            lat: 0,
            lon: 0,
          };
          const apple = doc.createElement("a");
          apple.className = "street-popup__action";
          apple.href = applePlaceUrl(
            placeCoords.lat,
            placeCoords.lon,
            details.title,
          );
          apple.target = "_blank";
          apple.rel = "noopener noreferrer";
          apple.setAttribute(
            "aria-label",
            `Open ${details.title} in Apple Maps`,
          );
          apple.appendChild(createPopupIcon(doc, "external"));
          const appleText = doc.createElement("span");
          appleText.textContent = PLACE_ACTION_APPLE;
          apple.appendChild(appleText);
          actions.append(zoomButton, directions, apple);
          root.append(actions);
          return root;
        }

        function popupKeyFor(
          trip: Trip,
          pin: ProjectedPin,
          group: ProjectedPinGroup | undefined,
          selectedId: string,
        ): string {
          const details = describeProjectedPin(
            trip,
            pin,
            selectedId,
            group?.visitIds.length ?? pin.visitIds.length,
          );
          return JSON.stringify([
            pin.id,
            selectedId,
            pin.role,
            details.kicker,
            details.title,
            details.visit,
            details.note,
            details.address,
            details.meta,
            details.directions,
          ]);
        }

        // Pan just enough to keep the whole popup inside the visible map pane.
        function clampPopupIntoView(): void {
          popupPanFrame = 0;
          if (disposed || (!popupOpen && !legPopupOpen)) {
            return;
          }
          const popupElement =
            legPopupOpen && legPopup !== null
              ? legPopup.getElement()
              : popup !== null
                ? popup.getElement()
                : undefined;
          if (popupElement === undefined) {
            return;
          }
          if (map.isMoving()) {
            pendingPopupClamp = true;
            return;
          }
          const mapRect = node.getBoundingClientRect();
          if (mapRect.width <= 0 || mapRect.height <= 0) {
            return;
          }
          const compact = mapRect.height < POPUP_COMPACT_HEIGHT;
          const sidePad = compact
            ? Math.min(
                POPUP_COMPACT_SIDE_PADDING,
                mapRect.width * POPUP_COMPACT_SIDE_RATIO,
              )
            : POPUP_PADDING_SIDE;
          // Keep the readout clear of the sticky search dock at the top and map switches at the bottom.
          const dockTopPad = RESERVED_TOP + POPUP_DOCK_GAP;
          const dockBottomPad = RESERVED_BOTTOM + POPUP_DOCK_GAP;
          const topPad = compact
            ? Math.min(
                POPUP_PADDING_TOP,
                Math.max(dockTopPad, mapRect.height * POPUP_COMPACT_TOP_RATIO),
              )
            : POPUP_PADDING_TOP;
          const bottomPad = compact
            ? Math.min(
                POPUP_PADDING_BOTTOM,
                Math.max(
                  dockBottomPad,
                  mapRect.height * POPUP_COMPACT_BOTTOM_RATIO,
                ),
              )
            : POPUP_PADDING_BOTTOM;
          const availableHeight = Math.max(
            POPUP_MIN_VISIBLE_HEIGHT,
            mapRect.height - topPad - bottomPad,
          );
          const popupContent =
            popupElement.querySelector<HTMLElement>(".street-popup");
          if (popupContent !== null) {
            popupContent.style.maxHeight = `${Math.floor(availableHeight)}px`;
          }
          const rect = popupElement.getBoundingClientRect();
          const availableWidth = mapRect.width - sidePad * 2;
          const fitSlotHeight = mapRect.height - topPad - bottomPad;
          const canFitHorizontally =
            rect.width <= availableWidth + POPUP_PAN_EPSILON_PX;
          const canFitVertically =
            rect.height <= fitSlotHeight + POPUP_PAN_EPSILON_PX;
          let dx = 0;
          let dy = 0;
          // MapLibre panBy moves map content by the offset, so clamp by shifting the popup toward the pane.
          if (canFitHorizontally) {
            if (rect.left < mapRect.left + sidePad) {
              dx = mapRect.left + sidePad - rect.left;
            } else if (rect.right > mapRect.right - sidePad) {
              dx = mapRect.right - sidePad - rect.right;
            }
          }
          if (canFitVertically) {
            if (rect.top < mapRect.top + topPad) {
              dy = mapRect.top + topPad - rect.top;
            } else if (rect.bottom > mapRect.bottom - bottomPad) {
              dy = mapRect.bottom - bottomPad - rect.bottom;
            }
          }
          if (
            Math.abs(dx) >= POPUP_PAN_EPSILON_PX ||
            Math.abs(dy) >= POPUP_PAN_EPSILON_PX
          ) {
            map.panBy([Math.round(dx), Math.round(dy)], {
              duration: reducedMotion() ? 0 : FOCUS_DURATION_MS,
            });
          }
        }

        function schedulePopupPan(): void {
          if (!win) {
            clampPopupIntoView();
            return;
          }
          if (popupPanFrame) {
            win.cancelAnimationFrame(popupPanFrame);
          }
          popupPanFrame = win.requestAnimationFrame(clampPopupIntoView);
        }

        function syncPopup(trip: Trip, selectedId: string): void {
          lastSelectedId = selectedId;
          const selectedPin =
            selectedId === ""
              ? undefined
              : pins.find(
                  (pin) =>
                    pin.id === selectedId || pin.visitIds.includes(selectedId),
                );
          const legSelectionSettled =
            legPopupOpen && selectedId === legPopupSelectedId;
          if (
            selectedPin === undefined ||
            selectedId === suppressedPopupSelection ||
            legSelectionSettled
          ) {
            if (popupOpen) {
              closePopupProgrammatically();
            }
            lastPopupPinId = "";
            popupKey = "";
            popupLatLngKey = "";
            return;
          }
          if (suppressedPopupSelection !== "") {
            suppressedPopupSelection = "";
          }
          if (legPopupOpen) {
            closeLegPopup();
          }
          const group = pinGroups.find((candidate) =>
            candidate.pins.some((pin) => pin.id === selectedPin.id),
          );
          const key = popupKeyFor(trip, selectedPin, group, selectedId);
          const latlng = worldPointToLatLng({
            x: selectedPin.x,
            y: selectedPin.y,
          });
          const lngLat: [number, number] = [latlng[1], latlng[0]];
          const latlngKey = `${latlng[0].toFixed(5)}:${latlng[1].toFixed(5)}`;
          const pinChanged = lastPopupPinId !== selectedPin.id;
          lastPopupPinId = selectedPin.id;

          if (popup === null) {
            popup = new Api.Popup({
              closeButton: false,
              closeOnClick: false,
              closeOnMove: false,
              focusAfterOpen: false,
              maxWidth: `${popupMaxWidthForCanvas(node.clientWidth)}px`,
              className: "street-popup-shell",
              offset: POPUP_OFFSET_PX,
            });
          } else {
            syncPopupMaxWidths();
          }

          if (!popupOpen) {
            popup
              .setLngLat(lngLat)
              .setDOMContent(
                buildPopupContent(trip, selectedPin, group, selectedId),
              )
              .addTo(map);
            popupOpen = true;
            popupKey = key;
            popupLatLngKey = latlngKey;
            schedulePopupPan();
            return;
          }
          const contentChanged = key !== popupKey;
          const locationChanged = latlngKey !== popupLatLngKey;
          if (contentChanged) {
            popup.setDOMContent(
              buildPopupContent(trip, selectedPin, group, selectedId),
            );
            popupKey = key;
          }
          if (locationChanged || pinChanged) {
            popup.setLngLat(lngLat);
            popupLatLngKey = latlngKey;
          }
          if (contentChanged || locationChanged || pinChanged) {
            schedulePopupPan();
          }
        }

        // Diffs visible legs and publishes them to native MapLibre GeoJSON sources.
        function syncLegs(nextLegs: readonly ProjectedLeg[]): void {
          visibleLegs = nextLegs;
          publishLegData();
          syncLegPopup(nextLegs);
        }

        function removeDetourMarkers(): void {
          for (const record of detourMarkers) {
            record.marker.remove();
          }
          detourMarkers = [];
        }

        function createDetourMarkerElement(): DetourMarkerParts {
          const element = doc.createElement("div");
          element.className = "street-detour-marker";
          element.style.width = `${DETOUR_MARKER_BOX}px`;
          element.style.height = `${DETOUR_MARKER_BOX}px`;
          element.style.zIndex = String(DETOUR_MARKER_Z);
          element.setAttribute("role", "note");
          const pin = doc.createElement("span");
          pin.className = "street-detour-pin";
          pin.setAttribute("aria-hidden", "true");
          const readout = doc.createElement("span");
          readout.className = "street-detour-readout";
          const label = doc.createElement("span");
          label.className = "street-detour-label";
          const delta = doc.createElement("span");
          delta.className = "street-detour-delta";
          readout.append(label, delta);
          element.append(pin, readout);
          return { element, label, delta };
        }

        function applyDetourMarkerContent(
          record: DetourMarkerRecord,
          spec: StreetDetourStopMarker,
        ): void {
          record.label.textContent = spec.label;
          record.delta.textContent = spec.delta;
          record.delta.hidden = spec.delta === "";
          record.element.setAttribute(
            "aria-label",
            spec.delta === ""
              ? spec.label
              : `${spec.label}${LEG_DISTANCE_SEPARATOR}${spec.delta}`,
          );
        }

        function updateDetourMarkers(detour: StreetDetour): void {
          const specs = detourStopMarkers(detour);
          const existing = new Map<string, DetourMarkerRecord>();
          for (const record of detourMarkers) {
            existing.set(record.key, record);
          }
          const nextRecords: DetourMarkerRecord[] = [];
          const referenceLon = map.getCenter().lng;
          for (const spec of specs) {
            const alignedLon = alignLonToReference(spec.lon, referenceLon);
            let record = existing.get(spec.key);
            if (record === undefined) {
              const parts = createDetourMarkerElement();
              const marker = new Api.Marker({
                element: parts.element,
                anchor: "center",
                subpixelPositioning: true,
                opacity: 1,
              })
                .setLngLat([alignedLon, spec.lat])
                .addTo(map);
              record = {
                key: spec.key,
                marker,
                element: parts.element,
                label: parts.label,
                delta: parts.delta,
                lat: spec.lat,
                lon: spec.lon,
              };
            } else {
              existing.delete(spec.key);
              record.marker.setLngLat([alignedLon, spec.lat]);
              record.lat = spec.lat;
              record.lon = spec.lon;
            }
            applyDetourMarkerContent(record, spec);
            nextRecords.push(record);
          }
          for (const stale of existing.values()) {
            stale.marker.remove();
          }
          detourMarkers = nextRecords;
        }

        function repositionDetourMarkers(): void {
          if (detourMarkers.length === 0) {
            return;
          }
          const referenceLon = map.getCenter().lng;
          for (const record of detourMarkers) {
            const aligned = alignLonToReference(record.lon, referenceLon);
            const current = record.marker.getLngLat();
            if (
              Math.abs(current.lng - aligned) > COORD_EPSILON ||
              Math.abs(current.lat - record.lat) > COORD_EPSILON
            ) {
              record.marker.setLngLat([aligned, record.lat]);
            }
          }
        }

        // Renders the ephemeral detour ghost and reports whether a new candidate just appeared.
        function syncDetour(nextDetour: StreetDetour | null): boolean {
          const key = detourCandidateKeyFor(nextDetour);
          const newCandidate = nextDetour !== null && key !== lastDetourKey;
          lastDetourKey = key;
          currentDetour = nextDetour;
          if (nextDetour === null) {
            removeDetourMarkers();
            detourBounds = null;
            publishDetourData();
            return false;
          }
          const points = detourLinePoints(nextDetour, map.getCenter().lng);
          detourBounds = points === null ? null : boundsFromLatLons(points);
          if (points === null) {
            removeDetourMarkers();
            publishDetourData();
            return false;
          }
          updateDetourMarkers(nextDetour);
          publishDetourData();
          return newCandidate && detourBounds !== null;
        }

        function applyMarkerElementState(
          record: MarkerRecord,
          group: ProjectedPinGroup,
          pinSize: number,
          focusedScope: boolean,
        ): void {
          const active = group.selectedId !== null;
          const label = pinGroupLabel(group);
          const primaryPin = group.primaryPin;
          const ideaLabel =
            group.role === "idea" ? projectedPinLabel(primaryPin) : "";
          const labelPinned =
            group.role === "idea" &&
            ideaLabel !== "" &&
            (pinIsNearby(primaryPin) ||
              (group.inScope && focusedScope) ||
              active);
          const signature = JSON.stringify([
            group.role,
            group.number ?? null,
            group.inScope,
            active,
            label,
            labelPinned,
            pinSize,
            primaryPin.color ?? null,
            primaryPin.emoji ?? null,
            primaryPin.kind ?? null,
          ]);
          if (record.renderedSignature === signature) {
            return;
          }
          record.renderedSignature = signature;
          fillPinDisc(doc, record.disc, group);
          record.element.style.zIndex = String(markerZOffset(group));
          record.element.style.width = `${pinSize}px`;
          record.element.style.height = `${pinSize}px`;
          if (group.role === "idea") {
            if (record.label.textContent !== ideaLabel) {
              record.label.textContent = ideaLabel;
            }
            if (record.label.parentElement !== record.element) {
              record.element.appendChild(record.label);
            }
          } else if (record.label.parentElement !== null) {
            record.label.remove();
          }
          record.element.setAttribute("aria-label", label);
          record.element.setAttribute("title", label);
          record.element.setAttribute(
            "aria-pressed",
            active ? "true" : "false",
          );
          record.element.setAttribute("data-role", group.role);
          record.element.setAttribute(
            "data-in-scope",
            group.inScope ? "true" : "false",
          );
          record.element.classList.toggle("street-marker--selected", active);
          record.element.classList.toggle(
            "street-marker--out-of-scope",
            !group.inScope,
          );
          record.element.classList.toggle(
            "street-marker--stay",
            group.role === "stay",
          );
          record.element.classList.toggle(
            "street-marker--idea",
            group.role === "idea",
          );
          record.element.classList.toggle(
            "street-marker--idea-labeled",
            labelPinned,
          );
          record.element.classList.toggle(
            "street-marker--ghost",
            group.role === "option-inactive",
          );
          record.element.style.opacity = String(
            pinOpacity({ role: group.role, inScope: group.inScope }),
          );
          const containerWidth = node.clientWidth;
          if (group.role === "idea" && containerWidth > 0) {
            const projected = map.project([group.lon, group.lat]);
            record.element.classList.toggle(
              "street-marker--label-left",
              projected.x > containerWidth - IDEA_LABEL_FLIP_MARGIN,
            );
          }
        }

        // Diffs markers in place by pin.id so title/meta/scope/number updates never recreate DOM nodes.
        function syncMarkers(
          nextPins: readonly ProjectedPin[],
          selectedId: string,
          scopeId: string,
        ): void {
          pinGroups = groupProjectedPins(nextPins, selectedId);
          const focusedScope = scopeId !== "";
          const pinSize =
            node.clientWidth > 0 && node.clientWidth <= COMPACT_MAP_WIDTH
              ? COMPACT_ICON_SIZE
              : ICON_SIZE;
          const sizeChanged = pinSize !== lastPinSize;
          if (sizeChanged) {
            lastPinSize = pinSize;
            node.style.setProperty("--street-pin-size", `${pinSize - 2}px`);
          }

          const nextKeys = new Set(pinGroups.map((group) => group.key));
          for (const [key, record] of markerRecords) {
            if (!nextKeys.has(key)) {
              record.marker.remove();
              markerRecords.delete(key);
            }
          }

          for (const group of pinGroups) {
            const existing = markerRecords.get(group.key);
            if (existing !== undefined) {
              existing.group = group;
              const current = existing.marker.getLngLat();
              if (
                Math.abs(current.lat - group.lat) > COORD_EPSILON ||
                Math.abs(current.lng - group.lon) > COORD_EPSILON
              ) {
                existing.marker.setLngLat([group.lon, group.lat]);
              }
              if (sizeChanged) {
                existing.element.style.width = `${pinSize}px`;
                existing.element.style.height = `${pinSize}px`;
                existing.renderedSignature = "";
              }
              applyMarkerElementState(existing, group, pinSize, focusedScope);
              continue;
            }

            const element = doc.createElement("div");
            element.className = "street-marker";
            element.style.width = `${pinSize}px`;
            element.style.height = `${pinSize}px`;
            element.tabIndex = 0;
            const disc = doc.createElement("span");
            disc.setAttribute("aria-hidden", "true");
            fillPinDisc(doc, disc, group);
            const labelEl = doc.createElement("span");
            labelEl.className = "street-pin-label";
            labelEl.setAttribute("aria-hidden", "true");
            element.appendChild(disc);
            const marker = new Api.Marker({
              element,
              anchor: "center",
              subpixelPositioning: true,
            })
              .setLngLat([group.lon, group.lat])
              .addTo(map);
            const record: MarkerRecord = {
              marker,
              element,
              disc,
              label: labelEl,
              group,
              renderedSignature: "",
            };
            const activate = (): void => {
              suppressedPopupSelection = "";
              offer(StreetMapMessage.Select({ id: record.group.targetId }));
            };
            marker.on("click", activate);
            element.addEventListener("keydown", (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activate();
              }
            });
            applyMarkerElementState(record, group, pinSize, focusedScope);
            markerRecords.set(group.key, record);
          }
        }

        function setSearchTooltip(label: string): void {
          if (searchLabelElement === null || searchMarkerElement === null) {
            return;
          }
          searchLabelElement.textContent = label;
          searchMarkerElement.classList.toggle(
            "street-search-marker--labeled",
            label !== "",
          );
        }

        function repositionSearchMarker(): void {
          if (searchMarker === null || searchCoords === null) {
            return;
          }
          const aligned = alignLonToReference(
            searchCoords.lon,
            map.getCenter().lng,
          );
          const current = searchMarker.getLngLat();
          if (Math.abs(current.lng - aligned) > COORD_EPSILON) {
            searchMarker.setLngLat([aligned, searchCoords.lat]);
          }
        }

        function flyToSearch(coords: LatLon): void {
          if (!hasUsableSize()) {
            pendingSearchFly = coords;
            return;
          }
          pendingSearchFly = null;
          const aligned = alignLonToReference(coords.lon, map.getCenter().lng);
          pendingPopupClamp = true;
          map.flyTo({
            center: [aligned, coords.lat],
            zoom: Math.max(map.getZoom(), SEARCH_ZOOM),
            duration: reducedMotion() ? 0 : FLY_DURATION_MS,
          });
        }

        function cancelSearch(): void {
          pendingSearchFly = null;
          if (searchMarker !== null) {
            searchMarker.remove();
            searchMarker = null;
          }
          searchMarkerElement = null;
          searchLabelElement = null;
          searchCoords = null;
          searchCoordKey = "";
          searchLabel = "";
        }

        function syncSearch(
          lat: number | null,
          lon: number | null,
          label: string,
        ): void {
          const coords = validCoordinates(lat, lon);
          if (coords === null) {
            cancelSearch();
            return;
          }
          const trimmed = label.trim();
          const coordKey = `${coords.lat.toFixed(6)}:${coords.lon.toFixed(6)}`;
          if (searchMarker !== null && searchCoordKey === coordKey) {
            searchCoords = coords;
            if (trimmed !== searchLabel) {
              searchLabel = trimmed;
              setSearchTooltip(trimmed);
            }
            repositionSearchMarker();
            return;
          }
          const coordsChanged =
            searchMarker === null || searchCoordKey !== coordKey;
          searchCoords = coords;
          searchCoordKey = coordKey;
          const aligned = alignLonToReference(coords.lon, map.getCenter().lng);
          if (searchMarker === null) {
            const element = doc.createElement("div");
            element.className = "street-search-marker";
            element.style.width = `${SEARCH_ICON_SIZE}px`;
            element.style.height = `${SEARCH_ICON_SIZE}px`;
            element.style.zIndex = String(SEARCH_MARKER_Z);
            const pin = doc.createElement("span");
            pin.className = "street-search-pin";
            pin.setAttribute("aria-hidden", "true");
            const labelEl = doc.createElement("span");
            labelEl.className = "street-search-label";
            labelEl.setAttribute("aria-hidden", "true");
            element.append(pin, labelEl);
            searchMarkerElement = element;
            searchLabelElement = labelEl;
            searchMarker = new Api.Marker({
              element,
              anchor: "center",
              subpixelPositioning: true,
              opacity: 1,
            })
              .setLngLat([aligned, coords.lat])
              .addTo(map);
          } else {
            searchMarker.setLngLat([aligned, coords.lat]);
          }
          searchLabel = trimmed;
          setSearchTooltip(trimmed);
          if (coordsChanged) {
            flyToSearch(coords);
          }
        }

        function apply(args: typeof StreetMapMountArgs.Type): void {
          if (disposed) {
            return;
          }
          const previousScopeId = lastScopeId;
          const scopeChanged = args.scopeId !== lastScopeId;
          const scopeCleared =
            scopeChanged && args.scopeId === "" && previousScopeId !== "";
          const selectionCleared =
            args.selectedId === "" && lastSelectedId !== "";
          lastScopeId = args.scopeId;
          if (scopeCleared) {
            closePopupProgrammatically();
            closeLegPopup();
            if (args.selectedId !== "") {
              suppressedPopupSelection = args.selectedId;
            }
          } else if (scopeChanged && args.scopeId !== "") {
            suppressedPopupSelection = "";
          }
          if (selectionCleared) {
            closePopupProgrammatically();
            closeLegPopup();
          }
          if (args.zoomIn !== lastZoomIn) {
            lastZoomIn = args.zoomIn;
            pendingPopupClamp = true;
            map.zoomIn({ duration: ZOOM_BUTTON_DURATION_MS });
          }
          if (args.zoomOut !== lastZoomOut) {
            lastZoomOut = args.zoomOut;
            pendingPopupClamp = true;
            map.zoomOut({ duration: ZOOM_BUTTON_DURATION_MS });
          }

          const projection = buildMapProjection(args.trip, {
            scopeId: args.scopeId,
            showFlights: args.flights,
          });
          pins = projection.pins;

          const nextAllPoints: LatLon[] = [];
          const nextScopePoints: LatLon[] = [];
          for (const pin of projection.pins) {
            const pt = worldPointToLatLng({ x: pin.x, y: pin.y });
            const point: LatLon = { lat: pt[0], lon: pt[1] };
            nextAllPoints.push(point);
            if (pin.inScope) {
              nextScopePoints.push(point);
            }
          }
          for (const leg of projection.legs) {
            const fromPt = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
            const toPt = worldPointToLatLng({ x: leg.toX, y: leg.toY });
            const fromPoint: LatLon = { lat: fromPt[0], lon: fromPt[1] };
            const toPoint: LatLon = { lat: toPt[0], lon: toPt[1] };
            nextAllPoints.push(fromPoint, toPoint);
            if (leg.inScope) {
              nextScopePoints.push(fromPoint, toPoint);
            }
          }
          allBounds = boundsFromLatLons(nextAllPoints);
          scopeBounds = boundsFromLatLons(nextScopePoints);

          // Drop derived generic links when an explicit mode leg connects the same endpoints.
          const explicitLegPairs = new Set<string>();
          for (const leg of projection.legs) {
            if (
              !leg.id.startsWith("link:") &&
              leg.fromPlaceId &&
              leg.toPlaceId
            ) {
              explicitLegPairs.add(`${leg.fromPlaceId}->${leg.toPlaceId}`);
            }
          }
          const visibleLegsNext = resolveDerivedLegModes(
            projection.legs.filter((leg) => {
              if (
                !leg.id.startsWith("link:") ||
                !leg.fromPlaceId ||
                !leg.toPlaceId
              ) {
                return true;
              }
              return !explicitLegPairs.has(
                `${leg.fromPlaceId}->${leg.toPlaceId}`,
              );
            }),
            args.trip,
          );
          syncLegs(visibleLegsNext);
          const detourFitRequested = syncDetour(args.detour ?? null);
          syncMarkers(projection.pins, args.selectedId, args.scopeId);

          // Always close open popups when changing focus day/scope so stale cards never linger.
          if (scopeChanged) {
            closePopupProgrammatically();
            closeLegPopup();
            suppressedPopupSelection = args.selectedId;
            lastPopupPinId = "";
            popupKey = "";
            popupLatLngKey = "";
          }

          syncPopup(args.trip, args.selectedId);
          updateZoomClass();

          const nextCamera: MapCameraState = {
            hasLocations: projection.bounds !== null,
            flights: args.flights,
          };
          const fitRequested = args.fit !== lastFit;
          const fitFocusRequested = args.fitFocus !== lastFitFocus;
          const flightsChanged =
            cameraState !== null && cameraState.flights !== nextCamera.flights;
          if (fitRequested) {
            lastFit = args.fit;
          }
          if (fitFocusRequested) {
            lastFitFocus = args.fitFocus;
          }

          if (detourFitRequested && detourBounds !== null) {
            fitToBounds(detourBounds, true, "detour");
          } else if (fitFocusRequested && scopeBounds !== null) {
            fitToBounds(scopeBounds, true, "focus");
          } else if (scopeChanged) {
            if (args.scopeId !== "" && scopeBounds !== null) {
              fitToBounds(scopeBounds, true, "focus");
            } else if (args.scopeId === "" && allBounds !== null) {
              fitToBounds(allBounds, true, "all");
            } else if (
              shouldFitMapCamera(cameraState, nextCamera) ||
              fitRequested
            ) {
              fitToBounds(allBounds, fitRequested || flightsChanged, "all");
            }
          } else if (
            shouldFitMapCamera(cameraState, nextCamera) ||
            fitRequested
          ) {
            fitToBounds(allBounds, fitRequested || flightsChanged, "all");
          }
          cameraState = nextCamera;

          syncSearch(args.lat, args.lon, args.label);
        }

        apply(initialArgs);
        yield* Stream.runForEach(changes, (args) =>
          Effect.sync(() => apply(args)),
        );
      }),
    ),
);

export const StreetMap = Html.component({
  name: "StreetMap",
  props: StreetMapProps,
  model: StreetMapModel,
  message: StreetMapMessage,
  events: StreetMapEvents,
}).make({
  init: () => ({
    zoomIn: 0,
    zoomOut: 0,
    fit: 0,
    fitFocus: 0,
    legendOpen: false,
  }),
  update: {
    Select: ($, { id }) => $.emit(StreetMapEvents.Select({ id })),
    Locate: ($, { lat, lon }) => $.emit(StreetMapEvents.Locate({ lat, lon })),
    Offline: ($) => $.emit(StreetMapEvents.Offline()),
    ClickedZoomIn: ($) => $.evolve({ zoomIn: (value) => value + 1 }),
    ClickedZoomOut: ($) => $.evolve({ zoomOut: (value) => value + 1 }),
    ClickedFit: ($) => $.evolve({ fit: (value) => value + 1 }),
    ClickedFitFocus: ($) => $.evolve({ fitFocus: (value) => value + 1 }),
    ClickedToggleLegend: ($) => $.evolve({ legendOpen: (value) => !value }),
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const scopeId = h.props.scopeId;
    const projection = buildMapProjection(trip, {
      scopeId,
      showFlights: h.props.flights,
    });
    const showFitFocus = scopeId !== "" && projection.scopeBounds !== null;
    const title = trip.title.trim();
    const mapLabel = title === "" ? "Street map" : `Street map for ${title}`;
    const control = (
      label: string,
      key: string,
      message: StreetMapMessage,
      paths: readonly string[],
      extraClass?: string,
    ) =>
      h.button
        .key(key)
        .attr("type", "button")
        .class("street-control", extraClass)
        .attr("aria-label", label)
        .attr("title", label)
        .on("click", message)
        .children(
          h.svg
            .attrs({
              width: "16",
              height: "16",
              viewBox: "0 0 16 16",
              "aria-hidden": "true",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.6",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            })
            .children(paths.map((d) => h.path.attr("d", d))),
        );
    const legendDaySwatches = DAY_PALETTE.map((color, index) =>
      h.span
        .key(`legend-day-${index}`)
        .class("street-legend__day-dot")
        .style({ backgroundColor: color })
        .children(String(index + 1)),
    );
    const legendIdeaSwatches = AREA_PALETTE.map((color, index) =>
      h.span
        .key(`legend-area-${index}`)
        .class("street-legend__idea-dot")
        .style({ borderColor: color })
        .children(""),
    );
    const legendLines = LEGEND_MODES.map((mode) => {
      const dash = legDash(mode);
      const attrs: Record<string, string> = {
        x1: "2",
        y1: "5",
        x2: "26",
        y2: "5",
        stroke: legColor(mode),
        "stroke-width": "2.4",
        "stroke-linecap": "round",
      };
      if (dash !== undefined) {
        attrs["stroke-dasharray"] = dash;
      }
      return h.li
        .key(`legend-mode-${mode}`)
        .class("street-legend__line-row")
        .children(
          h.svg
            .class("street-legend__line")
            .attrs({
              width: "28",
              height: "10",
              viewBox: "0 0 28 10",
              "aria-hidden": "true",
            })
            .children(h.line.attrs(attrs)),
          h.span.children(`${modeEmoji(mode)} ${modeLabel(mode)}`),
        );
    });
    const legendCard = model.legendOpen
      ? h.div
          .class("street-map__legend-card")
          .attr("id", LEGEND_ID)
          .attrs({ role: "group", "aria-label": "Map legend" })
          .children(
            h.div.class("street-legend__title").children("Map legend"),
            h.div
              .class("street-legend__section")
              .children(
                h.div.class("street-legend__heading").children("Day stops"),
                h.div
                  .class("street-legend__swatches")
                  .children(legendDaySwatches),
              ),
            h.div
              .class("street-legend__section")
              .children(
                h.div.class("street-legend__heading").children("Loose ideas"),
                h.div
                  .class("street-legend__swatches")
                  .children(legendIdeaSwatches),
              ),
            h.div
              .class("street-legend__section")
              .children(
                h.div.class("street-legend__heading").children("Stays"),
                h.div
                  .class("street-legend__swatches")
                  .children(
                    h.span
                      .class("street-legend__stay-dot")
                      .attr("aria-hidden", "true")
                      .children("🏨"),
                  ),
              ),
            h.ul.class("street-legend__lines").children(legendLines),
          )
      : null;
    const legendToggle = h.button
      .key("legend-toggle")
      .attr("type", "button")
      .class("street-control", "street-map__legend-toggle")
      .attr(
        "aria-label",
        model.legendOpen ? "Hide map legend" : "Show map legend",
      )
      .attr("aria-expanded", model.legendOpen ? "true" : "false")
      .attr("aria-controls", LEGEND_ID)
      .attr("title", "Map legend")
      .on("click", StreetMapMessage.ClickedToggleLegend())
      .children(
        h.svg
          .attrs({
            width: "16",
            height: "16",
            viewBox: "0 0 16 16",
            "aria-hidden": "true",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
          .children(
            h.path.attr("d", "M3 4.2h1M6.4 4.2h6.6"),
            h.path.attr("d", "M3 8h1M6.4 8h6.6"),
            h.path.attr("d", "M3 11.8h1M6.4 11.8h6.6"),
          ),
      );
    return h.div.class("street-map").children(
      h.div
        .class("street-map__canvas")
        .attrs({ role: "region", "aria-label": mapLabel })
        .onMount(
          StreetMapMount({
            trip,
            selectedId: h.props.selectedId,
            scopeId,
            flights: h.props.flights,
            lat: h.props.lat,
            lon: h.props.lon,
            label: h.props.label,
            detour: h.props.detour ?? null,
            zoomIn: model.zoomIn,
            zoomOut: model.zoomOut,
            fit: model.fit,
            fitFocus: model.fitFocus,
          }),
        ),
      h.div.class("street-map__legend").children(legendCard, legendToggle),
      h.div
        .class("street-map__actions")
        .attrs({ role: "group", "aria-label": "Map controls" })
        .children(
          control("Zoom in", "zoom-in", StreetMapMessage.ClickedZoomIn(), [
            "M8 3v10",
            "M3 8h10",
          ]),
          control("Zoom out", "zoom-out", StreetMapMessage.ClickedZoomOut(), [
            "M3 8h10",
          ]),
          showFitFocus
            ? control(
                "Fit focus on map",
                "fit-focus",
                StreetMapMessage.ClickedFitFocus(),
                [
                  "M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11",
                  "M8 5.5v5",
                  "M5.5 8h5",
                ],
                "street-control--focus",
              )
            : null,
          control("Fit trip on map", "fit", StreetMapMessage.ClickedFit(), [
            "M2 6V2h4",
            "M10 2h4v4",
            "M14 10v4h-4",
            "M6 14H2v-4",
          ]),
        ),
      h.div
        .class("street-map__attribution")
        .children(
          h.span("© "),
          h.a
            .attr("href", OSM_COPYRIGHT_URL)
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer")
            .children("OpenStreetMap contributors"),
          h.span(" · "),
          h.a
            .attr("href", OPENFREEMAP_URL)
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer")
            .children("OpenFreeMap"),
          h.span(" · "),
          h.a
            .attr("href", OPENMAPTILES_URL)
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer")
            .children("OpenMapTiles"),
        ),
    );
  },
});
