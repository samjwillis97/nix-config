// Pure export formatters for RFC 5545 calendars (.ics), GPX 1.1 routes (.gpx),
// and structured printable offline backup dossiers.
import { computeDayLabels, isTransitDay, tripDurationSummary } from "./dayLabels.ts";
import { formatMoney } from "./fx.ts";
import { orderedEntries } from "./geo.ts";
import { dayDate, formatCost, isActiveEntry, resolveEntryCost, tripBudget } from "./model.ts";
import { localToUtcMs } from "./timezones.ts";
import type { Day, Entry, Kind, Mode, Place, Trip } from "./types.ts";

const ICS_CRLF = "\r\n";
const ICS_MAX_LINE_OCTETS = 75;
const ICS_CONTINUATION_PREFIX = " ";
const ICS_DEFAULT_VISIT_DURATION_MIN = 60;
const ICS_DEFAULT_LEG_DURATION_MIN = 90;
const ICS_MAX_INFERRED_ARRIVAL_SHIFT = 2;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/;
const MAX_FILENAME_SLUG_LENGTH = 64;
const FALLBACK_FILENAME_SLUG = "waybook-trip";
const COORD_PRECISION_ICS = 6;
const COORD_PRECISION_GPX = 6;
const COORD_PRECISION_PRINT = 5;

const TEXT_ENCODER = new TextEncoder();

export type ExportExtension = "ics" | "gpx" | "json";

export interface ExportTimestampOptions {
  generatedAtIso?: string;
}

export interface PrintDossierBudget {
  currency: string;
  bookedMinor: number;
  plannedMinor: number;
  ideasMinor: number;
  bookedFormatted: string;
  plannedFormatted: string;
  ideasFormatted: string;
  missingCurrencies: string[];
  unconvertedCount: number;
}

export interface PrintDossierConfirmation {
  entryId: string;
  title: string;
  kind: Kind;
  mode?: Mode;
  dayLabel?: string;
  date?: string;
  time?: string;
  zone?: string;
  endDate?: string;
  endTime?: string;
  endZone?: string;
  placeName?: string;
  address?: string;
  coords?: string;
  number?: string;
  booked: boolean;
  costFormatted?: string;
  note?: string;
}

export interface PrintDossierStop {
  entryId: string;
  number?: number;
  kind: Kind;
  mode?: Mode;
  title: string;
  date?: string;
  time?: string;
  zone?: string;
  endDate?: string;
  endTime?: string;
  endZone?: string;
  durationMin?: number;
  placeName?: string;
  address?: string;
  coords?: string;
  toPlaceName?: string;
  toAddress?: string;
  toCoords?: string;
  bookingRef?: string;
  booked: boolean;
  costFormatted?: string;
  note?: string;
  source?: string;
}

export interface PrintDossierDay {
  dayId: string;
  shortLabel: string;
  chipLabel: string;
  title: string;
  date?: string;
  note?: string;
  isTransit: boolean;
  dateRangeNote?: string;
  stops: PrintDossierStop[];
}

export interface PrintDossierData {
  title: string;
  timeframe: string;
  dateRange?: string;
  durationLabel: string;
  currency: string;
  source?: string;
  generatedAtIso: string;
  budget: PrintDossierBudget;
  confirmations: PrintDossierConfirmation[];
  days: PrintDossierDay[];
}

interface ValidCoord {
  lat: number;
  lon: number;
}

interface IcsEventDraft {
  entry: Entry;
  startDate: string;
  place?: Place;
  toPlace?: Place;
}

interface GpxWaypointDraft {
  entry: Entry;
  place: Place;
  coord: ValidCoord;
  name: string;
  type: string;
  description: string;
}

interface GpxTrackDraft {
  name: string;
  points: ValidCoord[];
}

function buildPlaceMap(trip: Trip): Map<string, Place> {
  const map = new Map<string, Place>();
  for (const place of trip.places) {
    if (!map.has(place.id)) {
      map.set(place.id, place);
    }
  }
  return map;
}

function buildDayMap(trip: Trip): Map<string, Day> {
  const map = new Map<string, Day>();
  for (const day of trip.days) {
    map.set(day.id, day);
  }
  return map;
}

