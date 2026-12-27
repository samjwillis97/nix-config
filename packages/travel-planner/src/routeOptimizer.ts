// Exact anchored day route optimizer: Held-Karp DP for <= 12 flexible stops, 2-opt fallback beyond.
import type { Action, Entry, Mode, Place, Trip, TripProposal } from "./types.ts";
import type { LatLon } from "./geo.ts";
import { activeOptionOf, isActiveEntry } from "./model.ts";
import { distanceKm } from "./mapsLinks.ts";

const EXACT_DP_LIMIT = 12;
const DEFAULT_MIN_SAVED_KM = 0.15;
const EPSILON = 1e-9;

const WALK_SPEED_KMH = 5;
const TRANSIT_OVERHEAD_MIN = 14;
const TRANSIT_SPEED_KMH = 22;
const DRIVE_OVERHEAD_MIN = 25;
const DRIVE_SPEED_KMH = 55;
const MINUTES_PER_HOUR = 60;

const INTERCITY_MODES: ReadonlySet<Mode> = new Set(["flight", "train", "ferry", "bus"]);

export interface DayRouteOptimization {
  dayId: string;
  dayTitle: string;
  currentEntryIds: readonly string[];
  optimizedEntryIds: readonly string[];
  currentKm: number;
  optimizedKm: number;
  savedKm: number;
  savedMin: number;
  movedCount: number;
  summary: string;
  actions: readonly Action[];
}

interface EntryCoords {
  start: LatLon;
  end: LatLon;
}

interface AnnotatedEntry {
  entry: Entry;
  coords: EntryCoords | null;
  pinned: boolean;
  flexible: boolean;
  isStayAnchor: boolean;
}

interface SegmentOptimization {
  indices: number[];
  currentKm: number;
  optimizedKm: number;
  currentMin: number;
  optimizedMin: number;
}

function validPlaceCoord(place: Place | undefined): LatLon | null {
  if (!place) {
    return null;
  }
  const { lat, lon } = place;
  if (typeof lat !== "number" || typeof lon !== "number") {
    return null;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90) {
    return null;
  }
  return { lat, lon };
}

function resolveEntryCoords(
  trip: Trip,
  entry: Entry,
  placeById: ReadonlyMap<string, Place>,
): { coords: EntryCoords | null; isStayAnchor: boolean } {
  if (entry.kind === "group") {
    const activeId = activeOptionOf(trip, entry.id);
    if (activeId !== undefined) {
      const child = trip.entries.find((candidate) => candidate.id === activeId);
      if (child && child.kind === "stay" && child.placeId !== undefined) {
        const stayCoord = validPlaceCoord(placeById.get(child.placeId));
        if (stayCoord !== null) {
          return { coords: { start: stayCoord, end: stayCoord }, isStayAnchor: true };
        }
      }
    }
    return { coords: null, isStayAnchor: false };
  }

  const from = entry.placeId !== undefined ? validPlaceCoord(placeById.get(entry.placeId)) : null;
  if (entry.kind === "leg") {
    const to =
      entry.toPlaceId !== undefined ? validPlaceCoord(placeById.get(entry.toPlaceId)) : null;
    if (from !== null && to !== null) {
      return { coords: { start: from, end: to }, isStayAnchor: false };
    }
    const fallback = from ?? to;
    return fallback !== null
      ? { coords: { start: fallback, end: fallback }, isStayAnchor: false }
      : { coords: null, isStayAnchor: false };
  }

  if (from === null) {
    return { coords: null, isStayAnchor: false };
  }
  return { coords: { start: from, end: from }, isStayAnchor: entry.kind === "stay" };
}

function isPinnedAnchor(entry: Entry, coords: EntryCoords | null): boolean {
  if (entry.time !== undefined && entry.time.trim() !== "") {
    return true;
  }
  if (entry.booked === true) {
    return true;
  }
  if (entry.kind === "stay" || entry.kind === "group") {
    return true;
  }
  if (entry.kind === "leg" && entry.mode !== undefined && INTERCITY_MODES.has(entry.mode)) {
    return true;
  }
  if (coords === null) {
    return true;
  }
  return false;
}

