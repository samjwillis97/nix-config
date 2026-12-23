// Pure route-branch action builder shared by the browser UI and MCP server.
// This module has no DOM, React or browser-only dependencies.

import { dayDate } from "./model.ts";
import { isTransitDay } from "./dayLabels.ts";
import type {
  BranchMode,
  RouteBranchPreview,
  RouteBranchStop,
} from "./detour.ts";
import type { Action, Day, Entry, Id, Kind, Place, Trip } from "./types.ts";

const MODE_REPLACE_START: BranchMode = "replace-start";
const ENTRY_KIND_STAY: Kind = "stay";
const STAY_TITLE_PREFIX = "Stay in ";
const MIN_BRANCH_NIGHTS = 1;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TRANSIT_DESTINATION_ARROW = "→";
const BRANCH_START_NOTE_PREFIX = "Branch starts at ";
const BRANCH_START_NOTE_SUFFIX = ".";
const NOTE_SEPARATOR = " · ";
const MAX_ID_ALLOCATION_ATTEMPTS = 100;

export interface RouteBranchApplyInput {
  mode: BranchMode;
  stops: readonly RouteBranchStop[];
  fromDayId?: string;
  rejoinDayId?: string;
}

interface PlannedStop {
  stopName: string;
  place: Place;
  days: Day[];
}

function usedIds(trip: Trip): Set<Id> {
  const ids = new Set<Id>([trip.id]);
  for (const day of trip.days) {
    ids.add(day.id);
  }
  for (const entry of trip.entries) {
    ids.add(entry.id);
  }
  for (const place of trip.places) {
    ids.add(place.id);
  }
  return ids;
}

// Allocates a fresh UUID-like ID that is not present in the trip or this batch.
function allocateFreshId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") {
    throw new Error(
      "crypto.randomUUID is required to allocate route branch IDs",
    );
  }
  for (let attempt = 0; attempt < MAX_ID_ALLOCATION_ATTEMPTS; attempt += 1) {
    const id = cryptoApi.randomUUID();
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a fresh route branch ID");
}

function branchStopNights(stop: RouteBranchStop): number {
  if (!Number.isFinite(stop.nights)) {
    return MIN_BRANCH_NIGHTS;
  }
  return Math.max(MIN_BRANCH_NIGHTS, Math.round(stop.nights));
}

function routeBranchTransitTitle(
  title: string,
  stopName: string,
): string | undefined {
  const arrowIndex = title.lastIndexOf(TRANSIT_DESTINATION_ARROW);
  if (arrowIndex === -1) {
    return undefined;
  }
  const prefix = title.slice(0, arrowIndex).trimEnd();
  if (prefix === "") {
    return undefined;
  }
  const nextTitle = `${prefix} ${TRANSIT_DESTINATION_ARROW} ${stopName}`;
  return nextTitle === title ? undefined : nextTitle;
}

function routeBranchStartNote(day: Day, stopName: string): string {
  const note = (day.note ?? "").trim();
  const addition = `${BRANCH_START_NOTE_PREFIX}${stopName}${BRANCH_START_NOTE_SUFFIX}`;
  return note === "" ? addition : `${note}${NOTE_SEPARATOR}${addition}`;
}

