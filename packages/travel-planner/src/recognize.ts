// Pure travel text recognition helpers for map links, @ mentions and plain
// prose suggestions. No DOM or network access is used.

const LAT_MIN = -90;
const LAT_MAX = 90;
const LON_MIN = -180;
const LON_MAX = 180;
const MINUTES_PER_HOUR = 60;
const NOON_HOUR = 12;
const ZERO_HOUR = 0;

// Symbols that unambiguously identify a currency in travel notes.
const CURRENCY_BY_SYMBOL: Record<string, string> = {
  "€": "EUR",
  $: "USD",
  "¥": "JPY",
  "£": "GBP",
};

// Dollar symbols are used by several currencies; honor the trip currency when
// it is one of them.
const DOLLAR_CURRENCIES = new Set(["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "MXN"]);

const PLACE_LABEL_PATTERN = /(?:^|\/)place\/([^/@?#]+)/i;
const GOOGLE_AT_PATTERN = /\/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,[\d.]+[a-z]?)?/i;
const GOOGLE_Q_COORD_PATTERN =
  /[?&]q=(-?\d+(?:\.\d+)?)(?:,|%2c)(-?\d+(?:\.\d+)?)(?:(?:\s|%20)*\(([^)]*)\))?/i;
const MAP_LL_PATTERN = /[?&]ll=(-?\d+(?:\.\d+)?)(?:,|%2c)(-?\d+(?:\.\d+)?)/i;
const OSM_HASH_PATTERN = /#map=\d+(?:\.\d+)?\/(?<lat>-?\d+(?:\.\d+)?)\/(?<lon>-?\d+(?:\.\d+)?)/i;
const OSM_MLAT_PATTERN = /[?&#]mlat=(-?\d+(?:\.\d+)?)/i;
const OSM_MLON_PATTERN = /[?&#]mlon=(-?\d+(?:\.\d+)?)/i;
const PLAIN_COORD_PATTERN = /(?<![\d.])(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?![\d.])/;
const COORD_PAIR_PATTERN = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;

const WORD_CHAR_PATTERN = /[\p{L}\p{N}_]/u;
const MENTION_BREAK_PATTERN = /[\r\n]/;

const TIME_PATTERN =
  /(?<![\d:])(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/gi;

// Canonicalizes part-of-day values so legacy "late" maps cleanly to "night".
export function normalizeSoftTime(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (normalized === "late") {
    return "night";
  }
  return normalized;
}

const SOFT_TIME_PATTERN = /\b(morning|afternoon|evening|night|late)\b/gi;
const DURATION_PATTERN =
  /(?<![\w.])(?:(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b(?:\s*(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b)?|(\d+(?:\.\d+)?)\s*(?:minutes?|mins?|m)\b)/gi;
const COST_PATTERN = /([€$¥£])\s*(\d+(?:\.\d+)?)/g;
const BOOKED_PATTERN = /\b(booked|confirmed|reserved)\b/gi;
const HEDGE_PATTERN = /\b(if it rains|rainy|maybe|backup|or instead)\b/gi;

// Natural-language patterns for inferring stay vs transit leg entries during quick capture.
const STAY_CHECKIN_PATTERN = /\bcheck[-\s]?(?:in|out)\b/i;
const FLIGHT_CONTEXT_PATTERN = /\b(?:flight|flights|airport|airlines?|boarding|gate|baggage)\b/i;
const STAY_NOUN_PATTERN =
  /\b(?:hotel|hotels|hostel|airbnb|ryokan|motel|guesthouse|guest\s+house|b&b|aparthotel|resort|inn|lodge)\b/i;
const NON_STAY_FOOD_PATTERN =
  /\b(?:breakfast|brunch|lunch|dinner|coffee|cafe|café|tea|drinks?|cocktails?|bar|restaurant|bistro|bakery)\s+(?:at|near|by|in)\b/i;
const TRANSIT_TO_FROM_PATTERN =
  /\b(?:taxi|uber|lyft|cab|tram|bus|coach|train|metro|subway|ferry|shuttle|transfer|walk|drive|cycle|bike)\s+(?:to|from|back\s+to)\b/i;
const LEG_FLIGHT_PATTERN = /\b(?:flight|flights|fly|flying)\b/i;
const LEG_TRAIN_PATTERN =
  /\b(?:train|tram|metro|subway|eurostar|tgv|shinkansen|rail|amtrak|u-?bahn|s-?bahn|tube|underground)\b/i;
const LEG_FERRY_PATTERN = /\b(?:ferry|catamaran|boat\s+(?:to|from)|cruise\s+(?:to|from))\b/i;
const LEG_BUS_PATTERN =
  /\b(?:bus|coach|flixbus|shuttle|airport\s+transfer|transfer\s+(?:to|from))\b/i;
const LEG_CYCLE_PATTERN =
  /\b(?:bike\s+ride|cycle\s+(?:to|from)|cycling\s+(?:to|from)|biking\s+(?:to|from)|bicycle\s+(?:to|from))\b/i;
const LEG_DRIVE_PATTERN =
  /\b(?:drive\s+(?:to|from)|driving\s+(?:to|from)|road\s+trip\s+(?:to|from)|taxi|uber|lyft|cab\s+(?:to|from))\b/i;
const LEG_WALK_PATTERN = /\bwalk\s+(?:to|from|back\s+to)\b/i;

export type InferredEntryKind =
  | { kind: "stay" }
  | {
      kind: "leg";
      mode: "walk" | "cycle" | "drive" | "train" | "flight" | "ferry" | "bus" | "other";
    };

// Infers an obvious stay or transport leg from quick-capture phrasing without overriding ordinary visits/notes.
export function inferCaptureKind(text: string): InferredEntryKind | null {
  const trimmed = text.trim();
  if (trimmed === "") {
    return null;
  }
  if (STAY_CHECKIN_PATTERN.test(trimmed)) {
    return FLIGHT_CONTEXT_PATTERN.test(trimmed)
      ? { kind: "leg", mode: "flight" }
      : { kind: "stay" };
  }
  if (TRANSIT_TO_FROM_PATTERN.test(trimmed)) {
    if (LEG_FLIGHT_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "flight" };
    }
    if (LEG_FERRY_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "ferry" };
    }
    if (LEG_TRAIN_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "train" };
    }
    if (LEG_BUS_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "bus" };
    }
    if (LEG_CYCLE_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "cycle" };
    }
    if (LEG_DRIVE_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "drive" };
    }
    if (LEG_WALK_PATTERN.test(trimmed)) {
      return { kind: "leg", mode: "walk" };
    }
  }
  if (STAY_NOUN_PATTERN.test(trimmed) && !NON_STAY_FOOD_PATTERN.test(trimmed)) {
    return { kind: "stay" };
  }
  if (NON_STAY_FOOD_PATTERN.test(trimmed)) {
    return null;
  }
  if (LEG_FLIGHT_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "flight" };
  }
  if (LEG_TRAIN_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "train" };
  }
  if (LEG_FERRY_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "ferry" };
  }
  if (LEG_BUS_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "bus" };
  }
  if (LEG_CYCLE_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "cycle" };
  }
  if (LEG_DRIVE_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "drive" };
  }
  if (LEG_WALK_PATTERN.test(trimmed)) {
    return { kind: "leg", mode: "walk" };
  }
  return null;
}

