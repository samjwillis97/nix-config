import { dayDate } from "../model.ts";
import { checkDraftClashes, timelineGaps } from "../gaps.ts";
import type { SmartParseResult } from "../smartTime.ts";
import type { Entry, Id, Trip } from "../types.ts";
import { findDay, findEntry, findPlace, parseZoneTarget } from "./helpers.ts";
import {
  CAPTURE_SOURCE_PREFIX,
  CLASH_BADGE_FALLBACK,
  CLASH_BADGE_PREFIX,
  DAY_IDEAS_ZONE_PREFIX,
  DISPLAYED_GAP_KINDS,
  GAP_ACTION_ADD_LEG,
  GAP_ACTION_ADD_STAY,
  GAP_ACTION_LOCATE_PLACES,
  GAP_ACTION_MARK_BOOKED,
  GAP_FILTER_ALL,
  GAP_FILTER_GAPS,
  GAP_FILTER_UNBOOKED,
  GAP_KIND_ACTIONS,
  GAP_KIND_HINTS,
  GAP_KIND_LABELS,
  GAP_KIND_UNLOCATED_PLACE,
  GAP_SUMMARY_SEPARATOR,
  NOTE_KIND,
  REAL_GAP_KINDS,
  VISIT_KIND,
  type CaptureDraft,
  type GapFilterValue,
  type GapQuickAction,
} from "./types.ts";

// Normalized, UI-safe shapes for the pure gap/clash helpers in gaps.ts.
export type NormalizedGap = {
  kind: string;
  dayId: Id;
  entryId: Id;
  entryIds: Id[];
  message: string;
  hint: string;
  action: GapQuickAction | "";
};

export type NormalizedClash = {
  label: string;
  hint: string;
  entryId: Id;
};

const GAP_LIST_KEYS = ["gaps", "items", "results"] as const;
const CLASH_LIST_KEYS = ["clashes", "conflicts", "items", "results"] as const;
const GAP_MESSAGE_KEYS = ["message", "label", "summary", "title", "description", "text"] as const;
const GAP_HINT_KEYS = ["hint", "detail", "details", "suggestion", "resolution"] as const;
const CLASH_MESSAGE_KEYS = ["message", "label", "summary", "text", "title"] as const;
const CLASH_BOOKED_KEYS = [
  "bookedTitle",
  "conflictTitle",
  "otherTitle",
  "withTitle",
  "entryTitle",
] as const;
const CLASH_NESTED_KEYS = ["booked", "conflict", "other", "entry", "with"] as const;
const GAP_DAY_KEYS = ["dayId", "targetDayId"] as const;
const GAP_ENTRY_KEYS = [
  "fromEntryId",
  "toEntryId",
  "entryId",
  "targetEntryId",
  "bookingEntryId",
  "conflictEntryId",
] as const;
const GAP_ENTRY_NESTED_KEYS = ["entry", "targetEntry", "conflictEntry"] as const;
const GAP_KIND_KEYS = ["kind", "type", "code", "gapKind"] as const;
const GAP_ACTION_KEYS = ["action", "quickAction", "resolutionAction"] as const;
const EMPTY_GAP_FALLBACK_MESSAGE = "Timeline gap";

type ReadTimelineGaps = (trip: Trip, dayId: Id) => unknown;
type ReadDraftClashes = (trip: Trip, candidate: unknown, dayId?: Id) => unknown;
const readTimelineGaps = timelineGaps as unknown as ReadTimelineGaps;
const readDraftClashes = checkDraftClashes as unknown as ReadDraftClashes;

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function textField(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return "";
}

function rawId(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  const nested = recordOf(value);
  return nested === null ? "" : textField(nested, ["id"]);
}

function nestedTitle(record: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
    const nested = recordOf(value);
    if (nested !== null) {
      const title = textField(nested, ["title", "name", "label"]);
      if (title !== "") {
        return title;
      }
    }
  }
  return "";
}

