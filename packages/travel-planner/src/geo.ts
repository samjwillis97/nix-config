import type { Day, Entry, Kind, Mode, Place, Trip } from "./types.ts";
import { isTransitDay } from "./dayLabels.ts";
import {
  AREA_PALETTE,
  DAY_PALETTE,
  distanceKm as greatCircleDistanceKm,
  entryEmoji,
  estimateLegMinutes,
  legColor,
} from "./mapsLinks.ts";

// World basemap frame: equirectangular, 2:1, matching public/world.svg.
export const WORLD_WIDTH = 1000;
export const WORLD_HEIGHT = 500;
export const MIN_PIN_DISTANCE = 44;
export const MAX_ZOOM = 2400;
export const MAX_FIT_ZOOM = 16;
export const IDEA_CLUSTER_KM = 4;
export const NEARBY_IDEA_KM = 15;

const FIT_MIN_SPAN_X = 70;
const FIT_MIN_SPAN_Y = 60;
const FIT_PADDING_RATIO = 0.12;
const FIT_PADDING_MIN = 28;
const FIT_PADDING_MAX = 72;
const MIN_ZOOM_RATIO = 0.8;
const PIN_RING_BASE = 1.02;
const PIN_RING_STEP = 0.35;
const PIN_RING_LIMIT = 16;
const PIN_MIN_ANGLES = 24;
const PIN_ANGLE_STEP_RATIO = 0.25;
const PIN_MAX_ANGLES = 120;
const PIN_MOVED_EPSILON = 0.5;
const COLLISION_EPSILON = 1e-6;
const EPSILON = 1e-9;
const FALLBACK_STOP_LABEL = "Stop";
const ADJACENT_DAY_OFFSET = 1;
const ENTRY_KIND_GROUP = "group";
const ENTRY_KIND_LEG = "leg";
const ENTRY_KIND_STAY = "stay";
const DAY_KIND_BUCKET = "bucket";
const INBOX_SCOPE_ID = "inbox";
const DEFAULT_LEG_MODE: Mode = "other";
const SHORT_LINK_MODE: Mode = "walk";
const SHORT_LINK_WALK_KM = 3;
const BRIDGING_LEG_CORRIDOR_KM = 35;
const BRIDGING_LEG_CORRIDOR_RATIO = 0.4;
const SAME_ENDPOINT_KM = 0.25;
const BOOKEND_FLIGHT_MIN_KM = 1500;
const DERIVED_LEG_PREFIX = "link:";
const PIN_ROLE_STOP: ProjectedPinRole = "stop";
const PIN_ROLE_STAY: ProjectedPinRole = "stay";
const PIN_ROLE_IDEA: ProjectedPinRole = "idea";
const PIN_ROLE_OPTION_INACTIVE: ProjectedPinRole = "option-inactive";
const STAY_PIN_COLOR = "#6d4996";
const LOOSE_IDEA_LABEL = "Loose idea";

export interface Size {
  width: number;
  height: number;
}

export interface ScreenPoint {
  x: number;
  y: number;
}

export interface WorldPoint {
  x: number;
  y: number;
}

export interface LatLon {
  lat: number;
  lon: number;
}

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// Zoom is relative to a cover fit, so resizing the pane preserves the framed area.
export interface View {
  centerX: number;
  centerY: number;
  zoom: number;
}

export interface MapStop {
  id: string;
  number: number;
  title: string;
  label: string;
  placeId: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
}

// Located places that are destinations or saved without a numbered stop.
interface MapExtra {
  id: string;
  name: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
}

export interface MapData {
  stops: MapStop[];
  route: WorldPoint[];
  extras: MapExtra[];
  bounds: Bounds | null;
}

export type ProjectedPinRole = "stop" | "stay" | "idea" | "option-inactive";

export interface ProjectedPin {
  id: string;
  entryId: string;
  placeId: string;
  label: string;
  title: string;
  dayId?: string;
  role: ProjectedPinRole;
  number?: number;
  inScope: boolean;
  nearby?: boolean;
  lat: number;
  lon: number;
  x: number;
  y: number;
  visitIds: string[];
  kind?: Kind;
  emoji?: string;
  color?: string;
  areaGroup?: number;
  dayIndex?: number;
  areaLabel?: string;
}

export interface ProjectedLeg {
  id: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  fromLabel?: string;
  toLabel?: string;
  fromPlaceId?: string;
  toPlaceId?: string;
  mode: Mode;
  dayId?: string;
  entryId?: string;
  fromEntryId?: string;
  toEntryId?: string;
  inScope: boolean;
  ghost: boolean;
  color?: string;
  estimatedMin?: number;
  distanceKm?: number;
}

export interface MapProjection {
  pins: ProjectedPin[];
  legs: ProjectedLeg[];
  bounds: Bounds | null;
  scopeBounds: Bounds | null;
}

export interface MapProjectionOptions {
  scopeId?: string;
  showFlights?: boolean;
}

export interface PinInput {
  id: string;
  x: number;
  y: number;
}

export interface PinPlacement {
  id: string;
  x: number;
  y: number;
  originX: number;
  originY: number;
  moved: boolean;
}

