import { dayDate, formatCost, parseCostMinor, resolveEntryCost } from "../model.ts";
import { formatMoney } from "../fx.ts";
import { activeAtMention, insertMentionText } from "../mentions.ts";
import { mergeSearchResults, searchLocalPlaces } from "../photon.ts";
import type { FoundPlace } from "../photon.ts";
import { normalizeSoftTime, recognizeSuggestions } from "../recognize.ts";
import type { AtQuery, Suggestion } from "../recognize.ts";
import { parseInlineCost, parseSmartInput } from "../smartTime.ts";
import type { SmartParseResult, SmartToken } from "../smartTime.ts";
import { timelineGaps, checkDraftClashes } from "../gaps.ts";
import type { DayDisplayLabel } from "../dayLabels.ts";
import type { FlightDurationInfo } from "../timezones.ts";
import type { Action, Day, Entry, Id, Kind, Place, Trip } from "../types.ts";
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
  GROUP_KIND,
  INBOX_ZONE,
  INLINE_CHIP_SEPARATOR,
  INLINE_DATE_RANGE_SEPARATOR,
  LEG_TIMING_INVALID_LABEL,
  LEG_TIMING_SEPARATOR,
  MAX_ID_ATTEMPTS,
  MINUTES_PER_HOUR,
  NOTE_KIND,
  NO_SLASH_INDEX,
  OPTION_ZONE_PREFIX,
  REAL_GAP_KINDS,
  RemoteStateSchema,
  SHORT_DATE_FORMAT,
  TRANSIT_MODE_LABELS,
  VISIT_KIND,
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

