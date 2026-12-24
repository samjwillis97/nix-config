import type { Day, DayKind, Entry, Mode, Trip } from "./types.ts";
import { dayDate, isActiveEntry } from "./model.ts";

const BUCKET_DAY_KIND: DayKind = "bucket";
const ENTRY_KIND_LEG = "leg";
const LONG_HAUL_MODES: ReadonlySet<Mode> = new Set<Mode>(["flight", "ferry"]);
const LONG_HAUL_MIN_DURATION = 240;
const FIRST_DAY_NUMBER = 1;
const NIGHTS_OFFSET = 1;
const SINGLE_DAY_COUNT = 1;
const MILLIS_PER_DAY = 86_400_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

const KIND_DAY: DayLabelKind = "day";
const KIND_TRANSIT: DayLabelKind = "transit";
const KIND_BUCKET: DayLabelKind = "bucket";

// Titles beginning with these words describe positioning or long-haul travel.
const TRANSIT_TITLE_PATTERN = /^(?:before|after|transit|travel|fly|flight)\b/i;
const TRANSIT_PREFIX_SEPARATOR_PATTERN =
  /^(?:before|after|transit|travel|fly|flight)\s*[·•:\-–—]\s*/i;
const TRANSIT_PREFIX_EXACT_PATTERN = /^(?:before|after|transit|travel|fly|flight)$/i;

// Leading "Day N · " prefixes duplicate the generated day short label.
const DAY_PREFIX_SEPARATOR_PATTERN = /^day\s+\d+\s*[·•:\-–—]\s*/i;
const DAY_PREFIX_EXACT_PATTERN = /^day\s+\d+$/i;

const DAY_LABEL_PREFIX = "Day ";
const SHORT_TRANSIT = "Transit";
const SHORT_IDEAS = "Ideas";
const TRANSIT_SUMMARY_UNIT = "transit";
const DAY_UNIT_SINGULAR = "day";
const DAY_UNIT_PLURAL = "days";
const LABEL_SEPARATOR = " · ";

type DayLabelKind = "day" | "transit" | "bucket";

export interface DayDisplayLabel {
  dayId: string;
  kind: DayLabelKind;
  dayNumber: number | null;
  shortLabel: string;
  chipLabel: string;
  dateRangeNote?: string;
}

function activeNonIdeaEntries(trip: Trip, dayId: string): Entry[] {
  return trip.entries.filter(
    (entry) => entry.dayId === dayId && entry.isIdea !== true && isActiveEntry(trip, entry),
  );
}

function isLongHaulLeg(entry: Entry): boolean {
  if (entry.kind !== ENTRY_KIND_LEG) {
    return false;
  }
  if (entry.mode !== undefined && LONG_HAUL_MODES.has(entry.mode)) {
    return true;
  }
  return entry.durationMin !== undefined && entry.durationMin >= LONG_HAUL_MIN_DURATION;
}

// Recognizes positioning or all-long-haul travel days while keeping normal city days scheduled.
export function isTransitDay(trip: Trip, day: Day): boolean {
  if (day.kind === BUCKET_DAY_KIND) {
    return false;
  }
  if (TRANSIT_TITLE_PATTERN.test(day.title.trim())) {
    return true;
  }
  const active = activeNonIdeaEntries(trip, day.id);
  if (active.length === 0) {
    return false;
  }
  return active.every(isLongHaulLeg);
}

function stripDayTitlePrefix(title: string): string {
  let remainder = title.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const stripped = remainder.replace(DAY_PREFIX_SEPARATOR_PATTERN, "").trim();
    if (stripped !== remainder) {
      remainder = stripped;
      changed = true;
    }
  }
  if (DAY_PREFIX_EXACT_PATTERN.test(remainder)) {
    return "";
  }
  return remainder;
}

function stripTransitTitlePrefix(title: string): string {
  let remainder = title.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const stripped = remainder.replace(TRANSIT_PREFIX_SEPARATOR_PATTERN, "").trim();
    if (stripped !== remainder) {
      remainder = stripped;
      changed = true;
    }
  }
  if (TRANSIT_PREFIX_EXACT_PATTERN.test(remainder)) {
    return "";
  }
  return remainder;
}

function buildChipLabel(shortLabel: string, remainder: string): string {
  if (remainder === "" || remainder.toLowerCase() === shortLabel.toLowerCase()) {
    return shortLabel;
  }
  return `${shortLabel}${LABEL_SEPARATOR}${remainder}`;
}

function buildDayChipLabel(shortLabel: string, title: string): string {
  return buildChipLabel(shortLabel, stripDayTitlePrefix(title));
}

function buildTransitChipLabel(title: string): string {
  return buildChipLabel(SHORT_TRANSIT, stripTransitTitlePrefix(title));
}