function rawItems(raw: unknown, listKeys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw instanceof Map) {
    return Array.from(raw.values()).flatMap((value) => rawItems(value, listKeys));
  }
  const record = recordOf(raw);
  if (record === null) {
    return raw === undefined || raw === null ? [] : [raw];
  }
  for (const key of listKeys) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      return nested;
    }
    if (nested instanceof Map) {
      return Array.from(nested.values()).flatMap((value) => rawItems(value, listKeys));
    }
  }
  return "kind" in record || "type" in record ? [record] : [];
}

function normalizedGapKind(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
}

function collectGapEntryIds(record: Record<string, unknown>, primaryEntryId: string): Id[] {
  const ids: Id[] = [];
  const add = (value: string) => {
    if (value !== "" && !ids.includes(value)) {
      ids.push(value);
    }
  };
  add(primaryEntryId);
  for (const key of GAP_ENTRY_KEYS) {
    add(textField(record, [key]));
  }
  add(rawId(record.entry));
  for (const key of GAP_ENTRY_NESTED_KEYS) {
    add(rawId(record[key]));
  }
  return ids;
}

function normalizedGapRecord(record: Record<string, unknown>): NormalizedGap {
  const kind = normalizedGapKind(textField(record, GAP_KIND_KEYS));
  const message =
    textField(record, GAP_MESSAGE_KEYS) || GAP_KIND_LABELS[kind] || EMPTY_GAP_FALLBACK_MESSAGE;
  const hint = textField(record, GAP_HINT_KEYS) || GAP_KIND_HINTS[kind] || "";
  const dayId = textField(record, GAP_DAY_KEYS) || rawId(record.day);
  let entryId = textField(record, GAP_ENTRY_KEYS) || rawId(record.entry);
  if (entryId === "") {
    for (const key of GAP_ENTRY_NESTED_KEYS) {
      entryId = rawId(record[key]);
      if (entryId !== "") {
        break;
      }
    }
  }
  const entryIds = collectGapEntryIds(record, entryId);
  const explicitAction = normalizedGapKind(textField(record, GAP_ACTION_KEYS));
  const action: GapQuickAction | "" =
    explicitAction === GAP_ACTION_ADD_STAY ||
    explicitAction === GAP_ACTION_ADD_LEG ||
    explicitAction === GAP_ACTION_MARK_BOOKED ||
    explicitAction === GAP_ACTION_LOCATE_PLACES
      ? explicitAction
      : (GAP_KIND_ACTIONS[kind] ?? "");
  return { kind, dayId, entryId, entryIds, message, hint, action };
}

function normalizeGaps(raw: unknown): NormalizedGap[] {
  const gaps: NormalizedGap[] = [];
  for (const item of rawItems(raw, GAP_LIST_KEYS)) {
    if (typeof item === "string") {
      const message = item.trim();
      if (message !== "") {
        gaps.push({
          kind: "",
          dayId: "",
          entryId: "",
          entryIds: [],
          message,
          hint: "",
          action: "",
        });
      }
      continue;
    }
    const record = recordOf(item);
    if (record !== null) {
      gaps.push(normalizedGapRecord(record));
    }
  }
  return gaps;
}

export function allGapsForDay(trip: Trip, dayId: Id): NormalizedGap[] {
  const raw = readTimelineGaps(trip, dayId);
  const gaps = normalizeGaps(raw).map((gap) => {
    if (gap.dayId !== "" || gap.entryId === "") {
      return gap;
    }
    const entry = findEntry(trip, gap.entryId);
    return entry?.dayId === undefined ? gap : { ...gap, dayId: entry.dayId };
  });
  const anyDayIds = gaps.some((gap) => gap.dayId !== "");
  if (!anyDayIds) {
    return gaps;
  }
  return gaps.filter((gap) => gap.dayId === dayId);
}

