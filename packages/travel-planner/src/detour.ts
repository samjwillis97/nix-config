import type { Day, Entry, Kind, Place, Trip } from "./types.ts";
import { isActiveEntry } from "./model.ts";
import { distanceKm, estimateLegMinutes } from "./mapsLinks.ts";
import { isTransitDay } from "./dayLabels.ts";

const BUCKET_DAY_KIND = "bucket";
const ENTRY_KIND_STAY: Kind = "stay";
const ENTRY_KIND_LEG: Kind = "leg";
const ENTRY_KIND_GROUP: Kind = "group";
const ENTRY_KIND_NOTE: Kind = "note";
const STOP_KINDS: ReadonlySet<Kind> = new Set<Kind>(["visit", "meal"]);
const SAME_CITY_KM = 60;
const DEFAULT_DETOUR_NIGHTS = 1;
const MAX_DETOUR_SLOTS = 5;
const TITLE_CITY_SEPARATOR = "·";

const MODE_REPLACE_START: BranchMode = "replace-start";
const MODE_SPLICE: BranchMode = "splice";
const MODE_REPLACE_END: BranchMode = "replace-end";
const BRANCH_NODE_KIND_ANCHOR = "anchor" as const;
const BRANCH_NODE_KIND_STOP = "stop" as const;
const MIN_BRANCH_NIGHTS = 1;
const REMOVED_STOP_KINDS: ReadonlySet<Kind> = new Set<Kind>([
  "stay",
  "visit",
  "meal",
]);
const SHIFT_DAY_SIGN_POSITIVE = "+";
const BRANCH_LABEL_PREFIX = "Alt: ";
const BRANCH_LABEL_FALLBACK = "Alt route";
const BRANCH_LABEL_ARROW = " → ";
const BRANCH_LABEL_MAX_STOPS = 3;
const BRANCH_LABEL_OVERFLOW_PREFIX = " +";

export interface DetourCandidate {
  name: string;
  lat: number;
  lon: number;
  nights?: number;
}

export interface DetourSlot {
  id: string;
  insertAfterDayId: string;
  insertBeforeDayId?: string;
  fromLabel: string;
  toLabel: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  candidateLat: number;
  candidateLon: number;
  candidateName: string;
  replacedKm: number;
  newKm: number;
  addedKm: number;
  addedTrainMin: number;
  suggestedNights: number;
  bookedAnchorWarnings: string[];
}

export type BranchMode = "replace-start" | "splice" | "replace-end";

export interface RouteBranchStop {
  name: string;
  lat: number;
  lon: number;
  nights: number;
}

export interface RouteBranchInput {
  mode: BranchMode;
  stops: readonly RouteBranchStop[];
  fromDayId?: string;
  rejoinDayId?: string;
}

export interface RouteBranchNode {
  lat: number;
  lon: number;
  label: string;
  kind: "anchor" | "stop";
}

export interface RouteBranchPreview {
  mode: BranchMode;
  fromDayId?: string;
  rejoinDayId?: string;
  fromLabel: string;
  rejoinLabel: string;
  removedDayIds: string[];
  removedDays: number;
  removedStops: number;
  removedKm: number;
  addedDays: number;
  addedKm: number;
  addedTrainMin: number;
  netDays: number;
  netKm: number;
  netTrainMin: number;
  polyline: RouteBranchNode[];
  bookedAnchorWarnings: string[];
}

export interface BranchAnchorDay {
  dayId: string;
  title: string;
  label: string;
  lat: number;
  lon: number;
  isTransit: boolean;
}

interface CityAnchor {
  name: string;
  lat: number;
  lon: number;
  firstDayId: string;
  lastDayId: string;
}

interface LocatedAnchor {
  name: string;
  lat: number;
  lon: number;
}

function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_DAY_KIND;
}

function scheduledDays(trip: Trip): Day[] {
  return trip.days.filter((day) => !isBucketDay(day));
}

function cityLabelFromTitle(title: string): string | undefined {
  const separatorIndex = title.lastIndexOf(TITLE_CITY_SEPARATOR);
  if (separatorIndex === -1) {
    return undefined;
  }
  const city = title.slice(separatorIndex + TITLE_CITY_SEPARATOR.length).trim();
  return city === "" ? undefined : city;
}

function placeCoordinates(
  place: Place,
): { lat: number; lon: number } | undefined {
  const { lat, lon } = place;
  if (
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90
  ) {
    return undefined;
  }
  return { lat, lon };
}

