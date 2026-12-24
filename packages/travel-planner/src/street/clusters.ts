import type { DayDisplayLabel } from "../dayLabels.ts";
import type { ProjectedPin } from "../geo.ts";
import { distanceKm } from "../mapsLinks.ts";
import type { Trip } from "../types.ts";
import { alignLonToReference, validCoordinates } from "./camera.ts";

export const OVERVIEW_CLUSTER_MAX_ZOOM = 7.2;
export const CLUSTER_EXPAND_MAX_ZOOM = 13.5;
export const CLUSTER_COLLISION_GAP = 5;
export const CLUSTER_ANCHOR_MIN_OFFSET = 8;
const CITY_CLUSTER_RADIUS_KM = 35;
const OVERVIEW_CLUSTER_MIN_PINS = 6;
const FALLBACK_CLUSTER_COLOR = "#2563eb";
const RANGE_DASH = "–";
const RANGE_JOIN = ", ";
const LABEL_SEP = " · ";
const DEFAULT_SAFE_TOP = 76;
const DEFAULT_SAFE_RIGHT = 64;
const DEFAULT_SAFE_BOTTOM = 68;
const DEFAULT_SAFE_LEFT = 16;

// Prioritized screen-space offsets radiating from the exact city coordinate.
const CLUSTER_OFFSET_CANDIDATES: readonly (readonly [number, number])[] = [
  [0, 0],
  [0, -28],
  [0, 28],
  [-28, -28],
  [28, 28],
  [28, -28],
  [-28, 28],
  [0, -56],
  [0, 56],
  [-48, -32],
  [48, 32],
  [48, -32],
  [-48, 32],
  [-64, 0],
  [64, 0],
  [0, -84],
  [0, 84],
  [-64, -56],
  [64, 56],
  [64, -56],
  [-64, 56],
  [-88, -28],
  [88, 28],
  [88, -28],
  [-88, 28],
  [-96, 0],
  [96, 0],
  [0, -112],
  [0, 112],
  [-96, -56],
  [96, 56],
  [96, -56],
  [-96, 56],
  [-120, -28],
  [120, 28],
  [120, -28],
  [-120, 28],
  [-120, -64],
  [120, 64],
  [120, -64],
  [-120, 64],
  [0, -140],
  [0, 140],
];

