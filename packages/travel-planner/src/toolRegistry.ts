// Transport-agnostic Waybook tool registry. Runs identically in browsers,
// Node and Cloudflare Workers without importing Node built-ins.

import { createAgent } from "./agent.ts";
import type { Agent, MutationMeta } from "./agent.ts";
import { resolveFlightEndpoint } from "./airports.ts";
import { describeChanges, summarizeChanges } from "./changes.ts";
import { detectTripCountries, findCountryGuide } from "./countryGuide.ts";
import { computeDayLabels, tripDurationSummary } from "./dayLabels.ts";
import type { DayDisplayLabel } from "./dayLabels.ts";
import { formatBranchLabel, previewDetour, previewRouteBranch } from "./detour.ts";
import type { BranchMode, DetourCandidate, RouteBranchInput, RouteBranchStop } from "./detour.ts";
import { computeBalances, computeSpendSummary, formatSettleUpText } from "./expenses.ts";
import {
  countGpxWaypoints,
  countIcsEvents,
  exportTripToGpx,
  exportTripToIcs,
  sanitizeExportFilename,
} from "./exportFormats.ts";
import { convertMinor, formatMoney } from "./fx.ts";
import { checkDraftClashes, timelineGaps } from "./gaps.ts";
import type { GapKind, TimelineGap } from "./gaps.ts";
import {
  findUnlocatedTripPlaces,
  geocodePlaceInCity,
  hasValidCoordinates,
  locateUnlocatedPlaces,
  resolveCityContextForDay,
  type CityContext,
  type GeoPoint,
} from "./geocode.ts";
import { formatAgentActorLabel } from "./identity.ts";
import { distanceKm } from "./mapsLinks.ts";
import {
  createTrip,
  dayDate,
  daySummary,
  formatCost,
  propose,
  tripBudget,
  validateTrip,
  warnings as tripWarnings,
} from "./model.ts";
import { computePassportStats } from "./passport.ts";
import {
  mergeSearchResults,
  photonAttributionUrl,
  searchLocalPlaces,
  searchPhoton,
} from "./photon.ts";
import type { PhotonBias, PhotonFetch } from "./photon.ts";
import { buildRouteBranchActions } from "./routeBranchApply.ts";
import {
  computeBookingRadar,
  generatePackingChecklist,
  generatePrepChecklist,
} from "./readiness.ts";
import type { BookingRadarItem } from "./readiness.ts";
import { runPreFlightRealityCheck } from "./realityCheck.ts";
import { buildRouteOptimizationProposal, optimizeDayRoute } from "./routeOptimizer.ts";
import { dayDaylight } from "./sunlight.ts";
import { createUndoGraph, listUndoTimeline } from "./undoTree.ts";
import type { UndoGraph, UndoNode } from "./undoTree.ts";
import type {
  Action,
  Batch,
  ChecklistCategory,
  ChecklistItem,
  Entry,
  Kind,
  Place,
  Trip,
  TripAttachment,
} from "./types.ts";
import type { Store } from "./store.ts";
import {
  ALLOWED_VAULT_MIME_TYPES,
  MAX_VAULT_FILES_PER_ENTRY,
  MAX_VAULT_FILE_BYTES,
  formatVaultBytes,
  inferVaultMimeType,
  saveVaultAttachment,
  type VaultAttachmentMeta,
  type VaultBackend,
} from "./vault.ts";

const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const DEFAULT_AGENT_NAME = "mcp-agent";
const AGENT_AUTHOR = "agent" as const;
const DEFAULT_ROUTE_STOP_NIGHTS = 1;
const BRANCH_NAME_SUFFIX_START = 2;
const DEFAULT_ENTRIES_LIMIT = 50;
const MAX_ENTRIES_LIMIT = 200;
const DEFAULT_PLACES_LIMIT = 100;
const MAX_PLACES_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 10;
const MAX_SEARCH_LIMIT = 20;
const PLACE_DEDUPE_DISTANCE_KM = 0.15;
const MAX_STAY_OPTIONS = 8;
const MAX_FLIGHT_OPTIONS = 8;
const MAX_SUGGESTED_PLACES = 12;
const MAX_PROPOSED_CHECKLIST_ITEMS = 50;
const AUTO_GEOCODE_TIMEOUT_MS = 2500;
const UNLOCATED_PLACES_NOTE =
  "Some proposed places still lack coordinates. Call waybook_locate_places or supply lat/lon so they appear on the map.";
const ALLOWED_VAULT_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_VAULT_MIME_TYPES);
const DATA_URL_BASE64_PATTERN = /^data:([^;,]+)?(?:;[^,]*)?;base64,([\s\S]*)$/i;
const BASE64_ENCODE_CHUNK_BYTES = 0x4000;
const WHITESPACE_PATTERN = /\s+/g;
const LOCAL_FILE_PATH_HTTP_ERROR =
  "Reading local filePath is only supported in local stdio waybook-mcp. Pass contentBase64 instead.";
const DESCRIBE_TOPICS = [
  "overview",
  "batch",
  "proposals",
  "branching",
  "readiness",
  "attachments",
  "exports",
  "sync",
] as const;
type DescribeTopic = (typeof DESCRIBE_TOPICS)[number];
const DESCRIBE_TOPIC_SET: ReadonlySet<string> = new Set<string>(DESCRIBE_TOPICS);
const REALITY_SEVERITY_VALUES = ["all", "problems"] as const;
const REALITY_SEVERITY_SET: ReadonlySet<string> = new Set<string>(REALITY_SEVERITY_VALUES);
const BATCH_ACTION_OP_VALUES = [
  "trip.edit",
  "day.add",
  "day.edit",
  "day.move",
  "day.delete",
  "entry.add",
  "entry.edit",
  "entry.move",
  "entry.delete",
  "place.add",
  "place.edit",
  "place.delete",
  "proposal.add",
  "proposal.dismiss",
  "checklist.add",
  "checklist.edit",
  "checklist.delete",
  "attachment.add",
  "attachment.delete",
] as const;
const PROPOSAL_ACTION_OP_VALUES = [
  "trip.edit",
  "day.add",
  "day.edit",
  "day.move",
  "day.delete",
  "entry.add",
  "entry.edit",
  "entry.move",
  "entry.delete",
  "place.add",
  "place.edit",
  "place.delete",
  "checklist.add",
  "checklist.edit",
  "checklist.delete",
  "attachment.add",
  "attachment.delete",
] as const;
const SUMMARY_READINESS_PREVIEW_LIMIT = 12;
const CHECKLIST_CATEGORY_VALUES = ["booking", "prep", "packing"] as const;
const CHECKLIST_CATEGORY_SET: ReadonlySet<string> = new Set<string>(CHECKLIST_CATEGORY_VALUES);
const CHECKLIST_ID_PREFIX: Readonly<Record<ChecklistCategory, string>> = {
  booking: "book",
  prep: "prep",
  packing: "pack",
};
const SUGGESTED_PLACE_KIND_VALUES = ["visit", "meal", "note"] as const;
const SUGGESTED_PLACE_KIND_SET: ReadonlySet<string> = new Set<string>(SUGGESTED_PLACE_KIND_VALUES);
const DIACRITIC_PATTERN = /[\u0300-\u036f]/g;
const ENTRY_KIND_VALUES: readonly Kind[] = ["note", "visit", "stay", "leg", "meal", "group"];
const ENTRY_KIND_SET: ReadonlySet<string> = new Set<string>(ENTRY_KIND_VALUES);
const TRANSPORT_MODE_VALUES = [
  "walk",
  "cycle",
  "drive",
  "train",
  "flight",
  "ferry",
  "bus",
  "other",
] as const;
const GAP_FILTER_ALL = "all";
const GAP_FILTER_GAPS = "gaps";
const GAP_FILTER_UNBOOKED = "unbooked";
const GAP_FILTER_VALUES = new Set<string>([GAP_FILTER_ALL, GAP_FILTER_GAPS, GAP_FILTER_UNBOOKED]);
const REAL_GAP_KINDS: ReadonlySet<GapKind> = new Set<GapKind>([
  "missing-stay",
  "missing-leg",
  "time-overlap",
  "booked-clash",
  "empty-day",
]);
const UNBOOKED_GAP_KINDS: ReadonlySet<GapKind> = new Set<GapKind>([
  "unbooked-stay",
  "unbooked-leg",
]);
const BRANCH_MODES: ReadonlySet<BranchMode> = new Set<BranchMode>([
  "replace-start",
  "splice",
  "replace-end",
]);

type GapFilter = "all" | "gaps" | "unbooked";

interface MutationAttribution {
  author: typeof AGENT_AUTHOR;
  authorLabel: string;
  nodeId: string;
  branch: string;
}

export interface WaybookToolMutation {
  toolName: string;
  tripId?: string;
  author: "agent";
  authorLabel: string;
  nodeId?: string;
  branch?: string;
  label?: string;
}

export interface SyncTripStatusSummary {
  tripId: string;
  relayUrl: string;
  state: string;
  confirmedSeq: number;
  pendingCount: number;
  isOwner?: boolean;
  devices?: Array<{ label: string; author: "user" | "agent"; lastSeenAt: string }>;
  error?: string;
}

export interface WaybookSyncApi {
  getStatus(tripId?: string): SyncTripStatusSummary[];
  joinTrip(input: { shareLink: string; relayUrl?: string }): Promise<SyncTripStatusSummary>;
  enableSync(input: {
    tripId: string;
    relayUrl?: string;
  }): Promise<SyncTripStatusSummary & { shareLink: string }>;
  disableSync(tripId: string): void | Promise<void>;
  stopSharingForEveryone?(tripId: string): Promise<void>;
  syncNow(tripId?: string): Promise<SyncTripStatusSummary[]>;
  syncBeforeRead?(tripId?: string): Promise<void>;
  flushAfterWrite?(tripId?: string): Promise<void>;
  onTripCreated?(trip: Trip): Promise<{ shareLink: string; ownerShareLink?: string } | undefined>;
  uploadAttachment?(tripId: string, attachmentId: string, bytes: Uint8Array): Promise<boolean>;
  downloadAttachment?(
    tripId: string,
    attachmentId: string,
  ): Promise<Uint8Array<ArrayBuffer> | null>;
  deleteAttachment?(tripId: string, attachmentId: string): Promise<boolean>;
}

export interface WaybookToolApi {
  store: Store;
  vault?: VaultBackend;
  readLocalFile?: (filePath: string) => Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> }>;
  dataDir?: string;
  defaultAgentName?: string;
  ownerName?: string;
  setIdentity?: (input: {
    ownerName?: string;
    agentName?: string;
  }) =>
    | Promise<{ ownerName?: string; agentName?: string; actorLabel: string }>
    | { ownerName?: string; agentName?: string; actorLabel: string };
  fetchImpl?: PhotonFetch;
  sync?: WaybookSyncApi;
  onMutation?: (event: WaybookToolMutation) => void;
}

export interface WaybookToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
  destructiveHint?: boolean;
  openWorldHint?: boolean;
  idempotentHint?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required string argument "${key}"`);
  }
  return value;
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Argument "${key}" must be a string`);
  }
  return value;
}

function requireRevision(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Argument "${key}" must be a non-negative integer`);
  }
  return value;
}

function optionalRecord(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  return asRecord(value, `Argument "${key}"`);
}

function requireNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Argument "${key}" must be a finite number`);
  }
  return value;
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Argument "${key}" must be a finite number`);
  }
  return value;
}

function optionalBoolean(record: Record<string, unknown>, key: string): boolean | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`Argument "${key}" must be a boolean`);
  }
  return value;
}

function optionalAgentName(
  record: Record<string, unknown>,
  fallback?: Record<string, unknown>,
  sessionDefault?: string,
  ownerName?: string,
): string {
  const raw =
    optionalString(record, "agentName") ??
    (fallback !== undefined ? optionalString(fallback, "agentName") : undefined);
  let base: string;
  if (raw !== undefined && raw.trim() !== "") {
    base = raw.trim();
  } else {
    const fallbackTrimmed = sessionDefault?.trim();
    base = fallbackTrimmed && fallbackTrimmed !== "" ? fallbackTrimmed : DEFAULT_AGENT_NAME;
  }
  return formatAgentActorLabel(base, ownerName);
}

function currentActorLabel(api: WaybookToolApi): string | undefined {
  const hasConfiguredIdentity =
    Boolean(api.ownerName?.trim()) || Boolean(api.defaultAgentName?.trim());
  if (!hasConfiguredIdentity) {
    return undefined;
  }
  return formatAgentActorLabel(api.defaultAgentName ?? DEFAULT_AGENT_NAME, api.ownerName);
}

function optionalNonNegativeInteger(
  record: Record<string, unknown>,
  key: string,
  defaultValue: number,
): number {
  const value = record[key];
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Argument "${key}" must be a non-negative integer`);
  }
  return value;
}