function offsetIsoDate(date: string, days: number): string {
  const match = ISO_DATE_PATTERN.exec(date);
  if (!match) {
    return "";
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const value = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(value.getTime())) {
    return "";
  }
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// Resolves a day's date from a trip where new days have no explicit date yet,
// borrowing from the nearest dated neighbour when the trip has no start date.
function insertedRouteBranchDate(
  trip: Trip,
  finalDays: readonly Day[],
  dayId: string,
): string {
  const direct = dayDate({ ...trip, days: [...finalDays] }, dayId);
  if (direct !== "") {
    return direct;
  }
  const index = finalDays.findIndex((day) => day.id === dayId);
  if (index === -1) {
    return "";
  }
  for (let offset = 1; index - offset >= 0; offset += 1) {
    const previous = finalDays[index - offset];
    if (previous?.date === undefined) {
      continue;
    }
    const date = offsetIsoDate(previous.date, offset);
    if (date !== "") {
      return date;
    }
  }
  for (let offset = 1; index + offset < finalDays.length; offset += 1) {
    const next = finalDays[index + offset];
    if (next?.date === undefined) {
      continue;
    }
    const date = offsetIsoDate(next.date, -offset);
    if (date !== "") {
      return date;
    }
  }
  return "";
}

// Picks the surviving day before which new route branch days are inserted.
function routeBranchBeforeDayId(
  preview: RouteBranchPreview,
  remainingDays: readonly Day[],
): string | undefined {
  if (preview.mode === MODE_REPLACE_START) {
    return preview.rejoinDayId;
  }
  if (preview.fromDayId === undefined) {
    return preview.rejoinDayId;
  }
  const fromIndex = remainingDays.findIndex(
    (day) => day.id === preview.fromDayId,
  );
  if (fromIndex === -1) {
    return preview.rejoinDayId;
  }
  const nextDay = remainingDays[fromIndex + 1];
  return nextDay?.id;
}

// Builds the atomic action batch that swaps preview.removedDayIds for branch
// stop days and their stays in the correct position for the branch mode.
export function buildRouteBranchActions(
  trip: Trip,
  preview: RouteBranchPreview,
  input: RouteBranchApplyInput,
): Action[] {
  const actions: Action[] = [];
  const removedIds = new Set(preview.removedDayIds);
  const removedDays = trip.days.filter(
    (day) => removedIds.has(day.id) && !isTransitDay(trip, day),
  );
  const removedDayIds = new Set(removedDays.map((day) => day.id));

  // Delete entries on removed days first so day deletion leaves no dangling refs.
  for (const entry of trip.entries) {
    if (entry.dayId !== undefined && removedDayIds.has(entry.dayId)) {
      actions.push({ op: "entry.delete", id: entry.id });
    }
  }
  for (const day of removedDays) {
    actions.push({ op: "day.delete", id: day.id });
  }

  const remainingDays = trip.days.filter((day) => !removedDayIds.has(day.id));
  const beforeDayId = routeBranchBeforeDayId(preview, remainingDays);
  const firstStopName =
    input.stops.map((stop) => stop.name.trim()).find((name) => name !== "") ??
    "";

  // Keep a leading transit day accurate when the branch replaces the trip start.
  if (preview.mode === MODE_REPLACE_START && firstStopName !== "") {
    const rejoinIndex =
      beforeDayId === undefined
        ? -1
        : remainingDays.findIndex((day) => day.id === beforeDayId);
    const leadingDays =
      rejoinIndex === -1 ? [] : remainingDays.slice(0, rejoinIndex);
    for (const day of leadingDays) {
      if (!isTransitDay(trip, day)) {
        continue;
      }
      const nextTitle = routeBranchTransitTitle(day.title, firstStopName);
      if (nextTitle !== undefined) {
        actions.push({
          op: "day.edit",
          id: day.id,
          fields: { title: nextTitle },
        });
        continue;
      }
      actions.push({
        op: "day.edit",
        id: day.id,
        fields: { note: routeBranchStartNote(day, firstStopName) },
      });
    }
  }

  const forbidden = usedIds(trip);
  const plannedStops: PlannedStop[] = [];
  const allNewDays: Day[] = [];
  for (const stop of input.stops) {
    const stopName = stop.name.trim();
    if (stopName === "") {
      continue;
    }
    const place: Place = {
      id: allocateFreshId(forbidden),
      name: stopName,
      lat: stop.lat,
      lon: stop.lon,
    };
    const nights = branchStopNights(stop);
    const days: Day[] = [];
    for (let nightIndex = 0; nightIndex < nights; nightIndex += 1) {
      days.push({
        id: allocateFreshId(forbidden),
        title: stopName,
      });
    }
    plannedStops.push({ stopName, place, days });
    allNewDays.push(...days);
  }

  const insertionIndex =
    beforeDayId === undefined
      ? remainingDays.length
      : remainingDays.findIndex((day) => day.id === beforeDayId);
  const safeInsertionIndex =
    insertionIndex === -1 ? remainingDays.length : insertionIndex;
  const finalDays = [
    ...remainingDays.slice(0, safeInsertionIndex),
    ...allNewDays,
    ...remainingDays.slice(safeInsertionIndex),
  ];

  for (const stop of plannedStops) {
    const dates = stop.days.map((day) =>
      insertedRouteBranchDate(trip, finalDays, day.id),
    );
    for (let index = 0; index < stop.days.length; index += 1) {
      const date = dates[index] ?? "";
      const day = stop.days[index];
      if (day !== undefined && date !== "" && day.date === undefined) {
        day.date = date;
      }
    }
    actions.push({ op: "place.add", place: stop.place });
    for (const day of stop.days) {
      const dayAction: Action =
        beforeDayId !== undefined
          ? { op: "day.add", day, beforeId: beforeDayId }
          : { op: "day.add", day };
      actions.push(dayAction);
    }
    const firstDay = stop.days[0];
    if (firstDay === undefined) {
      continue;
    }
    const stayTitle = `${STAY_TITLE_PREFIX}${stop.stopName}`;
    const firstDate = dates[0] ?? "";
    const lastDate = dates[dates.length - 1] ?? "";
    if (firstDate !== "" && lastDate !== "") {
      const datedStay: Entry = {
        id: allocateFreshId(forbidden),
        kind: ENTRY_KIND_STAY,
        title: stayTitle,
        dayId: firstDay.id,
        placeId: stop.place.id,
        date: firstDate,
        endDate: lastDate,
      };
      actions.push({ op: "entry.add", entry: datedStay });
      continue;
    }
    // Undated trips cannot express a stay range, so cover each night in place.
    for (const day of stop.days) {
      const undatedStay: Entry = {
        id: allocateFreshId(forbidden),
        kind: ENTRY_KIND_STAY,
        title: stayTitle,
        dayId: day.id,
        placeId: stop.place.id,
      };
      actions.push({ op: "entry.add", entry: undatedStay });
    }
  }

  return actions;
}