export interface ClusterLayoutItem {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface ClusterLayoutViewport {
  readonly width: number;
  readonly height: number;
  readonly padding?: {
    readonly top?: number;
    readonly right?: number;
    readonly bottom?: number;
    readonly left?: number;
  };
}

export interface ClusterLayoutOffset {
  readonly id: string;
  readonly dx: number;
  readonly dy: number;
}

interface PlacedRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function rectOverlapArea(a: PlacedRect, b: PlacedRect, gap: number): number {
  const overlapW = Math.min(a.right + gap, b.right) - Math.max(a.left - gap, b.left);
  if (overlapW <= 0) {
    return 0;
  }
  const overlapH = Math.min(a.bottom + gap, b.bottom) - Math.max(a.top - gap, b.top);
  if (overlapH <= 0) {
    return 0;
  }
  return overlapW * overlapH;
}

function clampCenterToViewport(
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number,
): readonly [number, number] {
  const loX = minX + halfW;
  const hiX = maxX - halfW;
  const loY = minY + halfH;
  const hiY = maxY - halfH;
  const clampedX = loX <= hiX ? Math.min(hiX, Math.max(loX, cx)) : (minX + maxX) / 2;
  const clampedY = loY <= hiY ? Math.min(hiY, Math.max(loY, cy)) : (minY + maxY) / 2;
  return [clampedX, clampedY];
}

// Deterministic greedy screen-space offset layout keeping overview cluster pills legible and inside safe bounds.
export function layoutOverviewClusterOffsets(
  items: readonly ClusterLayoutItem[],
  viewport: ClusterLayoutViewport,
  gap: number = CLUSTER_COLLISION_GAP,
): ClusterLayoutOffset[] {
  if (items.length === 0) {
    return [];
  }
  const padTop = viewport.padding?.top ?? DEFAULT_SAFE_TOP;
  const padRight = viewport.padding?.right ?? DEFAULT_SAFE_RIGHT;
  const padBottom = viewport.padding?.bottom ?? DEFAULT_SAFE_BOTTOM;
  const padLeft = viewport.padding?.left ?? DEFAULT_SAFE_LEFT;
  const hasViewport = viewport.width > 0 && viewport.height > 0;
  const minX = hasViewport ? padLeft : Number.NEGATIVE_INFINITY;
  const maxX = hasViewport
    ? Math.max(padLeft, viewport.width - padRight)
    : Number.POSITIVE_INFINITY;
  const minY = hasViewport ? padTop : Number.NEGATIVE_INFINITY;
  const maxY = hasViewport
    ? Math.max(padTop, viewport.height - padBottom)
    : Number.POSITIVE_INFINITY;

  const placed: PlacedRect[] = [];
  const results: ClusterLayoutOffset[] = [];

  for (const item of items) {
    const width = Math.max(0, item.width);
    const height = Math.max(0, item.height);
    const halfW = width / 2;
    const halfH = height / 2;
    let bestDx = 0;
    let bestDy = 0;
    let bestOverlap = Number.POSITIVE_INFINITY;
    let bestDistSq = Number.POSITIVE_INFINITY;
    let bestRect: PlacedRect = {
      left: item.x - halfW,
      top: item.y - halfH,
      right: item.x + halfW,
      bottom: item.y + halfH,
    };

    for (const [candDx, candDy] of CLUSTER_OFFSET_CANDIDATES) {
      const [cx, cy] = hasViewport
        ? clampCenterToViewport(
            item.x + candDx,
            item.y + candDy,
            halfW,
            halfH,
            minX,
            maxX,
            minY,
            maxY,
          )
        : [item.x + candDx, item.y + candDy];
      const dx = Math.round(cx - item.x);
      const dy = Math.round(cy - item.y);
      const rect: PlacedRect = {
        left: item.x + dx - halfW,
        top: item.y + dy - halfH,
        right: item.x + dx + halfW,
        bottom: item.y + dy + halfH,
      };
      let overlap = 0;
      for (const other of placed) {
        overlap += rectOverlapArea(rect, other, gap);
      }
      if (overlap === 0) {
        bestDx = dx;
        bestDy = dy;
        bestOverlap = 0;
        bestRect = rect;
        break;
      }
      const distSq = dx * dx + dy * dy;
      if (
        overlap < bestOverlap - 1e-6 ||
        (Math.abs(overlap - bestOverlap) <= 1e-6 && distSq < bestDistSq)
      ) {
        bestDx = dx;
        bestDy = dy;
        bestOverlap = overlap;
        bestDistSq = distSq;
        bestRect = rect;
      }
    }

    placed.push(bestRect);
    results.push({ id: item.id, dx: bestDx, dy: bestDy });
  }

  return results;
}

// Leading "Day N · ", "Transit · ", "Ideas · ", "Before · ", "After · " prefixes.
const LABEL_PREFIX_PATTERN = /^(?:day\s+\d+|transit|ideas|before|after)\s*[·•:\-–—]\s*/i;
const MULTI_CITY_SEPARATOR_PATTERN = /\s*(?:\/|→|->)\s*/;
const GENERIC_TRAVEL_PART_PATTERN =
  /^(?:overnight\s+train|train|flight|fly|transit|travel|bus|ferry|drive|day\s+\d+|ideas|before|after)$/i;

export interface CityCluster {
  readonly id: string;
  readonly city: string;
  readonly label: string;
  readonly stopRange: string;
  readonly stopCount: number;
  readonly stayCount: number;
  readonly ideaCount: number;
  readonly dayIds: readonly string[];
  readonly color: string;
  readonly lat: number;
  readonly lon: number;
  readonly bounds: [[number, number], [number, number]];
  readonly primaryEntryId: string;
  readonly entryIds: readonly string[];
}

export function shouldShowOverviewClusters(
  scopeId: string,
  zoom: number,
  pinCount: number,
  clusterCount: number,
): boolean {
  return (
    scopeId === "" &&
    zoom < OVERVIEW_CLUSTER_MAX_ZOOM &&
    pinCount >= OVERVIEW_CLUSTER_MIN_PINS &&
    clusterCount > 0 &&
    clusterCount < pinCount
  );
}

function stripLabelPrefix(raw: string): string {
  let value = raw.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const next = value.replace(LABEL_PREFIX_PATTERN, "").trim();
    if (next !== value) {
      value = next;
      changed = true;
    }
  }
  return value;
}

function dayCityCandidates(
  label: DayDisplayLabel | undefined,
  fallbackTitle: string,
): {
  single: string | null;
  parts: string[];
} {
  const source = label?.chipLabel ?? fallbackTitle;
  const cleaned = stripLabelPrefix(source);
  if (cleaned === "" || GENERIC_TRAVEL_PART_PATTERN.test(cleaned)) {
    return { single: null, parts: [] };
  }
  if (MULTI_CITY_SEPARATOR_PATTERN.test(cleaned)) {
    const parts = cleaned
      .split(MULTI_CITY_SEPARATOR_PATTERN)
      .map((part) => part.trim())
      .filter((part) => part !== "" && !GENERIC_TRAVEL_PART_PATTERN.test(part));
    return { single: null, parts };
  }
  return { single: cleaned, parts: [cleaned] };
}

