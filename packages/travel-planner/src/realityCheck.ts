import type { Entry, Place, Trip } from "./types.ts";
import { dayDate, isActiveEntry } from "./model.ts";

export type RealityIssueKind =
  | "closed-day"
  | "unverified-venue"
  | "stale-verification"
  | "deadline-urgent"
  | "deadline-overdue";

export type RealitySeverity = "error" | "warn" | "info";

export interface RealityIssue {
  id: string;
  kind: RealityIssueKind;
  severity: RealitySeverity;
  entryId: string;
  dayId?: string;
  placeId?: string;
  title: string;
  detail: string;
  suggestedAction: string;
}

export interface RealityCheckOptions {
  todayIso?: string;
  staleDays?: number;
}

export interface RealityCheckSummary {
  closedDays: number;
  deadlines: number;
  unverified: number;
  stale: number;
  verified: number;
}

export interface RealityCheckResult {
  issues: RealityIssue[];
  summary: RealityCheckSummary;
}

const DEFAULT_STALE_DAYS = 90;
const URGENT_DEADLINE_DAYS = 14;
const MS_PER_DAY = 86_400_000;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const WEEKDAY_SHORT_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAY_PLURAL_NAMES = [
  "Sundays",
  "Mondays",
  "Tuesdays",
  "Wednesdays",
  "Thursdays",
  "Fridays",
  "Saturdays",
] as const;

const WEEKDAY_TOKEN_MAP: Readonly<Record<string, number>> = {
  sun: 0,
  sunday: 0,
  sundays: 0,
  mon: 1,
  monday: 1,
  mondays: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  tuesdays: 2,
  wed: 3,
  wednesday: 3,
  wednesdays: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  thursdays: 4,
  fri: 5,
  friday: 5,
  fridays: 5,
  sat: 6,
  saturday: 6,
  saturdays: 6,
};

const WEEKDAY_PATTERN =
  "sundays?|mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sun|mon|tues?|wed|thurs?|thur|fri|sat";
const ORDINAL_QUALIFIER_RE =
  /(?:^|[\s,(])(?:first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th|every\s+other|alternate)\s*$/i;
const CLOSED_TRIGGER_RE = /\b(?:closed|except)\b(?:\s+on)?\s+/gi;
const LEADING_WEEKDAY_RE = new RegExp(`^(${WEEKDAY_PATTERN})\\b`, "i");
const RANGE_SEP_RE = /^(?:\s*(?:[-–—]|\bto\b|\bthrough\b|\bthru\b)\s*)/i;
const LIST_SEP_RE = /^(?:\s*(?:,|&|\/|\band\b)\s*)/i;
const OPEN_RANGE_RE = new RegExp(
  `\\b(${WEEKDAY_PATTERN})\\s*(?:[-–—]|\\bto\\b|\\bthrough\\b|\\bthru\\b)\\s*(${WEEKDAY_PATTERN})\\b`,
  "gi",
);
const DAILY_RE = /\b(?:daily|every\s*day|7\s*days|24\s*\/\s*7)\b/i;

const SEVERITY_RANK: Readonly<Record<RealitySeverity, number>> = {
  error: 0,
  warn: 1,
  info: 2,
};

function expandWeekdayRange(start: number, end: number): number[] {
  const result: number[] = [];
  let current = start;
  for (let step = 0; step < 7; step += 1) {
    result.push(current);
    if (current === end) {
      break;
    }
    current = (current + 1) % 7;
  }
  return result;
}

function sortedUniqueWeekdays(days: Iterable<number>): number[] {
  const unique = new Set<number>();
  for (const day of days) {
    if (Number.isInteger(day) && day >= 0 && day <= 6) {
      unique.add(day);
    }
  }
  return [...unique].sort((left, right) => left - right);
}

function isOrdinalModified(text: string, index: number): boolean {
  const prefix = text.slice(Math.max(0, index - 20), index);
  return ORDINAL_QUALIFIER_RE.test(prefix);
}

function parseClosedClauses(text: string): {
  closed: Set<number>;
  consumedRanges: [number, number][];
} {
  const closed = new Set<number>();
  const consumedRanges: [number, number][] = [];

  CLOSED_TRIGGER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CLOSED_TRIGGER_RE.exec(text)) !== null) {
    const startIndex = match.index;
    let cursor = match.index + match[0].length;
    let foundAny = false;

    while (cursor < text.length) {
      const slice = text.slice(cursor);
      const dayMatch = LEADING_WEEKDAY_RE.exec(slice);
      if (!dayMatch) {
        break;
      }
      const dayStart = cursor;
      const startDay = WEEKDAY_TOKEN_MAP[dayMatch[1].toLowerCase()];
      if (startDay === undefined) {
        break;
      }
      cursor += dayMatch[0].length;

      if (isOrdinalModified(text, dayStart)) {
        foundAny = true;
      } else {
        const rangeSep = RANGE_SEP_RE.exec(text.slice(cursor));
        if (rangeSep) {
          const endSlice = text.slice(cursor + rangeSep[0].length);
          const endMatch = LEADING_WEEKDAY_RE.exec(endSlice);
          const endDay = endMatch ? WEEKDAY_TOKEN_MAP[endMatch[1].toLowerCase()] : undefined;
          if (endMatch && endDay !== undefined) {
            for (const day of expandWeekdayRange(startDay, endDay)) {
              closed.add(day);
            }
            cursor += rangeSep[0].length + endMatch[0].length;
          } else {
            closed.add(startDay);
          }
        } else {
          closed.add(startDay);
        }
        foundAny = true;
      }

      const listSep = LIST_SEP_RE.exec(text.slice(cursor));
      if (!listSep) {
        break;
      }
      const afterSep = text.slice(cursor + listSep[0].length);
      if (!LEADING_WEEKDAY_RE.test(afterSep)) {
        break;
      }
      cursor += listSep[0].length;
    }

    if (foundAny) {
      consumedRanges.push([startIndex, cursor]);
    }
  }

  return { closed, consumedRanges };
}