// Pick the day's first located active stop or stay as its city anchor.
function dayAnchor(
  trip: Trip,
  day: Day,
  placeById: ReadonlyMap<string, Place>,
): LocatedAnchor | undefined {
  for (const entry of trip.entries) {
    if (entry.dayId !== day.id || entry.isIdea === true) {
      continue;
    }
    if (entry.kind !== ENTRY_KIND_STAY && !STOP_KINDS.has(entry.kind)) {
      continue;
    }
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    const place =
      entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
    if (!place) {
      continue;
    }
    const coords = placeCoordinates(place);
    if (!coords) {
      continue;
    }
    const placeLabel = place.name.trim() !== "" ? place.name : entry.title;
    const name = cityLabelFromTitle(day.title) ?? placeLabel;
    return { name, lat: coords.lat, lon: coords.lon };
  }
  return undefined;
}

function sameCity(anchor: CityAnchor, next: LocatedAnchor): boolean {
  if (anchor.name.trim().toLowerCase() === next.name.trim().toLowerCase()) {
    return true;
  }
  return distanceKm(anchor, next) <= SAME_CITY_KM;
}

function buildPlaceById(trip: Trip): Map<string, Place> {
  const placeById = new Map<string, Place>();
  for (const place of trip.places) {
    if (!placeById.has(place.id)) {
      placeById.set(place.id, place);
    }
  }
  return placeById;
}

function collectCityAnchors(trip: Trip): CityAnchor[] {
  const placeById = buildPlaceById(trip);

  const anchors: CityAnchor[] = [];
  for (const day of scheduledDays(trip)) {
    const located = dayAnchor(trip, day, placeById);
    if (!located) {
      continue;
    }
    const previous = anchors[anchors.length - 1];
    if (previous !== undefined && sameCity(previous, located)) {
      previous.lastDayId = day.id;
      continue;
    }
    anchors.push({
      name: located.name,
      lat: located.lat,
      lon: located.lon,
      firstDayId: day.id,
      lastDayId: day.id,
    });
  }
  return anchors;
}

function bookedClashLabel(entry: Entry): string {
  if (entry.kind === ENTRY_KIND_STAY) {
    return "stay";
  }
  if (entry.kind === ENTRY_KIND_LEG) {
    return entry.mode ?? "leg";
  }
  if (entry.kind === "visit" || entry.kind === "meal") {
    return "activity";
  }
  return entry.kind;
}

// List booked entries with explicit dates on days that shift after the insertion point.
function bookedAnchorWarnings(
  trip: Trip,
  days: readonly Day[],
  insertBeforeDayId: string,
): string[] {
  const startIndex = days.findIndex((day) => day.id === insertBeforeDayId);
  if (startIndex === -1) {
    return [];
  }
  const warnings: string[] = [];
  for (const day of days.slice(startIndex)) {
    for (const entry of trip.entries) {
      if (
        entry.dayId !== day.id ||
        entry.kind === ENTRY_KIND_GROUP ||
        entry.kind === ENTRY_KIND_NOTE ||
        entry.booked !== true ||
        entry.date === undefined ||
        !isActiveEntry(trip, entry)
      ) {
        continue;
      }
      warnings.push(
        `Booked ${bookedClashLabel(entry)} "${entry.title}" on ${day.title} (${entry.date}) shifts if nights are added before it`,
      );
    }
  }
  return warnings;
}

function resolveSuggestedNights(candidate: DetourCandidate): number {
  if (
    candidate.nights !== undefined &&
    Number.isFinite(candidate.nights) &&
    candidate.nights > 0
  ) {
    return Math.max(1, Math.round(candidate.nights));
  }
  return DEFAULT_DETOUR_NIGHTS;
}