function optionalPositiveInteger(
  record: Record<string, unknown>,
  key: string,
  defaultValue: number,
  maxValue: number,
): number {
  const value = record[key];
  if (value === undefined || value === null) {
    return defaultValue;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Argument "${key}" must be a positive integer`);
  }
  return Math.min(value, maxValue);
}

function normalizeFold(value: string): string {
  return value.normalize("NFKD").replace(DIACRITIC_PATTERN, "").toLowerCase().trim();
}

function findMatchingPlace(
  places: readonly Place[],
  candidate: { name: string; lat?: number; lon?: number },
): Place | undefined {
  const foldedName = normalizeFold(candidate.name);
  const candidateHasCoords = hasValidCoordinates(candidate);
  for (const place of places) {
    if (foldedName !== "" && normalizeFold(place.name) === foldedName) {
      return place;
    }
    if (
      candidateHasCoords &&
      hasValidCoordinates(place) &&
      distanceKm(place, candidate) <= PLACE_DEDUPE_DISTANCE_KM
    ) {
      return place;
    }
  }
  return undefined;
}

interface AutoGeocodeState {
  trip: Trip;
  dayId: string | undefined;
  fetchImpl: PhotonFetch | undefined;
  cityAnchorCache: Map<string, GeoPoint | null>;
  dayContextLoaded: boolean;
  dayContext: CityContext;
  tripAnchor: GeoPoint | undefined;
}

function createAutoGeocodeState(
  trip: Trip,
  dayId: string | undefined,
  fetchImpl: PhotonFetch | undefined,
): AutoGeocodeState {
  const located =
    dayId === undefined ? trip.places.find((place) => hasValidCoordinates(place)) : undefined;
  return {
    trip,
    dayId,
    fetchImpl,
    cityAnchorCache: new Map<string, GeoPoint | null>(),
    dayContextLoaded: false,
    dayContext: {},
    tripAnchor: located !== undefined ? { lat: located.lat, lon: located.lon } : undefined,
  };
}

async function resolveMissingPlaceCoords(
  state: AutoGeocodeState,
  placesPool: Place[],
  existingPlaceIds: ReadonlySet<string>,
  actions: Action[],
  candidate: { name: string; address?: string; lat?: number; lon?: number },
): Promise<{ lat?: number; lon?: number; address?: string }> {
  let resolvedLat = candidate.lat;
  let resolvedLon = candidate.lon;
  let resolvedAddress = candidate.address;
  if (hasValidCoordinates({ lat: resolvedLat, lon: resolvedLon })) {
    return {
      ...(resolvedLat === undefined ? {} : { lat: resolvedLat }),
      ...(resolvedLon === undefined ? {} : { lon: resolvedLon }),
      ...(resolvedAddress === undefined ? {} : { address: resolvedAddress }),
    };
  }
  const existingMatch = findMatchingPlace(placesPool, {
    name: candidate.name,
    lat: resolvedLat,
    lon: resolvedLon,
  });
  if (existingMatch !== undefined && hasValidCoordinates(existingMatch)) {
    return {
      ...(resolvedLat === undefined ? {} : { lat: resolvedLat }),
      ...(resolvedLon === undefined ? {} : { lon: resolvedLon }),
      ...(resolvedAddress === undefined ? {} : { address: resolvedAddress }),
    };
  }

  let cityName: string | undefined;
  let anchor: GeoPoint | undefined;
  if (state.dayId !== undefined) {
    if (!state.dayContextLoaded) {
      state.dayContextLoaded = true;
      state.dayContext = await resolveCityContextForDay(state.trip, state.dayId, {
        fetchImpl: state.fetchImpl,
        cityAnchorCache: state.cityAnchorCache,
        timeoutMs: AUTO_GEOCODE_TIMEOUT_MS,
      });
    }
    cityName = state.dayContext.cityName;
    anchor = state.dayContext.anchor;
  } else {
    const queryAddress = resolvedAddress ?? existingMatch?.address;
    const hasAddress = queryAddress !== undefined && queryAddress.trim() !== "";
    if (!hasAddress && state.tripAnchor === undefined) {
      return resolvedAddress === undefined ? {} : { address: resolvedAddress };
    }
    anchor = state.tripAnchor;
  }

  const geocoded = await geocodePlaceInCity({
    name: candidate.name,
    address: resolvedAddress ?? existingMatch?.address,
    cityName,
    anchor,
    fetchImpl: state.fetchImpl,
    timeoutMs: AUTO_GEOCODE_TIMEOUT_MS,
  });
  if (geocoded === null) {
    return resolvedAddress === undefined ? {} : { address: resolvedAddress };
  }

  resolvedLat = geocoded.lat;
  resolvedLon = geocoded.lon;
  if (
    (resolvedAddress === undefined || resolvedAddress.trim() === "") &&
    geocoded.address !== undefined
  ) {
    resolvedAddress = geocoded.address;
  }
  if (existingMatch !== undefined && !hasValidCoordinates(existingMatch)) {
    existingMatch.lat = geocoded.lat;
    existingMatch.lon = geocoded.lon;
    const editFields: { lat: number; lon: number; address?: string } = {
      lat: geocoded.lat,
      lon: geocoded.lon,
    };
    if (
      (existingMatch.address === undefined || existingMatch.address.trim() === "") &&
      resolvedAddress !== undefined &&
      resolvedAddress.trim() !== ""
    ) {
      existingMatch.address = resolvedAddress.trim();
      editFields.address = resolvedAddress.trim();
    }
    if (existingPlaceIds.has(existingMatch.id)) {
      actions.push({ op: "place.edit", id: existingMatch.id, fields: editFields });
    } else {
      const priorAdd = actions.find(
        (action) => action.op === "place.add" && action.place.id === existingMatch.id,
      );
      if (priorAdd !== undefined && priorAdd.op === "place.add") {
        priorAdd.place.lat = geocoded.lat;
        priorAdd.place.lon = geocoded.lon;
        if (editFields.address !== undefined) {
          priorAdd.place.address = editFields.address;
        }
      }
    }
  }
  return {
    lat: resolvedLat,
    lon: resolvedLon,
    ...(resolvedAddress === undefined ? {} : { address: resolvedAddress }),
  };
}

function recordIfUnlocated(
  placesPool: readonly Place[],
  placeId: string,
  seen: Set<string>,
  target: Array<{ id: string; name: string }>,
): void {
  if (seen.has(placeId)) {
    return;
  }
  const place = placesPool.find((item) => item.id === placeId);
  if (place !== undefined && !hasValidCoordinates(place)) {
    seen.add(place.id);
    target.push({ id: place.id, name: place.name });
  }
}

function resolvePlaceForAction(
  placesPool: Place[],
  actions: Action[],
  candidate: { name: string; address?: string; lat?: number; lon?: number },
  alternateNames: readonly string[] = [],
): { placeId: string; reused: boolean } {
  let matched = findMatchingPlace(placesPool, candidate);
  if (matched === undefined) {
    for (const altName of alternateNames) {
      matched = findMatchingPlace(placesPool, {
        name: altName,
        ...(candidate.lat === undefined ? {} : { lat: candidate.lat }),
        ...(candidate.lon === undefined ? {} : { lon: candidate.lon }),
      });
      if (matched !== undefined) {
        break;
      }
    }
  }
  if (matched !== undefined) {
    return { placeId: matched.id, reused: true };
  }
  const place: Place = {
    id: globalThis.crypto.randomUUID(),
    name: candidate.name.trim(),
  };
  if (candidate.address !== undefined && candidate.address.trim() !== "") {
    place.address = candidate.address.trim();
  }
  if (candidate.lat !== undefined) {
    place.lat = candidate.lat;
  }
  if (candidate.lon !== undefined) {
    place.lon = candidate.lon;
  }
  placesPool.push(place);
  actions.push({ op: "place.add", place });
  return { placeId: place.id, reused: false };
}

function assertExistingGroupOnDay(trip: Trip, groupId: string, dayId: string): void {
  const existing = trip.entries.find((entry) => entry.id === groupId);
  if (existing === undefined) {
    throw new Error(`Unknown group "${groupId}" in trip "${trip.id}"`);
  }
  if (existing.kind !== "group") {
    throw new Error(`Entry "${groupId}" is not a choice group (kind is "${existing.kind}")`);
  }
  if ((existing.dayId ?? undefined) !== dayId) {
    throw new Error(`Group "${groupId}" belongs to a different day than "${dayId}"`);
  }
}

function optionalInteger(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new Error(`Argument "${key}" must be an integer`);
  }
  return value;
}

function requireArray(
  record: Record<string, unknown>,
  key: string,
  minItems: number,
  maxItems: number,
): unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) {
    throw new Error(`Argument "${key}" must be an array`);
  }
  if (value.length < minItems || value.length > maxItems) {
    throw new Error(`Argument "${key}" must contain between ${minItems} and ${maxItems} items`);
  }
  return value;
}

function formatAirportPlaceName(name: string, code?: string): string {
  const trimmedName = name.trim();
  const trimmedCode = code?.trim().toUpperCase();
  if (!trimmedCode) {
    return trimmedName;
  }
  const foldedName = normalizeFold(trimmedName);
  const foldedCode = normalizeFold(trimmedCode);
  if (foldedName === foldedCode || foldedName.includes(`(${foldedCode})`)) {
    return trimmedName;
  }
  return `${trimmedName} (${trimmedCode})`;
}

function formatStopsLabel(stops: number | undefined): string | undefined {
  if (stops === undefined) {
    return undefined;
  }
  if (stops === 0) {
    return "Direct";
  }
  if (stops === 1) {
    return "1 stop";
  }
  return `${stops} stops`;
}

function buildFlightTitle(option: {
  airline?: string;
  flightNumber?: string;
  fromName: string;
  fromCode?: string;
  toName: string;
  toCode?: string;
  stops?: number;
}): string {
  const fromLabel = option.fromCode?.trim().toUpperCase() || option.fromName.trim();
  const toLabel = option.toCode?.trim().toUpperCase() || option.toName.trim();
  const route = `${fromLabel} → ${toLabel}`;
  const airline = option.airline?.trim();
  const flightNumber = option.flightNumber?.trim();
  if (airline && flightNumber) {
    return `${airline} ${flightNumber} · ${route}`;
  }
  if (flightNumber) {
    return `${flightNumber} · ${route}`;
  }
  if (airline) {
    return `${airline} · ${route}`;
  }
  const stopsLabel = formatStopsLabel(option.stops);
  if (stopsLabel !== undefined) {
    return `${stopsLabel} · ${route}`;
  }
  return route;
}

function enrichGapContext(
  trip: Trip,
  gap: TimelineGap,
): TimelineGap & {
  context?: Record<string, unknown>;
} {
  if (gap.kind === "missing-stay" && gap.dayId !== undefined) {
    const day = trip.days.find((candidate) => candidate.id === gap.dayId);
    const date = dayDate(trip, gap.dayId);
    const context: Record<string, unknown> = {
      dayId: gap.dayId,
      dayTitle: day?.title ?? "",
    };
    if (date !== "") {
      context.date = date;
    }
    return { ...gap, context };
  }
  if (gap.kind === "missing-leg") {
    const context: Record<string, unknown> = {};
    if (gap.dayId !== undefined) {
      context.dayId = gap.dayId;
      const date = dayDate(trip, gap.dayId);
      if (date !== "") {
        context.date = date;
      }
    }
    if (gap.fromLabel !== undefined) {
      context.fromPlace = gap.fromLabel;
    }
    if (gap.toLabel !== undefined) {
      context.toPlace = gap.toLabel;
    }
    return { ...gap, context };
  }
  return gap;
}

function placesReferencedBy(trip: Trip, entries: readonly Entry[]) {
  const referenced = new Set<string>();
  for (const entry of entries) {
    if (entry.placeId !== undefined) {
      referenced.add(entry.placeId);
    }
    if (entry.toPlaceId !== undefined) {
      referenced.add(entry.toPlaceId);
    }
  }
  return trip.places.filter((place) => referenced.has(place.id));
}

function compactEntryOutline(entry: Entry): Record<string, unknown> {
  const outline: Record<string, unknown> = {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
  };
  if (entry.time !== undefined) {
    outline.time = entry.time;
  }
  if (entry.softTime !== undefined) {
    outline.softTime = entry.softTime;
  }
  if (entry.booked === true) {
    outline.booked = true;
  }
  if (entry.isIdea === true) {
    outline.isIdea = true;
  }
  return outline;
}

function requireSyncApi(api: WaybookToolApi): WaybookSyncApi {
  if (api.sync === undefined) {
    throw new Error(
      "Sync is not configured in this Waybook runtime. Run via the local MCP server (server/mcp.ts) to use sync tools.",
    );
  }
  return api.sync;
}

async function bestEffortFlushSync(
  api: WaybookToolApi,
  tripId: string,
): Promise<string | undefined> {
  if (!api.sync?.flushAfterWrite) {
    return undefined;
  }
  try {
    await api.sync.flushAfterWrite(tripId);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

async function bestEffortSyncBeforeRead(api: WaybookToolApi, tripId: string): Promise<void> {
  if (!api.sync?.syncBeforeRead) {
    return;
  }
  try {
    await api.sync.syncBeforeRead(tripId);
  } catch {
    // Offline reads fall back to the local snapshot without failing.
  }
}

async function persistAgentRootGraph(
  api: WaybookToolApi,
  trip: Trip,
  agentName: string,
): Promise<UndoGraph> {
  const graph = createUndoGraph(trip, AGENT_AUTHOR);
  const rootNode = graph.nodes[graph.headId];
  if (rootNode !== undefined) {
    rootNode.author = AGENT_AUTHOR;
    rootNode.authorLabel = agentName;
  }
  if (api.store.putGraph) {
    await api.store.putGraph(trip.id, graph);
  }
  return graph;
}

function optionalLabel(
  record: Record<string, unknown>,
  fallback?: Record<string, unknown>,
): string | undefined {
  const raw =
    optionalString(record, "label") ??
    (fallback !== undefined ? optionalString(fallback, "label") : undefined);
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

// Creates an agent whose history nodes default to agent attribution for the caller's label.
function agentFor(api: WaybookToolApi, args: unknown): Agent {
  const record = isRecord(args) ? args : {};
  const source = isRecord(record.batch) ? record.batch : record;
  const authorLabel = optionalAgentName(record, source, api.defaultAgentName, api.ownerName);
  return createAgent(api.store, {
    defaultAuthor: AGENT_AUTHOR,
    defaultAuthorLabel: authorLabel,
  });
}

function mutationMeta(authorLabel: string, label?: string): MutationMeta {
  const meta: MutationMeta = {
    author: AGENT_AUTHOR,
    authorLabel,
  };
  if (label !== undefined) {
    meta.label = label;
  }
  return meta;
}

interface MutationNotice {
  toolName: string;
  tripId?: string;
  authorLabel: string;
  nodeId?: string;
  branch?: string;
  label?: string;
}

// Reports a successful mutating tool call without letting a failing UI
// listener break the completed store mutation or its result.
function notifyMutation(api: WaybookToolApi, notice: MutationNotice): void {
  if (api.onMutation === undefined) {
    return;
  }
  const event: WaybookToolMutation = {
    toolName: notice.toolName,
    author: AGENT_AUTHOR,
    authorLabel: notice.authorLabel,
  };
  if (notice.tripId !== undefined) {
    event.tripId = notice.tripId;
  }
  if (notice.nodeId !== undefined) {
    event.nodeId = notice.nodeId;
  }
  if (notice.branch !== undefined) {
    event.branch = notice.branch;
  }
  if (notice.label !== undefined) {
    event.label = notice.label;
  }
  try {
    api.onMutation(event);
  } catch (error) {
    console.error("Waybook tool mutation listener failed", error);
  }
}

// Finds the branch whose tip is the current head, preferring the latest branch entry.
function activeBranchForGraph(graph: UndoGraph): string {
  let matched: string | undefined;
  for (const [branch, headId] of Object.entries(graph.branches)) {
    if (headId === graph.headId) {
      matched = branch;
    }
  }
  if (matched !== undefined) {
    return matched;
  }
  const headNode = graph.nodes[graph.headId];
  if (headNode !== undefined) {
    return headNode.branch;
  }
  return graph.mainBranch;
}

function attributionForGraph(graph: UndoGraph, authorLabel: string): MutationAttribution {
  const headNode = graph.nodes[graph.headId];
  if (headNode === undefined) {
    throw new Error(`Undo graph head "${graph.headId}" is missing`);
  }
  return {
    author: AGENT_AUTHOR,
    authorLabel,
    nodeId: headNode.id,
    branch: activeBranchForGraph(graph),
  };
}

async function attributionAfterMutation(
  agent: Agent,
  tripId: string,
  authorLabel: string,
): Promise<MutationAttribution> {
  const graph = await agent.getHistoryGraph(tripId);
  return attributionForGraph(graph, authorLabel);
}

function parseGapFilter(record: Record<string, unknown>): GapFilter {
  const raw = optionalString(record, "filter");
  if (raw === undefined) {
    return GAP_FILTER_ALL;
  }
  if (!GAP_FILTER_VALUES.has(raw)) {
    throw new Error('Argument "filter" must be one of "all", "gaps" or "unbooked"');
  }
  return raw as GapFilter;
}

function isUnbookedGap(gap: TimelineGap): boolean {
  return UNBOOKED_GAP_KINDS.has(gap.kind);
}

function isRealGap(gap: TimelineGap): boolean {
  return REAL_GAP_KINDS.has(gap.kind);
}

function gapMatchesFilter(gap: TimelineGap, filter: GapFilter): boolean {
  if (filter === GAP_FILTER_ALL) {
    return true;
  }
  if (filter === GAP_FILTER_UNBOOKED) {
    return isUnbookedGap(gap);
  }
  return isRealGap(gap);
}

function warnGapCount(gaps: readonly TimelineGap[]): number {
  let count = 0;
  for (const gap of gaps) {
    if (gap.severity === "warn") {
      count += 1;
    }
  }
  return count;
}

function unbookedGapCount(gaps: readonly TimelineGap[]): number {
  let count = 0;
  for (const gap of gaps) {
    if (isUnbookedGap(gap)) {
      count += 1;
    }
  }
  return count;
}

function dayLabelList(trip: Trip): DayDisplayLabel[] {
  const labels = computeDayLabels(trip);
  const result: DayDisplayLabel[] = [];
  for (const day of trip.days) {
    const label = labels.get(day.id);
    if (label !== undefined) {
      result.push(label);
    }
  }
  return result;
}

async function graphIfExists(api: WaybookToolApi, tripId: string): Promise<UndoGraph | null> {
  if (!api.store.getGraph) {
    return null;
  }
  const graph = await api.store.getGraph(tripId);
  return graph ?? null;
}

function parseBranchMode(record: Record<string, unknown>): BranchMode {
  const raw = requireString(record, "mode");
  if (!BRANCH_MODES.has(raw as BranchMode)) {
    throw new Error('Argument "mode" must be one of "replace-start", "splice" or "replace-end"');
  }
  return raw as BranchMode;
}

function parseRouteBranchInput(record: Record<string, unknown>): RouteBranchInput {
  const mode = parseBranchMode(record);
  const rawStops = record.stops;
  if (!Array.isArray(rawStops)) {
    throw new Error('Argument "stops" must be an array');
  }
  const stops: RouteBranchStop[] = [];
  for (let index = 0; index < rawStops.length; index += 1) {
    const stopRecord = asRecord(rawStops[index], `Argument "stops[${index}]"`);
    const name = requireString(stopRecord, "name");
    const lat = requireNumber(stopRecord, "lat");
    const lon = requireNumber(stopRecord, "lon");
    const nights = optionalNumber(stopRecord, "nights") ?? DEFAULT_ROUTE_STOP_NIGHTS;
    stops.push({ name, lat, lon, nights });
  }
  const input: RouteBranchInput = { mode, stops };
  const fromDayId = optionalString(record, "fromDayId");
  if (fromDayId !== undefined) {
    input.fromDayId = fromDayId;
  }
  const rejoinDayId = optionalString(record, "rejoinDayId");
  if (rejoinDayId !== undefined) {
    input.rejoinDayId = rejoinDayId;
  }
  return input;
}

function parseDetourCandidate(record: Record<string, unknown>): DetourCandidate {
  const name = requireString(record, "name");
  const lat = requireNumber(record, "lat");
  const lon = requireNumber(record, "lon");
  const nights = optionalNumber(record, "nights");
  const candidate: DetourCandidate = { name, lat, lon };
  if (nights !== undefined) {
    candidate.nights = nights;
  }
  return candidate;
}

function assertCurrentRevision(trip: Trip, revision: number): void {
  if (trip.revision !== revision) {
    throw new Error(
      `Stale revision: expected ${revision}, trip is at ${trip.revision}. Read the trip again.`,
    );
  }
}

function uniqueBranchName(graph: UndoGraph, baseName: string): string {
  let branchName = baseName;
  let suffix = BRANCH_NAME_SUFFIX_START;
  while (Object.hasOwn(graph.branches, branchName)) {
    branchName = `${baseName} ${suffix}`;
    suffix += 1;
  }
  return branchName;
}

function stripUndoSnapshot(node: UndoNode, includeSnapshots: boolean): Record<string, unknown> {
  const { snapshot, ...rest } = node;
  if (includeSnapshots) {
    return { ...rest, snapshot };
  }
  return rest;
}

function parseBatchArguments(args: unknown): Batch {
  const record = asRecord(args, "Tool arguments");
  const source = isRecord(record.batch) ? record.batch : record;
  const tripId = requireString(source, "tripId");
  const revision = requireRevision(source, "revision");
  const actions = source.actions;
  if (!Array.isArray(actions)) {
    throw new Error('Argument "actions" must be an array');
  }
  return {
    tripId,
    revision,
    actions: actions as Action[],
  };
}

function summarizeTrip(trip: Trip): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: trip.id,
    revision: trip.revision,
    title: trip.title,
    currency: trip.currency,
    dayCount: trip.days.length,
    entryCount: trip.entries.length,
    placeCount: trip.places.length,
  };
  if (trip.startDate !== undefined) {
    summary.startDate = trip.startDate;
  }
  if (trip.window !== undefined) {
    summary.window = trip.window;
  }
  return summary;
}

function parseProposalSources(
  record: Record<string, unknown>,
): Array<{ label: string; url: string }> | undefined {
  const raw = record.sources;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (!Array.isArray(raw)) {
    throw new Error('Argument "sources" must be an array of { label, url } objects');
  }
  if (raw.length === 0) {
    return undefined;
  }
  return raw.map((item, index) => {
    const sourceRecord = asRecord(item, `Argument "sources[${index}]"`);
    return {
      label: requireString(sourceRecord, "label"),
      url: requireString(sourceRecord, "url"),
    };
  });
}

const ENTRY_FIELDS_PROPERTIES = {
  kind: { type: "string", enum: ENTRY_KIND_VALUES },
  title: { type: "string" },
  note: { type: "string" },
  placeId: { type: "string" },
  toPlaceId: { type: "string" },
  mode: { type: "string", enum: [...TRANSPORT_MODE_VALUES, ""] },
  date: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
  time: { type: "string", description: "HH:mm, or empty string to clear" },
  softTime: { type: "string" },
  zone: { type: "string" },
  endDate: { type: "string" },
  endTime: { type: "string" },
  endZone: { type: "string" },
  number: { type: "string" },
  booked: { type: "boolean" },
  done: { type: "boolean" },
  isIdea: { type: "boolean" },
  costMinor: { type: "integer" },
  costCurrency: { type: "string" },
  fxRateFixed: { type: ["number", "null"] },
  durationMin: { type: "integer" },
  activeOptionId: { type: "string" },
  source: { type: "string" },
  bookBy: { type: "string", description: "YYYY-MM-DD booking deadline, or empty string to clear" },
  cancelBy: {
    type: "string",
    description: "YYYY-MM-DD free-cancellation deadline, or empty string to clear",
  },
};

const BATCH_ACTION_ITEM_SCHEMA = {
  type: "object",
  description:
    'Action with `op` plus op-specific fields. Call waybook_describe({ topic: "batch" }) or read MCP resource waybook://schema/batch-actions for per-op field specs and examples; strict validation runs server-side.',
  properties: {
    op: {
      type: "string",
      enum: BATCH_ACTION_OP_VALUES,
      description: "Batch action operation.",
    },
  },
  required: ["op"],
  additionalProperties: true,
};

const PROPOSAL_ACTION_ITEM_SCHEMA = {
  type: "object",
  description:
    'Non-proposal action with `op` plus op-specific fields (proposal.add/dismiss forbidden). Call waybook_describe({ topic: "batch" }) or read waybook://schema/batch-actions for full field specs and examples.',
  properties: {
    op: {
      type: "string",
      enum: PROPOSAL_ACTION_OP_VALUES,
      description: "Proposal action operation.",
    },
  },
  required: ["op"],
  additionalProperties: true,
};

const ROUTE_BRANCH_STOPS_SCHEMA = {
  type: "array",
  description: "Ordered replacement stops along the new route segment.",
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: "City or stop name." },
      lat: { type: "number", description: "Stop latitude (from waybook_search_places)." },
      lon: { type: "number", description: "Stop longitude (from waybook_search_places)." },
      nights: {
        type: "number",
        description: "Nights to stay at this stop (defaults to 1).",
      },
    },
    required: ["name", "lat", "lon"],
  },
};

const TOOLS: WaybookToolDefinition[] = [
  {
    name: "waybook_describe",
    description:
      "Return MCP-native Waybook workflow guides and schemas. Pass topic='batch' for full per-op action specs and a sample batch.",
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          enum: DESCRIBE_TOPICS,
          description:
            "Guide topic: overview (default), batch, proposals, branching, readiness, exports, or sync.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_list_trips",
    description:
      "List summaries of all local Waybook trips (ID and revision). Call waybook_describe for workflow guides and batch schemas.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_trip",
    description:
      "Read the full trip document for a trip ID. Prefer waybook_query_summary, waybook_get_day, waybook_get_entries, or waybook_list_places for smaller token usage.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to read." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_day",
    description:
      "Read one day from a trip along with its label, summary, entries and referenced places.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to read." },
        dayId: { type: "string", description: "Day ID to read." },
      },
      required: ["tripId", "dayId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_entries",
    description:
      "Query a filtered slice of entries from a trip (by dayId, kind, or unscheduled) with pagination.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to read." },
        dayId: { type: "string", description: "Optional day ID filter." },
        kind: {
          type: "string",
          enum: ENTRY_KIND_VALUES,
          description: "Optional entry kind filter.",
        },
        unscheduled: {
          type: "boolean",
          description:
            "When true, return only notebook entries without a dayId; when false, return only entries assigned to a day.",
        },
        limit: {
          type: "integer",
          description: "Maximum entries to return (default 50, max 200).",
        },
        offset: {
          type: "integer",
          description: "Pagination offset (default 0).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_list_places",
    description: "List saved places in a trip, optionally filtered by name, address or ID.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to read." },
        query: {
          type: "string",
          description: "Optional text filter on place name, address or ID.",
        },
        limit: {
          type: "integer",
          description: "Maximum places to return (default 100, max 500).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_search_places",
    description:
      "Search for real-world place coordinates (lat/lon) using saved trip places and Photon geocoding. Use before detour or route-branch previews; recommend limit >= 3 to disambiguate matching places.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Place name or address query." },
        tripId: {
          type: "string",
          description:
            "Optional trip ID to search saved places first and deduplicate nearby remote results.",
        },
        biasLat: {
          type: "number",
          description: "Optional latitude bias for Photon results.",
        },
        biasLon: {
          type: "number",
          description: "Optional longitude bias for Photon results.",
        },
        biasZoom: {
          type: "number",
          description: "Optional zoom bias (1-18) for Photon results.",
        },
        includeRemote: {
          type: "boolean",
          description: "Set false to search local saved places only.",
        },
        limit: {
          type: "integer",
          description: "Maximum results to return (default 10, max 20).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_create_trip",
    description:
      "Create a new blank local trip with optional title, currency, startDate and window. Call waybook_describe for workflow guides and batch schemas.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Trip title." },
        currency: {
          type: "string",
          description: "Three-letter uppercase ISO currency code, e.g. JPY.",
        },
        startDate: {
          type: "string",
          description: "Optional ISO YYYY-MM-DD trip start date.",
        },
        window: {
          type: "string",
          description: "Flexible trip window label.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_duplicate_trip",
    description: "Duplicate an existing trip into a new trip with fresh IDs.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Source trip ID to duplicate." },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description:
            "Include the full duplicated trip document in the response (default: false).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_remove_trip",
    description:
      "Permanently delete a trip at the expected revision, along with its undo history and graph.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to remove." },
        revision: {
          type: "number",
          description: "Current trip revision to confirm deletion.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_resolve",
    description:
      "Fuzzy-search days, places and entries in a trip by name, note, date, kind or ID. Exact/substring matches are ranked first; subsequence fallback is capped at 15 per category.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to search." },
        query: {
          type: "string",
          description: "Fuzzy search text such as a place name or day title.",
        },
      },
      required: ["tripId", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_locate_places",
    description:
      "Batch-geocode unlocated trip places (optional dayId/placeIds filter) via city-aware Photon search in one revision-checked batch.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        dayId: { type: "string" },
        placeIds: { type: "array", items: { type: "string" } },
        agentName: { type: "string" },
        includeTrip: { type: "boolean" },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    destructiveHint: false,
    consequentialHint: false,
    openWorldHint: true,
  },
  {
    name: "waybook_query_summary",
    description:
      "Summarize budget, duration, day labels (with Transit flags), compact per-day outlines/daylight, readiness, gaps, unlocatedPlaceCount, history, FX rates and warnings.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to summarize." },
        displayCurrency: {
          type: "string",
          description: "Optional three-letter currency code for converted totals.",
        },
        fxRates: {
          type: "object",
          description:
            "Optional map of source currency code to units of displayCurrency per one source currency unit.",
          additionalProperties: { type: "number" },
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_batch",
    description:
      "Validate a batch and return plain-language describeChanges output without writing anything.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        actions: {
          type: "array",
          items: BATCH_ACTION_ITEM_SCHEMA,
        },
      },
      required: ["tripId", "revision", "actions"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_apply_batch",
    description:
      "Atomically apply a revision-checked batch (supports checklist, bookBy/cancelBy, place hours/closedDays/officialUrl/verifiedAt, fieldCard). Omits full trip unless includeTrip is true.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        actions: {
          type: "array",
          items: BATCH_ACTION_ITEM_SCHEMA,
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        label: {
          type: "string",
          description: "Optional human-readable history label for this batch.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include updated trip (default: false).",
        },
      },
      required: ["tripId", "revision", "actions"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_propose_batch",
    description:
      "Save validated edits (checklist, bookBy/cancelBy, place hours/closedDays/verifiedAt, fieldCard) as a reviewable suggestion card without mutating the itinerary.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        title: {
          type: "string",
          description: "Short human-readable summary shown on the suggestion card.",
        },
        rationale: {
          type: "string",
          description: "Optional explanation of why this suggestion improves the trip.",
        },
        targetDayId: {
          type: "string",
          description: "Optional day ID where this suggestion should appear inline.",
        },
        verifiedAt: {
          type: "string",
          description: "Optional ISO YYYY-MM-DD date when facts in this proposal were verified.",
        },
        sources: {
          type: "array",
          description: "Optional source citations backing this proposal.",
          items: {
            type: "object",
            properties: {
              label: { type: "string", description: "Short source title." },
              url: { type: "string", description: "http(s) URL for the source." },
            },
            required: ["label", "url"],
            additionalProperties: false,
          },
        },
        actions: {
          type: "array",
          items: PROPOSAL_ACTION_ITEM_SCHEMA,
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "title", "actions"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_propose_stay_options",
    description:
      "Propose 1-8 stay options as a suggestion card (Choice Group when 2+ or appended via existingGroupId; recommended sets activeOptionId on new groups). Reuses places and auto-geocodes missing lat/lon.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        dayId: { type: "string", description: "Target day ID for the stay." },
        title: {
          type: "string",
          description: "Optional suggestion/group title (defaults to Stay options · <dayTitle>).",
        },
        rationale: { type: "string" },
        checkIn: {
          type: "string",
          description: "YYYY-MM-DD check-in date (defaults to the day's date if dated).",
        },
        checkOut: { type: "string", description: "YYYY-MM-DD check-out date." },
        existingGroupId: {
          type: "string",
          description: "Optional existing Choice Group entry ID on dayId to append options into.",
        },
        options: {
          type: "array",
          minItems: 1,
          maxItems: MAX_STAY_OPTIONS,
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              lat: { type: "number" },
              lon: { type: "number" },
              address: { type: "string" },
              costMinor: { type: "integer" },
              costCurrency: { type: "string" },
              bookingUrl: { type: "string" },
              note: { type: "string" },
              recommended: { type: "boolean" },
              booked: { type: "boolean" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "dayId", "options"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_propose_flight_options",
    description:
      'Propose 1-8 flight options as a suggestion card (Choice Group when 2+ or existingGroupId). Reuses airport places. Put arrival/return flights on "Transit · <Origin> → <Dest>" days.',
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        dayId: { type: "string", description: "Target day ID for the flight." },
        title: {
          type: "string",
          description: "Optional suggestion/group title (defaults to Flight options · <dayTitle>).",
        },
        rationale: { type: "string" },
        existingGroupId: {
          type: "string",
          description: "Optional existing Choice Group entry ID on dayId to append options into.",
        },
        options: {
          type: "array",
          minItems: 1,
          maxItems: MAX_FLIGHT_OPTIONS,
          items: {
            type: "object",
            properties: {
              airline: { type: "string" },
              flightNumber: { type: "string" },
              fromName: { type: "string" },
              fromCode: { type: "string" },
              fromLat: { type: "number" },
              fromLon: { type: "number" },
              toName: { type: "string" },
              toCode: { type: "string" },
              toLat: { type: "number" },
              toLon: { type: "number" },
              date: { type: "string", description: "YYYY-MM-DD" },
              departTime: { type: "string", description: "HH:mm" },
              departZone: { type: "string" },
              arriveDate: { type: "string", description: "YYYY-MM-DD" },
              arriveTime: { type: "string", description: "HH:mm" },
              arriveZone: { type: "string" },
              durationMin: { type: "integer" },
              stops: { type: "integer" },
              costMinor: { type: "integer" },
              costCurrency: { type: "string" },
              bookingUrl: { type: "string" },
              note: { type: "string" },
              recommended: { type: "boolean" },
              booked: { type: "boolean" },
            },
            required: ["fromName", "toName"],
            additionalProperties: false,
          },
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "dayId", "options"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_propose_places",
    description:
      "Propose 1-12 restaurants, sights or notes as a suggestion card; dedupes places and auto-geocodes missing lat/lon.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        dayId: {
          type: "string",
          description: "Optional target day ID. Omit to propose into Loose thoughts.",
        },
        title: { type: "string" },
        rationale: { type: "string" },
        asIdeas: {
          type: "boolean",
          description: "Default true when dayId is omitted or an item has no time.",
        },
        places: {
          type: "array",
          minItems: 1,
          maxItems: MAX_SUGGESTED_PLACES,
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              lat: { type: "number" },
              lon: { type: "number" },
              address: { type: "string" },
              kind: { type: "string", enum: SUGGESTED_PLACE_KIND_VALUES },
              time: { type: "string", description: "HH:mm" },
              durationMin: { type: "integer" },
              costMinor: { type: "integer" },
              costCurrency: { type: "string" },
              bookingUrl: { type: "string" },
              note: { type: "string" },
            },
            required: ["name"],
            additionalProperties: false,
          },
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "places"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_list_proposals",
    description:
      "List active inline suggestion cards on a trip along with computed change summaries against the current revision.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to inspect." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_dismiss_proposal",
    description: "Dismiss a pending suggestion card from a trip by proposal ID.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        proposalId: { type: "string", description: "ID of the proposal to dismiss." },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "proposalId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_undo",
    description: "Revert the last applied batch for a trip at the given current revision.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to undo." },
        revision: {
          type: "number",
          description: "Current trip revision to undo from.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full restored trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_expenses",
    description:
      "Get actual vs. planned spend summary, per-traveler balances, and simplified minimum debt transfers (settle-up) for a trip.",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to compute spend and balances for." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_passport",
    description:
      "Get Waybook Passport trip stats: countries, cities, total route km, transport mode counts, booked percentage, and actual vs. planned spend.",
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to compute passport stats for." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_export_trip",
    description: "Export a trip as a versioned Waybook backup JSON string for round-trip import.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to export." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_export_ics",
    description:
      "Export a trip's scheduled, dated stops as an RFC 5545 calendar (.ics) string with event count and filename.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to export as .ics calendar." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_export_gpx",
    description:
      "Export a trip's mapped stops and daily routes as a GPX 1.1 (.gpx) XML string with waypoint count and filename.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to export as .gpx route." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_country_guide",
    description:
      "Return offline emergency numbers, plugs, tap water safety, tipping, transit notes, and essential phrases for a trip's detected countries or a specific country lookup.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: {
          type: "string",
          description: "Optional trip ID to detect route countries in itinerary order.",
        },
        country: {
          type: "string",
          description: "Optional ISO alpha-2 code or country name (e.g. 'FR', 'Japan').",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_optimize_day_route",
    description:
      "Optimize the order of flexible mapped stops on a day around timed, booked, stay, and transit anchors using Held-Karp exact DP (with 2-opt fallback). By default creates a reviewable TripProposal.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID containing the day." },
        dayId: { type: "string", description: "Scheduled day ID to optimize." },
        propose: {
          type: "boolean",
          description: "When true (default), append a reviewable TripProposal when savings exist.",
        },
        revision: {
          type: "number",
          description: "Optional expected trip revision for optimistic concurrency when proposing.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["tripId", "dayId"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_get_readiness",
    description:
      "Return booking radar, checklist + summary, unadded suggestedPrepItems/suggestedPackingItems, fieldCard, and daylight windows for dated days.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to inspect." },
        todayIso: {
          type: "string",
          description: "Optional YYYY-MM-DD reference date (defaults to UTC today).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
    readOnlyHint: true,
  },
  {
    name: "waybook_propose_checklist",
    description:
      "Propose 1-50 deduped booking/prep/packing checklist items as a suggestion card. Use apply_batch/propose_batch to edit or delete existing items or set deadlines/place fields/fieldCard.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        title: { type: "string" },
        rationale: { type: "string" },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        items: {
          type: "array",
          minItems: 1,
          maxItems: MAX_PROPOSED_CHECKLIST_ITEMS,
          items: {
            type: "object",
            properties: {
              text: { type: "string" },
              category: { type: "string", enum: CHECKLIST_CATEGORY_VALUES },
              dueDate: { type: "string", description: "Optional YYYY-MM-DD due date." },
              entryId: { type: "string", description: "Optional linked entry ID." },
              url: { type: "string", description: "Optional official booking/info URL." },
              quantity: { type: "integer", minimum: 1 },
              note: { type: "string" },
            },
            required: ["text", "category"],
            additionalProperties: false,
          },
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "items"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    consequentialHint: false,
    destructiveHint: false,
  },
  {
    name: "waybook_reality_check",
    description:
      'Audit scheduled stops for closed-day clashes, deadlines, and stale/unverified hours. Pass severity="problems" or limit for compact output.',
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to audit." },
        todayIso: {
          type: "string",
          description: "Optional YYYY-MM-DD reference date (defaults to UTC today).",
        },
        staleDays: {
          type: "number",
          description: "Optional max age in days before verifiedAt is flagged stale (default 90).",
        },
        severity: {
          type: "string",
          enum: REALITY_SEVERITY_VALUES,
          description:
            'Issue filter: "all" (default, includes info-level unverified items) or "problems" (only error and warn issues).',
        },
        limit: {
          type: "integer",
          minimum: 1,
          description:
            "Optional max number of issues to return (full counts and truncatedCount are always returned).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
    readOnlyHint: true,
  },
  {
    name: "waybook_import_trip",
    description: "Import a Waybook backup JSON string as a new trip with fresh IDs.",
    inputSchema: {
      type: "object",
      properties: {
        json: {
          type: "string",
          description: "Waybook backup JSON text produced by waybook_export_trip.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["json"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_gaps",
    description:
      "List timeline gaps for a trip, optionally filtered to real gaps or unbooked items.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to inspect." },
        filter: {
          type: "string",
          enum: ["all", "gaps", "unbooked"],
          description: "Optional gap filter.",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_check_draft_clashes",
    description:
      "Check whether an unsaved draft entry clashes with booked stays, travel or activities.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to check against." },
        draft: {
          type: "object",
          description: "Draft entry fields to test.",
          properties: {
            id: { type: "string" },
            dayId: { type: "string" },
            parentId: { type: "string" },
            ...ENTRY_FIELDS_PROPERTIES,
          },
          additionalProperties: true,
        },
      },
      required: ["tripId", "draft"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_detour",
    description: "Preview inserting a candidate city into a trip's route as a ranked detour.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to preview against." },
        name: { type: "string", description: "Candidate city name." },
        lat: { type: "number", description: "Candidate latitude." },
        lon: { type: "number", description: "Candidate longitude." },
        nights: {
          type: "number",
          description: "Optional suggested nights at the candidate city.",
        },
      },
      required: ["tripId", "name", "lat", "lon"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_route_branch",
    description:
      "Preview replacing a route segment with a multi-stop branch before applying anything.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to preview against." },
        mode: {
          type: "string",
          enum: ["replace-start", "splice", "replace-end"],
          description:
            "Segment to replace: replace-start removes days before rejoinDayId; splice replaces strictly intermediate days between fromDayId and rejoinDayId (both boundary days are KEPT); replace-end removes days after fromDayId.",
        },
        stops: ROUTE_BRANCH_STOPS_SCHEMA,
        fromDayId: {
          type: "string",
          description:
            "Start anchor day ID (required for splice and replace-end). Kept intact as the departure anchor.",
        },
        rejoinDayId: {
          type: "string",
          description:
            "Rejoin anchor day ID (required for replace-start and splice). Kept intact as the rejoin anchor.",
        },
      },
      required: ["tripId", "mode", "stops"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_apply_route_branch",
    description:
      "Auto-fork an attributed agent branch, switch activeBranch to it, and apply a previewed multi-stop route branch atomically. Use waybook_checkout back to the main branch tip / root node to keep main active.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to modify." },
        revision: {
          type: "number",
          description: "Current expected trip revision for optimistic concurrency.",
        },
        mode: {
          type: "string",
          enum: ["replace-start", "splice", "replace-end"],
          description:
            "Segment to replace: replace-start removes days before rejoinDayId; splice replaces strictly intermediate days between fromDayId and rejoinDayId (both boundary days are KEPT); replace-end removes days after fromDayId.",
        },
        stops: ROUTE_BRANCH_STOPS_SCHEMA,
        fromDayId: {
          type: "string",
          description:
            "Start anchor day ID (required for splice and replace-end). Kept intact as the departure anchor.",
        },
        rejoinDayId: {
          type: "string",
          description:
            "Rejoin anchor day ID (required for replace-start and splice). Kept intact as the rejoin anchor.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full updated trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "mode", "stops"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_history",
    description:
      "Read the undo graph head, branches and timeline nodes with attribution and metrics.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID whose undo graph to inspect." },
        includeSnapshots: {
          type: "boolean",
          description: "Include full trip snapshots on timeline nodes when true (default: false).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_checkpoint",
    description: "Save an attributed checkpoint milestone for a trip.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        label: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_fork_branch",
    description: "Fork an attributed named branch from an existing undo node.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID containing the history graph." },
        name: { type: "string", description: "Unique name for the new branch." },
        fromNodeId: {
          type: "string",
          description: "Optional undo node ID to branch from (defaults to the current headId).",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["tripId", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_checkout",
    description:
      "Non-destructively check out an existing undo node and restore its trip snapshot without deleting any branch or history node.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to switch." },
        revision: {
          type: "number",
          description: "Current expected trip revision for optimistic concurrency.",
        },
        nodeId: {
          type: "string",
          description:
            "Target undo node ID from waybook_get_history (e.g. a branch tip or root node to return to main).",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        includeTrip: {
          type: "boolean",
          description: "Include the full restored trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision", "nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_compare_branches",
    description: "Compare metrics between two undo nodes as right-minus-left deltas.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID containing both undo nodes." },
        leftNodeId: {
          type: "string",
          description: "Baseline undo node ID (deltas are computed as right - left).",
        },
        rightNodeId: {
          type: "string",
          description: "Candidate undo node ID (deltas are computed as right - left).",
        },
      },
      required: ["tripId", "leftNodeId", "rightNodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_undo_last_agent",
    description:
      "Restore the snapshot before the latest agent edit on the current branch without deleting history.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        agentName: { type: "string" },
        includeTrip: {
          type: "boolean",
          description: "Include the full restored trip document in the response (default: false).",
        },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_join_trip",
    description:
      "Pair this Waybook data directory with an E2EE shared trip link and pull it from the relay without a browser tab open.",
    inputSchema: {
      type: "object",
      properties: {
        shareLink: {
          type: "string",
          description:
            "Full share URL (https://.../#share/<tripId>/<key>) or fragment (#share/<tripId>/<key>).",
        },
        relayUrl: {
          type: "string",
          description: "Optional relay URL override (derived from shareLink origin when omitted).",
        },
        ownerName: {
          type: "string",
          description:
            "Optional owner name (e.g. 'Sam') so shared-trip History signs edits as \"Sam's <agent>\".",
        },
        agentName: {
          type: "string",
          description: "Optional agent name override (e.g. 'Antigravity' or 'Claude Code').",
        },
      },
      required: ["shareLink"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_enable_sync",
    description: "Enable E2EE relay sync for an existing local trip and return its share link.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Local trip ID to share." },
        relayUrl: {
          type: "string",
          description: "Optional relay URL (defaults to WAYBOOK_RELAY_URL environment variable).",
        },
        ownerName: {
          type: "string",
          description:
            "Optional owner name (e.g. 'Sam') so shared-trip History signs edits as \"Sam's <agent>\".",
        },
        agentName: {
          type: "string",
          description: "Optional agent name override (e.g. 'Antigravity' or 'Claude Code').",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_sync_status",
    description:
      "Inspect sync status for one or all paired trips (including isOwner and active devices) without exposing share keys or owner tokens.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Optional trip ID filter." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_sync_now",
    description:
      "Pull remote edits and flush pending local edits with the sync relay for one or all paired trips.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Optional trip ID to sync." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_disable_sync",
    description:
      "Disconnect this device from a synced trip and remove its local sync record (keeps local trip data). When revokeForEveryone is true (owner/co-owner only), also revokes the shared room on the relay and disconnects all peers.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: {
          type: "string",
          description: "Trip ID to unsync locally or revoke for everyone.",
        },
        revokeForEveryone: {
          type: "boolean",
          description:
            "When true (owner or co-owner link required), stop sharing for everyone by wiping the relay mailbox and kicking all peers (local trip copies remain safe).",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_list_attachments",
    description: "List attachments for a trip or stop (manifest + local vault status).",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        entryId: { type: "string" },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
    readOnlyHint: true,
    destructiveHint: false,
  },
  {
    name: "waybook_upload_attachment",
    description: "Attach a PDF/image via contentBase64 or stdio-only filePath.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        entryId: { type: "string" },
        name: { type: "string" },
        mimeType: { type: "string" },
        contentBase64: { type: "string" },
        filePath: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "revision", "entryId"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    destructiveHint: false,
    consequentialHint: false,
  },
  {
    name: "waybook_get_attachment",
    description: "Get attachment metadata and optional base64 bytes.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        attachmentId: { type: "string" },
        includeContent: { type: "boolean" },
      },
      required: ["tripId", "attachmentId"],
      additionalProperties: false,
    },
    readOnlyHint: true,
    destructiveHint: false,
  },
  {
    name: "waybook_delete_attachment",
    description: "Delete an attachment from trip, vault, and relay.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        attachmentId: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "revision", "attachmentId"],
      additionalProperties: false,
    },
    readOnlyHint: false,
    destructiveHint: true,
    consequentialHint: true,
  },
];

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_describe",
  "waybook_list_trips",
  "waybook_get_trip",
  "waybook_get_day",
  "waybook_get_entries",
  "waybook_list_places",
  "waybook_search_places",
  "waybook_resolve",
  "waybook_query_summary",
  "waybook_preview_batch",
  "waybook_list_proposals",
  "waybook_get_expenses",
  "waybook_get_passport",
  "waybook_export_trip",
  "waybook_export_ics",
  "waybook_export_gpx",
  "waybook_get_country_guide",
  "waybook_get_readiness",
  "waybook_reality_check",
  "waybook_get_gaps",
  "waybook_check_draft_clashes",
  "waybook_preview_detour",
  "waybook_preview_route_branch",
  "waybook_get_history",
  "waybook_compare_branches",
  "waybook_sync_status",
  "waybook_list_attachments",
  "waybook_get_attachment",
]);

const CONSEQUENTIAL_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_apply_batch",
  "waybook_undo",
  "waybook_import_trip",
  "waybook_remove_trip",
  "waybook_apply_route_branch",
  "waybook_checkout",
  "waybook_undo_last_agent",
  "waybook_join_trip",
  "waybook_enable_sync",
  "waybook_disable_sync",
  "waybook_delete_attachment",
]);

const DESTRUCTIVE_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_apply_batch",
  "waybook_undo",
  "waybook_remove_trip",
  "waybook_undo_last_agent",
  "waybook_disable_sync",
  "waybook_delete_attachment",
]);

const NON_DESTRUCTIVE_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_import_trip",
  "waybook_join_trip",
  "waybook_enable_sync",
  "waybook_apply_route_branch",
  "waybook_checkout",
  "waybook_upload_attachment",
]);

const OPEN_WORLD_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_search_places",
  "waybook_join_trip",
  "waybook_enable_sync",
  "waybook_sync_status",
  "waybook_sync_now",
  "waybook_disable_sync",
]);

export const WAYBOOK_TOOLS: readonly WaybookToolDefinition[] = TOOLS.map((tool) => {
  const definition: WaybookToolDefinition = { ...tool };
  if (definition.readOnlyHint === undefined && READ_ONLY_TOOL_NAMES.has(tool.name)) {
    definition.readOnlyHint = true;
  }
  if (definition.consequentialHint === undefined && CONSEQUENTIAL_TOOL_NAMES.has(tool.name)) {
    definition.consequentialHint = true;
  }
  if (definition.destructiveHint === undefined) {
    if (DESTRUCTIVE_TOOL_NAMES.has(tool.name)) {
      definition.destructiveHint = true;
    } else if (NON_DESTRUCTIVE_TOOL_NAMES.has(tool.name)) {
      definition.destructiveHint = false;
    }
  }
  if (definition.openWorldHint === undefined && OPEN_WORLD_TOOL_NAMES.has(tool.name)) {
    definition.openWorldHint = true;
  }
  if (definition.idempotentHint === undefined && READ_ONLY_TOOL_NAMES.has(tool.name)) {
    definition.idempotentHint = true;
  }
  return definition;
});

function parseDescribeTopic(args: unknown): DescribeTopic {
  if (args === undefined || args === null) {
    return "overview";
  }
  const record = asRecord(args, "Tool arguments");
  const raw = optionalString(record, "topic");
  if (raw === undefined || raw.trim() === "") {
    return "overview";
  }
  if (!DESCRIBE_TOPIC_SET.has(raw)) {
    throw new Error(`Argument "topic" must be one of: ${DESCRIBE_TOPICS.join(", ")}`);
  }
  return raw as DescribeTopic;
}

async function handleDescribe(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const topic = parseDescribeTopic(args);
  const agent = createAgent(api.store);
  const described = agent.describe();
  const base = {
    version: described.version,
    name: described.name,
    topic,
    ...(api.dataDir !== undefined ? { dataDir: api.dataDir } : {}),
  };

  switch (topic) {
    case "batch":
      return {
        ...base,
        scope: described.scope,
        batch: described.batch,
        rules: [
          "Always pass the trip's current revision from the latest read or write response; stale revisions are rejected.",
          "Use unique safe UUID-like IDs for new days, entries, places, proposals, and checklist items.",
          "Empty string clears optional string fields; use entry.move (not entry.edit) to change dayId/parentId/order.",
          "Parent and child entries must share the same dayId.",
          "Inside waybook_propose_batch, proposal.add and proposal.dismiss are forbidden.",
          "For group spend & voting: declare trip.travelers ([{ id, name }]), then set entry actualCostMinor, paidBy, splitMode ('equal'|'exact'|'percent'), splitAmong ([{ travelerId, amountMinor?, percent? }]), and Choice Group option votes (Record<voter, 'up'|'veto'>).",
        ],
        actions: described.actions,
        sample: described.sample,
      };
    case "proposals":
      return {
        ...base,
        summary:
          "Proposals save reviewable inline suggestion cards without mutating the itinerary itself. Users accept or dismiss cards in the Waybook UI (agents can inspect via waybook_list_proposals or remove via waybook_dismiss_proposal).",
        tools: {
          waybook_propose_batch:
            "Arbitrary validated edits (excluding proposal.add/dismiss). Pass verifiedAt (YYYY-MM-DD) and sources ([{ label, url }]) to persist provenance.",
          waybook_propose_stay_options:
            "1-8 stay options. 2+ options wrap in a Choice Group (kind: 'group'); recommended sets activeOptionId on new groups (preserved when appending via existingGroupId).",
          waybook_propose_flight_options:
            "1-8 flight options with offline airport lookup. Same Choice Group & existingGroupId semantics as stay options.",
          waybook_propose_places:
            "1-12 visits, meals or notes with automatic place deduplication; defaults to isIdea when dayId or time is omitted.",
          waybook_propose_checklist:
            "1-50 booking, prep, or packing checklist items with automatic deduplication against existing items.",
          waybook_optimize_day_route:
            "Reorders flexible mapped stops around pinned times, bookings, stays, and intercity legs; respects agentName for proposal authorLabel.",
          waybook_list_proposals: "Inspect pending cards with computed change summaries.",
          waybook_dismiss_proposal: "Remove a pending suggestion card by proposalId.",
        },
        choiceGroups:
          "A Choice Group is an entry with kind='group' whose child entries share parentId=group.id; activeOptionId marks the currently selected option.",
      };
    case "branching":
      return {
        ...base,
        summary:
          "Every write appends to the persistent undo tree. Branching and checkout are non-destructive — no history node is ever deleted.",
        routeBranchModes: {
          "replace-start":
            "Replaces scheduled days strictly before rejoinDayId (rejoinDayId is kept).",
          splice:
            "Replaces strictly intermediate days between fromDayId and rejoinDayId (BOTH boundary days are KEPT).",
          "replace-end": "Replaces scheduled days strictly after fromDayId (fromDayId is kept).",
        },
        tools: {
          waybook_preview_detour:
            "Rank inserting one candidate city (use waybook_search_places for lat/lon first).",
          waybook_preview_route_branch:
            "Dry-run a multi-stop route branch before modifying history.",
          waybook_apply_route_branch:
            "Auto-forks a named branch, switches activeBranch to it, and applies the branch. Call waybook_checkout back to the main branch tip / root node to keep main active.",
          waybook_get_history: "Inspect headId, activeBranch, branches map, and timeline nodes.",
          waybook_checkpoint: "Record a named milestone node on the current branch.",
          waybook_fork_branch: "Create a named branch at fromNodeId (defaults to current headId).",
          waybook_checkout: "Non-destructively switch head to any existing undo node.",
          waybook_compare_branches: "Compare two undo nodes as right - left metric deltas.",
          waybook_undo: "Revert the last applied batch on the current revision.",
          waybook_undo_last_agent:
            "Restore the snapshot before the latest agent edit on the current branch.",
        },
      };
    case "readiness":
      return {
        ...base,
        workflow: [
          "1. Start with waybook_query_summary for readiness counts, booking radar preview, and per-day daylight.",
          "2. Drill in with waybook_get_readiness (full radar, checklist, suggestedPrepItems, suggestedPackingItems, fieldCard).",
          "3. Audit venues and deadlines with waybook_reality_check (pass severity='problems' and limit to stay compact).",
          "4. Propose fixes via waybook_propose_checklist (up to 50 items), waybook_optimize_day_route, or waybook_propose_batch (include verifiedAt and sources when verifying venues).",
          "5. Edit/check off checklist items or set entry.bookBy/entry.cancelBy, place.hoursNote/closedDays/officialUrl/verifiedAt, or trip.fieldCard with waybook_apply_batch or waybook_propose_batch.",
          "6. Track actual vs. planned spend and group settle-up via waybook_get_expenses (using trip.travelers and entry actualCostMinor, paidBy, splitMode, splitAmong, plus Choice Group votes).",
          "7. Use waybook_get_country_guide for offline emergency numbers, plugs, water safety, tipping, transit notes, and phrases.",
        ],
      };
    case "attachments":
      return {
        ...base,
        limits: {
          maxFileBytes: MAX_VAULT_FILE_BYTES,
          maxFilesPerEntry: MAX_VAULT_FILES_PER_ENTRY,
          allowedMimeTypes: ALLOWED_VAULT_MIME_TYPES,
        },
        tools: {
          waybook_list_attachments:
            "List attachments for a trip or stop, reporting inTripManifest and hasLocalBlob.",
          waybook_upload_attachment:
            "Upload a PDF or image via contentBase64 (everywhere) or filePath (local stdio only; disabled on HTTP/Workers). Uploads encrypt to the relay when the trip is synced.",
          waybook_get_attachment:
            "Fetch attachment metadata and optionally contentBase64 (local vault first, falling back to encrypted relay).",
          waybook_delete_attachment:
            "Remove an attachment from the trip manifest, local vault, and encrypted relay.",
        },
      };
    case "exports":
      return {
        ...base,
        tools: {
          waybook_get_passport:
            "Get Waybook Passport trip stats (countries, cities, route km, transport mode counts, booked %, and actual vs. planned spend).",
          waybook_get_expenses:
            "Get actual vs. planned spend summary, per-traveler balances, and simplified settle-up transfers.",
          waybook_export_trip:
            "Export a versioned Waybook backup JSON string for lossless round-trip import.",
          waybook_import_trip: "Import a Waybook backup JSON string as a new trip with fresh IDs.",
          waybook_export_ics:
            "Export scheduled dated entries as RFC 5545 .ics calendar text (undated trips return eventCount: 0 with a warning suggesting startDate or day dates).",
          waybook_export_gpx: "Export mapped stops and daily routes as GPX 1.1 XML.",
          waybook_duplicate_trip: "Clone an existing trip into a new trip with fresh IDs.",
        },
      };
    case "sync":
      return {
        ...base,
        availability:
          "Sync tools require a configured E2EE relay runtime (e.g. local MCP server). They are omitted in WebMCP browser sessions without sync configured.",
        identity:
          'Pass optional ownerName / agentName on waybook_join_trip or waybook_enable_sync (or configure WAYBOOK_OWNER / WAYBOOK_AGENT_NAME / --owner / --agent-name) so shared-trip History labels agent edits as "<Owner>\'s <Agent>".',
        tools: {
          waybook_join_trip:
            "Pair this data directory with an E2EE share link and pull from the relay. Accepts optional ownerName and agentName to persist attribution identity.",
          waybook_enable_sync:
            "Enable E2EE relay sync for a local trip and return its share link. Accepts optional ownerName and agentName to persist attribution identity.",
          waybook_sync_status:
            "Check sync state (including isOwner and active devices) without exposing share keys or owner tokens (includes actorLabel when identity is configured).",
          waybook_sync_now: "Pull remote edits and flush pending local edits immediately.",
          waybook_disable_sync:
            "Disconnect locally (keeps local trip copy). Set revokeForEveryone=true (owner/co-owner only) to wipe the relay mailbox and kick all peers.",
        },
      };
    case "overview":
    default:
      return {
        ...base,
        scope:
          "Trips are addressed by explicit tripId and sequential revision. Read the revision returned by every write; stale revisions are rejected.",
        cheapReads: [
          "waybook_list_trips",
          "waybook_query_summary (compact outlines, budget, spend, travelers, gaps, readiness, daylight, history pointer)",
          "waybook_get_expenses (actual vs. planned spend, per-traveler balances, simplified settle-up)",
          "waybook_get_passport (countries, cities, km, transport counts, booked %, spend)",
          "waybook_get_day / waybook_get_entries / waybook_list_places / waybook_resolve",
          "waybook_search_places (use limit >= 3 before detour/route-branch previews)",
          "Avoid waybook_get_trip unless you need the full JSON document.",
        ],
        safetyLadder: [
          "Prefer waybook_propose_* for non-destructive reviewable cards accepted in the Waybook UI (use verifiedAt + sources on waybook_propose_batch).",
          "Use waybook_preview_batch to dry-run edits, then waybook_apply_batch for direct revision-checked writes.",
          "Thread the returned revision into each subsequent write; revert with waybook_undo or waybook_undo_last_agent.",
        ],
        choiceGroups:
          "2+ options in waybook_propose_stay_options or waybook_propose_flight_options create a kind='group' entry (recommended selects activeOptionId on new groups; pass existingGroupId to append). Record group preferences via entry votes (Record<voter, 'up'|'veto'>).",
        expenses:
          "Declare trip.travelers ([{ id, name }]), record entry actualCostMinor, paidBy, splitMode ('equal'|'exact'|'percent'), and splitAmong; inspect totals and simplified transfers with waybook_get_expenses.",
        branching:
          "waybook_preview_route_branch -> waybook_apply_route_branch (auto-forks & switches activeBranch; use waybook_checkout to return to main) -> waybook_compare_branches (right - left).",
        readiness:
          "waybook_get_readiness, waybook_get_expenses, waybook_reality_check (severity='problems', limit), waybook_propose_checklist (max 50), waybook_optimize_day_route, waybook_get_country_guide.",
        exports:
          "waybook_get_passport, waybook_get_expenses, waybook_export_trip, waybook_import_trip, waybook_export_ics, waybook_export_gpx.",
        attachments:
          "waybook_list_attachments, waybook_upload_attachment (filePath on stdio, contentBase64 everywhere), waybook_get_attachment, waybook_delete_attachment.",
        identity:
          'Configure ownerName/agentName via waybook_join_trip, waybook_enable_sync, WAYBOOK_OWNER / WAYBOOK_AGENT_NAME, or --owner / --agent-name so shared-trip History shows "<Owner>\'s <Agent>".',
        topics: {
          batch:
            "Full canonical ACTION_DOCS (all 19 ops, including attachment.add/delete, travelers, actualCostMinor, paidBy, splitMode, splitAmong, votes), batch rules, and sample batch (also MCP resource waybook://schema/batch-actions).",
          proposals: "Suggestion cards, provenance, Choice Groups, votes, and UI acceptance.",
          branching:
            "Route branch modes (including splice boundaries), undo tree, and comparisons.",
          readiness:
            "Booking radar, actual vs. planned spend, reality check filters, checklists, fieldCard, and route optimization.",
          attachments:
            "Documents & ticket vault limits, MIME rules, stdio filePath vs. contentBase64, and encrypted relay sync.",
          exports:
            "Waybook Passport stats, expenses/settle-up, backup JSON, ICS calendar, GPX routes, and trip duplication.",
          sync: "E2EE relay pairing, status, manual sync, and revocation.",
        },
      };
  }
}

async function handleListTrips(api: WaybookToolApi): Promise<unknown> {
  const agent = createAgent(api.store);
  const trips = await agent.list();
  return {
    count: trips.length,
    trips: trips.map(summarizeTrip),
  };
}

async function handleGetTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  return { trip };
}

async function handleGetDay(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const dayId = requireString(record, "dayId");
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const day = trip.days.find((candidate) => candidate.id === dayId);
  if (day === undefined) {
    throw new Error(`Unknown day "${dayId}" in trip "${tripId}"`);
  }
  const labels = computeDayLabels(trip);
  const entries = trip.entries.filter((entry) => entry.dayId === dayId);
  return {
    tripId: trip.id,
    revision: trip.revision,
    day,
    label: labels.get(dayId) ?? null,
    summary: daySummary(trip, dayId),
    entries,
    places: placesReferencedBy(trip, entries),
  };
}

async function handleGetEntries(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const dayId = optionalString(record, "dayId");
  const kind = optionalString(record, "kind");
  const unscheduled = optionalBoolean(record, "unscheduled");
  const offset = optionalNonNegativeInteger(record, "offset", 0);
  const limit = optionalPositiveInteger(record, "limit", DEFAULT_ENTRIES_LIMIT, MAX_ENTRIES_LIMIT);
  if (kind !== undefined && !ENTRY_KIND_SET.has(kind)) {
    throw new Error(`Argument "kind" must be one of ${ENTRY_KIND_VALUES.join(", ")}`);
  }
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const filtered = trip.entries.filter((entry) => {
    if (dayId !== undefined && entry.dayId !== dayId) {
      return false;
    }
    if (kind !== undefined && entry.kind !== kind) {
      return false;
    }
    if (unscheduled === true && entry.dayId !== undefined) {
      return false;
    }
    if (unscheduled === false && entry.dayId === undefined) {
      return false;
    }
    return true;
  });
  const page = filtered.slice(offset, offset + limit);
  return {
    tripId: trip.id,
    revision: trip.revision,
    total: filtered.length,
    offset,
    limit,
    hasMore: offset + page.length < filtered.length,
    entries: page,
    places: placesReferencedBy(trip, page),
  };
}

async function handleListPlaces(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const query = optionalString(record, "query");
  const limit = optionalPositiveInteger(record, "limit", DEFAULT_PLACES_LIMIT, MAX_PLACES_LIMIT);
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const foldedQuery = query === undefined ? "" : normalizeFold(query);
  const filtered =
    foldedQuery === ""
      ? trip.places
      : trip.places.filter((place) => {
          const haystack = normalizeFold(`${place.id} ${place.name} ${place.address ?? ""}`);
          return haystack.includes(foldedQuery);
        });
  return {
    tripId: trip.id,
    revision: trip.revision,
    total: filtered.length,
    places: filtered.slice(0, limit),
  };
}

async function handleSearchPlaces(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const query = requireString(record, "query");
  const tripId = optionalString(record, "tripId");
  const biasLat = optionalNumber(record, "biasLat");
  const biasLon = optionalNumber(record, "biasLon");
  const biasZoom = optionalNumber(record, "biasZoom");
  const includeRemote = optionalBoolean(record, "includeRemote") ?? true;
  const limit = optionalPositiveInteger(record, "limit", DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT);

  let tripPlaces: Place[] = [];
  let localResults: ReturnType<typeof searchLocalPlaces> = [];
  if (tripId !== undefined) {
    const agent = createAgent(api.store);
    const trip = await agent.read(tripId);
    tripPlaces = trip.places;
    localResults = searchLocalPlaces(tripPlaces, query);
  }

  let remoteResults: ReturnType<typeof searchLocalPlaces> = [];
  if (includeRemote) {
    const bias: PhotonBias | undefined =
      biasLat !== undefined && biasLon !== undefined
        ? {
            lat: biasLat,
            lon: biasLon,
            ...(biasZoom === undefined ? {} : { zoom: biasZoom }),
          }
        : undefined;
    remoteResults = await searchPhoton(query, api.fetchImpl, bias);
  }

  const merged = mergeSearchResults(localResults, remoteResults).slice(0, limit);
  const annotated = merged.map((result) => {
    if (tripPlaces.length === 0) {
      return result;
    }
    const existing =
      result.origin === "local" && result.id.startsWith("place:")
        ? tripPlaces.find((place) => place.id === result.id.slice("place:".length))
        : findMatchingPlace(tripPlaces, result);
    if (existing === undefined) {
      return result;
    }
    return { ...result, existingPlaceId: existing.id };
  });
  return {
    query,
    count: annotated.length,
    results: annotated,
    attributionUrl: photonAttributionUrl(),
  };
}

async function handleCreateTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const title = optionalString(record, "title");
  const currency = optionalString(record, "currency");
  const startDate = optionalString(record, "startDate");
  const window = optionalString(record, "window");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const base = createTrip(title);
  if (currency !== undefined) {
    base.currency = currency;
  }
  if (startDate !== undefined && startDate.trim() !== "") {
    base.startDate = startDate.trim();
  }
  if (window !== undefined) {
    base.window = window;
  }
  const canonical = validateTrip(base);
  await api.store.put(canonical, null);
  const graph = await persistAgentRootGraph(api, canonical, agentName);
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_create_trip",
    tripId: canonical.id,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const createdSync = await api.sync?.onTripCreated?.(canonical);
  return {
    trip: canonical,
    ...attribution,
    ...(createdSync === undefined
      ? {}
      : {
          shareLink: createdSync.shareLink,
          ...(createdSync.ownerShareLink === undefined
            ? {}
            : { openInWaybookUrl: createdSync.ownerShareLink }),
        }),
  };
}

async function handleDuplicateTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const copy = await agent.duplicate(tripId, mutationMeta(agentName));
  const attribution = await attributionAfterMutation(agent, copy.id, agentName);
  notifyMutation(api, {
    toolName: "waybook_duplicate_trip",
    tripId: copy.id,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const createdSync = await api.sync?.onTripCreated?.(copy);
  const result: Record<string, unknown> = {
    sourceTripId: tripId,
    tripId: copy.id,
    revision: copy.revision,
    title: copy.title,
    ...attribution,
    ...(createdSync === undefined
      ? {}
      : {
          shareLink: createdSync.shareLink,
          ...(createdSync.ownerShareLink === undefined
            ? {}
            : { openInWaybookUrl: createdSync.ownerShareLink }),
        }),
  };
  if (includeTrip) {
    result.trip = copy;
  }
  return result;
}

async function handleRemoveTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const agent = agentFor(api, args);
  await agent.remove(tripId, revision);
  notifyMutation(api, {
    toolName: "waybook_remove_trip",
    tripId,
    authorLabel: agentName,
  });
  return {
    tripId,
    revision,
    removed: true,
    author: AGENT_AUTHOR,
    authorLabel: agentName,
  };
}

async function handleResolve(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const query = record.query;
  if (typeof query !== "string") {
    throw new Error('Missing required string argument "query"');
  }
  const agent = createAgent(api.store);
  return agent.resolve(tripId, query);
}

function readFxRate(
  fxRates: Record<string, unknown> | undefined,
  sourceCurrency: string,
): number | undefined {
  if (fxRates === undefined) {
    return undefined;
  }
  const value = fxRates[sourceCurrency];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`Argument "fxRates.${sourceCurrency}" must be a positive finite number`);
  }
  return value;
}

function summarizeBookingRadar(items: readonly BookingRadarItem[]) {
  let overdue = 0;
  let urgent = 0;
  let soon = 0;
  let upcoming = 0;
  let undated = 0;
  for (const item of items) {
    switch (item.urgency) {
      case "overdue":
        overdue += 1;
        break;
      case "urgent":
        urgent += 1;
        break;
      case "soon":
        soon += 1;
        break;
      case "upcoming":
        upcoming += 1;
        break;
      case "undated":
        undated += 1;
        break;
    }
  }
  return {
    total: items.length,
    overdue,
    urgent,
    soon,
    upcoming,
    undated,
    items: items.slice(0, SUMMARY_READINESS_PREVIEW_LIMIT),
  };
}

function summarizeChecklist(checklist: readonly ChecklistItem[]) {
  const byCategory: Record<ChecklistCategory, { total: number; done: number }> = {
    booking: { total: 0, done: 0 },
    prep: { total: 0, done: 0 },
    packing: { total: 0, done: 0 },
  };
  let done = 0;
  for (const item of checklist) {
    byCategory[item.category].total += 1;
    if (item.done) {
      done += 1;
      byCategory[item.category].done += 1;
    }
  }
  return {
    total: checklist.length,
    done,
    remaining: checklist.length - done,
    byCategory,
  };
}

function checklistDedupeKey(category: string, text: string): string {
  return `${category}:${normalizeFold(text)}`;
}

function generateChecklistId(category: ChecklistCategory, usedIds: Set<string>): string {
  const prefix = CHECKLIST_ID_PREFIX[category];
  const shortId = `${prefix}-${globalThis.crypto.randomUUID().slice(0, 8)}`;
  if (!usedIds.has(shortId)) {
    usedIds.add(shortId);
    return shortId;
  }
  const fullId = `${prefix}-${globalThis.crypto.randomUUID()}`;
  usedIds.add(fullId);
  return fullId;
}

async function handleQuerySummary(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const displayCurrency = optionalString(record, "displayCurrency");
  const fxRates = optionalRecord(record, "fxRates");
  const todayIso = new Date().toISOString().slice(0, 10);
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const budget = tripBudget(trip);
  const spendSummary = computeSpendSummary(trip);
  const balances = computeBalances(trip);
  const spend = {
    actualMinor: spendSummary.actualMinor,
    estimatedOnActualizedMinor: spendSummary.estimatedOnActualizedMinor,
    varianceOnActualizedMinor: spendSummary.varianceOnActualizedMinor,
    actualizedCount: spendSummary.actualizedCount,
    travelerCount: balances.travelers.length,
    totalSharedMinor: balances.totalSharedMinor,
    transferCount: balances.transfers.length,
  };
  const travelers = trip.travelers ?? [];
  const formattedBudget = {
    booked: formatCost(trip, budget.bookedMinor),
    planned: formatCost(trip, budget.plannedMinor),
    ideas: formatCost(trip, budget.ideasMinor),
  };
  const dayLabels = dayLabelList(trip);
  const labelByDayId = new Map(dayLabels.map((label) => [label.dayId, label]));
  const unlocatedPlaceCount = findUnlocatedTripPlaces(trip).length;
  const days = trip.days.map((day) => {
    const summary = daySummary(trip, day.id);
    const entries = trip.entries.filter((entry) => entry.dayId === day.id).map(compactEntryOutline);
    const item: Record<string, unknown> = {
      id: day.id,
      title: day.title,
      kind: day.kind,
      stopCount: summary.stopCount,
      doneCount: summary.doneCount,
      durationMin: summary.durationMin,
      bookedMinor: summary.bookedMinor,
      plannedMinor: summary.plannedMinor,
      missingCurrencies: summary.missingCurrencies,
      warnings: summary.warnings,
      entries,
    };
    if (labelByDayId.get(day.id)?.kind === "transit") {
      item.isTransit = true;
    }
    if (day.date !== undefined) {
      item.date = day.date;
    }
    if (day.kind !== "bucket" && dayDate(trip, day.id) !== "") {
      const daylight = dayDaylight(trip, day);
      if (daylight !== null) {
        item.daylight = daylight;
      }
    }
    return item;
  });
  const allGaps = timelineGaps(trip);
  const gaps = {
    warnCount: warnGapCount(allGaps),
    unbookedCount: unbookedGapCount(allGaps),
    items: allGaps,
  };
  const bookingRadar = computeBookingRadar(trip, todayIso);
  const check = runPreFlightRealityCheck(trip, { todayIso });
  const readiness = {
    bookingRadar: summarizeBookingRadar(bookingRadar),
    checklist: summarizeChecklist(trip.checklist ?? []),
    realityCheck: {
      summary: check.summary,
      conflicts: check.issues
        .filter((issue) => issue.severity === "error" || issue.severity === "warn")
        .slice(0, SUMMARY_READINESS_PREVIEW_LIMIT),
    },
    hasFieldCard: trip.fieldCard !== undefined,
    pendingProposalCount: trip.proposals?.length ?? 0,
  };
  const historyGraph = await graphIfExists(api, tripId);
  const result: Record<string, unknown> = {
    tripId: trip.id,
    revision: trip.revision,
    currency: trip.currency,
    duration: tripDurationSummary(trip),
    dayLabels,
    budget,
    formattedBudget,
    spend,
    travelers,
    attachmentCount: trip.attachments?.length ?? 0,
    unlocatedPlaceCount,
    days,
    gaps,
    readiness,
    warnings: tripWarnings(trip),
  };
  if (trip.fxRates !== undefined) {
    result.fxRates = trip.fxRates;
  }
  if (historyGraph !== null) {
    result.history = {
      headId: historyGraph.headId,
      activeBranch: activeBranchForGraph(historyGraph),
      branches: historyGraph.branches,
    };
  }
  if (displayCurrency !== undefined) {
    if (!CURRENCY_CODE_PATTERN.test(displayCurrency)) {
      throw new Error('Argument "displayCurrency" must be a three-letter uppercase currency code');
    }
    let rate: number | undefined;
    let rateSource: "caller" | "trip" | "identity" = "caller";
    if (displayCurrency === trip.currency) {
      rate = 1;
      rateSource = "identity";
    } else {
      const explicitRate = readFxRate(fxRates, trip.currency);
      if (explicitRate !== undefined) {
        rate = explicitRate;
        rateSource = "caller";
      } else {
        const saved = trip.fxRates?.[displayCurrency];
        if (saved !== undefined && Number.isFinite(saved.rate) && saved.rate > 0) {
          // trip.fxRates stores units of trip.currency per 1 unit of foreign currency.
          rate = 1 / saved.rate;
          rateSource = "trip";
        }
      }
    }
    if (rate === undefined) {
      throw new Error(
        `Missing fxRates.${trip.currency} to convert from ${trip.currency} to ${displayCurrency}`,
      );
    }
    const converted = {
      bookedMinor: convertMinor(budget.bookedMinor, trip.currency, displayCurrency, rate),
      plannedMinor: convertMinor(budget.plannedMinor, trip.currency, displayCurrency, rate),
      ideasMinor: convertMinor(budget.ideasMinor, trip.currency, displayCurrency, rate),
    };
    result.fx = {
      fromCurrency: trip.currency,
      displayCurrency,
      rate,
      rateSource,
      budget: converted,
      formattedBudget: {
        booked: formatMoney(converted.bookedMinor, displayCurrency),
        planned: formatMoney(converted.plannedMinor, displayCurrency),
        ideas: formatMoney(converted.ideasMinor, displayCurrency),
      },
    };
  }
  return result;
}

async function handlePreviewBatch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const batch = parseBatchArguments(args);
  const agent = createAgent(api.store);
  const before = await agent.read(batch.tripId);
  const proposed = await agent.preview(batch);
  return {
    tripId: batch.tripId,
    baseRevision: before.revision,
    nextRevision: proposed.revision,
    changes: describeChanges(before, proposed),
    summary: summarizeChanges(before, proposed),
  };
}

async function handleApplyBatch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const batch = parseBatchArguments(args);
  const record = asRecord(args, "Tool arguments");
  const source = isRecord(record.batch) ? record.batch : record;
  const agentName = optionalAgentName(record, source, api.defaultAgentName, api.ownerName);
  const label = optionalLabel(record, source);
  const includeTrip =
    optionalBoolean(record, "includeTrip") === true ||
    optionalBoolean(source, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(batch.tripId);
  const applied = await agent.apply(batch, mutationMeta(agentName, label));
  const attribution = await attributionAfterMutation(agent, batch.tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, batch.tripId);
  notifyMutation(api, {
    toolName: "waybook_apply_batch",
    tripId: batch.tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    changes: describeChanges(before, applied),
    summary: summarizeChanges(before, applied),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleProposeBatch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const title = requireString(record, "title");
  const rationale = optionalString(record, "rationale");
  const targetDayId = optionalString(record, "targetDayId");
  const verifiedAt = optionalString(record, "verifiedAt");
  const sources = parseProposalSources(record);
  const rawActions = record.actions;
  if (!Array.isArray(rawActions)) {
    throw new Error('Argument "actions" must be an array');
  }
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const {
    trip: applied,
    proposal,
    previewChanges,
  } = await agent.proposeSuggestion(
    tripId,
    revision,
    {
      title,
      authorLabel: agentName,
      actions: rawActions as Action[],
      ...(rationale === undefined ? {} : { rationale }),
      ...(targetDayId === undefined ? {} : { targetDayId }),
      ...(verifiedAt === undefined ? {} : { verifiedAt }),
      ...(sources === undefined ? {} : { sources }),
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_propose_batch",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: title,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    proposal,
    previewChanges,
    summary: previewChanges.map((item) => item.summary),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleProposeStayOptions(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const dayId = requireString(record, "dayId");
  const titleArg = optionalString(record, "title");
  const rationale = optionalString(record, "rationale");
  const checkInArg = optionalString(record, "checkIn");
  const checkOut = optionalString(record, "checkOut");
  const existingGroupId = optionalString(record, "existingGroupId");
  const rawOptions = requireArray(record, "options", 1, MAX_STAY_OPTIONS);
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;

  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);
  const day = before.days.find((candidate) => candidate.id === dayId);
  if (day === undefined) {
    throw new Error(`Unknown day "${dayId}" in trip "${tripId}"`);
  }
  if (existingGroupId !== undefined) {
    assertExistingGroupOnDay(before, existingGroupId, dayId);
  }

  const resolvedTitle = titleArg?.trim() || `Stay options · ${day.title}`;
  const defaultCheckIn = dayDate(before, dayId);
  const checkIn = checkInArg ?? (defaultCheckIn !== "" ? defaultCheckIn : undefined);

  const parsedOptions = rawOptions.map((item, index) => {
    const opt = asRecord(item, `Argument "options[${index}]"`);
    return {
      name: requireString(opt, "name"),
      lat: optionalNumber(opt, "lat"),
      lon: optionalNumber(opt, "lon"),
      address: optionalString(opt, "address"),
      costMinor: optionalInteger(opt, "costMinor"),
      costCurrency: optionalString(opt, "costCurrency"),
      bookingUrl: optionalString(opt, "bookingUrl"),
      note: optionalString(opt, "note"),
      recommended: optionalBoolean(opt, "recommended") === true,
      booked: optionalBoolean(opt, "booked") ?? false,
    };
  });

  const existingPlaceIds = new Set(before.places.map((place) => place.id));
  const placesPool = before.places.map((place) => ({ ...place }));
  const actions: Action[] = [];
  let reusedExistingPlaces = 0;
  let createdPlaces = 0;
  const unlocatedPlaces: Array<{ id: string; name: string }> = [];
  const unlocatedPlaceIds = new Set<string>();
  const geocodeState = createAutoGeocodeState(before, dayId, api.fetchImpl);

  const useNewGroup = existingGroupId === undefined && parsedOptions.length >= 2;
  const parentId = existingGroupId ?? (useNewGroup ? globalThis.crypto.randomUUID() : undefined);
  const optionIds = parsedOptions.map(() => globalThis.crypto.randomUUID());

  if (useNewGroup && parentId !== undefined) {
    const recIndex = parsedOptions.findIndex((option) => option.recommended);
    const activeOptionId = optionIds[recIndex >= 0 ? recIndex : 0];
    actions.push({
      op: "entry.add",
      entry: {
        id: parentId,
        kind: "group",
        title: resolvedTitle,
        dayId,
        activeOptionId,
      },
    });
  }

  for (let index = 0; index < parsedOptions.length; index += 1) {
    const option = parsedOptions[index];
    const geocodedCandidate = await resolveMissingPlaceCoords(
      geocodeState,
      placesPool,
      existingPlaceIds,
      actions,
      {
        name: option.name,
        ...(option.address === undefined ? {} : { address: option.address }),
        ...(option.lat === undefined ? {} : { lat: option.lat }),
        ...(option.lon === undefined ? {} : { lon: option.lon }),
      },
    );
    const resolved = resolvePlaceForAction(placesPool, actions, {
      name: option.name,
      ...geocodedCandidate,
    });
    recordIfUnlocated(placesPool, resolved.placeId, unlocatedPlaceIds, unlocatedPlaces);
    if (resolved.reused) {
      if (existingPlaceIds.has(resolved.placeId)) {
        reusedExistingPlaces += 1;
      }
    } else {
      createdPlaces += 1;
    }

    const entry: Entry = {
      id: optionIds[index],
      kind: "stay",
      title: option.name.trim(),
      dayId,
      placeId: resolved.placeId,
      booked: option.booked,
    };
    if (parentId !== undefined) {
      entry.parentId = parentId;
    }
    if (checkIn !== undefined) {
      entry.date = checkIn;
    }
    if (checkOut !== undefined) {
      entry.endDate = checkOut;
    }
    if (option.bookingUrl !== undefined) {
      entry.source = option.bookingUrl;
    }
    if (option.costMinor !== undefined) {
      entry.costMinor = option.costMinor;
    }
    if (option.costCurrency !== undefined) {
      entry.costCurrency = option.costCurrency;
    }
    if (option.note !== undefined) {
      entry.note = option.note;
    }
    actions.push({ op: "entry.add", entry });
  }

  const {
    trip: applied,
    proposal,
    previewChanges,
  } = await agent.proposeSuggestion(
    tripId,
    revision,
    {
      title: resolvedTitle,
      authorLabel: agentName,
      targetDayId: dayId,
      actions,
      ...(rationale === undefined ? {} : { rationale }),
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_propose_stay_options",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: resolvedTitle,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    revision: applied.revision,
    proposalId: proposal.id,
    title: proposal.title,
    optionCount: parsedOptions.length,
    ...(parentId !== undefined ? { groupId: parentId } : {}),
    appendedToExistingGroup: existingGroupId !== undefined,
    reusedPlaces: reusedExistingPlaces,
    reusedExistingPlaces,
    createdPlaces,
    previewSummary: previewChanges.map((item) => item.summary),
    author: attribution.author,
    authorLabel: attribution.authorLabel,
  };
  if (unlocatedPlaces.length > 0) {
    result.unlocatedPlaces = unlocatedPlaces;
    result.unlocatedNote = UNLOCATED_PLACES_NOTE;
  }
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleProposeFlightOptions(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const dayId = requireString(record, "dayId");
  const titleArg = optionalString(record, "title");
  const rationale = optionalString(record, "rationale");
  const existingGroupId = optionalString(record, "existingGroupId");
  const rawOptions = requireArray(record, "options", 1, MAX_FLIGHT_OPTIONS);
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;

  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);
  const day = before.days.find((candidate) => candidate.id === dayId);
  if (day === undefined) {
    throw new Error(`Unknown day "${dayId}" in trip "${tripId}"`);
  }
  if (existingGroupId !== undefined) {
    assertExistingGroupOnDay(before, existingGroupId, dayId);
  }

  const resolvedTitle = titleArg?.trim() || `Flight options · ${day.title}`;
  const parsedOptions = rawOptions.map((item, index) => {
    const opt = asRecord(item, `Argument "options[${index}]"`);
    const stops = optionalInteger(opt, "stops");
    if (stops !== undefined && stops < 0) {
      throw new Error(`Argument "options[${index}].stops" must be a non-negative integer`);
    }
    return {
      airline: optionalString(opt, "airline"),
      flightNumber: optionalString(opt, "flightNumber"),
      fromName: requireString(opt, "fromName"),
      fromCode: optionalString(opt, "fromCode"),
      fromLat: optionalNumber(opt, "fromLat"),
      fromLon: optionalNumber(opt, "fromLon"),
      toName: requireString(opt, "toName"),
      toCode: optionalString(opt, "toCode"),
      toLat: optionalNumber(opt, "toLat"),
      toLon: optionalNumber(opt, "toLon"),
      date: optionalString(opt, "date"),
      departTime: optionalString(opt, "departTime"),
      departZone: optionalString(opt, "departZone"),
      arriveDate: optionalString(opt, "arriveDate"),
      arriveTime: optionalString(opt, "arriveTime"),
      arriveZone: optionalString(opt, "arriveZone"),
      durationMin: optionalInteger(opt, "durationMin"),
      stops,
      costMinor: optionalInteger(opt, "costMinor"),
      costCurrency: optionalString(opt, "costCurrency"),
      bookingUrl: optionalString(opt, "bookingUrl"),
      note: optionalString(opt, "note"),
      recommended: optionalBoolean(opt, "recommended") === true,
      booked: optionalBoolean(opt, "booked") ?? false,
    };
  });

  const existingPlaceIds = new Set(before.places.map((place) => place.id));
  const placesPool = before.places.map((place) => ({ ...place }));
  const actions: Action[] = [];
  let reusedExistingPlaces = 0;
  let createdPlaces = 0;

  const useNewGroup = existingGroupId === undefined && parsedOptions.length >= 2;
  const parentId = existingGroupId ?? (useNewGroup ? globalThis.crypto.randomUUID() : undefined);
  const optionIds = parsedOptions.map(() => globalThis.crypto.randomUUID());

  if (useNewGroup && parentId !== undefined) {
    const recIndex = parsedOptions.findIndex((option) => option.recommended);
    const activeOptionId = optionIds[recIndex >= 0 ? recIndex : 0];
    actions.push({
      op: "entry.add",
      entry: {
        id: parentId,
        kind: "group",
        title: resolvedTitle,
        dayId,
        activeOptionId,
      },
    });
  }

  for (let index = 0; index < parsedOptions.length; index += 1) {
    const option = parsedOptions[index];
    const fromEndpoint = resolveFlightEndpoint({
      name: option.fromName,
      ...(option.fromCode === undefined ? {} : { code: option.fromCode }),
      ...(option.fromLat === undefined ? {} : { lat: option.fromLat }),
      ...(option.fromLon === undefined ? {} : { lon: option.fromLon }),
      ...(option.departZone === undefined ? {} : { zone: option.departZone }),
    });
    const toEndpoint = resolveFlightEndpoint({
      name: option.toName,
      ...(option.toCode === undefined ? {} : { code: option.toCode }),
      ...(option.toLat === undefined ? {} : { lat: option.toLat }),
      ...(option.toLon === undefined ? {} : { lon: option.toLon }),
      ...(option.arriveZone === undefined ? {} : { zone: option.arriveZone }),
    });

    const fromPlaceName = formatAirportPlaceName(fromEndpoint.name, fromEndpoint.code);
    const fromAlternates = fromEndpoint.code ? [fromEndpoint.name, fromEndpoint.code] : [];
    const fromResolved = resolvePlaceForAction(
      placesPool,
      actions,
      {
        name: fromPlaceName,
        ...(fromEndpoint.lat === undefined ? {} : { lat: fromEndpoint.lat }),
        ...(fromEndpoint.lon === undefined ? {} : { lon: fromEndpoint.lon }),
      },
      fromAlternates,
    );
    if (fromResolved.reused) {
      if (existingPlaceIds.has(fromResolved.placeId)) {
        reusedExistingPlaces += 1;
      }
    } else {
      createdPlaces += 1;
    }

    const toPlaceName = formatAirportPlaceName(toEndpoint.name, toEndpoint.code);
    const toAlternates = toEndpoint.code ? [toEndpoint.name, toEndpoint.code] : [];
    const toResolved = resolvePlaceForAction(
      placesPool,
      actions,
      {
        name: toPlaceName,
        ...(toEndpoint.lat === undefined ? {} : { lat: toEndpoint.lat }),
        ...(toEndpoint.lon === undefined ? {} : { lon: toEndpoint.lon }),
      },
      toAlternates,
    );
    if (toResolved.reused) {
      if (existingPlaceIds.has(toResolved.placeId)) {
        reusedExistingPlaces += 1;
      }
    } else {
      createdPlaces += 1;
    }

    const stopsLabel = formatStopsLabel(option.stops);
    const trimmedNote = option.note?.trim();
    const combinedNote =
      stopsLabel !== undefined && trimmedNote
        ? `${stopsLabel} · ${trimmedNote}`
        : (stopsLabel ?? (trimmedNote || undefined));

    const entry: Entry = {
      id: optionIds[index],
      kind: "leg",
      mode: "flight",
      title: buildFlightTitle({
        ...option,
        fromName: fromEndpoint.name,
        toName: toEndpoint.name,
      }),
      dayId,
      placeId: fromResolved.placeId,
      toPlaceId: toResolved.placeId,
      booked: option.booked,
    };
    if (parentId !== undefined) {
      entry.parentId = parentId;
    }
    if (option.flightNumber !== undefined) {
      entry.number = option.flightNumber;
    }
    if (option.date !== undefined) {
      entry.date = option.date;
    }
    if (option.departTime !== undefined) {
      entry.time = option.departTime;
    }
    if (fromEndpoint.zone !== undefined) {
      entry.zone = fromEndpoint.zone;
    }
    if (option.arriveDate !== undefined) {
      entry.endDate = option.arriveDate;
    }
    if (option.arriveTime !== undefined) {
      entry.endTime = option.arriveTime;
    }
    if (toEndpoint.zone !== undefined) {
      entry.endZone = toEndpoint.zone;
    }
    if (option.durationMin !== undefined) {
      entry.durationMin = option.durationMin;
    }
    if (option.costMinor !== undefined) {
      entry.costMinor = option.costMinor;
    }
    if (option.costCurrency !== undefined) {
      entry.costCurrency = option.costCurrency;
    }
    if (option.bookingUrl !== undefined) {
      entry.source = option.bookingUrl;
    }
    if (combinedNote !== undefined) {
      entry.note = combinedNote;
    }
    actions.push({ op: "entry.add", entry });
  }

  const {
    trip: applied,
    proposal,
    previewChanges,
  } = await agent.proposeSuggestion(
    tripId,
    revision,
    {
      title: resolvedTitle,
      authorLabel: agentName,
      targetDayId: dayId,
      actions,
      ...(rationale === undefined ? {} : { rationale }),
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_propose_flight_options",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: resolvedTitle,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    revision: applied.revision,
    proposalId: proposal.id,
    title: proposal.title,
    optionCount: parsedOptions.length,
    ...(parentId !== undefined ? { groupId: parentId } : {}),
    appendedToExistingGroup: existingGroupId !== undefined,
    reusedPlaces: reusedExistingPlaces,
    reusedExistingPlaces,
    createdPlaces,
    previewSummary: previewChanges.map((item) => item.summary),
    author: attribution.author,
    authorLabel: attribution.authorLabel,
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleProposePlaces(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const dayId = optionalString(record, "dayId");
  const titleArg = optionalString(record, "title");
  const rationale = optionalString(record, "rationale");
  const asIdeasArg = optionalBoolean(record, "asIdeas");
  const rawPlaces = requireArray(record, "places", 1, MAX_SUGGESTED_PLACES);
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;

  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  let dayTitle: string | undefined;
  if (dayId !== undefined) {
    const day = before.days.find((candidate) => candidate.id === dayId);
    if (day === undefined) {
      throw new Error(`Unknown day "${dayId}" in trip "${tripId}"`);
    }
    dayTitle = day.title;
  }
  const resolvedTitle =
    titleArg?.trim() ||
    (dayTitle !== undefined ? `Suggested places · ${dayTitle}` : "Suggested places");

  const parsedPlaces = rawPlaces.map((item, index) => {
    const placeItem = asRecord(item, `Argument "places[${index}]"`);
    const rawKind = optionalString(placeItem, "kind") ?? "visit";
    if (!SUGGESTED_PLACE_KIND_SET.has(rawKind)) {
      throw new Error(
        `Argument "places[${index}].kind" must be one of ${SUGGESTED_PLACE_KIND_VALUES.join(", ")}`,
      );
    }
    return {
      name: requireString(placeItem, "name"),
      lat: optionalNumber(placeItem, "lat"),
      lon: optionalNumber(placeItem, "lon"),
      address: optionalString(placeItem, "address"),
      kind: rawKind as "visit" | "meal" | "note",
      time: optionalString(placeItem, "time"),
      durationMin: optionalInteger(placeItem, "durationMin"),
      costMinor: optionalInteger(placeItem, "costMinor"),
      costCurrency: optionalString(placeItem, "costCurrency"),
      bookingUrl: optionalString(placeItem, "bookingUrl"),
      note: optionalString(placeItem, "note"),
    };
  });

  const existingPlaceIds = new Set(before.places.map((place) => place.id));
  const placesPool = before.places.map((place) => ({ ...place }));
  const actions: Action[] = [];
  let addedPlaces = 0;
  let reusedPlaces = 0;
  const unlocatedPlaces: Array<{ id: string; name: string }> = [];
  const unlocatedPlaceIds = new Set<string>();
  const geocodeState = createAutoGeocodeState(before, dayId, api.fetchImpl);

  for (const item of parsedPlaces) {
    const geocodedCandidate = await resolveMissingPlaceCoords(
      geocodeState,
      placesPool,
      existingPlaceIds,
      actions,
      {
        name: item.name,
        ...(item.address === undefined ? {} : { address: item.address }),
        ...(item.lat === undefined ? {} : { lat: item.lat }),
        ...(item.lon === undefined ? {} : { lon: item.lon }),
      },
    );
    const resolved = resolvePlaceForAction(placesPool, actions, {
      name: item.name,
      ...geocodedCandidate,
    });
    recordIfUnlocated(placesPool, resolved.placeId, unlocatedPlaceIds, unlocatedPlaces);
    if (resolved.reused) {
      reusedPlaces += 1;
    } else {
      addedPlaces += 1;
    }

    const isIdea = asIdeasArg ?? (dayId === undefined || item.time === undefined);
    const entry: Entry = {
      id: globalThis.crypto.randomUUID(),
      kind: item.kind,
      title: item.name.trim(),
      placeId: resolved.placeId,
    };
    if (dayId !== undefined) {
      entry.dayId = dayId;
    }
    if (isIdea) {
      entry.isIdea = true;
    }
    if (item.time !== undefined) {
      entry.time = item.time;
    }
    if (item.durationMin !== undefined) {
      entry.durationMin = item.durationMin;
    }
    if (item.costMinor !== undefined) {
      entry.costMinor = item.costMinor;
    }
    if (item.costCurrency !== undefined) {
      entry.costCurrency = item.costCurrency;
    }
    if (item.bookingUrl !== undefined) {
      entry.source = item.bookingUrl;
    }
    if (item.note !== undefined) {
      entry.note = item.note;
    }
    actions.push({ op: "entry.add", entry });
  }

  const {
    trip: applied,
    proposal,
    previewChanges,
  } = await agent.proposeSuggestion(
    tripId,
    revision,
    {
      title: resolvedTitle,
      authorLabel: agentName,
      actions,
      ...(dayId === undefined ? {} : { targetDayId: dayId }),
      ...(rationale === undefined ? {} : { rationale }),
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_propose_places",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: resolvedTitle,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    revision: applied.revision,
    proposalId: proposal.id,
    title: proposal.title,
    addedPlaces,
    reusedPlaces,
    previewSummary: previewChanges.map((item) => item.summary),
    author: attribution.author,
    authorLabel: attribution.authorLabel,
  };
  if (unlocatedPlaces.length > 0) {
    result.unlocatedPlaces = unlocatedPlaces;
    result.unlocatedNote = UNLOCATED_PLACES_NOTE;
  }
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleLocatePlaces(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const dayId = optionalString(record, "dayId");
  const rawPlaceIds = record.placeIds;
  let placeIds: string[] | undefined;
  if (rawPlaceIds !== undefined) {
    if (!Array.isArray(rawPlaceIds) || rawPlaceIds.some((item) => typeof item !== "string")) {
      throw new Error('Argument "placeIds" must be an array of strings');
    }
    placeIds = rawPlaceIds;
  }
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;

  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);
  if (dayId !== undefined && !before.days.some((candidate) => candidate.id === dayId)) {
    throw new Error(`Unknown day "${dayId}" in trip "${tripId}"`);
  }

  const { located, failed } = await locateUnlocatedPlaces(before, {
    ...(dayId === undefined ? {} : { dayId }),
    ...(placeIds === undefined ? {} : { placeIds }),
    fetchImpl: api.fetchImpl,
    timeoutMs: AUTO_GEOCODE_TIMEOUT_MS,
  });

  if (located.length === 0) {
    const result: Record<string, unknown> = {
      tripId: before.id,
      revision: before.revision,
      locatedCount: 0,
      located: [],
      failed,
    };
    if (includeTrip) {
      result.trip = before;
    }
    return result;
  }

  const actions: Action[] = located.map((item) => ({
    op: "place.edit",
    id: item.placeId,
    fields: {
      lat: item.lat,
      lon: item.lon,
      ...(item.address !== undefined ? { address: item.address } : {}),
    },
  }));
  const label = `Locate ${located.length} place${located.length === 1 ? "" : "s"}`;
  const saved = await agent.apply({ tripId, revision, actions }, mutationMeta(agentName, label));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_locate_places",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label,
  });
  const result: Record<string, unknown> = {
    tripId: saved.id,
    revision: saved.revision,
    locatedCount: located.length,
    located,
    failed,
    ...attribution,
  };
  if (includeTrip) {
    result.trip = saved;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleListProposals(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const proposals = (trip.proposals ?? []).map((proposal) => {
    try {
      const previewTrip = propose(trip, {
        tripId: trip.id,
        revision: trip.revision,
        actions: proposal.actions,
      });
      const changes = describeChanges(trip, previewTrip);
      return {
        ...proposal,
        applicable: true,
        changes,
        summary: changes.length === 0 ? ["No changes"] : changes.map((item) => item.summary),
      };
    } catch (error) {
      return {
        ...proposal,
        applicable: false,
        changes: [],
        summary: [],
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
  return {
    tripId: trip.id,
    revision: trip.revision,
    count: proposals.length,
    proposals,
  };
}

async function handleDismissProposal(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const proposalId = requireString(record, "proposalId");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const applied = await agent.dismissProposal(
    tripId,
    revision,
    proposalId,
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_dismiss_proposal",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    proposalId,
    dismissed: true,
    changes: describeChanges(before, applied),
    summary: summarizeChanges(before, applied),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleUndo(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.undo(tripId, revision, mutationMeta(agentName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_undo",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const result: Record<string, unknown> = {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = restored;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleGetExpenses(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const spend = computeSpendSummary(trip);
  const balances = computeBalances(trip);
  return {
    tripId: trip.id,
    currency: trip.currency,
    spend,
    balances,
    settleUpText: formatSettleUpText(trip, balances),
  };
}

async function handleGetPassport(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  return {
    tripId: trip.id,
    passport: computePassportStats(trip),
  };
}

async function handleExportTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agent = createAgent(api.store);
  const json = await agent.exportTrip(tripId);
  return { tripId, json };
}

async function handleExportIcs(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const eventCount = countIcsEvents(trip);
  const result: Record<string, unknown> = {
    tripId,
    filename: sanitizeExportFilename(trip.title, "ics"),
    eventCount,
    ics: exportTripToIcs(trip),
  };
  if (eventCount === 0) {
    result.warning =
      "No calendar events exported because this trip has no dated/scheduled entries. Set trip.startDate or individual day/entry dates, then export again.";
  }
  return result;
}

async function handleOptimizeDayRoute(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const dayId = requireString(record, "dayId");
  const shouldPropose = optionalBoolean(record, "propose") ?? true;
  const requestedRevision =
    record.revision !== undefined ? requireRevision(record, "revision") : undefined;
  const explicitAgentName = optionalString(record, "agentName")?.trim() || undefined;
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const opt = optimizeDayRoute(before, dayId);

  if (opt === null) {
    return {
      tripId: before.id,
      revision: before.revision,
      dayId,
      optimized: false,
      proposed: false,
      message: "Day order is already optimal or has fewer than two flexible mapped stops.",
    };
  }

  if (!shouldPropose) {
    return {
      tripId: before.id,
      revision: before.revision,
      optimized: true,
      proposed: false,
      ...opt,
    };
  }

  const proposal = buildRouteOptimizationProposal(opt);
  if (explicitAgentName !== undefined) {
    proposal.authorLabel = formatAgentActorLabel(explicitAgentName, api.ownerName);
  }
  const applied = await agent.apply(
    {
      tripId,
      revision: requestedRevision ?? before.revision,
      actions: [{ op: "proposal.add", proposal }],
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_optimize_day_route",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });

  const result: Record<string, unknown> = {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    optimized: true,
    proposed: true,
    proposalId: proposal.id,
    ...opt,
    ...attribution,
  };
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleGetReadiness(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const todayIso = optionalString(record, "todayIso") ?? new Date().toISOString().slice(0, 10);

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const bookingRadar = computeBookingRadar(trip, todayIso);
  const checklist = trip.checklist ?? [];
  const existingTexts = new Set(checklist.map((item) => normalizeFold(item.text)));
  const suggestedPrepItems = generatePrepChecklist(trip, todayIso).filter(
    (item) => !existingTexts.has(normalizeFold(item.text)),
  );
  const suggestedPackingItems = generatePackingChecklist(trip).filter(
    (item) => !existingTexts.has(normalizeFold(item.text)),
  );
  const daylightByDay = trip.days
    .filter((day) => day.kind !== "bucket")
    .map((day) => {
      const daylight = dayDaylight(trip, day);
      if (daylight === null) {
        return null;
      }
      return {
        dayId: day.id,
        title: day.title,
        date: dayDate(trip, day.id),
        daylight,
      };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);

  return {
    tripId: trip.id,
    revision: trip.revision,
    todayIso,
    bookingRadar,
    checklist,
    checklistSummary: summarizeChecklist(checklist),
    suggestedPrepItems,
    suggestedPackingItems,
    fieldCard: trip.fieldCard ?? null,
    daylightByDay,
  };
}

async function handleProposeChecklist(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const titleArg = optionalString(record, "title");
  const rationale = optionalString(record, "rationale");
  const rawItems = requireArray(record, "items", 1, MAX_PROPOSED_CHECKLIST_ITEMS);
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;

  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  const existingChecklist = before.checklist ?? [];
  const seenKeys = new Set(
    existingChecklist.map((item) => checklistDedupeKey(item.category, item.text)),
  );
  const usedIds = new Set(existingChecklist.map((item) => item.id));
  const actions: Action[] = [];
  let skippedDuplicates = 0;

  for (let index = 0; index < rawItems.length; index += 1) {
    const itemRecord = asRecord(rawItems[index], `Argument "items[${index}]"`);
    const text = requireString(itemRecord, "text").trim();
    const rawCategory = requireString(itemRecord, "category");
    if (!CHECKLIST_CATEGORY_SET.has(rawCategory)) {
      throw new Error(
        `Argument "items[${index}].category" must be one of ${CHECKLIST_CATEGORY_VALUES.join(", ")}`,
      );
    }
    const category = rawCategory as ChecklistCategory;
    const dueDate = optionalString(itemRecord, "dueDate");
    const entryId = optionalString(itemRecord, "entryId");
    const url = optionalString(itemRecord, "url");
    const quantity = optionalInteger(itemRecord, "quantity");
    if (quantity !== undefined && quantity < 1) {
      throw new Error(`Argument "items[${index}].quantity" must be a positive integer`);
    }
    const note = optionalString(itemRecord, "note");

    const key = checklistDedupeKey(category, text);
    if (seenKeys.has(key)) {
      skippedDuplicates += 1;
      continue;
    }
    seenKeys.add(key);

    const item: ChecklistItem = {
      id: generateChecklistId(category, usedIds),
      text,
      category,
      done: false,
      ...(dueDate === undefined ? {} : { dueDate }),
      ...(entryId === undefined ? {} : { entryId }),
      ...(url === undefined ? {} : { url }),
      ...(quantity === undefined ? {} : { quantity }),
      ...(note === undefined ? {} : { note }),
    };
    actions.push({ op: "checklist.add", item });
  }

  if (actions.length === 0) {
    return {
      tripId: before.id,
      revision: before.revision,
      proposed: false,
      addedCount: 0,
      skippedDuplicates,
      message: "All proposed checklist items already exist on this trip.",
    };
  }

  const resolvedTitle =
    titleArg?.trim() ||
    `Suggested checklist · ${actions.length} item${actions.length === 1 ? "" : "s"}`;
  const {
    trip: applied,
    proposal,
    previewChanges,
  } = await agent.proposeSuggestion(
    tripId,
    revision,
    {
      title: resolvedTitle,
      authorLabel: agentName,
      actions,
      ...(rationale === undefined ? {} : { rationale }),
    },
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_propose_checklist",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: resolvedTitle,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    revision: applied.revision,
    proposed: true,
    proposalId: proposal.id,
    title: proposal.title,
    addedCount: actions.length,
    skippedDuplicates,
    previewSummary: previewChanges.map((item) => item.summary),
    author: attribution.author,
    authorLabel: attribution.authorLabel,
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleRealityCheck(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const todayIso = optionalString(record, "todayIso") ?? new Date().toISOString().slice(0, 10);
  const staleDays =
    typeof record.staleDays === "number" && Number.isFinite(record.staleDays)
      ? record.staleDays
      : undefined;
  const rawSeverity = optionalString(record, "severity") ?? "all";
  if (!REALITY_SEVERITY_SET.has(rawSeverity)) {
    throw new Error('Argument "severity" must be one of "all" or "problems"');
  }
  const severity = rawSeverity as "all" | "problems";
  const limit = optionalInteger(record, "limit");
  if (limit !== undefined && limit <= 0) {
    throw new Error('Argument "limit" must be a positive integer');
  }

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const check = runPreFlightRealityCheck(trip, {
    todayIso,
    ...(staleDays !== undefined ? { staleDays } : {}),
  });

  const counts = {
    total: check.issues.length,
    error: 0,
    warn: 0,
    info: 0,
  };
  for (const issue of check.issues) {
    counts[issue.severity] += 1;
  }

  const filtered =
    severity === "problems"
      ? check.issues.filter((issue) => issue.severity === "error" || issue.severity === "warn")
      : check.issues;
  const issues = limit !== undefined ? filtered.slice(0, limit) : filtered;
  const truncatedCount = Math.max(0, filtered.length - issues.length);

  return {
    tripId: trip.id,
    revision: trip.revision,
    todayIso,
    staleDays: staleDays ?? 90,
    severity,
    counts,
    truncatedCount,
    summary: check.summary,
    issues,
  };
}

async function handleExportGpx(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  return {
    tripId,
    filename: sanitizeExportFilename(trip.title, "gpx"),
    waypointCount: countGpxWaypoints(trip),
    gpx: exportTripToGpx(trip),
  };
}

async function handleGetCountryGuide(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = optionalString(record, "tripId");
  const countryQuery = optionalString(record, "country");
  if (tripId === undefined && countryQuery === undefined) {
    throw new Error("Provide tripId, country, or both.");
  }
  const countries =
    tripId !== undefined ? detectTripCountries(await createAgent(api.store).read(tripId)) : [];
  if (countryQuery !== undefined) {
    const matched = findCountryGuide(countryQuery);
    return {
      ...(tripId !== undefined ? { tripId } : {}),
      country: matched ?? null,
      countries: matched !== undefined ? [matched] : countries,
    };
  }
  return {
    ...(tripId !== undefined ? { tripId } : {}),
    countries,
  };
}

async function handleImportTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const json = requireString(record, "json");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const agent = agentFor(api, args);
  const trip = await agent.importTrip(json, mutationMeta(agentName));
  const graph = await persistAgentRootGraph(api, trip, agentName);
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_import_trip",
    tripId: trip.id,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const createdSync = await api.sync?.onTripCreated?.(trip);
  return {
    trip,
    ...attribution,
    ...(createdSync === undefined
      ? {}
      : {
          shareLink: createdSync.shareLink,
          ...(createdSync.ownerShareLink === undefined
            ? {}
            : { openInWaybookUrl: createdSync.ownerShareLink }),
        }),
  };
}

async function handleGetGaps(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const filter = parseGapFilter(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const allGaps = timelineGaps(trip);
  const items = allGaps
    .filter((gap) => gapMatchesFilter(gap, filter))
    .map((gap) => enrichGapContext(trip, gap));
  return {
    tripId,
    filter,
    warnCount: warnGapCount(allGaps),
    unbookedCount: unbookedGapCount(allGaps),
    items,
  };
}

async function handleCheckDraftClashes(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const draft = asRecord(record.draft, 'Argument "draft"') as unknown as Partial<Entry>;
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const clashes = checkDraftClashes(trip, draft);
  return { tripId, clashes };
}

async function handlePreviewDetour(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const candidate = parseDetourCandidate(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const slots = previewDetour(trip, candidate);
  return { tripId, slots };
}

async function handlePreviewRouteBranch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const input = parseRouteBranchInput(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const preview = previewRouteBranch(trip, input);
  return { tripId, label: formatBranchLabel(input.stops), preview };
}

async function handleApplyRouteBranch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const input = parseRouteBranchInput(record);
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  const preview = previewRouteBranch(before, input);
  if (preview === null) {
    throw new Error("Route branch preview failed; check mode, stops, fromDayId and rejoinDayId");
  }
  const graphBefore = await agent.getHistoryGraph(tripId);
  const branchName = uniqueBranchName(graphBefore, formatBranchLabel(input.stops));
  const attributionMeta = mutationMeta(agentName);
  await agent.forkBranch(tripId, branchName, undefined, attributionMeta);
  const actions = buildRouteBranchActions(before, preview, input);
  const batch: Batch = {
    tripId,
    revision: before.revision,
    actions,
  };
  const applied = await agent.apply(batch, mutationMeta(agentName, branchName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_apply_route_branch",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: branchName,
  });
  const result: Record<string, unknown> = {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    branchName,
    ...attribution,
    changes: describeChanges(before, applied),
    summary: summarizeChanges(before, applied),
  };
  if (includeTrip) {
    result.trip = applied;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleGetHistory(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const includeSnapshots = optionalBoolean(record, "includeSnapshots") === true;
  const agent = createAgent(api.store);
  const graph = await agent.getHistoryGraph(tripId);
  const nodes = listUndoTimeline(graph).map((node) => stripUndoSnapshot(node, includeSnapshots));
  return {
    tripId,
    headId: graph.headId,
    mainBranch: graph.mainBranch,
    activeBranch: activeBranchForGraph(graph),
    branches: graph.branches,
    nodes,
  };
}

async function handleCheckpoint(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const label = requireString(record, "label");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const agent = agentFor(api, args);
  const graph = await agent.checkpoint(tripId, label, mutationMeta(agentName));
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_checkpoint",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label,
  });
  return { tripId, label, ...attribution };
}

async function handleForkBranch(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const name = requireString(record, "name");
  const fromNodeId = optionalString(record, "fromNodeId");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const agent = agentFor(api, args);
  const graph = await agent.forkBranch(tripId, name, fromNodeId, mutationMeta(agentName));
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_fork_branch",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: name,
  });
  return { tripId, name, ...attribution };
}

async function handleCheckout(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const nodeId = requireString(record, "nodeId");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.checkout(tripId, revision, nodeId, mutationMeta(agentName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_checkout",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const result: Record<string, unknown> = {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = restored;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleCompareBranches(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const leftNodeId = requireString(record, "leftNodeId");
  const rightNodeId = requireString(record, "rightNodeId");
  const agent = createAgent(api.store);
  const deltas = await agent.compareBranches(tripId, leftNodeId, rightNodeId);
  return { tripId, leftNodeId, rightNodeId, ...deltas };
}

async function handleUndoLastAgent(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);
  const includeTrip = optionalBoolean(record, "includeTrip") === true;
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.undoLastAgent(tripId, revision, mutationMeta(agentName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_undo_last_agent",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  const result: Record<string, unknown> = {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    ...attribution,
  };
  if (includeTrip) {
    result.trip = restored;
  }
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function applyOptionalSyncIdentity(
  api: WaybookToolApi,
  record: Record<string, unknown>,
): Promise<string | undefined> {
  const ownerName = optionalString(record, "ownerName");
  const agentName = optionalString(record, "agentName");
  if ((ownerName !== undefined || agentName !== undefined) && api.setIdentity !== undefined) {
    const updated = await api.setIdentity({
      ...(ownerName === undefined ? {} : { ownerName }),
      ...(agentName === undefined ? {} : { agentName }),
    });
    return updated.actorLabel;
  }
  return currentActorLabel(api);
}

async function handleJoinTrip(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const shareLink = requireString(record, "shareLink");
  const relayUrl = optionalString(record, "relayUrl");
  const actorLabel = await applyOptionalSyncIdentity(api, record);
  const sync = requireSyncApi(api);
  const summary = await sync.joinTrip({
    shareLink,
    ...(relayUrl === undefined ? {} : { relayUrl }),
  });
  return actorLabel !== undefined ? { ...summary, actorLabel } : summary;
}

async function handleEnableSync(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const relayUrl = optionalString(record, "relayUrl");
  const actorLabel = await applyOptionalSyncIdentity(api, record);
  const sync = requireSyncApi(api);
  const summary = await sync.enableSync({
    tripId,
    ...(relayUrl === undefined ? {} : { relayUrl }),
  });
  return actorLabel !== undefined ? { ...summary, actorLabel } : summary;
}

async function handleSyncStatus(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = optionalString(record, "tripId");
  const sync = requireSyncApi(api);
  const trips = sync.getStatus(tripId);
  const actorLabel = currentActorLabel(api);
  return {
    count: trips.length,
    trips,
    ...(actorLabel === undefined ? {} : { actorLabel }),
  };
}

async function handleSyncNow(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = optionalString(record, "tripId");
  const sync = requireSyncApi(api);
  const trips = await sync.syncNow(tripId);
  return { count: trips.length, trips };
}

async function handleDisableSync(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revokeForEveryone = optionalBoolean(record, "revokeForEveryone") ?? false;
  const sync = requireSyncApi(api);
  if (revokeForEveryone) {
    if (sync.stopSharingForEveryone === undefined) {
      throw new Error(
        "This Waybook sync runtime does not support revoking a shared trip for everyone.",
      );
    }
    await sync.stopSharingForEveryone(tripId);
    return { tripId, disabled: true, revokedForEveryone: true };
  }
  await sync.disableSync(tripId);
  return { tripId, disabled: true, revokedForEveryone: false };
}

function sanitizeAttachmentName(raw: string): string {
  const base = raw.replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = "";
  for (let i = 0; i < base.length; i += 1) {
    const code = base.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += base[i];
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) {
    return "attachment";
  }
  return trimmed.length > 200 ? trimmed.slice(0, 200) : trimmed;
}

function normalizeAttachmentMime(mimeType: string): string {
  return mimeType.split(";", 1)[0].trim().toLowerCase();
}

function decodeBase64Content(raw: string): {
  bytes: Uint8Array<ArrayBuffer>;
  dataUrlMime?: string;
} {
  const trimmed = raw.trim();
  let dataUrlMime: string | undefined;
  let base64Part = trimmed;

  if (/^data:/i.test(trimmed)) {
    const match = DATA_URL_BASE64_PATTERN.exec(trimmed);
    if (match === null) {
      throw new Error("Invalid data URL in contentBase64: expected data:<mime>;base64,<data>");
    }
    const rawMime = match[1]?.trim().toLowerCase();
    if (rawMime) {
      dataUrlMime = rawMime;
    }
    base64Part = match[2];
  }

  const cleaned = base64Part.replace(WHITESPACE_PATTERN, "");
  if (cleaned.length === 0) {
    throw new Error("Attachment contentBase64 is empty and cannot be uploaded.");
  }

  let padding = 0;
  if (cleaned.endsWith("==")) {
    padding = 2;
  } else if (cleaned.endsWith("=")) {
    padding = 1;
  }
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4) - padding;
  if (estimatedBytes > MAX_VAULT_FILE_BYTES) {
    throw new Error(
      `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(estimatedBytes)}).`,
    );
  }

  let binary: string;
  try {
    binary = atob(cleaned);
  } catch {
    throw new Error("Invalid base64 data in contentBase64.");
  }

  if (binary.length === 0) {
    throw new Error("File is empty and cannot be saved.");
  }
  if (binary.length > MAX_VAULT_FILE_BYTES) {
    throw new Error(
      `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(binary.length)}).`,
    );
  }

  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return {
    bytes,
    ...(dataUrlMime === undefined ? {} : { dataUrlMime }),
  };
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += BASE64_ENCODE_CHUNK_BYTES) {
    const end = Math.min(offset + BASE64_ENCODE_CHUNK_BYTES, bytes.length);
    let chunk = "";
    for (let i = offset; i < end; i += 1) {
      chunk += String.fromCharCode(bytes[i]);
    }
    parts.push(chunk);
  }
  return btoa(parts.join(""));
}

function sortAttachments<T extends { addedAt: string; id: string }>(items: T[]): T[] {
  return items.slice().sort((a, b) => {
    const cmp = a.addedAt.localeCompare(b.addedAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

function toManifestAttachment(meta: VaultAttachmentMeta): TripAttachment {
  return {
    id: meta.id,
    entryId: meta.entryId,
    name: meta.name,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
    addedAt: meta.addedAt,
    ...(meta.addedBy === undefined ? {} : { addedBy: meta.addedBy }),
  };
}

async function handleListAttachments(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const entryId = optionalString(record, "entryId");

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);

  const manifestItems = (trip.attachments ?? []).filter(
    (item) => entryId === undefined || item.entryId === entryId,
  );
  const localItems = api.vault
    ? entryId !== undefined
      ? await api.vault.listByEntry(tripId, entryId)
      : await api.vault.listByTrip(tripId)
    : [];

  const localIds = new Set(localItems.map((item) => item.id));
  const merged = new Map<
    string,
    TripAttachment & { hasLocalBlob: boolean; inTripManifest: boolean }
  >();

  for (const item of manifestItems) {
    merged.set(item.id, {
      ...item,
      hasLocalBlob: localIds.has(item.id),
      inTripManifest: true,
    });
  }
  for (const item of localItems) {
    if (!merged.has(item.id)) {
      merged.set(item.id, {
        ...toManifestAttachment(item),
        hasLocalBlob: true,
        inTripManifest: false,
      });
    }
  }

  const attachments = sortAttachments(Array.from(merged.values()));
  return {
    tripId,
    count: attachments.length,
    attachments,
  };
}

async function handleUploadAttachment(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const entryId = requireString(record, "entryId");
  const explicitName = optionalString(record, "name")?.trim() || undefined;
  const explicitMime = optionalString(record, "mimeType")?.trim() || undefined;
  const contentBase64 = optionalString(record, "contentBase64");
  const filePath = optionalString(record, "filePath");

  const hasBase64 = contentBase64 !== undefined;
  const hasFilePath = filePath !== undefined;
  if (hasBase64 === hasFilePath) {
    throw new Error("Provide exactly one of contentBase64 or filePath.");
  }
  if (hasFilePath && typeof api.readLocalFile !== "function") {
    throw new Error(LOCAL_FILE_PATH_HTTP_ERROR);
  }
  if (api.vault === undefined && api.sync?.uploadAttachment === undefined) {
    throw new Error(
      "Attachment storage is not configured in this Waybook runtime (missing vault and relay upload).",
    );
  }

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  if (!before.entries.some((entry) => entry.id === entryId)) {
    throw new Error(`Unknown entry "${entryId}" in trip "${tripId}"`);
  }

  const existingIds = new Set<string>();
  for (const item of before.attachments ?? []) {
    if (item.entryId === entryId) {
      existingIds.add(item.id);
    }
  }
  if (api.vault !== undefined) {
    const localExisting = await api.vault.listByEntry(tripId, entryId);
    for (const item of localExisting) {
      existingIds.add(item.id);
    }
  }
  if (existingIds.size >= MAX_VAULT_FILES_PER_ENTRY) {
    throw new Error(
      `This stop already has ${MAX_VAULT_FILES_PER_ENTRY} attachments. Remove one before adding another.`,
    );
  }

  let bytes: Uint8Array<ArrayBuffer>;
  let name: string;
  let dataUrlMime: string | undefined;

  if (hasBase64 && contentBase64 !== undefined) {
    if (!explicitName) {
      throw new Error('Argument "name" is required when uploading with contentBase64.');
    }
    const decoded = decodeBase64Content(contentBase64);
    bytes = decoded.bytes;
    dataUrlMime = decoded.dataUrlMime;
    name = sanitizeAttachmentName(explicitName);
  } else {
    if (filePath === undefined || filePath.trim().length === 0) {
      throw new Error('Argument "filePath" must be a non-empty string.');
    }
    const readLocalFile = api.readLocalFile;
    if (typeof readLocalFile !== "function") {
      throw new Error(
        "Reading local filePath is only supported in local stdio waybook-mcp. Pass contentBase64 instead.",
      );
    }
    const file = await readLocalFile(filePath);
    if (file.bytes.byteLength <= 0) {
      throw new Error("File is empty and cannot be saved.");
    }
    if (file.bytes.byteLength > MAX_VAULT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(file.bytes.byteLength)}).`,
      );
    }
    bytes = file.bytes;
    name = sanitizeAttachmentName(explicitName ?? file.name);
  }

  const candidateMime = explicitMime ?? dataUrlMime ?? inferVaultMimeType(name, bytes) ?? "";
  const mimeType = normalizeAttachmentMime(candidateMime);
  if (!ALLOWED_VAULT_MIME_SET.has(mimeType)) {
    throw new Error(
      `Unsupported file type "${candidateMime || "unknown"}". Allowed: ${ALLOWED_VAULT_MIME_TYPES.join(", ")}.`,
    );
  }

  const id = globalThis.crypto.randomUUID();
  const addedAt = new Date().toISOString();
  const addedBy = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);

  const attachment: TripAttachment = {
    id,
    entryId,
    name,
    mimeType,
    sizeBytes: bytes.byteLength,
    addedAt,
    addedBy,
  };

  let savedToVault = false;
  if (api.vault !== undefined) {
    await saveVaultAttachment(
      tripId,
      entryId,
      {
        id,
        addedAt,
        addedBy,
        name,
        type: mimeType,
        size: bytes.byteLength,
        blob: new Blob([bytes], { type: mimeType }),
      },
      api.vault,
    );
    savedToVault = true;
  }

  let uploadedToRelay = false;
  if (api.sync?.uploadAttachment !== undefined) {
    try {
      uploadedToRelay = await api.sync.uploadAttachment(tripId, id, bytes);
    } catch (error) {
      if (savedToVault && api.vault !== undefined) {
        await api.vault.delete(id).catch(() => undefined);
      }
      throw error;
    }
  }

  let applied: Trip;
  try {
    applied = await agent.apply(
      {
        tripId,
        revision,
        actions: [{ op: "attachment.add", attachment }],
      },
      mutationMeta(addedBy, `Attach ${name}`),
    );
  } catch (error) {
    if (savedToVault && api.vault !== undefined) {
      await api.vault.delete(id).catch(() => undefined);
    }
    if (uploadedToRelay && api.sync?.deleteAttachment !== undefined) {
      await api.sync.deleteAttachment(tripId, id).catch(() => undefined);
    }
    throw error;
  }

  const attribution = await attributionAfterMutation(agent, tripId, addedBy);
  const syncWarning = await bestEffortFlushSync(api, tripId);
  notifyMutation(api, {
    toolName: "waybook_upload_attachment",
    tripId,
    authorLabel: addedBy,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: `Attach ${name}`,
  });

  const result: Record<string, unknown> = {
    tripId: applied.id,
    revision: applied.revision,
    attachment,
    storedInVault: savedToVault,
    syncedToRelay: uploadedToRelay,
    ...attribution,
  };
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