function buildBucketChipLabel(title: string): string {
  return buildChipLabel(SHORT_IDEAS, title.trim());
}

function dateDiffDays(startDate: string, endDate: string): number | undefined {
  const startMatch = DATE_PATTERN.exec(startDate);
  const endMatch = DATE_PATTERN.exec(endDate);
  if (!startMatch || !endMatch) {
    return undefined;
  }
  const startMs = Date.UTC(Number(startMatch[1]), Number(startMatch[2]) - 1, Number(startMatch[3]));
  const endMs = Date.UTC(Number(endMatch[1]), Number(endMatch[2]) - 1, Number(endMatch[3]));
  return Math.round((endMs - startMs) / MILLIS_PER_DAY);
}

function dateRangeNoteFor(trip: Trip, day: Day): string | undefined {
  for (const entry of activeNonIdeaEntries(trip, day.id)) {
    if (entry.kind !== ENTRY_KIND_LEG) {
      continue;
    }
    if (entry.date === undefined || entry.endDate === undefined || entry.endDate === entry.date) {
      continue;
    }
    const diff = dateDiffDays(entry.date, entry.endDate);
    if (diff === undefined || diff === 0) {
      continue;
    }
    const magnitude = Math.abs(diff);
    const unit = magnitude === SINGLE_DAY_COUNT ? DAY_UNIT_SINGULAR : DAY_UNIT_PLURAL;
    const sign = diff > 0 ? "+" : "-";
    return `${sign}${magnitude} ${unit} arrival`;
  }
  return undefined;
}

function formatDayCount(count: number): string {
  const unit = count === SINGLE_DAY_COUNT ? DAY_UNIT_SINGULAR : DAY_UNIT_PLURAL;
  return `${count} ${unit}`;
}

// Labels every day in order, numbering real days while skipping transit and bucket sections.
export function computeDayLabels(trip: Trip): Map<string, DayDisplayLabel> {
  const labels = new Map<string, DayDisplayLabel>();
  let nextDayNumber = FIRST_DAY_NUMBER;
  for (const day of trip.days) {
    const dateRangeNote = dateRangeNoteFor(trip, day);
    let label: DayDisplayLabel;
    if (day.kind === BUCKET_DAY_KIND) {
      label = {
        dayId: day.id,
        kind: KIND_BUCKET,
        dayNumber: null,
        shortLabel: SHORT_IDEAS,
        chipLabel: buildBucketChipLabel(day.title),
      };
    } else if (isTransitDay(trip, day)) {
      label = {
        dayId: day.id,
        kind: KIND_TRANSIT,
        dayNumber: null,
        shortLabel: SHORT_TRANSIT,
        chipLabel: buildTransitChipLabel(day.title),
      };
    } else {
      const dayNumber = nextDayNumber;
      nextDayNumber += 1;
      const shortLabel = `${DAY_LABEL_PREFIX}${dayNumber}`;
      label = {
        dayId: day.id,
        kind: KIND_DAY,
        dayNumber,
        shortLabel,
        chipLabel: buildDayChipLabel(shortLabel, day.title),
      };
    }
    if (dateRangeNote !== undefined) {
      label.dateRangeNote = dateRangeNote;
    }
    labels.set(day.id, label);
  }
  return labels;
}

// Summarizes scheduled days, nights and transit sections for trip headers.
export function tripDurationSummary(trip: Trip): {
  days: number;
  nights: number;
  transitDays: number;
  label: string;
} {
  const labels = computeDayLabels(trip);
  let days = 0;
  let transitDays = 0;
  for (const label of labels.values()) {
    if (label.kind === KIND_DAY) {
      days += 1;
      continue;
    }
    if (label.kind === KIND_TRANSIT) {
      transitDays += 1;
    }
  }
  const nights = Math.max(0, days - NIGHTS_OFFSET);
  const dayPart = formatDayCount(days);
  const label =
    transitDays > 0
      ? `${dayPart}${LABEL_SEPARATOR}${transitDays} ${TRANSIT_SUMMARY_UNIT}`
      : dayPart;
  return { days, nights, transitDays, label };
}

function localTodayIsoDate(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Picks the smart default day for execution & quick capture: today's matching
 * date when scheduled, otherwise the first non-transit scheduled day.
 */
export function defaultDayId(trip: Trip, todayIso: string = localTodayIsoDate()): string {
  const days = trip.days.filter((day) => day.kind !== BUCKET_DAY_KIND);
  if (days.length === 0) {
    return "";
  }
  const matching = days.find((day) => dayDate(trip, day.id) === todayIso);
  if (matching) {
    return matching.id;
  }
  const firstRegular = days.find((day) => !isTransitDay(trip, day));
  return firstRegular ? firstRegular.id : days[0]!.id;
}