function maskRanges(text: string, ranges: readonly [number, number][]): string {
  if (ranges.length === 0) {
    return text;
  }
  let output = "";
  let pos = 0;
  for (const [start, end] of ranges) {
    if (start > pos) {
      output += text.slice(pos, start);
    }
    output += " ".repeat(Math.max(0, end - start));
    pos = Math.max(pos, end);
  }
  if (pos < text.length) {
    output += text.slice(pos);
  }
  return output;
}

// Parses free-text opening hours into deduplicated sorted closed weekday indices (0=Sun..6=Sat).
export function parseClosedWeekdaysFromHoursNote(hoursNote: string): number[] {
  const text = hoursNote.trim();
  if (text === "") {
    return [];
  }

  const { closed, consumedRanges } = parseClosedClauses(text);
  const remainder = maskRanges(text, consumedRanges);

  // If the remaining text advertises daily/24-7 opening, no implicit closures exist.
  if (DAILY_RE.test(remainder)) {
    return sortedUniqueWeekdays(closed);
  }

  const openDays = new Set<number>();
  let hasOpenRange = false;
  OPEN_RANGE_RE.lastIndex = 0;
  let rangeMatch: RegExpExecArray | null;
  while ((rangeMatch = OPEN_RANGE_RE.exec(remainder)) !== null) {
    if (isOrdinalModified(remainder, rangeMatch.index)) {
      continue;
    }
    const startDay = WEEKDAY_TOKEN_MAP[rangeMatch[1].toLowerCase()];
    const endDay = WEEKDAY_TOKEN_MAP[rangeMatch[2].toLowerCase()];
    if (startDay === undefined || endDay === undefined) {
      continue;
    }
    hasOpenRange = true;
    for (const day of expandWeekdayRange(startDay, endDay)) {
      openDays.add(day);
    }
  }

  if (hasOpenRange) {
    // Include standalone weekdays mentioned alongside an open range (e.g. "Mon–Fri 9–5, Sat 10–2").
    const singleDayRe = new RegExp(`\\b(${WEEKDAY_PATTERN})\\b`, "gi");
    let dayMatch: RegExpExecArray | null;
    while ((dayMatch = singleDayRe.exec(remainder)) !== null) {
      if (isOrdinalModified(remainder, dayMatch.index)) {
        continue;
      }
      const day = WEEKDAY_TOKEN_MAP[dayMatch[1].toLowerCase()];
      if (day !== undefined) {
        openDays.add(day);
      }
    }
    for (let day = 0; day <= 6; day += 1) {
      if (!openDays.has(day)) {
        closed.add(day);
      }
    }
  }

  return sortedUniqueWeekdays(closed);
}

function validDateIso(value: string | undefined): string | undefined {
  if (value === undefined || !DATE_PATTERN.test(value)) {
    return undefined;
  }
  const ms = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(ms) ? value : undefined;
}

function utcNoonMs(dateIso: string): number {
  return Date.parse(`${dateIso}T12:00:00Z`);
}

function weekdayOfDate(dateIso: string): number {
  return new Date(`${dateIso}T12:00:00Z`).getUTCDay();
}

function dayDiff(targetIso: string, baseIso: string): number {
  return Math.round((utcNoonMs(targetIso) - utcNoonMs(baseIso)) / MS_PER_DAY);
}

