// Pure local read-only sharing codec, Waybook Passport stats, and shareable
// 1200x630 SVG editorial Route Card generator (zero external dependencies).

import type { Entry, Mode, Trip } from "./types.ts";
import { dayDate, isActiveEntry, tripBudget } from "./model.ts";
import { decode, encode } from "./store.ts";
import { computeTripMetrics } from "./undoTree.ts";
import { detectTripCountries } from "./countryGuide.ts";
import { convertMinor, formatMoney } from "./fx.ts";
import { isTransitDay, tripDurationSummary } from "./dayLabels.ts";
import { listBranchAnchorDays } from "./detour.ts";

const SHARE_HASH_PREFIX = "#share/";
const SNAPSHOT_HASH_PREFIX = "#snapshot/";
const COMPRESSED_PREFIX = "z1.";
const PLAIN_PREFIX = "j1.";
const VIEW_MODE_KEY = "mode";
const VIEW_MODE_VALUE = "view";
const MAX_URL_HASH_CHARS = 24_000;
const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
const BASE64_PAD_MOD = 4;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
const MAX_COUNTRY_BADGES = 6;
const DAY_PREFIX_PATTERN = /^day\s+\d+\s*[·•:\-–—]\s*/i;
const DAY_PREFIX_EXACT_PATTERN = /^day\s+\d+$/i;
const NON_CITY_SEGMENT_PATTERN =
  /\b(?:overnight\s+train|night\s+train|train|transit|travel|flight|fly|ferry|bus|transfer)\b/i;

const MODE_DISPLAY_ORDER: readonly Mode[] = [
  "flight",
  "train",
  "ferry",
  "bus",
  "drive",
  "cycle",
  "walk",
  "other",
];

const MODE_LABELS: Readonly<Record<Mode, readonly [string, string]>> = {
  flight: ["Flight", "Flights"],
  train: ["Train", "Trains"],
  ferry: ["Ferry", "Ferries"],
  bus: ["Bus", "Buses"],
  drive: ["Drive", "Drives"],
  cycle: ["Cycle", "Cycles"],
  walk: ["Walk", "Walks"],
  other: ["Leg", "Legs"],
};

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export type PassportCardTheme = "light" | "dark";

export interface PassportCountry {
  code: string;
  name: string;
}

export interface PassportRoutePoint {
  label: string;
  lat: number;
  lon: number;
}

export interface PassportStats {
  title: string;
  dateRangeLabel: string;
  durationLabel: string;
  currency: string;
  countries: PassportCountry[];
  cities: string[];
  dayCount: number;
  nightCount: number;
  stopCount: number;
  bookedStopCount: number;
  bookedPercent: number;
  totalKm: number;
  bookedMinor: number;
  plannedMinor: number;
  actualMinor: number;
  transportCounts: Partial<Record<Mode, number>>;
  routePoints: PassportRoutePoint[];
}

export interface EncodedReadOnlySnapshot {
  hash: string;
  encodedBytes: number;
  tooLargeForUrl: boolean;
}

interface EntryWithActualCost extends Entry {
  actualCostMinor?: number;
}

interface ThemePalette {
  canvas: string;
  card: string;
  hairline: string;
  ink: string;
  muted: string;
  subtle: string;
  accent: string;
  accentSoft: string;
  accentBorder: string;
  tile: string;
  track: string;
  mapBg: string;
  grid: string;
  startDot: string;
  startGlow: string;
  endGlow: string;
}

const PALETTES: Readonly<Record<PassportCardTheme, ThemePalette>> = {
  light: {
    canvas: "#f7f6f3",
    card: "#ffffff",
    hairline: "#e5e7eb",
    ink: "#1f2328",
    muted: "#57606a",
    subtle: "#8c959f",
    accent: "#2563eb",
    accentSoft: "#eff6ff",
    accentBorder: "#bfdbfe",
    tile: "#f7f6f3",
    track: "#e5e7eb",
    mapBg: "#f8fafc",
    grid: "#e2e8f0",
    startDot: "#16a34a",
    startGlow: "#16a34a",
    endGlow: "#2563eb",
  },
  dark: {
    canvas: "#141517",
    card: "#1c1e22",
    hairline: "#2c3038",
    ink: "#f0f2f5",
    muted: "#9aa4b2",
    subtle: "#6e7781",
    accent: "#60a5fa",
    accentSoft: "#172554",
    accentBorder: "#1d4ed8",
    tile: "#23262d",
    track: "#323741",
    mapBg: "#15181e",
    grid: "#262b34",
    startDot: "#4ade80",
    startGlow: "#4ade80",
    endGlow: "#60a5fa",
  },
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (encoded.length === 0) {
    return new Uint8Array(0);
  }
  if (!BASE64URL_PATTERN.test(encoded)) {
    throw new Error("Invalid snapshot base64url payload");
  }
  if (encoded.length % BASE64_PAD_MOD === 1) {
    throw new Error("Invalid snapshot base64url length");
  }
  let padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const paddingChars = (BASE64_PAD_MOD - (padded.length % BASE64_PAD_MOD)) % BASE64_PAD_MOD;
  padded += "=".repeat(paddingChars);

  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function concatBytes(chunks: readonly Uint8Array[], totalLength: number): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function compressDeflateRaw(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  await writePromise;
  return concatBytes(chunks, total);
}

async function decompressDeflateRaw(
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > MAX_DECOMPRESSED_BYTES) {
      await reader.cancel("Snapshot exceeds maximum allowed decompressed size");
      throw new Error("Snapshot exceeds maximum allowed decompressed size");
    }
    chunks.push(value);
  }
  await writePromise;
  return concatBytes(chunks, total);
}

function toArrayBufferCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

/**
 * Appends `?mode=view` to a `#share/<tripId>/<key>` link cleanly, preserving
 * origin, path, search params, and existing fragment parameters.
 */
export function toReadOnlyShareUrl(shareUrl: string): string {
  const trimmed = shareUrl.trim();
  const hashIndex = trimmed.indexOf("#");
  if (hashIndex === -1) {
    return trimmed;
  }

  const beforeHash = trimmed.slice(0, hashIndex);
  const hash = trimmed.slice(hashIndex);
  if (!hash.startsWith(SHARE_HASH_PREFIX)) {
    return trimmed;
  }

  const queryIndex = hash.indexOf("?");
  const routePart = queryIndex === -1 ? hash : hash.slice(0, queryIndex);
  const rawQuery = queryIndex === -1 ? "" : hash.slice(queryIndex + 1);
  const params = new URLSearchParams(rawQuery);
  params.set(VIEW_MODE_KEY, VIEW_MODE_VALUE);
  return `${beforeHash}${routePart}?${params.toString()}`;
}

/**
 * Returns true when a URL hash represents a read-only live share link
 * (`#share/<tripId>/<key>?mode=view`) or an offline snapshot (`#snapshot/<payload>`).
 */
export function isReadOnlyShareHash(hash: string): boolean {
  const trimmed = hash.trim();
  if (trimmed.startsWith(SNAPSHOT_HASH_PREFIX)) {
    const payload = trimmed.slice(SNAPSHOT_HASH_PREFIX.length).trim();
    return payload.length > 0;
  }
  if (!trimmed.startsWith(SHARE_HASH_PREFIX)) {
    return false;
  }
  const queryIndex = trimmed.indexOf("?");
  if (queryIndex === -1) {
    return false;
  }
  const routePath = trimmed.slice(SHARE_HASH_PREFIX.length, queryIndex);
  const segments = routePath.split("/").filter((segment) => segment.length > 0);
  if (segments.length < 2) {
    return false;
  }
  const params = new URLSearchParams(trimmed.slice(queryIndex + 1));
  return params.get(VIEW_MODE_KEY) === VIEW_MODE_VALUE;
}

/**
 * Encodes a trip into a self-contained offline `#snapshot/<payload>` hash.
 * Strips proposals (and optionally entry notes), serializes with the v1 backup
 * wire format, and compresses via `deflate-raw` (`z1.`) when available with
 * plain UTF-8 base64url fallback (`j1.`).
 */
export async function encodeReadOnlySnapshot(
  trip: Trip,
  options?: { stripNotes?: boolean },
): Promise<EncodedReadOnlySnapshot> {
  const snapshot = structuredClone(trip);
  delete snapshot.proposals;
  if (options?.stripNotes === true) {
    for (const entry of snapshot.entries) {
      delete entry.note;
    }
  }

  const json = encode(snapshot);
  const rawBytes = toArrayBufferCopy(textEncoder.encode(json));

  let payload: string;
  let encodedBytes: number;
  if (typeof globalThis.CompressionStream === "function") {
    const compressed = await compressDeflateRaw(rawBytes);
    payload = `${COMPRESSED_PREFIX}${bytesToBase64Url(compressed)}`;
    encodedBytes = compressed.byteLength;
  } else {
    payload = `${PLAIN_PREFIX}${bytesToBase64Url(rawBytes)}`;
    encodedBytes = rawBytes.byteLength;
  }

  const hash = `${SNAPSHOT_HASH_PREFIX}${payload}`;
  return {
    hash,
    encodedBytes,
    tooLargeForUrl: hash.length > MAX_URL_HASH_CHARS,
  };
}

/**
 * Decodes a `#snapshot/<payload>` hash (or raw `z1.` / `j1.` payload) back
 * into a canonical validated `Trip`.
 */
export async function decodeReadOnlySnapshot(hashOrPayload: string): Promise<Trip> {
  const trimmed = hashOrPayload.trim();
  const payload = trimmed.startsWith(SNAPSHOT_HASH_PREFIX)
    ? trimmed.slice(SNAPSHOT_HASH_PREFIX.length)
    : trimmed;

  if (payload.length === 0) {
    throw new Error("Snapshot payload is empty");
  }

  let jsonBytes: Uint8Array;
  if (payload.startsWith(COMPRESSED_PREFIX)) {
    if (typeof globalThis.DecompressionStream !== "function") {
      throw new Error("Cannot decode compressed snapshot: DecompressionStream is unavailable");
    }
    const compressed = base64UrlToBytes(payload.slice(COMPRESSED_PREFIX.length));
    if (compressed.byteLength === 0) {
      throw new Error("Snapshot compressed payload is empty");
    }
    jsonBytes = await decompressDeflateRaw(compressed);
  } else if (payload.startsWith(PLAIN_PREFIX)) {
    jsonBytes = base64UrlToBytes(payload.slice(PLAIN_PREFIX.length));
    if (jsonBytes.byteLength === 0) {
      throw new Error("Snapshot plain payload is empty");
    }
  } else {
    throw new Error("Unsupported snapshot format prefix");
  }

  let json: string;
  try {
    json = textDecoder.decode(jsonBytes);
  } catch {
    throw new Error("Snapshot payload is not valid UTF-8");
  }

  return decode(json);
}

