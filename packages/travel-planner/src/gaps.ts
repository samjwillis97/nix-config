import type { Day, DayKind, Entry, Kind, Mode, Place, Trip } from "./types.ts";
import { dayDate, isActiveEntry } from "./model.ts";
import { isTransitDay } from "./dayLabels.ts";
import { distanceKm, formatDistance, modeLabel } from "./mapsLinks.ts";
import { findUnlocatedTripPlaces } from "./geocode.ts";

const BUCKET_DAY_KIND: DayKind = "bucket";
const ENTRY_KIND_STAY: Kind = "stay";
const ENTRY_KIND_LEG: Kind = "leg";
const ENTRY_KIND_GROUP: Kind = "group";
const ENTRY_KIND_NOTE: Kind = "note";
const STOP_KINDS: ReadonlySet<Kind> = new Set<Kind>(["visit", "meal"]);
const TRAVEL_OR_ACTIVITY_KINDS: ReadonlySet<Kind> = new Set<Kind>(["leg", "visit", "meal"]);
const TRANSIT_MODES: ReadonlySet<Mode> = new Set<Mode>(["flight", "train", "ferry", "bus"]);
const MISSING_LEG_KM = 40;
const INTERCITY_STATION_RADIUS_KM = 60;
const MINUTES_PER_DAY = 24 * 60;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})$/;
const DRAFT_ID = "draft";

export type GapKind =
  | "missing-stay"
  | "unbooked-stay"
  | "unbooked-leg"
  | "missing-leg"
  | "time-overlap"
  | "booked-clash"
  | "empty-day"
  | "undecided-choice"
  | "unlocated-place";

export interface TimelineGap {
  id: string;
  kind: GapKind;
  severity: "info" | "warn";
  dayId?: string;
  fromEntryId?: string;
  toEntryId?: string;
  fromLabel?: string;
  toLabel?: string;
  distanceKm?: number;
  estimatedMin?: number;
  hint?: string;
  message: string;
  actionLabel: string;
}

interface StayRange {
  start: string;
  end: string;
}

interface TimeWindow {
  startDate: string;
  endDate: string;
  startMin: number;
  endMin: number;
}

interface LocatedPoint {
  placeId: string;
  label: string;
  lat: number;
  lon: number;
}

interface DayLocation {
  entry: Entry;
  point: LocatedPoint;
}

function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_DAY_KIND;
}

function scheduledDays(trip: Trip): Day[] {
  return trip.days.filter((day) => !isBucketDay(day));
}

function bucketDayIds(trip: Trip): Set<string> {
  const ids = new Set<string>();
  for (const day of trip.days) {
    if (isBucketDay(day)) {
      ids.add(day.id);
    }
  }
  return ids;
}

function validDate(value: string | undefined): string | undefined {
  if (value === undefined || !DATE_PATTERN.test(value)) {
    return undefined;
  }
  return value;
}

// Resolve an entry date from its explicit date or, unless disabled, its day.
function resolveEntryDate(
  trip: Trip,
  entry: Partial<Entry>,
  requireExplicitDate: boolean,
): string | undefined {
  const explicit = validDate(entry.date);
  if (explicit !== undefined) {
    return explicit;
  }
  if (requireExplicitDate || entry.dayId === undefined) {
    return undefined;
  }
  const date = dayDate(trip, entry.dayId);
  if (date === "") {
    return undefined;
  }
  return date;
}

function resolveStayRange(
  trip: Trip,
  entry: Partial<Entry>,
  requireExplicitDate: boolean,
): StayRange | undefined {
  const start = resolveEntryDate(trip, entry, requireExplicitDate);
  if (start === undefined) {
    return undefined;
  }
  const rawEnd = validDate(entry.endDate) ?? start;
  const end = rawEnd < start ? start : rawEnd;
  return { start, end };
}

function rangesOverlap(left: StayRange, right: StayRange): boolean {
  return left.start <= right.end && right.start <= left.end;
}

function parseTimeMinutes(value: string | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const match = TIME_PATTERN.exec(value);
  if (!match) {
    return undefined;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return undefined;
  }
  return hours * 60 + minutes;
}