export function formatStopRange(numbers: readonly number[]): string {
  const unique = Array.from(
    new Set(numbers.filter((num) => Number.isFinite(num) && num > 0).map((num) => Math.round(num))),
  ).sort((a, b) => a - b);
  if (unique.length === 0) {
    return "";
  }
  const runs: string[] = [];
  let start = unique[0]!;
  let end = start;
  for (let index = 1; index < unique.length; index += 1) {
    const current = unique[index]!;
    if (current === end + 1) {
      end = current;
    } else {
      runs.push(start === end ? String(start) : `${start}${RANGE_DASH}${end}`);
      start = current;
      end = current;
    }
  }
  runs.push(start === end ? String(start) : `${start}${RANGE_DASH}${end}`);
  return runs.join(RANGE_JOIN);
}

function formatClusterLabel(city: string, stopRange: string): string {
  if (stopRange === "") {
    return city;
  }
  return `${city}${LABEL_SEP}${stopRange}`;
}

function pinRoleRank(pin: ProjectedPin): number {
  switch (pin.role) {
    case "stop": {
      return 0;
    }
    case "stay": {
      return 1;
    }
    case "idea": {
      return 2;
    }
    case "option-inactive": {
      return 3;
    }
  }
}

function resolveClusterCity(
  clusterPins: readonly ProjectedPin[],
  center: { lat: number; lon: number },
  trip: Trip,
  dayInfoById: ReadonlyMap<string, { single: string | null; parts: string[] }>,
): string {
  // 1. Prefer an unambiguous single-city day label from stops (then stays, then ideas).
  const singleCounts = new Map<string, number>();
  for (const pin of clusterPins) {
    if (pin.dayId === undefined) {
      continue;
    }
    const info = dayInfoById.get(pin.dayId);
    if (info?.single === null || info?.single === undefined) {
      continue;
    }
    const weight = pin.role === "stop" ? 3 : pin.role === "stay" ? 2 : 1;
    singleCounts.set(info.single, (singleCounts.get(info.single) ?? 0) + weight);
  }
  if (singleCounts.size > 0) {
    let bestName = "";
    let bestWeight = -1;
    for (const [name, weight] of singleCounts) {
      if (weight > bestWeight) {
        bestWeight = weight;
        bestName = name;
      }
    }
    if (bestName !== "") {
      return bestName;
    }
  }

  // 2. For multi-city days like "Salzburg / Vienna", match split parts to nearby trip places or pin labels.
  const candidateParts = new Set<string>();
  for (const pin of clusterPins) {
    if (pin.dayId === undefined) {
      continue;
    }
    const info = dayInfoById.get(pin.dayId);
    if (info === undefined) {
      continue;
    }
    for (const part of info.parts) {
      candidateParts.add(part);
    }
  }
  if (candidateParts.size > 0) {
    let bestPlaceMatch: { name: string; dist: number } | null = null;
    for (const part of candidateParts) {
      const lower = part.toLowerCase();
      for (const place of trip.places) {
        if (place.name.trim().toLowerCase() !== lower) {
          continue;
        }
        const coords = validCoordinates(place.lat, place.lon);
        if (coords === null) {
          continue;
        }
        const dist = distanceKm(center, coords);
        if (
          dist <= CITY_CLUSTER_RADIUS_KM &&
          (bestPlaceMatch === null || dist < bestPlaceMatch.dist)
        ) {
          bestPlaceMatch = { name: part, dist };
        }
      }
    }
    if (bestPlaceMatch !== null) {
      return bestPlaceMatch.name;
    }
    for (const part of candidateParts) {
      const lower = part.toLowerCase();
      if (
        clusterPins.some(
          (pin) =>
            pin.label.toLowerCase().includes(lower) || pin.title.toLowerCase().includes(lower),
        )
      ) {
        return part;
      }
    }
  }

  // 3. Fall back to the first primary pin's label or title.
  const primary = clusterPins[0];
  return primary?.label.trim() || primary?.title.trim() || "Stop";
}

