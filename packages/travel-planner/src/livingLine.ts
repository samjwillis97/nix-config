import type { Entry, Place } from "./types.ts";
import { reconcilePlaceIdFromText, tokenizeMentions } from "./mentions.ts";
import type { MentionRun } from "./mentions.ts";
import { parseInlineCost, parseSmartInput } from "./smartTime.ts";
import type { InlineCost, SmartParseResult, SmartToken } from "./smartTime.ts";

export type LivingLineRun =
  | { kind: "text"; text: string }
  | {
      kind: "mention";
      placeId: string;
      label: string;
      start: number;
      end: number;
    }
  | {
      kind: "smart";
      token: SmartToken;
      start: number;
      end: number;
      text: string;
    }
  | {
      kind: "cost";
      cost: InlineCost;
      start: number;
      end: number;
      text: string;
    };

export interface LivingLineDisplay {
  runs: LivingLineRun[];
  syntheticPlace: Place | null;
  hasInlineMention: boolean;
  hasInlineTime: boolean;
  hasInlineDuration: boolean;
  hasInlineDate: boolean;
}

export interface ReconcileOptions {
  referenceDate?: Date;
  dismissedTokenKeys?: ReadonlyArray<string>;
  explicitPlaceId?: string | null;
  // Set when the editor prefilled a synthetic trailing @Place from entry.placeId.
  inlinePlaceShown?: boolean;
}

type MentionSpan = Extract<MentionRun, { kind: "mention" }>;

interface TextRange {
  start: number;
  end: number;
}

interface PositionedRun {
  start: number;
  end: number;
  run: LivingLineRun;
}

interface SmartSummary {
  date?: string;
  time?: string;
  endTime?: string;
  durationMin?: number;
}

const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MINUTES_PER_DAY = HOURS_PER_DAY * MINUTES_PER_HOUR;
const PAD_LENGTH = 2;
const CLOCK_TIME_PATTERN = /^(\d{1,2}):(\d{2})$/;

// Extracts mention runs with exact offsets from natural text, ignoring plain text runs.
function mentionSpans(text: string, places: ReadonlyArray<Place>): MentionSpan[] {
  const spans: MentionSpan[] = [];
  for (const run of tokenizeMentions(text, places)) {
    if (run.kind === "mention") {
      spans.push(run);
    }
  }
  return spans;
}

// Reports whether a candidate span intersects any reserved mention range.
function overlapsRanges(start: number, end: number, ranges: ReadonlyArray<TextRange>): boolean {
  return ranges.some((range) => {
    return start < range.end && end > range.start;
  });
}

// Drops smart tokens that fall outside the text or collide with an @mention.
function visibleSmartTokens(
  tokens: ReadonlyArray<SmartToken>,
  textLength: number,
  mentions: ReadonlyArray<MentionSpan>,
): SmartToken[] {
  return tokens.filter((token) => {
    const withinText = token.start >= 0 && token.end <= textLength && token.start < token.end;
    if (!withinText) {
      return false;
    }
    return !overlapsRanges(token.start, token.end, mentions);
  });
}

function parseClockMinutes(clock: string): number | null {
  const match = CLOCK_TIME_PATTERN.exec(clock);
  if (match === null) {
    return null;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours >= HOURS_PER_DAY || minutes >= MINUTES_PER_HOUR) {
    return null;
  }
  return hours * MINUTES_PER_HOUR + minutes;
}