/** Continuous, strictly increasing mode-aware segment travel time in minutes. */
export function estimateSegmentMinutes(km: number): number {
  if (!Number.isFinite(km) || km <= 0) {
    return 0;
  }
  const walkMin = (km / WALK_SPEED_KMH) * MINUTES_PER_HOUR;
  const cityTransitMin = TRANSIT_OVERHEAD_MIN + (km / TRANSIT_SPEED_KMH) * MINUTES_PER_HOUR;
  const driveMin = DRIVE_OVERHEAD_MIN + (km / DRIVE_SPEED_KMH) * MINUTES_PER_HOUR;
  return Math.min(walkMin, cityTransitMin, driveMin);
}

function roundKm(km: number): number {
  return Math.round(Math.max(0, km) * 100) / 100;
}

function formatSummaryKm(km: number): string {
  const rounded = Math.round(Math.max(0, km) * 10) / 10;
  return rounded.toFixed(1).replace(/\.0$/, "");
}

function pathMetrics(
  order: readonly number[],
  stops: readonly EntryCoords[],
  startAnchor: LatLon | undefined,
  endAnchor: LatLon | undefined,
): { km: number; minutes: number } {
  let km = 0;
  let minutes = 0;
  if (order.length === 0) {
    if (startAnchor !== undefined && endAnchor !== undefined) {
      const legKm = distanceKm(startAnchor, endAnchor);
      return { km: legKm, minutes: estimateSegmentMinutes(legKm) };
    }
    return { km: 0, minutes: 0 };
  }

  if (startAnchor !== undefined) {
    const legKm = distanceKm(startAnchor, stops[order[0]].start);
    km += legKm;
    minutes += estimateSegmentMinutes(legKm);
  }
  for (let i = 1; i < order.length; i += 1) {
    const legKm = distanceKm(stops[order[i - 1]].end, stops[order[i]].start);
    km += legKm;
    minutes += estimateSegmentMinutes(legKm);
  }
  if (endAnchor !== undefined) {
    const legKm = distanceKm(stops[order[order.length - 1]].end, endAnchor);
    km += legKm;
    minutes += estimateSegmentMinutes(legKm);
  }
  return { km, minutes };
}

function solveHeldKarp(
  stops: readonly EntryCoords[],
  startAnchor: LatLon | undefined,
  endAnchor: LatLon | undefined,
): number[] {
  const n = stops.length;
  const dist: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : distanceKm(stops[i].end, stops[j].start))),
  );
  const startDist = stops.map((stop) =>
    startAnchor !== undefined ? distanceKm(startAnchor, stop.start) : 0,
  );
  const endDist = stops.map((stop) =>
    endAnchor !== undefined ? distanceKm(stop.end, endAnchor) : 0,
  );

  const maskCount = 1 << n;
  const dp = new Float64Array(maskCount * n);
  dp.fill(Number.POSITIVE_INFINITY);
  const parent = new Int32Array(maskCount * n);
  parent.fill(-1);

  for (let i = 0; i < n; i += 1) {
    dp[(1 << i) * n + i] = startDist[i];
  }

  for (let mask = 1; mask < maskCount; mask += 1) {
    const rowOffset = mask * n;
    for (let last = 0; last < n; last += 1) {
      if ((mask & (1 << last)) === 0) {
        continue;
      }
      const currentCost = dp[rowOffset + last];
      if (!Number.isFinite(currentCost)) {
        continue;
      }
      for (let next = 0; next < n; next += 1) {
        if ((mask & (1 << next)) !== 0) {
          continue;
        }
        const nextMask = mask | (1 << next);
        const nextIdx = nextMask * n + next;
        const candidateCost = currentCost + dist[last][next];
        if (candidateCost < dp[nextIdx] - EPSILON) {
          dp[nextIdx] = candidateCost;
          parent[nextIdx] = last;
        }
      }
    }
  }

  const fullMask = maskCount - 1;
  const fullRowOffset = fullMask * n;
  let bestLast = 0;
  let bestTotal = Number.POSITIVE_INFINITY;
  for (let last = 0; last < n; last += 1) {
    const total = dp[fullRowOffset + last] + endDist[last];
    if (total < bestTotal - EPSILON) {
      bestTotal = total;
      bestLast = last;
    }
  }

  const order = Array.from({ length: n }, () => 0);
  let mask = fullMask;
  let current = bestLast;
  for (let pos = n - 1; pos >= 0; pos -= 1) {
    order[pos] = current;
    const prev = parent[mask * n + current];
    mask ^= 1 << current;
    current = prev;
  }
  return order;
}

