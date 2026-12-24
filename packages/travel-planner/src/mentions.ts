import type { Entry, Place } from "./types.ts";
import { detectAtQuery, type AtQuery } from "./recognize.ts";

export type MentionRun =
  | { kind: "text"; text: string }
  | {
      kind: "mention";
      placeId: string;
      label: string;
      start: number;
      end: number;
    };

const MENTION_MARKER = "@";
const WORD_CHAR = /[\p{L}\p{N}_]/u;

// A mention can only end where the surrounding prose would break: end of text or
// any non-word character such as whitespace or punctuation.
function isBoundary(char: string | undefined): boolean {
  return char === undefined || !WORD_CHAR.test(char);
}

function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

interface MatchCandidate {
  place: Place;
  nameLength: number;
}

// Longest name first; equal-length duplicates keep the input order so the result is deterministic.
function rankCandidates(places: ReadonlyArray<Place>): MatchCandidate[] {
  return places
    .filter((place) => {
      return place.name.length > 0;
    })
    .map((place) => {
      return { place, nameLength: place.name.length };
    })
    .sort((left, right) => {
      return right.nameLength - left.nameLength;
    });
}

function matchMentionAt(
  text: string,
  atIndex: number,
  candidates: ReadonlyArray<MatchCandidate>,
): MatchCandidate | null {
  const nameStart = atIndex + MENTION_MARKER.length;
  for (const candidate of candidates) {
    const nameEnd = nameStart + candidate.nameLength;
    if (nameEnd > text.length) {
      continue;
    }
    const slice = text.slice(nameStart, nameEnd);
    if (slice.toLowerCase() !== candidate.place.name.toLowerCase()) {
      continue;
    }
    if (!isBoundary(text[nameEnd])) {
      continue;
    }
    return candidate;
  }
  return null;
}

// Pure tokenizer for inline @Place mentions. Emails stay literal because `@` must
// not follow a word character; unmatched mentions fold back into surrounding text.
export function tokenizeMentions(text: string, places: ReadonlyArray<Place>): MentionRun[] {
  const runs: MentionRun[] = [];
  const candidates = rankCandidates(places);
  let literalStart = 0;
  let cursor = 0;

  while (cursor < text.length) {
    if (text[cursor] !== MENTION_MARKER) {
      cursor += 1;
      continue;
    }
    if (isWordChar(text[cursor - 1])) {
      cursor += 1;
      continue;
    }
    const match = matchMentionAt(text, cursor, candidates);
    if (match === null) {
      cursor += 1;
      continue;
    }

    if (cursor > literalStart) {
      runs.push({ kind: "text", text: text.slice(literalStart, cursor) });
    }
    const end = cursor + MENTION_MARKER.length + match.nameLength;
    runs.push({
      kind: "mention",
      placeId: match.place.id,
      label: text.slice(cursor + MENTION_MARKER.length, end),
      start: cursor,
      end,
    });
    cursor = end;
    literalStart = end;
  }

  if (literalStart < text.length) {
    runs.push({ kind: "text", text: text.slice(literalStart) });
  }
  return runs;
}

export interface DisplayRuns {
  runs: MentionRun[];
  syntheticPlace: Place | null;
}

// Tokenizes an entry title for display and reports a synthetic trailing place
// badge only when the linked place is not already written inline.
export function displayRunsForEntry(entry: Entry, places: ReadonlyArray<Place>): DisplayRuns {
  const runs = tokenizeMentions(entry.title, places);
  if (entry.placeId === undefined) {
    return { runs, syntheticPlace: null };
  }
  const referencedInline = runs.some((run) => {
    return run.kind === "mention" && run.placeId === entry.placeId;
  });
  if (referencedInline) {
    return { runs, syntheticPlace: null };
  }
  const place = places.find((candidate) => {
    return candidate.id === entry.placeId;
  });
  return { runs, syntheticPlace: place ?? null };
}

// Reconciliation keeps the previous place while it remains, otherwise picks the first mention.
export function reconcilePlaceIdFromText(
  text: string,
  places: ReadonlyArray<Place>,
  previousPlaceId?: string,
): string | undefined {
  const mentionIds = tokenizeMentions(text, places)
    .filter((run): run is Extract<MentionRun, { kind: "mention" }> => {
      return run.kind === "mention";
    })
    .map((run) => {
      return run.placeId;
    });

  if (previousPlaceId !== undefined && mentionIds.includes(previousPlaceId)) {
    return previousPlaceId;
  }
  return mentionIds[0];
}

const TRAILING_PUNCTUATION_PATTERN = /^[,.;:!?)\]]/;

// Inserts `@PlaceName` at the active `@` token range with exact single-space separation:
// never double spaces (`lunch  @Nishiki`) and never smashed text (`lunch@Nishiki`).
export function insertMentionText(
  text: string,
  range: { start: number; end: number },
  placeName: string,
): { text: string; cursor: number } {
  const trimmedName = placeName.trim();
  const safeStart = Math.max(0, Math.min(range.start, text.length));
  const safeEnd = Math.max(safeStart, Math.min(range.end, text.length));
  const before = text.slice(0, safeStart).replace(/\s+$/, "");
  const afterRaw = text.slice(safeEnd).replace(/^\s+/, "");
  const mention = `@${trimmedName}`;
  const prefix = before === "" ? "" : `${before} `;
  const needsTrailingSpace = afterRaw === "" || !TRAILING_PUNCTUATION_PATTERN.test(afterRaw);
  const after = needsTrailingSpace ? ` ${afterRaw}` : afterRaw;
  const nextText = `${prefix}${mention}${after}`;
  const cursor = prefix.length + mention.length + (needsTrailingSpace ? 1 : 0);
  return { text: nextText, cursor };
}

export interface ActiveAtMentionOptions {
  pickedName?: string;
  resolvedNames?: ReadonlyArray<string>;
}

// Returns the active @ autocomplete query at `cursor`, or null once `@<PlaceName>`
// matches the already-picked place (or an existing resolved place followed by whitespace
// that cannot extend to a longer known place name).
export function activeAtMention(
  text: string,
  cursor: number,
  options?: ActiveAtMentionOptions,
): AtQuery | null {
  const detected = detectAtQuery(text, cursor);
  if (detected === null) {
    return null;
  }
  const rawQuery = text.slice(detected.start + MENTION_MARKER.length, detected.end);
  const rawLower = rawQuery.toLowerCase();

  const matchesResolvedPrefix = (name: string): boolean => {
    const trimmed = name.trim();
    if (trimmed === "") {
      return false;
    }
    const lower = trimmed.toLowerCase();
    return (
      rawLower.startsWith(lower) &&
      rawQuery.length > lower.length &&
      /\s/.test(rawQuery[lower.length])
    );
  };

  if (options?.pickedName !== undefined && matchesResolvedPrefix(options.pickedName)) {
    return null;
  }

  const resolvedNames = options?.resolvedNames;
  if (resolvedNames !== undefined && resolvedNames.length > 0) {
    const matchedExisting = resolvedNames.some((name) => matchesResolvedPrefix(name));
    if (matchedExisting) {
      const couldExtend = resolvedNames.some((name) => {
        const lower = name.trim().toLowerCase();
        return lower.length > rawLower.length && lower.startsWith(rawLower);
      });
      if (!couldExtend) {
        return null;
      }
    }
  }

  return detected;
}