function entryEndMinutes(entry: Partial<Entry>, startMin: number): number {
  const explicitEnd = parseTimeMinutes(entry.endTime);
  if (explicitEnd !== undefined) {
    if (explicitEnd < startMin) {
      return explicitEnd + MINUTES_PER_DAY;
    }
    return explicitEnd;
  }
  const duration = entry.durationMin;
  if (duration !== undefined && duration > 0) {
    return startMin + duration;
  }
  return startMin;
}

function entryTimeWindow(
  trip: Trip,
  entry: Partial<Entry>,
  requireExplicitDate: boolean,
): TimeWindow | undefined {
  const startDate = resolveEntryDate(trip, entry, requireExplicitDate);
  const startMin = parseTimeMinutes(entry.time);
  if (startDate === undefined || startMin === undefined) {
    return undefined;
  }
  const rawEndDate = validDate(entry.endDate) ?? startDate;
  const endDate = rawEndDate < startDate ? startDate : rawEndDate;
  const endMin = entryEndMinutes(entry, startMin);
  return { startDate, endDate, startMin, endMin };
}

function timeWindowsOverlap(left: TimeWindow, right: TimeWindow): boolean {
  const sharedStart = left.startDate > right.startDate ? left.startDate : right.startDate;
  const sharedEnd = left.endDate < right.endDate ? left.endDate : right.endDate;
  if (sharedStart > sharedEnd) {
    return false;
  }

  const leftStart = sharedStart === left.startDate ? left.startMin : 0;
  const rightStart = sharedStart === right.startDate ? right.startMin : 0;
  if (sharedStart < sharedEnd) {
    return leftStart < MINUTES_PER_DAY && rightStart < MINUTES_PER_DAY;
  }

  const leftEnd = sharedEnd === left.endDate ? left.endMin : MINUTES_PER_DAY;
  const rightEnd = sharedEnd === right.endDate ? right.endMin : MINUTES_PER_DAY;
  return leftStart < rightEnd && rightStart < leftEnd;
}

function placeFor(trip: Trip, placeId: string | undefined): Place | undefined {
  if (placeId === undefined) {
    return undefined;
  }
  return trip.places.find((place) => place.id === placeId);
}

function placeNameFor(trip: Trip, entry: Partial<Entry>): string {
  const place = placeFor(trip, entry.placeId);
  return (place?.name ?? entry.title ?? "").trim().toLowerCase();
}

function sameStayPlace(trip: Trip, left: Partial<Entry>, right: Partial<Entry>): boolean {
  if (left.placeId !== undefined && right.placeId !== undefined && left.placeId === right.placeId) {
    return true;
  }
  const leftName = placeNameFor(trip, left);
  const rightName = placeNameFor(trip, right);
  return leftName !== "" && leftName === rightName;
}

function locateEntry(trip: Trip, entry: Partial<Entry>): LocatedPoint | undefined {
  const place = placeFor(trip, entry.placeId);
  if (!place) {
    return undefined;
  }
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
  const label = place.name.trim() !== "" ? place.name : (entry.title ?? place.id);
  return { placeId: place.id, label, lat, lon };
}

function usableEntries(trip: Trip, bucketIds: ReadonlySet<string>): Entry[] {
  return trip.entries.filter((entry) => {
    if (!isActiveEntry(trip, entry)) {
      return false;
    }
    if (entry.dayId !== undefined && bucketIds.has(entry.dayId)) {
      return false;
    }
    return true;
  });
}

function isTravelOrActivity(kind: Kind | undefined): boolean {
  return kind !== undefined && TRAVEL_OR_ACTIVITY_KINDS.has(kind);
}

function clashLabel(entry: Partial<Entry>): string {
  if (entry.kind === ENTRY_KIND_STAY) {
    return "stay";
  }
  if (entry.kind === ENTRY_KIND_LEG) {
    return entry.mode ?? "leg";
  }
  if (entry.kind === "visit" || entry.kind === "meal") {
    return "activity";
  }
  return entry.kind ?? "entry";
}