// Scores inserting a candidate city into every adjacent anchor gap, nearest detour first.
export function previewDetour(
  trip: Trip,
  candidate: DetourCandidate,
): DetourSlot[] {
  const candidateName = candidate.name.trim();
  if (
    candidateName === "" ||
    !Number.isFinite(candidate.lat) ||
    !Number.isFinite(candidate.lon)
  ) {
    return [];
  }

  const anchors = collectCityAnchors(trip);
  if (anchors.length < 2) {
    return [];
  }

  const days = scheduledDays(trip);
  const suggestedNights = resolveSuggestedNights(candidate);
  const candidatePoint = { lat: candidate.lat, lon: candidate.lon };
  const slots: DetourSlot[] = [];

  for (let index = 0; index < anchors.length - 1; index += 1) {
    const from = anchors[index];
    const to = anchors[index + 1];
    const replacedKm = distanceKm(from, to);
    const newKm =
      distanceKm(from, candidatePoint) + distanceKm(candidatePoint, to);
    const addedKm = newKm - replacedKm;
    const slot: DetourSlot = {
      id: `detour:${from.lastDayId}:${to.firstDayId}`,
      insertAfterDayId: from.lastDayId,
      insertBeforeDayId: to.firstDayId,
      fromLabel: from.name,
      toLabel: to.name,
      fromLat: from.lat,
      fromLon: from.lon,
      toLat: to.lat,
      toLon: to.lon,
      candidateLat: candidate.lat,
      candidateLon: candidate.lon,
      candidateName,
      replacedKm,
      newKm,
      addedKm,
      addedTrainMin: estimateLegMinutes(addedKm, "train"),
      suggestedNights,
      bookedAnchorWarnings: bookedAnchorWarnings(trip, days, to.firstDayId),
    };
    slots.push(slot);
  }

  slots.sort((left, right) => {
    if (left.addedKm !== right.addedKm) {
      return left.addedKm - right.addedKm;
    }
    return left.id.localeCompare(right.id);
  });
  return slots.slice(0, MAX_DETOUR_SLOTS);
}

function branchAnchorDay(
  trip: Trip,
  day: Day,
  placeById: ReadonlyMap<string, Place>,
): BranchAnchorDay | undefined {
  const located = dayAnchor(trip, day, placeById);
  if (!located) {
    return undefined;
  }
  const label =
    located.name.trim() !== "" ? located.name.trim() : day.title.trim();
  return {
    dayId: day.id,
    title: day.title,
    label,
    lat: located.lat,
    lon: located.lon,
    isTransit: isTransitDay(trip, day),
  };
}

// List scheduled days with a located anchor, flagging positioning and transit days for the UI.
export function listBranchAnchorDays(trip: Trip): BranchAnchorDay[] {
  const placeById = buildPlaceById(trip);
  const anchors: BranchAnchorDay[] = [];
  for (const day of scheduledDays(trip)) {
    const anchor = branchAnchorDay(trip, day, placeById);
    if (!anchor) {
      continue;
    }
    anchors.push(anchor);
  }
  return anchors;
}

// Pick the non-transit anchor day after the first city day closest to the last branch stop.
export function suggestRejoinDayId(
  trip: Trip,
  stops: readonly RouteBranchStop[],
): string | undefined {
  if (stops.length === 0) {
    return undefined;
  }
  const lastStop = stops[stops.length - 1];
  if (!Number.isFinite(lastStop.lat) || !Number.isFinite(lastStop.lon)) {
    return undefined;
  }
  const cityAnchors = listBranchAnchorDays(trip).filter(
    (anchor) => !anchor.isTransit,
  );
  const candidates = cityAnchors.slice(1);
  let best: BranchAnchorDay | undefined;
  let bestKm = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    const km = distanceKm(lastStop, candidate);
    if (km >= bestKm) {
      continue;
    }
    best = candidate;
    bestKm = km;
  }
  return best?.dayId;
}

function nonTransitScheduledDays(trip: Trip): Day[] {
  return scheduledDays(trip).filter((day) => !isTransitDay(trip, day));
}

function hasValidBranchStops(stops: readonly RouteBranchStop[]): boolean {
  if (stops.length === 0) {
    return false;
  }
  for (const stop of stops) {
    if (stop.name.trim() === "") {
      return false;
    }
    if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lon)) {
      return false;
    }
    if (stop.lat < -90 || stop.lat > 90) {
      return false;
    }
  }
  return true;
}

function branchStopNights(stop: RouteBranchStop): number {
  if (!Number.isFinite(stop.nights)) {
    return MIN_BRANCH_NIGHTS;
  }
  return Math.max(MIN_BRANCH_NIGHTS, Math.round(stop.nights));
}

// Formats ordered branch stops into the concise label shared across UI views.
export function formatBranchLabel(stops: readonly RouteBranchStop[]): string {
  const names = stops
    .map((stop) => stop.name.trim())
    .filter((name) => name !== "");
  if (names.length === 0) {
    return BRANCH_LABEL_FALLBACK;
  }
  const visible = names.slice(0, BRANCH_LABEL_MAX_STOPS);
  if (names.length <= BRANCH_LABEL_MAX_STOPS) {
    return `${BRANCH_LABEL_PREFIX}${visible.join(BRANCH_LABEL_ARROW)}`;
  }
  const overflow = names.length - visible.length;
  return `${BRANCH_LABEL_PREFIX}${visible.join(BRANCH_LABEL_ARROW)}${BRANCH_LABEL_OVERFLOW_PREFIX}${overflow}`;
}