async function handleGetAttachment(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const attachmentId = requireString(record, "attachmentId");
  const includeContent = optionalBoolean(record, "includeContent") === true;

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);

  const manifestMeta = trip.attachments?.find((item) => item.id === attachmentId);
  const rawLocal = api.vault ? await api.vault.get(attachmentId) : null;
  const localRecord = rawLocal !== null && rawLocal.tripId === tripId ? rawLocal : null;

  if (manifestMeta === undefined && localRecord === null) {
    throw new Error(`Unknown attachment "${attachmentId}" in trip "${tripId}"`);
  }

  const meta: TripAttachment = manifestMeta ?? toManifestAttachment(localRecord!);
  const result: Record<string, unknown> = {
    tripId,
    attachment: {
      ...meta,
      inTripManifest: manifestMeta !== undefined,
      hasLocalBlob: localRecord !== null,
    },
  };

  if (includeContent) {
    let bytes: Uint8Array<ArrayBuffer> | null = null;
    if (localRecord !== null) {
      const buf = new Uint8Array(await localRecord.blob.arrayBuffer());
      bytes = new Uint8Array(new ArrayBuffer(buf.byteLength));
      bytes.set(buf);
    } else if (api.sync?.downloadAttachment !== undefined) {
      const downloaded = await api.sync.downloadAttachment(tripId, attachmentId);
      if (downloaded !== null) {
        bytes = downloaded;
        if (api.vault !== undefined) {
          await api.vault
            .put({
              ...meta,
              tripId,
              sizeBytes: downloaded.byteLength,
              blob: new Blob([downloaded], { type: meta.mimeType }),
            })
            .catch(() => undefined);
          (result.attachment as Record<string, unknown>).hasLocalBlob = true;
        }
      }
    }

    if (bytes !== null) {
      result.contentAvailable = true;
      result.contentBase64 = encodeBytesToBase64(bytes);
    } else {
      result.contentAvailable = false;
    }
  }

  return result;
}