function bookedClashMessage(trip: Trip, booked: Entry): string {
  const date = resolveEntryDate(trip, booked, false);
  const dateSuffix = date === undefined ? "" : ` (${date})`;
  return `Clashes with booked ${clashLabel(booked)} ${booked.title}${dateSuffix}`;
}

function clashId(candidateId: string | undefined, bookedId: string): string {
  const left = candidateId ?? DRAFT_ID;
  const ordered = [left, bookedId].sort();
  return `booked-clash:${ordered.join("|")}`;
}

function makeBookedClashGap(
  trip: Trip,
  candidate: Partial<Entry>,
  candidateId: string | undefined,
  dayId: string | undefined,
  booked: Entry,
): TimelineGap {
  const gap: TimelineGap = {
    id: clashId(candidateId, booked.id),
    kind: "booked-clash",
    severity: "warn",
    toEntryId: booked.id,
    toLabel: booked.title,
    message: bookedClashMessage(trip, booked),
    actionLabel: "Review booking",
  };
  if (dayId !== undefined) {
    gap.dayId = dayId;
  } else if (booked.dayId !== undefined) {
    gap.dayId = booked.dayId;
  }
  if (candidateId !== undefined) {
    gap.fromEntryId = candidateId;
  }
  if (candidate.title !== undefined) {
    gap.fromLabel = candidate.title;
  }
  return gap;
}

function bookedClashesFor(
  trip: Trip,
  candidate: Partial<Entry>,
  candidateId: string | undefined,
  bookedEntries: readonly Entry[],
  requireExplicitCandidateDate: boolean,
): TimelineGap[] {
  if (candidate.kind === undefined) {
    return [];
  }

  if (candidate.kind === ENTRY_KIND_STAY) {
    const candidateRange = resolveStayRange(trip, candidate, requireExplicitCandidateDate);
    if (!candidateRange) {
      return [];
    }
    const clashes: TimelineGap[] = [];
    for (const booked of bookedEntries) {
      if (booked.kind !== ENTRY_KIND_STAY || booked.id === candidateId) {
        continue;
      }
      const bookedRange = resolveStayRange(trip, booked, false);
      if (!bookedRange || !rangesOverlap(candidateRange, bookedRange)) {
        continue;
      }
      if (sameStayPlace(trip, candidate, booked)) {
        continue;
      }
      clashes.push(makeBookedClashGap(trip, candidate, candidateId, candidate.dayId, booked));
    }
    return clashes;
  }

  if (!isTravelOrActivity(candidate.kind)) {
    return [];
  }

  const candidateWindow = entryTimeWindow(trip, candidate, requireExplicitCandidateDate);
  if (!candidateWindow) {
    return [];
  }
  const clashes: TimelineGap[] = [];
  for (const booked of bookedEntries) {
    if (!isTravelOrActivity(booked.kind) || booked.id === candidateId) {
      continue;
    }
    const bookedWindow = entryTimeWindow(trip, booked, false);
    if (!bookedWindow || !timeWindowsOverlap(candidateWindow, bookedWindow)) {
      continue;
    }
    clashes.push(makeBookedClashGap(trip, candidate, candidateId, candidate.dayId, booked));
  }
  return clashes;
}

// Checks an unsaved draft against booked stays and booked travel/activity entries.
export function checkDraftClashes(trip: Trip, draft: Partial<Entry>): TimelineGap[] {
  if (draft.kind === undefined) {
    return [];
  }
  const bucketIds = bucketDayIds(trip);
  const bookedEntries = usableEntries(trip, bucketIds).filter(
    (entry) => entry.booked === true && entry.kind !== ENTRY_KIND_GROUP,
  );
  return bookedClashesFor(trip, draft, draft.id, bookedEntries, false);
}

function pushDayGap(gaps: TimelineGap[], gap: TimelineGap, dayId: string | undefined): void {
  if (dayId !== undefined) {
    gap.dayId = dayId;
  }
  gaps.push(gap);
}