function formatMinutesOfDay(totalMinutes: number): string {
  const normalized = ((totalMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const hours = Math.floor(normalized / MINUTES_PER_HOUR);
  const minutes = normalized % MINUTES_PER_HOUR;
  const hoursText = String(hours).padStart(PAD_LENGTH, "0");
  const minutesText = String(minutes).padStart(PAD_LENGTH, "0");
  return `${hoursText}:${minutesText}`;
}

// Collapses active tokens into entry fields using the same precedence as smartTime.
function summarizeTokens(tokens: ReadonlyArray<SmartToken>): SmartSummary {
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
    const startMinutes = parseClockMinutes(time);
    if (startMinutes !== null) {
      endTime = formatMinutesOfDay(startMinutes + durationMin);
    }
  }

  const summary: SmartSummary = {};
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

// Appends a synthetic place only when the linked place is absent from inline mentions.
function syntheticPlaceFor(
  entry: Entry,
  places: ReadonlyArray<Place>,
  mentions: ReadonlyArray<MentionSpan>,
): Place | null {
  if (entry.placeId === undefined) {
    return null;
  }
  const referencedInline = mentions.some((mention) => {
    return mention.placeId === entry.placeId;
  });
  if (referencedInline) {
    return null;
  }
  const place = places.find((candidate) => {
    return candidate.id === entry.placeId;
  });
  return place ?? null;
}

export interface LivingLineDisplayOptions {
  // When true, highlight only smart tokens that match an active structured entry field.
  matchEntryFields?: boolean;
}

function tokenMatchesEntryFields(token: SmartToken, entry: Entry): boolean {
  let matchedAny = false;
  if (token.time !== undefined) {
    if (entry.time !== token.time) {
      return false;
    }
    matchedAny = true;
  }
  if (token.date !== undefined) {
    if (entry.date !== token.date) {
      return false;
    }
    matchedAny = true;
  }
  if (token.durationMin !== undefined) {
    if (entry.durationMin !== token.durationMin) {
      return false;
    }
    matchedAny = true;
  }
  return matchedAny;
}

function toDismissedSet(
  dismissedTokenKeys?: ReadonlyArray<string> | ReadonlySet<string>,
): ReadonlySet<string> | undefined {
  if (dismissedTokenKeys === undefined) {
    return undefined;
  }
  if (dismissedTokenKeys instanceof Set) {
    return dismissedTokenKeys;
  }
  return new Set(dismissedTokenKeys);
}

// Returns the live inline highlight runs for an editable string (mentions win over smart tokens).
export function buildLiveHighlightRuns(
  text: string,
  places: ReadonlyArray<Place>,
  refDate?: Date,
  dismissedTokenKeys?: ReadonlyArray<string> | ReadonlySet<string>,
): LivingLineRun[] {
  if (text === "") {
    return [];
  }
  const mentions = mentionSpans(text, places);
  const parsed = parseSmartInput(text, refDate, toDismissedSet(dismissedTokenKeys));
  const smartTokens = visibleSmartTokens(parsed.activeTokens, text.length, mentions);

  const positioned: PositionedRun[] = [];
  for (const mention of mentions) {
    positioned.push({ start: mention.start, end: mention.end, run: mention });
  }
  for (const token of smartTokens) {
    positioned.push({
      start: token.start,
      end: token.end,
      run: {
        kind: "smart",
        token,
        start: token.start,
        end: token.end,
        text: text.slice(token.start, token.end),
      },
    });
  }
  const inlineCost = parseInlineCost(text);
  if (
    inlineCost !== null &&
    inlineCost.start >= 0 &&
    inlineCost.end <= text.length &&
    inlineCost.start < inlineCost.end &&
    !overlapsRanges(inlineCost.start, inlineCost.end, mentions) &&
    !overlapsRanges(inlineCost.start, inlineCost.end, smartTokens)
  ) {
    positioned.push({
      start: inlineCost.start,
      end: inlineCost.end,
      run: {
        kind: "cost",
        cost: inlineCost,
        start: inlineCost.start,
        end: inlineCost.end,
        text: text.slice(inlineCost.start, inlineCost.end),
      },
    });
  }
  positioned.sort((left, right) => {
    if (left.start !== right.start) {
      return left.start - right.start;
    }
    return right.end - left.end;
  });

  const runs: LivingLineRun[] = [];
  let cursor = 0;
  for (const item of positioned) {
    if (item.start < cursor) {
      continue;
    }
    if (item.start > cursor) {
      runs.push({ kind: "text", text: text.slice(cursor, item.start) });
    }
    runs.push(item.run);
    cursor = item.end;
  }
  if (cursor < text.length) {
    runs.push({ kind: "text", text: text.slice(cursor) });
  }
  return runs;
}

// Prefills the inline editor with the entry's linked @Place when not already written inline,
// so clicking a row never silently hides or drops its location tag.
export function initialEditableLineText(entry: Entry, places: ReadonlyArray<Place>): string {
  const mentions = mentionSpans(entry.title, places);
  const synthetic = syntheticPlaceFor(entry, places, mentions);
  if (synthetic === null) {
    return entry.title;
  }
  const base = entry.title.trimEnd();
  if (base === "") {
    return `@${synthetic.name}`;
  }
  return `${base} @${synthetic.name}`;
}

// Builds non-overlapping display runs covering the full title, with mentions winning
// over any smart token that overlaps a place name.
export function buildLivingLineDisplay(
  entry: Entry,
  places: ReadonlyArray<Place>,
  refDate?: Date,
  options?: LivingLineDisplayOptions,
): LivingLineDisplay {
  const title = entry.title;
  const mentions = mentionSpans(title, places);
  const rawRuns = buildLiveHighlightRuns(title, places, refDate);
  // Fold live cost runs back to plain text so committed rows keep their own cost pill/inline-cost handling.
  const displayRuns: LivingLineRun[] = [];
  for (const run of rawRuns) {
    const normalized: LivingLineRun =
      run.kind === "cost"
        ? { kind: "text", text: run.text }
        : run.kind === "smart" &&
            options?.matchEntryFields === true &&
            !tokenMatchesEntryFields(run.token, entry)
          ? { kind: "text", text: run.text }
          : run;
    const prev = displayRuns[displayRuns.length - 1];
    if (normalized.kind === "text" && prev?.kind === "text") {
      displayRuns[displayRuns.length - 1] = {
        kind: "text",
        text: prev.text + normalized.text,
      };
    } else {
      displayRuns.push(normalized);
    }
  }
  const runs = displayRuns;

  let hasInlineTime = false;
  let hasInlineDuration = false;
  let hasInlineDate = false;
  for (const run of runs) {
    if (run.kind !== "smart") {
      continue;
    }
    if (run.token.time !== undefined) {
      hasInlineTime = true;
    }
    if (run.token.durationMin !== undefined) {
      hasInlineDuration = true;
    }
    if (run.token.date !== undefined) {
      hasInlineDate = true;
    }
  }

  return {
    runs,
    syntheticPlace: syntheticPlaceFor(entry, places, mentions),
    hasInlineMention: mentions.length > 0,
    hasInlineTime,
    hasInlineDuration,
    hasInlineDate,
  };
}

// Resolves the linked place while preserving manual links that never had inline mentions.
function resolveLivingPlaceId(
  entry: Entry,
  trimmed: string,
  places: ReadonlyArray<Place>,
  explicitPlaceId: string | null | undefined,
  inlinePlaceShown: boolean,
): string | undefined {
  const hadMention = inlinePlaceShown || mentionSpans(entry.title, places).length > 0;
  const hasMention = mentionSpans(trimmed, places).length > 0;
  const previousPlaceId = explicitPlaceId === null ? undefined : (explicitPlaceId ?? entry.placeId);

  if (!hadMention && !hasMention) {
    return previousPlaceId;
  }
  return reconcilePlaceIdFromText(trimmed, places, previousPlaceId);
}

// Next inline token value wins; otherwise a removed inline token clears its field,
// while fields without prior inline tokens stay manually managed.
function targetSmartValue<T>(
  previousInlineValue: T | undefined,
  nextValue: T | undefined,
  currentValue: T | undefined,
): T | undefined {
  if (nextValue !== undefined) {
    return nextValue;
  }
  if (previousInlineValue !== undefined) {
    return undefined;
  }
  return currentValue;
}

export function reconcileLivingLineEdit(
  entry: Entry,
  nextTitle: string,
  places: ReadonlyArray<Place>,
  options?: ReconcileOptions,
): {
  fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">>;
  changed: boolean;
  parsed: SmartParseResult;
} {
  const trimmed = nextTitle.trim();
  const referenceDate = options?.referenceDate ?? new Date();
  const dismissedKeys = options?.dismissedTokenKeys;
  const dismissedSet = dismissedKeys === undefined ? undefined : new Set(dismissedKeys);
  const parsed = parseSmartInput(trimmed, referenceDate, dismissedSet);

  const nextMentions = mentionSpans(trimmed, places);
  const nextTokens = visibleSmartTokens(parsed.activeTokens, trimmed.length, nextMentions);
  const nextSmart = summarizeTokens(nextTokens);

  const previousParsed = parseSmartInput(entry.title, referenceDate);
  const previousMentions = mentionSpans(entry.title, places);
  const previousTokens = visibleSmartTokens(
    previousParsed.activeTokens,
    entry.title.length,
    previousMentions,
  );
  const previousSmart = summarizeTokens(previousTokens);

  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {};
  let changed = false;

  if (trimmed !== entry.title) {
    fields.title = trimmed;
    changed = true;
  }

  const targetPlaceId = resolveLivingPlaceId(
    entry,
    trimmed,
    places,
    options?.explicitPlaceId,
    options?.inlinePlaceShown === true,
  );
  if (targetPlaceId !== entry.placeId) {
    fields.placeId = targetPlaceId;
    changed = true;
  }

  const targetDate = targetSmartValue(previousSmart.date, nextSmart.date, entry.date);
  if (targetDate !== entry.date) {
    fields.date = targetDate;
    changed = true;
  }

  const targetTime = targetSmartValue(previousSmart.time, nextSmart.time, entry.time);
  if (targetTime !== entry.time) {
    fields.time = targetTime;
    changed = true;
  }

  const targetEndTime = targetSmartValue(previousSmart.endTime, nextSmart.endTime, entry.endTime);
  if (targetEndTime !== entry.endTime) {
    fields.endTime = targetEndTime;
    changed = true;
  }

  const targetDurationMin = targetSmartValue(
    previousSmart.durationMin,
    nextSmart.durationMin,
    entry.durationMin,
  );
  if (targetDurationMin !== entry.durationMin) {
    fields.durationMin = targetDurationMin;
    changed = true;
  }

  // Inline currency amounts override manual costs; removing the text clears the inline cost.
  const previousCost = parseInlineCost(entry.title);
  const nextCost = parseInlineCost(trimmed);
  const targetCostMinor =
    nextCost !== null ? nextCost.costMinor : previousCost !== null ? undefined : entry.costMinor;
  if (targetCostMinor !== entry.costMinor) {
    fields.costMinor = targetCostMinor;
    changed = true;
  }
  const targetCostCurrency =
    nextCost !== null
      ? nextCost.costCurrency
      : previousCost !== null
        ? undefined
        : entry.costCurrency;
  if (targetCostCurrency !== entry.costCurrency) {
    fields.costCurrency = targetCostCurrency;
    changed = true;
  }

  return { fields, changed, parsed };
}
