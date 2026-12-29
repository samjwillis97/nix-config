import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Mode, Trip } from "./types.ts";
import { TripData } from "./ui.ts";
import type {
  Bounds,
  MapProjection,
  PinPlacement,
  ProjectedLeg,
  ProjectedPin,
  ProjectedPinRole,
  ScreenPoint,
  Size,
  View,
  WorldPoint,
} from "./geo.ts";
import {
  MAX_ZOOM,
  MIN_PIN_DISTANCE,
  WORLD_HEIGHT,
  WORLD_WIDTH,
  buildMapProjection,
  boundsOf,
  clamp,
  clampView,
  coverScale,
  fitPadding,
  fitView,
  layoutPins,
  minimumZoom,
  project,
  screenToWorld,
  shouldFitMapCamera,
  unproject,
  viewScale,
  worldToScreen,
  zoomViewAt,
} from "./geo.ts";
import {
  DraftPingSchema,
  PEER_POINTER_SVG_PATH,
  PeerCursorSchema,
  computeEdgeIndicator,
} from "./presence.ts";
import { bindPinMenu } from "./pinMenu.ts";
import { AREA_PALETTE, DAY_PALETTE, legColor, legDash, modeLabel } from "./mapsLinks.ts";
import {
  entryIconPrimitives,
  kindIconPrimitives,
  modeIconPrimitives,
  type IconPrimitive,
} from "./outline/icons.ts";
import "./map.css";

const ViewSchema = Schema.Struct({
  centerX: Schema.Number,
  centerY: Schema.Number,
  zoom: Schema.Number,
});
const PointerSchema = Schema.Struct({
  pointerId: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
});
const GestureSchema = Schema.Struct({
  startView: Schema.NullOr(ViewSchema),
  startX: Schema.Number,
  startY: Schema.Number,
  moved: Schema.Boolean,
  multi: Schema.Boolean,
  panPointerId: Schema.NullOr(Schema.Number),
  pinchStartDistance: Schema.Number,
  pinchStartZoom: Schema.Number,
  pinchAnchorX: Schema.Number,
  pinchAnchorY: Schema.Number,
});
const JourneyMapModel = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  view: Schema.NullOr(ViewSchema),
  dragging: Schema.Boolean,
  landPaths: Schema.NullOr(Schema.Array(Schema.String)),
  worldFailed: Schema.Boolean,
  hasLocations: Schema.Boolean,
  flights: Schema.Boolean,
  lastScopeId: Schema.String,
  lastDetourKey: Schema.String,
  lastSelectedKey: Schema.NullOr(Schema.String),
  pointers: Schema.Array(PointerSchema),
  gesture: GestureSchema,
  legendOpen: Schema.Boolean,
});
type MapModel = typeof JourneyMapModel.Type;
type GestureState = typeof GestureSchema.Type;
type PointerPosition = typeof PointerSchema.Type;

const JourneyMapEvents = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  DropPing: { lat: Schema.Number, lon: Schema.Number },
  SelectPing: { id: Schema.String },
  CursorMove: { lat: Schema.Number, lon: Schema.Number },
  UserPan: {},
  FocusPeer: { clientId: Schema.String },
});

const PointerFields = {
  pointerId: Schema.Number,
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
};

const JourneyMapMessage = UiSchema.TaggedEnum({
  MeasuredSize: { width: Schema.Number, height: Schema.Number },
  LoadedWorld: { paths: Schema.Array(Schema.String), failed: Schema.Boolean },
  ChangedProps: {},
  PressedPointer: PointerFields,
  MovedPointer: PointerFields,
  ReleasedPointer: PointerFields,
  DropPin: { x: Schema.Number, y: Schema.Number },
  DropPingAtPoint: { x: Schema.Number, y: Schema.Number },
  SelectPing: { id: Schema.String },
  FocusPeer: { clientId: Schema.String },
  CancelledPointer: PointerFields,
  ScrolledWheel: {
    anchorX: Schema.Number,
    anchorY: Schema.Number,
    deltaY: Schema.Number,
    deltaMode: Schema.Number,
    width: Schema.Number,
    height: Schema.Number,
    ctrl: Schema.Boolean,
  },
  PressedKey: { key: Schema.String, shift: Schema.Boolean },
  ClickedZoomIn: {},
  ClickedZoomOut: {},
  ClickedFit: {},
  ClickedFitFocus: {},
  ClickedStop: { id: Schema.String },
  ClickedToggleLegend: {},
});
type JourneyMapMessage = typeof JourneyMapMessage.Type;

const WORLD_FILE = "world.svg";
const WORLD_LOAD_ERROR = "Unable to load the local world map";
const PIN_MARGIN = 24;
const FOCUS_MIN_SPAN_X = 0.24;
const FOCUS_MIN_SPAN_Y = 0.18;
const LABEL_EDGE = 64;
const LABEL_ABOVE_MIN_Y = 56;
const DRAG_THRESHOLD = 4;
const BUTTON_ZOOM_FACTOR = 1.5;
const WHEEL_ZOOM_RATE = 0.0018;
const WHEEL_MAX_DELTA = 120;
// Trackpad pinch arrives as Ctrl+wheel with tiny deltas, so lift it gently.
const WHEEL_PINCH_BOOST = 1.35;
const WHEEL_LINE_HEIGHT = 16;
const KEY_PAN_STEP = 64;
const KEY_PAN_STEP_FAST = 200;
const SELECTED_VISIBLE_MAX = 72;
const MAX_WORLD_TILES = 24;
const ZOOM_EPSILON = 1e-4;
const ROUTE_DECIMALS = 2;
const FLIGHT_ARC_BEND = 0.16;
const MIN_ARC_DISTANCE = 4;
const OUT_OF_SCOPE_OPACITY = 0.24;
const GHOST_OPACITY = 0.52;
const HINT_ID = "journey-map-hint";
const LAND_GROUP_ID = "journey-map-land";
const LABEL_PRIORITY_SELECTED = 4;
const LABEL_PRIORITY_STOP = 3;
const LABEL_PRIORITY_STAY = 2;
const LABEL_PRIORITY_IDEA = 1;
const LABEL_PRIORITY_GHOST = 0;
const GHOST_DASH_ARRAY = "5 5";
const LEGEND_ID = "journey-map-legend";
const LEG_HIT_CLASS = "journey-map__leg-hit";
const LEG_HIT_WIDTH = 16;
const IDEA_LABEL_MIN_ZOOM = 11;
const OVERVIEW_ZOOM_THRESHOLD = 6;
const OVERVIEW_MIN_PIN_DISTANCE = 22;
const REGIONAL_MIN_PIN_DISTANCE = 32;
const MAX_OVERVIEW_SPIDER_RADIUS_PX = 42;
const MAX_REGIONAL_SPIDER_RADIUS_PX = 72;
const IDEA_STOP_NUDGE_RADIUS_PX = 18;
const IDEA_STOP_NUDGE_CLEARANCE_PX = 4;
const IDEA_NUDGE_EPSILON = 1e-6;
const FULL_TURN_DEGREES = 360;
const LEGEND_MODES: readonly Mode[] = ["walk", "cycle", "train", "drive", "bus", "ferry", "flight"];
const DETOUR_COLOR = "var(--wb-stay)";
const DETOUR_LINE_WIDTH = 2.8;
const DETOUR_CASING_WIDTH = 5.2;
const DETOUR_DASH_ARRAY = "5 4";
const DETOUR_LINE_OPACITY = "0.95";
const DETOUR_MAYBE_PREFIX = "Maybe: ";
const DETOUR_FALLBACK_LABEL = "Maybe";
const DETOUR_KEY_DECIMALS = 5;
const DETOUR_MIN_WAYPOINTS = 2;
const DETOUR_PATH_MOVE = "M";
const DETOUR_PATH_LINE = "L";
const DETOUR_PATH_JOIN = " ";
const DETOUR_MARKER_BOX = 24;
const DETOUR_MARKER_Z = 5;
const DETOUR_READOUT_GAP = "calc(100% + 9px)";
const DETOUR_PIN_SIZE = 15;
const DETOUR_PIN_PULSE_INSET = -7;
const DETOUR_DOT_SIZE = 5;
const DETOUR_RADIUS = "999px";
const DETOUR_MARKER_STYLE: Record<string, string> = {
  position: "absolute",
  zIndex: String(DETOUR_MARKER_Z),
  display: "grid",
  placeItems: "center",
  width: `${DETOUR_MARKER_BOX}px`,
  height: `${DETOUR_MARKER_BOX}px`,
  transform: "translate(-50%, -50%)",
  pointerEvents: "none",
};
const DETOUR_PIN_STYLE: Record<string, string> = {
  position: "relative",
  display: "grid",
  placeItems: "center",
  boxSizing: "border-box",
  width: `${DETOUR_PIN_SIZE}px`,
  height: `${DETOUR_PIN_SIZE}px`,
  border: "2px dashed var(--wb-stay)",
  borderRadius: DETOUR_RADIUS,
  background: "color-mix(in srgb, var(--wb-stay) 14%, var(--wb-paper))",
  boxShadow: "0 0 0 2px var(--wb-paper), var(--wb-shadow-sm)",
};
const DETOUR_PULSE_STYLE: Record<string, string> = {
  position: "absolute",
  inset: `${DETOUR_PIN_PULSE_INSET}px`,
  border: "1.5px solid var(--wb-stay)",
  borderRadius: DETOUR_RADIUS,
  opacity: "0.55",
  animation: "journey-pulse 1.8s ease-out infinite",
  pointerEvents: "none",
};
const DETOUR_DOT_STYLE: Record<string, string> = {
  display: "block",
  width: `${DETOUR_DOT_SIZE}px`,
  height: `${DETOUR_DOT_SIZE}px`,
  borderRadius: DETOUR_RADIUS,
  background: "var(--wb-active)",
};
const DETOUR_READOUT_STYLE: Record<string, string> = {
  position: "absolute",
  left: "50%",
  bottom: DETOUR_READOUT_GAP,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "3px",
  maxWidth: "min(260px, calc(100vw - 24px))",
  whiteSpace: "nowrap",
  transform: "translateX(-50%)",
  pointerEvents: "none",
};
const DETOUR_LABEL_STYLE: Record<string, string> = {
  maxWidth: "100%",
  padding: "4px 8px",
  overflow: "hidden",
  borderRadius: "var(--wb-r-sm)",
  background: "var(--wb-ink)",
  color: "var(--wb-paper)",
  boxShadow: "var(--wb-shadow-md)",
  fontFamily: "var(--wb-font-sans)",
  fontSize: "11.5px",
  fontWeight: "600",
  lineHeight: "1.3",
  textOverflow: "ellipsis",
};
const DETOUR_DELTA_STYLE: Record<string, string> = {
  padding: "3px 7px",
  border: "1px solid color-mix(in srgb, var(--wb-active) 38%, var(--wb-line))",
  borderRadius: DETOUR_RADIUS,
  background: "color-mix(in srgb, var(--wb-paper) 94%, transparent)",
  boxShadow: "var(--wb-shadow-sm)",
  color: "var(--wb-active)",
  fontFamily: "var(--wb-font-mono)",
  fontSize: "10.5px",
  fontWeight: "700",
  lineHeight: "1.2",
};

const DetourWaypointSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  kind: Schema.Literals(["anchor", "stop"]),
});
const DetourSchema = Schema.Struct({
  fromLat: Schema.Number,
  fromLon: Schema.Number,
  toLat: Schema.Number,
  toLon: Schema.Number,
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  delta: Schema.String,
  waypoints: Schema.optional(Schema.Array(DetourWaypointSchema)),
});
type DetourPreview = typeof DetourSchema.Type;

const MAP_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "+",
  "=",
  "-",
  "_",
  "0",
  "Home",
]);

let worldPathsPromise: Promise<string[]> | null = null;

function loadWorldPaths(url: string): Promise<string[]> {
  if (worldPathsPromise === null) {
    worldPathsPromise = fetch(url)
      .then((response) => {
        if (!response.ok) {
          throw new Error(WORLD_LOAD_ERROR);
        }
        return response.text();
      })
      .then((markup) => {
        const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
        const paths: string[] = [];
        for (const node of Array.from(parsed.querySelectorAll("path"))) {
          const outline = node.getAttribute("d");
          if (outline !== null && outline !== "") {
            paths.push(outline);
          }
        }
        if (paths.length === 0) {
          throw new Error(WORLD_LOAD_ERROR);
        }
        return paths;
      })
      .catch((error: unknown) => {
        worldPathsPromise = null;
        throw error;
      });
  }
  return worldPathsPromise;
}

function resolveWorldHref(): string {
  return typeof document === "undefined" ? WORLD_FILE : new URL(WORLD_FILE, document.baseURI).href;
}

function legSvgPath(from: ScreenPoint, to: ScreenPoint, mode: Mode): string {
  const x1 = from.x.toFixed(ROUTE_DECIMALS);
  const y1 = from.y.toFixed(ROUTE_DECIMALS);
  const x2 = to.x.toFixed(ROUTE_DECIMALS);
  const y2 = to.y.toFixed(ROUTE_DECIMALS);
  if (mode !== "flight") {
    return `M${x1} ${y1} L${x2} ${y2}`;
  }
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const distance = Math.hypot(dx, dy);
  if (distance < MIN_ARC_DISTANCE) {
    return `M${x1} ${y1} L${x2} ${y2}`;
  }
  // Bend left of the travel vector so outbound and return arcs separate cleanly.
  const normalX = -dy / distance;
  const normalY = dx / distance;
  const bend = distance * FLIGHT_ARC_BEND;
  const cx = (from.x + to.x) / 2 + normalX * bend;
  const cy = (from.y + to.y) / 2 + normalY * bend;
  return `M${x1} ${y1} Q${cx.toFixed(ROUTE_DECIMALS)} ${cy.toFixed(ROUTE_DECIMALS)} ${x2} ${y2}`;
}

function legDashArray(mode: Mode, ghost: boolean): string | undefined {
  if (ghost) {
    return GHOST_DASH_ARRAY;
  }
  return legDash(mode);
}

function legStrokeWidth(mode: Mode, ghost: boolean): number {
  if (ghost) {
    return 1.8;
  }
  if (mode === "drive" || mode === "train") {
    return 2.6;
  }
  if (mode === "walk" || mode === "flight") {
    return 2.1;
  }
  return 2.3;
}

function legOpacity(leg: ProjectedLeg): number {
  if (!leg.inScope) {
    return OUT_OF_SCOPE_OPACITY;
  }
  if (leg.ghost) {
    return GHOST_OPACITY;
  }
  return 0.92;
}

function pinLayerRank(pin: ProjectedPin): number {
  const scopeBonus = pin.inScope ? 10 : 0;
  switch (pin.role) {
    case "stop": {
      return scopeBonus + 4;
    }
    case "stay": {
      return scopeBonus + 3;
    }
    case "idea": {
      return scopeBonus + 2;
    }
    case "option-inactive": {
      return scopeBonus + 1;
    }
  }
}

function pinLabelPriority(pin: ProjectedPin, selectedPin: ProjectedPin | undefined): number {
  if (selectedPin?.id === pin.id) {
    return LABEL_PRIORITY_SELECTED;
  }
  switch (pin.role) {
    case "stop": {
      return pin.number !== undefined ? LABEL_PRIORITY_STOP : LABEL_PRIORITY_STAY;
    }
    case "stay": {
      return LABEL_PRIORITY_STAY;
    }
    case "idea": {
      return LABEL_PRIORITY_IDEA;
    }
    case "option-inactive": {
      return LABEL_PRIORITY_GHOST;
    }
  }
}

function pinOpacity(role: ProjectedPinRole, inScope: boolean): number {
  if (!inScope) {
    return OUT_OF_SCOPE_OPACITY;
  }
  if (role === "option-inactive") {
    return GHOST_OPACITY;
  }
  return 1;
}

function pinAriaLabel(pin: ProjectedPin): string {
  const place = pin.label !== pin.title ? ` at ${pin.label}` : "";
  const count = pin.visitIds.length > 1 ? `, ${pin.visitIds.length} visits` : "";
  const scopeNote = pin.inScope ? "" : " (out of focus)";
  switch (pin.role) {
    case "stop": {
      return `Stop ${pin.number ?? 1}: ${pin.title}${place}${count}${scopeNote}`;
    }
    case "stay": {
      return `Stay: ${pin.title}${place}${count}${scopeNote}`;
    }
    case "idea": {
      return `Idea: ${pin.title}${place}${count}${scopeNote}`;
    }
    case "option-inactive": {
      return `Inactive option: ${pin.title}${place}${count}${scopeNote}`;
    }
  }
}

function pinTooltip(pin: ProjectedPin): string {
  const prefix = pin.role === "stop" ? `${pin.number ?? 1}. ` : "";
  const suffix =
    pin.role === "stay"
      ? " (Stay)"
      : pin.role === "idea"
        ? " (Idea)"
        : pin.role === "option-inactive"
          ? " (Inactive option)"
          : "";
  return `${prefix}${pin.title} · ${pin.label}${suffix}`;
}

function pinNextVisitId(pin: ProjectedPin, selectedId: string): string {
  const index = selectedId === "" ? -1 : pin.visitIds.indexOf(selectedId);
  if (index < 0) {
    return pin.visitIds[0] ?? pin.entryId;
  }
  return pin.visitIds[(index + 1) % pin.visitIds.length] ?? pin.entryId;
}

function detourKeyOf(detour: DetourPreview | null | undefined): string {
  if (detour === null || detour === undefined) {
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
  for (const waypoint of detour.waypoints ?? []) {
    parts.push(
      waypoint.lat.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.lon.toFixed(DETOUR_KEY_DECIMALS),
      waypoint.label,
      waypoint.kind,
    );
  }
  return parts.join(":");
}

function detourValuesFinite(detour: DetourPreview): boolean {
  const coordinates = [
    detour.fromLat,
    detour.fromLon,
    detour.toLat,
    detour.toLon,
    detour.lat,
    detour.lon,
  ];
  for (const waypoint of detour.waypoints ?? []) {
    coordinates.push(waypoint.lat, waypoint.lon);
  }
  return coordinates.every((value) => Number.isFinite(value));
}

function unwrapWorldX(x: number, reference: number): number {
  const halfWorld = WORLD_WIDTH / 2;
  let value = x;
  if (value - reference > halfWorld) {
    value -= WORLD_WIDTH;
  } else if (value - reference < -halfWorld) {
    value += WORLD_WIDTH;
  }
  return value;
}

interface DetourWorldPoints {
  readonly points: WorldPoint[];
  readonly candidate: WorldPoint;
}

// Aligns the detour vertices into one world-copy frame for offline SVG rendering.
function detourWorldPoints(detour: DetourPreview | null | undefined): DetourWorldPoints | null {
  if (detour === null || detour === undefined || !detourValuesFinite(detour)) {
    return null;
  }
  const waypoints = detour.waypoints ?? [];
  if (waypoints.length >= DETOUR_MIN_WAYPOINTS) {
    const points: WorldPoint[] = [];
    let previousX = 0;
    for (const waypoint of waypoints) {
      const raw = project(waypoint.lat, waypoint.lon);
      const point: WorldPoint = {
        x: points.length === 0 ? raw.x : unwrapWorldX(raw.x, previousX),
        y: raw.y,
      };
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
        return null;
      }
      points.push(point);
      previousX = point.x;
    }
    const first = points[0];
    if (first === undefined) {
      return null;
    }
    const candidateRaw = project(detour.lat, detour.lon);
    const candidate: WorldPoint = {
      x: unwrapWorldX(candidateRaw.x, first.x),
      y: candidateRaw.y,
    };
    if (!Number.isFinite(candidate.x) || !Number.isFinite(candidate.y)) {
      return null;
    }
    return { points, candidate };
  }
  const from = project(detour.fromLat, detour.fromLon);
  const candidateRaw = project(detour.lat, detour.lon);
  const toRaw = project(detour.toLat, detour.toLon);
  const candidate: WorldPoint = {
    x: unwrapWorldX(candidateRaw.x, from.x),
    y: candidateRaw.y,
  };
  const to: WorldPoint = {
    x: unwrapWorldX(toRaw.x, candidate.x),
    y: toRaw.y,
  };
  if (
    !Number.isFinite(from.x) ||
    !Number.isFinite(from.y) ||
    !Number.isFinite(candidate.x) ||
    !Number.isFinite(candidate.y) ||
    !Number.isFinite(to.x) ||
    !Number.isFinite(to.y)
  ) {
    return null;
  }
  return { points: [from, candidate, to], candidate };
}