function nearestNeighborOrder(
  n: number,
  dist: readonly (readonly number[])[],
  startDist: readonly number[],
  firstStop: number | null,
): number[] {
  const visited = new Uint8Array(n);
  const route: number[] = [];

  let current: number;
  if (firstStop !== null) {
    current = firstStop;
  } else {
    current = 0;
    for (let i = 1; i < n; i += 1) {
      if (startDist[i] < startDist[current] - EPSILON) {
        current = i;
      }
    }
  }
  visited[current] = 1;
  route.push(current);

  while (route.length < n) {
    let bestNext = -1;
    let bestCost = Number.POSITIVE_INFINITY;
    for (let candidate = 0; candidate < n; candidate += 1) {
      if (visited[candidate] !== 0) {
        continue;
      }
      const cost = dist[current][candidate];
      if (cost < bestCost - EPSILON) {
        bestCost = cost;
        bestNext = candidate;
      }
    }
    if (bestNext === -1) {
      break;
    }
    visited[bestNext] = 1;
    route.push(bestNext);
    current = bestNext;
  }
  return route;
}

function solveTwoOpt(
  stops: readonly EntryCoords[],
  startAnchor: LatLon | undefined,
  endAnchor: LatLon | undefined,
): number[] {
  const n = stops.length;
  const dist: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 0 : distanceKm(stops[i].end, stops[j].start))),
  );
  const startDist = stops.map((stop) =>
    startAnchor !== undefined ? distanceKm(startAnchor, stop.start) : 0,
  );
  const endDist = stops.map((stop) =>
    endAnchor !== undefined ? distanceKm(stop.end, endAnchor) : 0,
  );

  const routeCost = (order: readonly number[]): number => {
    let total = startDist[order[0]] + endDist[order[n - 1]];
    for (let i = 1; i < n; i += 1) {
      total += dist[order[i - 1]][order[i]];
    }
    return total;
  };

  let bestRoute = Array.from({ length: n }, (_, i) => i);
  let bestCost = routeCost(bestRoute);

  const candidates: number[][] = [];
  if (startAnchor !== undefined) {
    candidates.push(nearestNeighborOrder(n, dist, startDist, null));
  } else {
    const startTries = Math.min(n, 8);
    for (let s = 0; s < startTries; s += 1) {
      candidates.push(nearestNeighborOrder(n, dist, startDist, s));
    }
  }

  for (const initial of candidates) {
    const route = [...initial];
    let cost = routeCost(route);
    let improved = true;
    let guard = 0;
    const maxPasses = Math.max(10, n * n);

    while (improved && guard < maxPasses) {
      improved = false;
      guard += 1;
      for (let i = 0; i < n - 1; i += 1) {
        for (let j = i + 1; j < n; j += 1) {
          // Reverse [i..j] in place temporarily to evaluate exact cost (handles asymmetric legs too).
          for (let l = i, r = j; l < r; l += 1, r -= 1) {
            const tmp = route[l];
            route[l] = route[r];
            route[r] = tmp;
          }
          const candidateCost = routeCost(route);
          if (candidateCost < cost - EPSILON) {
            cost = candidateCost;
            improved = true;
          } else {
            for (let l = i, r = j; l < r; l += 1, r -= 1) {
              const tmp = route[l];
              route[l] = route[r];
              route[r] = tmp;
            }
          }
        }
      }
    }

    if (cost < bestCost - EPSILON) {
      bestCost = cost;
      bestRoute = route;
    }
  }

  return bestRoute;
}

function optimizeSegment(
  stops: readonly EntryCoords[],
  startAnchor: LatLon | undefined,
  endAnchor: LatLon | undefined,
): SegmentOptimization {
  const identity = Array.from({ length: stops.length }, (_, i) => i);
  const current = pathMetrics(identity, stops, startAnchor, endAnchor);
  if (stops.length < 2) {
    return {
      indices: identity,
      currentKm: current.km,
      optimizedKm: current.km,
      currentMin: current.minutes,
      optimizedMin: current.minutes,
    };
  }

  const solvedOrder =
    stops.length <= EXACT_DP_LIMIT
      ? solveHeldKarp(stops, startAnchor, endAnchor)
      : solveTwoOpt(stops, startAnchor, endAnchor);
  const optimized = pathMetrics(solvedOrder, stops, startAnchor, endAnchor);

  if (current.km - optimized.km <= EPSILON) {
    return {
      indices: identity,
      currentKm: current.km,
      optimizedKm: current.km,
      currentMin: current.minutes,
      optimizedMin: current.minutes,
    };
  }

  return {
    indices: solvedOrder,
    currentKm: current.km,
    optimizedKm: optimized.km,
    currentMin: current.minutes,
    optimizedMin: optimized.minutes,
  };
}