function parseIsoDateUtc(iso: string): Date | undefined {
  const match = DATE_PATTERN.exec(iso);
  if (!match) {
    return undefined;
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
    return undefined;
  }
  return date;
}

function formatDateRangeLabel(trip: Trip): string {
  const dates: string[] = [];
  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    const iso = dayDate(trip, day.id);
    if (iso !== "" && DATE_PATTERN.test(iso)) {
      dates.push(iso);
    }
  }
  if (dates.length === 0) {
    const windowText = trip.window?.trim();
    return windowText && windowText.length > 0 ? windowText : "Flexible dates";
  }

  dates.sort();
  const startIso = dates[0];
  const endIso = dates[dates.length - 1];
  const start = parseIsoDateUtc(startIso);
  const end = parseIsoDateUtc(endIso);
  if (!start || !end) {
    const windowText = trip.window?.trim();
    return windowText && windowText.length > 0 ? windowText : "Flexible dates";
  }

  const fullFmt = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  const monthDayFmt = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

  if (startIso === endIso) {
    return fullFmt.format(start);
  }
  if (start.getUTCFullYear() === end.getUTCFullYear()) {
    if (start.getUTCMonth() === end.getUTCMonth()) {
      const monthName = new Intl.DateTimeFormat("en-US", {
        month: "short",
        timeZone: "UTC",
      }).format(start);
      return `${monthName} ${start.getUTCDate()}–${end.getUTCDate()}, ${start.getUTCFullYear()}`;
    }
    return `${monthDayFmt.format(start)} – ${fullFmt.format(end)}`;
  }
  return `${fullFmt.format(start)} – ${fullFmt.format(end)}`;
}

function stripDayPrefix(title: string): string {
  let remainder = title.trim();
  let changed = true;
  while (changed) {
    changed = false;
    const next = remainder.replace(DAY_PREFIX_PATTERN, "").trim();
    if (next !== remainder) {
      remainder = next;
      changed = true;
    }
  }
  return DAY_PREFIX_EXACT_PATTERN.test(remainder) ? "" : remainder;
}

function extractCities(trip: Trip): string[] {
  const seen = new Set<string>();
  const cities: string[] = [];
  for (const day of trip.days) {
    if (day.kind === "bucket" || isTransitDay(trip, day)) {
      continue;
    }
    const cleaned = stripDayPrefix(day.title);
    if (cleaned === "") {
      continue;
    }
    const parts = cleaned
      .split("/")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !NON_CITY_SEGMENT_PATTERN.test(part));
    const candidates = parts.length > 0 ? parts : [cleaned];
    for (const candidate of candidates) {
      const key = candidate.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        cities.push(candidate);
      }
    }
  }
  return cities;
}

function extractRoutePoints(trip: Trip): PassportRoutePoint[] {
  const points: PassportRoutePoint[] = [];
  for (const anchor of listBranchAnchorDays(trip)) {
    if (anchor.isTransit) {
      continue;
    }
    const rawLabel = anchor.label.split("/")[0]?.trim() || anchor.label.trim();
    const previous = points[points.length - 1];
    if (previous !== undefined) {
      const sameLabel = previous.label.toLowerCase() === rawLabel.toLowerCase();
      const sameSpot =
        Math.abs(previous.lat - anchor.lat) < 0.05 && Math.abs(previous.lon - anchor.lon) < 0.05;
      if (sameLabel || sameSpot) {
        continue;
      }
    }
    points.push({ label: rawLabel, lat: anchor.lat, lon: anchor.lon });
  }
  return points;
}

function filterTripForCountries(trip: Trip): Trip {
  const activityPlaceIds = new Set<string>();
  const legDestinationPlaceIds = new Set<string>();
  const legOriginPlaceIds = new Set<string>();
  let hasActivities = false;

  for (const entry of trip.entries) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    if (entry.kind === "stay" || entry.kind === "visit" || entry.kind === "meal") {
      hasActivities = true;
      if (entry.placeId !== undefined) {
        activityPlaceIds.add(entry.placeId);
      }
    } else if (entry.kind === "leg") {
      if (entry.placeId !== undefined) {
        legOriginPlaceIds.add(entry.placeId);
      }
      if (entry.toPlaceId !== undefined) {
        legDestinationPlaceIds.add(entry.toPlaceId);
      }
    }
  }

  if (!hasActivities) {
    return trip;
  }

  const outboundOnlyPlaceIds = new Set<string>();
  for (const placeId of legOriginPlaceIds) {
    if (!activityPlaceIds.has(placeId) && !legDestinationPlaceIds.has(placeId)) {
      outboundOnlyPlaceIds.add(placeId);
    }
  }
  if (outboundOnlyPlaceIds.size === 0) {
    return trip;
  }

  return {
    ...trip,
    places: trip.places.filter((place) => !outboundOnlyPlaceIds.has(place.id)),
  };
}

