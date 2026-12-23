import {
  dayDate,
  formatCost,
  parseCostMinor,
  resolveEntryCost,
} from "../model.ts";
import { formatMoney } from "../fx.ts";
import {
  mergeSearchResults,
  searchLocalPlaces,
} from "../photon.ts";
import type { FoundPlace } from "../photon.ts";
import {
  detectAtQuery,
  normalizeSoftTime,
  recognizeSuggestions,
} from "../recognize.ts";
import type { AtQuery, Suggestion } from "../recognize.ts";
import { parseInlineCost, parseSmartInput } from "../smartTime.ts";
import type { SmartParseResult, SmartToken } from "../smartTime.ts";
import { timelineGaps, checkDraftClashes } from "../gaps.ts";
import type { DayDisplayLabel } from "../dayLabels.ts";
import type { FlightDurationInfo } from "../timezones.ts";
import type {
  Action,
  Day,
  Entry,
  Id,
  Kind,
  Place,
  Trip,
} from "../types.ts";
import {
  AFTER_ZONE_PREFIX,
  AT_QUERY_CLAUSE_BREAK_PATTERN,
  BUCKET_KIND,
  CAPTURE_SOURCE_PREFIX,
  CLASH_BADGE_FALLBACK,
  CLASH_BADGE_PREFIX,
  COORD_DECIMALS,
  DATE_PATTERN,
  DAY_IDEAS_ZONE_PREFIX,
  DEFAULT_DAY_TITLE,
  DISPLAYED_GAP_KINDS,
  ENTRY_SOURCE_PREFIX,
  GAP_ACTION_ADD_LEG,
  GAP_ACTION_ADD_STAY,
  GAP_ACTION_MARK_BOOKED,
  GAP_FILTER_ALL,
  GAP_FILTER_GAPS,
  GAP_FILTER_UNBOOKED,
  GAP_KIND_ACTIONS,
  GAP_KIND_HINTS,
  GAP_KIND_LABELS,
  GAP_SUMMARY_SEPARATOR,
  GROUP_KIND,
  INBOX_ZONE,
  INLINE_CHIP_SEPARATOR,
  INLINE_DATE_RANGE_SEPARATOR,
  KIND_EMOJI,
  LEG_TIMING_INVALID_LABEL,
  LEG_TIMING_SEPARATOR,
  LOCK_EMOJI,
  MAX_ID_ATTEMPTS,
  MINUTES_PER_HOUR,
  MODE_EMOJI,
  NOTE_KIND,
  NO_SLASH_INDEX,
  OPTION_ZONE_PREFIX,
  REAL_GAP_KINDS,
  RemoteStateSchema,
  SHORT_DATE_FORMAT,
  VISIT_KIND,
  WARNING_EMOJI,
  emptyDraft,
  type AtState,
  type CaptureDraft,
  type GapFilterValue,
  type GapQuickAction,
  type LivingOutlineModel,
} from "./types.ts";

export function usedIds(trip: Trip): Set<Id> {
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

export function allocateId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      const id = cryptoApi.randomUUID();
      if (!forbidden.has(id)) {
        forbidden.add(id);
        return id;
      }
    }
  }
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a unique identifier");
}

export function formatShortDate(value: string): string {
  if (value === "") {
    return "";
  }
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return value;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return value;
  }
  return SHORT_DATE_FORMAT.format(date);
}