const SUGGESTION_KIND_ORDER: Record<Suggestion["kind"], number> = {
  time: 0,
  softTime: 1,
  duration: 2,
  cost: 3,
  booked: 4,
  hedge: 5,
};

export interface ParsedMapUrl {
  lat: number;
  lon: number;
  label?: string;
}

export interface AtQuery {
  start: number;
  end: number;
  query: string;
}

export type Suggestion =
  | { kind: "time"; label: string; value: string }
  | { kind: "softTime"; label: string; value: string }
  | { kind: "duration"; label: string; minutes: number }
  | { kind: "cost"; label: string; amount: string; currency?: string }
  | { kind: "booked"; label: string; value: true }
  | { kind: "hedge"; label: string; reason: string };

interface IndexedSuggestion {
  index: number;
  order: number;
  suggestion: Suggestion;
}

// Validates and converts numeric latitude and longitude captures.
function coordinates(latText: string, lonText: string, label?: string): ParsedMapUrl | null {
  const lat = Number(latText);
  const lon = Number(lonText);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  if (lat < LAT_MIN || lat > LAT_MAX) {
    return null;
  }
  if (lon < LON_MIN || lon > LON_MAX) {
    return null;
  }
  const tone = label?.trim();
  if (tone) {
    return { lat, lon, label: tone };
  }
  return { lat, lon };
}

// Decodes a URL component while falling back to the raw text on bad escapes.
function decodeText(value: string): string {
  const spaced = value.replace(/\+/g, " ").trim();
  try {
    return decodeURIComponent(spaced).trim();
  } catch {
    return spaced;
  }
}

// Reads one query parameter value from a map URL.
function queryParam(text: string, name: string): string | null {
  const pattern = new RegExp(`[?&#]${name}=([^&#]*)`, "i");
  const match = pattern.exec(text);
  if (!match) {
    return null;
  }
  return decodeText(match[1]);
}