export interface LayoutBounds {
  width: number;
  height: number;
  margin?: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function normalizeLon(lon: number): number {
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

function projectUnwrapped(lat: number, lon: number): WorldPoint {
  return {
    x: ((lon + 180) / 360) * WORLD_WIDTH,
    y: ((90 - clamp(lat, -90, 90)) / 180) * WORLD_HEIGHT,
  };
}

export function project(lat: number, lon: number): WorldPoint {
  return projectUnwrapped(lat, normalizeLon(lon));
}

export function unproject(x: number, y: number): LatLon {
  return {
    lat: clamp(90 - (y / WORLD_HEIGHT) * 180, -90, 90),
    lon: normalizeLon((x / WORLD_WIDTH) * 360 - 180),
  };
}

// Returns longitudes in the shortest circular arc, aligned with the input order.
export function unwrapLongitudes(lons: readonly number[]): number[] {
  if (lons.length === 0) {
    return [];
  }

  const normalized = lons.map(normalizeLon);
  if (normalized.length === 1) {
    return normalized;
  }

  // Cut the circle at its largest gap so no point wraps across the seam.
  const sorted = [...normalized].sort((a, b) => a - b);
  let bestGap = -1;
  let start = sorted[0];
  for (let index = 0; index < sorted.length; index += 1) {
    const current = sorted[index];
    const next = index === sorted.length - 1 ? sorted[0] + 360 : sorted[index + 1];
    const gap = next - current;
    if (gap > bestGap + EPSILON) {
      bestGap = gap;
      start = index === sorted.length - 1 ? sorted[0] : sorted[index + 1];
    }
  }

  return normalized.map((lon) => {
    let value = lon;
    while (value < start - EPSILON) {
      value += 360;
    }
    while (value >= start + 360 - EPSILON) {
      value -= 360;
    }
    return value;
  });
}

// Day order first, then each entry's depth-first outline, then the notebook.
export function orderedEntries(trip: Trip): Entry[] {
  const days = trip.days ?? [];
  const entries = trip.entries ?? [];
  const dayIds = new Set(days.map((day) => day.id));

  const grouped = new Map<string | undefined, Entry[]>();
  for (const item of entries) {
    const key = item.dayId !== undefined && dayIds.has(item.dayId) ? item.dayId : undefined;
    const list = grouped.get(key);
    if (list) {
      list.push(item);
    } else {
      grouped.set(key, [item]);
    }
  }

  const ordered: Entry[] = [];
  const visited = new Set<Entry>();
  const emitGroup = (list: Entry[] | undefined): void => {
    if (!list || list.length === 0) {
      return;
    }

    const ids = new Set(list.map((item) => item.id));
    const children = new Map<string, Entry[]>();
    const roots: Entry[] = [];
    for (const item of list) {
      const parentId = item.parentId;
      if (parentId === undefined || parentId === item.id || !ids.has(parentId)) {
        roots.push(item);
        continue;
      }
      const siblings = children.get(parentId);
      if (siblings) {
        siblings.push(item);
      } else {
        children.set(parentId, [item]);
      }
    }

    const visit = (item: Entry): void => {
      if (visited.has(item)) {
        return;
      }
      visited.add(item);
      ordered.push(item);
      for (const child of children.get(item.id) ?? []) {
        visit(child);
      }
    };

    for (const root of roots) {
      visit(root);
    }
    // Cyclic or cross-linked parents fall back to array order without recursing forever.
    for (const item of list) {
      visit(item);
    }
  };

  for (const day of days) {
    emitGroup(grouped.get(day.id));
  }
  emitGroup(grouped.get(undefined));
  return ordered;
}

function dayKind(day: Day): string | undefined {
  return (day as Day & { kind?: string }).kind;
}

function entryKind(entry: Entry): Kind {
  return entry.kind;
}

function entryIsIdea(entry: Entry): boolean {
  return (entry as Entry & { isIdea?: boolean }).isIdea === true;
}

function entryActiveOptionId(entry: Entry): string | undefined {
  return (entry as Entry & { activeOptionId?: string }).activeOptionId;
}

function bucketDayIds(days: readonly Day[]): Set<string> {
  const ids = new Set<string>();
  for (const day of days) {
    if (dayKind(day) === DAY_KIND_BUCKET) {
      ids.add(day.id);
    }
  }
  return ids;
}

function locatePlace(place: Place): LatLon | null {
  const { lat, lon } = place;
  if (typeof lat !== "number" || typeof lon !== "number") {
    return null;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < -90 || lat > 90) {
    return null;
  }
  return { lat, lon: normalizeLon(lon) };
}

export function boundsOf(points: readonly WorldPoint[]): Bounds | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let found = false;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      continue;
    }
    found = true;
    if (point.x < minX) {
      minX = point.x;
    }
    if (point.x > maxX) {
      maxX = point.x;
    }
    if (point.y < minY) {
      minY = point.y;
    }
    if (point.y > maxY) {
      maxY = point.y;
    }
  }
  return found ? { minX, minY, maxX, maxY } : null;
}

// Collects places anchored by non-flight entries or clearly in-trip legs so external hubs stand out.
function buildInternalPlaceIds(
  trip: Trip,
  placeById: ReadonlyMap<string, Place>,
  bucketDays: ReadonlySet<string>,
  dayById: ReadonlyMap<string, Day>,
  firstDayId: string | undefined,
  lastDayId: string | undefined,
): Set<string> {
  const internal = new Set<string>();
  for (const entry of trip.entries ?? []) {
    if (entry.kind === ENTRY_KIND_GROUP) {
      continue;
    }
    if (entry.kind === ENTRY_KIND_LEG && entry.mode === "flight") {
      const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
      if (day !== undefined && (bucketDays.has(day.id) || isTransitDay(trip, day))) {
        continue;
      }
      const onBoundaryDay =
        entry.dayId !== undefined && (entry.dayId === firstDayId || entry.dayId === lastDayId);
      if (onBoundaryDay) {
        const from = locatedPlaceFor(entry.placeId, placeById);
        const to = locatedPlaceFor(entry.toPlaceId, placeById);
        if (from && to && greatCircleDistanceKm(from.coord, to.coord) >= BOOKEND_FLIGHT_MIN_KM) {
          continue;
        }
      }
    }
    if (entry.placeId !== undefined) {
      internal.add(entry.placeId);
    }
    if (entry.toPlaceId !== undefined) {
      internal.add(entry.toPlaceId);
    }
  }
  return internal;
}

// Distinguishes long-haul arriving/departing hub flights from mid-trip regional flights.
function isBookendFlight(
  entry: Entry,
  trip: Trip,
  placeById: ReadonlyMap<string, Place>,
  bucketDays: ReadonlySet<string>,
): boolean {
  if (entry.kind !== ENTRY_KIND_LEG || entry.mode !== "flight" || entry.dayId === undefined) {
    return false;
  }
  const dayById = new Map<string, Day>();
  const scheduledDays: Day[] = [];
  for (const day of trip.days ?? []) {
    dayById.set(day.id, day);
    if (!bucketDays.has(day.id)) {
      scheduledDays.push(day);
    }
  }
  const day = dayById.get(entry.dayId);
  if (!day) {
    return false;
  }
  if (bucketDays.has(day.id) || isTransitDay(trip, day)) {
    return true;
  }
  if (scheduledDays.length === 0) {
    return false;
  }
  const firstDayId = scheduledDays[0].id;
  const lastDayId = scheduledDays[scheduledDays.length - 1].id;
  const isFirst = entry.dayId === firstDayId;
  const isLast = entry.dayId === lastDayId;
  if (!isFirst && !isLast) {
    return false;
  }
  const from = locatedPlaceFor(entry.placeId, placeById);
  const to = locatedPlaceFor(entry.toPlaceId, placeById);
  if (!from || !to || greatCircleDistanceKm(from.coord, to.coord) < BOOKEND_FLIGHT_MIN_KM) {
    return false;
  }
  const internalPlaceIds = buildInternalPlaceIds(
    trip,
    placeById,
    bucketDays,
    dayById,
    firstDayId,
    lastDayId,
  );
  if (isFirst && isLast) {
    return (
      (entry.placeId !== undefined && !internalPlaceIds.has(entry.placeId)) ||
      (entry.toPlaceId !== undefined && !internalPlaceIds.has(entry.toPlaceId))
    );
  }
  const outerPlaceId = isFirst ? entry.placeId : entry.toPlaceId;
  return outerPlaceId !== undefined && !internalPlaceIds.has(outerPlaceId);
}