export function formatDuration(minutes: number): string {
  if (minutes <= 0) {
    return "";
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  if (hours > 0 && rest > 0) {
    return `${hours}h ${rest}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${rest}m`;
}

// Describes the structured value loaded from an inline smart token for its tooltip.
export function inlineSmartLoadedLabel(token: SmartToken): string {
  const parts: string[] = [];
  if (token.date !== undefined) {
    parts.push(token.date);
  }
  if (token.time !== undefined) {
    parts.push(
      token.endTime !== undefined
        ? `${token.time}${INLINE_DATE_RANGE_SEPARATOR}${token.endTime}`
        : token.time,
    );
  }
  if (token.durationMin !== undefined) {
    parts.push(`~${formatDuration(token.durationMin)}`);
  }
  return parts.length > 0 ? parts.join(INLINE_CHIP_SEPARATOR) : token.label;
}

export interface EditingLineChip {
  key: string;
  start: number;
  label: string;
  title: string;
  ambiguous: boolean;
}


export function formatCoords(lat: number, lon: number): string {
  const latLabel = `${Math.abs(lat).toFixed(COORD_DECIMALS)}°${lat >= 0 ? "N" : "S"}`;
  const lonLabel = `${Math.abs(lon).toFixed(COORD_DECIMALS)}°${lon >= 0 ? "E" : "W"}`;
  return `${latLabel}, ${lonLabel}`;
}

// Maps a pointer click in a rendered title line to its caret offset in the editable text.
export function caretOffsetAtPoint(clientX: number, clientY: number): number | null {
  if (typeof document === "undefined") {
    return null;
  }
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === "function") {
    const position = doc.caretPositionFromPoint(clientX, clientY);
    if (position !== null) {
      node = position.offsetNode;
      offset = position.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range !== null) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (node === null) {
    return null;
  }
  const root = node.parentElement?.closest(".wb-out__title-text") ?? null;
  if (root === null) {
    return null;
  }
  const range = doc.createRange();
  range.selectNodeContents(root);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

// Render an entry's cost pill with native amount, converted base, and FX status.
export function entryCostPillLabel(trip: Trip, entry: Entry): string {
  const resolved = resolveEntryCost(trip, entry);
  if (resolved.mode === "same") {
    return formatCost(trip, resolved.baseMinor ?? resolved.nativeMinor);
  }
  const native = formatMoney(resolved.nativeMinor, resolved.currency);
  if (resolved.mode === "missing" || resolved.baseMinor === null) {
    return `${native} ${WARNING_EMOJI} ${resolved.currency}`;
  }
  const converted = `${native} → ${formatCost(trip, resolved.baseMinor)}`;
  if (resolved.mode === "fixed") {
    return `${converted} ${LOCK_EMOJI}`;
  }
  return converted;
}

// Render a capture draft's cost in its native currency until it is saved.
export function draftCostLabel(trip: Trip, draft: CaptureDraft): string {
  if (draft.costMinor === null) {
    return "";
  }
  const currency =
    draft.costCurrency !== undefined && draft.costCurrency !== ""
      ? draft.costCurrency
      : trip.currency;
  if (currency === trip.currency) {
    return formatCost(trip, draft.costMinor);
  }
  return formatMoney(draft.costMinor, currency);
}

export function dayLabelFor(
  dayLabels: Map<string, DayDisplayLabel>,
  day: Day,
): DayDisplayLabel {
  const existing = dayLabels.get(day.id);
  if (existing !== undefined) {
    return existing;
  }
  const fallbackTitle = day.title.trim();
  const fallback = fallbackTitle !== "" ? fallbackTitle : DEFAULT_DAY_TITLE;
  return {
    dayId: day.id,
    kind: isBucketDay(day) ? "bucket" : "day",
    dayNumber: null,
    shortLabel: fallback,
    chipLabel: fallback,
  };
}

// Builds the inline duration/zone summary for a leg entry from its computed timing.
export function legTimingLabel(entry: Entry, timing: FlightDurationInfo): string {
  if (timing.invalidOrder) {
    return LEG_TIMING_INVALID_LABEL;
  }
  const parts: string[] = [timing.formatted];
  if (timing.dayShiftLabel !== "") {
    parts.push(timing.dayShiftLabel);
  }
  const showZones = entry.mode === "flight" || entry.zone !== entry.endZone;
  if (showZones) {
    parts.push(`${timing.departureZoneLabel} → ${timing.arrivalZoneLabel}`);
  }
  return parts.join(LEG_TIMING_SEPARATOR);
}

// Removes a "/" command token from a capture draft while keeping the rest of the text intact.
export function stripSlashToken(
  text: string,
  slash: { start: number; end: number },
): string {
  const before = text.slice(0, slash.start);
  const after = text.slice(slash.end);
  return `${before}${after}`.replace(/\s{2,}/g, " ").trim();
}

export function draftWithSlashRemoved(
  model: LivingOutlineModel,
  zone: string,
  slash: { start: number; end: number },
): LivingOutlineModel {
  const draft = draftOf(model, zone);
  const nextText = stripSlashToken(draft.text, slash);
  const nextDraft: CaptureDraft = {
    ...draft,
    text: nextText,
    cursor: nextText.length,
  };
  return setDraft(
    {
      ...model,
      slashIndex: NO_SLASH_INDEX,
      slashDismissed: false,
    },
    zone,
    nextDraft,
  );
}

export function draftOf(model: LivingOutlineModel, zone: string): CaptureDraft {
  return model.drafts[zone] ?? emptyDraft();
}

export function setDraft(
  model: LivingOutlineModel,
  zone: string,
  draft: CaptureDraft,
): LivingOutlineModel {
  return {
    ...model,
    drafts: {
      ...model.drafts,
      [zone]: draft,
    },
  };
}

export function removeDraft(
  model: LivingOutlineModel,
  zone: string,
): LivingOutlineModel {
  if (!(zone in model.drafts)) {
    return model;
  }
  const next = { ...model.drafts };
  delete next[zone];
  return { ...model, drafts: next };
}

export function findEntry(trip: Trip, id: string): Entry | undefined {
  return trip.entries.find((entry) => entry.id === id);
}

export function findDay(trip: Trip, id: string): Day | undefined {
  return trip.days.find((day) => day.id === id);
}

export function findPlace(trip: Trip, id: string | undefined): Place | undefined {
  if (id === undefined) {
    return undefined;
  }
  return trip.places.find((place) => place.id === id);
}

export function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_KIND;
}

export function siblingsOf(
  trip: Trip,
  dayId: Id | undefined,
  parentId: Id | undefined,
): Entry[] {
  return trip.entries.filter(
    (entry) =>
      (entry.dayId ?? undefined) === (dayId ?? undefined) &&
      (entry.parentId ?? undefined) === (parentId ?? undefined),
  );
}

export function childrenOf(trip: Trip, parentId: Id): Entry[] {
  return trip.entries.filter((entry) => entry.parentId === parentId);
}

export function descendantEntriesOf(trip: Trip, parentId: Id): Entry[] {
  const descendants: Entry[] = [];
  const pendingParents: Id[] = [parentId];
  while (pendingParents.length > 0) {
    const currentParent = pendingParents.pop()!;
    for (const entry of trip.entries) {
      if (entry.parentId !== currentParent) {
        continue;
      }
      descendants.push(entry);
      pendingParents.push(entry.id);
    }
  }
  return descendants;
}

export function rootInboxEntries(trip: Trip): Entry[] {
  return siblingsOf(trip, undefined, undefined);
}

export function rootDayEntries(trip: Trip, dayId: Id): Entry[] {
  return siblingsOf(trip, dayId, undefined);
}

export function entryEmoji(entry: Entry): string {
  if (entry.kind === "leg" && entry.mode !== undefined) {
    return MODE_EMOJI[entry.mode];
  }
  return KIND_EMOJI[entry.kind];
}

export function entryKindLabel(kind: Kind): string {
  switch (kind) {
    case "visit":
      return "Stop";
    case "meal":
      return "Meal";
    case "stay":
      return "Stay";
    case "leg":
      return "Leg";
    case "group":
      return "Options";
    default:
      return "Note";
  }
}

export function stripAtToken(text: string, at: AtQuery): string {
  const before = text.slice(0, at.start);
  const after = text.slice(at.end);
  return `${before} ${after}`.replace(/\s{2,}/g, " ").trim();
}

export function stripUrlOrCoords(text: string): string {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, " ");
  const withoutCoords = withoutUrls.replace(
    /(?<![\d.])-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?![\d.])/g,
    " ",
  );
  return withoutCoords.replace(/\s{2,}/g, " ").trim();
}