export function gapsForDay(trip: Trip, dayId: Id): NormalizedGap[] {
  return allGapsForDay(trip, dayId).filter(
    (gap) => gap.kind === "" || DISPLAYED_GAP_KINDS.has(gap.kind),
  );
}

export function gapMatchesFilter(gap: NormalizedGap, filter: GapFilterValue): boolean {
  if (filter === GAP_FILTER_GAPS) {
    return REAL_GAP_KINDS.has(gap.kind);
  }
  if (filter === GAP_FILTER_UNBOOKED) {
    return isUnbookedKind(gap.kind);
  }
  return true;
}

export function gapFilterInfoForDay(
  trip: Trip,
  dayId: Id,
  filter: GapFilterValue,
): { matches: boolean; entryIds: Set<Id> } {
  if (filter === GAP_FILTER_ALL) {
    return { matches: true, entryIds: new Set<Id>() };
  }
  const matching = allGapsForDay(trip, dayId).filter((gap) => gapMatchesFilter(gap, filter));
  const entryIds = new Set<Id>();
  for (const gap of matching) {
    if (gap.entryId !== "") {
      entryIds.add(gap.entryId);
    }
    for (const entryId of gap.entryIds) {
      entryIds.add(entryId);
    }
  }
  return { matches: matching.length > 0, entryIds };
}

function normalizedClashLabel(explicit: string, bookedTitle: string): string {
  if (explicit === "") {
    return bookedTitle !== "" ? `${CLASH_BADGE_PREFIX}${bookedTitle}` : CLASH_BADGE_FALLBACK;
  }
  if (explicit.toLowerCase().startsWith("clash")) {
    return explicit;
  }
  if (bookedTitle !== "") {
    return `${CLASH_BADGE_PREFIX}${bookedTitle}`;
  }
  if (explicit.toLowerCase().includes("booked")) {
    return explicit;
  }
  return `${CLASH_BADGE_PREFIX}${explicit}`;
}

function normalizedClashRecord(record: Record<string, unknown>): NormalizedClash {
  const explicit = textField(record, CLASH_MESSAGE_KEYS);
  const bookedTitle =
    textField(record, CLASH_BOOKED_KEYS) ||
    nestedTitle(record, CLASH_NESTED_KEYS) ||
    textField(record, CLASH_MESSAGE_KEYS);
  const hint =
    textField(record, ["hint", "detail", "details"]) || (explicit !== "" ? explicit : "");
  let entryId = textField(record, ["entryId", "targetEntryId", "conflictEntryId"]);
  if (entryId === "") {
    for (const key of CLASH_NESTED_KEYS) {
      entryId = rawId(record[key]);
      if (entryId !== "") {
        break;
      }
    }
  }
  return {
    label: normalizedClashLabel(explicit, bookedTitle),
    hint,
    entryId,
  };
}

function normalizeClashes(raw: unknown): NormalizedClash[] {
  const clashes: NormalizedClash[] = [];
  for (const item of rawItems(raw, CLASH_LIST_KEYS)) {
    if (typeof item === "string") {
      const label = item.trim();
      if (label !== "") {
        clashes.push({
          label: normalizedClashLabel(label, ""),
          hint: label,
          entryId: "",
        });
      }
      continue;
    }
    const record = recordOf(item);
    if (record !== null) {
      clashes.push(normalizedClashRecord(record));
    }
  }
  return clashes;
}

function draftHasClashInput(draft: CaptureDraft, smart: SmartParseResult): boolean {
  return (
    draft.text.trim() !== "" ||
    draft.placeId !== "" ||
    draft.pendingPlace !== null ||
    draft.time !== "" ||
    draft.softTime !== "" ||
    draft.durationMin !== null ||
    smart.time !== undefined ||
    smart.date !== undefined
  );
}

