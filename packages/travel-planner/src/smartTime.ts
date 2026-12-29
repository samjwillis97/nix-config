import { en as chrono } from "chrono-node";
import parseDuration from "parse-duration";
import { COMMON_CURRENCIES, currencyDigits } from "./fx.ts";

type SmartTokenKind = "date" | "time" | "datetime" | "duration";

export interface SmartToken {
  id: string;
  key: string;
  kind: SmartTokenKind;
  start: number;
  end: number;
  raw: string;
  date?: string;
  time?: string;
  endTime?: string;
  durationMin?: number;
  label: string;
  confidence: "certain" | "ambiguous";
  dismissed: boolean;
}

export interface SmartParseResult {
  raw: string;
  tokens: SmartToken[];
  activeTokens: SmartToken[];
  cleanTitle: string;
  date?: string;
  time?: string;
  endTime?: string;
  durationMin?: number;
}

const MS_PER_MINUTE = 60_000;
const MIN_DURATION_MIN = 1;
const MAX_DURATION_MIN = 1440;
const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 1440;
const HALF_HOUR_MIN = 30;
const PAD_LENGTH = 2;

const DURATION_NUMBER = String.raw`\d+(?:\.\d+)?`;
const DURATION_UNITS = String.raw`hours?|hrs?|h|minutes?|mins?|m`;
const DURATION_PART = String.raw`${DURATION_NUMBER}\s*(?:${DURATION_UNITS})`;
const DURATION_EXPR = String.raw`${DURATION_PART}(?:\s*(?:and\s+)?${DURATION_PART})*`;
const DURATION_HALF_HOUR = String.raw`half\s+(?:an?\s+)?(?:hours?|hrs?)`;
const DURATION_BODY = String.raw`(?:${DURATION_EXPR}|${DURATION_HALF_HOUR})`;
const DURATION_PREFIX = String.raw`(?:(?:for\s+)|(?:[~≈]\s*))?`;
const DURATION_PATTERN_SOURCE = String.raw`(?<![\p{L}\p{N}])${DURATION_PREFIX}(${DURATION_BODY})(?![\p{L}\p{N}])`;
const DURATION_PATTERN_FLAGS = "giu";
const HALF_HOUR_PATTERN = /^half\b/i;