function resolveEntryDate(trip: Trip, entry: Entry): string | undefined {
  const explicit = validDateIso(entry.date);
  if (explicit !== undefined) {
    return explicit;
  }
  if (entry.dayId === undefined) {
    return undefined;
  }
  const scheduled = dayDate(trip, entry.dayId);
  return validDateIso(scheduled === "" ? undefined : scheduled);
}

function bucketDayIds(trip: Trip): Set<string> {
  const ids = new Set<string>();
  for (const day of trip.days) {
    if (day.kind === "bucket") {
      ids.add(day.id);
    }
  }
  return ids;
}

function placeClosedDays(place: Place): number[] {
  const parsed = place.hoursNote ? parseClosedWeekdaysFromHoursNote(place.hoursNote) : [];
  return sortedUniqueWeekdays([...(place.closedDays ?? []), ...parsed]);
}

function formatClosedDayDetail(place: Place, dateIso: string, weekday: number): string {
  const plural = WEEKDAY_PLURAL_NAMES[weekday];
  const short = WEEKDAY_SHORT_NAMES[weekday];
  if (place.hoursNote) {
    return `${place.name} is closed on ${plural} (scheduled ${short} ${dateIso}; hours: ${place.hoursNote}).`;
  }
  return `${place.name} is closed on ${plural} (scheduled ${short} ${dateIso}).`;
}

// Returns a plain-language closed-day warning for a single entry, or null when open/unknown.
export function getEntryClosedDayWarning(trip: Trip, entry: Entry): string | null {
  if (entry.isIdea === true || !isActiveEntry(trip, entry)) {
    return null;
  }
  if (entry.dayId !== undefined && bucketDayIds(trip).has(entry.dayId)) {
    return null;
  }
  if (entry.placeId === undefined) {
    return null;
  }
  const place = trip.places.find((candidate) => candidate.id === entry.placeId);
  if (!place) {
    return null;
  }
  const resolvedDate = resolveEntryDate(trip, entry);
  if (!resolvedDate) {
    return null;
  }
  const weekday = weekdayOfDate(resolvedDate);
  if (!placeClosedDays(place).includes(weekday)) {
    return null;
  }
  return formatClosedDayDetail(place, resolvedDate, weekday);
}

function pluralDays(count: number): string {
  const abs = Math.abs(count);
  return `${abs} day${abs === 1 ? "" : "s"}`;
}

function makeBaseIssue(
  id: string,
  kind: RealityIssueKind,
  severity: RealitySeverity,
  entry: Entry,
  place: Place | undefined,
  title: string,
  detail: string,
  suggestedAction: string,
): RealityIssue {
  return {
    id,
    kind,
    severity,
    entryId: entry.id,
    ...(entry.dayId === undefined ? {} : { dayId: entry.dayId }),
    ...(place === undefined ? {} : { placeId: place.id }),
    title,
    detail,
    suggestedAction,
  };
}