function detourBoundsOf(points: DetourWorldPoints | null): Bounds | null {
  if (points === null) {
    return null;
  }
  return boundsOf(points.points);
}

function detourSvgPath(points: readonly ScreenPoint[]): string {
  return points
    .map((point, index) => {
      const command = index === 0 ? DETOUR_PATH_MOVE : DETOUR_PATH_LINE;
      const x = point.x.toFixed(ROUTE_DECIMALS);
      const y = point.y.toFixed(ROUTE_DECIMALS);
      return `${command}${x} ${y}`;
    })
    .join(DETOUR_PATH_JOIN);
}

function detourMarkerLabel(detour: DetourPreview): string {
  const label = detour.label.trim();
  if (label === "") {
    return DETOUR_FALLBACK_LABEL;
  }
  return `${DETOUR_MAYBE_PREFIX}${label}`;
}

interface ScreenOffset {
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

// Legs select the explicit transit entry first, then their endpoint entry fallback.
function legSelectionTargetId(leg: ProjectedLeg): string {
  const links = leg as ProjectedLeg & LegEntryLinks;
  return links.entryId ?? links.fromEntryId ?? links.toEntryId ?? "";
}

// Nearby is optional in the projection model; absent means not marked nearby.
function pinIsNearby(pin: ProjectedPin): boolean {
  return (pin as ProjectedPin & PinProximity).nearby === true;
}

// Prefer the place label, then fall back to the entry title.
function projectedPinLabel(pin: ProjectedPin): string {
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
  return ((hash % FULL_TURN_DEGREES) * 2 * Math.PI) / FULL_TURN_DEGREES;
}

// Deterministically nudges an idea pin away from any stop center within the proximity radius.
function ideaPinNudge(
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

function findSelectedPin(projection: MapProjection, selectedId: string): ProjectedPin | undefined {
  if (selectedId === "") {
    return undefined;
  }
  return projection.pins.find((pin) => pin.id === selectedId || pin.visitIds.includes(selectedId));
}

function emptyGesture(): GestureState {
  return {
    startView: null,
    startX: 0,
    startY: 0,
    moved: false,
    multi: false,
    panPointerId: null,
    pinchStartDistance: 0,
    pinchStartZoom: 1,
    pinchAnchorX: 0,
    pinchAnchorY: 0,
  };
}

function selectedKeyOf(projection: MapProjection, selectedId: string): string {
  const pin = findSelectedPin(projection, selectedId);
  return pin !== undefined ? `${pin.id}:${pin.x.toFixed(5)}:${pin.y.toFixed(5)}` : "";
}

function withPointer(
  pointers: ReadonlyArray<PointerPosition>,
  pointerId: number,
  x: number,
  y: number,
): ReadonlyArray<PointerPosition> {
  const index = pointers.findIndex((pointer) => pointer.pointerId === pointerId);
  if (index < 0) {
    return [...pointers, { pointerId, x, y }];
  }
  return pointers.map((pointer, current) => (current === index ? { pointerId, x, y } : pointer));
}

function syncSelection(model: MapModel, projection: MapProjection, selectedId: string): MapModel {
  const selectedKey = selectedKeyOf(projection, selectedId);
  if (selectedKey === "") {
    return model.lastSelectedKey === "" ? model : { ...model, lastSelectedKey: "" };
  }
  if (model.lastSelectedKey === null) {
    return { ...model, lastSelectedKey: selectedKey };
  }
  if (model.lastSelectedKey === selectedKey) {
    return model;
  }
  const next: MapModel = { ...model, lastSelectedKey: selectedKey };
  if (model.width <= 0 || model.height <= 0 || model.view === null) {
    return next;
  }
  const pin = findSelectedPin(projection, selectedId);
  if (pin === undefined) {
    return next;
  }
  const size: Size = { width: model.width, height: model.height };
  const screen = worldToScreen(pin, model.view, size);
  const inset = Math.min(fitPadding(size), SELECTED_VISIBLE_MAX) - 1;
  if (
    screen.x >= inset &&
    screen.x <= size.width - inset &&
    screen.y >= inset &&
    screen.y <= size.height - inset
  ) {
    return next;
  }
  return {
    ...next,
    view: clampView({ centerX: pin.x, centerY: pin.y, zoom: model.view.zoom }, size),
  };
}

function beginPinch(model: MapModel, current: View, sizeNow: Size): MapModel {
  const first = model.pointers[0];
  const second = model.pointers[1];
  if (first === undefined || second === undefined) {
    return model;
  }
  const distance = Math.hypot(first.x - second.x, first.y - second.y);
  const anchor = screenToWorld(
    { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 },
    current,
    sizeNow,
  );
  return {
    ...model,
    gesture: {
      ...model.gesture,
      startView: null,
      multi: true,
      moved: true,
      panPointerId: null,
      pinchStartDistance: Math.max(distance, 1),
      pinchStartZoom: current.zoom,
      pinchAnchorX: anchor.x,
      pinchAnchorY: anchor.y,
    },
  };
}

// Offsets and gently zooms a fitted camera view so markers center inside the visible canvas beside the floating left glass sheet.
function offsetViewForGlassSheet(view: View, size: Size): View {
  if (typeof document === "undefined" || size.width <= 800) {
    return view;
  }
  const sheet = document.querySelector(".wb-workspace .wb-doc-pane");
  if (sheet === null) {
    return view;
  }
  const rect = sheet.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 120) {
    return view;
  }
  const coveredLeft = Math.min(size.width * 0.52, rect.right + 28);
  const visibleRatio = Math.max(0.42, (size.width - coveredLeft) / size.width);
  const adjustedZoom = clamp(view.zoom * visibleRatio * 0.94, minimumZoom(size), MAX_ZOOM);
  const adjustedView = { ...view, zoom: adjustedZoom };
  const scale = viewScale(adjustedView, size);
  if (scale <= 0) {
    return view;
  }
  return clampView(
    {
      ...adjustedView,
      centerX: view.centerX - coveredLeft / (2 * scale),
    },
    size,
  );
}

// Fits a focused day/scope tightly around city scale while keeping coastlines readable.
function fitFocusView(bounds: Bounds | null, size: Size): View {
  if (size.width <= 0 || size.height <= 0 || bounds === null) {
    return offsetViewForGlassSheet(fitView(bounds, size), size);
  }
  const padding = fitPadding(size);
  const availableWidth = Math.max(1, size.width - 2 * padding);
  const availableHeight = Math.max(1, size.height - 2 * padding);
  const spanX = Math.max(bounds.maxX - bounds.minX, FOCUS_MIN_SPAN_X);
  const spanY = Math.max(bounds.maxY - bounds.minY, FOCUS_MIN_SPAN_Y);
  const base = coverScale(size);
  if (base <= 0) {
    return offsetViewForGlassSheet(fitView(bounds, size), size);
  }
  const fitScale = Math.min(availableWidth / spanX, availableHeight / spanY);
  const zoom = clamp(fitScale / base, minimumZoom(size), MAX_ZOOM);
  return offsetViewForGlassSheet(
    clampView(
      {
        centerX: (bounds.minX + bounds.maxX) / 2,
        centerY: (bounds.minY + bounds.maxY) / 2,
        zoom,
      },
      size,
    ),
    size,
  );
}

function measuredModel(
  trip: Trip,
  scopeId: string,
  flights: boolean,
  model: MapModel,
  width: number,
  height: number,
  detour: DetourPreview | null | undefined = null,
): MapModel {
  if (model.width === width && model.height === height) {
    return model;
  }
  const detourKey = detourKeyOf(detour);
  const next: MapModel = { ...model, width, height, lastDetourKey: detourKey };
  if (width <= 0 || height <= 0) {
    return next;
  }
  const detourPoints = detourWorldPoints(detour);
  const fitDetour = detourKey !== "" && detourKey !== model.lastDetourKey && detourPoints !== null;
  if (model.view !== null && !fitDetour) {
    return {
      ...next,
      view: clampView(model.view, { width, height }),
    };
  }
  const projection = buildMapProjection(trip, {
    scopeId,
    showFlights: flights,
  });
  const isFocusFit = fitDetour || (scopeId !== "" && projection.scopeBounds !== null);
  const scopeOrAllBounds =
    scopeId !== "" ? (projection.scopeBounds ?? projection.bounds) : projection.bounds;
  const fitBounds = fitDetour ? detourBoundsOf(detourPoints) : scopeOrAllBounds;
  return {
    ...next,
    view: isFocusFit
      ? fitFocusView(fitBounds, { width, height })
      : offsetViewForGlassSheet(fitView(fitBounds, { width, height }), { width, height }),
  };
}

function pressedPointer(model: MapModel, message: PointerPosition & Size): MapModel {
  if (message.width <= 0 || message.height <= 0 || model.view === null) {
    return model;
  }
  const pointers = withPointer(model.pointers, message.pointerId, message.x, message.y);
  if (pointers.length === 1) {
    return {
      ...model,
      pointers,
      dragging: true,
      gesture: {
        startView: model.view,
        startX: message.x,
        startY: message.y,
        moved: false,
        multi: false,
        panPointerId: message.pointerId,
        pinchStartDistance: 0,
        pinchStartZoom: model.view.zoom,
        pinchAnchorX: 0,
        pinchAnchorY: 0,
      },
    };
  }
  const next: MapModel = { ...model, pointers };
  if (pointers.length === 2) {
    return beginPinch(next, model.view, {
      width: message.width,
      height: message.height,
    });
  }
  return next;
}

function movedPointer(model: MapModel, message: PointerPosition & Size): MapModel {
  if (
    !model.pointers.some((pointer) => pointer.pointerId === message.pointerId) ||
    model.view === null
  ) {
    return model;
  }
  const sizeNow: Size = { width: message.width, height: message.height };
  if (sizeNow.width <= 0 || sizeNow.height <= 0) {
    return model;
  }
  const pointers = withPointer(model.pointers, message.pointerId, message.x, message.y);
  const withPointers: MapModel = { ...model, pointers };
  if (pointers.length >= 2) {
    if (model.gesture.pinchStartDistance <= 0) {
      return beginPinch(withPointers, model.view, sizeNow);
    }
    const first = pointers[0];
    const second = pointers[1];
    if (first === undefined || second === undefined) {
      return withPointers;
    }
    const midpointX = (first.x + second.x) / 2;
    const midpointY = (first.y + second.y) / 2;
    const distance = Math.hypot(first.x - second.x, first.y - second.y);
    const zoom = clamp(
      model.gesture.pinchStartZoom * (distance / model.gesture.pinchStartDistance),
      minimumZoom(sizeNow),
      MAX_ZOOM,
    );
    const scale = coverScale(sizeNow) * zoom;
    if (scale <= 0) {
      return withPointers;
    }
    const centerX = model.gesture.pinchAnchorX - (midpointX - sizeNow.width / 2) / scale;
    const centerY = model.gesture.pinchAnchorY - (midpointY - sizeNow.height / 2) / scale;
    return {
      ...withPointers,
      gesture: { ...model.gesture, moved: true },
      view: clampView({ centerX, centerY, zoom }, sizeNow),
    };
  }
  const startView = model.gesture.startView;
  if (model.gesture.panPointerId !== message.pointerId || startView === null) {
    return withPointers;
  }
  const dx = message.x - model.gesture.startX;
  const dy = message.y - model.gesture.startY;
  if (!model.gesture.moved && Math.hypot(dx, dy) <= DRAG_THRESHOLD) {
    return withPointers;
  }
  const gesture = { ...model.gesture, moved: true };
  const scale = viewScale(startView, sizeNow);
  if (scale <= 0) {
    return { ...withPointers, gesture };
  }
  return {
    ...withPointers,
    gesture,
    view: clampView(
      {
        centerX: startView.centerX - dx / scale,
        centerY: startView.centerY - dy / scale,
        zoom: startView.zoom,
      },
      sizeNow,
    ),
  };
}

function releasedPointer(
  model: MapModel,
  message: PointerPosition & Size,
  cancelled: boolean,
): { model: MapModel; dismiss: boolean } {
  if (!model.pointers.some((pointer) => pointer.pointerId === message.pointerId)) {
    return { model, dismiss: false };
  }
  const pointers = model.pointers.filter((pointer) => pointer.pointerId !== message.pointerId);
  const sizeNow =
    message.width > 0 && message.height > 0
      ? { width: message.width, height: message.height }
      : null;
  if (pointers.length === 0) {
    const gesture = model.gesture;
    const isTap =
      !cancelled &&
      !gesture.moved &&
      !gesture.multi &&
      gesture.panPointerId === message.pointerId &&
      sizeNow !== null;
    const reset: MapModel = {
      ...model,
      pointers: [],
      gesture: emptyGesture(),
      dragging: false,
    };
    if (!isTap || sizeNow === null || model.view === null) {
      return { model: reset, dismiss: false };
    }
    if (message.x < 0 || message.x > sizeNow.width || message.y < 0 || message.y > sizeNow.height) {
      return { model: reset, dismiss: false };
    }
    return { model: reset, dismiss: true };
  }
  if (pointers.length === 1) {
    const remaining = pointers[0];
    if (remaining === undefined) {
      return { model: { ...model, pointers }, dismiss: false };
    }
    const current = model.view;
    const gesture: GestureState = {
      ...model.gesture,
      ...(current !== null
        ? {
            startView: current,
            startX: remaining.x,
            startY: remaining.y,
            panPointerId: remaining.pointerId,
          }
        : {}),
      pinchStartDistance: 0,
      multi: true,
      moved: true,
    };
    return { model: { ...model, pointers, gesture }, dismiss: false };
  }
  return { model: { ...model, pointers }, dismiss: false };
}

function zoomModel(model: MapModel, factor: number): MapModel {
  if (model.view === null || model.width <= 0 || model.height <= 0) {
    return model;
  }
  const size: Size = { width: model.width, height: model.height };
  return {
    ...model,
    view: zoomViewAt(model.view, size, model.view.zoom * factor, {
      x: size.width / 2,
      y: size.height / 2,
    }),
  };
}

const ObserveJourneyMap = Mount.makeStream("ObserveJourneyMap", {}, (node: HTMLElement) =>
  Stream.callback<JourneyMapMessage>((queue) =>
    Effect.gen(function* () {
      let disposed = false;
      let observer: ResizeObserver | null = null;
      const doc = node.ownerDocument;
      const win = doc.defaultView;
      const abort = new AbortController();
      const { signal } = abort;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          disposed = true;
          abort.abort();
          observer?.disconnect();
        }),
      );
      const offer = (message: JourneyMapMessage) => {
        if (!disposed) {
          Queue.offerUnsafe(queue, message);
        }
      };
      const measure = () => {
        const rect = node.getBoundingClientRect();
        offer(
          JourneyMapMessage.MeasuredSize({
            width: rect.width,
            height: rect.height,
          }),
        );
      };
      const localPosition = (event: { clientX: number; clientY: number }) => {
        const rect = node.getBoundingClientRect();
        return {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
          width: rect.width,
          height: rect.height,
        };
      };
      measure();
      if (typeof ResizeObserver === "undefined") {
        win?.addEventListener("resize", measure, { signal });
      } else {
        observer = new ResizeObserver(measure);
        observer.observe(node);
      }
      loadWorldPaths(new URL(WORLD_FILE, doc.baseURI).href).then(
        (paths) => offer(JourneyMapMessage.LoadedWorld({ paths, failed: false })),
        () => offer(JourneyMapMessage.LoadedWorld({ paths: [], failed: true })),
      );
      const activePointers = new Set<number>();
      bindPinMenu(
        node,
        signal,
        (point) => offer(JourneyMapMessage.DropPin(point)),
        (point) => offer(JourneyMapMessage.DropPingAtPoint(point)),
      );
      node.addEventListener(
        "pointerdown",
        (event) => {
          if (event.pointerType === "mouse" && event.button !== 0) {
            return;
          }
          const target = event.target instanceof Element ? event.target : null;
          if (
            target !== null &&
            target.closest("button, .journey-map__legend, .journey-map__leg-hit") !== null
          ) {
            return;
          }
          const rect = node.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) {
            return;
          }
          try {
            node.setPointerCapture(event.pointerId);
          } catch {
            /* synthetic pointers cannot capture */
          }
          activePointers.add(event.pointerId);
          offer(
            JourneyMapMessage.PressedPointer({
              pointerId: event.pointerId,
              x: event.clientX - rect.left,
              y: event.clientY - rect.top,
              width: rect.width,
              height: rect.height,
            }),
          );
        },
        { signal },
      );
      node.addEventListener(
        "pointermove",
        (event) => {
          if (!activePointers.has(event.pointerId)) {
            return;
          }
          const position = localPosition(event);
          if (position.width > 0 && position.height > 0) {
            offer(
              JourneyMapMessage.MovedPointer({
                pointerId: event.pointerId,
                ...position,
              }),
            );
          }
        },
        { signal },
      );
      const finish = (event: PointerEvent, cancelled: boolean) => {
        if (!activePointers.has(event.pointerId)) {
          return;
        }
        activePointers.delete(event.pointerId);
        if (node.hasPointerCapture(event.pointerId)) {
          try {
            node.releasePointerCapture(event.pointerId);
          } catch {
            /* capture may already be gone */
          }
        }
        const position = localPosition(event);
        offer(
          cancelled
            ? JourneyMapMessage.CancelledPointer({
                pointerId: event.pointerId,
                ...position,
              })
            : JourneyMapMessage.ReleasedPointer({
                pointerId: event.pointerId,
                ...position,
              }),
        );
      };
      node.addEventListener("pointerup", (event) => finish(event, false), {
        signal,
      });
      node.addEventListener("pointercancel", (event) => finish(event, true), {
        signal,
      });
      node.addEventListener(
        "wheel",
        (event) => {
          if (event.deltaY === 0) {
            return;
          }
          const position = localPosition(event);
          if (position.width <= 0 || position.height <= 0) {
            return;
          }
          event.preventDefault();
          offer(
            JourneyMapMessage.ScrolledWheel({
              anchorX: position.x,
              anchorY: position.y,
              deltaY: event.deltaY,
              deltaMode: event.deltaMode,
              width: position.width,
              height: position.height,
              ctrl: event.ctrlKey,
            }),
          );
        },
        { passive: false, signal },
      );
    }),
  ),
);

