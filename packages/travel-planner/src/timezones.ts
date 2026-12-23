// Pure timezone and flight-leg timing helpers backed by Intl.DateTimeFormat only.

const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const MINUTES_PER_HOUR = 60;
const MAX_LEG_DURATION_HOURS = 48;
const MAX_LEG_DURATION_MIN = MAX_LEG_DURATION_HOURS * MINUTES_PER_HOUR;
const MAX_OFFSET_REFINEMENTS = 3;
const MAX_INFERRED_DAY_SHIFT = 2;
const DEFAULT_TIME_ZONE = "UTC";
const PARTS_LOCALE = "en-US";
const SHORT_ZONE_LOCALES = [
  "en-AU",
  "en-GB",
  "en-US",
  "en-NZ",
  "en-SG",
  "ja-JP",
] as const;
const SHORT_LABEL_PATTERN = /^[A-Za-z]{2,6}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(\d{1,2}):(\d{2})$/;
const MIN_MONTH = 1;
const MAX_MONTH = 12;
const MIN_DAY = 1;
const MAX_DAY = 31;
const MIN_HOUR = 0;
const MAX_HOUR = 23;
const MIN_MINUTE = 0;
const MAX_MINUTE = 59;
const CITY_SEPARATOR = "/";
const CITY_WORD_SEPARATOR = "_";
const NEGATIVE_SIGN = "-";
const POSITIVE_SIGN = "+";

const PARTS_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
};

// San Francisco shares America/Los_Angeles in the IANA database, so the list keeps one entry for the pair.
export const COMMON_TIMEZONES: readonly string[] = [
  "Australia/Sydney",
  "Australia/Melbourne",
  "Pacific/Auckland",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Asia/Singapore",
  "Asia/Bangkok",
  "Asia/Hong_Kong",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Amsterdam",
  "Europe/Zurich",
  "Europe/Vienna",
  "Europe/Budapest",
  "Europe/Belgrade",
  "Europe/Sofia",
  "Europe/Istanbul",
  "America/New_York",
  "America/Los_Angeles",
  "America/Chicago",
  "America/Vancouver",
  "UTC",
];

export interface FlightDurationInfo {
  durationMin: number;
  dayShift: number;
  departureZoneLabel: string;
  arrivalZoneLabel: string;
  invalidOrder: boolean;
  formatted: string;
  dayShiftLabel: string;
}

interface DateParts {
  year: number;
  month: number;
  day: number;
}

interface TimeParts {
  hour: number;
  minute: number;
}

interface ResolvedArrival {
  arrivalUtcMs: number;
  arrivalDateParts: DateParts;
}

interface DateTimeValues {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function buildUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime();
}

function buildPartsFormatter(zone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat(PARTS_LOCALE, {
      ...PARTS_OPTIONS,
      timeZone: zone,
    });
  } catch {
    return null;
  }
}

function readDateTimeValues(
  parts: Intl.DateTimeFormatPart[],
): DateTimeValues | null {
  const fields = new Map<string, string>();
  for (const part of parts) {
    fields.set(part.type, part.value);
  }

  const year = Number(fields.get("year"));
  const month = Number(fields.get("month"));
  const day = Number(fields.get("day"));
  const hour = Number(fields.get("hour"));
  const minute = Number(fields.get("minute"));
  const second = Number(fields.get("second"));
  if (
    !Number.isFinite(year) ||
    !Number.isFinite(month) ||
    !Number.isFinite(day) ||
    !Number.isFinite(hour) ||
    !Number.isFinite(minute) ||
    !Number.isFinite(second)
  ) {
    return null;
  }
  return { year, month, day, hour, minute, second };
}