// Fit local visits without including far-away bookend airports while keeping mid-trip flights.
export function mapTrip(trip: Trip, flights: boolean): Trip {
  if (flights || !trip.entries.some((e) => e.mode === "flight")) {
    return trip;
  }
  const placeById = new Map<string, Place>();
  for (const place of trip.places ?? []) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }
  const bucketDays = bucketDayIds(trip.days ?? []);
  const entries = trip.entries.filter((e) => !isBookendFlight(e, trip, placeById, bucketDays));
  if (entries.length === trip.entries.length) {
    return trip;
  }
  const used = new Set(entries.flatMap((e) => [e.placeId, e.toPlaceId]));
  const places = trip.places.filter((p) => used.has(p.id));
  if (!places.some((p) => locatePlace(p))) {
    return trip;
  }
  return { ...trip, entries, places };
}

export function placeMarkers(stops: MapStop[], selectedId?: string) {
  const groups = new Map<string, MapStop[]>();
  for (const stop of stops) {
    const group = groups.get(stop.placeId) ?? [];
    group.push(stop);
    groups.set(stop.placeId, group);
  }
  return Array.from(groups.values(), (group, index) => {
    const current = group.findIndex((stop) => stop.id === selectedId);
    return {
      ...group[Math.max(current, 0)],
      number: index + 1,
      nextId: group[(current + 1) % group.length].id,
    };
  });
}

export function buildMapData(trip: Trip): MapData {
  const places = trip.places ?? [];
  const placeById = new Map<string, Place>();
  for (const place of places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }

  // Collect located stops and route vertices in outline order.
  const bucketDays = bucketDayIds(trip.days ?? []);
  const stopSources: Array<{ entry: Entry; place: Place; coord: LatLon }> = [];
  const routeSources: LatLon[] = [];
  for (const item of orderedEntries(trip)) {
    const fromPlace = item.placeId !== undefined ? placeById.get(item.placeId) : undefined;
    const fromCoord = fromPlace ? locatePlace(fromPlace) : null;
    const toPlace = item.toPlaceId !== undefined ? placeById.get(item.toPlaceId) : undefined;
    const toCoord = toPlace ? locatePlace(toPlace) : null;

    if (fromCoord && fromPlace) {
      stopSources.push({ entry: item, place: fromPlace, coord: fromCoord });
    } else if (toCoord && toPlace) {
      stopSources.push({ entry: item, place: toPlace, coord: toCoord });
    }
    // Notebook ideas, explicit ideas and bucket items stay selectable without inventing journeys.
    if (entryIsIdea(item) || item.dayId === undefined || bucketDays.has(item.dayId)) {
      continue;
    }
    if (fromCoord) {
      routeSources.push(fromCoord);
    }
    if (toCoord) {
      routeSources.push(toCoord);
    }
  }

  // Every other located place is a waypoint marker, such as a leg destination.
  const anchorPlaceIds = new Set(stopSources.map((source) => source.place.id));
  const extrasSources: Array<{ place: Place; coord: LatLon }> = [];
  const seenExtraIds = new Set<string>();
  for (const place of places) {
    if (anchorPlaceIds.has(place.id) || seenExtraIds.has(place.id)) {
      continue;
    }
    const coord = locatePlace(place);
    if (!coord) {
      continue;
    }
    seenExtraIds.add(place.id);
    extrasSources.push({ place, coord });
  }

  // Unwrap every coordinate together so stops, route and extras share one frame.
  const allLons = [
    ...routeSources.map((coord) => coord.lon),
    ...stopSources.map((source) => source.coord.lon),
    ...extrasSources.map((source) => source.coord.lon),
  ];
  const unwrappedLons = unwrapLongitudes(allLons);
  let cursor = 0;

  const route: WorldPoint[] = [];
  for (const coord of routeSources) {
    const point = projectUnwrapped(coord.lat, unwrappedLons[cursor]);
    cursor += 1;
    const previous = route.at(-1);
    if (
      previous &&
      Math.abs(previous.x - point.x) < COLLISION_EPSILON &&
      Math.abs(previous.y - point.y) < COLLISION_EPSILON
    ) {
      continue;
    }
    route.push(point);
  }

  const stops: MapStop[] = stopSources.map((source, index) => {
    const point = projectUnwrapped(source.coord.lat, unwrappedLons[cursor]);
    cursor += 1;
    const entryTitle = source.entry.title.trim();
    const placeName = source.place.name.trim();
    const title =
      entryTitle !== ""
        ? source.entry.title
        : placeName !== ""
          ? source.place.name
          : FALLBACK_STOP_LABEL;
    const label =
      placeName !== ""
        ? source.place.name
        : entryTitle !== ""
          ? source.entry.title
          : FALLBACK_STOP_LABEL;
    return {
      id: source.entry.id,
      number: index + 1,
      title,
      label,
      placeId: source.place.id,
      lat: source.coord.lat,
      lon: source.coord.lon,
      x: point.x,
      y: point.y,
    };
  });

  const extras: MapExtra[] = extrasSources.map((source) => {
    const point = projectUnwrapped(source.coord.lat, unwrappedLons[cursor]);
    cursor += 1;
    return {
      id: source.place.id,
      name: source.place.name,
      lat: source.coord.lat,
      lon: source.coord.lon,
      x: point.x,
      y: point.y,
    };
  });

  const bounds = boundsOf([...route, ...stops, ...extras]);
  return { stops, route, extras, bounds };
}

type MapScope =
  | { kind: "all" }
  | { kind: "inbox" }
  | { kind: "day"; dayId: string }
  | { kind: "entry"; entryIds: Set<string> }
  | { kind: "none" };

interface PinDraft {
  id: string;
  entryId: string;
  placeId: string;
  label: string;
  title: string;
  dayId?: string;
  role: ProjectedPinRole;
  kind: Kind;
  mode?: Mode;
  entries: Entry[];
  lat: number;
  lon: number;
}

interface ExplicitLegDraft {
  entry: Entry;
  orderIndex: number;
  mode: Mode;
  dayId?: string;
  ghost: boolean;
  fromCoord: LatLon;
  toCoord: LatLon;
  fromLabel: string;
  toLabel: string;
  fromPlaceId: string;
  toPlaceId: string;
  distanceKm: number;
}