function collectDayLocations(
  trip: Trip,
  days: readonly Day[],
  usable: readonly Entry[],
): Map<string, DayLocation[]> {
  const stopsByDay = new Map<string, DayLocation[]>();
  for (const day of days) {
    stopsByDay.set(day.id, []);
  }
  for (const entry of usable) {
    if (entry.isIdea === true || entry.dayId === undefined) {
      continue;
    }
    if (entry.kind !== ENTRY_KIND_STAY && !STOP_KINDS.has(entry.kind)) {
      continue;
    }
    const list = stopsByDay.get(entry.dayId);
    if (!list) {
      continue;
    }
    const point = locateEntry(trip, entry);
    if (!point) {
      continue;
    }
    list.push({ entry, point });
  }
  return stopsByDay;
}

function missingLegGap(from: DayLocation, to: DayLocation, dayId: string): TimelineGap {
  const km = distanceKm(from.point, to.point);
  return {
    id: `missing-leg:${from.entry.id}:${to.entry.id}`,
    kind: "missing-leg",
    severity: "warn",
    dayId,
    fromEntryId: from.entry.id,
    toEntryId: to.entry.id,
    fromLabel: from.point.label,
    toLabel: to.point.label,
    distanceKm: km,
    message: `No transport between ${from.point.label} and ${to.point.label} (${formatDistance(km)})`,
    actionLabel: "Add leg",
  };
}