// Emits minimal entry.move actions moving only flexible entries right-to-left to match the target order.
function buildMoveActions(
  dayId: string,
  currentIds: readonly string[],
  optimizedIds: readonly string[],
  flexibleIds: ReadonlySet<string>,
): Action[] {
  const working = [...currentIds];
  const actions: Action[] = [];

  for (let i = optimizedIds.length - 1; i >= 0; i -= 1) {
    const id = optimizedIds[i];
    if (!flexibleIds.has(id)) {
      continue;
    }
    const beforeId = optimizedIds[i + 1];
    const currentIndex = working.indexOf(id);
    const alreadyPlaced =
      beforeId === undefined
        ? currentIndex === working.length - 1
        : working[currentIndex + 1] === beforeId;
    if (alreadyPlaced) {
      continue;
    }

    working.splice(currentIndex, 1);
    if (beforeId === undefined) {
      working.push(id);
      actions.push({ op: "entry.move", id, dayId });
    } else {
      const targetIndex = working.indexOf(beforeId);
      working.splice(targetIndex, 0, id);
      actions.push({ op: "entry.move", id, dayId, beforeId });
    }
  }

  return actions;
}

/** Reports whether a day has at least two flexible mapped top-level stops eligible for reordering. */
export function canOptimizeDay(trip: Trip, dayId: string): boolean {
  const day = trip.days.find((candidate) => candidate.id === dayId);
  if (!day || day.kind === "bucket") {
    return false;
  }
  const placeById = new Map<string, Place>();
  for (const place of trip.places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }
  let flexibleCount = 0;
  for (const entry of trip.entries) {
    if (
      entry.dayId !== dayId ||
      entry.parentId !== undefined ||
      entry.isIdea === true ||
      !isActiveEntry(trip, entry)
    ) {
      continue;
    }
    const { coords } = resolveEntryCoords(trip, entry, placeById);
    if (coords !== null && !isPinnedAnchor(entry, coords)) {
      flexibleCount += 1;
      if (flexibleCount >= 2) {
        return true;
      }
    }
  }
  return false;
}