function placeLegLabel(place: Place): string {
  const name = place.name.trim();
  return name !== "" ? place.name : place.id;
}

// Finds entries hidden inside the non-selected branches of option groups.
function collectInactiveOptionEntries(entries: readonly Entry[]): Set<string> {
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  const childrenByParent = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (entry.parentId === undefined) {
      continue;
    }
    const siblings = childrenByParent.get(entry.parentId);
    if (siblings) {
      siblings.push(entry);
    } else {
      childrenByParent.set(entry.parentId, [entry]);
    }
  }

  // Resolve each option group's active direct child branch.
  const activeBranchByGroup = new Map<string, string | undefined>();
  for (const entry of entries) {
    if (entryKind(entry) !== ENTRY_KIND_GROUP) {
      continue;
    }
    const activeOptionId = entryActiveOptionId(entry);
    if (activeOptionId === undefined) {
      activeBranchByGroup.set(entry.id, undefined);
      continue;
    }

    let branch: string | undefined = activeOptionId;
    let current = entryById.get(activeOptionId);
    const seen = new Set<string>();
    while (
      current !== undefined &&
      current.parentId !== undefined &&
      current.parentId !== entry.id
    ) {
      if (seen.has(current.id)) {
        branch = undefined;
        break;
      }
      seen.add(current.id);
      branch = current.parentId;
      current = entryById.get(current.parentId);
    }
    if (current === undefined) {
      branch = undefined;
    }
    activeBranchByGroup.set(entry.id, branch);
  }

  // Mark every descendant of an inactive option branch as ghosted.
  const inactive = new Set<string>();
  const markSubtree = (rootId: string): void => {
    const stack: string[] = [rootId];
    while (stack.length > 0) {
      const currentId = stack.pop();
      if (currentId === undefined || inactive.has(currentId)) {
        continue;
      }
      inactive.add(currentId);
      for (const child of childrenByParent.get(currentId) ?? []) {
        stack.push(child.id);
      }
    }
  };
  for (const entry of entries) {
    if (entryKind(entry) !== ENTRY_KIND_GROUP) {
      continue;
    }
    const activeBranch = activeBranchByGroup.get(entry.id);
    for (const child of childrenByParent.get(entry.id) ?? []) {
      if (child.id !== activeBranch) {
        markSubtree(child.id);
      }
    }
  }
  return inactive;
}

// Resolves a scope selector into a predicate-friendly descriptor.
function resolveMapScope(trip: Trip, scopeIdOption: string | undefined): MapScope {
  const scopeId = scopeIdOption ?? "";
  if (scopeId === "") {
    return { kind: "all" };
  }
  if (scopeId === INBOX_SCOPE_ID) {
    return { kind: "inbox" };
  }
  if ((trip.days ?? []).some((day) => day.id === scopeId)) {
    return { kind: "day", dayId: scopeId };
  }
  const entries = trip.entries ?? [];
  if (!entries.some((entry) => entry.id === scopeId)) {
    return { kind: "none" };
  }

  const entryIds = new Set<string>([scopeId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of entries) {
      if (entry.parentId !== undefined && entryIds.has(entry.parentId) && !entryIds.has(entry.id)) {
        entryIds.add(entry.id);
        changed = true;
      }
    }
  }
  return { kind: "entry", entryIds };
}

function entryInScope(entry: Entry, scope: MapScope): boolean {
  switch (scope.kind) {
    case "all": {
      return true;
    }
    case "inbox": {
      return entry.dayId === undefined;
    }
    case "day": {
      return entry.dayId === scope.dayId;
    }
    case "entry": {
      return scope.entryIds.has(entry.id);
    }
    case "none": {
      return false;
    }
  }
}

function locatedPlaceFor(
  placeId: string | undefined,
  placeById: ReadonlyMap<string, Place>,
): { place: Place; coord: LatLon } | null {
  if (placeId === undefined) {
    return null;
  }
  const place = placeById.get(placeId);
  if (!place) {
    return null;
  }
  const coord = locatePlace(place);
  if (!coord) {
    return null;
  }
  return { place, coord };
}

function locateEntryPlace(
  entry: Entry,
  placeById: ReadonlyMap<string, Place>,
): { place: Place; coord: LatLon } | null {
  const from = locatedPlaceFor(entry.placeId, placeById);
  if (from) {
    return from;
  }
  return locatedPlaceFor(entry.toPlaceId, placeById);
}

function projectedPinRole(
  entry: Entry,
  inactiveOption: boolean,
  bucketDays: ReadonlySet<string>,
): ProjectedPinRole {
  if (inactiveOption) {
    return PIN_ROLE_OPTION_INACTIVE;
  }
  if (entryIsIdea(entry) || entry.dayId === undefined || bucketDays.has(entry.dayId)) {
    return PIN_ROLE_IDEA;
  }
  if (entryKind(entry) === ENTRY_KIND_STAY) {
    return PIN_ROLE_STAY;
  }
  return PIN_ROLE_STOP;
}

function pinLabels(entry: Entry, place: Place): { title: string; label: string } {
  const entryTitle = entry.title.trim();
  const placeName = place.name.trim();
  const title =
    entryTitle !== "" ? entry.title : placeName !== "" ? place.name : FALLBACK_STOP_LABEL;
  const label =
    placeName !== "" ? place.name : entryTitle !== "" ? entry.title : FALLBACK_STOP_LABEL;
  return { title, label };
}

// Greedy single-linkage clusters idea pins within IDEA_CLUSTER_KM so nearby ideas share one hue.
function clusterIdeaPins(pinDrafts: readonly PinDraft[]): Map<number, number> {
  const ideaIndices: number[] = [];
  for (const [index, draft] of pinDrafts.entries()) {
    if (draft.role === PIN_ROLE_IDEA) {
      ideaIndices.push(index);
    }
  }

  const parent = ideaIndices.map((_, index) => index);
  const find = (index: number): number => {
    let current = index;
    while (parent[current] !== current) {
      parent[current] = parent[parent[current]];
      current = parent[current];
    }
    return current;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot === rightRoot) {
      return;
    }
    // Always keep the earlier idea index as root so cluster ids follow draft order.
    if (leftRoot < rightRoot) {
      parent[rightRoot] = leftRoot;
    } else {
      parent[leftRoot] = rightRoot;
    }
  };

  for (let left = 0; left < ideaIndices.length; left += 1) {
    const leftDraft = pinDrafts[ideaIndices[left]];
    for (let right = left + 1; right < ideaIndices.length; right += 1) {
      const rightDraft = pinDrafts[ideaIndices[right]];
      const km = greatCircleDistanceKm(leftDraft, rightDraft);
      if (km <= IDEA_CLUSTER_KM) {
        union(left, right);
      }
    }
  }

  const groupByRoot = new Map<number, number>();
  const groupByPin = new Map<number, number>();
  for (let index = 0; index < ideaIndices.length; index += 1) {
    const root = find(index);
    const existing = groupByRoot.get(root);
    if (existing !== undefined) {
      groupByPin.set(ideaIndices[index], existing);
      continue;
    }
    const group = groupByRoot.size;
    groupByRoot.set(root, group);
    groupByPin.set(ideaIndices[index], group);
  }
  return groupByPin;
}