// Builds non-blocking timeline warnings: accommodation, bookings, transport, times and empty days.
export function timelineGaps(trip: Trip): TimelineGap[] {
  const gaps: TimelineGap[] = [];
  const days = scheduledDays(trip);
  const bucketIds = bucketDayIds(trip);
  const usable = usableEntries(trip, bucketIds);
  const bookedEntries = usable.filter(
    (entry) =>
      entry.booked === true && entry.kind !== ENTRY_KIND_GROUP && entry.kind !== ENTRY_KIND_NOTE,
  );

  // Report clashes between scheduled or explicitly dated idea entries and booked items.
  const seenClashes = new Set<string>();
  for (const candidate of usable) {
    if (candidate.kind === ENTRY_KIND_GROUP || candidate.kind === ENTRY_KIND_NOTE) {
      continue;
    }
    const requireExplicitDate = candidate.isIdea === true;
    const clashes = bookedClashesFor(
      trip,
      candidate,
      candidate.id,
      bookedEntries,
      requireExplicitDate,
    );
    for (const clash of clashes) {
      if (seenClashes.has(clash.id)) {
        continue;
      }
      seenClashes.add(clash.id);
      gaps.push(clash);
    }
  }

  const stays = usable.filter((entry) => entry.kind === ENTRY_KIND_STAY && entry.isIdea !== true);
  const legs = usable.filter((entry) => entry.kind === ENTRY_KIND_LEG && entry.isIdea !== true);

  // Warn when a scheduled non-transit day before the final day has no stay covering that night.
  // Skip completely empty days until either the day has activity or stay planning has begun.
  const hasAnyStay = stays.length > 0;
  for (let index = 0; index < days.length - 1; index += 1) {
    const day = days[index];
    if (isTransitDay(trip, day)) {
      continue;
    }
    const dayHasPlan = usable.some(
      (entry) =>
        entry.dayId === day.id &&
        entry.isIdea !== true &&
        (entry.kind === ENTRY_KIND_STAY ||
          entry.kind === ENTRY_KIND_LEG ||
          STOP_KINDS.has(entry.kind)),
    );
    if (!dayHasPlan && !hasAnyStay) {
      continue;
    }
    const date = dayDate(trip, day.id);
    const covered = stays.some((stay) => {
      if (stay.dayId === day.id) {
        return true;
      }
      if (date === "") {
        return false;
      }
      const range = resolveStayRange(trip, stay, false);
      if (!range) {
        return false;
      }
      return range.start <= date && date <= range.end;
    });
    if (!covered) {
      gaps.push({
        id: `missing-stay:${day.id}`,
        kind: "missing-stay",
        severity: "warn",
        dayId: day.id,
        message: "No accommodation planned",
        actionLabel: "Add stay",
      });
    }
  }

  // Inform about unbooked stays.
  for (const stay of stays) {
    if (stay.booked === true) {
      continue;
    }
    pushDayGap(
      gaps,
      {
        id: `unbooked-stay:${stay.id}`,
        kind: "unbooked-stay",
        severity: "info",
        fromEntryId: stay.id,
        fromLabel: stay.title,
        message: "Stay not booked yet",
        actionLabel: "Mark booked",
      },
      stay.dayId,
    );
  }

  // Inform about unbooked public-transit legs.
  for (const leg of legs) {
    const mode = leg.mode;
    if (mode === undefined || !TRANSIT_MODES.has(mode) || leg.booked === true) {
      continue;
    }
    pushDayGap(
      gaps,
      {
        id: `unbooked-leg:${leg.id}`,
        kind: "unbooked-leg",
        severity: "info",
        fromEntryId: leg.id,
        fromLabel: leg.title,
        message: `${modeLabel(mode)} not booked yet`,
        actionLabel: "Mark booked",
      },
      leg.dayId,
    );
  }

  // Warn when far-apart stops have no active leg bridging their places or nearby stations.
  const stopsByDay = collectDayLocations(trip, days, usable);
  const locatedLegs = legs.map((leg) => ({
    leg,
    from: locateEntry(trip, { placeId: leg.placeId }),
    to: locateEntry(trip, { placeId: leg.toPlaceId }),
  }));
  const hasBridgingLeg = (
    from: DayLocation,
    to: DayLocation,
    fromDayId: string,
    toDayId: string,
  ): boolean =>
    locatedLegs.some(({ leg, from: legFrom, to: legTo }) => {
      if (leg.placeId === from.point.placeId && leg.toPlaceId === to.point.placeId) {
        return true;
      }
      // Accept an inter-city leg whose station endpoints sit within the same cities as the stops.
      if (
        legFrom !== undefined &&
        legTo !== undefined &&
        distanceKm(legFrom, from.point) <= INTERCITY_STATION_RADIUS_KM &&
        distanceKm(legTo, to.point) <= INTERCITY_STATION_RADIUS_KM
      ) {
        return true;
      }
      // Accept an explicit transit leg scheduled on either transition day that departs near `from` or arrives near `to`.
      const isTransit = leg.mode !== undefined && TRANSIT_MODES.has(leg.mode);
      const onTransitionDay = leg.dayId === fromDayId || leg.dayId === toDayId;
      if (!isTransit || !onTransitionDay) {
        return false;
      }
      const nearFrom =
        legFrom !== undefined && distanceKm(legFrom, from.point) <= INTERCITY_STATION_RADIUS_KM;
      const nearTo =
        legTo !== undefined && distanceKm(legTo, to.point) <= INTERCITY_STATION_RADIUS_KM;
      return nearFrom && (legTo === undefined || nearTo);
    });

  for (const day of days) {
    const locations = stopsByDay.get(day.id) ?? [];
    for (let index = 1; index < locations.length; index += 1) {
      const from = locations[index - 1];
      const to = locations[index];
      const km = distanceKm(from.point, to.point);
      if (km <= MISSING_LEG_KM) {
        continue;
      }
      if (hasBridgingLeg(from, to, day.id, day.id)) {
        continue;
      }
      gaps.push(missingLegGap(from, to, day.id));
    }
  }

  for (let index = 0; index < days.length - 1; index += 1) {
    const currentLocations = stopsByDay.get(days[index].id) ?? [];
    const nextLocations = stopsByDay.get(days[index + 1].id) ?? [];
    if (currentLocations.length === 0 || nextLocations.length === 0) {
      continue;
    }
    const from = currentLocations[currentLocations.length - 1];
    const to = nextLocations[0];
    const km = distanceKm(from.point, to.point);
    if (km <= MISSING_LEG_KM) {
      continue;
    }
    if (hasBridgingLeg(from, to, days[index].id, days[index + 1].id)) {
      continue;
    }
    gaps.push(missingLegGap(from, to, days[index + 1].id));
  }

  // Warn when timed activities on the same day overlap.
  for (const day of days) {
    interface TimedEntry {
      entry: Entry;
      startMin: number;
      endMin: number;
    }
    const timed: TimedEntry[] = [];
    for (const entry of usable) {
      if (entry.dayId !== day.id || entry.isIdea === true || entry.kind === ENTRY_KIND_GROUP) {
        continue;
      }
      const startMin = parseTimeMinutes(entry.time);
      if (startMin === undefined) {
        continue;
      }
      timed.push({
        entry,
        startMin,
        endMin: entryEndMinutes(entry, startMin),
      });
    }
    timed.sort((left, right) => left.startMin - right.startMin);
    let previous: TimedEntry | undefined;
    for (const current of timed) {
      if (previous !== undefined && previous.endMin > current.startMin) {
        gaps.push({
          id: `time-overlap:${day.id}:${previous.entry.id}:${current.entry.id}`,
          kind: "time-overlap",
          severity: "warn",
          dayId: day.id,
          fromEntryId: previous.entry.id,
          toEntryId: current.entry.id,
          fromLabel: previous.entry.title,
          toLabel: current.entry.title,
          message: `Overlaps with ${previous.entry.title}`,
          actionLabel: "Adjust time",
        });
      }
      if (previous === undefined || current.endMin > previous.endMin) {
        previous = current;
      }
    }
  }

  // Inform about undecided choice groups that have 2+ non-idea options and no valid activeOptionId.
  for (const group of usable) {
    if (group.kind !== ENTRY_KIND_GROUP) {
      continue;
    }
    const options = trip.entries.filter(
      (entry) => entry.parentId === group.id && entry.isIdea !== true,
    );
    if (options.length < 2) {
      continue;
    }
    const hasValidActive =
      group.activeOptionId !== undefined &&
      options.some((option) => option.id === group.activeOptionId);
    if (hasValidActive) {
      continue;
    }
    const groupLabel = group.title.trim() || "choice group";
    pushDayGap(
      gaps,
      {
        id: `undecided-choice:${group.id}`,
        kind: "undecided-choice",
        severity: "info",
        fromEntryId: group.id,
        fromLabel: group.title,
        message: `Pick 1 of ${options.length} options in "${groupLabel}"`,
        actionLabel: "Pick option",
      },
      group.dayId,
    );
  }

  // Inform about scheduled days with no planned stops, stays or legs.
  for (const day of days) {
    const hasPlan = usable.some(
      (entry) =>
        entry.dayId === day.id &&
        entry.isIdea !== true &&
        (entry.kind === ENTRY_KIND_STAY ||
          entry.kind === ENTRY_KIND_LEG ||
          STOP_KINDS.has(entry.kind)),
    );
    if (hasPlan) {
      continue;
    }
    gaps.push({
      id: `empty-day:${day.id}`,
      kind: "empty-day",
      severity: "info",
      dayId: day.id,
      message: "Nothing planned yet",
      actionLabel: "Add stop",
    });
  }

  // Inform about places referenced on scheduled days that still lack map coordinates.
  for (const day of days) {
    const unlocated = findUnlocatedTripPlaces(trip, { dayId: day.id });
    if (unlocated.length === 0) {
      continue;
    }
    const hint =
      unlocated.length > 1
        ? (() => {
            const shown = unlocated.slice(0, 2).map((item) => item.name);
            const remaining = unlocated.length - shown.length;
            return remaining > 0 ? `${shown.join(", ")} +${remaining}` : shown.join(", ");
          })()
        : undefined;
    gaps.push({
      id: `unlocated-place:${day.id}`,
      kind: "unlocated-place",
      severity: "info",
      dayId: day.id,
      ...(unlocated.length === 1 ? { fromLabel: unlocated[0].name } : {}),
      ...(hint !== undefined ? { hint } : {}),
      message:
        unlocated.length === 1
          ? `${unlocated[0].name} not on map`
          : `${unlocated.length} places not on map`,
      actionLabel: "Locate on map",
    });
  }

  return gaps;
}