const STAY_DAY_MONTH_FORMAT = new Intl.DateTimeFormat(undefined, {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function parseUtcDateMs(value: string): number | null {
  const match = DATE_PATTERN.exec(value.trim());
  if (!match) {
    return null;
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
    return null;
  }
  return date.getTime();
}

const MS_PER_CALENDAR_DAY = 86_400_000;

export function stayNightsCount(checkIn: string, checkOut: string): number | null {
  const start = parseUtcDateMs(checkIn);
  const end = parseUtcDateMs(checkOut);
  if (start === null || end === null) {
    return null;
  }
  return Math.round((end - start) / MS_PER_CALENDAR_DAY);
}

function formatCompactDayMonth(value: string): string {
  const ms = parseUtcDateMs(value);
  if (ms === null) {
    return value.trim();
  }
  return STAY_DAY_MONTH_FORMAT.format(new Date(ms));
}

export function formatNightsLabel(nights: number): string {
  return nights === 1 ? "1 night" : `${nights} nights`;
}

// Concise inline stay dates/nights pill label for Stay rows.
export function stayDatesPillLabel(entry: Pick<Entry, "date" | "endDate">): string {
  const start = entry.date?.trim() ?? "";
  const end = entry.endDate?.trim() ?? "";
  if (start !== "" && end !== "") {
    const startLabel = formatCompactDayMonth(start);
    const endLabel = formatCompactDayMonth(end);
    const nights = stayNightsCount(start, end);
    if (nights !== null && nights >= 1) {
      return `${startLabel}${INLINE_DATE_RANGE_SEPARATOR}${endLabel}${INLINE_CHIP_SEPARATOR}${formatNightsLabel(nights)}`;
    }
    if (nights === 0) {
      return startLabel;
    }
    return `${startLabel}${INLINE_DATE_RANGE_SEPARATOR}${endLabel}`;
  }
  if (start !== "") {
    return `Check-in ${formatCompactDayMonth(start)}`;
  }
  if (end !== "") {
    return `Check-out ${formatCompactDayMonth(end)}`;
  }
  return "Set dates";
}

export function transitModeLabel(mode: Entry["mode"]): string {
  if (mode === undefined) {
    return "Transit";
  }
  return TRANSIT_MODE_LABELS[mode] ?? "Transit";
}

// Returns the inline currency token when an existing entry title already repeats the saved cost.
export function matchingInlineCostForEntry(
  trip: Trip,
  entry: Entry,
): ReturnType<typeof parseInlineCost> {
  if (entry.costMinor === undefined) {
    return null;
  }
  const inline = parseInlineCost(entry.title);
  if (inline === null) {
    return null;
  }
  const entryCurrency = entry.costCurrency ?? trip.currency;
  if (inline.costMinor !== entry.costMinor || inline.costCurrency !== entryCurrency) {
    return null;
  }
  return inline;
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
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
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
    return `${native} · ${resolved.currency}`;
  }
  return `${native} → ${formatCost(trip, resolved.baseMinor)}`;
}

export function entryCostPillStatus(trip: Trip, entry: Entry): "none" | "missing" | "fixed" {
  const resolved = resolveEntryCost(trip, entry);
  if (resolved.mode === "missing" || (resolved.mode !== "same" && resolved.baseMinor === null)) {
    return "missing";
  }
  if (resolved.mode === "fixed") {
    return "fixed";
  }
  return "none";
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

export function dayLabelFor(dayLabels: Map<string, DayDisplayLabel>, day: Day): DayDisplayLabel {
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
function stripSlashToken(text: string, slash: { start: number; end: number }): string {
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

export function removeDraft(model: LivingOutlineModel, zone: string): LivingOutlineModel {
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

export function siblingsOf(trip: Trip, dayId: Id | undefined, parentId: Id | undefined): Entry[] {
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

// City-grouped day rail helpers for collapsing consecutive multi-day stays.
export interface CityDayGroup {
  readonly key: string;
  readonly city: string;
  readonly rangeLabel: string;
  readonly ariaLabel: string;
  readonly dayIds: readonly Id[];
  readonly kind: "day" | "transit" | "bucket";
  readonly chipLabel: string;
}

const CITY_DAY_PREFIX_RE = /^day\s+\d+\s*[·•:\-–—]\s*/i;
const CITY_DAY_EXACT_RE = /^day\s+\d+$/i;
const CITY_TRANSIT_SEGMENT_RE = /^(?:overnight|train|flight|bus|ferry|drive|travel|transit)\b/i;

function extractDayCityInfo(
  day: Day,
  label: DayDisplayLabel,
): { startCity: string; stayCity: string; fullCity: string } | null {
  if (label.kind !== "day") {
    return null;
  }
  const sepIndex = label.chipLabel.indexOf(" · ");
  const fromChip = sepIndex >= 0 ? label.chipLabel.slice(sepIndex + 3).trim() : "";
  const raw = fromChip !== "" ? fromChip : day.title.trim().replace(CITY_DAY_PREFIX_RE, "").trim();
  if (raw === "" || CITY_DAY_EXACT_RE.test(raw)) {
    return null;
  }
  const parts = raw
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !CITY_TRANSIT_SEGMENT_RE.test(part));
  if (parts.length === 0) {
    return null;
  }
  return {
    startCity: parts[0],
    stayCity: parts[parts.length - 1],
    fullCity: raw,
  };
}

function formatDayRangeLabel(firstDayNum: number | null, lastDayNum: number | null): string {
  if (firstDayNum === null) {
    return "";
  }
  if (lastDayNum === null || lastDayNum === firstDayNum) {
    return `D${firstDayNum}`;
  }
  return `D${firstDayNum}–${lastDayNum}`;
}

function formatCityAriaLabel(
  city: string,
  firstDayNum: number | null,
  lastDayNum: number | null,
  fallbackLabel: string,
): string {
  if (firstDayNum === null) {
    return `Jump to ${fallbackLabel}`;
  }
  if (lastDayNum === null || lastDayNum === firstDayNum) {
    return `Jump to ${city} (Day ${firstDayNum})`;
  }
  return `Jump to ${city} (Days ${firstDayNum}–${lastDayNum})`;
}

// Groups consecutive scheduled days that share a city label or overnight city handoff.
export function groupDaysByCity(
  days: readonly Day[],
  dayLabels: ReadonlyMap<string, DayDisplayLabel>,
): CityDayGroup[] {
  interface MutableGroup {
    kind: "day" | "transit" | "bucket";
    city: string;
    stayCityNorm: string;
    firstDayNum: number | null;
    lastDayNum: number | null;
    dayIds: Id[];
    chipLabel: string;
  }
  const groups: MutableGroup[] = [];

  for (const day of days) {
    const label = dayLabels.get(day.id) ?? {
      dayId: day.id,
      kind: isBucketDay(day) ? ("bucket" as const) : ("day" as const),
      dayNumber: null,
      shortLabel: day.title.trim() || DEFAULT_DAY_TITLE,
      chipLabel: day.title.trim() || DEFAULT_DAY_TITLE,
    };
    const cityInfo = extractDayCityInfo(day, label);
    const prev = groups.length > 0 ? groups[groups.length - 1] : undefined;

    if (
      prev !== undefined &&
      prev.kind === "day" &&
      label.kind === "day" &&
      cityInfo !== null &&
      prev.stayCityNorm !== ""
    ) {
      const startNorm = cityInfo.startCity.toLowerCase();
      const stayNorm = cityInfo.stayCity.toLowerCase();
      if (prev.stayCityNorm === startNorm || prev.stayCityNorm === stayNorm) {
        prev.city = cityInfo.stayCity;
        prev.stayCityNorm = stayNorm;
        prev.lastDayNum = label.dayNumber ?? prev.lastDayNum;
        prev.dayIds.push(day.id);
        prev.chipLabel = `${prev.city} (${formatDayRangeLabel(prev.firstDayNum, prev.lastDayNum)})`;
        continue;
      }
    }

    groups.push({
      kind: label.kind,
      city: cityInfo !== null ? cityInfo.fullCity : label.shortLabel,
      stayCityNorm: cityInfo !== null ? cityInfo.stayCity.toLowerCase() : "",
      firstDayNum: label.dayNumber,
      lastDayNum: label.dayNumber,
      dayIds: [day.id],
      chipLabel: label.chipLabel,
    });
  }

  return groups.map((group) => {
    const rangeLabel =
      group.kind === "day" ? formatDayRangeLabel(group.firstDayNum, group.lastDayNum) : "";
    const ariaLabel =
      group.kind === "day" && group.stayCityNorm !== ""
        ? formatCityAriaLabel(group.city, group.firstDayNum, group.lastDayNum, group.chipLabel)
        : `Jump to ${group.chipLabel}`;
    return {
      key: `${group.kind}:${group.dayIds.join(",")}`,
      city: group.city,
      rangeLabel,
      ariaLabel,
      dayIds: group.dayIds,
      kind: group.kind,
      chipLabel: group.chipLabel,
    };
  });
}

// Only collapse the day rail when at least two consecutive days actually share a city.
export function shouldUseCityDayRail(groups: readonly CityDayGroup[]): boolean {
  return groups.some((group) => group.dayIds.length > 1);
}

// Inline "/" slash commands scoped specifically to capture bars.
type InlineSlashCommandId = "visit" | "stay" | "meal" | "transit" | "options" | "day" | "note";

export interface InlineSlashCommand {
  readonly id: InlineSlashCommandId;
  readonly command: string;
  readonly title: string;
  readonly subtitle: string;
  readonly iconKind: Kind | "day";
  readonly keywords: readonly string[];
  readonly prefill?: string;
}

const INLINE_SLASH_COMMANDS: readonly InlineSlashCommand[] = [
  {
    id: "visit",
    command: "/visit",
    title: "Stop / Sight",
    subtitle: "Add a place, museum, or viewpoint",
    iconKind: "visit",
    keywords: ["visit", "stop", "sight", "place", "attraction", "museum"],
  },
  {
    id: "stay",
    command: "/stay",
    title: "Stay / Hotel",
    subtitle: "Add lodging check-in or nights",
    iconKind: "stay",
    keywords: ["stay", "hotel", "lodging", "accommodation", "checkin", "check-in", "hostel"],
    prefill: "Check-in ",
  },
  {
    id: "meal",
    command: "/meal",
    title: "Food & Coffee",
    subtitle: "Add a restaurant, cafe, or bar",
    iconKind: "meal",
    keywords: ["meal", "food", "coffee", "cafe", "restaurant", "dinner", "lunch", "breakfast"],
  },
  {
    id: "transit",
    command: "/transit",
    title: "Transit leg",
    subtitle: "Add a train, flight, ferry, or drive",
    iconKind: "leg",
    keywords: ["transit", "leg", "train", "flight", "fly", "ferry", "bus", "drive", "travel"],
    prefill: "Train to ",
  },
  {
    id: "options",
    command: "/options",
    title: "Compare options",
    subtitle: "Create a choice group for alternatives",
    iconKind: "group",
    keywords: ["options", "option", "compare", "choice", "group", "versus", "vs", "shortlist"],
  },
  {
    id: "day",
    command: "/day",
    title: "New day",
    subtitle: "Insert a new day right after this section",
    iconKind: "day",
    keywords: ["day", "new day", "add day", "insert day", "section"],
  },
  {
    id: "note",
    command: "/note",
    title: "Quick note",
    subtitle: "Write a freeform memo or reminder",
    iconKind: "note",
    keywords: ["note", "memo", "reminder", "text", "thought", "jot"],
  },
];

// Detects a leading "/" command token at the start of a capture input.
export function detectInlineSlashQuery(
  text: string,
  cursor: number,
): { start: number; end: number; query: string } | null {
  if (!Number.isFinite(cursor)) {
    return null;
  }
  const end = Math.max(0, Math.min(Math.floor(cursor), text.length));
  const leadingSpaces = text.length - text.trimStart().length;
  if (end <= leadingSpaces || text[leadingSpaces] !== "/") {
    return null;
  }
  const query = text.slice(leadingSpaces + 1, end);
  if (query.includes("/") || /\s/.test(query)) {
    return null;
  }
  return { start: leadingSpaces, end, query };
}

// Filters and ranks inline slash commands by id, title, keywords, and subtitle.
export function filterSlashCommands(query: string): InlineSlashCommand[] {
  const normalized = query.trim().toLowerCase().replace(/^\/+/, "");
  if (normalized === "") {
    return [...INLINE_SLASH_COMMANDS];
  }
  const scored: Array<{ cmd: InlineSlashCommand; score: number; index: number }> = [];
  for (let index = 0; index < INLINE_SLASH_COMMANDS.length; index += 1) {
    const cmd = INLINE_SLASH_COMMANDS[index];
    const titleLower = cmd.title.toLowerCase();
    const subLower = cmd.subtitle.toLowerCase();
    let score = 0;
    if (cmd.id === normalized) {
      score = 100;
    } else if (cmd.id.startsWith(normalized)) {
      score = 80;
    } else if (cmd.keywords.some((kw) => kw === normalized)) {
      score = 70;
    } else if (cmd.keywords.some((kw) => kw.startsWith(normalized))) {
      score = 60;
    } else if (titleLower.startsWith(normalized)) {
      score = 50;
    } else if (cmd.id.includes(normalized)) {
      score = 40;
    } else if (
      titleLower.includes(normalized) ||
      cmd.keywords.some((kw) => kw.includes(normalized))
    ) {
      score = 30;
    } else if (subLower.includes(normalized)) {
      score = 15;
    }
    if (score > 0) {
      scored.push({ cmd, score, index });
    }
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((item) => item.cmd);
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

export function stripUrlOrCoords(text: string): string {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, " ");
  const withoutCoords = withoutUrls.replace(
    /(?<![\d.])-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?![\d.])/g,
    " ",
  );
  return withoutCoords.replace(/\s{2,}/g, " ").trim();
}

function placeIdFromFound(result: FoundPlace): string | null {
  if (result.origin !== "local") {
    return null;
  }
  return result.id.startsWith("place:") ? result.id.slice("place:".length) : null;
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
  const remoteLoaded = at.remote._tag === "Loaded" && at.remote.query === trimmed;
  const remote = remoteLoaded ? at.remote.results : [];
  const loading = at.remote._tag === "Loading" && at.remote.query === trimmed;
  const error =
    at.remote._tag === "Failed" && at.remote.query === trimmed ? at.remote.message : null;
  return {
    results: mergeSearchResults(local, remote),
    loading,
    loaded: remoteLoaded,
    error,
  };
}

function atQueryHasAnyMatch(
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

function pickedPlaceNameForSource(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
): string | undefined {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    return (
      draft.pendingPlace?.name ??
      findPlace(trip, draft.placeId !== "" ? draft.placeId : undefined)?.name
    );
  }
  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    return findPlace(trip, entry?.placeId)?.name;
  }
  return undefined;
}

// Closes @ suggestions once the query turns into trailing prose or an unmatched completed mention.
function detectAtQueryForOutline(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  const detected = activeAtMention(text, cursor, {
    pickedName: pickedPlaceNameForSource(trip, model, source),
    resolvedNames: trip.places.map((place) => place.name),
  });
  if (detected === null) {
    return null;
  }
  if (AT_QUERY_CLAUSE_BREAK_PATTERN.test(detected.query)) {
    return null;
  }
  const rawQuery = text.slice(detected.start + 1, detected.end);
  const completedMention = rawQuery !== rawQuery.trimEnd();
  if (completedMention && !atQueryHasAnyMatch(trip, model, source, detected.query)) {
    return null;
  }
  return detected;
}

export function pickedAtResult(trip: Trip, at: AtState, source: string): FoundPlace | undefined {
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
    prev !== null && prev.source === source && prev.query.trim() === detected.query.trim();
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
  return parseSmartInput(draft.text, new Date(), new Set(draft.dismissedTokenKeys ?? []));
}

// Rejects a legacy single-token cost suggestion when grouped inline digits parse differently.
function suggestionMatchesInlineCost(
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
      if (smart.tokens.some((token) => token.dismissed && token.time === suggestion.value)) {
        return false;
      }
    }
    if (suggestion.kind === "duration") {
      if (smart.durationMin !== undefined) {
        return false;
      }
      if (
        smart.tokens.some((token) => token.dismissed && token.durationMin === suggestion.minutes)
      ) {
        return false;
      }
    }
    if (suggestion.kind === "softTime" && (smart.time !== undefined || smart.date !== undefined)) {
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
        const parsed = parseCostMinor(suggestion.amount, suggestion.currency ?? currency);
        return parsed.value !== undefined && draft.costMinor !== parsed.value;
      }
      case "booked":
        return !draft.booked;
      case "hedge":
        return !draft.asGroup;
    }
  });
}