function pinColor(
  role: ProjectedPinRole,
  dayIndex: number | undefined,
  areaGroup: number | undefined,
): string | undefined {
  if (role === PIN_ROLE_STAY) {
    return STAY_PIN_COLOR;
  }
  if (role === PIN_ROLE_IDEA) {
    if (areaGroup === undefined) {
      return undefined;
    }
    return AREA_PALETTE[areaGroup % AREA_PALETTE.length];
  }
  if (dayIndex === undefined) {
    return undefined;
  }
  return DAY_PALETTE[dayIndex % DAY_PALETTE.length];
}

function pinAreaLabel(
  draft: PinDraft,
  dayTitleById: ReadonlyMap<string, string>,
): string | undefined {
  if (draft.role === PIN_ROLE_IDEA) {
    if (draft.dayId !== undefined) {
      const title = dayTitleById.get(draft.dayId);
      if (title !== undefined && title.trim() !== "") {
        return title;
      }
    }
    return LOOSE_IDEA_LABEL;
  }
  if (draft.dayId === undefined) {
    return undefined;
  }
  const title = dayTitleById.get(draft.dayId);
  if (title === undefined || title.trim() === "") {
    return undefined;
  }
  return title;
}

// Distance, rough duration and line color derived from the shared maps-link helpers.
function legMetrics(
  from: LatLon,
  to: LatLon,
  mode: Mode,
): { distanceKm: number; estimatedMin: number; color: string } {
  const km = greatCircleDistanceKm(from, to);
  return {
    distanceKm: km,
    estimatedMin: estimateLegMinutes(km, mode),
    color: legColor(mode),
  };
}

// Collects the selected normal day's located stop and stay pins as proximity anchors.
function nearbyDayAnchors(
  scope: MapScope,
  pinDrafts: readonly PinDraft[],
  bucketDays: ReadonlySet<string>,
): LatLon[] {
  if (scope.kind !== "day" || bucketDays.has(scope.dayId)) {
    return [];
  }
  const anchors: LatLon[] = [];
  for (const draft of pinDrafts) {
    const belongsToDay =
      draft.dayId === scope.dayId || draft.entries.some((entry) => entry.dayId === scope.dayId);
    if (!belongsToDay) {
      continue;
    }
    if (draft.role !== PIN_ROLE_STOP && draft.role !== PIN_ROLE_STAY) {
      continue;
    }
    anchors.push({ lat: draft.lat, lon: draft.lon });
  }
  return anchors;
}

// Any idea within NEARBY_IDEA_KM of a day anchor joins that day's map focus.
function isNearbyIdea(draft: PinDraft, anchors: readonly LatLon[]): boolean {
  if (draft.role !== PIN_ROLE_IDEA || anchors.length === 0) {
    return false;
  }
  const point: LatLon = { lat: draft.lat, lon: draft.lon };
  return anchors.some((anchor) => greatCircleDistanceKm(point, anchor) <= NEARBY_IDEA_KM);
}