// Reads a non-coordinate q label so Apple and Google query labels stay human.
function queryLabel(text: string): string | undefined {
  const label = queryParam(text, "q");
  if (!label || COORD_PAIR_PATTERN.test(label)) {
    return undefined;
  }
  return label;
}

export function parseMapUrl(text: string): ParsedMapUrl | null {
  if (!text || !text.trim()) {
    return null;
  }

  // Google Maps place or view links: /@lat,lon,zoom.
  const atMatch = GOOGLE_AT_PATTERN.exec(text);
  if (atMatch) {
    const place = PLACE_LABEL_PATTERN.exec(text);
    const label = place ? decodeText(place[1]) : undefined;
    return coordinates(atMatch[1], atMatch[2], label);
  }

  // OpenStreetMap hash links: #map=zoom/lat/lon.
  const osmHash = OSM_HASH_PATTERN.exec(text);
  if (osmHash?.groups) {
    return coordinates(osmHash.groups.lat, osmHash.groups.lon);
  }

  // OpenStreetMap marker links: mlat= and mlon= in either query order.
  const mlat = OSM_MLAT_PATTERN.exec(text);
  const mlon = OSM_MLON_PATTERN.exec(text);
  if (mlat && mlon) {
    return coordinates(mlat[1], mlon[1]);
  }

  // Google ll= and Apple Maps ll= with an optional q label.
  const ll = MAP_LL_PATTERN.exec(text);
  if (ll) {
    return coordinates(ll[1], ll[2], queryLabel(text));
  }

  // Google Maps searches: ?q=lat,lon or ?q=lat,lon(Label).
  const query = GOOGLE_Q_COORD_PATTERN.exec(text);
  if (query) {
    const label = query[3] ? decodeText(query[3]) : undefined;
    return coordinates(query[1], query[2], label);
  }

  // Plain coordinate pairs in prose or pasted text.
  const plain = PLAIN_COORD_PATTERN.exec(text);
  if (plain) {
    return coordinates(plain[1], plain[2]);
  }

  return null;
}

export function detectAtQuery(text: string, cursor: number): AtQuery | null {
  if (cursor <= 0 || cursor > text.length) {
    return null;
  }

  // Search backward from the cursor for the nearest mention marker.
  const beforeCursor = text.slice(0, cursor);
  const start = beforeCursor.lastIndexOf("@");
  if (start === -1) {
    return null;
  }

  // Email addresses and handles preceded by a word character are not mentions.
  if (start > 0 && WORD_CHAR_PATTERN.test(beforeCursor[start - 1])) {
    return null;
  }

  const rawQuery = beforeCursor.slice(start + 1);
  if (MENTION_BREAK_PATTERN.test(rawQuery)) {
    return null;
  }

  return { start, end: cursor, query: rawQuery.trim() };
}