function resolveActualMinor(trip: Trip, entry: Entry): number | null {
  const rawActual = (entry as EntryWithActualCost).actualCostMinor;
  if (typeof rawActual !== "number" || !Number.isSafeInteger(rawActual) || rawActual < 0) {
    return null;
  }
  if (!entry.costCurrency || entry.costCurrency === trip.currency) {
    return rawActual;
  }
  if (entry.fxRateFixed !== undefined) {
    return convertMinor(rawActual, entry.costCurrency, trip.currency, entry.fxRateFixed);
  }
  const dynamicRate = trip.fxRates?.[entry.costCurrency];
  if (dynamicRate !== undefined) {
    return convertMinor(rawActual, entry.costCurrency, trip.currency, dynamicRate.rate);
  }
  return null;
}

/**
 * Computes headline Waybook Passport statistics for a trip, reusing existing
 * pure model, metrics, FX, duration, and country detection helpers.
 */
export function computePassportStats(trip: Trip): PassportStats {
  const budget = tripBudget(trip);
  const metrics = computeTripMetrics(trip);
  const duration = tripDurationSummary(trip);
  const countries = detectTripCountries(filterTripForCountries(trip)).map((guide) => ({
    code: guide.code,
    name: guide.name,
  }));
  const dayById = new Map(trip.days.map((day) => [day.id, day]));

  let bookedStopCount = 0;
  let actualMinor = 0;
  const transportCounts: Partial<Record<Mode, number>> = {};

  for (const entry of trip.entries) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    const isScheduled = entry.isIdea !== true && day !== undefined && day.kind !== "bucket";
    if (!isScheduled) {
      continue;
    }
    if (entry.booked === true) {
      bookedStopCount += 1;
    }
    const resolvedActual = resolveActualMinor(trip, entry);
    if (resolvedActual !== null) {
      actualMinor += resolvedActual;
    }
    if (entry.kind === "leg") {
      const mode: Mode = entry.mode ?? "other";
      transportCounts[mode] = (transportCounts[mode] ?? 0) + 1;
    }
  }

  const stopCount = metrics.stops;
  const bookedPercent = stopCount > 0 ? Math.round((bookedStopCount / stopCount) * 100) : 0;

  return {
    title: trip.title.trim() || "Untitled trip",
    dateRangeLabel: formatDateRangeLabel(trip),
    durationLabel: duration.label,
    currency: trip.currency,
    countries,
    cities: extractCities(trip),
    dayCount: duration.days,
    nightCount: duration.nights,
    stopCount,
    bookedStopCount,
    bookedPercent,
    totalKm: Math.round(metrics.km * 10) / 10,
    bookedMinor: budget.bookedMinor,
    plannedMinor: budget.plannedMinor,
    actualMinor,
    transportCounts,
    routePoints: extractRoutePoints(trip),
  };
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatKm(km: number): string {
  const formatted = new Intl.NumberFormat("en-US", {
    maximumFractionDigits: km >= 100 ? 0 : 1,
    minimumFractionDigits: km >= 100 || Number.isInteger(km) ? 0 : 1,
  }).format(km);
  return `${formatted} km`;
}