export function placeIdFromFound(result: FoundPlace): string | null {
  if (result.origin !== "local") {
    return null;
  }
  return result.id.startsWith("place:")
    ? result.id.slice("place:".length)
    : null;
}

export function atResultsFor(
  trip: Trip,
  at: AtState | null,
  source: string,
): {
  results: ReadonlyArray<FoundPlace>;
  loading: boolean;
  loaded: boolean;
  error: string | null;
} {
  if (at === null || at.source !== source) {
    return { results: [], loading: false, loaded: false, error: null };
  }
  const trimmed = at.query.trim();
  const local = searchLocalPlaces(trip.places, at.query);
  const remoteLoaded =
    at.remote._tag === "Loaded" && at.remote.query === trimmed;
  const remote = remoteLoaded ? at.remote.results : [];
  const loading = at.remote._tag === "Loading" && at.remote.query === trimmed;
  const error =
    at.remote._tag === "Failed" && at.remote.query === trimmed
      ? at.remote.message
      : null;
  return {
    results: mergeSearchResults(local, remote),
    loading,
    loaded: remoteLoaded,
    error,
  };
}

export function atQueryHasAnyMatch(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  query: string,
): boolean {
  if (searchLocalPlaces(trip.places, query).length > 0) {
    return true;
  }
  const at = model.at;
  return (
    at !== null &&
    at.source === source &&
    at.remote._tag === "Loaded" &&
    at.remote.query === query.trim() &&
    at.remote.results.length > 0
  );
}