// Builds the layered, scope-aware map projection without touching the DOM.
export function buildMapProjection(trip: Trip, options: MapProjectionOptions = {}): MapProjection {
  const days = trip.days ?? [];
  const entries = trip.entries ?? [];
  const places = trip.places ?? [];
  const placeById = new Map<string, Place>();
  for (const place of places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }

  const bucketDays = bucketDayIds(days);
  const dayOrder = new Map<string, number>();
  for (const [index, day] of days.entries()) {
    dayOrder.set(day.id, index);
  }
  const inactiveOptionEntries = collectInactiveOptionEntries(entries);
  const scope = resolveMapScope(trip, options.scopeId);
  const showFlights = options.showFlights !== false;
  const ordered = orderedEntries(trip);
  const orderIndexByEntryId = new Map<string, number>();
  for (const [index, entry] of ordered.entries()) {
    orderIndexByEntryId.set(entry.id, index);
  }

  // Group located entries by exact place, role and day before layout.
  const pinDrafts: PinDraft[] = [];
  const pinByKey = new Map<string, PinDraft>();
  let lastActiveStopDraft: PinDraft | undefined;
  let lastActiveStopDayIndex: number | undefined;
  for (const entry of ordered) {
    const kind = entryKind(entry);
    if (kind === ENTRY_KIND_LEG || kind === ENTRY_KIND_GROUP) {
      continue;
    }
    const located = locateEntryPlace(entry, placeById);
    if (!located) {
      continue;
    }
    const role = projectedPinRole(entry, inactiveOptionEntries.has(entry.id), bucketDays);
    const entryDayIndex = entry.dayId !== undefined ? dayOrder.get(entry.dayId) : undefined;
    const activeStop = role === PIN_ROLE_STOP && entryInScope(entry, scope);
    const groupKey = `${located.place.id}\u0000${role}\u0000${entry.dayId ?? ""}`;
    const existingGroup = pinByKey.get(groupKey);
    if (existingGroup) {
      existingGroup.entries.push(entry);
      if (activeStop) {
        lastActiveStopDraft = existingGroup;
        lastActiveStopDayIndex = entryDayIndex;
      }
      continue;
    }

    // Merge a scheduled stop into the prior stop pin when it continues the same city next day.
    if (
      activeStop &&
      lastActiveStopDraft !== undefined &&
      lastActiveStopDayIndex !== undefined &&
      entryDayIndex !== undefined &&
      entryDayIndex === lastActiveStopDayIndex + ADJACENT_DAY_OFFSET &&
      lastActiveStopDraft.placeId === located.place.id
    ) {
      lastActiveStopDraft.entries.push(entry);
      pinByKey.set(groupKey, lastActiveStopDraft);
      lastActiveStopDayIndex = entryDayIndex;
      continue;
    }

    const { title, label } = pinLabels(entry, located.place);
    const draft: PinDraft = {
      id: entry.id,
      entryId: entry.id,
      placeId: located.place.id,
      label,
      title,
      role,
      kind,
      entries: [entry],
      lat: located.coord.lat,
      lon: located.coord.lon,
    };
    if (entry.dayId !== undefined) {
      draft.dayId = entry.dayId;
    }
    if (entry.mode !== undefined) {
      draft.mode = entry.mode;
    }
    pinByKey.set(groupKey, draft);
    pinDrafts.push(draft);
    if (activeStop) {
      lastActiveStopDraft = draft;
      lastActiveStopDayIndex = entryDayIndex;
    }
  }

  // Collect explicit transit segments that have both endpoints located.
  const explicitLegDrafts: ExplicitLegDraft[] = [];
  for (const entry of ordered) {
    if (entryKind(entry) !== ENTRY_KIND_LEG) {
      continue;
    }
    if (!showFlights && isBookendFlight(entry, trip, placeById, bucketDays)) {
      continue;
    }
    const from = locatedPlaceFor(entry.placeId, placeById);
    const to = locatedPlaceFor(entry.toPlaceId, placeById);
    if (!from || !to) {
      continue;
    }
    const ghost = inactiveOptionEntries.has(entry.id);
    const scheduled = entry.dayId !== undefined && !bucketDays.has(entry.dayId);
    if (!ghost && !scheduled) {
      continue;
    }
    const draft: ExplicitLegDraft = {
      entry,
      orderIndex: orderIndexByEntryId.get(entry.id) ?? -1,
      mode: entry.mode ?? DEFAULT_LEG_MODE,
      ghost,
      fromCoord: from.coord,
      toCoord: to.coord,
      fromLabel: placeLegLabel(from.place),
      toLabel: placeLegLabel(to.place),
      fromPlaceId: from.place.id,
      toPlaceId: to.place.id,
      distanceKm: greatCircleDistanceKm(from.coord, to.coord),
    };
    if (entry.dayId !== undefined) {
      draft.dayId = entry.dayId;
    }
    explicitLegDrafts.push(draft);
  }

  // Unwrap all coordinates together so pins and legs share one world frame.
  const allCoords: LatLon[] = [];
  for (const pin of pinDrafts) {
    allCoords.push({ lat: pin.lat, lon: pin.lon });
  }
  for (const leg of explicitLegDrafts) {
    allCoords.push(leg.fromCoord, leg.toCoord);
  }
  const unwrappedLons = unwrapLongitudes(allCoords.map((coord) => coord.lon));
  let cursor = 0;

  const pinPoints: WorldPoint[] = pinDrafts.map((pin) => {
    const point = projectUnwrapped(pin.lat, unwrappedLons[cursor]);
    cursor += 1;
    return point;
  });
  const explicitLegPoints = explicitLegDrafts.map((leg) => {
    const fromPoint = projectUnwrapped(leg.fromCoord.lat, unwrappedLons[cursor]);
    cursor += 1;
    const toPoint = projectUnwrapped(leg.toCoord.lat, unwrappedLons[cursor]);
    cursor += 1;
    return { fromPoint, toPoint };
  });

  // Finalize pins, numbering only active committed scheduled stops.
  const ideaGroups = clusterIdeaPins(pinDrafts);
  const dayTitleById = new Map<string, string>();
  for (const day of days) {
    dayTitleById.set(day.id, day.title);
  }
  const nearbyAnchors = nearbyDayAnchors(scope, pinDrafts, bucketDays);
  let stopNumber = 0;
  const pins: ProjectedPin[] = pinDrafts.map((draft, index) => {
    const point = pinPoints[index];
    let inScope = scope.kind === "all" || draft.entries.some((entry) => entryInScope(entry, scope));
    const nearby = !inScope && isNearbyIdea(draft, nearbyAnchors);
    if (nearby) {
      inScope = true;
    }
    const dayId = draft.dayId;
    const dayIndex =
      dayId !== undefined && !bucketDays.has(dayId) ? dayOrder.get(dayId) : undefined;
    const areaGroup = ideaGroups.get(index);
    const pin: ProjectedPin = {
      id: draft.id,
      entryId: draft.entryId,
      placeId: draft.placeId,
      label: draft.label,
      title: draft.title,
      role: draft.role,
      inScope,
      lat: draft.lat,
      lon: draft.lon,
      x: point.x,
      y: point.y,
      visitIds: draft.entries.map((entry) => entry.id),
      kind: draft.kind,
      emoji: entryEmoji(draft.kind, draft.mode),
    };
    if (nearby) {
      pin.nearby = true;
    }
    if (draft.dayId !== undefined) {
      pin.dayId = draft.dayId;
    }
    if (dayIndex !== undefined) {
      pin.dayIndex = dayIndex;
    }
    if (areaGroup !== undefined) {
      pin.areaGroup = areaGroup;
    }
    const color = pinColor(draft.role, dayIndex, areaGroup);
    if (color !== undefined) {
      pin.color = color;
    }
    const areaLabel = pinAreaLabel(draft, dayTitleById);
    if (areaLabel !== undefined) {
      pin.areaLabel = areaLabel;
    }
    if (draft.role === PIN_ROLE_STOP) {
      stopNumber += 1;
      pin.number = stopNumber;
    }
    return pin;
  });

  // Connect consecutive active committed scheduled stops within the same day in outline order.
  const stopPins = pins.filter((pin) => pin.role === PIN_ROLE_STOP);
  const derivedLegs: ProjectedLeg[] = [];
  for (let index = 1; index < stopPins.length; index += 1) {
    const from = stopPins[index - 1];
    const to = stopPins[index];
    if (from.dayId === undefined || to.dayId === undefined || from.dayId !== to.dayId) {
      continue;
    }
    if (
      Math.abs(from.x - to.x) < COLLISION_EPSILON &&
      Math.abs(from.y - to.y) < COLLISION_EPSILON
    ) {
      continue;
    }
    const dayId = from.dayId;
    const distanceKm = greatCircleDistanceKm(from, to);
    const fromOrder = Math.max(
      ...from.visitIds.map((entryId) => orderIndexByEntryId.get(entryId) ?? -1),
      -1,
    );
    const toOrder = Math.min(
      ...to.visitIds
        .map((entryId) => orderIndexByEntryId.get(entryId))
        .filter((order): order is number => order !== undefined),
    );
    const hasToOrder = Number.isFinite(toOrder);
    const fromCoord: LatLon = { lat: from.lat, lon: from.lon };
    const toCoord: LatLon = { lat: to.lat, lon: to.lon };
    const bridgedByExplicitLeg = explicitLegDrafts.some((leg) => {
      if (leg.ghost) {
        return false;
      }
      const samePlaceIds = leg.fromPlaceId === from.placeId && leg.toPlaceId === to.placeId;
      const sameDayCoincident =
        leg.dayId !== undefined &&
        leg.dayId === dayId &&
        greatCircleDistanceKm(leg.fromCoord, fromCoord) <= SAME_ENDPOINT_KM &&
        greatCircleDistanceKm(leg.toCoord, toCoord) <= SAME_ENDPOINT_KM;
      if (samePlaceIds || sameDayCoincident) {
        return true;
      }
      const betweenInOrder =
        fromOrder >= 0 && hasToOrder && fromOrder < leg.orderIndex && leg.orderIndex < toOrder;
      const bothLong = distanceKm > SHORT_LINK_WALK_KM && leg.distanceKm > SHORT_LINK_WALK_KM;
      // Scale corridor tolerance down for short legs so a leg cannot match its own reverse trip.
      const corridorRadiusKm = Math.min(
        BRIDGING_LEG_CORRIDOR_KM,
        Math.min(distanceKm, leg.distanceKm) * BRIDGING_LEG_CORRIDOR_RATIO,
      );
      const sameCorridor =
        greatCircleDistanceKm(leg.fromCoord, fromCoord) <= corridorRadiusKm &&
        greatCircleDistanceKm(leg.toCoord, toCoord) <= corridorRadiusKm;
      return bothLong && (betweenInOrder || sameCorridor);
    });
    if (bridgedByExplicitLeg) {
      continue;
    }
    let inScope = true;
    switch (scope.kind) {
      case "all": {
        inScope = true;
        break;
      }
      case "inbox": {
        inScope = false;
        break;
      }
      case "day": {
        inScope = dayId === scope.dayId;
        break;
      }
      case "entry": {
        inScope = from.inScope && to.inScope;
        break;
      }
      case "none": {
        inScope = false;
        break;
      }
    }
    const fromLabel = from.label.trim() !== "" ? from.label : from.title;
    const toLabel = to.label.trim() !== "" ? to.label : to.title;
    const mode: Mode = distanceKm <= SHORT_LINK_WALK_KM ? SHORT_LINK_MODE : DEFAULT_LEG_MODE;
    const leg: ProjectedLeg = {
      id: `${DERIVED_LEG_PREFIX}${from.id}:${to.id}`,
      fromX: from.x,
      fromY: from.y,
      toX: to.x,
      toY: to.y,
      fromLat: from.lat,
      fromLon: from.lon,
      toLat: to.lat,
      toLon: to.lon,
      fromLabel,
      toLabel,
      fromPlaceId: from.placeId,
      toPlaceId: to.placeId,
      fromEntryId: from.entryId,
      toEntryId: to.entryId,
      dayId,
      mode,
      inScope,
      ghost: false,
      ...legMetrics(from, to, mode),
    };
    derivedLegs.push(leg);
  }

  // Add explicit transit segments after derived stop-to-stop links.
  const explicitLegs: ProjectedLeg[] = explicitLegDrafts.map((draft, index) => {
    const { fromPoint, toPoint } = explicitLegPoints[index];
    const leg: ProjectedLeg = {
      id: draft.entry.id,
      fromX: fromPoint.x,
      fromY: fromPoint.y,
      toX: toPoint.x,
      toY: toPoint.y,
      fromLat: draft.fromCoord.lat,
      fromLon: draft.fromCoord.lon,
      toLat: draft.toCoord.lat,
      toLon: draft.toCoord.lon,
      fromLabel: draft.fromLabel,
      toLabel: draft.toLabel,
      fromPlaceId: draft.fromPlaceId,
      toPlaceId: draft.toPlaceId,
      entryId: draft.entry.id,
      mode: draft.mode,
      inScope: entryInScope(draft.entry, scope),
      ghost: draft.ghost,
      ...legMetrics(draft.fromCoord, draft.toCoord, draft.mode),
    };
    if (draft.dayId !== undefined) {
      leg.dayId = draft.dayId;
    }
    return leg;
  });

  const legs = [...derivedLegs, ...explicitLegs];

  const allPoints: WorldPoint[] = [];
  const scopePoints: WorldPoint[] = [];
  for (const pin of pins) {
    const point = { x: pin.x, y: pin.y };
    allPoints.push(point);
    if (pin.inScope) {
      scopePoints.push(point);
    }
  }
  for (const leg of legs) {
    const from = { x: leg.fromX, y: leg.fromY };
    const to = { x: leg.toX, y: leg.toY };
    allPoints.push(from, to);
    if (leg.inScope) {
      scopePoints.push(from, to);
    }
  }

  return {
    pins,
    legs,
    bounds: boundsOf(allPoints),
    scopeBounds: boundsOf(scopePoints),
  };
}