/** Optimizes flexible mapped stops within a day while keeping timed, booked, stay and transit entries pinned. */
export function optimizeDayRoute(
  trip: Trip,
  dayId: string,
  options?: { minSavedKm?: number },
): DayRouteOptimization | null {
  const day = trip.days.find((candidate) => candidate.id === dayId);
  if (!day || day.kind === "bucket") {
    return null;
  }

  const placeById = new Map<string, Place>();
  for (const place of trip.places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }

  const annotated: AnnotatedEntry[] = [];
  for (const entry of trip.entries) {
    if (
      entry.dayId !== dayId ||
      entry.parentId !== undefined ||
      entry.isIdea === true ||
      !isActiveEntry(trip, entry)
    ) {
      continue;
    }
    const { coords, isStayAnchor } = resolveEntryCoords(trip, entry, placeById);
    const pinned = isPinnedAnchor(entry, coords);
    annotated.push({
      entry,
      coords,
      pinned,
      flexible: !pinned && coords !== null,
      isStayAnchor,
    });
  }

  const flexibleTotal = annotated.filter((item) => item.flexible).length;
  if (flexibleTotal < 2) {
    return null;
  }

  const dayStayCoord = annotated.find((item) => item.isStayAnchor && item.coords !== null)?.coords
    ?.start;

  // Identify hard anchor indices (pinned entries with coordinates split flexible segments).
  const optimizedSlots = [...annotated];
  const flexibleIds = new Set<string>();
  for (const item of annotated) {
    if (item.flexible) {
      flexibleIds.add(item.entry.id);
    }
  }

  // Partition by pinned entries that have coordinates (unmapped entries keep their slot untouched).
  const hardAnchorIndices: number[] = [];
  for (let i = 0; i < annotated.length; i += 1) {
    const item = annotated[i];
    if (item.pinned && item.coords !== null) {
      hardAnchorIndices.push(i);
    }
  }

  let totalCurrentKm = 0;
  let totalOptimizedKm = 0;
  let totalCurrentMin = 0;
  let totalOptimizedMin = 0;

  const segmentCount = hardAnchorIndices.length + 1;
  for (let seg = 0; seg < segmentCount; seg += 1) {
    const prevAnchorIdx = seg === 0 ? -1 : hardAnchorIndices[seg - 1];
    const nextAnchorIdx =
      seg === hardAnchorIndices.length ? annotated.length : hardAnchorIndices[seg];

    const startAnchor = prevAnchorIdx >= 0 ? annotated[prevAnchorIdx].coords?.end : dayStayCoord;
    const endAnchor =
      nextAnchorIdx < annotated.length ? annotated[nextAnchorIdx].coords?.start : dayStayCoord;

    const flexSlotIndices: number[] = [];
    const flexCoords: EntryCoords[] = [];
    for (let i = prevAnchorIdx + 1; i < nextAnchorIdx; i += 1) {
      const item = annotated[i];
      if (item.flexible && item.coords !== null) {
        flexSlotIndices.push(i);
        flexCoords.push(item.coords);
      }
    }

    const result = optimizeSegment(flexCoords, startAnchor, endAnchor);
    totalCurrentKm += result.currentKm;
    totalOptimizedKm += result.optimizedKm;
    totalCurrentMin += result.currentMin;
    totalOptimizedMin += result.optimizedMin;

    for (let k = 0; k < flexSlotIndices.length; k += 1) {
      optimizedSlots[flexSlotIndices[k]] = annotated[flexSlotIndices[result.indices[k]]];
    }
  }

  const rawSavedKm = totalCurrentKm - totalOptimizedKm;
  const minSavedKm = options?.minSavedKm ?? DEFAULT_MIN_SAVED_KM;
  if (rawSavedKm < minSavedKm) {
    return null;
  }

  const currentTopLevelIds = annotated.map((item) => item.entry.id);
  const optimizedTopLevelIds = optimizedSlots.map((item) => item.entry.id);

  const currentEntryIds = annotated
    .filter((item) => item.coords !== null)
    .map((item) => item.entry.id);
  const optimizedEntryIds = optimizedSlots
    .filter((item) => item.coords !== null)
    .map((item) => item.entry.id);

  let movedCount = 0;
  for (let i = 0; i < currentEntryIds.length; i += 1) {
    if (currentEntryIds[i] !== optimizedEntryIds[i]) {
      movedCount += 1;
    }
  }
  if (movedCount === 0) {
    return null;
  }

  const actions = buildMoveActions(dayId, currentTopLevelIds, optimizedTopLevelIds, flexibleIds);
  if (actions.length === 0) {
    return null;
  }

  const currentKm = roundKm(totalCurrentKm);
  const optimizedKm = roundKm(totalOptimizedKm);
  const savedKm = roundKm(rawSavedKm);
  const savedMin = Math.max(0, Math.round(totalCurrentMin - totalOptimizedMin));
  const summary = `Optimize ${day.title} order (save ~${formatSummaryKm(savedKm)} km / ~${savedMin} min)`;

  return {
    dayId,
    dayTitle: day.title,
    currentEntryIds,
    optimizedEntryIds,
    currentKm,
    optimizedKm,
    savedKm,
    savedMin,
    movedCount,
    summary,
    actions,
  };
}

/** Wraps a computed day route optimization into a schema-valid TripProposal ready for proposal.add. */
export function buildRouteOptimizationProposal(
  opt: DayRouteOptimization,
  idFactory: () => string = () => crypto.randomUUID(),
): TripProposal {
  const stopWord = opt.movedCount === 1 ? "stop" : "stops";
  return {
    id: idFactory(),
    authorLabel: "Route optimizer",
    title: opt.summary,
    rationale: `Reorders ${opt.movedCount} flexible ${stopWord} around pinned times and bookings to save ~${formatSummaryKm(opt.savedKm)} km (~${opt.savedMin} min).`,
    targetDayId: opt.dayId,
    createdAt: new Date().toISOString(),
    actions: opt.actions.map((action) => structuredClone(action)),
  };
}