export const JourneyMap = Html.component({
  name: "JourneyMap",
  props: Schema.Struct({
    trip: TripData,
    selectedId: Schema.String,
    scopeId: Schema.String,
    flights: Schema.Boolean,
    detour: Schema.optional(Schema.NullOr(DetourSchema)),
    pingMode: Schema.optional(Schema.Boolean),
    activePingId: Schema.optional(Schema.String),
    draftPing: Schema.optional(Schema.NullOr(DraftPingSchema)),
    peers: Schema.optional(Schema.Array(PeerCursorSchema)),
    followingClientId: Schema.optional(Schema.String),
  }),
  model: JourneyMapModel,
  message: JourneyMapMessage,
  events: JourneyMapEvents,
}).make({
  init: ($) => {
    const projection = buildMapProjection($.props.trip, {
      scopeId: $.props.scopeId,
      showFlights: $.props.flights,
    });
    return {
      width: 0,
      height: 0,
      view: null,
      dragging: false,
      landPaths: null,
      worldFailed: false,
      hasLocations: projection.bounds !== null,
      flights: $.props.flights,
      lastScopeId: $.props.scopeId,
      lastDetourKey: "",
      lastSelectedKey: selectedKeyOf(projection, $.props.selectedId),
      pointers: [],
      gesture: emptyGesture(),
      legendOpen: false,
    };
  },
  onPropsChange: (props, previous) =>
    props.trip !== previous.trip ||
    props.selectedId !== previous.selectedId ||
    props.scopeId !== previous.scopeId ||
    props.flights !== previous.flights ||
    props.pingMode !== previous.pingMode ||
    props.activePingId !== previous.activePingId ||
    props.draftPing?.lat !== previous.draftPing?.lat ||
    props.draftPing?.lon !== previous.draftPing?.lon ||
    props.followingClientId !== previous.followingClientId ||
    props.peers !== previous.peers ||
    detourKeyOf(props.detour) !== detourKeyOf(previous.detour) ||
    (props.detour?.label ?? "") !== (previous.detour?.label ?? "") ||
    (props.detour?.delta ?? "") !== (previous.detour?.delta ?? "")
      ? JourneyMapMessage.ChangedProps()
      : undefined,
  update: {
    MeasuredSize: ($, { width, height }) =>
      measuredModel(
        $.props.trip,
        $.props.scopeId,
        $.props.flights,
        $.model,
        width,
        height,
        $.props.detour ?? null,
      ),
    LoadedWorld: ($, { paths, failed }) => ({
      ...$.model,
      landPaths: paths,
      worldFailed: failed,
    }),
    ChangedProps: ($) => {
      const projection = buildMapProjection($.props.trip, {
        scopeId: $.props.scopeId,
        showFlights: $.props.flights,
      });
      const scopeChanged = $.props.scopeId !== $.model.lastScopeId;
      const detourKey = detourKeyOf($.props.detour);
      const detourPoints = detourWorldPoints($.props.detour);
      const detourChanged = detourKey !== "" && detourKey !== $.model.lastDetourKey;
      let next: MapModel = {
        ...$.model,
        hasLocations: projection.bounds !== null,
        flights: $.props.flights,
        lastScopeId: $.props.scopeId,
        lastDetourKey: detourKey,
      };
      let fitBounds: Bounds | null | undefined;
      let isFocusFit = false;
      if (scopeChanged) {
        fitBounds = $.props.scopeId !== "" ? projection.scopeBounds : projection.bounds;
        isFocusFit = $.props.scopeId !== "" && projection.scopeBounds !== null;
      }
      if (fitBounds === undefined && shouldFitMapCamera($.model, next)) {
        fitBounds = projection.bounds;
        isFocusFit = false;
      }
      if (detourChanged) {
        const detourBounds = detourBoundsOf(detourPoints);
        if (detourBounds !== null) {
          fitBounds = detourBounds;
          isFocusFit = true;
        }
      }
      if (fitBounds !== null && fitBounds !== undefined && next.width > 0 && next.height > 0) {
        const nextSize = { width: next.width, height: next.height };
        next = {
          ...next,
          view: isFocusFit
            ? fitFocusView(fitBounds, nextSize)
            : offsetViewForGlassSheet(fitView(fitBounds, nextSize), nextSize),
        };
      }
      const followingId = $.props.followingClientId ?? "";
      if (followingId !== "" && next.view !== null && next.width > 0 && next.height > 0) {
        const target = ($.props.peers ?? []).find((p) => p.clientId === followingId);
        if (target) {
          const pt = project(target.lat, target.lon);
          next = {
            ...next,
            view: clampView(
              { centerX: pt.x, centerY: pt.y, zoom: next.view.zoom },
              { width: next.width, height: next.height },
            ),
          };
        }
      }
      const activePingId = $.props.activePingId ?? "";
      if (
        activePingId !== "" &&
        ($.props.draftPing ?? null) === null &&
        next.view !== null &&
        next.width > 0 &&
        next.height > 0
      ) {
        const ping = ($.props.trip.pings ?? []).find((item) => item.id === activePingId);
        if (ping !== undefined) {
          const worldPt = project(ping.lat, ping.lon);
          const screenPt = worldToScreen(worldPt, next.view, {
            width: next.width,
            height: next.height,
          });
          const isMobile = next.width <= 800;
          const leftSafe = isMobile ? 24 : 380;
          const offscreen =
            screenPt.x < leftSafe ||
            screenPt.x > next.width - 28 ||
            screenPt.y < 88 ||
            screenPt.y > next.height - 96;
          if (offscreen) {
            const nextView = clampView(
              { centerX: worldPt.x, centerY: worldPt.y, zoom: next.view.zoom },
              { width: next.width, height: next.height },
            );
            next = {
              ...next,
              view: isMobile
                ? nextView
                : offsetViewForGlassSheet(nextView, { width: next.width, height: next.height }),
            };
          }
        }
      }
      return syncSelection(next, projection, $.props.selectedId);
    },
    PressedPointer: ($, message) => pressedPointer($.model, message),
    MovedPointer: ($, message) => {
      const next = movedPointer($.model, message);
      if (next.view !== null && next.width > 0 && next.height > 0) {
        const world = screenToWorld(message, next.view, next);
        const coords = unproject(world.x, world.y);
        const wasDragging = $.model.dragging;
        if (next.dragging && !wasDragging && ($.props.followingClientId ?? "") !== "") {
          return $.set(next)
            .emit(JourneyMapEvents.UserPan())
            .emit(JourneyMapEvents.CursorMove(coords));
        }
        return $.set(next).emit(JourneyMapEvents.CursorMove(coords));
      }
      return next;
    },
    ReleasedPointer: ($, message) => {
      const result = releasedPointer($.model, message, false);
      if (result.dismiss && $.props.pingMode === true && $.model.view !== null) {
        const world = screenToWorld(message, $.model.view, $.model);
        return $.set(result.model).emit(JourneyMapEvents.DropPing(unproject(world.x, world.y)));
      }
      return result.dismiss
        ? $.set(result.model).emit(JourneyMapEvents.Select({ id: "" }))
        : $.set(result.model);
    },
    DropPin: ($, point) => {
      if (!$.model.view) {
        return $.model;
      }
      const world = screenToWorld(point, $.model.view, $.model);
      return $.emit(JourneyMapEvents.Locate(unproject(world.x, world.y)));
    },
    DropPingAtPoint: ($, point) => {
      if (!$.model.view) {
        return $.model;
      }
      const world = screenToWorld(point, $.model.view, $.model);
      return $.emit(JourneyMapEvents.DropPing(unproject(world.x, world.y)));
    },
    SelectPing: ($, { id }) => $.emit(JourneyMapEvents.SelectPing({ id })),
    FocusPeer: ($, { clientId }) => $.emit(JourneyMapEvents.FocusPeer({ clientId })),
    CancelledPointer: ($, message) => $.set(releasedPointer($.model, message, true).model),
    ScrolledWheel: ($, message) => {
      if (
        $.model.view === null ||
        message.deltaY === 0 ||
        message.width <= 0 ||
        message.height <= 0
      ) {
        return $.model;
      }
      const unit =
        message.deltaMode === 1 ? WHEEL_LINE_HEIGHT : message.deltaMode === 2 ? message.height : 1;
      const delta = clamp(message.deltaY * unit, -WHEEL_MAX_DELTA, WHEEL_MAX_DELTA);
      const rate = message.ctrl ? WHEEL_ZOOM_RATE * WHEEL_PINCH_BOOST : WHEEL_ZOOM_RATE;
      const factor = Math.exp(-delta * rate);
      const sizeNow: Size = { width: message.width, height: message.height };
      return {
        ...$.model,
        view: zoomViewAt($.model.view, sizeNow, $.model.view.zoom * factor, {
          x: message.anchorX,
          y: message.anchorY,
        }),
      };
    },
    PressedKey: ($, { key, shift }) => {
      if ($.model.view === null) {
        return $.model;
      }
      const sizeNow: Size = { width: $.model.width, height: $.model.height };
      const scale = viewScale($.model.view, sizeNow);
      if (sizeNow.width <= 0 || sizeNow.height <= 0 || scale <= 0) {
        return $.model;
      }
      const step = shift ? KEY_PAN_STEP_FAST : KEY_PAN_STEP;
      const center = { x: sizeNow.width / 2, y: sizeNow.height / 2 };
      let next: View | null = null;
      switch (key) {
        case "ArrowLeft": {
          next = {
            ...$.model.view,
            centerX: $.model.view.centerX - step / scale,
          };
          break;
        }
        case "ArrowRight": {
          next = {
            ...$.model.view,
            centerX: $.model.view.centerX + step / scale,
          };
          break;
        }
        case "ArrowUp": {
          next = {
            ...$.model.view,
            centerY: $.model.view.centerY - step / scale,
          };
          break;
        }
        case "ArrowDown": {
          next = {
            ...$.model.view,
            centerY: $.model.view.centerY + step / scale,
          };
          break;
        }
        case "+":
        case "=": {
          next = zoomViewAt($.model.view, sizeNow, $.model.view.zoom * BUTTON_ZOOM_FACTOR, center);
          break;
        }
        case "-":
        case "_": {
          next = zoomViewAt($.model.view, sizeNow, $.model.view.zoom / BUTTON_ZOOM_FACTOR, center);
          break;
        }
        case "0":
        case "Home": {
          const projection = buildMapProjection($.props.trip, {
            scopeId: $.props.scopeId,
            showFlights: $.props.flights,
          });
          next = offsetViewForGlassSheet(fitView(projection.bounds, sizeNow), sizeNow);
          break;
        }
        default: {
          return $.model;
        }
      }
      return { ...$.model, view: clampView(next, sizeNow) };
    },
    ClickedZoomIn: ($) => zoomModel($.model, BUTTON_ZOOM_FACTOR),
    ClickedZoomOut: ($) => zoomModel($.model, 1 / BUTTON_ZOOM_FACTOR),
    ClickedFit: ($) => {
      if ($.model.width <= 0 || $.model.height <= 0) {
        return $.model;
      }
      const sizeNow: Size = { width: $.model.width, height: $.model.height };
      const projection = buildMapProjection($.props.trip, {
        scopeId: $.props.scopeId,
        showFlights: $.props.flights,
      });
      return {
        ...$.model,
        view: offsetViewForGlassSheet(fitView(projection.bounds, sizeNow), sizeNow),
      };
    },
    ClickedFitFocus: ($) => {
      if ($.model.width <= 0 || $.model.height <= 0) {
        return $.model;
      }
      const projection = buildMapProjection($.props.trip, {
        scopeId: $.props.scopeId,
        showFlights: $.props.flights,
      });
      if (projection.scopeBounds === null) {
        return $.model;
      }
      const sizeNow: Size = { width: $.model.width, height: $.model.height };
      return {
        ...$.model,
        view: fitFocusView(projection.scopeBounds, sizeNow),
      };
    },
    ClickedStop: ($, { id }) =>
      $.set(id !== "" && $.model.legendOpen ? { ...$.model, legendOpen: false } : $.model).emit(
        JourneyMapEvents.Select({ id }),
      ),
    ClickedToggleLegend: ($) => ({
      ...$.model,
      legendOpen: !$.model.legendOpen,
    }),
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const scopeId = h.props.scopeId;
    const selectedId = h.props.selectedId;
    const projection = buildMapProjection(trip, {
      scopeId,
      showFlights: h.props.flights,
    });
    const showFitFocus = scopeId !== "" && projection.scopeBounds !== null;
    const size: Size = { width: model.width, height: model.height };
    const view = model.view;
    const scale = view !== null && size.width > 0 && size.height > 0 ? viewScale(view, size) : 0;
    const isEmpty = projection.pins.length === 0 && projection.legs.length === 0;
    const selectedPin = findSelectedPin(projection, selectedId);

    // Keep one visible city label per place, preferring the selection then numbered stops.
    const labelOwnerByPlace = new Map<string, ProjectedPin>();
    for (const pin of projection.pins) {
      const owner = labelOwnerByPlace.get(pin.placeId);
      if (
        owner === undefined ||
        pinLabelPriority(pin, selectedPin) > pinLabelPriority(owner, selectedPin)
      ) {
        labelOwnerByPlace.set(pin.placeId, pin);
      }
    }

    // Order pins so selected and in-scope items (earlier stops first) claim their true locations before dimmed pins.
    const orderedPins = [...projection.pins].sort((a, b) => {
      const aSel = selectedPin?.id === a.id ? 100 : 0;
      const bSel = selectedPin?.id === b.id ? 100 : 0;
      if (aSel !== bSel) {
        return bSel - aSel;
      }
      const rankDiff = pinLayerRank(b) - pinLayerRank(a);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      if (a.role === "stop" && b.role === "stop") {
        return (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER);
      }
      return 0;
    });

    const zoomNow = view?.zoom ?? 0;
    const spacingDistance =
      zoomNow < OVERVIEW_ZOOM_THRESHOLD
        ? OVERVIEW_MIN_PIN_DISTANCE
        : zoomNow < IDEA_LABEL_MIN_ZOOM
          ? REGIONAL_MIN_PIN_DISTANCE
          : MIN_PIN_DISTANCE;
    const maxSpiderRadius =
      zoomNow < OVERVIEW_ZOOM_THRESHOLD
        ? MAX_OVERVIEW_SPIDER_RADIUS_PX
        : zoomNow < IDEA_LABEL_MIN_ZOOM
          ? MAX_REGIONAL_SPIDER_RADIUS_PX
          : Number.POSITIVE_INFINITY;

    const rawPinPlacements: PinPlacement[] =
      view === null || size.width <= 0 || size.height <= 0
        ? []
        : layoutPins(
            orderedPins
              .map((pin) => {
                const screen = worldToScreen(pin, view, size);
                return { id: pin.id, x: screen.x, y: screen.y };
              })
              .filter((p) => p.x >= 0 && p.x <= size.width && p.y >= 0 && p.y <= size.height),
            spacingDistance,
            { width: size.width, height: size.height, margin: PIN_MARGIN },
            selectedPin?.id,
          );
    // Cap radial spider-ray drift at world/overview zoom so pins stay near their true country.
    const pinPlacements: PinPlacement[] = Number.isFinite(maxSpiderRadius)
      ? rawPinPlacements.map((placement) => {
          const dx = placement.x - placement.originX;
          const dy = placement.y - placement.originY;
          const dist = Math.hypot(dx, dy);
          if (dist <= maxSpiderRadius || dist === 0) {
            return placement;
          }
          const scaleFactor = maxSpiderRadius / dist;
          const x = placement.originX + dx * scaleFactor;
          const y = placement.originY + dy * scaleFactor;
          return {
            ...placement,
            x,
            y,
            moved: Math.hypot(x - placement.originX, y - placement.originY) > 0.5,
          };
        })
      : rawPinPlacements;
    const placementById = new Map(pinPlacements.map((placement) => [placement.id, placement]));
    const pinById = new Map(projection.pins.map((pin) => [pin.id, pin]));
    const stopScreenPoints: ScreenPoint[] = [];
    for (const placement of pinPlacements) {
      const pin = pinById.get(placement.id);
      if (pin?.role !== "stop") {
        continue;
      }
      stopScreenPoints.push({ x: placement.x, y: placement.y });
    }
    // Deterministic screen-space nudge keeps ideas clear of numbered stop circles.
    const ideaNudgeById = new Map<string, ScreenOffset>();
    for (const placement of pinPlacements) {
      const pin = pinById.get(placement.id);
      if (pin?.role !== "idea") {
        continue;
      }
      const nudge = ideaPinNudge({ x: placement.x, y: placement.y }, stopScreenPoints, pin.id);
      if (nudge.x !== 0 || nudge.y !== 0) {
        ideaNudgeById.set(pin.id, nudge);
      }
    }

    const worldTiles: number[] = [];
    if (view !== null && scale > 0) {
      const halfWorldWidth = size.width / (2 * scale);
      const firstTile = Math.floor((view.centerX - halfWorldWidth) / WORLD_WIDTH);
      const lastTile = Math.floor((view.centerX + halfWorldWidth) / WORLD_WIDTH);
      for (
        let tile = firstTile;
        tile <= lastTile && worldTiles.length < MAX_WORLD_TILES;
        tile += 1
      ) {
        worldTiles.push(tile);
      }
    }

    // Layer legs: out-of-scope first, then ghost, then active in-scope on top.
    const sortedLegs = [...projection.legs].sort((a, b) => {
      const rank = (leg: ProjectedLeg) => (!leg.inScope ? 0 : leg.ghost ? 1 : 2);
      return rank(a) - rank(b);
    });
    const legElements =
      view !== null
        ? sortedLegs.flatMap((leg) => {
            const from = worldToScreen({ x: leg.fromX, y: leg.fromY }, view, size);
            const to = worldToScreen({ x: leg.toX, y: leg.toY }, view, size);
            const d = legSvgPath(from, to, leg.mode);
            const dash = legDashArray(leg.mode, leg.ghost);
            const width = legStrokeWidth(leg.mode, leg.ghost);
            const opacity = legOpacity(leg);
            const showCasing = leg.inScope && !leg.ghost && leg.mode !== "flight";
            const items = [];
            if (showCasing) {
              items.push(
                h.path.key(`${leg.id}:casing`).attrs({
                  d,
                  class: "journey-map__leg-casing",
                  "stroke-width": String(width + 3),
                }),
              );
            }
            items.push(
              h.path.key(leg.id).attrs({
                d,
                class: [
                  "journey-map__leg",
                  `journey-map__leg--${leg.mode}`,
                  leg.ghost ? "is-ghost" : "",
                  leg.inScope ? "is-in-scope" : "is-out-of-scope",
                ]
                  .filter(Boolean)
                  .join(" "),
                style: `--leg-color: ${legColor(leg.mode)}`,
                "stroke-width": String(width),
                "stroke-opacity": String(opacity),
                ...(dash !== undefined ? { "stroke-dasharray": dash } : {}),
              }),
            );
            items.push(
              h.path
                .key(`${leg.id}:hit`)
                .attrs({
                  d,
                  class: LEG_HIT_CLASS,
                  fill: "none",
                  stroke: "transparent",
                  "pointer-events": "stroke",
                  "stroke-width": String(LEG_HIT_WIDTH),
                  "stroke-linecap": "round",
                  "stroke-linejoin": "round",
                })
                .on(
                  "click",
                  JourneyMapMessage.ClickedStop({
                    id: legSelectionTargetId(leg),
                  }),
                ),
            );
            return items;
          })
        : [];

    const detour = h.props.detour ?? null;
    const detourWorld = detourWorldPoints(detour);
    const detourScreen =
      view !== null && detourWorld !== null
        ? detourWorld.points.map((point) => worldToScreen(point, view, size))
        : null;
    const detourCandidateScreen =
      view !== null && detourWorld !== null
        ? worldToScreen(detourWorld.candidate, view, size)
        : null;
    const detourD = detourScreen === null ? null : detourSvgPath(detourScreen);
    const detourElements =
      detourD === null
        ? []
        : [
            h.path.key("detour:casing").attrs({
              d: detourD,
              class: "journey-map__leg-casing",
              "stroke-width": String(DETOUR_CASING_WIDTH),
            }),
            h.path
              .key("detour:line")
              .attrs({
                d: detourD,
                fill: "none",
                "stroke-width": String(DETOUR_LINE_WIDTH),
                "stroke-dasharray": DETOUR_DASH_ARRAY,
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
                "stroke-opacity": DETOUR_LINE_OPACITY,
                "pointer-events": "none",
              })
              .style({ stroke: DETOUR_COLOR }),
          ];
    const detourLabelText = detour === null ? "" : detourMarkerLabel(detour);
    const detourDeltaText = detour === null ? "" : detour.delta.trim();
    const detourMarker =
      detour === null || detourCandidateScreen === null
        ? null
        : h.div
            .key("detour-marker")
            .class("journey-map__detour-marker")
            .attrs({
              role: "note",
              "aria-label":
                detourDeltaText === ""
                  ? detourLabelText
                  : `${detourLabelText} · ${detourDeltaText}`,
            })
            .style({
              ...DETOUR_MARKER_STYLE,
              left: `${detourCandidateScreen.x}px`,
              top: `${detourCandidateScreen.y}px`,
            })
            .children(
              h.span
                .style(DETOUR_PIN_STYLE)
                .children(
                  h.span.style(DETOUR_PULSE_STYLE).children(""),
                  h.span.style(DETOUR_DOT_STYLE).children(""),
                ),
              h.span
                .style(DETOUR_READOUT_STYLE)
                .children(
                  h.span.style(DETOUR_LABEL_STYLE).children(detourLabelText),
                  detourDeltaText === ""
                    ? null
                    : h.span.style(DETOUR_DELTA_STYLE).children(detourDeltaText),
                ),
            );

    const worldTransform =
      view !== null && scale > 0
        ? `translate(${size.width / 2 - view.centerX * scale} ${size.height / 2 - view.centerY * scale}) scale(${scale})`
        : "";

    const minZoom = size.width > 0 && size.height > 0 ? minimumZoom(size) : 1;
    const canZoomIn = view !== null && view.zoom < MAX_ZOOM - ZOOM_EPSILON;
    const canZoomOut = view !== null && view.zoom > minZoom + ZOOM_EPSILON;
    const mapLabel = trip.title.trim() !== "" ? `Journey map for ${trip.title}` : "Journey map";

    const leaderElements = pinPlacements.map((placement) => {
      if (!placement.moved) {
        return null;
      }
      const pin = projection.pins.find((item) => item.id === placement.id);
      if (pin === undefined) {
        return null;
      }
      const opacity = pinOpacity(pin.role, pin.inScope);
      return h.g
        .key(placement.id)
        .attrs({ opacity: String(opacity) })
        .children(
          h.line.attrs({
            x1: String(placement.originX),
            y1: String(placement.originY),
            x2: String(placement.x),
            y2: String(placement.y),
            class: "journey-map__leader",
          }),
          h.circle.attrs({
            cx: String(placement.originX),
            cy: String(placement.originY),
            r: "2.5",
            class: "journey-map__anchor",
          }),
        );
    });

    const canvas =
      view !== null && size.width > 0 && size.height > 0 && scale > 0
        ? h.svg
            .class("journey-map__canvas")
            .attrs({
              viewBox: `0 0 ${size.width} ${size.height}`,
              width: String(size.width),
              height: String(size.height),
              "aria-hidden": "true",
            })
            .children(
              h.defs(
                model.landPaths !== null && model.landPaths.length > 0
                  ? h.g
                      .id(LAND_GROUP_ID)
                      .class("journey-map__land-group")
                      .children(
                        model.landPaths.map((outline, index) =>
                          h.path.key(String(index)).attr("d", outline).class("journey-map__land"),
                        ),
                      )
                  : null,
              ),
              h.g.attrs({ transform: worldTransform }).children(
                model.landPaths !== null && model.landPaths.length > 0
                  ? worldTiles.map((tile) =>
                      h.use.key(String(tile)).attrs({
                        href: `#${LAND_GROUP_ID}`,
                        transform: `translate(${tile * WORLD_WIDTH} 0)`,
                      }),
                    )
                  : null,
                model.worldFailed
                  ? worldTiles.map((tile) =>
                      h.image.key(`fallback-${tile}`).attrs({
                        href: resolveWorldHref(),
                        x: String(tile * WORLD_WIDTH),
                        y: "0",
                        width: String(WORLD_WIDTH),
                        height: String(WORLD_HEIGHT),
                        preserveAspectRatio: "none",
                        class: "journey-map__world-image",
                      }),
                    )
                  : null,
              ),
              legElements.length > 0 || detourElements.length > 0
                ? h.g
                    .class("journey-map__route-group")
                    .children([...legElements, ...detourElements])
                : null,
              h.g.class("journey-map__leaders").children(leaderElements),
            )
        : null;

    // Render pins in ascending rank order so in-scope active stops sit above dimmed ones.
    const entryModeById = new Map<string, Mode>();
    for (const entry of trip.entries) {
      if (entry.mode !== undefined) {
        entryModeById.set(entry.id, entry.mode);
      }
    }
    const renderMonoIcon = (
      primitives: readonly IconPrimitive[],
      size: string,
      extraClass?: string,
    ) =>
      h.svg
        .class(extraClass)
        .attrs({
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
        .children(
          primitives.map((item) => {
            if (item.tag === "circle") {
              return h.circle.attrs(item.attrs);
            }
            if (item.tag === "rect") {
              return h.rect.attrs(item.attrs);
            }
            return h.path.attrs(item.attrs);
          }),
        );
    const drawOrder = [...orderedPins].reverse();
    const labels: ScreenPoint[] = [];
    const pins = h.div.class("journey-map__pins").children(
      view !== null
        ? drawOrder.map((pin) => {
            const placement = placementById.get(pin.id);
            if (placement === undefined) {
              return null;
            }
            const active = selectedPin?.id === pin.id;
            const labelOwner = labelOwnerByPlace.get(pin.placeId)?.id === pin.id;
            const ideaLabelText = pin.role === "idea" ? projectedPinLabel(pin) : "";
            const ideaPinned =
              pin.role === "idea" &&
              ideaLabelText !== "" &&
              (pinIsNearby(pin) || (pin.inScope && scopeId !== "") || active);
            const allowLabel = (labelOwner && (pin.inScope || active)) || ideaPinned;
            const hasLabel = labelOwner || (pin.role === "idea" && ideaLabelText !== "");
            const sides = (pin.number ?? 1) % 2 === 0 ? [1, -1] : [-1, 1];
            const side = allowLabel
              ? sides.find((direction) => {
                  const y = placement.y + direction * 32;
                  return (
                    y > 8 &&
                    y < size.height - 8 &&
                    !pinPlacements.some(
                      (p) => Math.abs(p.x - placement.x) < 52 && Math.abs(p.y - y) < 28,
                    ) &&
                    !labels.some((p) => Math.abs(p.x - placement.x) < 68 && Math.abs(p.y - y) < 18)
                  );
                })
              : undefined;
            const labelBelow =
              side === 1 || (side === undefined && placement.y < LABEL_ABOVE_MIN_Y);
            if (allowLabel && (side !== undefined || active)) {
              labels.push({
                x: placement.x,
                y: placement.y + (labelBelow ? 32 : -32),
              });
            }
            const labelAlign =
              placement.x < LABEL_EDGE
                ? "left"
                : placement.x > size.width - LABEL_EDGE
                  ? "right"
                  : "center";
            const nudge = ideaNudgeById.get(pin.id);
            const entryMode = entryModeById.get(pin.entryId);
            const discChildren =
              pin.role === "stop"
                ? [String(pin.number ?? 1)]
                : pin.role === "stay"
                  ? [renderMonoIcon(kindIconPrimitives("stay"), "14", "journey-map__pin-icon")]
                  : pin.role === "idea"
                    ? [
                        renderMonoIcon(
                          entryIconPrimitives({
                            kind: pin.kind ?? "note",
                            ...(entryMode !== undefined ? { mode: entryMode } : {}),
                          }),
                          "14",
                          "journey-map__pin-icon",
                        ),
                      ]
                    : pin.role === "option-inactive"
                      ? [h.span.class("journey-map__pin-ghost-dot").attr("aria-hidden", "true")]
                      : [];
            return h.button
              .key(pin.id)
              .attr("type", "button")
              .class(
                "journey-map__pin",
                `journey-map__pin--${pin.role}`,
                active && "is-active",
                !pin.inScope && "is-out-of-scope",
                (side === undefined || !pin.inScope) && !ideaPinned && "crowded",
              )
              .style({
                left: `${placement.x}px`,
                top: `${placement.y}px`,
                opacity: String(pinOpacity(pin.role, pin.inScope)),
                "--pin-color": pin.color ?? "var(--wb-place)",
                "--idea-nudge-x": `${Math.round(nudge?.x ?? 0)}px`,
                "--idea-nudge-y": `${Math.round(nudge?.y ?? 0)}px`,
              })
              .attr("data-role", pin.role)
              .attr("data-in-scope", pin.inScope ? "true" : "false")
              .attr("data-label", labelBelow ? "below" : "above")
              .attr("data-align", labelAlign)
              .attr("aria-label", pinAriaLabel(pin))
              .attr("aria-pressed", active ? "true" : "false")
              .attr("title", pinTooltip(pin))
              .on(
                "click",
                JourneyMapMessage.ClickedStop({
                  id: pinNextVisitId(pin, selectedId),
                }),
              )
              .children(
                h.span
                  .class("journey-map__pin-disc", `journey-map__pin-disc--${pin.role}`)
                  .attr("aria-hidden", "true")
                  .children(...discChildren),
                hasLabel
                  ? h.span
                      .class("journey-map__pin-label")
                      .attr("aria-hidden", "true")
                      .children(pin.role === "idea" ? ideaLabelText : pin.label)
                  : null,
              );
          })
        : null,
      detourMarker,
    );

    const surface = h.div
      .class("journey-map__surface")
      .attrs({
        role: "region",
        "aria-label": mapLabel,
        "aria-describedby": HINT_ID,
        tabindex: "0",
      })
      .on(
        "keydown",
        ({ key, shift }) =>
          model.view !== null && MAP_KEYS.has(key)
            ? JourneyMapMessage.PressedKey({ key, shift })
            : undefined,
        { preventDefault: true },
      )
      .on("contextmenu", () => undefined, { preventDefault: "always" })
      .children(canvas, pins);

    const controls = h.div
      .class("journey-map__controls")
      .attr("role", "group")
      .attr("aria-label", "Map controls")
      .children(
        h.button
          .key("zoom-in")
          .attr("type", "button")
          .class("journey-map__control")
          .on("click", JourneyMapMessage.ClickedZoomIn())
          .disabled(!canZoomIn)
          .attr("aria-label", "Zoom in")
          .attr("title", "Zoom in")
          .children(h.span.attr("aria-hidden", "true").children("+")),
        h.button
          .key("zoom-out")
          .attr("type", "button")
          .class("journey-map__control")
          .on("click", JourneyMapMessage.ClickedZoomOut())
          .disabled(!canZoomOut)
          .attr("aria-label", "Zoom out")
          .attr("title", "Zoom out")
          .children(h.span.attr("aria-hidden", "true").children("−")),
        showFitFocus
          ? h.button
              .key("fit-focus")
              .attr("type", "button")
              .class("journey-map__control", "journey-map__control--focus")
              .on("click", JourneyMapMessage.ClickedFitFocus())
              .disabled(view === null)
              .attr("aria-label", "Fit focus on map")
              .attr("title", "Fit focus on map")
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
                  })
                  .children(
                    h.circle.attrs({ cx: "8", cy: "8", r: "5.2" }),
                    h.path.attr("d", "M8 5.2v5.6M5.2 8h5.6"),
                  ),
              )
          : null,
        h.button
          .key("fit")
          .attr("type", "button")
          .class("journey-map__control")
          .on("click", JourneyMapMessage.ClickedFit())
          .disabled(view === null)
          .attr("aria-label", "Fit map to trip")
          .attr("title", "Fit map to trip")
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
              .children(h.path.attr("d", "M2 6V2h4M10 2h4v4M14 10v4h-4M6 14H2v-4")),
          ),
      );

    const empty = isEmpty
      ? h.div
          .class("journey-map__empty")
          .attr("role", "status")
          .children(
            h.div.class("journey-map__empty-body").children(
              h.svg
                .class("journey-map__empty-icon")
                .attrs({
                  width: "28",
                  height: "28",
                  viewBox: "0 0 28 28",
                  "aria-hidden": "true",
                })
                .children(
                  h.circle.attrs({
                    cx: "14",
                    cy: "11",
                    r: "7",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "1.8",
                  }),
                  h.path.attrs({
                    d: "M14 23v3",
                    fill: "none",
                    stroke: "currentColor",
                    "stroke-width": "1.8",
                    "stroke-linecap": "round",
                  }),
                  h.circle.attrs({
                    cx: "14",
                    cy: "11",
                    r: "2.8",
                    fill: "var(--wb-active)",
                  }),
                ),
              h.p.class("journey-map__empty-title").children("No pins on the map yet"),
              h.p
                .class("journey-map__empty-note")
                .children("Right-click or long-press the map to drop a pin."),
            ),
          )
      : null;

    const totalPins = projection.pins.length;
    const inScopePins = projection.pins.filter((pin) => pin.inScope).length;
    const countLabel =
      scopeId !== ""
        ? `${inScopePins} of ${totalPins} in focus`
        : `${totalPins} ${totalPins === 1 ? "place" : "places"}`;

    const hint = h.p
      .class("journey-map__hint")
      .attr("id", HINT_ID)
      .children(
        h.span.class("journey-map__hint-count").children(countLabel),
        h.span.class("journey-map__hint-sep").attr("aria-hidden", "true").children("·"),
        h.span
          .class("journey-map__hint-action", "journey-map__hint-action--desktop")
          .children("Right-click or hold to pin"),
        h.span
          .class("journey-map__hint-action", "journey-map__hint-action--touch")
          .children("Hold to pin"),
      );

    const legendDaySwatches = DAY_PALETTE.map((color, index) =>
      h.span
        .key(`legend-day-${index}`)
        .class("journey-legend__day-dot")
        .style({ backgroundColor: color })
        .children(String(index + 1)),
    );
    const legendIdeaSwatches = AREA_PALETTE.map((color, index) =>
      h.span
        .key(`legend-area-${index}`)
        .class("journey-legend__idea-dot")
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
        .class("journey-legend__line-row")
        .children(
          h.svg
            .class("journey-legend__line", `journey-legend__line--${mode}`)
            .attrs({
              width: "28",
              height: "10",
              viewBox: "0 0 28 10",
              "aria-hidden": "true",
            })
            .children(h.line.attrs(attrs)),
          renderMonoIcon(modeIconPrimitives(mode), "12", "journey-legend__mode-icon"),
          h.span.children(modeLabel(mode)),
        );
    });
    const legendCard = model.legendOpen
      ? h.div
          .class("journey-map__legend-card")
          .attr("id", LEGEND_ID)
          .attrs({ role: "group", "aria-label": "Map legend" })
          .children(
            h.div.class("journey-legend__title").children("Map legend"),
            h.div
              .class("journey-legend__section")
              .children(
                h.div.class("journey-legend__heading").children("Day stops"),
                h.div.class("journey-legend__swatches").children(legendDaySwatches),
              ),
            h.div
              .class("journey-legend__section")
              .children(
                h.div.class("journey-legend__heading").children("Loose ideas"),
                h.div.class("journey-legend__swatches").children(legendIdeaSwatches),
              ),
            h.div.class("journey-legend__section").children(
              h.div.class("journey-legend__heading").children("Stays"),
              h.div.class("journey-legend__swatches").children(
                h.span
                  .class("journey-legend__stay-dot")
                  .attr("aria-hidden", "true")
                  .children(renderMonoIcon(kindIconPrimitives("stay"), "12")),
              ),
            ),
            h.ul.class("journey-legend__lines").children(legendLines),
          )
      : null;
    const legendToggle = h.button
      .key("legend-toggle")
      .attr("type", "button")
      .class("journey-map__legend-toggle")
      .attr("aria-label", model.legendOpen ? "Hide map legend" : "Show map legend")
      .attr("aria-expanded", model.legendOpen ? "true" : "false")
      .attr("aria-controls", LEGEND_ID)
      .attr("title", "Map legend")
      .on("click", JourneyMapMessage.ClickedToggleLegend())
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
    const legend = h.div.class("journey-map__legend").children(legendCard, legendToggle);

    const centerLatLon = view !== null ? unproject(view.centerX, view.centerY) : null;
    const draftPing = h.props.draftPing ?? null;
    const pingLayer =
      view !== null && ((h.props.trip.pings?.length ?? 0) > 0 || draftPing !== null)
        ? h.div
            .class("journey-ping-layer")
            .attr("aria-label", "Map pings")
            .children(
              (h.props.trip.pings ?? []).map((ping) => {
                const worldPt = project(ping.lat, ping.lon);
                const screenPt = worldToScreen(worldPt, view, size);
                const elevated = ping.elevatedEntryId !== undefined;
                const open = ping.id === (h.props.activePingId ?? "");
                const count = ping.comments.length;
                return h.button
                  .key(`ping-${ping.id}`)
                  .attr("type", "button")
                  .class("journey-ping-marker", elevated && "is-elevated", open && "is-open")
                  .attr("data-ping-id", ping.id)
                  .attr("aria-pressed", open ? "true" : "false")
                  .attr(
                    "aria-label",
                    elevated
                      ? `Map ping (elevated): ${ping.title}`
                      : count > 0
                        ? `Map ping: ${ping.title} (${count} ${count === 1 ? "comment" : "comments"})`
                        : `Map ping: ${ping.title}`,
                  )
                  .style({
                    left: `${screenPt.x}px`,
                    top: `${screenPt.y}px`,
                  })
                  .on("click", JourneyMapMessage.SelectPing({ id: ping.id }))
                  .children(
                    h.span.class("journey-ping-marker__dot").attr("aria-hidden", "true"),
                    elevated
                      ? h.span.class("journey-ping-marker__check").children("✓")
                      : count > 0
                        ? h.span.class("journey-ping-marker__cnt").children(String(count))
                        : null,
                    h.span.class("journey-ping-marker__lbl").children(ping.title),
                  );
              }),
              draftPing !== null
                ? (() => {
                    const worldPt = project(draftPing.lat, draftPing.lon);
                    const screenPt = worldToScreen(worldPt, view, size);
                    return h.div
                      .key("ping-draft")
                      .class("journey-ping-marker is-draft")
                      .attr("aria-hidden", "true")
                      .style({
                        left: `${screenPt.x}px`,
                        top: `${screenPt.y}px`,
                      })
                      .children(
                        h.span.class("journey-ping-marker__pulse"),
                        h.span.class("journey-ping-marker__dot"),
                      );
                  })()
                : null,
            )
        : null;

    let activeAnchorAttrs: Record<string, string> = {};
    if (view !== null) {
      if (draftPing !== null) {
        const pt = worldToScreen(project(draftPing.lat, draftPing.lon), view, size);
        activeAnchorAttrs = {
          "data-anchor-x": String(Math.round(pt.x * 10) / 10),
          "data-anchor-y": String(Math.round(pt.y * 10) / 10),
          "data-anchor-kind": "draft",
        };
      } else {
        const activeId = h.props.activePingId ?? "";
        if (activeId !== "") {
          const ping = (h.props.trip.pings ?? []).find((item) => item.id === activeId);
          if (ping !== undefined) {
            const pt = worldToScreen(project(ping.lat, ping.lon), view, size);
            activeAnchorAttrs = {
              "data-anchor-x": String(Math.round(pt.x * 10) / 10),
              "data-anchor-y": String(Math.round(pt.y * 10) / 10),
              "data-anchor-kind": "ping",
            };
          }
        }
      }
    }

    const peers = h.props.peers ?? [];
    const peerLayer =
      view !== null && peers.length > 0
        ? h.div
            .class("wb-peer-layer")
            .attr("aria-label", "Live collaborators")
            .children(
              peers.map((peer) => {
                const worldPt = project(peer.lat, peer.lon);
                const screenPt = worldToScreen(worldPt, view, size);
                const edge = computeEdgeIndicator(screenPt.x, screenPt.y, size.width, size.height);
                const initial = (peer.name[0] ?? "?").toUpperCase();
                if (edge !== null) {
                  return h.button
                    .key(`peer-edge-${peer.clientId}`)
                    .attr("type", "button")
                    .class("wb-peer-edge-indicator is-visible")
                    .style({
                      left: `${edge.x.toFixed(1)}px`,
                      top: `${edge.y.toFixed(1)}px`,
                      "--peer-color": peer.color,
                    } as Record<string, string>)
                    .on("click", JourneyMapMessage.FocusPeer({ clientId: peer.clientId }))
                    .children(
                      h.span.class("wb-peer-edge-avatar").children(initial),
                      h.span.class("wb-peer-edge-text").children(`${edge.arrow} ${peer.name}`),
                    );
                }
                return h.div
                  .key(`peer-${peer.clientId}`)
                  .class("wb-peer-cursor")
                  .attr("data-peer-id", peer.clientId)
                  .style({
                    transform: `translate3d(${screenPt.x.toFixed(1)}px, ${screenPt.y.toFixed(1)}px, 0)`,
                    "--peer-color": peer.color,
                  } as Record<string, string>)
                  .children(
                    h.svg
                      .class("wb-peer-pointer")
                      .attrs({
                        viewBox: "0 0 24 24",
                        width: "22",
                        height: "22",
                        "aria-hidden": "true",
                      })
                      .children(
                        h.path.attrs({
                          d: PEER_POINTER_SVG_PATH,
                          fill: peer.color,
                          stroke: "#ffffff",
                          "stroke-width": "1.8",
                          "stroke-linejoin": "round",
                        }),
                      ),
                    h.span.class("wb-peer-tag").children(peer.name),
                    peer.whisperText !== undefined && peer.whisperText.trim() !== ""
                      ? h.div.class("wb-peer-whisper is-visible").children(peer.whisperText)
                      : null,
                  );
              }),
            )
        : null;

    return h.div
      .class(
        "journey-map",
        model.dragging && "journey-map--dragging",
        h.props.pingMode === true && "is-ping-mode",
        view !== null && view.zoom < IDEA_LABEL_MIN_ZOOM && "journey-map--zoomed-out",
      )
      .attrs({
        ...(centerLatLon !== null
          ? {
              "data-center-lat": centerLatLon.lat.toFixed(6),
              "data-center-lon": centerLatLon.lon.toFixed(6),
            }
          : {}),
        ...activeAnchorAttrs,
      })
      .onMount(ObserveJourneyMap())
      .children(surface, pingLayer, peerLayer, controls, legend, empty, hint);
  },
});