function formatTransportSummary(counts: Partial<Record<Mode, number>>): string {
  const parts: string[] = [];
  for (const mode of MODE_DISPLAY_ORDER) {
    const count = counts[mode] ?? 0;
    if (count <= 0) {
      continue;
    }
    const [singular, plural] = MODE_LABELS[mode];
    parts.push(`${count} ${count === 1 ? singular : plural}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "No transit legs yet";
}

function estimateTextWidth(text: string, fontSize: number): number {
  let units = 0;
  for (const char of text) {
    if ("ilI.,:'|! ".includes(char)) {
      units += 0.34;
    } else if ("mwMW".includes(char)) {
      units += 0.84;
    } else if (char >= "A" && char <= "Z") {
      units += 0.66;
    } else {
      units += 0.56;
    }
  }
  return units * fontSize;
}

function truncateText(text: string, maxWidth: number, fontSize: number): string {
  if (estimateTextWidth(text, fontSize) <= maxWidth) {
    return text;
  }
  let trimmed = text.trimEnd();
  while (trimmed.length > 0 && estimateTextWidth(`${trimmed}…`, fontSize) > maxWidth) {
    trimmed = trimmed.slice(0, -1).trimEnd();
  }
  return `${trimmed}…`;
}

function wrapTitle(title: string, maxWidth: number, fontSize: number, maxLines = 2): string[] {
  const normalized = title.trim().replace(/\s+/g, " ") || "Untitled trip";
  const words = normalized.split(" ");
  const lines: string[] = [];
  let current = "";

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const candidate = current === "" ? word : `${current} ${word}`;
    if (estimateTextWidth(candidate, fontSize) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (lines.length === maxLines - 1) {
      const rest = [current, word, ...words.slice(index + 1)].filter(Boolean).join(" ");
      lines.push(truncateText(rest, maxWidth, fontSize));
      return lines;
    }
    if (current !== "") {
      lines.push(current);
      current = word;
    } else {
      lines.push(truncateText(word, maxWidth, fontSize));
      current = "";
    }
  }
  if (current !== "") {
    lines.push(truncateText(current, maxWidth, fontSize));
  }
  return lines.slice(0, maxLines);
}

interface ProjectedPoint {
  label: string;
  lat: number;
  lon: number;
  x: number;
  y: number;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function boxesOverlap(a: Box, b: Box, pad = 4): boolean {
  return (
    a.left - pad < b.right &&
    a.right + pad > b.left &&
    a.top - pad < b.bottom &&
    a.bottom + pad > b.top
  );
}

function projectRoutePoints(
  routePoints: readonly PassportRoutePoint[],
  mapX: number,
  mapY: number,
  mapW: number,
  mapH: number,
): ProjectedPoint[] {
  if (routePoints.length === 0) {
    return [];
  }
  const padX = 56;
  const padTop = 60;
  const padBottom = 78;
  const innerW = Math.max(1, mapW - padX * 2);
  const innerH = Math.max(1, mapH - padTop - padBottom);
  const centerX = mapX + mapW / 2;
  const centerY = mapY + padTop + innerH / 2;

  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const pt of routePoints) {
    if (pt.lat < minLat) {
      minLat = pt.lat;
    }
    if (pt.lat > maxLat) {
      maxLat = pt.lat;
    }
    if (pt.lon < minLon) {
      minLon = pt.lon;
    }
    if (pt.lon > maxLon) {
      maxLon = pt.lon;
    }
  }

  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const lonScale = Math.max(0.2, Math.cos(midLatRad));
  const rawW = (maxLon - minLon) * lonScale;
  const rawH = maxLat - minLat;

  if (routePoints.length === 1 || (rawW < 1e-5 && rawH < 1e-5)) {
    return routePoints.map((pt) => ({
      ...pt,
      x: centerX,
      y: centerY,
    }));
  }

  const safeW = Math.max(rawW, 1e-5);
  const safeH = Math.max(rawH, 1e-5);
  const scale = Math.min(innerW / safeW, innerH / safeH);
  const drawW = rawW * scale;
  const drawH = rawH * scale;
  const offsetX = centerX - drawW / 2;
  const offsetY = centerY - drawH / 2;

  return routePoints.map((pt) => ({
    ...pt,
    x: offsetX + (pt.lon - minLon) * lonScale * scale,
    y: offsetY + (maxLat - pt.lat) * scale,
  }));
}

function buildSmoothRoutePath(points: readonly ProjectedPoint[]): string {
  if (points.length < 2) {
    return "";
  }
  const fmt = (n: number): string => n.toFixed(1);
  if (points.length === 2) {
    return `M ${fmt(points[0].x)} ${fmt(points[0].y)} L ${fmt(points[1].x)} ${fmt(points[1].y)}`;
  }

  const parts: string[] = [`M ${fmt(points[0].x)} ${fmt(points[0].y)}`];
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    parts.push(`C ${fmt(cp1x)} ${fmt(cp1y)}, ${fmt(cp2x)} ${fmt(cp2y)}, ${fmt(p2.x)} ${fmt(p2.y)}`);
  }
  return parts.join(" ");
}

function renderCountryBadges(
  countries: readonly PassportCountry[],
  startX: number,
  startY: number,
  maxWidth: number,
  palette: ThemePalette,
): { svg: string; bottomY: number } {
  if (countries.length === 0) {
    return { svg: "", bottomY: startY };
  }

  const visible = countries.slice(0, MAX_COUNTRY_BADGES);
  const overflow = countries.length - visible.length;
  const pillLabels = visible.map((country) => `${country.code} · ${country.name}`);
  if (overflow > 0) {
    pillLabels.push(`+${overflow}`);
  }

  const fontSize = 12.5;
  const pillH = 28;
  const gapX = 8;
  const gapY = 8;
  const padX = 12;

  let cursorX = startX;
  let cursorY = startY;
  const parts: string[] = [];

  for (const label of pillLabels) {
    const width = Math.ceil(estimateTextWidth(label, fontSize) + padX * 2);
    if (cursorX > startX && cursorX + width > startX + maxWidth) {
      cursorX = startX;
      cursorY += pillH + gapY;
    }
    const isOverflow = label.startsWith("+");
    const fill = isOverflow ? palette.accentSoft : palette.tile;
    const stroke = isOverflow ? palette.accentBorder : palette.hairline;
    const textFill = isOverflow ? palette.accent : palette.ink;
    parts.push(
      `<rect x="${cursorX}" y="${cursorY}" width="${width}" height="${pillH}" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="1"/>` +
        `<text x="${cursorX + width / 2}" y="${cursorY + 18.5}" text-anchor="middle" font-size="${fontSize}" font-weight="600" fill="${textFill}">${escapeXml(label)}</text>`,
    );
    cursorX += width + gapX;
  }

  return { svg: parts.join(""), bottomY: cursorY + pillH };
}

function renderMapPanel(
  stats: PassportStats,
  palette: ThemePalette,
  mapX: number,
  mapY: number,
  mapW: number,
  mapH: number,
): string {
  const parts: string[] = [];
  const footerH = 44;
  const gridCols = 6;
  const gridRows = 5;

  // Map container and clip path for clean graticule edges.
  parts.push(
    `<defs><clipPath id="waybook-map-clip"><rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="16"/></clipPath></defs>`,
    `<rect x="${mapX}" y="${mapY}" width="${mapW}" height="${mapH}" rx="16" fill="${palette.mapBg}" stroke="${palette.hairline}" stroke-width="1.2"/>`,
  );

  const innerParts: string[] = [];
  // Subtle graticule grid.
  for (let col = 1; col < gridCols; col += 1) {
    const x = mapX + (mapW / gridCols) * col;
    innerParts.push(
      `<line x1="${x.toFixed(1)}" y1="${mapY}" x2="${x.toFixed(1)}" y2="${mapY + mapH - footerH}" stroke="${palette.grid}" stroke-width="1" stroke-dasharray="3 4"/>`,
    );
  }
  for (let row = 1; row < gridRows; row += 1) {
    const y = mapY + ((mapH - footerH) / gridRows) * row;
    innerParts.push(
      `<line x1="${mapX}" y1="${y.toFixed(1)}" x2="${mapX + mapW}" y2="${y.toFixed(1)}" stroke="${palette.grid}" stroke-width="1" stroke-dasharray="3 4"/>`,
    );
  }

  const projected = projectRoutePoints(stats.routePoints, mapX, mapY, mapW, mapH);

  if (projected.length === 0) {
    const cx = mapX + mapW / 2;
    const cy = mapY + (mapH - footerH) / 2;
    innerParts.push(
      `<circle cx="${cx}" cy="${cy}" r="36" fill="none" stroke="${palette.grid}" stroke-width="1.5" stroke-dasharray="4 4"/>`,
      `<circle cx="${cx}" cy="${cy}" r="5" fill="${palette.subtle}"/>`,
      `<text x="${cx}" y="${cy + 58}" text-anchor="middle" font-size="13.5" font-weight="500" fill="${palette.muted}">Add mapped stops to draw your route</text>`,
    );
  } else {
    // Route glow + crisp main path.
    const routePath = buildSmoothRoutePath(projected);
    if (routePath !== "") {
      innerParts.push(
        `<path d="${routePath}" fill="none" stroke="${palette.accent}" stroke-opacity="0.18" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>`,
        `<path d="${routePath}" fill="none" stroke="${palette.accent}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }

    // Stop markers.
    const lastIndex = projected.length - 1;
    for (let i = 0; i < projected.length; i += 1) {
      const pt = projected[i];
      const px = pt.x.toFixed(1);
      const py = pt.y.toFixed(1);
      if (i === 0) {
        innerParts.push(
          `<circle cx="${px}" cy="${py}" r="13" fill="${palette.startGlow}" fill-opacity="0.18"/>`,
          `<circle cx="${px}" cy="${py}" r="7" fill="${palette.startDot}" stroke="${palette.card}" stroke-width="2.5"/>`,
        );
      } else if (i === lastIndex) {
        innerParts.push(
          `<circle cx="${px}" cy="${py}" r="13" fill="${palette.endGlow}" fill-opacity="0.2"/>`,
          `<circle cx="${px}" cy="${py}" r="7" fill="${palette.accent}" stroke="${palette.card}" stroke-width="2.5"/>`,
        );
      } else {
        innerParts.push(
          `<circle cx="${px}" cy="${py}" r="4.5" fill="${palette.card}" stroke="${palette.accent}" stroke-width="2.2"/>`,
        );
      }
    }

    // Smart collision-avoiding city labels: place start & end first, then intermediate stops.
    const placedBoxes: Box[] = projected.map((pt) => ({
      left: pt.x - 6,
      top: pt.y - 6,
      right: pt.x + 6,
      bottom: pt.y + 6,
    }));
    const labelOrder: number[] = [];
    labelOrder.push(0);
    if (lastIndex > 0) {
      labelOrder.push(lastIndex);
    }
    for (let i = 1; i < lastIndex; i += 1) {
      labelOrder.push(i);
    }

    const bounds: Box = {
      left: mapX + 14,
      top: mapY + 14,
      right: mapX + mapW - 14,
      bottom: mapY + mapH - footerH - 12,
    };

    for (const index of labelOrder) {
      const pt = projected[index];
      const isEndpoint = index === 0 || index === lastIndex;
      const fontSize = isEndpoint ? 13 : 11.5;
      const label = truncateText(pt.label, 128, fontSize);
      const textW = estimateTextWidth(label, fontSize);
      const textH = fontSize + 2;

      const candidates: Array<{ x: number; y: number; anchor: "middle" | "start" | "end" }> = [
        { x: pt.x, y: pt.y - 14, anchor: "middle" },
        { x: pt.x, y: pt.y + 22, anchor: "middle" },
        { x: pt.x + 12, y: pt.y + 4, anchor: "start" },
        { x: pt.x - 12, y: pt.y + 4, anchor: "end" },
      ];

      for (const candidate of candidates) {
        const left =
          candidate.anchor === "middle"
            ? candidate.x - textW / 2
            : candidate.anchor === "start"
              ? candidate.x
              : candidate.x - textW;
        const box: Box = {
          left,
          top: candidate.y - textH + 2,
          right: left + textW,
          bottom: candidate.y + 2,
        };
        if (
          box.left < bounds.left ||
          box.right > bounds.right ||
          box.top < bounds.top ||
          box.bottom > bounds.bottom
        ) {
          continue;
        }
        const dotIndexBox = placedBoxes[index];
        const collides = placedBoxes.some(
          (other) => other !== dotIndexBox && boxesOverlap(box, other),
        );
        if (collides && !isEndpoint) {
          continue;
        }
        if (
          collides &&
          isEndpoint &&
          index === lastIndex &&
          placedBoxes.slice(projected.length).some((other) => boxesOverlap(box, other))
        ) {
          continue;
        }
        placedBoxes.push(box);
        innerParts.push(
          `<text x="${candidate.x.toFixed(1)}" y="${candidate.y.toFixed(1)}" text-anchor="${candidate.anchor}" font-size="${fontSize}" font-weight="${isEndpoint ? "700" : "600"}" fill="${isEndpoint ? palette.ink : palette.muted}" paint-order="stroke" stroke="${palette.mapBg}" stroke-width="4" stroke-linejoin="round">${escapeXml(label)}</text>`,
        );
        break;
      }
    }
  }

  // Footer strip inside map card.
  const footerY = mapY + mapH - footerH;
  const originLabel = projected[0]?.label;
  const destLabel = projected[projected.length - 1]?.label;
  const footerLeft =
    originLabel && destLabel && projected.length > 1
      ? `${truncateText(originLabel, 130, 12.5)} → ${truncateText(destLabel, 130, 12.5)}`
      : originLabel
        ? truncateText(originLabel, 240, 12.5)
        : "Route preview";
  const footerRight =
    projected.length > 0
      ? `${projected.length} mapped ${projected.length === 1 ? "stop" : "stops"}`
      : "No coordinates";

  innerParts.push(
    `<rect x="${mapX}" y="${footerY}" width="${mapW}" height="${footerH}" fill="${palette.card}"/>`,
    `<line x1="${mapX}" y1="${footerY}" x2="${mapX + mapW}" y2="${footerY}" stroke="${palette.hairline}" stroke-width="1"/>`,
    `<text x="${mapX + 20}" y="${footerY + 27}" font-size="12.5" font-weight="600" fill="${palette.ink}">${escapeXml(footerLeft)}</text>`,
    `<text x="${mapX + mapW - 20}" y="${footerY + 27}" text-anchor="end" font-size="12" font-weight="500" fill="${palette.subtle}">${escapeXml(footerRight)}</text>`,
  );

  parts.push(`<g clip-path="url(#waybook-map-clip)">${innerParts.join("")}</g>`);
  return parts.join("");
}

/**
 * Renders a self-contained 1200x630 XML SVG editorial Waybook Passport Route Card
 * safe for direct HTML `<canvas>` export with zero external assets.
 */
export function renderPassportCardSvg(trip: Trip, options?: { theme?: PassportCardTheme }): string {
  const theme: PassportCardTheme = options?.theme === "dark" ? "dark" : "light";
  const palette = PALETTES[theme];
  const stats = computePassportStats(trip);

  const leftX = 64;
  const leftW = 496;
  const mapX = 592;
  const mapY = 56;
  const mapW = 544;
  const mapH = 518;

  // Title wrapping.
  const titleFontSize = 36;
  const titleLines = wrapTitle(stats.title, leftW, titleFontSize, 2);
  const titleStartY = 136;
  const titleLineHeight = 44;
  const titleSvg = titleLines
    .map(
      (line, idx) =>
        `<text x="${leftX}" y="${titleStartY + idx * titleLineHeight}" font-size="${titleFontSize}" font-weight="800" letter-spacing="-0.6" fill="${palette.ink}">${escapeXml(line)}</text>`,
    )
    .join("");

  const subtitleY = titleStartY + (titleLines.length - 1) * titleLineHeight + 30;
  const subtitleRaw = `${stats.dateRangeLabel}  ·  ${stats.durationLabel}`;
  const subtitleText = truncateText(subtitleRaw, leftW, 14.5);

  const badgesStartY = subtitleY + 20;
  const badges = renderCountryBadges(stats.countries, leftX, badgesStartY, leftW, palette);

  // 2x2 stat grid positioned harmoniously above transport footer.
  const gridTopY = Math.max(badges.bottomY + 24, 316);
  const tileGapX = 14;
  const tileGapY = 14;
  const tileW = (leftW - tileGapX) / 2;
  const tileH = 88;

  const hasActual = stats.actualMinor > 0;
  const estTotalMinor = stats.bookedMinor + stats.plannedMinor;
  const spendLabel = hasActual ? "ACTUAL SPEND" : "EST. SPEND";
  const spendValue = hasActual
    ? formatMoney(stats.actualMinor, stats.currency)
    : formatMoney(estTotalMinor, stats.currency);
  const spendSub = hasActual
    ? `${formatMoney(estTotalMinor, stats.currency)} planned`
    : `${formatMoney(stats.bookedMinor, stats.currency)} booked`;

  const renderTile = (
    col: number,
    row: number,
    label: string,
    value: string,
    sub: string,
    progress?: number,
  ): string => {
    const tx = leftX + col * (tileW + tileGapX);
    const ty = gridTopY + row * (tileH + tileGapY);
    const barSvg =
      progress !== undefined
        ? `<rect x="${tx + 18}" y="${ty + tileH - 15}" width="${tileW - 36}" height="5" rx="2.5" fill="${palette.track}"/>` +
          `<rect x="${tx + 18}" y="${ty + tileH - 15}" width="${Math.max(0, Math.min(100, progress)) * ((tileW - 36) / 100)}" height="5" rx="2.5" fill="${palette.accent}"/>`
        : "";
    const subSvg =
      progress !== undefined
        ? `<text x="${tx + tileW - 18}" y="${ty + 25}" text-anchor="end" font-size="11.5" font-weight="500" fill="${palette.muted}">${escapeXml(sub)}</text>`
        : `<text x="${tx + 18}" y="${ty + 72}" font-size="11.5" font-weight="500" fill="${palette.muted}">${escapeXml(sub)}</text>`;
    const valueText = truncateText(value, tileW - 36, 23);
    return (
      `<rect x="${tx}" y="${ty}" width="${tileW}" height="${tileH}" rx="12" fill="${palette.tile}" stroke="${palette.hairline}" stroke-width="1"/>` +
      `<text x="${tx + 18}" y="${ty + 25}" font-size="10.5" font-weight="700" letter-spacing="1.1" fill="${palette.subtle}">${escapeXml(label)}</text>` +
      `<text x="${tx + 18}" y="${ty + 54}" font-size="23" font-weight="700" letter-spacing="-0.4" fill="${palette.ink}">${escapeXml(valueText)}</text>` +
      subSvg +
      barSvg
    );
  };

  const citySub =
    stats.cities.length > 0
      ? `${stats.cities.length} ${stats.cities.length === 1 ? "city" : "cities"} · ${stats.nightCount} nights`
      : `${stats.nightCount} nights`;

  const gridSvg = [
    renderTile(
      0,
      0,
      "DISTANCE",
      formatKm(stats.totalKm),
      stats.countries.length > 0
        ? `${stats.countries.length} ${stats.countries.length === 1 ? "country" : "countries"}`
        : "Local itinerary",
    ),
    renderTile(1, 0, "DAYS / STOPS", `${stats.dayCount}d / ${stats.stopCount}`, citySub),
    renderTile(
      0,
      1,
      "BOOKED",
      `${stats.bookedPercent}%`,
      `${stats.bookedStopCount}/${stats.stopCount}`,
      stats.bookedPercent,
    ),
    renderTile(1, 1, spendLabel, spendValue, truncateText(spendSub, tileW - 36, 11.5)),
  ].join("");

  const transportText = truncateText(formatTransportSummary(stats.transportCounts), leftW, 13);
  const footerDividerY = 532;
  const footerTextY = 560;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" role="img" aria-label="${escapeXml(`${stats.title} — Waybook Passport`)}">`,
    `<rect width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="${palette.canvas}"/>`,
    `<rect x="24" y="24" width="${CARD_WIDTH - 48}" height="${CARD_HEIGHT - 48}" rx="20" fill="${palette.card}" stroke="${palette.hairline}" stroke-width="1.5"/>`,
    `<g font-family="system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif">`,
    // Eyebrow mark.
    `<circle cx="${leftX + 7}" cy="78" r="6" fill="${palette.accentSoft}" stroke="${palette.accent}" stroke-width="2"/>`,
    `<circle cx="${leftX + 7}" cy="78" r="2" fill="${palette.accent}"/>`,
    `<text x="${leftX + 22}" y="82.5" font-size="11.5" font-weight="700" letter-spacing="1.8" fill="${palette.accent}">WAYBOOK PASSPORT</text>`,
    // Title, subtitle, badges.
    titleSvg,
    `<text x="${leftX}" y="${subtitleY}" font-size="14.5" font-weight="500" fill="${palette.muted}">${escapeXml(subtitleText)}</text>`,
    badges.svg,
    // 2x2 stat grid.
    gridSvg,
    // Transport mode strip.
    `<line x1="${leftX}" y1="${footerDividerY}" x2="${leftX + leftW}" y2="${footerDividerY}" stroke="${palette.hairline}" stroke-width="1"/>`,
    `<text x="${leftX}" y="${footerTextY}" font-size="13" font-weight="600" fill="${palette.muted}">${escapeXml(transportText)}</text>`,
    // Right editorial route map panel.
    renderMapPanel(stats, palette, mapX, mapY, mapW, mapH),
    `</g>`,
    `</svg>`,
  ].join("");
}
