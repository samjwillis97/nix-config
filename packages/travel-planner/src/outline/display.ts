import { formatCost, resolveEntryCost } from "../model.ts";
import { formatMoney } from "../fx.ts";
import type { Suggestion } from "../recognize.ts";
import { parseInlineCost, type SmartToken } from "../smartTime.ts";
import type { DayDisplayLabel } from "../dayLabels.ts";
import type { FlightDurationInfo } from "../timezones.ts";
import type { Day, Entry, Id, Kind, Trip } from "../types.ts";
import { isBucketDay } from "./helpers.ts";
import {
  COORD_DECIMALS,
  DATE_PATTERN,
  DEFAULT_DAY_TITLE,
  INLINE_CHIP_SEPARATOR,
  INLINE_DATE_RANGE_SEPARATOR,
  LEG_TIMING_INVALID_LABEL,
  LEG_TIMING_SEPARATOR,
  MINUTES_PER_HOUR,
  SHORT_DATE_FORMAT,
  TRANSIT_MODE_LABELS,
  type CaptureDraft,
} from "./types.ts";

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