// Greedy ring placement keeps pins readable while preserving each true coordinate for leaders.
export function layoutPins(
  points: readonly PinInput[],
  minDistance: number = MIN_PIN_DISTANCE,
  bounds?: LayoutBounds,
  priorityId?: string,
): PinPlacement[] {
  if (points.length === 0) {
    return [];
  }

  const distance = Math.max(0, minDistance);
  let xMin = -Infinity;
  let xMax = Infinity;
  let yMin = -Infinity;
  let yMax = Infinity;
  if (bounds && bounds.width > 0 && bounds.height > 0) {
    const margin = Math.max(0, bounds.margin ?? 0);
    xMin = Math.min(margin, bounds.width / 2);
    xMax = Math.max(bounds.width - margin, bounds.width / 2);
    yMin = Math.min(margin, bounds.height / 2);
    yMax = Math.max(bounds.height - margin, bounds.height / 2);
  }

  const inBounds = (x: number, y: number): boolean =>
    x >= xMin - COLLISION_EPSILON &&
    x <= xMax + COLLISION_EPSILON &&
    y >= yMin - COLLISION_EPSILON &&
    y <= yMax + COLLISION_EPSILON;

  const order = points.map((_, index) => index);
  if (priorityId !== undefined) {
    const priorityIndex = points.findIndex((point) => point.id === priorityId);
    if (priorityIndex > 0) {
      order.splice(priorityIndex, 1);
      order.unshift(priorityIndex);
    }
  }

  const placed: WorldPoint[] = [];
  const results: PinPlacement[] = Array.from({ length: points.length });
  const collides = (x: number, y: number): boolean => {
    if (distance <= 0) {
      return false;
    }
    for (const other of placed) {
      if (Math.hypot(other.x - x, other.y - y) < distance - COLLISION_EPSILON) {
        return true;
      }
    }
    return false;
  };

  for (const index of order) {
    const point = points[index];
    let chosenX = point.x;
    let chosenY = point.y;
    let found = inBounds(point.x, point.y) && !collides(point.x, point.y);

    if (!found && distance > 0) {
      // Push in the direction away from existing collisions; coincident pairs start upward.
      let pushX = 0;
      let pushY = 0;
      for (const other of placed) {
        const dx = point.x - other.x;
        const dy = point.y - other.y;
        const separation = Math.hypot(dx, dy);
        if (separation >= distance || separation <= EPSILON) {
          continue;
        }
        const weight = distance - separation;
        pushX += (dx / separation) * weight;
        pushY += (dy / separation) * weight;
      }
      const baseAngle =
        Math.hypot(pushX, pushY) > EPSILON ? Math.atan2(pushY, pushX) : -Math.PI / 2;

      for (let ring = 1; ring <= PIN_RING_LIMIT && !found; ring += 1) {
        const radius = distance * (PIN_RING_BASE + PIN_RING_STEP * (ring - 1));
        const circumference = 2 * Math.PI * radius;
        const rawCount = Math.ceil(circumference / Math.max(distance * PIN_ANGLE_STEP_RATIO, 1));
        const angleCount = Math.min(
          PIN_MAX_ANGLES,
          Math.max(PIN_MIN_ANGLES, Math.round(rawCount / 12) * 12),
        );
        for (let step = 0; step < angleCount; step += 1) {
          const angle = baseAngle + (step * 2 * Math.PI) / angleCount;
          const candidateX = point.x + Math.cos(angle) * radius;
          const candidateY = point.y + Math.sin(angle) * radius;
          if (!inBounds(candidateX, candidateY) || collides(candidateX, candidateY)) {
            continue;
          }
          chosenX = candidateX;
          chosenY = candidateY;
          found = true;
          break;
        }
      }
    }

    if (!found) {
      // Bounds too small for the requested spacing: keep the pin visible inside the pane.
      chosenX = clamp(point.x, xMin, xMax);
      chosenY = clamp(point.y, yMin, yMax);
    }

    placed.push({ x: chosenX, y: chosenY });
    results[index] = {
      id: point.id,
      x: chosenX,
      y: chosenY,
      originX: point.x,
      originY: point.y,
      moved: Math.hypot(chosenX - point.x, chosenY - point.y) > PIN_MOVED_EPSILON,
    };
  }

  return results;
}