async function handleDeleteAttachment(api: WaybookToolApi, args: unknown): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const attachmentId = requireString(record, "attachmentId");
  const agentName = optionalAgentName(record, undefined, api.defaultAgentName, api.ownerName);

  await bestEffortSyncBeforeRead(api, tripId);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  const inManifest = before.attachments?.some((item) => item.id === attachmentId) ?? false;
  const rawLocal = api.vault ? await api.vault.get(attachmentId) : null;
  const inVault = rawLocal !== null && rawLocal.tripId === tripId;

  if (!inManifest && !inVault) {
    throw new Error(`Unknown attachment "${attachmentId}" in trip "${tripId}"`);
  }

  let nextRevision = before.revision;
  let attribution: MutationAttribution | undefined;
  let syncWarning: string | undefined;

  if (inManifest) {
    const applied = await agent.apply(
      {
        tripId,
        revision,
        actions: [{ op: "attachment.delete", id: attachmentId }],
      },
      mutationMeta(agentName, "Delete attachment"),
    );
    nextRevision = applied.revision;
    attribution = await attributionAfterMutation(agent, tripId, agentName);
    syncWarning = await bestEffortFlushSync(api, tripId);
    notifyMutation(api, {
      toolName: "waybook_delete_attachment",
      tripId,
      authorLabel: agentName,
      nodeId: attribution.nodeId,
      branch: attribution.branch,
      label: "Delete attachment",
    });
  }

  let deletedFromVault = false;
  if (inVault && api.vault !== undefined) {
    try {
      await api.vault.delete(attachmentId);
      deletedFromVault = true;
    } catch {
      deletedFromVault = false;
    }
  }

  let deletedFromRelay = false;
  if (api.sync?.deleteAttachment !== undefined) {
    try {
      deletedFromRelay = await api.sync.deleteAttachment(tripId, attachmentId);
    } catch {
      deletedFromRelay = false;
    }
  }

  const result: Record<string, unknown> = {
    tripId,
    revision: nextRevision,
    attachmentId,
    removedFromManifest: inManifest,
    deletedFromVault,
    deletedFromRelay,
    ...(attribution === undefined ? {} : attribution),
  };
  if (syncWarning !== undefined) {
    result.syncWarning = syncWarning;
  }
  return result;
}