// Closes @ suggestions once the query turns into trailing prose or an unmatched completed mention.
export function detectAtQueryForOutline(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  const detected = detectAtQuery(text, cursor);
  if (detected === null) {
    return null;
  }
  if (AT_QUERY_CLAUSE_BREAK_PATTERN.test(detected.query)) {
    return null;
  }
  const rawQuery = text.slice(detected.start + 1, detected.end);
  const completedMention = rawQuery !== rawQuery.trimEnd();
  if (
    completedMention &&
    !atQueryHasAnyMatch(trip, model, source, detected.query)
  ) {
    return null;
  }
  return detected;
}

export function pickedAtResult(
  trip: Trip,
  at: AtState,
  source: string,
): FoundPlace | undefined {
  const { results } = atResultsFor(trip, at, source);
  if (results.length === 0) {
    return undefined;
  }
  if (at.activeIndex >= 0 && at.activeIndex < results.length) {
    return results[at.activeIndex];
  }
  if (results.length === 1) {
    return results[0];
  }
  return undefined;
}

export function syncAtState(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): LivingOutlineModel {
  const detected = detectAtQueryForOutline(trip, model, source, text, cursor);
  if (detected === null) {
    if (model.at !== null && model.at.source === source) {
      return { ...model, at: null };
    }
    return model;
  }
  const prev = model.at;
  const keepRemote =
    prev !== null &&
    prev.source === source &&
    prev.query.trim() === detected.query.trim();
  return {
    ...model,
    at: {
      source,
      query: detected.query,
      start: detected.start,
      end: detected.end,
      activeIndex: keepRemote ? prev.activeIndex : -1,
      remote: keepRemote ? prev.remote : RemoteStateSchema.Idle(),
    },
  };
}

export function suggestionChipLabel(suggestion: Suggestion, currency: string): string {
  switch (suggestion.kind) {
    case "time":
      return `Set ${suggestion.value}`;
    case "softTime":
      return `Set ${suggestion.value}`;
    case "duration":
      return `~${formatDuration(suggestion.minutes)}`;
    case "cost": {
      const code = suggestion.currency ?? currency;
      const symbol =
        code === "EUR"
          ? "€"
          : code === "GBP"
            ? "£"
            : code === "JPY"
              ? "¥"
              : code === "USD"
                ? "$"
                : `${code} `;
      return `Add ${symbol}${suggestion.amount}`;
    }
    case "booked":
      return "Booked";
    case "hedge":
      return "Rainy option?";
  }
}

export function suggestionChipValue(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "time":
      return suggestion.value;
    case "softTime":
      return suggestion.value;
    case "duration":
      return String(suggestion.minutes);
    case "cost":
      return `${suggestion.currency ?? ""}|${suggestion.amount}`;
    case "booked":
      return "true";
    case "hedge":
      return suggestion.reason;
  }
}

export function smartForDraft(draft: CaptureDraft): SmartParseResult {
  return parseSmartInput(
    draft.text,
    new Date(),
    new Set(draft.dismissedTokenKeys ?? []),
  );
}

// Rejects a legacy single-token cost suggestion when grouped inline digits parse differently.
export function suggestionMatchesInlineCost(
  text: string,
  suggestion: Suggestion,
  fallbackCurrency: string,
): boolean {
  if (suggestion.kind !== "cost") {
    return true;
  }
  const inlineCost = parseInlineCost(text);
  if (inlineCost === null) {
    return true;
  }
  const currency = suggestion.currency ?? fallbackCurrency;
  if (currency !== inlineCost.costCurrency) {
    return false;
  }
  const parsed = parseCostMinor(suggestion.amount, currency);
  return parsed.value !== undefined && parsed.value === inlineCost.costMinor;
}