// Currency symbols and codes recognized inside free-form entry text.
const CURRENCY_SYMBOLS: Record<string, string> = {
  "€": "EUR",
  $: "USD",
  "¥": "JPY",
  "£": "GBP",
};
const CURRENCY_CODES = COMMON_CURRENCIES.join("|");
const COST_NUMBER_SOURCE = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const COST_EXPR_SOURCE = String.raw`${COST_NUMBER_SOURCE}(?:[ \t]*[+\-*/×÷][ \t]*${COST_NUMBER_SOURCE}(?![\p{L}\p{N}:]))*`;
const INLINE_COST_PATTERN_SOURCE = String.raw`(?<![\p{L}\p{N}])(?:([€$¥£])\s*|(${CURRENCY_CODES})\s+)(${COST_EXPR_SOURCE})(?![\p{L}\p{N}])`;
const INLINE_COST_PATTERN_FLAGS = "giu";
const COST_TOKEN_PATTERN = /(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[+\-*/×÷]/g;

const TODAY_WORDS_PATTERN = /\b(?:today|tomorrow|tonight|yesterday)\b/i;
const VAGUE_WORD_PATTERN = /\b(?:next|sometime|soon|later|around|roughly|maybe|someday)\b/i;
const LEADING_PREPOSITION_PATTERN = /(?:^|\s)((?:at|on)\s+)$/i;
const WHITESPACE_PATTERN = /\s+/g;
const UNICODE_WORD_CHAR_PATTERN = /[\p{L}\p{N}]/u;
const LEADING_SEPARATOR_PATTERN = /^[\s,;:\-–—]+/u;
const TRAILING_SEPARATOR_PATTERN = /[\s,;:\-–—]+$/u;
const TRAILING_CONNECTOR_PATTERN = /\s+(?:at|on|for|in|by)$/i;

const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

interface DurationMatch {
  start: number;
  end: number;
  durationMin: number;
}

interface TokenFields {
  kind: SmartTokenKind;
  start: number;
  end: number;
  raw: string;
  label: string;
  confidence: "certain" | "ambiguous";
  dismissed: boolean;
  date?: string;
  time?: string;
  endTime?: string;
  durationMin?: number;
}

function pad2(value: number): string {
  return String(value).padStart(PAD_LENGTH, "0");
}

function formatDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatMinutesOfDay(totalMinutes: number): string {
  const normalized = ((totalMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / MINUTES_PER_HOUR);
  const minutes = normalized % MINUTES_PER_HOUR;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

function formatTime(date: Date): string {
  return formatMinutesOfDay(date.getHours() * MINUTES_PER_HOUR + date.getMinutes());
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  copy.setDate(copy.getDate() + days);
  return copy;
}

function normalizeTokenRaw(raw: string): string {
  return raw.trim().toLowerCase().replace(WHITESPACE_PATTERN, " ");
}

function tokenKey(kind: SmartTokenKind, raw: string, occurrence = 0): string {
  return `${kind}:${normalizeTokenRaw(raw)}:${occurrence}`;
}

function hasWholeWordBoundaries(raw: string, start: number, end: number): boolean {
  if (start > 0 && UNICODE_WORD_CHAR_PATTERN.test(raw[start - 1])) {
    return false;
  }
  if (end < raw.length && UNICODE_WORD_CHAR_PATTERN.test(raw[end])) {
    return false;
  }
  return true;
}

export function formatDurationCompact(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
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

export interface InlineCost {
  costMinor: number;
  costCurrency: string;
  start: number;
  end: number;
  raw: string;
}

function minorUnitsFromDecimalText(amountText: string, currency: string): number | null {
  const digits = currencyDigits(currency);
  const normalized = amountText.replace(/,/g, "");
  const [wholePart, fractionPart = ""] = normalized.split(".");
  if (fractionPart.length > digits) {
    return null;
  }
  const minor = Number(`${wholePart}${fractionPart.padEnd(digits, "0")}`);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  return minor;
}

// Evaluates simple positive arithmetic expressions (+, -, *, /, ×, ÷) with standard precedence and no eval.
function evaluateArithmeticMinorUnits(exprText: string, currency: string): number | null {
  const tokens = exprText.match(COST_TOKEN_PATTERN);
  if (tokens === null || tokens.length === 0) {
    return null;
  }
  if (tokens.length === 1) {
    return minorUnitsFromDecimalText(tokens[0], currency);
  }
  // Expect alternating number, operator, number...
  if (tokens.length % 2 === 0) {
    return null;
  }
  const values: number[] = [];
  const addOps: ("+" | "-")[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const rawNum = tokens[i].replace(/,/g, "");
    const value = Number(rawNum);
    if (!Number.isFinite(value) || value < 0) {
      return null;
    }
    if (i === 0) {
      values.push(value);
      continue;
    }
    const op = tokens[i - 1];
    if (op === "*" || op === "×") {
      const prev = values.pop()!;
      values.push(prev * value);
    } else if (op === "/" || op === "÷") {
      if (value === 0) {
        return null;
      }
      const prev = values.pop()!;
      values.push(prev / value);
    } else if (op === "+" || op === "-") {
      addOps.push(op);
      values.push(value);
    } else {
      return null;
    }
  }
  let total = values[0];
  for (let i = 0; i < addOps.length; i += 1) {
    total = addOps[i] === "+" ? total + values[i + 1] : total - values[i + 1];
  }
  if (!Number.isFinite(total) || total < 0) {
    return null;
  }
  const digits = currencyDigits(currency);
  const minor = Math.round(total * 10 ** digits);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return null;
  }
  return minor;
}

// Parses the first inline currency cost or arithmetic expression such as "¥2,000", "AUD 120", or "€45*2".
export function parseInlineCost(text: string): InlineCost | null {
  const pattern = new RegExp(INLINE_COST_PATTERN_SOURCE, INLINE_COST_PATTERN_FLAGS);
  for (const match of text.matchAll(pattern)) {
    const raw = match[0];
    const start = match.index ?? 0;
    const end = start + raw.length;
    const amountText = match[3];
    const currency =
      match[1] !== undefined ? (CURRENCY_SYMBOLS[match[1]] ?? "") : match[2].toUpperCase();
    if (currency === "" || amountText === undefined) {
      continue;
    }
    const costMinor = evaluateArithmeticMinorUnits(amountText, currency);
    if (costMinor === null) {
      continue;
    }
    return {
      costMinor,
      costCurrency: currency,
      start,
      end,
      raw,
    };
  }
  return null;
}

// Removes a parsed inline cost span from a title while tidying surrounding spaces/separators.
// Returns an empty string when the entire title consisted of the cost token.
export function stripInlineCost(text: string, cost: InlineCost): string {
  const before = text.slice(0, cost.start);
  const after = text.slice(cost.end);
  const merged = `${before} ${after}`.replace(WHITESPACE_PATTERN, " ").trim();
  return trimEdgeText(merged);
}

function normalizeDurationMinutes(body: string): number | null {
  if (HALF_HOUR_PATTERN.test(body)) {
    return HALF_HOUR_MIN;
  }

  const ms = parseDuration(body);
  if (ms === null || !Number.isFinite(ms)) {
    return null;
  }

  const minutes = Math.round(ms / MS_PER_MINUTE);
  if (minutes < MIN_DURATION_MIN || minutes > MAX_DURATION_MIN) {
    return null;
  }
  return minutes;
}

function findDurationMatches(raw: string): DurationMatch[] {
  const pattern = new RegExp(DURATION_PATTERN_SOURCE, DURATION_PATTERN_FLAGS);
  const matches: DurationMatch[] = [];

  for (const match of raw.matchAll(pattern)) {
    const text = match[0];
    const body = match[1];
    const start = match.index ?? 0;
    const end = start + text.length;
    const durationMin = normalizeDurationMinutes(body);
    if (durationMin === null) {
      continue;
    }
    matches.push({ start, end, durationMin });
  }
  return matches;
}

function maskSpans(raw: string, spans: ReadonlyArray<DurationMatch>): string {
  let masked = raw;
  for (const span of spans) {
    const blanks = " ".repeat(span.end - span.start);
    masked = masked.slice(0, span.start) + blanks + masked.slice(span.end);
  }
  return masked;
}

function overlapsAny(start: number, end: number, spans: ReadonlyArray<DurationMatch>): boolean {
  return spans.some((span) => {
    return start < span.end && end > span.start;
  });
}

function absorbLeadingPreposition(raw: string, start: number): number {
  const before = raw.slice(0, start);
  const match = before.match(LEADING_PREPOSITION_PATTERN);
  if (match === null) {
    return start;
  }
  return start - match[1].length;
}

function dateLabelFor(date: Date, refDate: Date): string {
  const dateText = formatDate(date);
  if (dateText === formatDate(refDate)) {
    return "Today";
  }
  if (dateText === formatDate(addDays(refDate, 1))) {
    return "Tomorrow";
  }
  if (dateText === formatDate(addDays(refDate, -1))) {
    return "Yesterday";
  }
  return `${WEEKDAYS_SHORT[date.getDay()]} ${date.getDate()} ${MONTHS_SHORT[date.getMonth()]}`;
}

function buildToken(fields: TokenFields): SmartToken {
  const key = tokenKey(fields.kind, fields.raw);
  const token: SmartToken = {
    id: key,
    key,
    kind: fields.kind,
    start: fields.start,
    end: fields.end,
    raw: fields.raw,
    label: fields.label,
    confidence: fields.confidence,
    dismissed: fields.dismissed,
  };
  if (fields.date !== undefined) {
    token.date = fields.date;
  }
  if (fields.time !== undefined) {
    token.time = fields.time;
  }
  if (fields.endTime !== undefined) {
    token.endTime = fields.endTime;
  }
  if (fields.durationMin !== undefined) {
    token.durationMin = fields.durationMin;
  }
  return token;
}

function buildDurationToken(raw: string, match: DurationMatch): SmartToken {
  const tokenRaw = raw.slice(match.start, match.end);
  return buildToken({
    kind: "duration",
    start: match.start,
    end: match.end,
    raw: tokenRaw,
    label: `~${formatDurationCompact(match.durationMin)}`,
    confidence: "certain",
    dismissed: false,
    durationMin: match.durationMin,
  });
}

function buildChronoToken(
  raw: string,
  refDate: Date,
  result: chrono.ParsedResult,
): SmartToken | null {
  const start = absorbLeadingPreposition(raw, result.index);
  const end = result.index + result.text.length;
  const tokenRaw = raw.slice(start, end);
  const startDate = result.start.date();

  const hasDate =
    result.start.isCertain("day") ||
    result.start.isCertain("month") ||
    result.start.isCertain("weekday") ||
    TODAY_WORDS_PATTERN.test(result.text);
  const hasTime = result.start.isCertain("hour");
  if (!hasDate && !hasTime) {
    return null;
  }

  const date = hasDate ? formatDate(startDate) : undefined;
  const time = hasTime ? formatTime(startDate) : undefined;
  const endTime = result.end?.isCertain("hour") ? formatTime(result.end.date()) : undefined;

  let kind: SmartTokenKind = "date";
  if (hasDate && hasTime) {
    kind = "datetime";
  } else if (hasTime) {
    kind = "time";
  }

  const timeLabel =
    time === undefined ? undefined : endTime === undefined ? time : `${time}–${endTime}`;
  let label = dateLabelFor(startDate, refDate);
  if (kind === "time") {
    label = timeLabel ?? label;
  } else if (kind === "datetime") {
    label = `${dateLabelFor(startDate, refDate)} ${timeLabel ?? ""}`.trim();
  }

  return buildToken({
    kind,
    start,
    end,
    raw: tokenRaw,
    label,
    confidence: VAGUE_WORD_PATTERN.test(tokenRaw) ? "ambiguous" : "certain",
    dismissed: false,
    date,
    time,
    endTime,
  });
}

function trimEdgeText(text: string): string {
  let current = text.replace(LEADING_SEPARATOR_PATTERN, "").trim();
  let previous = "";
  while (current !== previous) {
    previous = current;
    current = current.replace(TRAILING_SEPARATOR_PATTERN, "");
    current = current.replace(TRAILING_CONNECTOR_PATTERN, "");
    current = current.trim();
  }
  return current;
}

function computeCleanTitle(raw: string, activeTokens: ReadonlyArray<SmartToken>): string {
  if (activeTokens.length === 0) {
    return raw.trim();
  }

  const sorted = [...activeTokens].sort((left, right) => {
    return left.start - right.start;
  });
  let cursor = 0;
  let stripped = "";

  for (const token of sorted) {
    if (token.start > cursor) {
      stripped += raw.slice(cursor, token.start);
    }
    if (token.end > cursor) {
      cursor = token.end;
    }
  }
  if (cursor < raw.length) {
    stripped += raw.slice(cursor);
  }

  const collapsed = stripped.replace(WHITESPACE_PATTERN, " ").trim();
  const cleaned = trimEdgeText(collapsed);
  if (cleaned.length === 0) {
    return raw.trim();
  }
  return cleaned;
}

function parseTimeToMinutes(time: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time);
  if (match === null) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) {
    return null;
  }
  return hours * MINUTES_PER_HOUR + minutes;
}

function summarize(tokens: ReadonlyArray<SmartToken>): {
  date?: string;
  time?: string;
  endTime?: string;
  durationMin?: number;
} {
  let date: string | undefined;
  let time: string | undefined;
  let endTime: string | undefined;
  let durationMin: number | undefined;

  for (const token of tokens) {
    if (date === undefined && token.date !== undefined) {
      date = token.date;
    }
    if (time === undefined && token.time !== undefined) {
      time = token.time;
    }
    if (endTime === undefined && token.endTime !== undefined) {
      endTime = token.endTime;
    }
    if (durationMin === undefined && token.durationMin !== undefined) {
      durationMin = token.durationMin;
    }
  }

  if (time !== undefined && durationMin !== undefined && endTime === undefined) {
    const startMinutes = parseTimeToMinutes(time);
    if (startMinutes !== null) {
      endTime = formatMinutesOfDay(startMinutes + durationMin);
    }
  }

  const summary: {
    date?: string;
    time?: string;
    endTime?: string;
    durationMin?: number;
  } = {};
  if (date !== undefined) {
    summary.date = date;
  }
  if (time !== undefined) {
    summary.time = time;
  }
  if (endTime !== undefined) {
    summary.endTime = endTime;
  }
  if (durationMin !== undefined) {
    summary.durationMin = durationMin;
  }
  return summary;
}

export function parseSmartInput(
  raw: string,
  refDate?: Date,
  dismissedKeys?: ReadonlySet<string>,
): SmartParseResult {
  const reference = refDate ?? new Date();
  const durationMatches = findDurationMatches(raw);
  const masked = maskSpans(raw, durationMatches);
  const chronoResults = chrono.parse(masked, reference, { forwardDate: true });
  const tokens: SmartToken[] = [];

  for (const match of durationMatches) {
    tokens.push(buildDurationToken(raw, match));
  }

  for (const result of chronoResults) {
    const rawStart = result.index;
    const rawEnd = rawStart + result.text.length;
    if (!hasWholeWordBoundaries(raw, rawStart, rawEnd)) {
      continue;
    }
    if (overlapsAny(rawStart, rawEnd, durationMatches)) {
      continue;
    }
    const token = buildChronoToken(raw, reference, result);
    if (token === null) {
      continue;
    }
    if (overlapsAny(token.start, token.end, durationMatches)) {
      continue;
    }
    tokens.push(token);
  }

  tokens.sort((left, right) => {
    return left.start - right.start;
  });

  // Assign resilient occurrence-based keys after sorting so prepending text never un-dismisses a token.
  const occurrences = new Map<string, number>();
  for (const token of tokens) {
    const base = `${token.kind}:${normalizeTokenRaw(token.raw)}`;
    const occurrence = occurrences.get(base) ?? 0;
    occurrences.set(base, occurrence + 1);
    const key = tokenKey(token.kind, token.raw, occurrence);
    token.id = key;
    token.key = key;
    token.dismissed = dismissedKeys?.has(key) ?? false;
  }

  const activeTokens = tokens.filter((token) => {
    return !token.dismissed;
  });
  const cleanTitle = computeCleanTitle(raw, activeTokens);
  const summary = summarize(activeTokens);

  return {
    raw,
    tokens,
    activeTokens,
    cleanTitle,
    ...summary,
  };
}