// Groups projected pins into city-level overview clusters with editorial stop-range badges.
export function buildOverviewCityClusters(
  trip: Trip,
  pins: readonly ProjectedPin[],
  dayLabels: ReadonlyMap<string, DayDisplayLabel> = new Map(),
): CityCluster[] {
  const dayInfoById = new Map<string, { single: string | null; parts: string[] }>();
  for (const day of trip.days) {
    dayInfoById.set(day.id, dayCityCandidates(dayLabels.get(day.id), day.title));
  }

  const eligible = pins
    .filter((pin) => pin.role !== "option-inactive" && validCoordinates(pin.lat, pin.lon) !== null)
    .sort((a, b) => {
      const rankDiff = pinRoleRank(a) - pinRoleRank(b);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      if (a.role === "stop" && b.role === "stop") {
        return (a.number ?? Number.MAX_SAFE_INTEGER) - (b.number ?? Number.MAX_SAFE_INTEGER);
      }
      return 0;
    });

  if (eligible.length === 0) {
    return [];
  }

  interface Bucket {
    anchorLat: number;
    anchorLon: number;
    singleCity: string | null;
    pins: ProjectedPin[];
  }

  const buckets: Bucket[] = [];
  for (const pin of eligible) {
    const pinCity = pin.dayId !== undefined ? (dayInfoById.get(pin.dayId)?.single ?? null) : null;
    let bestBucket: Bucket | null = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const bucket of buckets) {
      const dist = distanceKm(
        { lat: bucket.anchorLat, lon: bucket.anchorLon },
        { lat: pin.lat, lon: pin.lon },
      );
      const sameSingleCity =
        pinCity !== null &&
        bucket.singleCity !== null &&
        pinCity.toLowerCase() === bucket.singleCity.toLowerCase();
      // Merge within 35 km, or slightly further only when sharing the exact same unambiguous city label.
      const limit = sameSingleCity ? CITY_CLUSTER_RADIUS_KM * 1.6 : CITY_CLUSTER_RADIUS_KM;
      if (dist <= limit && dist < bestDist) {
        bestDist = dist;
        bestBucket = bucket;
      }
    }
    if (bestBucket !== null) {
      bestBucket.pins.push(pin);
      if (bestBucket.singleCity === null && pinCity !== null) {
        bestBucket.singleCity = pinCity;
      }
    } else {
      buckets.push({
        anchorLat: pin.lat,
        anchorLon: pin.lon,
        singleCity: pinCity,
        pins: [pin],
      });
    }
  }

  return buckets.map((bucket) => {
    const stopPins = bucket.pins.filter((pin) => pin.role === "stop");
    const stayPins = bucket.pins.filter((pin) => pin.role === "stay");
    const ideaPins = bucket.pins.filter((pin) => pin.role === "idea");
    const centerSource =
      stopPins.length > 0 ? stopPins : stayPins.length > 0 ? stayPins : bucket.pins;
    let sumLat = 0;
    let sumLon = 0;
    let minLat = Number.POSITIVE_INFINITY;
    let maxLat = Number.NEGATIVE_INFINITY;
    let minLon = Number.POSITIVE_INFINITY;
    let maxLon = Number.NEGATIVE_INFINITY;
    for (const pin of bucket.pins) {
      const alignedLon = alignLonToReference(pin.lon, bucket.anchorLon);
      minLat = Math.min(minLat, pin.lat);
      maxLat = Math.max(maxLat, pin.lat);
      minLon = Math.min(minLon, alignedLon);
      maxLon = Math.max(maxLon, alignedLon);
    }
    for (const pin of centerSource) {
      const alignedLon = alignLonToReference(pin.lon, bucket.anchorLon);
      sumLat += pin.lat;
      sumLon += alignedLon;
    }
    const lat = sumLat / centerSource.length;
    const lon = sumLon / centerSource.length;
    const stopNumbers = stopPins
      .map((pin) => pin.number)
      .filter((num): num is number => num !== undefined);
    const stopRange = formatStopRange(stopNumbers);
    const city = resolveClusterCity(bucket.pins, { lat, lon }, trip, dayInfoById);
    const dayIdSet = new Set<string>();
    const entryIdSet = new Set<string>();
    for (const pin of bucket.pins) {
      if (pin.dayId !== undefined) {
        dayIdSet.add(pin.dayId);
      }
      entryIdSet.add(pin.entryId);
      for (const id of pin.visitIds) {
        entryIdSet.add(id);
      }
    }
    const primary = stopPins[0] ?? stayPins[0] ?? bucket.pins[0]!;
    return {
      id: `cluster:${primary.id}`,
      city,
      label: formatClusterLabel(city, stopRange),
      stopRange,
      stopCount: stopPins.length,
      stayCount: stayPins.length,
      ideaCount: ideaPins.length,
      dayIds: Array.from(dayIdSet),
      color: primary.color ?? FALLBACK_CLUSTER_COLOR,
      lat,
      lon,
      bounds: [
        [minLon, minLat],
        [maxLon, maxLat],
      ],
      primaryEntryId: primary.entryId,
      entryIds: Array.from(entryIdSet),
    };
  });
}