export function filteredSuggestionsForDraft(
  draft: CaptureDraft,
  currency: string,
  smart: SmartParseResult,
): Suggestion[] {
  const all = recognizeSuggestions(draft.text, currency);
  const inlineCost = parseInlineCost(draft.text);
  return all.filter((suggestion) => {
    if (draft.dismissed.includes(suggestion.kind)) {
      return false;
    }
    // Suppress legacy recognizer duplicates for both active and user-dismissed smart tokens.
    if (suggestion.kind === "time") {
      if (smart.time !== undefined) {
        return false;
      }
      if (
        smart.tokens.some(
          (token) => token.dismissed && token.time === suggestion.value,
        )
      ) {
        return false;
      }
    }
    if (suggestion.kind === "duration") {
      if (smart.durationMin !== undefined) {
        return false;
      }
      if (
        smart.tokens.some(
          (token) =>
            token.dismissed && token.durationMin === suggestion.minutes,
        )
      ) {
        return false;
      }
    }
    if (
      suggestion.kind === "softTime" &&
      (smart.time !== undefined || smart.date !== undefined)
    ) {
      return false;
    }
    switch (suggestion.kind) {
      case "time":
        return draft.time !== suggestion.value;
      case "softTime":
        return normalizeSoftTime(draft.softTime) !== suggestion.value;
      case "duration":
        return draft.durationMin !== suggestion.minutes;
      case "cost": {
        // Inline currency costs already auto-apply on commit; avoid showing an opposite-polarity "Add $X" chip.
        if (inlineCost !== null && draft.costMinor === null) {
          return false;
        }
        if (!suggestionMatchesInlineCost(draft.text, suggestion, currency)) {
          return false;
        }
        const parsed = parseCostMinor(
          suggestion.amount,
          suggestion.currency ?? currency,
        );
        return parsed.value !== undefined && draft.costMinor !== parsed.value;
      }
      case "booked":
        return !draft.booked;
      case "hedge":
        return !draft.asGroup;
    }
  });
}

export function filteredSuggestionsForEntry(
  trip: Trip,
  entry: Entry,
  text: string,
): Suggestion[] {
  const all = recognizeSuggestions(text, trip.currency);
  return all.filter((suggestion) => {
    switch (suggestion.kind) {
      case "time":
        return entry.time !== suggestion.value;
      case "softTime":
        return entry.softTime !== suggestion.value;
      case "duration":
        return entry.durationMin !== suggestion.minutes;
      case "cost": {
        if (!suggestionMatchesInlineCost(text, suggestion, trip.currency)) {
          return false;
        }
        const parsed = parseCostMinor(
          suggestion.amount,
          suggestion.currency ?? trip.currency,
        );
        return parsed.value !== undefined && entry.costMinor !== parsed.value;
      }
      case "booked":
        return entry.booked !== true;
      case "hedge": {
        const parent = entry.parentId
          ? findEntry(trip, entry.parentId)
          : undefined;
        return parent?.kind !== GROUP_KIND;
      }
    }
  });
}