// Audits active scheduled entries for closed-day conflicts, booking/cancellation deadlines, and venue verification freshness.
export function runPreFlightRealityCheck(
  trip: Trip,
  options: RealityCheckOptions = {},
): RealityCheckResult {
  const todayIso = validDateIso(options.todayIso) ?? new Date().toISOString().slice(0, 10);
  const staleDays =
    typeof options.staleDays === "number" &&
    Number.isFinite(options.staleDays) &&
    options.staleDays >= 0
      ? options.staleDays
      : DEFAULT_STALE_DAYS;

  const buckets = bucketDayIds(trip);
  const placesById = new Map(trip.places.map((place) => [place.id, place]));
  const closedDaysByPlaceId = new Map<string, number[]>();
  for (const place of trip.places) {
    closedDaysByPlaceId.set(place.id, placeClosedDays(place));
  }

  const issues: RealityIssue[] = [];
  const summary: RealityCheckSummary = {
    closedDays: 0,
    deadlines: 0,
    unverified: 0,
    stale: 0,
    verified: 0,
  };

  for (const entry of trip.entries) {
    if (entry.isIdea === true || !isActiveEntry(trip, entry)) {
      continue;
    }
    if (entry.dayId !== undefined && buckets.has(entry.dayId)) {
      continue;
    }

    const place = entry.placeId === undefined ? undefined : placesById.get(entry.placeId);

    // 1. Closed-day conflict check.
    if (place !== undefined) {
      const resolvedDate = resolveEntryDate(trip, entry);
      if (resolvedDate !== undefined) {
        const weekday = weekdayOfDate(resolvedDate);
        const closed = closedDaysByPlaceId.get(place.id) ?? [];
        if (closed.includes(weekday)) {
          summary.closedDays += 1;
          issues.push(
            makeBaseIssue(
              `closed-day:${entry.id}`,
              "closed-day",
              "error",
              entry,
              place,
              `${place.name} closed on ${WEEKDAY_PLURAL_NAMES[weekday]}`,
              formatClosedDayDetail(place, resolvedDate, weekday),
              "Move this visit to an open day or swap with another scheduled stop.",
            ),
          );
        }
      }
    }

    // 2. Booking deadline check (only when not yet booked).
    const bookBy = validDateIso(entry.bookBy);
    if (bookBy !== undefined && entry.booked !== true) {
      const remaining = dayDiff(bookBy, todayIso);
      if (remaining < 0) {
        summary.deadlines += 1;
        issues.push(
          makeBaseIssue(
            `deadline-overdue:bookBy:${entry.id}`,
            "deadline-overdue",
            "error",
            entry,
            place,
            `Booking overdue: ${entry.title}`,
            `Booking deadline for "${entry.title}" passed ${pluralDays(remaining)} ago (${bookBy}).`,
            "Check availability immediately, book it, or pick an alternative.",
          ),
        );
      } else if (remaining <= URGENT_DEADLINE_DAYS) {
        summary.deadlines += 1;
        const when = remaining === 0 ? "is today" : `is in ${pluralDays(remaining)}`;
        issues.push(
          makeBaseIssue(
            `deadline-urgent:bookBy:${entry.id}`,
            "deadline-urgent",
            "warn",
            entry,
            place,
            `Book soon: ${entry.title}`,
            `Booking deadline for "${entry.title}" ${when} (${bookBy}).`,
            "Confirm the reservation and mark this entry as booked.",
          ),
        );
      }
    }

    // 3. Free-cancellation deadline check.
    const cancelBy = validDateIso(entry.cancelBy);
    if (cancelBy !== undefined) {
      const remaining = dayDiff(cancelBy, todayIso);
      if (remaining < 0) {
        summary.deadlines += 1;
        issues.push(
          makeBaseIssue(
            `deadline-overdue:cancelBy:${entry.id}`,
            "deadline-overdue",
            "error",
            entry,
            place,
            `Cancellation cutoff passed: ${entry.title}`,
            `Free-cancellation deadline for "${entry.title}" passed ${pluralDays(remaining)} ago (${cancelBy}).`,
            "Review booking terms before making changes to this day.",
          ),
        );
      } else if (remaining <= URGENT_DEADLINE_DAYS) {
        summary.deadlines += 1;
        const when = remaining === 0 ? "is today" : `is in ${pluralDays(remaining)}`;
        issues.push(
          makeBaseIssue(
            `deadline-urgent:cancelBy:${entry.id}`,
            "deadline-urgent",
            "warn",
            entry,
            place,
            `Cancel cutoff soon: ${entry.title}`,
            `Free-cancellation deadline for "${entry.title}" ${when} (${cancelBy}).`,
            "Confirm you are keeping this booking or cancel before the deadline.",
          ),
        );
      }
    }

    // 4. Venue verification freshness for mapped visit/meal stops.
    if (place !== undefined && (entry.kind === "visit" || entry.kind === "meal")) {
      const verifiedAt = validDateIso(place.verifiedAt);
      if (verifiedAt === undefined) {
        summary.unverified += 1;
        const action = place.officialUrl
          ? `Check official hours at ${place.officialUrl} and record verifiedAt.`
          : "Verify current opening hours on the official site and record verifiedAt.";
        issues.push(
          makeBaseIssue(
            `unverified-venue:${entry.id}`,
            "unverified-venue",
            "info",
            entry,
            place,
            `Unverified hours: ${place.name}`,
            `${place.name} has no recorded verification date for hours or closures.`,
            action,
          ),
        );
      } else {
        const ageDays = dayDiff(todayIso, verifiedAt);
        if (ageDays > staleDays) {
          summary.stale += 1;
          issues.push(
            makeBaseIssue(
              `stale-verification:${entry.id}`,
              "stale-verification",
              "info",
              entry,
              place,
              `Stale verification: ${place.name}`,
              `${place.name} was last verified ${pluralDays(ageDays)} ago (${verifiedAt}), older than ${staleDays} days.`,
              place.officialUrl
                ? `Re-check ${place.officialUrl} and refresh verifiedAt.`
                : "Re-check official opening hours and refresh verifiedAt.",
            ),
          );
        } else {
          summary.verified += 1;
        }
      }
    }
  }

  issues.sort((left, right) => {
    const rankDiff = SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity];
    if (rankDiff !== 0) {
      return rankDiff;
    }
    return left.id.localeCompare(right.id);
  });

  return { issues, summary };
}