export function filteredSuggestionsForEntry(trip: Trip, entry: Entry, text: string): Suggestion[] {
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
        const parsed = parseCostMinor(suggestion.amount, suggestion.currency ?? trip.currency);
        return parsed.value !== undefined && entry.costMinor !== parsed.value;
      }
      case "booked":
        return entry.booked !== true;
      case "hedge": {
        const parent = entry.parentId ? findEntry(trip, entry.parentId) : undefined;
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
    const parent = anchor.parentId ? findEntry(trip, anchor.parentId) : undefined;
    return {
      dayId: anchor.dayId,
      parentId: anchor.parentId,
      beforeId: nextSibling?.id,
      isOption: parent?.kind === GROUP_KIND,
      isIdea: anchor.parentId === undefined && anchor.isIdea === true ? true : undefined,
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

function atQueryForPickedSource(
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
  focusCursor?: number;
} {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    const token = atQueryForPickedSource(trip, model, source, draft.text, draft.cursor);
    const inserted =
      token !== null
        ? insertMentionText(draft.text, token, result.name)
        : insertMentionText(
            draft.text,
            { start: draft.text.length, end: draft.text.length },
            result.name,
          );
    const localId = placeIdFromFound(result);
    const nextDraft: CaptureDraft = {
      ...draft,
      text: inserted.text,
      cursor: inserted.cursor,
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
      focusCursor: inserted.cursor,
    };
  }

  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    if (!entry) {
      return { nextModel: { ...model, at: null } };
    }
    const editingTitle =
      model.editingEntry?.id === entryId ? model.editingEntry.title : entry.title;
    const editingCursor =
      model.editingEntry?.id === entryId ? model.editingEntry.cursor : editingTitle.length;
    const token = atQueryForPickedSource(trip, model, source, editingTitle, editingCursor);
    const inserted =
      token !== null
        ? insertMentionText(editingTitle, token, result.name)
        : insertMentionText(
            editingTitle,
            { start: editingTitle.length, end: editingTitle.length },
            result.name,
          );
    const nextTitle = inserted.text.trim();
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
        ? { ...model.editingEntry, title: inserted.text, cursor: inserted.cursor }
        : model.editingEntry;

    return {
      nextModel: { ...model, at: null, editingEntry: nextEditing },
      actions,
      focusEntryId: entry.id,
      focusCursor: inserted.cursor,
    };
  }

  return { nextModel: { ...model, at: null } };
}