export function parseZoneTarget(
  trip: Trip,
  zone: string,
): {
  dayId?: Id;
  parentId?: Id;
  beforeId?: Id;
  isOption: boolean;
  isIdea?: boolean;
} | null {
  if (zone === INBOX_ZONE) {
    return { isOption: false };
  }
  if (zone.startsWith(DAY_IDEAS_ZONE_PREFIX)) {
    const dayId = zone.slice(DAY_IDEAS_ZONE_PREFIX.length);
    const day = findDay(trip, dayId);
    if (!day) {
      return null;
    }
    return { dayId: day.id, isOption: false, isIdea: true };
  }
  if (zone.startsWith(OPTION_ZONE_PREFIX)) {
    const groupId = zone.slice(OPTION_ZONE_PREFIX.length);
    const group = findEntry(trip, groupId);
    if (!group) {
      return null;
    }
    return { dayId: group.dayId, parentId: group.id, isOption: true };
  }
  if (zone.startsWith(AFTER_ZONE_PREFIX)) {
    const entryId = zone.slice(AFTER_ZONE_PREFIX.length);
    const anchor = findEntry(trip, entryId);
    if (!anchor) {
      return null;
    }
    const siblings = siblingsOf(trip, anchor.dayId, anchor.parentId);
    const index = siblings.findIndex((item) => item.id === anchor.id);
    const nextSibling = index >= 0 ? siblings[index + 1] : undefined;
    const parent = anchor.parentId
      ? findEntry(trip, anchor.parentId)
      : undefined;
    return {
      dayId: anchor.dayId,
      parentId: anchor.parentId,
      beforeId: nextSibling?.id,
      isOption: parent?.kind === GROUP_KIND,
      isIdea:
        anchor.parentId === undefined && anchor.isIdea === true
          ? true
          : undefined,
    };
  }
  const day = findDay(trip, zone);
  if (!day) {
    return null;
  }
  return { dayId: day.id, isOption: false };
}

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
const GAP_MESSAGE_KEYS = [
  "message",
  "label",
  "summary",
  "title",
  "description",
  "text",
] as const;
const GAP_HINT_KEYS = [
  "hint",
  "detail",
  "details",
  "suggestion",
  "resolution",
] as const;
const CLASH_MESSAGE_KEYS = [
  "message",
  "label",
  "summary",
  "text",
  "title",
] as const;
const CLASH_BOOKED_KEYS = [
  "bookedTitle",
  "conflictTitle",
  "otherTitle",
  "withTitle",
  "entryTitle",
] as const;
const CLASH_NESTED_KEYS = [
  "booked",
  "conflict",
  "other",
  "entry",
  "with",
] as const;
const GAP_DAY_KEYS = ["dayId", "targetDayId"] as const;
const GAP_ENTRY_KEYS = [
  "fromEntryId",
  "toEntryId",
  "entryId",
  "targetEntryId",
  "bookingEntryId",
  "conflictEntryId",
] as const;
const GAP_ENTRY_NESTED_KEYS = [
  "entry",
  "targetEntry",
  "conflictEntry",
] as const;
const GAP_KIND_KEYS = ["kind", "type", "code", "gapKind"] as const;
const GAP_ACTION_KEYS = ["action", "quickAction", "resolutionAction"] as const;
const EMPTY_GAP_FALLBACK_MESSAGE = "Timeline gap";

export type ReadTimelineGaps = (trip: Trip, dayId: Id) => unknown;
export type ReadDraftClashes = (trip: Trip, candidate: unknown, dayId?: Id) => unknown;
const readTimelineGaps = timelineGaps as unknown as ReadTimelineGaps;
const readDraftClashes = checkDraftClashes as unknown as ReadDraftClashes;

export function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

export function textField(
  record: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return "";
}

export function rawId(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  const nested = recordOf(value);
  return nested === null ? "" : textField(nested, ["id"]);
}

export function nestedTitle(
  record: Record<string, unknown>,
  keys: readonly string[],
): string {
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

export function rawItems(raw: unknown, listKeys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw instanceof Map) {
    return Array.from(raw.values()).flatMap((value) =>
      rawItems(value, listKeys),
    );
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
      return Array.from(nested.values()).flatMap((value) =>
        rawItems(value, listKeys),
      );
    }
  }
  return "kind" in record || "type" in record ? [record] : [];
}

export function normalizedGapKind(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
}

