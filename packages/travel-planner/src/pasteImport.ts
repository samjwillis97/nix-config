// Pure parser that turns pasted itineraries, booking confirmations, and map links
// into a validated Action[] batch ready for api.proposeSuggestion(...).

import { currencyDigits, formatMoney } from "./fx.ts";
import { formatDurationMin, modeLabel } from "./mapsLinks.ts";
import { propose } from "./model.ts";
import {
  inferCaptureKind,
  normalizeSoftTime,
  parseMapUrl,
  recognizeSuggestions,
} from "./recognize.ts";
import { parseInlineCost, parseSmartInput } from "./smartTime.ts";
import type { Action, Day, Entry, Id, Kind, Mode, Place, Trip } from "./types.ts";

export interface PasteImportOptions {
  targetDayId?: Id;
}

export interface PasteImportResult {
  title: string;
  rationale: string;
  targetDayId?: Id;
  actions: Action[];
  summaryLines: string[];
  warnings: string[];
}

const MAX_SUMMARY_LINES = 24;
const COORD_MATCH_EPSILON = 0.0005;
const DOLLAR_CURRENCIES = new Set(["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "MXN"]);

const DIVIDER_LINE_PATTERN = /^[-=*_]{3,}$/;
const BULLET_PREFIX_PATTERN = /^(?:[-*•–—]|\d{1,3}[.)]|\[[ xX]\])\s+/;
const CHECKED_BOX_PATTERN = /^\[[xX]\]\s+/;
const DAY_HEADING_PATTERN =
  /^(?:#+\s*)?day\s+(\d{1,3})(?:\s*\(([^)]+)\))?(?:\s*[:\-–—·]\s*(.+))?$/i;
const URL_PATTERN = /https?:\/\/[^\s<>)\]]+/gi;
const MAP_HOST_PATTERN =
  /(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.apple\.com|openstreetmap\.org|goo\.gl\/maps|maps\.app\.goo\.gl)/i;