const TOOL_HANDLERS: Record<string, (api: WaybookToolApi, args: unknown) => Promise<unknown>> = {
  waybook_describe: handleDescribe,
  waybook_list_trips: handleListTrips,
  waybook_get_trip: handleGetTrip,
  waybook_get_day: handleGetDay,
  waybook_get_entries: handleGetEntries,
  waybook_list_places: handleListPlaces,
  waybook_search_places: handleSearchPlaces,
  waybook_locate_places: handleLocatePlaces,
  waybook_create_trip: handleCreateTrip,
  waybook_duplicate_trip: handleDuplicateTrip,
  waybook_remove_trip: handleRemoveTrip,
  waybook_resolve: handleResolve,
  waybook_query_summary: handleQuerySummary,
  waybook_preview_batch: handlePreviewBatch,
  waybook_apply_batch: handleApplyBatch,
  waybook_propose_batch: handleProposeBatch,
  waybook_propose_stay_options: handleProposeStayOptions,
  waybook_propose_flight_options: handleProposeFlightOptions,
  waybook_propose_places: handleProposePlaces,
  waybook_list_proposals: handleListProposals,
  waybook_dismiss_proposal: handleDismissProposal,
  waybook_undo: handleUndo,
  waybook_get_expenses: handleGetExpenses,
  waybook_get_passport: handleGetPassport,
  waybook_export_trip: handleExportTrip,
  waybook_export_ics: handleExportIcs,
  waybook_export_gpx: handleExportGpx,
  waybook_get_country_guide: handleGetCountryGuide,
  waybook_optimize_day_route: handleOptimizeDayRoute,
  waybook_get_readiness: handleGetReadiness,
  waybook_propose_checklist: handleProposeChecklist,
  waybook_reality_check: handleRealityCheck,
  waybook_import_trip: handleImportTrip,
  waybook_get_gaps: handleGetGaps,
  waybook_check_draft_clashes: handleCheckDraftClashes,
  waybook_preview_detour: handlePreviewDetour,
  waybook_preview_route_branch: handlePreviewRouteBranch,
  waybook_apply_route_branch: handleApplyRouteBranch,
  waybook_get_history: handleGetHistory,
  waybook_checkpoint: handleCheckpoint,
  waybook_fork_branch: handleForkBranch,
  waybook_checkout: handleCheckout,
  waybook_compare_branches: handleCompareBranches,
  waybook_undo_last_agent: handleUndoLastAgent,
  waybook_join_trip: handleJoinTrip,
  waybook_enable_sync: handleEnableSync,
  waybook_sync_status: handleSyncStatus,
  waybook_sync_now: handleSyncNow,
  waybook_disable_sync: handleDisableSync,
  waybook_list_attachments: handleListAttachments,
  waybook_upload_attachment: handleUploadAttachment,
  waybook_get_attachment: handleGetAttachment,
  waybook_delete_attachment: handleDeleteAttachment,
};

// Executes one named Waybook tool against the supplied store API.
export async function executeWaybookTool(
  api: WaybookToolApi,
  name: string,
  args: unknown,
): Promise<unknown> {
  if (!Object.hasOwn(TOOL_HANDLERS, name)) {
    throw new Error(`Unknown tool "${name}"`);
  }
  return TOOL_HANDLERS[name](api, args);
}