function parseDateParts(date: string): DateParts | null {
  const match = DATE_PATTERN.exec(date.trim());
  if (match === null) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    month < MIN_MONTH ||
    month > MAX_MONTH ||
    day < MIN_DAY ||
    day > MAX_DAY
  ) {
    return null;
  }

  // Round-trip through a UTC date to reject calendar overflows such as February 30.
  const check = new Date(buildUtcMs(year, month, day, 0, 0, 0));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function parseTimeParts(time: string): TimeParts | null {
  const match = TIME_PATTERN.exec(time.trim());
  if (match === null) {
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (
    hour < MIN_HOUR ||
    hour > MAX_HOUR ||
    minute < MIN_MINUTE ||
    minute > MAX_MINUTE
  ) {
    return null;
  }
  return { hour, minute };
}

function addDaysToDateParts(parts: DateParts, days: number): DateParts {
  const shifted = new Date(
    buildUtcMs(parts.year, parts.month, parts.day, 0, 0, 0) + days * MS_PER_DAY,
  );
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function calendarDayNumber(parts: DateParts): number {
  return buildUtcMs(parts.year, parts.month, parts.day, 0, 0, 0) / MS_PER_DAY;
}

function convertLocalToUtcMs(
  dateParts: DateParts,
  timeParts: TimeParts,
  zone: string,
): number | null {
  const naiveUtcMs = buildUtcMs(
    dateParts.year,
    dateParts.month,
    dateParts.day,
    timeParts.hour,
    timeParts.minute,
    0,
  );
  let offsetMin = zoneOffsetMinutes(zone, naiveUtcMs);
  if (offsetMin === null) {
    return null;
  }

  let candidateUtcMs = naiveUtcMs - offsetMin * MS_PER_MINUTE;
  for (let pass = 0; pass < MAX_OFFSET_REFINEMENTS; pass++) {
    const refinedOffsetMin = zoneOffsetMinutes(zone, candidateUtcMs);
    if (refinedOffsetMin === null) {
      return null;
    }
    if (refinedOffsetMin === offsetMin) {
      return candidateUtcMs;
    }

    // Recompute with the offset at the candidate instant to converge across DST boundaries.
    offsetMin = refinedOffsetMin;
    candidateUtcMs = naiveUtcMs - offsetMin * MS_PER_MINUTE;
  }
  return candidateUtcMs;
}

function formatDurationMinutes(totalMinutes: number): string {
  const rounded = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(rounded / MINUTES_PER_HOUR);
  const remainder = rounded % MINUTES_PER_HOUR;
  if (hours === 0) {
    return `${remainder}m`;
  }
  if (remainder === 0) {
    return `${hours}h`;
  }
  return `${hours}h ${remainder}m`;
}

function formatDayShift(dayShift: number): string {
  if (dayShift === 0) {
    return "";
  }

  const magnitude = Math.abs(dayShift);
  const unit = magnitude === 1 ? "day" : "days";
  const sign = dayShift > 0 ? POSITIVE_SIGN : NEGATIVE_SIGN;
  return `${sign}${magnitude} ${unit}`;
}

function readShortZoneLabel(
  locale: string,
  zone: string,
  utcMs: number,
): string | null {
  try {
    const formatter = new Intl.DateTimeFormat(locale, {
      timeZone: zone,
      timeZoneName: "short",
    });
    const parts = formatter.formatToParts(new Date(utcMs));
    for (const part of parts) {
      if (part.type !== "timeZoneName") {
        continue;
      }
      if (SHORT_LABEL_PATTERN.test(part.value)) {
        return part.value;
      }
      return null;
    }
  } catch {
    return null;
  }
  return null;
}

function cityFallbackForZone(zone: string): string {
  const segments = zone.split(CITY_SEPARATOR);
  const city = segments[segments.length - 1];
  if (city.length === 0) {
    return zone;
  }
  return city.replaceAll(CITY_WORD_SEPARATOR, " ");
}

export function zoneOffsetMinutes(zone: string, utcMs: number): number | null {
  if (!Number.isFinite(utcMs)) {
    return null;
  }

  const formatter = buildPartsFormatter(zone);
  if (formatter === null) {
    return null;
  }

  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatter.formatToParts(new Date(utcMs));
  } catch {
    return null;
  }

  const values = readDateTimeValues(parts);
  if (values === null) {
    return null;
  }

  const localAsUtcMs = buildUtcMs(
    values.year,
    values.month,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  const wholeSecondUtcMs = Math.floor(utcMs / MS_PER_SECOND) * MS_PER_SECOND;
  return Math.round((localAsUtcMs - wholeSecondUtcMs) / MS_PER_MINUTE);
}

export function localToUtcMs(
  date: string,
  time: string,
  zone?: string,
): number | null {
  const dateParts = parseDateParts(date);
  const timeParts = parseTimeParts(time);
  if (dateParts === null || timeParts === null) {
    return null;
  }

  const zoneName = zone ?? DEFAULT_TIME_ZONE;
  return convertLocalToUtcMs(dateParts, timeParts, zoneName);
}

export function formatZoneShort(zone: string, utcMs?: number): string {
  const instant = utcMs ?? Date.now();
  if (zoneOffsetMinutes(zone, instant) === null) {
    return zone.length > 0 ? zone : DEFAULT_TIME_ZONE;
  }

  for (const locale of SHORT_ZONE_LOCALES) {
    const label = readShortZoneLabel(locale, zone, instant);
    if (label !== null) {
      return label;
    }
  }
  return cityFallbackForZone(zone);
}

function resolveArrival(
  endDate: string | undefined,
  departureDateParts: DateParts,
  arrivalTimeParts: TimeParts,
  arrivalZone: string,
  departureUtcMs: number,
): ResolvedArrival | null {
  if (endDate !== undefined) {
    const explicitDateParts = parseDateParts(endDate);
    if (explicitDateParts === null) {
      return null;
    }
    const arrivalUtcMs = convertLocalToUtcMs(
      explicitDateParts,
      arrivalTimeParts,
      arrivalZone,
    );
    if (arrivalUtcMs === null) {
      return null;
    }
    return { arrivalUtcMs, arrivalDateParts: explicitDateParts };
  }

  // Pick the earliest departure-day-or-later calendar date whose local arrival is not before departure.
  let lastCandidate: ResolvedArrival | null = null;
  for (let shift = 0; shift <= MAX_INFERRED_DAY_SHIFT; shift++) {
    const candidateDateParts = addDaysToDateParts(departureDateParts, shift);
    const arrivalUtcMs = convertLocalToUtcMs(
      candidateDateParts,
      arrivalTimeParts,
      arrivalZone,
    );
    if (arrivalUtcMs === null) {
      return null;
    }
    lastCandidate = { arrivalUtcMs, arrivalDateParts: candidateDateParts };
    if (arrivalUtcMs >= departureUtcMs) {
      return lastCandidate;
    }
  }
  return lastCandidate;
}

export function computeLegTiming(input: {
  date?: string;
  time?: string;
  zone?: string;
  endDate?: string;
  endTime?: string;
  endZone?: string;
}): FlightDurationInfo | null {
  if (
    input.date === undefined ||
    input.time === undefined ||
    input.endTime === undefined
  ) {
    return null;
  }

  const departureDateParts = parseDateParts(input.date);
  const departureTimeParts = parseTimeParts(input.time);
  const arrivalTimeParts = parseTimeParts(input.endTime);
  if (
    departureDateParts === null ||
    departureTimeParts === null ||
    arrivalTimeParts === null
  ) {
    return null;
  }

  const departureZone = input.zone ?? DEFAULT_TIME_ZONE;
  const arrivalZone = input.endZone ?? input.zone ?? DEFAULT_TIME_ZONE;
  const departureUtcMs = convertLocalToUtcMs(
    departureDateParts,
    departureTimeParts,
    departureZone,
  );
  if (departureUtcMs === null) {
    return null;
  }

  const resolved = resolveArrival(
    input.endDate,
    departureDateParts,
    arrivalTimeParts,
    arrivalZone,
    departureUtcMs,
  );
  if (resolved === null) {
    return null;
  }

  const durationMin = Math.round(
    (resolved.arrivalUtcMs - departureUtcMs) / MS_PER_MINUTE,
  );
  const dayShift =
    calendarDayNumber(resolved.arrivalDateParts) -
    calendarDayNumber(departureDateParts);
  const invalidOrder = durationMin <= 0 || durationMin > MAX_LEG_DURATION_MIN;
  return {
    durationMin,
    dayShift,
    departureZoneLabel: formatZoneShort(departureZone, departureUtcMs),
    arrivalZoneLabel: formatZoneShort(arrivalZone, resolved.arrivalUtcMs),
    invalidOrder,
    formatted: formatDurationMinutes(durationMin),
    dayShiftLabel: formatDayShift(dayShift),
  };
}