const SHORT_MAP_URL_PATTERN = /(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i;
const DECIMAL_COORD_PAIR_PATTERN = /(?<![\d.])(-?\d{1,3}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?![\d.])/;

const CONFIRMATION_PATTERN =
  /\b(?:confirmation|booking\s*(?:ref(?:erence)?|code|number|id)?|pnr|record\s+locator|reservation\s*(?:code|number|id|#)?|ref(?:erence)?)\s*(?:no\.?|number|#|:)?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,14})\b/i;
const CONFIRMATION_ONLY_LINE_PATTERN =
  /^(?:confirmation|booking\s*(?:ref(?:erence)?|code|number|id)?|pnr|record\s+locator|reservation\s*(?:code|number|id|#)?|ref(?:erence)?)\s*(?:no\.?|number|#|:)?\s*[:#]?\s*[A-Z0-9][A-Z0-9-]{3,14}\s*$/i;
const EXPLICIT_FLIGHT_PATTERN = /\bflight\s*(?:no\.?|number|#|:)?\s*([A-Z]{2})\s?(\d{1,4})\b/i;
const BARE_FLIGHT_PATTERN = /\b([A-Z]{2})(\d{1,4})\b/;
const FLIGHT_CONTEXT_PATTERN =
  /\b(?:flight|flights|airline|airways|departs?|departure|arrives?|arrival|terminal|gate|boarding|pnr|confirmation|booking|e-ticket|baggage)\b|→|->/i;
const ROUTE_CODES_PATTERN = /\b([A-Z]{3})\s*(?:→|->|–|—|-|\bto\b)\s*([A-Z]{3})\b/;
const CHECK_IN_LINE_PATTERN = /\bcheck[-\s]?in\s*[:\-–—]?\s*(.+)$/i;
const CHECK_OUT_LINE_PATTERN = /\bcheck[-\s]?out\s*[:\-–—]?\s*(.+)$/i;
const DEPART_LINE_PATTERN = /^(?:departs?|departure|dep)\s*[:\-–—]\s*(.+)$/i;
const ARRIVE_LINE_PATTERN = /^(?:arrives?|arrival|arr)\s*[:\-–—]\s*(.+)$/i;
const ADDRESS_LINE_PATTERN = /^address\s*[:\-–—]\s*(.+)$/i;
const HOTEL_LABEL_PATTERN = /^(?:hotel|property|stay|accommodation|lodging)\s*[:\-–—]\s*(.+)$/i;
const COST_LABEL_PATTERN = /^(?:total|price|fare|cost|amount(?:\s+paid)?)\s*[:\-–—]\s*(.+)$/i;
const METADATA_LABEL_PATTERN =
  /^(?:check[-\s]?in|check[-\s]?out|confirmation|booking|pnr|record\s+locator|reservation|ref(?:erence)?|departs?|departure|dep|arrives?|arrival|arr|total|price|fare|cost|amount|address|guests?|room|nights?|terminal|gate|seat|status)\b/i;
const FALSE_POSITIVE_FLIGHT_PREFIXES = new Set([
  "AM",
  "PM",
  "AT",
  "BY",
  "IN",
  "ON",
  "TO",
  "OF",
  "OR",
  "NO",
  "ID",
  "OK",
  "ST",
  "ND",
  "RD",
  "TH",
  "HR",
  "US",
  "UK",
  "EU",
]);
const MEAL_PATTERN =
  /\b(?:coffee|espresso|café|cafe|breakfast|brunch|lunch|dinner|supper|ramen|sushi|pizza|bistro|bakery|patisserie|gelato|tea|restaurant|osteria|trattoria|izakaya|pub|bar|cocktails?|drinks?|street\s+food|tasting)\b/i;
const STAY_KEYWORD_PATTERN =
  /\b(?:hotel|hostel|airbnb|ryokan|motel|guesthouse|guest\s+house|b&b|aparthotel|resort|inn|lodge)\b/i;
const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const INLINE_COST_WITH_LABEL_PATTERN =
  /(?:(?:total|price|fare|cost)\s*[:\-–—]?\s*)?(?:[€$¥£]\s*|(?:\b(?:AUD|EUR|USD|GBP|JPY|NZD|CAD|CHF|SGD|HKD|KRW|THB|VND|TRY|RSD|BGN|HUF|CZK|MXN)\s+))(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?/gi;
const BOOKED_WORD_PATTERN = /\b(?:booked|confirmed|reserved)\b/gi;
const EDGE_CLEAN_PATTERN = /^[\s,;:\-–—·|•/]+|[\s,;:\-–—·|•/]+$/g;
const MULTI_SPACE_PATTERN = /\s+/g;

interface ExtractedCost {
  costMinor: number;
  costCurrency?: string;
  raw: string;
}

interface ExtractedMapInfo {
  lat: number;
  lon: number;
  label?: string;
  url?: string;
}

interface ParseContext {
  trip: Trip;
  refDate: Date;
  actions: Action[];
  summaryLines: string[];
  warnings: string[];
  dayByNormTitle: Map<string, Id>;
  newDayIds: Set<Id>;
  existingPlaces: Place[];
  newPlaces: Place[];
  touchedDayIds: Set<Id>;
  counts: {
    days: number;
    entries: number;
    places: number;
    flights: number;
    stays: number;
    meals: number;
    legs: number;
  };
}

function parseTripRefDate(trip: Trip): Date {
  if (trip.startDate !== undefined) {
    const match = ISO_DATE_PATTERN.exec(trip.startDate);
    if (match !== null) {
      return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    }
  }
  return new Date();
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase().replace(MULTI_SPACE_PATTERN, " ");
}

function stripPrefixes(line: string): { text: string; checked: boolean } {
  let text = line.trim();
  let checked = false;
  while (true) {
    if (CHECKED_BOX_PATTERN.test(text)) {
      checked = true;
      text = text.replace(CHECKED_BOX_PATTERN, "").trim();
      continue;
    }
    if (BULLET_PREFIX_PATTERN.test(text)) {
      text = text.replace(BULLET_PREFIX_PATTERN, "").trim();
      continue;
    }
    break;
  }
  return { text, checked };
}

function cleanTitleText(value: string): string {
  let cleaned = value.replace(MULTI_SPACE_PATTERN, " ").trim();
  let previous = "";
  while (cleaned !== previous) {
    previous = cleaned;
    cleaned = cleaned.replace(EDGE_CLEAN_PATTERN, "").trim();
  }
  return cleaned;
}

function extractCost(text: string, tripCurrency: string): ExtractedCost | null {
  const inline = parseInlineCost(text);
  if (inline === null) {
    return null;
  }
  let resolvedCurrency = inline.costCurrency;
  if (inline.raw.trim().startsWith("$") && DOLLAR_CURRENCIES.has(tripCurrency)) {
    resolvedCurrency = tripCurrency;
  }
  const digits = currencyDigits(resolvedCurrency);
  const normalizedDigits = inline.raw.replace(/[^\d.,]/g, "").replace(/,/g, "");
  const [wholePart = "0", fractionPart = ""] = normalizedDigits.split(".");
  if (fractionPart.length > digits) {
    return null;
  }
  const costMinor = Number(`${wholePart}${fractionPart.padEnd(digits, "0")}`);
  if (!Number.isSafeInteger(costMinor) || costMinor < 0) {
    return null;
  }
  return resolvedCurrency === tripCurrency
    ? { costMinor, raw: inline.raw }
    : { costMinor, costCurrency: resolvedCurrency, raw: inline.raw };
}

function stripCostText(text: string, cost: ExtractedCost): string {
  const escaped = cost.raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const withLabel = new RegExp(`(?:total|price|fare|cost)\\s*[:\\-–—]?\\s*${escaped}`, "i");
  if (withLabel.test(text)) {
    return text.replace(withLabel, " ");
  }
  return text.replace(cost.raw, " ");
}

function extractConfirmationCode(text: string): { code: string; raw: string } | null {
  const match = CONFIRMATION_PATTERN.exec(text);
  if (match === null) {
    return null;
  }
  const code = match[1].toUpperCase();
  if (!/\d/.test(code) && code.length < 5) {
    return null;
  }
  return { code, raw: match[0] };
}

function extractFlightNumber(text: string, forceContext = false): string | null {
  const explicit = EXPLICIT_FLIGHT_PATTERN.exec(text);
  if (explicit !== null) {
    return `${explicit[1].toUpperCase()}${explicit[2]}`;
  }
  if (!forceContext && !FLIGHT_CONTEXT_PATTERN.test(text)) {
    return null;
  }
  const bare = BARE_FLIGHT_PATTERN.exec(text);
  if (bare === null) {
    return null;
  }
  const prefix = bare[1].toUpperCase();
  if (FALSE_POSITIVE_FLIGHT_PREFIXES.has(prefix)) {
    return null;
  }
  return `${prefix}${bare[2]}`;
}

function extractMapInfo(
  text: string,
  warnings: string[],
): { mapInfo: ExtractedMapInfo | null; cleanedText: string; sourceUrl?: string } {
  let cleanedText = text;
  let mapInfo: ExtractedMapInfo | null = null;
  let sourceUrl: string | undefined;

  URL_PATTERN.lastIndex = 0;
  const urls = text.match(URL_PATTERN) ?? [];
  for (const rawUrl of urls) {
    const url = rawUrl.replace(/[.,;!?]+$/, "");
    if (MAP_HOST_PATTERN.test(url)) {
      const parsed = parseMapUrl(url);
      if (parsed !== null && mapInfo === null) {
        mapInfo = {
          lat: parsed.lat,
          lon: parsed.lon,
          ...(parsed.label !== undefined ? { label: parsed.label } : {}),
          url,
        };
        sourceUrl = url;
        cleanedText = cleanedText.replace(url, " ");
        continue;
      }
      if (SHORT_MAP_URL_PATTERN.test(url) && parsed === null) {
        warnings.push(
          `Shortened map link cannot be geocoded offline — paste the full URL for coordinates.`,
        );
        sourceUrl = sourceUrl ?? url;
        cleanedText = cleanedText.replace(url, " ");
        continue;
      }
    }
    if (sourceUrl === undefined) {
      sourceUrl = url;
    }
    cleanedText = cleanedText.replace(url, " ");
  }

  if (mapInfo === null) {
    const coordMatch = DECIMAL_COORD_PAIR_PATTERN.exec(cleanedText);
    if (coordMatch !== null) {
      const parsed = parseMapUrl(coordMatch[0]);
      if (parsed !== null) {
        mapInfo = { lat: parsed.lat, lon: parsed.lon };
        cleanedText = cleanedText.replace(coordMatch[0], " ");
      }
    }
  }

  return {
    mapInfo,
    cleanedText,
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
  };
}

function ensurePlace(
  ctx: ParseContext,
  name: string,
  mapInfo: ExtractedMapInfo | null,
): Id | undefined {
  if (mapInfo === null) {
    return undefined;
  }
  const candidateName = cleanTitleText(mapInfo.label ?? name) || "Map pin";
  const allPlaces = [...ctx.existingPlaces, ...ctx.newPlaces];
  const matched = allPlaces.find(
    (place) =>
      typeof place.lat === "number" &&
      typeof place.lon === "number" &&
      Math.abs(place.lat - mapInfo.lat) < COORD_MATCH_EPSILON &&
      Math.abs(place.lon - mapInfo.lon) < COORD_MATCH_EPSILON,
  );
  if (matched !== undefined) {
    return matched.id;
  }
  const place: Place = {
    id: globalThis.crypto.randomUUID(),
    name: candidateName,
    lat: mapInfo.lat,
    lon: mapInfo.lon,
  };
  ctx.newPlaces.push(place);
  ctx.actions.push({ op: "place.add", place });
  ctx.counts.places += 1;
  return place.id;
}

function ensureDayForHeading(
  ctx: ParseContext,
  dayNumber: string,
  parenText: string | undefined,
  suffixText: string | undefined,
): Id {
  const cleanSuffix = suffixText ? cleanTitleText(suffixText) : "";
  const formattedTitle =
    cleanSuffix !== "" ? `Day ${dayNumber}: ${cleanSuffix}` : `Day ${dayNumber}`;
  const normFull = normalizeKey(formattedTitle);
  const existingExact = ctx.dayByNormTitle.get(normFull);
  if (existingExact !== undefined) {
    return existingExact;
  }

  let parsedDate: string | undefined;
  if (parenText !== undefined && parenText.trim() !== "") {
    parsedDate = parseSmartInput(parenText, ctx.refDate).date;
    if (parsedDate !== undefined) {
      const dateMatch = ctx.trip.days.find(
        (day) => day.kind !== "bucket" && day.date === parsedDate,
      );
      if (dateMatch !== undefined && cleanSuffix === "") {
        return dateMatch.id;
      }
    }
  }

  const day: Day = {
    id: globalThis.crypto.randomUUID(),
    title: formattedTitle,
    ...(parsedDate !== undefined ? { date: parsedDate } : {}),
  };
  ctx.actions.push({ op: "day.add", day });
  ctx.dayByNormTitle.set(normFull, day.id);
  ctx.newDayIds.add(day.id);
  ctx.counts.days += 1;
  return day.id;
}

function formatEntrySummary(ctx: ParseContext, entry: Entry, hasCoords: boolean): string {
  const parts: string[] = [];
  if (entry.date !== undefined) {
    parts.push(entry.date);
  }
  if (entry.time !== undefined) {
    parts.push(entry.time);
  }
  const kindLabel =
    entry.kind === "leg"
      ? modeLabel(entry.mode ?? "other")
      : entry.kind === "stay"
        ? "Stay"
        : entry.kind === "meal"
          ? "Meal"
          : "Stop";
  let headline = `${kindLabel}: ${entry.title}`;
  if (entry.number !== undefined) {
    headline += ` (${entry.number})`;
  }
  if (entry.endDate !== undefined) {
    parts.push(`→ ${entry.endDate}`);
  } else if (entry.durationMin !== undefined) {
    parts.push(formatDurationMin(entry.durationMin));
  }
  if (entry.costMinor !== undefined) {
    parts.push(formatMoney(entry.costMinor, entry.costCurrency ?? ctx.trip.currency));
  }
  if (hasCoords) {
    parts.push("geotagged");
  }
  if (entry.booked === true) {
    parts.push("booked");
  }
  return parts.length > 0 ? `${headline} · ${parts.join(" · ")}` : headline;
}

function inferEntryType(
  rawText: string,
  flightNumber: string | null,
  hasStayDates: boolean,
): { kind: Kind; mode?: Mode } {
  if (flightNumber !== null) {
    return { kind: "leg", mode: "flight" };
  }
  if (hasStayDates) {
    return { kind: "stay" };
  }
  const inferred = inferCaptureKind(rawText);
  if (inferred !== null) {
    return inferred.kind === "leg" ? { kind: "leg", mode: inferred.mode } : { kind: inferred.kind };
  }
  if (MEAL_PATTERN.test(rawText)) {
    return { kind: "meal" };
  }
  return { kind: "visit" };
}

function pushEntry(ctx: ParseContext, entry: Entry, hasCoords: boolean): void {
  ctx.actions.push({ op: "entry.add", entry });
  ctx.counts.entries += 1;
  if (entry.dayId !== undefined) {
    ctx.touchedDayIds.add(entry.dayId);
  }
  if (entry.kind === "stay") {
    ctx.counts.stays += 1;
  } else if (entry.kind === "meal") {
    ctx.counts.meals += 1;
  } else if (entry.kind === "leg") {
    ctx.counts.legs += 1;
    if (entry.mode === "flight") {
      ctx.counts.flights += 1;
    }
  }
  if (ctx.summaryLines.length < MAX_SUMMARY_LINES) {
    ctx.summaryLines.push(formatEntrySummary(ctx, entry, hasCoords));
  }
}

function splitIntoBlocks(rawText: string): string[][] {
  const lines = rawText.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[][] = [];
  let current: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === "") {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      continue;
    }
    if (DIVIDER_LINE_PATTERN.test(trimmed)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      continue;
    }
    if (DAY_HEADING_PATTERN.test(stripPrefixes(trimmed).text)) {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
      blocks.push([trimmed]);
      continue;
    }
    current.push(trimmed);
  }
  if (current.length > 0) {
    blocks.push(current);
  }
  return blocks;
}

function isListBlock(lines: readonly string[]): boolean {
  return lines.some((line) => BULLET_PREFIX_PATTERN.test(line));
}

function isFlightConfirmationBlock(lines: readonly string[]): boolean {
  if (lines.length < 2 || isListBlock(lines)) {
    return false;
  }
  const joined = lines.join("\n");
  const hasFlightNumber = extractFlightNumber(joined) !== null;
  const hasBookingOrTimes =
    CONFIRMATION_PATTERN.test(joined) ||
    lines.some((line) => DEPART_LINE_PATTERN.test(line) || ARRIVE_LINE_PATTERN.test(line)) ||
    ROUTE_CODES_PATTERN.test(joined);
  return hasFlightNumber && hasBookingOrTimes;
}

function isStayConfirmationBlock(lines: readonly string[]): boolean {
  if (lines.length < 2 || isListBlock(lines)) {
    return false;
  }
  const joined = lines.join("\n");
  const hasCheckInOut = lines.some(
    (line) => CHECK_IN_LINE_PATTERN.test(line) || CHECK_OUT_LINE_PATTERN.test(line),
  );
  if (!hasCheckInOut) {
    return false;
  }
  if (FLIGHT_CONTEXT_PATTERN.test(joined) && extractFlightNumber(joined) !== null) {
    return false;
  }
  return true;
}

function parseFlightBlock(
  ctx: ParseContext,
  lines: readonly string[],
  activeDayId: Id | undefined,
): void {
  const joined = lines.join("\n");
  const flightNumber = extractFlightNumber(joined, true);
  const confirmation = extractConfirmationCode(joined);
  const route = ROUTE_CODES_PATTERN.exec(joined);
  const cost = extractCost(joined, ctx.trip.currency);

  let depDate: string | undefined;
  let depTime: string | undefined;
  let arrDate: string | undefined;
  let arrTime: string | undefined;
  const notes: string[] = [];

  for (const line of lines) {
    const depMatch = DEPART_LINE_PATTERN.exec(line);
    if (depMatch !== null) {
      const parsed = parseSmartInput(depMatch[1], ctx.refDate);
      depDate = parsed.date ?? depDate;
      depTime = parsed.time ?? depTime;
      continue;
    }
    const arrMatch = ARRIVE_LINE_PATTERN.exec(line);
    if (arrMatch !== null) {
      const parsed = parseSmartInput(arrMatch[1], ctx.refDate);
      arrDate = parsed.date ?? arrDate;
      arrTime = parsed.time ?? arrTime;
      continue;
    }
    if (
      CONFIRMATION_ONLY_LINE_PATTERN.test(line) ||
      COST_LABEL_PATTERN.test(line) ||
      ROUTE_CODES_PATTERN.test(line)
    ) {
      continue;
    }
    if (depDate === undefined && depTime === undefined) {
      const lineSmart = parseSmartInput(line, ctx.refDate);
      if (lineSmart.date !== undefined && lineSmart.time !== undefined) {
        depDate = lineSmart.date;
        depTime = lineSmart.time;
      }
    }
  }

  if (confirmation !== null) {
    notes.push(`Confirmation: ${confirmation.code}`);
  }
  const routeLabel = route !== null ? `${route[1]} → ${route[2]}` : "";
  const titleParts = ["Flight"];
  if (flightNumber !== null) {
    titleParts.push(flightNumber);
  }
  if (routeLabel !== "") {
    titleParts.push(routeLabel);
  }
  const title = titleParts.join(" ");

  const entry: Entry = {
    id: globalThis.crypto.randomUUID(),
    kind: "leg",
    mode: "flight",
    title,
    booked: true,
    ...(activeDayId !== undefined ? { dayId: activeDayId } : {}),
    ...(flightNumber !== null
      ? { number: flightNumber }
      : confirmation !== null
        ? { number: confirmation.code }
        : {}),
    ...(depDate !== undefined ? { date: depDate } : {}),
    ...(depTime !== undefined ? { time: depTime } : {}),
    ...(arrDate !== undefined ? { endDate: arrDate } : {}),
    ...(arrTime !== undefined ? { endTime: arrTime } : {}),
    ...(cost !== null ? { costMinor: cost.costMinor } : {}),
    ...(cost?.costCurrency !== undefined ? { costCurrency: cost.costCurrency } : {}),
    ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
  };

  pushEntry(ctx, entry, false);
}

function parseStayBlock(
  ctx: ParseContext,
  lines: readonly string[],
  activeDayId: Id | undefined,
): void {
  const joined = lines.join("\n");
  const { mapInfo, sourceUrl } = extractMapInfo(joined, ctx.warnings);
  const confirmation = extractConfirmationCode(joined);
  const cost = extractCost(joined, ctx.trip.currency);

  let stayName = "";
  let checkInDate: string | undefined;
  let checkInTime: string | undefined;
  let checkOutDate: string | undefined;
  let checkOutTime: string | undefined;
  let address: string | undefined;

  for (const rawLine of lines) {
    const line = stripPrefixes(rawLine).text;
    const hotelMatch = HOTEL_LABEL_PATTERN.exec(line);
    if (hotelMatch !== null && stayName === "") {
      stayName = cleanTitleText(hotelMatch[1]);
      continue;
    }
    const checkInMatch = CHECK_IN_LINE_PATTERN.exec(line);
    if (checkInMatch !== null) {
      const parsed = parseSmartInput(checkInMatch[1], ctx.refDate);
      checkInDate = parsed.date ?? checkInDate;
      checkInTime = parsed.time ?? checkInTime;
      continue;
    }
    const checkOutMatch = CHECK_OUT_LINE_PATTERN.exec(line);
    if (checkOutMatch !== null) {
      const parsed = parseSmartInput(checkOutMatch[1], ctx.refDate);
      checkOutDate = parsed.date ?? checkOutDate;
      checkOutTime = parsed.time ?? checkOutTime;
      continue;
    }
    const addressMatch = ADDRESS_LINE_PATTERN.exec(line);
    if (addressMatch !== null) {
      address = cleanTitleText(addressMatch[1]);
      continue;
    }
    if (
      stayName === "" &&
      !METADATA_LABEL_PATTERN.test(line) &&
      !CONFIRMATION_ONLY_LINE_PATTERN.test(line) &&
      !COST_LABEL_PATTERN.test(line)
    ) {
      const stripped = line.replace(URL_PATTERN, " ");
      const candidate = cleanTitleText(stripped);
      if (candidate !== "") {
        stayName = candidate;
      }
    }
  }

  const title = stayName || mapInfo?.label || "Hotel stay";
  let placeId = ensurePlace(ctx, title, mapInfo);
  if (placeId === undefined && address !== undefined) {
    const place: Place = {
      id: globalThis.crypto.randomUUID(),
      name: title,
      address,
    };
    ctx.newPlaces.push(place);
    ctx.actions.push({ op: "place.add", place });
    ctx.counts.places += 1;
    placeId = place.id;
  }

  const notes: string[] = [];
  if (address !== undefined && mapInfo !== null) {
    notes.push(address);
  }
  if (confirmation !== null) {
    notes.push(`Confirmation: ${confirmation.code}`);
  }

  const entry: Entry = {
    id: globalThis.crypto.randomUUID(),
    kind: "stay",
    title,
    booked: true,
    ...(activeDayId !== undefined ? { dayId: activeDayId } : {}),
    ...(placeId !== undefined ? { placeId } : {}),
    ...(checkInDate !== undefined ? { date: checkInDate } : {}),
    ...(checkInTime !== undefined ? { time: checkInTime } : {}),
    ...(checkOutDate !== undefined ? { endDate: checkOutDate } : {}),
    ...(checkOutTime !== undefined ? { endTime: checkOutTime } : {}),
    ...(confirmation !== null ? { number: confirmation.code } : {}),
    ...(cost !== null ? { costMinor: cost.costMinor } : {}),
    ...(cost?.costCurrency !== undefined ? { costCurrency: cost.costCurrency } : {}),
    ...(sourceUrl !== undefined ? { source: sourceUrl } : {}),
    ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
  };

  pushEntry(ctx, entry, mapInfo !== null);
}

function parseSingleLine(
  ctx: ParseContext,
  rawLine: string,
  activeDayId: Id | undefined,
): Id | undefined {
  const { text: withoutPrefix, checked } = stripPrefixes(rawLine);
  if (withoutPrefix === "") {
    return activeDayId;
  }

  const dayMatch = DAY_HEADING_PATTERN.exec(withoutPrefix);
  if (dayMatch !== null) {
    return ensureDayForHeading(ctx, dayMatch[1], dayMatch[2], dayMatch[3]);
  }

  const { mapInfo, cleanedText: afterUrl, sourceUrl } = extractMapInfo(withoutPrefix, ctx.warnings);
  let working = afterUrl;

  const confirmation = extractConfirmationCode(working);
  if (confirmation !== null) {
    working = working.replace(confirmation.raw, " ");
  }

  const flightNumber = extractFlightNumber(withoutPrefix);
  const cost = extractCost(working, ctx.trip.currency);
  if (cost !== null) {
    working = stripCostText(working, cost);
  }

  // Also remove any secondary inline cost labels if regex differed only by spacing.
  const maskedForSmart = working.replace(INLINE_COST_WITH_LABEL_PATTERN, (match) =>
    " ".repeat(match.length),
  );
  const smart = parseSmartInput(maskedForSmart, ctx.refDate);
  const suggestions = recognizeSuggestions(withoutPrefix, ctx.trip.currency);
  const isBooked =
    checked ||
    confirmation !== null ||
    suggestions.some((suggestion) => suggestion.kind === "booked");
  const softTimeSuggestion = suggestions.find((suggestion) => suggestion.kind === "softTime");
  const isIdea = suggestions.some((suggestion) => suggestion.kind === "hedge");

  let title = smart.cleanTitle;
  // Strip explicit "booked"/"confirmed" qualifiers only when other title text remains.
  if (suggestions.some((suggestion) => suggestion.kind === "booked")) {
    const withoutBooked = cleanTitleText(title.replace(BOOKED_WORD_PATTERN, " "));
    if (withoutBooked !== "") {
      title = withoutBooked;
    }
  }
  title = cleanTitleText(title);

  if (title === "" && mapInfo?.label !== undefined) {
    title = cleanTitleText(mapInfo.label);
  }
  if (title === "" && mapInfo !== null) {
    title = `Pin (${mapInfo.lat.toFixed(4)}, ${mapInfo.lon.toFixed(4)})`;
  }
  if (title === "" && flightNumber !== null) {
    title = `Flight ${flightNumber}`;
  }
  if (title === "") {
    return activeDayId;
  }

  const placeId = ensurePlace(ctx, title, mapInfo);
  const inferred = inferEntryType(
    withoutPrefix,
    flightNumber,
    STAY_KEYWORD_PATTERN.test(withoutPrefix) && CHECK_IN_LINE_PATTERN.test(withoutPrefix),
  );

  const notes: string[] = [];
  if (flightNumber !== null && confirmation !== null) {
    notes.push(`Confirmation: ${confirmation.code}`);
  }
  const entryNumber = flightNumber ?? confirmation?.code;

  const entry: Entry = {
    id: globalThis.crypto.randomUUID(),
    kind: inferred.kind,
    title,
    ...(inferred.mode !== undefined ? { mode: inferred.mode } : {}),
    ...(activeDayId !== undefined ? { dayId: activeDayId } : {}),
    ...(placeId !== undefined ? { placeId } : {}),
    ...(smart.date !== undefined ? { date: smart.date } : {}),
    ...(smart.time !== undefined ? { time: smart.time } : {}),
    ...(smart.endTime !== undefined ? { endTime: smart.endTime } : {}),
    ...(smart.durationMin !== undefined ? { durationMin: smart.durationMin } : {}),
    ...(smart.time === undefined && softTimeSuggestion?.kind === "softTime"
      ? { softTime: normalizeSoftTime(softTimeSuggestion.value) }
      : {}),
    ...(entryNumber !== undefined ? { number: entryNumber } : {}),
    ...(isBooked ? { booked: true } : {}),
    ...(isIdea ? { isIdea: true } : {}),
    ...(cost !== null ? { costMinor: cost.costMinor } : {}),
    ...(cost?.costCurrency !== undefined ? { costCurrency: cost.costCurrency } : {}),
    ...(sourceUrl !== undefined ? { source: sourceUrl } : {}),
    ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
  };

  pushEntry(ctx, entry, mapInfo !== null);
  return activeDayId;
}

function buildTitleAndRationale(
  ctx: ParseContext,
  targetDay: Day | undefined,
): { title: string; rationale: string } {
  const { days, entries, places, flights, stays } = ctx.counts;
  const parts: string[] = [];
  if (days > 0) {
    parts.push(`${days} ${days === 1 ? "day" : "days"}`);
  }
  if (stays > 0) {
    parts.push(`${stays} ${stays === 1 ? "stay" : "stays"}`);
  }
  if (flights > 0) {
    parts.push(`${flights} ${flights === 1 ? "flight" : "flights"}`);
  }
  const otherEntries = entries - stays - flights;
  if (otherEntries > 0) {
    const noun = places === otherEntries && otherEntries > 0 ? "place" : "stop";
    parts.push(`${otherEntries} ${otherEntries === 1 ? noun : `${noun}s`}`);
  }
  if (places > 0 && otherEntries !== places) {
    parts.push(`${places} geotagged ${places === 1 ? "place" : "places"}`);
  }

  let title = "Import pasted notes";
  if (days > 0) {
    title =
      entries > 0
        ? `Import ${days} ${days === 1 ? "day" : "days"} (${entries} ${entries === 1 ? "item" : "items"})`
        : `Import ${days} ${days === 1 ? "day" : "days"}`;
  } else if (entries === 1 && stays === 1) {
    title = `Import stay`;
  } else if (entries === 1 && flights === 1) {
    title = `Import flight`;
  } else if (entries > 0) {
    const noun = places === entries ? "map place" : "item";
    const base = `Import ${entries} ${entries === 1 ? noun : `${noun}s`}`;
    title = targetDay !== undefined ? `${base} to ${targetDay.title}` : base;
  }

  const rationale =
    parts.length > 0
      ? `Parsed from pasted text — ${parts.join(", ")}.`
      : "Parsed from pasted text.";

  return { title, rationale };
}

function stripProposals(trip: Trip): Trip {
  if (trip.proposals === undefined) {
    return trip;
  }
  const copy = { ...trip };
  delete copy.proposals;
  return copy;
}

export function parsePastedItinerary(
  rawText: string,
  trip: Trip,
  options?: PasteImportOptions,
): PasteImportResult {
  const trimmed = rawText.trim();
  if (trimmed === "") {
    return {
      title: "",
      rationale: "",
      actions: [],
      summaryLines: [],
      warnings: [],
    };
  }

  const validTargetDay =
    options?.targetDayId !== undefined
      ? trip.days.find((day) => day.id === options.targetDayId)
      : undefined;

  const dayByNormTitle = new Map<string, Id>();
  for (const day of trip.days) {
    if (day.kind !== "bucket") {
      dayByNormTitle.set(normalizeKey(day.title), day.id);
    }
  }

  const ctx: ParseContext = {
    trip,
    refDate: parseTripRefDate(trip),
    actions: [],
    summaryLines: [],
    warnings: [],
    dayByNormTitle,
    newDayIds: new Set(),
    existingPlaces: [...trip.places],
    newPlaces: [],
    touchedDayIds: new Set(),
    counts: {
      days: 0,
      entries: 0,
      places: 0,
      flights: 0,
      stays: 0,
      meals: 0,
      legs: 0,
    },
  };

  let activeDayId: Id | undefined = validTargetDay?.id;
  const blocks = splitIntoBlocks(trimmed);
  if (blocks.length === 0) {
    return {
      title: "",
      rationale: "",
      actions: [],
      summaryLines: [],
      warnings: [],
    };
  }
  for (const block of blocks) {
    if (isFlightConfirmationBlock(block)) {
      parseFlightBlock(ctx, block, activeDayId);
      continue;
    }
    if (isStayConfirmationBlock(block)) {
      parseStayBlock(ctx, block, activeDayId);
      continue;
    }
    for (const line of block) {
      activeDayId = parseSingleLine(ctx, line, activeDayId);
    }
  }

  if (ctx.actions.length === 0) {
    return {
      title: "",
      rationale: "",
      actions: [],
      summaryLines: [],
      warnings: ["No itinerary items, bookings, or map links detected in the pasted text."],
    };
  }

  // Only attach targetDayId when every added item lands in a single existing day.
  let proposalTargetDayId: Id | undefined;
  if (ctx.newDayIds.size === 0 && ctx.touchedDayIds.size === 1) {
    const [onlyDayId] = ctx.touchedDayIds;
    if (trip.days.some((day) => day.id === onlyDayId)) {
      proposalTargetDayId = onlyDayId;
    }
  }
  const proposalTargetDay =
    proposalTargetDayId !== undefined
      ? trip.days.find((day) => day.id === proposalTargetDayId)
      : undefined;

  const { title, rationale } = buildTitleAndRationale(ctx, proposalTargetDay);

  if (ctx.counts.entries > MAX_SUMMARY_LINES) {
    ctx.summaryLines.push(`+${ctx.counts.entries - MAX_SUMMARY_LINES} more items`);
  }

  try {
    propose(stripProposals(trip), {
      tripId: trip.id,
      revision: trip.revision,
      actions: ctx.actions,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.warnings.push(`Validation issue: ${message}`);
  }

  return {
    title,
    rationale,
    ...(proposalTargetDayId !== undefined ? { targetDayId: proposalTargetDayId } : {}),
    actions: ctx.actions,
    summaryLines: ctx.summaryLines,
    warnings: ctx.warnings,
  };
}