export function collectGapEntryIds(
  record: Record<string, unknown>,
  primaryEntryId: string,
): Id[] {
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

export function normalizedGapRecord(record: Record<string, unknown>): NormalizedGap {
  const kind = normalizedGapKind(textField(record, GAP_KIND_KEYS));
  const message =
    textField(record, GAP_MESSAGE_KEYS) ||
    GAP_KIND_LABELS[kind] ||
    EMPTY_GAP_FALLBACK_MESSAGE;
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
    explicitAction === GAP_ACTION_MARK_BOOKED
      ? explicitAction
      : (GAP_KIND_ACTIONS[kind] ?? "");
  return { kind, dayId, entryId, entryIds, message, hint, action };
}

export function normalizeGaps(raw: unknown): NormalizedGap[] {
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
  const matching = allGapsForDay(trip, dayId).filter((gap) =>
    gapMatchesFilter(gap, filter),
  );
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

export function normalizedClashLabel(explicit: string, bookedTitle: string): string {
  if (explicit === "") {
    return bookedTitle !== ""
      ? `${CLASH_BADGE_PREFIX}${bookedTitle}`
      : CLASH_BADGE_FALLBACK;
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

export function normalizedClashRecord(
  record: Record<string, unknown>,
): NormalizedClash {
  const explicit = textField(record, CLASH_MESSAGE_KEYS);
  const bookedTitle =
    textField(record, CLASH_BOOKED_KEYS) ||
    nestedTitle(record, CLASH_NESTED_KEYS) ||
    textField(record, CLASH_MESSAGE_KEYS);
  const hint =
    textField(record, ["hint", "detail", "details"]) ||
    (explicit !== "" ? explicit : "");
  let entryId = textField(record, [
    "entryId",
    "targetEntryId",
    "conflictEntryId",
  ]);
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

export function normalizeClashes(raw: unknown): NormalizedClash[] {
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

export function draftHasClashInput(
  draft: CaptureDraft,
  smart: SmartParseResult,
): boolean {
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
    date:
      smart.date ??
      (targetDay !== undefined ? dayDate(trip, targetDay.id) : ""),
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
  const day =
    entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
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

export function gapSummary(gaps: NormalizedGap[]): string {
  if (gaps.length === 0) {
    return "";
  }
  const realGaps = gaps.filter((gap) => !isUnbookedKind(gap.kind));
  const unbooked = gaps.filter((gap) => isUnbookedKind(gap.kind));
  const parts: string[] = [];
  if (realGaps.length > 0) {
    parts.push(realGaps.length === 1 ? "1 gap" : `${realGaps.length} gaps`);
  }
  if (unbooked.length > 0) {
    parts.push(`${unbooked.length} unbooked`);
  }
  const lead = realGaps[0] ?? unbooked[0];
  return `${parts.join(" · ")}${GAP_SUMMARY_SEPARATOR}${lead.message}`;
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


export function atQueryForPickedSource(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  if (model.at !== null && model.at.source === source) {
    return {
      start: model.at.start,
      end: model.at.end,
      query: model.at.query,
    };
  }
  return detectAtQueryForOutline(trip, model, source, text, cursor);
}

// Pure helper to link a picked local or remote Photon place into either a capture draft or existing entry.
export function resolvePickedAtOption(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  result: FoundPlace,
): {
  nextModel: LivingOutlineModel;
  actions?: Action[];
  focusCaptureZone?: string;
  focusEntryId?: Id;
} {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    const token = atQueryForPickedSource(
      trip,
      model,
      source,
      draft.text,
      draft.cursor,
    );
    const stripped =
      token !== null ? stripAtToken(draft.text, token) : draft.text.trim();
    const nextText = stripped !== "" ? stripped : result.name;
    const localId = placeIdFromFound(result);
    const nextDraft: CaptureDraft = {
      ...draft,
      text: nextText,
      cursor: nextText.length,
      placeId: localId ?? "",
      pendingPlace:
        localId === null
          ? {
              name: result.name,
              address: result.address,
              lat: result.lat,
              lon: result.lon,
            }
          : null,
    };
    return {
      nextModel: setDraft({ ...model, at: null }, zone, nextDraft),
      focusCaptureZone: zone,
    };
  }

  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    if (!entry) {
      return { nextModel: { ...model, at: null } };
    }
    const editingTitle =
      model.editingEntry?.id === entryId
        ? model.editingEntry.title
        : entry.title;
    const editingCursor =
      model.editingEntry?.id === entryId
        ? model.editingEntry.cursor
        : editingTitle.length;
    const token = atQueryForPickedSource(
      trip,
      model,
      source,
      editingTitle,
      editingCursor,
    );
    const stripped =
      token !== null ? stripAtToken(editingTitle, token) : editingTitle.trim();
    const nextTitle = stripped !== "" ? stripped : result.name;
    const localId = placeIdFromFound(result);
    const actions: Action[] = [];
    let placeId: Id;

    if (localId !== null) {
      placeId = localId;
    } else {
      const forbidden = usedIds(trip);
      placeId = allocateId(forbidden);
      const place: Place = {
        id: placeId,
        name: result.name,
        lat: result.lat,
        lon: result.lon,
      };
      if (result.address !== "") {
        place.address = result.address;
      }
      actions.push({ op: "place.add", place });
    }

    actions.push({
      op: "entry.edit",
      id: entry.id,
      fields: {
        title: nextTitle,
        placeId,
        kind: entry.kind === NOTE_KIND ? VISIT_KIND : entry.kind,
      },
    });

    const nextEditing =
      model.editingEntry?.id === entryId
        ? { ...model.editingEntry, title: nextTitle, cursor: nextTitle.length }
        : model.editingEntry;

    return {
      nextModel: { ...model, at: null, editingEntry: nextEditing },
      actions,
      focusEntryId: entry.id,
    };
  }

  return { nextModel: { ...model, at: null } };
}