function pathKm(points: readonly { lat: number; lon: number }[]): number {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += distanceKm(points[index - 1], points[index]);
  }
  return total;
}

function countRemovedStops(
  trip: Trip,
  removedDayIds: readonly string[],
): number {
  const removedIds = new Set<string>(removedDayIds);
  let count = 0;
  for (const entry of trip.entries) {
    if (entry.dayId === undefined || !removedIds.has(entry.dayId)) {
      continue;
    }
    if (entry.isIdea === true) {
      continue;
    }
    if (!REMOVED_STOP_KINDS.has(entry.kind)) {
      continue;
    }
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    count += 1;
  }
  return count;
}

// Warn about booked entries on days that disappear when a route branch replaces them.
function removedBookedWarnings(
  trip: Trip,
  removedDays: readonly Day[],
): string[] {
  const warnings: string[] = [];
  for (const day of removedDays) {
    for (const entry of trip.entries) {
      if (entry.dayId !== day.id) {
        continue;
      }
      if (entry.kind === ENTRY_KIND_GROUP || entry.kind === ENTRY_KIND_NOTE) {
        continue;
      }
      if (entry.booked !== true) {
        continue;
      }
      if (!isActiveEntry(trip, entry)) {
        continue;
      }
      warnings.push(`Replaces booked ${entry.title} on ${day.title}`);
    }
  }
  return warnings;
}

// Warn about explicit-date booked entries whose dates move when the branch changes day counts.
function shiftedBookedWarnings(
  trip: Trip,
  rejoinDayId: string | undefined,
  netDays: number,
): string[] {
  if (rejoinDayId === undefined || netDays === 0) {
    return [];
  }
  const days = scheduledDays(trip);
  const startIndex = days.findIndex((day) => day.id === rejoinDayId);
  if (startIndex === -1) {
    return [];
  }
  const signedNetDays =
    netDays > 0 ? `${SHIFT_DAY_SIGN_POSITIVE}${netDays}` : `${netDays}`;
  const warnings: string[] = [];
  for (const day of days.slice(startIndex)) {
    for (const entry of trip.entries) {
      if (entry.dayId !== day.id) {
        continue;
      }
      if (entry.kind === ENTRY_KIND_GROUP || entry.kind === ENTRY_KIND_NOTE) {
        continue;
      }
      if (entry.booked !== true || entry.date === undefined) {
        continue;
      }
      if (!isActiveEntry(trip, entry)) {
        continue;
      }
      warnings.push(
        `Shifts booked ${entry.title} (${entry.date}) by ${signedNetDays} days`,
      );
    }
  }
  return warnings;
}