function validCoordOf(place: Place | undefined): ValidCoord | undefined {
  if (!place) {
    return undefined;
  }
  const { lat, lon } = place;
  if (typeof lat !== "number" || typeof lon !== "number") {
    return undefined;
  }
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return undefined;
  }
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return undefined;
  }
  return { lat, lon };
}

function trimCoord(value: number, precision: number): string {
  const fixed = value.toFixed(precision);
  return fixed.replace(/\.?0+$/, "");
}

function formatPrintCoords(coord: ValidCoord): string {
  return `${coord.lat.toFixed(COORD_PRECISION_PRINT)}, ${coord.lon.toFixed(COORD_PRECISION_PRINT)}`;
}

function isValidIsoDate(value: string | undefined): value is string {
  if (!value) {
    return false;
  }
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return (
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === day
  );
}

function isValidTime(value: string | undefined): value is string {
  return value !== undefined && TIME_PATTERN.test(value);
}

function addDaysIso(isoDate: string, days: number): string {
  const match = DATE_PATTERN.exec(isoDate);
  if (!match) {
    return isoDate;
  }
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) + days * MS_PER_DAY;
  const date = new Date(ms);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isoDateToCompact(isoDate: string): string {
  return isoDate.replaceAll("-", "");
}

function naiveLocalToMs(isoDate: string, time: string): number | null {
  const dateMatch = DATE_PATTERN.exec(isoDate);
  const timeMatch = TIME_PATTERN.exec(time);
  if (!dateMatch || !timeMatch) {
    return null;
  }
  return Date.UTC(
    Number(dateMatch[1]),
    Number(dateMatch[2]) - 1,
    Number(dateMatch[3]),
    Number(timeMatch[1]),
    Number(timeMatch[2]),
    0,
  );
}

function formatUtcCompact(utcMs: number): string {
  const date = new Date(utcMs);
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  const minute = String(date.getUTCMinutes()).padStart(2, "0");
  const second = String(date.getUTCSeconds()).padStart(2, "0");
  return `${year}${month}${day}T${hour}${minute}${second}Z`;
}

function formatFloatingCompact(naiveUtcMs: number): string {
  return formatUtcCompact(naiveUtcMs).slice(0, -1);
}

function resolveDtstamp(generatedAtIso?: string): string {
  if (generatedAtIso !== undefined) {
    const parsed = Date.parse(generatedAtIso);
    if (Number.isFinite(parsed)) {
      return formatUtcCompact(parsed);
    }
  }
  return formatUtcCompact(Date.now());
}

