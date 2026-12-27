import { Effect, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { dayDate, daySummary, formatCost, isActiveEntry, resolveEntryCost } from "./model.ts";
import { defaultDayId } from "./dayLabels.ts";
export { defaultDayId };
import { formatMoney } from "./fx.ts";
import { computeLegTiming, type FlightDurationInfo } from "./timezones.ts";
import { appleLegUrl, googleLegUrl } from "./mapsLinks.ts";
import { normalizeSoftTime } from "./recognize.ts";
import {
  formatDaylightPill,
  KIND_LABELS as SHARED_KIND_LABELS,
  MODE_LABELS as SHARED_MODE_LABELS,
  SOFT_TIME_RANK as SHARED_SOFT_TIME_RANK,
} from "./uiShared.ts";
import { dayDaylight } from "./sunlight.ts";
import {
  alertIconPrimitives,
  calendarIconPrimitives,
  entryIconPrimitives,
  sunIconPrimitives,
  type IconPrimitive,
} from "./outline/icons.ts";
import type { LatLon } from "./geo.ts";
import type { Action, Day, Entry, Id, Kind, Mode, Place, Trip } from "./types.ts";
import { Actions, EntryData, TripData } from "./ui.ts";
import "./travel-day.css";

const COMPONENT_NAME = "TravelDay";
const CLIPBOARD_RESET_DELAY = "2 seconds";
const GOOGLE_MAPS_API_BASE = "https://www.google.com/maps/dir/?api=1";
const GOOGLE_MAPS_DIR_BASE = `${GOOGLE_MAPS_API_BASE}&destination=`;
const APPLE_MAPS_API_BASE = "https://maps.apple.com/";
const APPLE_MAPS_DIR_BASE = `${APPLE_MAPS_API_BASE}?daddr=`;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const CLOCK_TIME_PATTERN = /^(\d{1,2}):(\d{2})$/;
const MAX_CLOCK_HOURS = 23;
const MAX_CLOCK_MINUTES = 59;
const DEFAULT_ROUTE_MODE: Mode = "other";
const GOOGLE_WALK_TRAVELMODE = "&travelmode=walking";
const GOOGLE_DRIVE_TRAVELMODE = "&travelmode=driving";
const GOOGLE_TRANSIT_TRAVELMODE = "&travelmode=transit";
const APPLE_WALK_TRAVELMODE = "&dirflg=w";
const APPLE_DRIVE_TRAVELMODE = "&dirflg=d";
const APPLE_TRANSIT_TRAVELMODE = "&dirflg=r";
const DAY_CHIP_REF_NAME = "TravelDay.dayChip";
const IMPROMPTU_INPUT_REF_NAME = "TravelDay.impromptuInput";
const TAXI_CLOSE_REF_NAME = "TravelDay.taxiClose";
const COORD_DECIMALS = 5;
const LATER_SECTION_LABEL = "Later on this day";
const NOTHING_ELSE_LABEL = "Nothing else scheduled for this day";
const DONE_SECTION_LABEL = "Done";
const NO_DAY_ID = "";
const FIRST_DAY_TITLE = "Day 1";
const SOFT_TIME_OTHER_RANK = 4;
const MINUTES_PER_HOUR = 60;
const FALLBACK_ID_ATTEMPTS = 8;

const SOFT_TIME_RANK = SHARED_SOFT_TIME_RANK;

const KIND_LABELS: Record<Kind, string> = {
  ...SHARED_KIND_LABELS,
  leg: "Transit",
  group: "Options",
};

const MODE_LABELS: Record<Mode, string> = {
  ...SHARED_MODE_LABELS,
  other: "Transit",
};

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const CopyKindSchema = Schema.Literals(["address", "ref"]);
type CopyKind = typeof CopyKindSchema.Type;

const CopyNoticeSchema = Schema.Struct({
  entryId: Schema.String,
  kind: CopyKindSchema,
  token: Schema.Number,
});

const TravelDayModelSchema = Schema.Struct({
  activeDayId: Schema.String,
  impromptuTitle: Schema.String,
  taxiEntryId: Schema.NullOr(Schema.String),
  copied: Schema.NullOr(CopyNoticeSchema),
  copyFailed: Schema.NullOr(CopyNoticeSchema),
  nextCopyToken: Schema.Number,
});
type TravelDayModel = typeof TravelDayModelSchema.Type;

const AttachmentCountSchema = Schema.Struct({
  entryId: Schema.String,
  count: Schema.Number,
});

const TravelDayProps = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  offlineReady: Schema.optional(Schema.Boolean),
  attachmentCounts: Schema.optional(Schema.Array(AttachmentCountSchema)),
});

const TravelDayEvents = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Inspect: { entry: EntryData },
  Commit: { actions: Actions },
  OpenTicket: { entryId: Schema.String },
  OpenFieldGuide: {},
});

const TravelDayMessage = UiSchema.TaggedEnum({
  PropsChanged: {
    tripChanged: Schema.Boolean,
    daysChanged: Schema.Boolean,
  },
  PickedDay: { id: Schema.String },
  ClickedStartDayOne: {},
  ClickedSelectEntry: { id: Schema.String },
  ClickedInspectEntry: { entry: EntryData },
  ClickedToggleDone: { id: Schema.String, done: Schema.Boolean },
  ClickedCopy: {
    entryId: Schema.String,
    kind: CopyKindSchema,
    text: Schema.String,
  },
  CopySucceeded: {
    entryId: Schema.String,
    kind: CopyKindSchema,
    token: Schema.Number,
  },
  CopyFailed: {
    entryId: Schema.String,
    kind: CopyKindSchema,
    token: Schema.Number,
  },
  ClearedCopyNotice: { token: Schema.Number },
  ClickedOpenTaxiCard: { entryId: Schema.String },
  ClickedCloseTaxiCard: {},
  ClickedOpenTicket: { entryId: Schema.String },
  ClickedOpenFieldGuide: {},
  UpdatedImpromptuTitle: { value: Schema.String },
  SubmittedImpromptu: {},
});

const DayChipRef = Html.ref(DAY_CHIP_REF_NAME, "button");
const ImpromptuInputRef = Html.ref(IMPROMPTU_INPUT_REF_NAME, "input");
const TaxiCloseRef = Html.ref(TAXI_CLOSE_REF_NAME, "button");
const silent = () => Component.noop;

// Effect Command writing text to the browser clipboard with explicit failure feedback.
const CopyToClipboard = Command.make(
  "TravelDay.CopyToClipboard",
  {
    args: {
      entryId: Schema.String,
      kind: CopyKindSchema,
      text: Schema.String,
      token: Schema.Number,
    },
  },
  ({ entryId, kind, text, token }) =>
    Effect.tryPromise({
      try: async () => {
        if (
          typeof navigator === "undefined" ||
          navigator.clipboard === undefined ||
          typeof navigator.clipboard.writeText !== "function"
        ) {
          throw new Error("Clipboard API unavailable");
        }
        await navigator.clipboard.writeText(text);
      },
      catch: () => "copy_failed",
    }).pipe(
      Effect.match({
        onSuccess: () => TravelDayMessage.CopySucceeded({ entryId, kind, token }),
        onFailure: () => TravelDayMessage.CopyFailed({ entryId, kind, token }),
      }),
    ),
);

function localTodayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function freshId(trip: Trip): Id {
  const taken = new Set<Id>([
    trip.id,
    ...trip.days.map((day) => day.id),
    ...trip.entries.map((entry) => entry.id),
    ...trip.places.map((place) => place.id),
  ]);
  for (let attempt = 0; attempt < FALLBACK_ID_ATTEMPTS; attempt += 1) {
    const candidate = generateUuid();
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 16)}`;
}

function scheduledDaysOf(trip: Trip): Day[] {
  return trip.days.filter((day) => day.kind !== "bucket");
}

function resolveActiveDayId(trip: Trip, currentDayId: string): string {
  const days = scheduledDaysOf(trip);
  if (days.length === 0) {
    return NO_DAY_ID;
  }
  if (currentDayId !== NO_DAY_ID && days.some((day) => day.id === currentDayId)) {
    return currentDayId;
  }
  return defaultDayId(trip);
}

function softTimeRank(softTime: string): number {
  const normalized = normalizeSoftTime(softTime);
  return SOFT_TIME_RANK[normalized] ?? SOFT_TIME_OTHER_RANK;
}

// Parses an entry clock time into minutes since midnight for reliable numerical sorting.
function clockMinutes(time: string | undefined): number | undefined {
  if (time === undefined) {
    return undefined;
  }
  const trimmed = time.trim();
  if (trimmed === "") {
    return undefined;
  }
  const match = CLOCK_TIME_PATTERN.exec(trimmed);
  if (match === null) {
    return undefined;
  }
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > MAX_CLOCK_HOURS || minutes > MAX_CLOCK_MINUTES) {
    return undefined;
  }
  return hours * MINUTES_PER_HOUR + minutes;
}

function formatSoftTime(softTime: string): string {
  const normalized = normalizeSoftTime(softTime);
  if (normalized === "") {
    return "";
  }
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

// Projects active non-group entries for a day in chronological order:
// timed entries first, soft-time windows next, untimed entries last in outline order.
function projectDayEntries(trip: Trip, dayId: string): Entry[] {
  const indexed: Array<{ entry: Entry; index: number }> = [];
  for (let index = 0; index < trip.entries.length; index += 1) {
    const entry = trip.entries[index];
    if (
      entry.dayId !== dayId ||
      entry.kind === "group" ||
      entry.isIdea === true ||
      !isActiveEntry(trip, entry)
    ) {
      continue;
    }
    indexed.push({ entry, index });
  }

  indexed.sort((left, right) => {
    const leftMinutes = clockMinutes(left.entry.time);
    const rightMinutes = clockMinutes(right.entry.time);
    if (leftMinutes !== undefined && rightMinutes !== undefined) {
      return leftMinutes !== rightMinutes ? leftMinutes - rightMinutes : left.index - right.index;
    }
    if (leftMinutes !== undefined) {
      return -1;
    }
    if (rightMinutes !== undefined) {
      return 1;
    }

    const leftSoft = (left.entry.softTime ?? "").trim();
    const rightSoft = (right.entry.softTime ?? "").trim();
    const leftHasSoft = leftSoft !== "";
    const rightHasSoft = rightSoft !== "";
    if (leftHasSoft && rightHasSoft) {
      const rankCmp = softTimeRank(leftSoft) - softTimeRank(rightSoft);
      return rankCmp !== 0 ? rankCmp : left.index - right.index;
    }
    if (leftHasSoft) {
      return -1;
    }
    if (rightHasSoft) {
      return 1;
    }

    return left.index - right.index;
  });

  return indexed.map((item) => item.entry);
}

function formatShortDate(iso: string): string {
  if (iso === "") {
    return "";
  }
  const match = DATE_PATTERN.exec(iso);
  if (!match) {
    return iso;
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
    return iso;
  }
  return SHORT_DATE_FORMAT.format(date);
}

function dayDateLabel(trip: Trip, day: Day): string {
  const scheduled = dayDate(trip, day.id);
  if (scheduled !== "") {
    return formatShortDate(scheduled);
  }
  const flex = (day.flex ?? "").trim();
  if (flex !== "") {
    return flex;
  }
  return "Undated";
}

function dayTitleLabel(day: Day, index: number): string {
  const trimmed = day.title.trim();
  return trimmed !== "" ? trimmed : `Day ${index + 1}`;
}

function progressText(doneCount: number, totalCount: number): string {
  if (totalCount === 0) {
    return "No stops";
  }
  return `${doneCount}/${totalCount}`;
}

function formatDuration(durationMin: number | undefined): string {
  if (durationMin === undefined || durationMin <= 0) {
    return "";
  }
  const totalMinutes = Math.round(durationMin);
  const hours = Math.floor(totalMinutes / MINUTES_PER_HOUR);
  const minutes = totalMinutes % MINUTES_PER_HOUR;
  if (hours > 0 && minutes > 0) {
    return `~${hours}h ${minutes}m`;
  }
  if (hours > 0) {
    return `~${hours}h`;
  }
  return `~${minutes}m`;
}

// Reuses the shared timezone-aware leg timing shown by Plan and DetailsDrawer.
function legTimingForEntry(entry: Entry): FlightDurationInfo | null {
  if (entry.kind !== "leg") {
    return null;
  }
  if (entry.time === undefined || entry.endTime === undefined) {
    return null;
  }
  return computeLegTiming({
    date: entry.date,
    time: entry.time,
    zone: entry.zone,
    endDate: entry.endDate,
    endTime: entry.endTime,
    endZone: entry.endZone,
  });
}

function kindOrModeLabel(entry: Entry): string {
  if (entry.kind === "leg" && entry.mode !== undefined) {
    return MODE_LABELS[entry.mode];
  }
  return KIND_LABELS[entry.kind];
}

// Format foreign-currency stop costs as native amount plus converted base.
function entryCostLabel(trip: Trip, entry: Entry): string {
  if (entry.costMinor === undefined || entry.costMinor <= 0) {
    return "";
  }
  const resolved = resolveEntryCost(trip, entry);
  if (resolved.mode === "same") {
    return formatCost(trip, resolved.baseMinor ?? resolved.nativeMinor);
  }
  const native = formatMoney(resolved.nativeMinor, resolved.currency);
  if (resolved.mode === "missing" || resolved.baseMinor === null) {
    return `${native} · ${resolved.currency}`;
  }
  return `${native} · ≈ ${formatCost(trip, resolved.baseMinor)}`;
}

function entryCostMissingRate(trip: Trip, entry: Entry): boolean {
  if (entry.costMinor === undefined || entry.costMinor <= 0) {
    return false;
  }
  const resolved = resolveEntryCost(trip, entry);
  return resolved.mode === "missing" || (resolved.mode !== "same" && resolved.baseMinor === null);
}

function resolvePlaces(
  placeById: Map<Id, Place>,
  entry: Entry,
): {
  place: Place | undefined;
  toPlace: Place | undefined;
  targetPlace: Place | undefined;
} {
  const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
  const toPlace = entry.toPlaceId !== undefined ? placeById.get(entry.toPlaceId) : undefined;
  const targetPlace = entry.kind === "leg" ? (toPlace ?? place) : place;
  return { place, toPlace, targetPlace };
}

function placeHeading(entry: Entry, place: Place | undefined, toPlace: Place | undefined): string {
  if (entry.kind === "leg" && place !== undefined && toPlace !== undefined) {
    return `${place.name} → ${toPlace.name}`;
  }
  if (entry.kind === "leg" && toPlace !== undefined) {
    return `To ${toPlace.name}`;
  }
  if (!place) {
    return "";
  }
  const placeName = place.name.trim();
  if (placeName === "" || placeName.toLowerCase() === entry.title.trim().toLowerCase()) {
    return "";
  }
  return place.name;
}

interface EntryRoute {
  origin: Place | undefined;
  destination: Place | undefined;
  mode: Mode;
}

function hasCoordinates(place: Place | undefined): place is Place & { lat: number; lon: number } {
  if (place === undefined) {
    return false;
  }
  return (
    typeof place.lat === "number" &&
    Number.isFinite(place.lat) &&
    typeof place.lon === "number" &&
    Number.isFinite(place.lon)
  );
}

function taxiCardPlace(targetPlace: Place | undefined): Place | undefined {
  if (targetPlace === undefined) {
    return undefined;
  }
  const hasName = targetPlace.name.trim() !== "";
  const hasAddress = (targetPlace.address ?? "").trim() !== "";
  const hasCoords = hasCoordinates(targetPlace);
  return hasName || hasAddress || hasCoords ? targetPlace : undefined;
}

const STREET_ADDRESS_PATTERN =
  /\b\d+[A-Za-z]?\s+(?:rue|avenue|av\.?|boulevard|blvd|bd|street|st\.?|road|rd\.?|lane|ln|quai|place|pl\.?|strasse|straße|gasse|way|drive|dr\.?|square|sq\.?|impasse|allée|cours|passage|via|calle|corso|utca|út|tér|ulica|ul\.?|bulvar|caddesi|cad\.?|sokak|sok\.?)\b/i;
const POSTAL_ADDRESS_PATTERN = /\b\d{4,5}\s+[A-Za-zÀ-ÿ]/;

function extractAddressFromNote(note: string | undefined): string {
  if (note === undefined || note.trim() === "") {
    return "";
  }
  const segments = note.split(/\s*[·|\n]\s*/);
  for (const segment of segments) {
    const trimmed = segment.trim();
    if (trimmed === "") {
      continue;
    }
    // Stop before a following sentence (e.g. ". Bring insurance...") while keeping abbreviations.
    const firstSentence = trimmed.split(/\.\s+(?=[A-ZÀ-Ÿ])/)[0] ?? trimmed;
    const cleaned = firstSentence.replace(/\.+$/, "").trim();
    if (
      cleaned !== "" &&
      (STREET_ADDRESS_PATTERN.test(cleaned) ||
        (POSTAL_ADDRESS_PATTERN.test(cleaned) && /,/.test(cleaned)))
    ) {
      return cleaned;
    }
  }
  return "";
}

// Resolves a street address for the taxi card from the place itself, a matching
// trip.places entry, a same-day stay entry, or a structured note snippet.
function resolveTaxiAddress(
  trip: Trip,
  entry: Entry,
  targetPlace: Place,
  placeById: Map<Id, Place>,
): string {
  const direct = (targetPlace.address ?? "").trim();
  if (direct !== "") {
    return direct;
  }

  const normalizedName = targetPlace.name.trim().toLowerCase();
  if (normalizedName !== "") {
    for (const candidate of trip.places) {
      if (candidate.name.trim().toLowerCase() !== normalizedName) {
        continue;
      }
      const candidateAddress = (candidate.address ?? "").trim();
      if (candidateAddress !== "") {
        return candidateAddress;
      }
    }
  }

  // Fallback to a same-day stay entry referencing the same place or name.
  const sameDayStays = trip.entries.filter(
    (other) => other.dayId === entry.dayId && other.kind === "stay" && isActiveEntry(trip, other),
  );
  for (const stay of sameDayStays) {
    const stayPlace = stay.placeId !== undefined ? placeById.get(stay.placeId) : undefined;
    const matchesPlace =
      stay.placeId === targetPlace.id ||
      (normalizedName !== "" &&
        (stayPlace?.name.trim().toLowerCase() === normalizedName ||
          stay.title.trim().toLowerCase() === normalizedName));
    if (!matchesPlace) {
      continue;
    }
    const stayAddress = (stayPlace?.address ?? "").trim();
    if (stayAddress !== "") {
      return stayAddress;
    }
    const noteAddress = extractAddressFromNote(stay.note);
    if (noteAddress !== "") {
      return noteAddress;
    }
  }

  // Last check: street address embedded directly in the entry note.
  const entryNoteAddress = extractAddressFromNote(entry.note);
  if (entryNoteAddress !== "") {
    return entryNoteAddress;
  }

  // Final same-day stay fallback when the stop itself has no specific address.
  for (const stay of sameDayStays) {
    const stayPlace = stay.placeId !== undefined ? placeById.get(stay.placeId) : undefined;
    const stayAddress = (stayPlace?.address ?? "").trim();
    if (stayAddress !== "") {
      return stayAddress;
    }
    const stayNoteAddress = extractAddressFromNote(stay.note);
    if (stayNoteAddress !== "") {
      return stayNoteAddress;
    }
  }

  return "";
}

function formatCoordinates(place: Place): string {
  if (!hasCoordinates(place)) {
    return "";
  }
  return `${place.lat.toFixed(COORD_DECIMALS)}, ${place.lon.toFixed(COORD_DECIMALS)}`;
}

function placeQuery(place: Place): string {
  const address = (place.address ?? "").trim();
  if (address !== "") {
    return address;
  }
  return place.name.trim();
}

function mapsDirectionsUrl(baseUrl: string, place: Place | undefined): string | undefined {
  if (place === undefined) {
    return undefined;
  }
  if (hasCoordinates(place)) {
    return `${baseUrl}${place.lat},${place.lon}`;
  }
  const fallback = placeQuery(place);
  if (fallback === "") {
    return undefined;
  }
  return `${baseUrl}${encodeURIComponent(fallback)}`;
}

function googleTravelModeQuery(mode: Mode): string {
  switch (mode) {
    case "walk": {
      return GOOGLE_WALK_TRAVELMODE;
    }
    case "drive": {
      return GOOGLE_DRIVE_TRAVELMODE;
    }
    case "bus":
    case "train":
    case "ferry": {
      return GOOGLE_TRANSIT_TRAVELMODE;
    }
    default: {
      return "";
    }
  }
}

function appleTravelModeQuery(mode: Mode): string {
  switch (mode) {
    case "walk": {
      return APPLE_WALK_TRAVELMODE;
    }
    case "drive": {
      return APPLE_DRIVE_TRAVELMODE;
    }
    case "bus":
    case "train":
    case "ferry": {
      return APPLE_TRANSIT_TRAVELMODE;
    }
    default: {
      return "";
    }
  }
}

// Builds true A-to-B directions, falling back to the target alone when no origin exists.
function googleRouteUrl(route: EntryRoute | undefined): string | undefined {
  if (route === undefined) {
    return undefined;
  }
  const { origin, destination, mode } = route;
  if (destination === undefined) {
    return undefined;
  }
  if (origin === undefined) {
    return mapsDirectionsUrl(GOOGLE_MAPS_DIR_BASE, destination);
  }
  if (hasCoordinates(origin) && hasCoordinates(destination)) {
    const from: LatLon = { lat: origin.lat, lon: origin.lon };
    const to: LatLon = { lat: destination.lat, lon: destination.lon };
    return googleLegUrl(from, to, mode);
  }
  const originQuery = placeQuery(origin);
  const destinationQuery = placeQuery(destination);
  if (originQuery === "" || destinationQuery === "") {
    return mapsDirectionsUrl(GOOGLE_MAPS_DIR_BASE, destination);
  }
  return `${GOOGLE_MAPS_API_BASE}&origin=${encodeURIComponent(originQuery)}&destination=${encodeURIComponent(destinationQuery)}${googleTravelModeQuery(mode)}`;
}

// Builds Apple Maps A-to-B directions, falling back to the target alone when no origin exists.
function appleRouteUrl(route: EntryRoute | undefined): string | undefined {
  if (route === undefined) {
    return undefined;
  }
  const { origin, destination, mode } = route;
  if (destination === undefined) {
    return undefined;
  }
  if (origin === undefined) {
    return mapsDirectionsUrl(APPLE_MAPS_DIR_BASE, destination);
  }
  if (hasCoordinates(origin) && hasCoordinates(destination)) {
    const from: LatLon = { lat: origin.lat, lon: origin.lon };
    const to: LatLon = { lat: destination.lat, lon: destination.lon };
    return appleLegUrl(from, to, mode);
  }
  const originQuery = placeQuery(origin);
  const destinationQuery = placeQuery(destination);
  if (originQuery === "" || destinationQuery === "") {
    return mapsDirectionsUrl(APPLE_MAPS_DIR_BASE, destination);
  }
  return `${APPLE_MAPS_API_BASE}?saddr=${encodeURIComponent(originQuery)}&daddr=${encodeURIComponent(destinationQuery)}${appleTravelModeQuery(mode)}`;
}

// Walks chronological stops once so each stop knows the previous active located place.
function buildEntryRoutes(
  entries: readonly Entry[],
  placeById: Map<Id, Place>,
): Map<Id, EntryRoute> {
  const routes = new Map<Id, EntryRoute>();
  let previousLocated: Place | undefined;
  for (const entry of entries) {
    const { place, toPlace, targetPlace } = resolvePlaces(placeById, entry);
    if (targetPlace === undefined) {
      continue;
    }
    const mode = entry.kind === "leg" ? (entry.mode ?? DEFAULT_ROUTE_MODE) : DEFAULT_ROUTE_MODE;
    if (entry.kind === "leg" && place !== undefined && toPlace !== undefined) {
      routes.set(entry.id, { origin: place, destination: toPlace, mode });
    } else {
      routes.set(entry.id, {
        origin: previousLocated,
        destination: targetPlace,
        mode,
      });
    }
    previousLocated = targetPlace;
  }
  return routes;
}

function referenceValue(entry: Entry): string {
  const number = (entry.number ?? "").trim();
  if (number !== "") {
    return number;
  }
  return (entry.source ?? "").trim();
}

function copyLabel(
  model: TravelDayModel,
  entryId: string,
  kind: CopyKind,
  fallback: string,
): string {
  if (model.copied !== null && model.copied.entryId === entryId && model.copied.kind === kind) {
    return "Copied";
  }
  if (
    model.copyFailed !== null &&
    model.copyFailed.entryId === entryId &&
    model.copyFailed.kind === kind
  ) {
    return "Copy failed";
  }
  return fallback;
}

function copyState(
  model: TravelDayModel,
  entryId: string,
  kind: CopyKind,
): "idle" | "copied" | "failed" {
  if (model.copied !== null && model.copied.entryId === entryId && model.copied.kind === kind) {
    return "copied";
  }
  if (
    model.copyFailed !== null &&
    model.copyFailed.entryId === entryId &&
    model.copyFailed.kind === kind
  ) {
    return "failed";
  }
  return "idle";
}

function isSameDayAsToday(trip: Trip, day: Day): boolean {
  const iso = dayDate(trip, day.id);
  return iso !== "" && iso === localTodayIso();
}

const TravelDayDefinition = Html.component({
  name: COMPONENT_NAME,
  props: TravelDayProps,
  model: TravelDayModelSchema,
  message: TravelDayMessage,
  events: TravelDayEvents,
}).make({
  init: ($): TravelDayModel => ({
    activeDayId: defaultDayId($.props.trip),
    impromptuTitle: "",
    taxiEntryId: null,
    copied: null,
    copyFailed: null,
    nextCopyToken: 1,
  }),
  onPropsChange: (props, previous) => {
    const tripChanged = props.trip.id !== previous.trip.id;
    const daysChanged = props.trip.days !== previous.trip.days;
    if (!tripChanged && !daysChanged) {
      return undefined;
    }
    return TravelDayMessage.PropsChanged({ tripChanged, daysChanged });
  },
  update: {
    PropsChanged: ($, { tripChanged, daysChanged }) => {
      if (tripChanged) {
        return $.set({
          activeDayId: defaultDayId($.props.trip),
          impromptuTitle: "",
          taxiEntryId: null,
          copied: null,
          copyFailed: null,
          nextCopyToken: $.model.nextCopyToken + 1,
        });
      }
      if (!daysChanged) {
        return $.model;
      }
      const nextDayId = resolveActiveDayId($.props.trip, $.model.activeDayId);
      if (nextDayId === $.model.activeDayId) {
        return $.model;
      }
      return $.set({ ...$.model, activeDayId: nextDayId, taxiEntryId: null });
    },
    PickedDay: ($, { id }) => {
      if (id === $.model.activeDayId) {
        return $.model;
      }
      return $.set({ ...$.model, activeDayId: id, taxiEntryId: null }).run(
        HtmlCommand.scrollIntoView(DayChipRef.at(id), silent, {
          block: "nearest",
          inline: "center",
        }),
      );
    },
    ClickedStartDayOne: ($) => {
      const action: Action = {
        op: "day.add",
        day: {
          id: freshId($.props.trip),
          title: FIRST_DAY_TITLE,
          kind: "day",
          date: localTodayIso(),
        },
      };
      return $.emit(TravelDayEvents.Commit({ actions: [action] }));
    },
    ClickedSelectEntry: ($, { id }) => $.emit(TravelDayEvents.Select({ id })),
    ClickedInspectEntry: ($, { entry }) => $.emit(TravelDayEvents.Inspect({ entry })),
    ClickedToggleDone: ($, { id, done }) => {
      const action: Action = {
        op: "entry.edit",
        id,
        fields: { done },
      };
      return $.emit(TravelDayEvents.Commit({ actions: [action] }));
    },
    ClickedCopy: ($, { entryId, kind, text }) => {
      const trimmed = text.trim();
      if (trimmed === "") {
        return $.model;
      }
      const token = $.model.nextCopyToken;
      return $.set({
        ...$.model,
        nextCopyToken: token + 1,
      }).run(
        CopyToClipboard.make({
          entryId,
          kind,
          text: trimmed,
          token,
        }),
      );
    },
    CopySucceeded: ($, { entryId, kind, token }) => {
      if (token !== $.model.nextCopyToken - 1) {
        return $.model;
      }
      return $.set({
        ...$.model,
        copied: { entryId, kind, token },
        copyFailed: null,
      });
    },
    CopyFailed: ($, { entryId, kind, token }) => {
      if (token !== $.model.nextCopyToken - 1) {
        return $.model;
      }
      return $.set({
        ...$.model,
        copied: null,
        copyFailed: { entryId, kind, token },
      });
    },
    ClearedCopyNotice: ($, { token }) => {
      const clearCopied = $.model.copied !== null && $.model.copied.token === token;
      const clearFailed = $.model.copyFailed !== null && $.model.copyFailed.token === token;
      if (!clearCopied && !clearFailed) {
        return $.model;
      }
      return $.set({
        ...$.model,
        copied: clearCopied ? null : $.model.copied,
        copyFailed: clearFailed ? null : $.model.copyFailed,
      });
    },
    ClickedOpenTaxiCard: ($, { entryId }) =>
      $.set({ ...$.model, taxiEntryId: entryId }).run(HtmlCommand.focus(TaxiCloseRef, silent)),
    ClickedCloseTaxiCard: ($) =>
      $.model.taxiEntryId === null ? $.model : $.set({ ...$.model, taxiEntryId: null }),
    ClickedOpenTicket: ($, { entryId }) => $.emit(TravelDayEvents.OpenTicket({ entryId })),
    ClickedOpenFieldGuide: ($) => $.emit(TravelDayEvents.OpenFieldGuide()),
    UpdatedImpromptuTitle: ($, { value }) => $.set({ ...$.model, impromptuTitle: value }),
    SubmittedImpromptu: ($) => {
      const title = $.model.impromptuTitle.trim();
      const activeDayId = resolveActiveDayId($.props.trip, $.model.activeDayId);
      if (title === "" || activeDayId === NO_DAY_ID) {
        return $.model;
      }
      const action: Action = {
        op: "entry.add",
        entry: {
          id: freshId($.props.trip),
          kind: "visit",
          title,
          dayId: activeDayId,
        },
      };
      return $.set({
        ...$.model,
        activeDayId,
        impromptuTitle: "",
      })
        .emit(TravelDayEvents.Commit({ actions: [action] }))
        .run(HtmlCommand.focus(ImpromptuInputRef, silent));
    },
  },
  subscriptions: ({ model }) => {
    const activeNotice = model.copied ?? model.copyFailed;
    return [
      activeNotice !== null &&
        Subscription.make("copy-notice-reset", activeNotice.token, () =>
          Stream.fromEffect(
            Effect.as(
              Effect.sleep(CLIPBOARD_RESET_DELAY),
              TravelDayMessage.ClearedCopyNotice({ token: activeNotice.token }),
            ),
          ),
        ),
    ];
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const selectedId = h.props.selectedId;
    const scheduledDays = scheduledDaysOf(trip);

    // Inline icon constructors bound to the component view builder.
    const renderMonoIcon = (
      primitives: readonly IconPrimitive[],
      size = "14",
      extraClass?: string,
    ) =>
      h.svg
        .attrs({
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .class("wb-kind-icon", extraClass)
        .children(
          ...primitives.map((item) => {
            if (item.tag === "circle") {
              return h.circle.attrs(item.attrs);
            }
            if (item.tag === "rect") {
              return h.rect.attrs(item.attrs);
            }
            return h.path.attrs(item.attrs);
          }),
        );

    const checkIcon = () =>
      h.svg
        .attrs({
          width: "16",
          height: "16",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: "M3.2 8.4 6.5 11.7 12.8 4.8",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.9",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );

    const directionsIcon = () =>
      h.svg
        .attrs({
          width: "14",
          height: "14",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: "M8 1.8 14.2 8 8 14.2 1.8 8 8 1.8Z",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.45",
            "stroke-linejoin": "round",
          }),
          h.path.attrs({
            d: "M6.3 10.2V7.8c0-.5.4-.9.9-.9h2.8M8.7 5.5 10.1 6.9 8.7 8.3",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.4",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );

    const copyIcon = () =>
      h.svg
        .attrs({
          width: "13",
          height: "13",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .children(
          h.rect.attrs({
            x: "5.2",
            y: "5.2",
            width: "8",
            height: "8.2",
            rx: "1.6",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.4",
          }),
          h.path.attrs({
            d: "M10.4 5.2V3.6A1.4 1.4 0 0 0 9 2.2H3.8a1.4 1.4 0 0 0-1.4 1.4v5.6a1.4 1.4 0 0 0 1.4 1.4h1.4",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.4",
            "stroke-linecap": "round",
          }),
        );

    const taxiIcon = () =>
      h.svg
        .attrs({
          width: "14",
          height: "14",
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: "M6.2 2.8h3.6M2.8 7.5l1.3-2.6c.2-.5.7-.8 1.2-.8h5.4c.5 0 1 .3 1.2.8l1.3 2.6M2.2 7.5h11.6c.4 0 .7.3.7.7v3.2c0 .4-.3.7-.7.7H2.2c-.4 0-.7-.3-.7-.7V8.2c0-.4.3-.7.7-.7ZM3.2 12.1v1.4M12.8 12.1v1.4",
          }),
          h.circle.attrs({ cx: "4.6", cy: "9.8", r: "0.7" }),
          h.circle.attrs({ cx: "11.4", cy: "9.8", r: "0.7" }),
        );

    const closeIcon = () =>
      h.svg
        .attrs({
          width: "20",
          height: "20",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: "M4 4l8 8M12 4l-8 8",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.8",
            "stroke-linecap": "round",
          }),
        );

    const plusIcon = () =>
      h.svg
        .attrs({
          width: "16",
          height: "16",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .children(
          h.path.attrs({
            d: "M8 3.2v9.6M3.2 8h9.6",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.75",
            "stroke-linecap": "round",
          }),
        );

    const timeRow = (entry: Entry, className: string) => {
      const legTiming = legTimingForEntry(entry);
      const validTiming = legTiming !== null && !legTiming.invalidOrder ? legTiming : null;
      const duration =
        validTiming !== null
          ? validTiming.dayShiftLabel !== ""
            ? `${validTiming.formatted} · ${validTiming.dayShiftLabel}`
            : validTiming.formatted
          : formatDuration(entry.durationMin);
      const hasTime = entry.time !== undefined;
      const softLabel = !hasTime && entry.softTime ? formatSoftTime(entry.softTime) : "";
      if (!hasTime && softLabel === "" && duration === "") {
        return null;
      }
      const showZonePair =
        validTiming !== null &&
        (entry.mode === "flight" || (entry.zone ?? "") !== (entry.endZone ?? ""));
      const zoneText = showZonePair
        ? `${validTiming.departureZoneLabel} → ${validTiming.arrivalZoneLabel}`
        : (entry.zone ?? "");
      return h.div.class(className).children(
        hasTime
          ? h.span
              .class("td-time__clock")
              .children(
                h.time.children(entry.time ?? ""),
                entry.endTime ? h.span.class("td-time__end").children(`–${entry.endTime}`) : null,
              )
          : softLabel !== ""
            ? h.span.class("td-time__soft").children(softLabel)
            : null,
        zoneText !== ""
          ? h.span
              .class("td-zone")
              .attr(
                "title",
                showZonePair ? `Local time zones: ${zoneText}` : `Local time zone: ${zoneText}`,
              )
              .children(zoneText)
          : null,
        duration !== "" ? h.span.class("td-duration").children(duration) : null,
      );
    };

    // Empty trip state when no scheduled days exist yet.
    if (scheduledDays.length === 0) {
      return h.section
        .class("td-shell")
        .attr("aria-label", "Travel day")
        .children(
          h.div
            .class("td-empty-trip")
            .children(
              h.p.class("td-empty-trip__eyebrow").children("TODAY"),
              h.h2.class("td-empty-trip__title").children("No scheduled days yet"),
              h.p
                .class("td-empty-trip__body")
                .children(
                  "Start Day 1 to track today's stops, addresses, and quick on-the-ground notes.",
                ),
              h.button
                .attr("type", "button")
                .class("td-primary-btn")
                .on("click", TravelDayMessage.ClickedStartDayOne())
                .children("Start Day 1"),
            ),
        );
    }

    const activeDayId = resolveActiveDayId(trip, model.activeDayId);
    const activeDayIndex = scheduledDays.findIndex((day) => day.id === activeDayId);
    const activeDay = activeDayIndex >= 0 ? scheduledDays[activeDayIndex] : scheduledDays[0];
    const entries = projectDayEntries(trip, activeDay.id);
    const doneCount = entries.filter((entry) => entry.done === true).length;
    const totalCount = entries.length;
    const progressPercent = totalCount > 0 ? Math.round((doneCount / totalCount) * 100) : 0;
    const summary = daySummary(trip, activeDay.id);
    const placeById = new Map<Id, Place>(trip.places.map((place) => [place.id, place]));
    const entryRoutes = buildEntryRoutes(entries, placeById);
    const upNext = entries.find((entry) => entry.done !== true);
    const attachmentCountById = new Map<string, number>();
    for (const row of h.props.attachmentCounts ?? []) {
      attachmentCountById.set(row.entryId, row.count);
    }

    // Day picker bar listing only scheduled days.
    const dayPicker = h.nav
      .class("td-picker")
      .attr("aria-label", "Scheduled days")
      .children(
        h.div.class("td-picker__track").children(
          ...scheduledDays.map((day, index) => {
            const isActive = day.id === activeDay.id;
            const isToday = isSameDayAsToday(trip, day);
            return h.button
              .key(day.id)
              .ref(DayChipRef.at(day.id))
              .attr("type", "button")
              .attr("data-day-id", day.id)
              .attr("aria-pressed", isActive ? "true" : "false")
              .class("td-day-chip", isActive && "is-active", isToday && "is-today")
              .on("click", TravelDayMessage.PickedDay({ id: day.id }))
              .children(
                h.span
                  .class("td-day-chip__top")
                  .children(
                    isToday
                      ? h.span
                          .class("td-day-chip__emoji")
                          .attr("aria-hidden", "true")
                          .children(renderMonoIcon(calendarIconPrimitives, "11"))
                      : null,
                    h.span.class("td-day-chip__title").children(dayTitleLabel(day, index)),
                  ),
                h.span.class("td-day-chip__date").children(dayDateLabel(trip, day)),
              );
          }),
        ),
      );

    // Quiet day header showing date, progress count, and optional warnings.
    const activeDaylight = dayDaylight(trip, activeDay);
    const activeDaylightBadge = activeDaylight !== null ? formatDaylightPill(activeDaylight) : null;
    const dayMeta = h.header.class("td-day-head").children(
      h.div.class("td-day-head__row").children(
        h.div.class("td-day-head__titles").children(
          h.div
            .class("td-day-head__title-row")
            .children(
              h.h2
                .class("td-day-head__title")
                .children(dayTitleLabel(activeDay, Math.max(0, activeDayIndex))),
              h.props.offlineReady === true
                ? h.span
                    .class("td-offline-badge")
                    .attr("role", "status")
                    .children(checkIcon(), h.span.children("Offline ready"))
                : null,
              h.button
                .attr("type", "button")
                .class("td-guide-btn")
                .on("click", TravelDayMessage.ClickedOpenFieldGuide())
                .children("Field guide"),
            ),
          h.p.class("td-day-head__date").children(
            dayDateLabel(trip, activeDay),
            summary.durationMin > 0
              ? h.span
                  .class("td-day-head__dur")
                  .children(` · ${formatDuration(summary.durationMin)}`)
              : null,
            activeDaylightBadge !== null
              ? h.span
                  .class("td-daylight-pill")
                  .attr("title", activeDaylightBadge.title)
                  .children(
                    renderMonoIcon(sunIconPrimitives, "11", "td-daylight-pill__icon"),
                    activeDaylightBadge.label,
                  )
              : null,
          ),
        ),
        h.div.class("td-progress").children(
          h.span
            .class(
              "td-progress__label",
              totalCount > 0 && doneCount === totalCount && "is-complete",
            )
            .attr(
              "aria-label",
              totalCount === 0 ? "No stops" : `${doneCount} of ${totalCount} done`,
            )
            .children(progressText(doneCount, totalCount)),
          totalCount > 0
            ? h.div
                .class("td-progress__track")
                .attr("role", "progressbar")
                .attr("aria-valuemin", "0")
                .attr("aria-valuemax", String(totalCount))
                .attr("aria-valuenow", String(doneCount))
                .children(h.span.class("td-progress__fill").style({ width: `${progressPercent}%` }))
            : null,
        ),
      ),
      activeDay.note ? h.p.class("td-day-head__note").children(activeDay.note) : null,
      summary.warnings.length > 0
        ? h.p.class("td-day-head__warn").attr("role", "status").children(summary.warnings[0])
        : null,
    );

    // Pinned Up Next section highlighting the first unvisited active stop.
    const pinnedUpNext = (() => {
      if (upNext !== undefined) {
        const { place, toPlace, targetPlace } = resolvePlaces(placeById, upNext);
        const route = entryRoutes.get(upNext.id);
        const dirUrl = googleRouteUrl(route);
        const appleUrl = appleRouteUrl(route);
        const address = (targetPlace?.address ?? "").trim();
        const heading = placeHeading(upNext, place, toPlace);
        const refText = referenceValue(upNext);
        const copyAddrState = copyState(model, upNext.id, "address");
        const copyRefState = copyState(model, upNext.id, "ref");
        const taxiPlace = taxiCardPlace(targetPlace);
        const upNextAttachmentCount = attachmentCountById.get(upNext.id) ?? 0;
        const showUpNextTicket = refText !== "" || upNextAttachmentCount > 0;
        return h.section
          .class("td-upnext", selectedId === upNext.id && "is-selected")
          .attr("aria-label", "Up next stop")
          .children(
            h.div.class("td-upnext__eyebrow-row").children(
              h.span.class("td-upnext__eyebrow").children("UP NEXT"),
              h.span.class("td-kind").children(
                h.span
                  .class("td-kind__emoji")
                  .attr("aria-hidden", "true")
                  .children(renderMonoIcon(entryIconPrimitives(upNext), "13")),
                h.span.children(kindOrModeLabel(upNext)),
              ),
              upNext.booked === true ? h.span.class("td-booked").children("Booked") : null,
            ),
            h.button
              .attr("type", "button")
              .class("td-upnext__body")
              .on("click", TravelDayMessage.ClickedSelectEntry({ id: upNext.id }))
              .children(
                timeRow(upNext, "td-time td-time--hero"),
                h.span.class("td-upnext__title").children(upNext.title),
                heading !== "" ? h.span.class("td-upnext__place").children(heading) : null,
                address !== "" ? h.span.class("td-upnext__address").children(address) : null,
              ),
            h.div.class("td-upnext__actions").children(
              h.button
                .attr("type", "button")
                .class("td-done-btn")
                .on(
                  "click",
                  TravelDayMessage.ClickedToggleDone({
                    id: upNext.id,
                    done: true,
                  }),
                )
                .children(checkIcon(), h.span.children("Mark done")),
              dirUrl !== undefined
                ? h.a
                    .class("td-dir-btn")
                    .attr("href", dirUrl)
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer")
                    .children(directionsIcon(), h.span.children("Directions"))
                : null,
              appleUrl !== undefined
                ? h.a
                    .class("td-dir-btn", "td-dir-btn--apple")
                    .attr("href", appleUrl)
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer")
                    .children(h.span.children("Apple Maps"))
                : null,
              taxiPlace !== undefined
                ? h.button
                    .attr("type", "button")
                    .class("td-action-btn", "td-taxi-btn")
                    .on("click", TravelDayMessage.ClickedOpenTaxiCard({ entryId: upNext.id }))
                    .children(taxiIcon(), h.span.children("Taxi"))
                : null,
              address !== ""
                ? h.button
                    .attr("type", "button")
                    .class(
                      "td-action-btn",
                      copyAddrState === "copied" && "is-copied",
                      copyAddrState === "failed" && "is-failed",
                    )
                    .on(
                      "click",
                      TravelDayMessage.ClickedCopy({
                        entryId: upNext.id,
                        kind: "address",
                        text: address,
                      }),
                    )
                    .children(
                      copyIcon(),
                      h.span.children(copyLabel(model, upNext.id, "address", "Copy")),
                    )
                : null,
              refText !== ""
                ? h.button
                    .attr("type", "button")
                    .class(
                      "td-action-btn",
                      "td-action-btn--mono",
                      copyRefState === "copied" && "is-copied",
                      copyRefState === "failed" && "is-failed",
                    )
                    .on(
                      "click",
                      TravelDayMessage.ClickedCopy({
                        entryId: upNext.id,
                        kind: "ref",
                        text: refText,
                      }),
                    )
                    .children(
                      copyIcon(),
                      h.span.children(copyLabel(model, upNext.id, "ref", "Copy ref")),
                    )
                : null,
              showUpNextTicket
                ? h.button
                    .attr("type", "button")
                    .class("td-action-btn", "td-ticket-btn")
                    .on("click", TravelDayMessage.ClickedOpenTicket({ entryId: upNext.id }))
                    .children(
                      h.span.children(
                        upNextAttachmentCount > 0 ? `Ticket (${upNextAttachmentCount})` : "QR",
                      ),
                    )
                : null,
              h.button
                .attr("type", "button")
                .class("td-details-btn", "td-upnext__details")
                .on("click", TravelDayMessage.ClickedInspectEntry({ entry: upNext }))
                .children("Details"),
            ),
          );
      }

      if (totalCount > 0) {
        return h.div
          .class("td-all-done")
          .attr("role", "status")
          .children(
            h.span.class("td-all-done__mark").children(checkIcon()),
            h.span.class("td-all-done__text").children("All stops done for this day"),
          );
      }

      return null;
    })();

    // Chronological execution timeline cards (hairline-separated, zero drag clutter).
    // The pinned Up Next entry renders above, so skip it here and group the rest.
    const renderStop = (entry: Entry) => {
      const isDone = entry.done === true;
      const isSelected = selectedId === entry.id;
      const isNext = upNext !== undefined && upNext.id === entry.id;
      const { place, toPlace, targetPlace } = resolvePlaces(placeById, entry);
      const heading = placeHeading(entry, place, toPlace);
      const address = (targetPlace?.address ?? "").trim();
      const route = entryRoutes.get(entry.id);
      const dirUrl = googleRouteUrl(route);
      const appleUrl = appleRouteUrl(route);
      const refText = referenceValue(entry);
      const addrState = copyState(model, entry.id, "address");
      const refState = copyState(model, entry.id, "ref");
      const costLabel = entryCostLabel(trip, entry);
      const missingRate = entryCostMissingRate(trip, entry);
      const stopAttachmentCount = attachmentCountById.get(entry.id) ?? 0;
      const showStopTicket = refText !== "" || stopAttachmentCount > 0;

      return h.article
        .key(entry.id)
        .attr("role", "listitem")
        .class("td-stop", isDone && "is-done", isSelected && "is-selected", isNext && "is-next")
        .children(
          h.div.class("td-stop__rail").children(
            h.button
              .attr("type", "button")
              .class("td-check", isDone && "is-done")
              .attr("aria-pressed", isDone ? "true" : "false")
              .attr(
                "aria-label",
                isDone ? `Mark ${entry.title} not done` : `Mark ${entry.title} done`,
              )
              .on(
                "click",
                TravelDayMessage.ClickedToggleDone({
                  id: entry.id,
                  done: !isDone,
                }),
              )
              .children(h.span.class("td-check__circle").children(isDone ? checkIcon() : null)),
          ),
          h.div.class("td-stop__main").children(
            h.button
              .attr("type", "button")
              .class("td-stop__body")
              .on("click", TravelDayMessage.ClickedSelectEntry({ id: entry.id }))
              .children(
                h.div.class("td-stop__meta").children(
                  timeRow(entry, "td-time"),
                  h.span.class("td-kind").children(
                    h.span
                      .class("td-kind__emoji")
                      .attr("aria-hidden", "true")
                      .children(renderMonoIcon(entryIconPrimitives(entry), "13")),
                    h.span.children(kindOrModeLabel(entry)),
                  ),
                  isNext ? h.span.class("td-next-tag").children("Next") : null,
                  entry.booked === true ? h.span.class("td-booked").children("Booked") : null,
                  costLabel !== ""
                    ? h.span
                        .class("td-cost")
                        .children(
                          missingRate ? renderMonoIcon(alertIconPrimitives, "11") : null,
                          costLabel,
                        )
                    : null,
                ),
                h.span.class("td-stop__title").children(entry.title),
                heading !== "" ? h.span.class("td-stop__place").children(heading) : null,
                address !== "" ? h.span.class("td-stop__address").children(address) : null,
                entry.note ? h.span.class("td-stop__note").children(entry.note) : null,
              ),
            h.div.class("td-stop__actions").children(
              dirUrl !== undefined
                ? h.a
                    .class("td-action-btn td-action-btn--place")
                    .attr("href", dirUrl)
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer")
                    .children(directionsIcon(), h.span.children("Directions"))
                : null,
              appleUrl !== undefined
                ? h.a
                    .class("td-action-btn td-action-btn--place td-action-btn--apple")
                    .attr("href", appleUrl)
                    .attr("target", "_blank")
                    .attr("rel", "noopener noreferrer")
                    .children(h.span.children("Apple Maps"))
                : null,
              address !== ""
                ? h.button
                    .attr("type", "button")
                    .class(
                      "td-action-btn",
                      addrState === "copied" && "is-copied",
                      addrState === "failed" && "is-failed",
                    )
                    .on(
                      "click",
                      TravelDayMessage.ClickedCopy({
                        entryId: entry.id,
                        kind: "address",
                        text: address,
                      }),
                    )
                    .children(
                      copyIcon(),
                      h.span.children(copyLabel(model, entry.id, "address", "Copy address")),
                    )
                : null,
              refText !== ""
                ? h.button
                    .attr("type", "button")
                    .class(
                      "td-action-btn td-action-btn--mono",
                      refState === "copied" && "is-copied",
                      refState === "failed" && "is-failed",
                    )
                    .on(
                      "click",
                      TravelDayMessage.ClickedCopy({
                        entryId: entry.id,
                        kind: "ref",
                        text: refText,
                      }),
                    )
                    .children(
                      copyIcon(),
                      h.span.children(copyLabel(model, entry.id, "ref", "Copy ref")),
                    )
                : null,
              showStopTicket
                ? h.button
                    .attr("type", "button")
                    .class("td-action-btn", "td-ticket-btn")
                    .on("click", TravelDayMessage.ClickedOpenTicket({ entryId: entry.id }))
                    .children(
                      h.span.children(
                        stopAttachmentCount > 0 ? `Ticket (${stopAttachmentCount})` : "QR",
                      ),
                    )
                : null,
              h.button
                .attr("type", "button")
                .class("td-details-btn")
                .on("click", TravelDayMessage.ClickedInspectEntry({ entry }))
                .children("Details"),
            ),
          ),
        );
    };

    const pinnedId = upNext?.id;
    const laterEntries = entries.filter((entry) => entry.id !== pinnedId && entry.done !== true);
    const doneEntries = entries.filter((entry) => entry.id !== pinnedId && entry.done === true);

    const timeline =
      entries.length === 0
        ? h.div
            .class("td-empty-day")
            .children(
              h.p.class("td-empty-day__title").children("Nothing scheduled for this day yet."),
              h.p
                .class("td-empty-day__hint")
                .children("Use the bar below to jot down a stop as you go."),
            )
        : h.div.class("td-timeline").children(
            upNext !== undefined && laterEntries.length > 0
              ? h.p.class("td-timeline__label").children(LATER_SECTION_LABEL)
              : null,
            upNext !== undefined && laterEntries.length === 0
              ? h.p
                  .class("td-timeline__label td-timeline__label--quiet")
                  .children(NOTHING_ELSE_LABEL)
              : null,
            laterEntries.length > 0
              ? h.div
                  .class("td-timeline__group")
                  .attr("role", "list")
                  .children(...laterEntries.map(renderStop))
              : null,
            doneEntries.length > 0
              ? h.p.class("td-timeline__label").children(DONE_SECTION_LABEL)
              : null,
            doneEntries.length > 0
              ? h.div
                  .class("td-timeline__group")
                  .attr("role", "list")
                  .children(...doneEntries.map(renderStop))
              : null,
          );

    // Sticky bottom 1-thumb quick-add bar for impromptu on-the-ground stops.
    const impromptuBar = h.form
      .class("td-impromptu")
      .attr("aria-label", "Add impromptu stop")
      .on("submit", TravelDayMessage.SubmittedImpromptu())
      .children(
        h.div.class("td-impromptu__field").children(
          h.span.class("td-impromptu__icon").children(plusIcon()),
          h.input
            .ref(ImpromptuInputRef)
            .attr("type", "text")
            .attr("name", "impromptu-stop")
            .class("td-impromptu__input")
            .attr("placeholder", "Add impromptu stop…")
            .attr("aria-label", "Add impromptu stop")
            .attr("autocomplete", "off")
            .attr("enterkeyhint", "done")
            .value(model.impromptuTitle)
            .on("input", ({ value }) => TravelDayMessage.UpdatedImpromptuTitle({ value })),
        ),
        h.button
          .attr("type", "submit")
          .class("td-impromptu__submit")
          .disabled(model.impromptuTitle.trim() === "")
          .children("Add"),
      );

    // High-contrast full-screen offline Taxi Address Card for handing to a driver.
    const taxiOverlay = (() => {
      if (model.taxiEntryId === null) {
        return null;
      }
      const taxiEntry = entries.find((entry) => entry.id === model.taxiEntryId);
      if (taxiEntry === undefined) {
        return null;
      }
      const { targetPlace } = resolvePlaces(placeById, taxiEntry);
      const place = taxiCardPlace(targetPlace);
      if (place === undefined) {
        return null;
      }
      const placeName = place.name.trim();
      const address = resolveTaxiAddress(trip, taxiEntry, place, placeById);
      const coords = formatCoordinates(place);
      const copyPayload = address !== "" ? address : coords !== "" ? coords : placeName;
      const copyButtonLabel =
        address !== "" ? "Copy address" : coords !== "" ? "Copy coordinates" : "Copy destination";
      const taxiCopyState = copyState(model, taxiEntry.id, "address");
      return h.div
        .class("td-taxi-overlay")
        .attrs({
          role: "dialog",
          "aria-modal": "true",
          "aria-label": "Taxi address card",
        })
        .on("keydown", ({ key }) =>
          key === "Escape" ? TravelDayMessage.ClickedCloseTaxiCard() : undefined,
        )
        .children(
          h.header
            .class("td-taxi-overlay__head")
            .children(
              h.div
                .class("td-taxi-overlay__badge")
                .children(taxiIcon(), h.span.children("Show to driver")),
              h.button
                .ref(TaxiCloseRef)
                .attr("type", "button")
                .class("td-taxi-overlay__close")
                .attr("aria-label", "Close taxi address card")
                .on("click", TravelDayMessage.ClickedCloseTaxiCard())
                .children(closeIcon()),
            ),
          h.div
            .class("td-taxi-overlay__body")
            .children(
              placeName !== "" ? h.p.class("td-taxi-overlay__place").children(placeName) : null,
              address !== "" ? h.p.class("td-taxi-overlay__address").children(address) : null,
              taxiEntry.title.trim() !== "" &&
                taxiEntry.title.trim().toLowerCase() !== placeName.toLowerCase()
                ? h.p.class("td-taxi-overlay__subtitle").children(taxiEntry.title)
                : null,
              coords !== "" ? h.p.class("td-taxi-overlay__coords").children(coords) : null,
            ),
          h.footer.class("td-taxi-overlay__foot").children(
            copyPayload !== ""
              ? h.button
                  .attr("type", "button")
                  .class(
                    "td-taxi-overlay__btn",
                    "td-taxi-overlay__btn--primary",
                    taxiCopyState === "copied" && "is-copied",
                    taxiCopyState === "failed" && "is-failed",
                  )
                  .on(
                    "click",
                    TravelDayMessage.ClickedCopy({
                      entryId: taxiEntry.id,
                      kind: "address",
                      text: copyPayload,
                    }),
                  )
                  .children(
                    copyIcon(),
                    h.span.children(copyLabel(model, taxiEntry.id, "address", copyButtonLabel)),
                  )
              : null,
          ),
        );
    })();

    return h.section
      .class("td-shell")
      .attr("aria-label", "Travel day execution view")
      .children(
        dayPicker,
        dayMeta,
        h.div.class("td-scroll").children(pinnedUpNext, timeline),
        impromptuBar,
        taxiOverlay,
      );
  },
});

export const TravelDay = TravelDayDefinition;