export function coverScale(size: Size): number {
  if (size.width <= 0 || size.height <= 0) {
    return 0;
  }
  return Math.max(size.width / WORLD_WIDTH, size.height / WORLD_HEIGHT);
}

export function minimumZoom(size: Size): number {
  const base = coverScale(size);
  if (base <= 0) {
    return 1;
  }
  const contain = Math.min(size.width / WORLD_WIDTH, size.height / WORLD_HEIGHT);
  return Math.min(1, (MIN_ZOOM_RATIO * contain) / base);
}

export function viewScale(view: View, size: Size): number {
  return coverScale(size) * view.zoom;
}

export function fitPadding(size: Size): number {
  const shortest = Math.min(size.width, size.height);
  if (!Number.isFinite(shortest) || shortest <= 0) {
    return FIT_PADDING_MIN;
  }
  return clamp(shortest * FIT_PADDING_RATIO, FIT_PADDING_MIN, FIT_PADDING_MAX);
}

export function clampView(view: View, size: Size): View {
  if (size.width <= 0 || size.height <= 0) {
    return view;
  }
  const zoom = clamp(view.zoom, minimumZoom(size), MAX_ZOOM);
  const scale = coverScale(size) * zoom;
  const halfHeight = size.height / (2 * scale);
  let centerY = view.centerY;
  if (halfHeight >= WORLD_HEIGHT / 2) {
    centerY = WORLD_HEIGHT / 2;
  } else {
    centerY = clamp(centerY, halfHeight, WORLD_HEIGHT - halfHeight);
  }
  return { centerX: view.centerX, centerY, zoom };
}

export function fitView(bounds: Bounds | null, size: Size): View {
  if (size.width <= 0 || size.height <= 0 || bounds === null) {
    return clampView({ centerX: WORLD_WIDTH / 2, centerY: WORLD_HEIGHT / 2, zoom: 1 }, size);
  }

  const padding = fitPadding(size);
  const availableWidth = Math.max(1, size.width - 2 * padding);
  const availableHeight = Math.max(1, size.height - 2 * padding);
  const spanX = Math.max(bounds.maxX - bounds.minX, FIT_MIN_SPAN_X);
  const spanY = Math.max(bounds.maxY - bounds.minY, FIT_MIN_SPAN_Y);
  const base = coverScale(size);
  const fitScale = Math.min(availableWidth / spanX, availableHeight / spanY);
  const zoom = clamp(fitScale / base, minimumZoom(size), Math.min(MAX_FIT_ZOOM, MAX_ZOOM));
  return clampView(
    {
      centerX: (bounds.minX + bounds.maxX) / 2,
      centerY: (bounds.minY + bounds.maxY) / 2,
      zoom,
    },
    size,
  );
}

export function worldToScreen(point: WorldPoint, view: View, size: Size): ScreenPoint {
  const scale = viewScale(view, size);
  return {
    x: (point.x - view.centerX) * scale + size.width / 2,
    y: (point.y - view.centerY) * scale + size.height / 2,
  };
}

export function screenToWorld(point: ScreenPoint, view: View, size: Size): WorldPoint {
  const scale = viewScale(view, size);
  if (scale <= 0) {
    return { x: view.centerX, y: view.centerY };
  }
  return {
    x: view.centerX + (point.x - size.width / 2) / scale,
    y: view.centerY + (point.y - size.height / 2) / scale,
  };
}

export function zoomViewAt(view: View, size: Size, zoom: number, anchor: ScreenPoint): View {
  if (size.width <= 0 || size.height <= 0) {
    return view;
  }
  const nextZoom = clamp(zoom, minimumZoom(size), MAX_ZOOM);
  const worldAnchor = screenToWorld(anchor, view, size);
  const nextScale = coverScale(size) * nextZoom;
  if (nextScale <= 0) {
    return view;
  }
  const centerX = worldAnchor.x - (anchor.x - size.width / 2) / nextScale;
  const centerY = worldAnchor.y - (anchor.y - size.height / 2) / nextScale;
  return clampView({ centerX, centerY, zoom: nextZoom }, size);
}
export interface MapCameraState {
  readonly hasLocations: boolean;
  readonly flights: boolean;
}

// Keep neighbourhood zoom during edits; reframe on open, first pin or flight toggle.
export function shouldFitMapCamera(previous: MapCameraState | null, next: MapCameraState): boolean {
  return (
    previous === null ||
    previous.flights !== next.flights ||
    (!previous.hasLocations && next.hasLocations)
  );
}