export function draftClashesFor(
  trip: Trip,
  zone: string,
  draft: CaptureDraft,
  smart: SmartParseResult,
): NormalizedClash[] {
  if (!draftHasClashInput(draft, smart)) {
    return [];
  }
  const target = parseZoneTarget(trip, zone);
  const dayId = target?.dayId;
  const targetDay = dayId !== undefined ? findDay(trip, dayId) : undefined;
  const placeName =
    draft.pendingPlace?.name ??
    findPlace(trip, draft.placeId !== "" ? draft.placeId : undefined)?.name ??
    "";
  const title = placeName !== "" ? placeName : draft.text.trim();
  const candidate = {
    ...draft,
    id: `${CAPTURE_SOURCE_PREFIX}${zone}`,
    title,
    kind: title === "" ? NOTE_KIND : VISIT_KIND,
    dayId: dayId ?? "",
    date: smart.date ?? (targetDay !== undefined ? dayDate(trip, targetDay.id) : ""),
    time: draft.time !== "" ? draft.time : (smart.time ?? ""),
    durationMin: draft.durationMin ?? smart.durationMin,
    isIdea: target?.isIdea === true || zone.startsWith(DAY_IDEAS_ZONE_PREFIX),
    parentId: target?.parentId,
  };
  return normalizeClashes(readDraftClashes(trip, candidate, dayId));
}

export function entryClashesFor(trip: Trip, entry: Entry): NormalizedClash[] {
  if (entry.isIdea !== true) {
    return [];
  }
  const day = entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
  const candidate = {
    ...entry,
    text: entry.title,
    date: entry.date ?? (day !== undefined ? dayDate(trip, day.id) : ""),
  };
  return normalizeClashes(readDraftClashes(trip, candidate, entry.dayId));
}

export function isUnbookedKind(kind: string): boolean {
  return kind === "unbooked-stay" || kind === "unbooked-leg";
}

export function isUnlocatedKind(kind: string): boolean {
  return kind === GAP_KIND_UNLOCATED_PLACE;
}

const UNLOCATED_COUNT_PATTERN = /^(\d+)\s+places?\s+not\s+on\s+map$/i;

function unlocatedCountFromGap(gap: NormalizedGap): number {
  const match = UNLOCATED_COUNT_PATTERN.exec(gap.message.trim());
  if (match !== null) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 1;
}

export function gapSummary(gaps: NormalizedGap[]): string {
  if (gaps.length === 0) {
    return "";
  }
  const realGaps = gaps.filter((gap) => !isUnbookedKind(gap.kind) && !isUnlocatedKind(gap.kind));
  const unbooked = gaps.filter((gap) => isUnbookedKind(gap.kind));
  const unlocated = gaps.filter((gap) => isUnlocatedKind(gap.kind));
  const parts: string[] = [];
  if (realGaps.length > 0) {
    parts.push(realGaps.length === 1 ? "1 gap" : `${realGaps.length} gaps`);
  }
  if (unbooked.length > 0) {
    parts.push(`${unbooked.length} unbooked`);
  }
  if (unlocated.length > 0) {
    const total = unlocated.reduce((sum, gap) => sum + unlocatedCountFromGap(gap), 0);
    if (realGaps.length === 0 && unbooked.length === 0) {
      return total === 1 && unlocated.length === 1 ? unlocated[0].message : `${total} not on map`;
    }
    parts.push(`${total} not on map`);
  }
  const lead = realGaps[0] ?? unbooked[0];
  return lead !== undefined
    ? `${parts.join(GAP_SUMMARY_SEPARATOR)}${GAP_SUMMARY_SEPARATOR}${lead.message}`
    : parts.join(GAP_SUMMARY_SEPARATOR);
}

export function unbookedEntryIdForDay(trip: Trip, dayId: Id): Id {
  const candidate = trip.entries.find(
    (entry) =>
      entry.dayId === dayId &&
      entry.isIdea !== true &&
      entry.booked !== true &&
      (entry.kind === "stay" || entry.kind === "leg"),
  );
  return candidate?.id ?? "";
}