function resolveGeneratedIso(generatedAtIso?: string): string {
  if (generatedAtIso !== undefined) {
    const parsed = Date.parse(generatedAtIso);
    if (Number.isFinite(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function stripLineBreaks(value: string): string {
  return value.replaceAll("\r", "").replaceAll("\n", "").trim();
}

function escapeIcsText(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replaceAll(";", "\\;")
    .replaceAll(",", "\\,")
    .replaceAll("\n", "\\n");
}

// Folds RFC 5545 content lines to <= 75 UTF-8 octets on code-point boundaries.
function foldIcsLine(line: string): string {
  if (TEXT_ENCODER.encode(line).length <= ICS_MAX_LINE_OCTETS) {
    return line;
  }
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = ICS_MAX_LINE_OCTETS;

  for (const ch of line) {
    const chBytes = TEXT_ENCODER.encode(ch).length;
    if (currentBytes + chBytes > limit && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
      limit = ICS_MAX_LINE_OCTETS - 1;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks.join(`${ICS_CRLF}${ICS_CONTINUATION_PREFIX}`);
}

function formatEntryCostLabel(trip: Trip, entry: Entry): string | undefined {
  if (entry.costMinor === undefined || entry.costMinor <= 0) {
    return undefined;
  }
  const resolved = resolveEntryCost(trip, entry);
  const nativeFormatted = formatMoney(resolved.nativeMinor, resolved.currency);
  if (resolved.mode === "same" || resolved.baseMinor === null) {
    return nativeFormatted;
  }
  return `${nativeFormatted} (${formatCost(trip, resolved.baseMinor)})`;
}

function defaultDurationMinutes(entry: Entry): number {
  if (entry.durationMin !== undefined && entry.durationMin > 0) {
    return entry.durationMin;
  }
  return entry.kind === "leg" ? ICS_DEFAULT_LEG_DURATION_MIN : ICS_DEFAULT_VISIT_DURATION_MIN;
}

function formatPlaceSummary(place: Place): string {
  const parts: string[] = [];
  if (place.name.trim().length > 0) {
    parts.push(place.name.trim());
  }
  if (place.address && place.address.trim().length > 0) {
    parts.push(place.address.trim());
  }
  return parts.join(", ");
}

function formatEntryLocation(place: Place | undefined, toPlace: Place | undefined): string {
  if (place && toPlace && place.id !== toPlace.id) {
    return `${formatPlaceSummary(place)} → ${formatPlaceSummary(toPlace)}`;
  }
  if (place) {
    return formatPlaceSummary(place);
  }
  if (toPlace) {
    return formatPlaceSummary(toPlace);
  }
  return "";
}

function buildIcsDescription(trip: Trip, entry: Entry): string {
  const lines: string[] = [];
  if (entry.note && entry.note.trim().length > 0) {
    lines.push(entry.note.trim());
  }
  if (entry.number && entry.number.trim().length > 0) {
    lines.push(`Ref: ${entry.number.trim()}`);
  }
  if (entry.booked === true) {
    lines.push("Status: Booked");
  }
  if (entry.kind === "leg" && entry.mode) {
    lines.push(`Mode: ${entry.mode}`);
  }
  const cost = formatEntryCostLabel(trip, entry);
  if (cost) {
    lines.push(`Cost: ${cost}`);
  }
  return lines.join("\n");
}

function collectIcsDrafts(trip: Trip): IcsEventDraft[] {
  const placeById = buildPlaceMap(trip);
  const dayById = buildDayMap(trip);
  const drafts: IcsEventDraft[] = [];

  for (const entry of orderedEntries(trip)) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    if (entry.isIdea === true || entry.kind === "group") {
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    if (day?.kind === "bucket") {
      continue;
    }
    const derivedDate = entry.dayId !== undefined ? dayDate(trip, entry.dayId) : "";
    const startDate = isValidIsoDate(entry.date)
      ? entry.date
      : isValidIsoDate(derivedDate)
        ? derivedDate
        : undefined;
    if (startDate === undefined) {
      continue;
    }
    drafts.push({
      entry,
      startDate,
      place: entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined,
      toPlace: entry.toPlaceId !== undefined ? placeById.get(entry.toPlaceId) : undefined,
    });
  }

  return drafts;
}

function resolveZonedEndUtcMs(entry: Entry, startDate: string, startUtcMs: number): number | null {
  if (!isValidTime(entry.endTime)) {
    return null;
  }
  const endZone = entry.endZone ?? entry.zone;
  if (isValidIsoDate(entry.endDate)) {
    const explicit = localToUtcMs(entry.endDate, entry.endTime, endZone);
    return explicit !== null && explicit > startUtcMs ? explicit : null;
  }
  for (let shift = 0; shift <= ICS_MAX_INFERRED_ARRIVAL_SHIFT; shift += 1) {
    const candidateDate = shift === 0 ? startDate : addDaysIso(startDate, shift);
    const candidate = localToUtcMs(candidateDate, entry.endTime, endZone);
    if (candidate === null) {
      return null;
    }
    if (candidate > startUtcMs) {
      return candidate;
    }
  }
  return null;
}

function buildEventTimingLines(entry: Entry, startDate: string): string[] {
  if (entry.kind === "stay") {
    const startCompact = isoDateToCompact(startDate);
    const endDate =
      isValidIsoDate(entry.endDate) && entry.endDate > startDate
        ? entry.endDate
        : addDaysIso(startDate, 1);
    return [`DTSTART;VALUE=DATE:${startCompact}`, `DTEND;VALUE=DATE:${isoDateToCompact(endDate)}`];
  }

  if (isValidTime(entry.time)) {
    const durationMin = defaultDurationMinutes(entry);
    if (entry.zone !== undefined) {
      const startUtcMs = localToUtcMs(startDate, entry.time, entry.zone);
      if (startUtcMs !== null) {
        const endUtcMs =
          resolveZonedEndUtcMs(entry, startDate, startUtcMs) ??
          startUtcMs + durationMin * MS_PER_MINUTE;
        return [`DTSTART:${formatUtcCompact(startUtcMs)}`, `DTEND:${formatUtcCompact(endUtcMs)}`];
      }
    }

    const startNaiveMs = naiveLocalToMs(startDate, entry.time);
    if (startNaiveMs !== null) {
      let endNaiveMs: number | null = null;
      if (isValidTime(entry.endTime)) {
        const endDate = isValidIsoDate(entry.endDate)
          ? entry.endDate
          : entry.endTime < entry.time
            ? addDaysIso(startDate, 1)
            : startDate;
        const candidate = naiveLocalToMs(endDate, entry.endTime);
        if (candidate !== null && candidate > startNaiveMs) {
          endNaiveMs = candidate;
        }
      }
      const resolvedEnd = endNaiveMs ?? startNaiveMs + durationMin * MS_PER_MINUTE;
      return [
        `DTSTART:${formatFloatingCompact(startNaiveMs)}`,
        `DTEND:${formatFloatingCompact(resolvedEnd)}`,
      ];
    }
  }

  const startCompact = isoDateToCompact(startDate);
  const inclusiveEndDate =
    isValidIsoDate(entry.endDate) && entry.endDate > startDate ? entry.endDate : startDate;
  const exclusiveEndDate = addDaysIso(inclusiveEndDate, 1);
  return [
    `DTSTART;VALUE=DATE:${startCompact}`,
    `DTEND;VALUE=DATE:${isoDateToCompact(exclusiveEndDate)}`,
  ];
}

// Counts the exact number of scheduled, non-idea dated VEVENTs that exportTripToIcs emits.
export function countIcsEvents(trip: Trip): number {
  return collectIcsDrafts(trip).length;
}

// Exports scheduled, active, dated entries to an RFC 5545 VCALENDAR string with CRLF and folding.
export function exportTripToIcs(trip: Trip, options?: ExportTimestampOptions): string {
  const dtstamp = resolveDtstamp(options?.generatedAtIso);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Waybook//Travel Planner//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeIcsText(trip.title)}`,
  ];

  for (const draft of collectIcsDrafts(trip)) {
    const { entry, startDate, place, toPlace } = draft;
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${stripLineBreaks(entry.id)}@waybook`);
    lines.push(`DTSTAMP:${dtstamp}`);
    lines.push(...buildEventTimingLines(entry, startDate));
    lines.push(`SUMMARY:${escapeIcsText(entry.title)}`);

    const location = formatEntryLocation(place, toPlace);
    if (location.length > 0) {
      lines.push(`LOCATION:${escapeIcsText(location)}`);
    }

    const coord = validCoordOf(place) ?? validCoordOf(toPlace);
    if (coord) {
      lines.push(
        `GEO:${trimCoord(coord.lat, COORD_PRECISION_ICS)};${trimCoord(coord.lon, COORD_PRECISION_ICS)}`,
      );
    }

    if (entry.source) {
      const sanitizedUrl = stripLineBreaks(entry.source);
      if (sanitizedUrl.length > 0) {
        lines.push(`URL:${sanitizedUrl}`);
      }
    }

    const description = buildIcsDescription(trip, entry);
    if (description.length > 0) {
      lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
    }

    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return `${lines.map(foldIcsLine).join(ICS_CRLF)}${ICS_CRLF}`;
}

function stripInvalidXmlChars(value: string): string {
  let result = "";
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || (code >= 0x20 && code !== 0x7f)) {
      result += value[i];
    }
  }
  return result;
}

function escapeXml(value: string): string {
  return stripInvalidXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatWaypointTitle(title: string, placeName: string): string {
  const cleanTitle = title.trim();
  const cleanPlace = placeName.trim();
  if (cleanPlace.length === 0 || cleanTitle.toLowerCase() === cleanPlace.toLowerCase()) {
    return cleanTitle || cleanPlace || "Stop";
  }
  if (cleanTitle.length === 0) {
    return cleanPlace;
  }
  return `${cleanTitle} — ${cleanPlace}`;
}

function buildGpxDescription(
  entry: Entry,
  place: Place,
  isIdea: boolean,
  dayLabel: string | undefined,
): string {
  const parts: string[] = [];
  if (isIdea) {
    parts.push("Optional idea");
  }
  if (dayLabel) {
    parts.push(dayLabel);
  }
  if (place.address && place.address.trim().length > 0) {
    parts.push(place.address.trim());
  }
  if (entry.number && entry.number.trim().length > 0) {
    parts.push(`Ref: ${entry.number.trim()}`);
  }
  if (entry.booked === true) {
    parts.push("Booked");
  }
  if (entry.note && entry.note.trim().length > 0) {
    parts.push(entry.note.trim());
  }
  return parts.join(" · ");
}

function collectGpxData(trip: Trip): { waypoints: GpxWaypointDraft[]; tracks: GpxTrackDraft[] } {
  const placeById = buildPlaceMap(trip);
  const dayById = buildDayMap(trip);
  const dayLabels = computeDayLabels(trip);
  const waypoints: GpxWaypointDraft[] = [];
  const trackPointsByDay = new Map<string, ValidCoord[]>();
  let stopNumber = 0;

  for (const entry of orderedEntries(trip)) {
    if (!isActiveEntry(trip, entry) || entry.kind === "group") {
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    const isIdea = entry.isIdea === true || entry.dayId === undefined || day?.kind === "bucket";
    const fromPlace = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
    const toPlace = entry.toPlaceId !== undefined ? placeById.get(entry.toPlaceId) : undefined;
    const fromCoord = validCoordOf(fromPlace);
    const toCoord = validCoordOf(toPlace);
    const primaryPlace = fromCoord && fromPlace ? fromPlace : toCoord && toPlace ? toPlace : null;
    const primaryCoord = fromCoord ?? toCoord;

    if (primaryPlace && primaryCoord) {
      const label = formatWaypointTitle(entry.title, primaryPlace.name);
      let name: string;
      let type: string;
      if (isIdea) {
        name = `Idea: ${label}`;
        type = "idea";
      } else if (entry.kind === "stay") {
        name = `Stay: ${label}`;
        type = "stay";
      } else {
        stopNumber += 1;
        name = `${stopNumber}. ${label}`;
        type = entry.kind;
      }
      const dayLabel =
        entry.dayId !== undefined ? dayLabels.get(entry.dayId)?.chipLabel : undefined;
      waypoints.push({
        entry,
        place: primaryPlace,
        coord: primaryCoord,
        name,
        type,
        description: buildGpxDescription(entry, primaryPlace, isIdea, dayLabel),
      });
    }

    if (!isIdea && entry.dayId !== undefined && day && day.kind !== "bucket") {
      const points = trackPointsByDay.get(entry.dayId) ?? [];
      const pushUnique = (coord: ValidCoord | undefined): void => {
        if (!coord) {
          return;
        }
        const prev = points.at(-1);
        if (prev && prev.lat === coord.lat && prev.lon === coord.lon) {
          return;
        }
        points.push(coord);
      };
      pushUnique(fromCoord);
      pushUnique(toCoord);
      if (points.length > 0) {
        trackPointsByDay.set(entry.dayId, points);
      }
    }
  }

  const tracks: GpxTrackDraft[] = [];
  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    const points = trackPointsByDay.get(day.id);
    if (!points || points.length < 2) {
      continue;
    }
    const label = dayLabels.get(day.id)?.chipLabel ?? day.title;
    tracks.push({ name: label, points });
  }

  return { waypoints, tracks };
}

// Counts mapped, active waypoints that exportTripToGpx emits.
export function countGpxWaypoints(trip: Trip): number {
  return collectGpxData(trip).waypoints.length;
}

// Exports active mapped stops/stays/ideas and per-day routes as GPX 1.1 XML.
export function exportTripToGpx(trip: Trip): string {
  const { waypoints, tracks } = collectGpxData(trip);
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Waybook" xmlns="http://www.topografix.com/GPX/1/1">',
    "  <metadata>",
    `    <name>${escapeXml(trip.title)}</name>`,
    "  </metadata>",
  ];

  for (const wpt of waypoints) {
    const lat = trimCoord(wpt.coord.lat, COORD_PRECISION_GPX);
    const lon = trimCoord(wpt.coord.lon, COORD_PRECISION_GPX);
    lines.push(`  <wpt lat="${lat}" lon="${lon}">`);
    lines.push(`    <name>${escapeXml(wpt.name)}</name>`);
    if (wpt.description.length > 0) {
      lines.push(`    <desc>${escapeXml(wpt.description)}</desc>`);
    }
    lines.push(`    <type>${escapeXml(wpt.type)}</type>`);
    lines.push("  </wpt>");
  }

  for (const track of tracks) {
    lines.push("  <trk>");
    lines.push(`    <name>${escapeXml(track.name)}</name>`);
    lines.push("    <trkseg>");
    for (const point of track.points) {
      const lat = trimCoord(point.lat, COORD_PRECISION_GPX);
      const lon = trimCoord(point.lon, COORD_PRECISION_GPX);
      lines.push(`      <trkpt lat="${lat}" lon="${lon}" />`);
    }
    lines.push("    </trkseg>");
    lines.push("  </trk>");
  }

  lines.push("</gpx>");
  return `${lines.join("\n")}\n`;
}

// Builds ordered structured data for the printable offline backup dossier view.
export function buildPrintDossierData(
  trip: Trip,
  options?: ExportTimestampOptions,
): PrintDossierData {
  const placeById = buildPlaceMap(trip);
  const dayById = buildDayMap(trip);
  const dayLabels = computeDayLabels(trip);
  const duration = tripDurationSummary(trip);
  const budget = tripBudget(trip);
  const ordered = orderedEntries(trip);

  const entriesByDay = new Map<string, Entry[]>();
  const confirmations: PrintDossierConfirmation[] = [];

  for (const entry of ordered) {
    if (!isActiveEntry(trip, entry) || entry.isIdea === true || entry.kind === "group") {
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    if (day?.kind === "bucket") {
      continue;
    }

    const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
    const coord = validCoordOf(place);
    const hasRef = entry.number !== undefined && entry.number.trim().length > 0;
    if (hasRef || entry.booked === true) {
      const derivedDate = entry.dayId !== undefined ? dayDate(trip, entry.dayId) : "";
      const date = entry.date ?? (derivedDate.length > 0 ? derivedDate : undefined);
      const dayLabel =
        entry.dayId !== undefined ? dayLabels.get(entry.dayId)?.chipLabel : undefined;
      const conf: PrintDossierConfirmation = {
        entryId: entry.id,
        title: entry.title,
        kind: entry.kind,
        booked: entry.booked === true,
      };
      if (entry.mode !== undefined) {
        conf.mode = entry.mode;
      }
      if (dayLabel !== undefined) {
        conf.dayLabel = dayLabel;
      }
      if (date !== undefined) {
        conf.date = date;
      }
      if (entry.time !== undefined) {
        conf.time = entry.time;
      }
      if (entry.zone !== undefined) {
        conf.zone = entry.zone;
      }
      if (entry.endDate !== undefined) {
        conf.endDate = entry.endDate;
      }
      if (entry.endTime !== undefined) {
        conf.endTime = entry.endTime;
      }
      if (entry.endZone !== undefined) {
        conf.endZone = entry.endZone;
      }
      if (place?.name) {
        conf.placeName = place.name;
      }
      if (place?.address) {
        conf.address = place.address;
      }
      if (coord) {
        conf.coords = formatPrintCoords(coord);
      }
      if (hasRef) {
        conf.number = entry.number?.trim();
      }
      const costFormatted = formatEntryCostLabel(trip, entry);
      if (costFormatted !== undefined) {
        conf.costFormatted = costFormatted;
      }
      if (entry.note) {
        conf.note = entry.note;
      }
      confirmations.push(conf);
    }

    if (entry.dayId !== undefined && day) {
      const list = entriesByDay.get(entry.dayId);
      if (list) {
        list.push(entry);
      } else {
        entriesByDay.set(entry.dayId, [entry]);
      }
    }
  }

  const dates: string[] = [];
  const days: PrintDossierDay[] = [];
  let stopCounter = 0;

  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    const label = dayLabels.get(day.id);
    const resolvedDate = dayDate(trip, day.id);
    if (resolvedDate.length > 0) {
      dates.push(resolvedDate);
    }

    const stops: PrintDossierStop[] = [];
    for (const entry of entriesByDay.get(day.id) ?? []) {
      const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
      const toPlace = entry.toPlaceId !== undefined ? placeById.get(entry.toPlaceId) : undefined;
      const coord = validCoordOf(place);
      const toCoord = validCoordOf(toPlace);
      const isNumbered = entry.kind !== "stay" && entry.kind !== "note";
      if (isNumbered) {
        stopCounter += 1;
      }

      const stop: PrintDossierStop = {
        entryId: entry.id,
        kind: entry.kind,
        title: entry.title,
        booked: entry.booked === true,
      };
      if (isNumbered) {
        stop.number = stopCounter;
      }
      if (entry.mode !== undefined) {
        stop.mode = entry.mode;
      }
      const date = entry.date ?? (resolvedDate.length > 0 ? resolvedDate : undefined);
      if (date !== undefined) {
        stop.date = date;
      }
      if (entry.time !== undefined) {
        stop.time = entry.time;
      }
      if (entry.zone !== undefined) {
        stop.zone = entry.zone;
      }
      if (entry.endDate !== undefined) {
        stop.endDate = entry.endDate;
      }
      if (entry.endTime !== undefined) {
        stop.endTime = entry.endTime;
      }
      if (entry.endZone !== undefined) {
        stop.endZone = entry.endZone;
      }
      if (entry.durationMin !== undefined) {
        stop.durationMin = entry.durationMin;
      }
      if (place?.name) {
        stop.placeName = place.name;
      }
      if (place?.address) {
        stop.address = place.address;
      }
      if (coord) {
        stop.coords = formatPrintCoords(coord);
      }
      if (toPlace?.name && toPlace.id !== place?.id) {
        stop.toPlaceName = toPlace.name;
      }
      if (toPlace?.address && toPlace.id !== place?.id) {
        stop.toAddress = toPlace.address;
      }
      if (toCoord && toPlace?.id !== place?.id) {
        stop.toCoords = formatPrintCoords(toCoord);
      }
      if (entry.number && entry.number.trim().length > 0) {
        stop.bookingRef = entry.number.trim();
      }
      const costFormatted = formatEntryCostLabel(trip, entry);
      if (costFormatted !== undefined) {
        stop.costFormatted = costFormatted;
      }
      if (entry.note) {
        stop.note = entry.note;
      }
      if (entry.source) {
        stop.source = entry.source;
      }
      stops.push(stop);
    }

    const dossierDay: PrintDossierDay = {
      dayId: day.id,
      shortLabel: label?.shortLabel ?? day.title,
      chipLabel: label?.chipLabel ?? day.title,
      title: day.title,
      isTransit: isTransitDay(trip, day),
      stops,
    };
    if (resolvedDate.length > 0) {
      dossierDay.date = resolvedDate;
    }
    if (day.note) {
      dossierDay.note = day.note;
    }
    if (label?.dateRangeNote) {
      dossierDay.dateRangeNote = label.dateRangeNote;
    }
    days.push(dossierDay);
  }

  dates.sort();
  const dateRange =
    dates.length === 0
      ? undefined
      : dates.length === 1 || dates[0] === dates.at(-1)
        ? dates[0]
        : `${dates[0]} – ${dates.at(-1)}`;
  const timeframe =
    trip.window && trip.window.trim().length > 0
      ? trip.window.trim()
      : (dateRange ?? duration.label);

  const dossier: PrintDossierData = {
    title: trip.title,
    timeframe,
    durationLabel: duration.label,
    currency: trip.currency,
    generatedAtIso: resolveGeneratedIso(options?.generatedAtIso),
    budget: {
      currency: trip.currency,
      bookedMinor: budget.bookedMinor,
      plannedMinor: budget.plannedMinor,
      ideasMinor: budget.ideasMinor,
      bookedFormatted: formatCost(trip, budget.bookedMinor),
      plannedFormatted: formatCost(trip, budget.plannedMinor),
      ideasFormatted: formatCost(trip, budget.ideasMinor),
      missingCurrencies: budget.missingCurrencies,
      unconvertedCount: budget.unconvertedCount,
    },
    confirmations,
    days,
  };
  if (dateRange !== undefined) {
    dossier.dateRange = dateRange;
  }
  if (trip.source) {
    dossier.source = trip.source;
  }
  return dossier;
}

// Produces a clean, cross-platform ASCII slug filename such as "paris-istanbul.ics".
export function sanitizeExportFilename(title: string, ext: ExportExtension): string {
  const normalized = title
    .normalize("NFKD")
    .replaceAll(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, MAX_FILENAME_SLUG_LENGTH)
    .replaceAll(/-+$/g, "");
  const slug = normalized.length > 0 ? normalized : FALLBACK_FILENAME_SLUG;
  return `${slug}.${ext}`;
}