// Preview replacing the route before, between or after city anchors with a multi-stop branch.
export function previewRouteBranch(
  trip: Trip,
  input: RouteBranchInput,
): RouteBranchPreview | null {
  if (!hasValidBranchStops(input.stops)) {
    return null;
  }

  const placeById = buildPlaceById(trip);
  const cityDays = nonTransitScheduledDays(trip);
  const anchorByDayId = new Map<string, BranchAnchorDay>();
  for (const day of cityDays) {
    const anchor = branchAnchorDay(trip, day, placeById);
    if (anchor) {
      anchorByDayId.set(day.id, anchor);
    }
  }

  const stopNodes: RouteBranchNode[] = input.stops.map((stop) => ({
    lat: stop.lat,
    lon: stop.lon,
    label: stop.name.trim(),
    kind: BRANCH_NODE_KIND_STOP,
  }));
  const firstStopLabel = stopNodes[0].label;
  const lastStopLabel = stopNodes[stopNodes.length - 1].label;

  let fromAnchor: BranchAnchorDay | undefined;
  let rejoinAnchor: BranchAnchorDay | undefined;
  let removedDays: Day[];
  let polyline: RouteBranchNode[];
  let fromLabel: string;
  let rejoinLabel: string;
  let fromDayId: string | undefined;
  let rejoinDayId: string | undefined;

  if (input.mode === MODE_REPLACE_START) {
    if (input.rejoinDayId === undefined) {
      return null;
    }
    const rejoinIndex = cityDays.findIndex(
      (day) => day.id === input.rejoinDayId,
    );
    const anchor = anchorByDayId.get(input.rejoinDayId);
    if (rejoinIndex === -1 || anchor === undefined) {
      return null;
    }
    rejoinAnchor = anchor;
    rejoinDayId = input.rejoinDayId;
    removedDays = cityDays.slice(0, rejoinIndex);
    polyline = [
      ...stopNodes,
      {
        lat: anchor.lat,
        lon: anchor.lon,
        label: anchor.label,
        kind: BRANCH_NODE_KIND_ANCHOR,
      },
    ];
    fromLabel = firstStopLabel;
    rejoinLabel = anchor.label;
  } else if (input.mode === MODE_SPLICE) {
    if (input.fromDayId === undefined || input.rejoinDayId === undefined) {
      return null;
    }
    const fromIndex = cityDays.findIndex((day) => day.id === input.fromDayId);
    const rejoinIndex = cityDays.findIndex(
      (day) => day.id === input.rejoinDayId,
    );
    const startAnchor = anchorByDayId.get(input.fromDayId);
    const endAnchor = anchorByDayId.get(input.rejoinDayId);
    if (
      fromIndex === -1 ||
      rejoinIndex === -1 ||
      fromIndex >= rejoinIndex ||
      startAnchor === undefined ||
      endAnchor === undefined
    ) {
      return null;
    }
    fromAnchor = startAnchor;
    rejoinAnchor = endAnchor;
    fromDayId = input.fromDayId;
    rejoinDayId = input.rejoinDayId;
    removedDays = cityDays.slice(fromIndex + 1, rejoinIndex);
    polyline = [
      {
        lat: startAnchor.lat,
        lon: startAnchor.lon,
        label: startAnchor.label,
        kind: BRANCH_NODE_KIND_ANCHOR,
      },
      ...stopNodes,
      {
        lat: endAnchor.lat,
        lon: endAnchor.lon,
        label: endAnchor.label,
        kind: BRANCH_NODE_KIND_ANCHOR,
      },
    ];
    fromLabel = startAnchor.label;
    rejoinLabel = endAnchor.label;
  } else if (input.mode === MODE_REPLACE_END) {
    if (input.fromDayId === undefined) {
      return null;
    }
    const fromIndex = cityDays.findIndex((day) => day.id === input.fromDayId);
    const anchor = anchorByDayId.get(input.fromDayId);
    if (fromIndex === -1 || anchor === undefined) {
      return null;
    }
    fromAnchor = anchor;
    fromDayId = input.fromDayId;
    removedDays = cityDays.slice(fromIndex + 1);
    polyline = [
      {
        lat: anchor.lat,
        lon: anchor.lon,
        label: anchor.label,
        kind: BRANCH_NODE_KIND_ANCHOR,
      },
      ...stopNodes,
    ];
    fromLabel = anchor.label;
    rejoinLabel = lastStopLabel;
  } else {
    return null;
  }

  const removedDayIds = removedDays.map((day) => day.id);
  const removedAnchors: BranchAnchorDay[] = [];
  for (const day of removedDays) {
    const anchor = anchorByDayId.get(day.id);
    if (anchor) {
      removedAnchors.push(anchor);
    }
  }
  const removedPath: { lat: number; lon: number }[] = [];
  if (fromAnchor !== undefined) {
    removedPath.push(fromAnchor);
  }
  for (const anchor of removedAnchors) {
    removedPath.push(anchor);
  }
  if (rejoinAnchor !== undefined) {
    removedPath.push(rejoinAnchor);
  }

  const removedKm = pathKm(removedPath);
  const addedKm = pathKm(polyline);
  let addedDays = 0;
  for (const stop of input.stops) {
    addedDays += branchStopNights(stop);
  }
  const netDays = addedDays - removedDays.length;
  const addedTrainMin = estimateLegMinutes(addedKm, "train");
  const removedTrainMin = estimateLegMinutes(removedKm, "train");
  const bookedWarnings = [
    ...removedBookedWarnings(trip, removedDays),
    ...shiftedBookedWarnings(trip, rejoinDayId, netDays),
  ];

  const preview: RouteBranchPreview = {
    mode: input.mode,
    fromLabel,
    rejoinLabel,
    removedDayIds,
    removedDays: removedDays.length,
    removedStops: countRemovedStops(trip, removedDayIds),
    removedKm,
    addedDays,
    addedKm,
    addedTrainMin,
    netDays,
    netKm: addedKm - removedKm,
    netTrainMin: addedTrainMin - removedTrainMin,
    polyline,
    bookedAnchorWarnings: bookedWarnings,
  };
  if (fromDayId !== undefined) {
    preview.fromDayId = fromDayId;
  }
  if (rejoinDayId !== undefined) {
    preview.rejoinDayId = rejoinDayId;
  }
  return preview;
}