// Normalizes a 12-hour clock reading into HH:MM.
function formatTwelveHour(
  hourText: string,
  minuteText: string | undefined,
  suffix: string,
): string | null {
  const hour = Number(hourText);
  const minute = minuteText === undefined ? 0 : Number(minuteText);
  if (!Number.isInteger(hour) || hour < 1 || hour > NOON_HOUR) {
    return null;
  }
  if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_HOUR) {
    return null;
  }

  const meridiem = suffix.toLowerCase();
  let normalizedHour = hour;
  if (meridiem === "am" && hour === NOON_HOUR) {
    normalizedHour = ZERO_HOUR;
  }
  if (meridiem === "pm" && hour !== NOON_HOUR) {
    normalizedHour = hour + NOON_HOUR;
  }
  return `${String(normalizedHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// Normalizes a 24-hour clock reading into HH:MM.
function formatTwentyFourHour(hourText: string, minuteText: string): string | null {
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    return null;
  }
  if (!Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_HOUR) {
    return null;
  }
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

// Chooses the trip currency or symbol currency for a cost match.
function resolveCurrency(symbol: string, fallback: string): string | undefined {
  const normalized = fallback.trim().toUpperCase();
  if (symbol === "$" && DOLLAR_CURRENCIES.has(normalized)) {
    return normalized;
  }
  const mapped = CURRENCY_BY_SYMBOL[symbol];
  if (mapped) {
    return mapped;
  }
  return normalized || undefined;
}

// Adds a candidate only once per suggestion kind, preserving text order.
function pushCandidate(
  candidates: IndexedSuggestion[],
  index: number,
  suggestion: Suggestion,
): void {
  const order = SUGGESTION_KIND_ORDER[suggestion.kind];
  candidates.push({ index, order, suggestion });
}

// Collects explicit times from prose.
function collectTimes(text: string, candidates: IndexedSuggestion[]): void {
  TIME_PATTERN.lastIndex = 0;
  let match = TIME_PATTERN.exec(text);
  while (match) {
    const label = match[0].trim();
    if (match[3]) {
      const value = formatTwelveHour(match[1], match[2], match[3]);
      if (value) {
        pushCandidate(candidates, match.index, {
          kind: "time",
          label,
          value,
        });
        return;
      }
    } else {
      const value = formatTwentyFourHour(match[4], match[5]);
      if (value) {
        pushCandidate(candidates, match.index, {
          kind: "time",
          label,
          value,
        });
        return;
      }
    }
    match = TIME_PATTERN.exec(text);
  }
}

// Collects soft time windows such as morning or evening.
function collectSoftTimes(text: string, candidates: IndexedSuggestion[]): void {
  SOFT_TIME_PATTERN.lastIndex = 0;
  const match = SOFT_TIME_PATTERN.exec(text);
  if (!match) {
    return;
  }
  const value = normalizeSoftTime(match[1]);
  pushCandidate(candidates, match.index, {
    kind: "softTime",
    label: match[0].trim(),
    value,
  });
}

// Collects duration expressions and converts them to whole minutes.
function collectDurations(text: string, candidates: IndexedSuggestion[]): void {
  DURATION_PATTERN.lastIndex = 0;
  let match = DURATION_PATTERN.exec(text);
  while (match) {
    let minutes = 0;
    if (match[1] !== undefined) {
      minutes += Number(match[1]) * MINUTES_PER_HOUR;
      if (match[2] !== undefined) {
        minutes += Number(match[2]);
      }
    } else {
      minutes += Number(match[3]);
    }

    if (Number.isFinite(minutes) && minutes > 0) {
      pushCandidate(candidates, match.index, {
        kind: "duration",
        label: match[0].trim(),
        minutes: Math.round(minutes),
      });
      return;
    }
    match = DURATION_PATTERN.exec(text);
  }
}

// Collects currency-symbol costs in prose.
function collectCosts(text: string, currency: string, candidates: IndexedSuggestion[]): void {
  COST_PATTERN.lastIndex = 0;
  let match = COST_PATTERN.exec(text);
  while (match) {
    const amount = match[2];
    if (Number.isFinite(Number(amount))) {
      const resolved = resolveCurrency(match[1], currency);
      const suggestion: Suggestion =
        resolved === undefined
          ? { kind: "cost", label: match[0].trim(), amount }
          : {
              kind: "cost",
              label: match[0].trim(),
              amount,
              currency: resolved,
            };
      pushCandidate(candidates, match.index, suggestion);
      return;
    }
    match = COST_PATTERN.exec(text);
  }
}

// Collects explicit booking confirmation words.
function collectBooked(text: string, candidates: IndexedSuggestion[]): void {
  BOOKED_PATTERN.lastIndex = 0;
  const match = BOOKED_PATTERN.exec(text);
  if (!match) {
    return;
  }
  pushCandidate(candidates, match.index, {
    kind: "booked",
    label: match[0].trim(),
    value: true,
  });
}

// Collects hedge phrases that mark tentative plans.
function collectHedges(text: string, candidates: IndexedSuggestion[]): void {
  HEDGE_PATTERN.lastIndex = 0;
  const match = HEDGE_PATTERN.exec(text);
  if (!match) {
    return;
  }
  const label = match[0].trim();
  pushCandidate(candidates, match.index, {
    kind: "hedge",
    label,
    reason: label.toLowerCase(),
  });
}

export function recognizeSuggestions(text: string, currency: string): Suggestion[] {
  if (!text || !text.trim()) {
    return [];
  }

  const candidates: IndexedSuggestion[] = [];
  collectTimes(text, candidates);
  collectSoftTimes(text, candidates);
  collectDurations(text, candidates);
  collectCosts(text, currency, candidates);
  collectBooked(text, candidates);
  collectHedges(text, candidates);

  candidates.sort((left, right) => {
    if (left.index !== right.index) {
      return left.index - right.index;
    }
    return left.order - right.order;
  });

  const seenKinds = new Set<Suggestion["kind"]>();
  const suggestions: Suggestion[] = [];
  for (const candidate of candidates) {
    const kind = candidate.suggestion.kind;
    if (seenKinds.has(kind)) {
      continue;
    }
    seenKinds.add(kind);
    suggestions.push(candidate.suggestion);
  }
  return suggestions;
}
