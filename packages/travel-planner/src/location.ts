// Client integration for Waybook's Amazon Location Service v2 Worker proxy.
// Automatically probes same-origin proxy availability, falls back to Photon
// when Amazon Location is unconfigured or daily-capped, and upgrades saved
// Amazon Location places to IntendedUse="Storage" before IndexedDB persistence.

import type { Action } from "./types.ts";
import { searchPhoton, type FoundPlace, type PhotonBias, type PhotonFetch } from "./photon.ts";

const LOCATION_STATUS_URL = "/api/location/status";
const AMAZON_LIGHT_STYLE_URL =
  "/api/maps/v2/styles/Standard/descriptor?color-scheme=Light&travel-modes=Transit";
const AMAZON_DARK_STYLE_URL =
  "/api/maps/v2/styles/Standard/descriptor?color-scheme=Dark&travel-modes=Transit";
const PLACES_SEARCH_URL = "/api/places/search";
const PLACES_SAVE_URL = "/api/places/save";
const AWS_PLACE_ID_PREFIX = "aws:";
export const HERE_ATTRIBUTION_URL = "https://www.here.com/";

const STATUS_CACHE_TTL_MS = 60_000;
const MAX_REMEMBERED_CANDIDATES = 200;
const MAX_CONFIRMED_PLACE_IDS = 500;
const COORD_KEY_DECIMALS = 6;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;

export type MapProvider = "amazon-location" | "openfreemap";

export interface LocationStatus {
  readonly enabled: boolean;
  readonly provider: "amazon-location" | "fallback";
  readonly region?: string;
}

export type BrowserFetch = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: BrowserFetch = (input, init) => fetch(input, init);

interface CachedStatus {
  readonly status: LocationStatus;
  readonly fetchedAt: number;
}

let cachedStatus: CachedStatus | null = null;
// Tracks recent SingleUse AWS search candidates by coordinate+name so any save
// flow (QuickSave, DetailsDrawer, LivingOutline, MaybePanel) upgrades them via
// /api/places/save (IntendedUse="Storage") once before persisting to IndexedDB.
const recentAwsCandidates = new Map<string, string>();
const recentBasemapPoiKeys = new Set<string>();
const confirmedAwsPlaceIds = new Set<string>();
const BASEMAP_POI_MATCH_METERS = 250;
const EARTH_RADIUS_METERS = 6_371_000;

function approxDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

// Marks a clicked basemap POI so saving it enriches its address and records
// IntendedUse="Storage" when the Amazon Location proxy is enabled.
export function rememberBasemapPoiForSave(place: {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
}): void {
  const key = candidateKey(place.lat, place.lon, place.name);
  recentBasemapPoiKeys.add(key);
  while (recentBasemapPoiKeys.size > MAX_REMEMBERED_CANDIDATES) {
    const oldest = recentBasemapPoiKeys.values().next().value;
    if (oldest === undefined) {
      break;
    }
    recentBasemapPoiKeys.delete(oldest);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function candidateKey(lat: number, lon: number, name: string): string {
  return `${lat.toFixed(COORD_KEY_DECIMALS)}:${lon.toFixed(COORD_KEY_DECIMALS)}:${name.trim().toLowerCase()}`;
}

function awsPlaceIdFromFoundId(id: string): string | null {
  if (!id.startsWith(AWS_PLACE_ID_PREFIX)) {
    return null;
  }
  const raw = id.slice(AWS_PLACE_ID_PREFIX.length).trim();
  return raw === "" ? null : raw;
}

function rememberAwsCandidate(place: FoundPlace): void {
  const placeId = awsPlaceIdFromFoundId(place.id);
  if (placeId === null) {
    return;
  }
  const key = candidateKey(place.lat, place.lon, place.name);
  if (recentAwsCandidates.has(key)) {
    recentAwsCandidates.delete(key);
  }
  recentAwsCandidates.set(key, placeId);
  while (recentAwsCandidates.size > MAX_REMEMBERED_CANDIDATES) {
    const oldest = recentAwsCandidates.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    recentAwsCandidates.delete(oldest);
  }
}

function rememberConfirmedPlaceId(placeId: string): void {
  if (confirmedAwsPlaceIds.has(placeId)) {
    return;
  }
  confirmedAwsPlaceIds.add(placeId);
  while (confirmedAwsPlaceIds.size > MAX_CONFIRMED_PLACE_IDS) {
    const oldest = confirmedAwsPlaceIds.values().next().value;
    if (oldest === undefined) {
      break;
    }
    confirmedAwsPlaceIds.delete(oldest);
  }
}

export function resetLocationClientState(): void {
  cachedStatus = null;
  recentAwsCandidates.clear();
  recentBasemapPoiKeys.clear();
  confirmedAwsPlaceIds.clear();
}

// Returns true when remote results came from HERE/Amazon Location (or the
// proxy is known enabled and results didn't fall back to Photon).
export function isUsingHereLocation(
  results?: ReadonlyArray<{ readonly id: string; readonly origin?: string }>,
): boolean {
  if (results !== undefined) {
    const remote = results.filter((item) => item.origin === undefined || item.origin === "remote");
    if (remote.length > 0) {
      return remote.some((item) => item.id.startsWith(AWS_PLACE_ID_PREFIX));
    }
  }
  return peekCachedLocationStatus()?.enabled === true;
}

// Synchronously returns the cached proxy status when fresh, or null before first probe.
export function peekCachedLocationStatus(nowMs: number = Date.now()): LocationStatus | null {
  if (cachedStatus !== null && nowMs - cachedStatus.fetchedAt < STATUS_CACHE_TTL_MS) {
    return cachedStatus.status;
  }
  return null;
}

export function amazonStyleUrlForFinish(finish: "light" | "dark"): string {
  return finish === "dark" ? AMAZON_DARK_STYLE_URL : AMAZON_LIGHT_STYLE_URL;
}

// Rewrites any direct AWS Geo Maps URL to the same-origin Worker proxy path.
export function rewriteAwsMapUrlToProxy(url: string): string {
  const match = /^https:\/\/maps\.geo\.[a-z]{2}-[a-z]+-\d\.(?:api\.aws|amazonaws\.com)\/(.*)$/.exec(
    url,
  );
  if (match === null) {
    return url;
  }
  return `/api/maps/${match[1]!}`;
}

function parseFoundPlace(raw: unknown): FoundPlace | null {
  if (!isRecord(raw)) {
    return null;
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const address = typeof raw.address === "string" ? raw.address.trim() : "";
  const lat = raw.lat;
  const lon = raw.lon;
  if (
    id === "" ||
    name === "" ||
    typeof lat !== "number" ||
    typeof lon !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < MIN_LAT ||
    lat > MAX_LAT ||
    lon < MIN_LON ||
    lon > MAX_LON
  ) {
    return null;
  }
  return { id, name, address, lat, lon, origin: "remote" };
}

// Probes GET /api/location/status to determine whether the Amazon Location
// Worker proxy is active and within its daily budget.
export async function probeLocationStatus(
  fetchImpl: BrowserFetch = defaultFetch,
  nowMs: number = Date.now(),
): Promise<LocationStatus> {
  if (
    fetchImpl === defaultFetch &&
    cachedStatus !== null &&
    nowMs - cachedStatus.fetchedAt < STATUS_CACHE_TTL_MS
  ) {
    return cachedStatus.status;
  }

  let status: LocationStatus = { enabled: false, provider: "fallback" };
  try {
    const response = await fetchImpl(LOCATION_STATUS_URL, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (response.ok) {
      const payload: unknown = await response.json();
      if (isRecord(payload) && payload.enabled === true) {
        status = {
          enabled: true,
          provider: "amazon-location",
          ...(typeof payload.region === "string" ? { region: payload.region } : {}),
        };
      }
    }
  } catch {
    status = { enabled: false, provider: "fallback" };
  }

  if (fetchImpl === defaultFetch) {
    cachedStatus = { status, fetchedAt: nowMs };
  }
  return status;
}

// Searches via the same-origin Amazon Location Worker proxy (/api/places/search)
// first, automatically falling back to Photon when the proxy is unconfigured,
// unavailable, rate-limited, or over its daily spend cap.
export async function searchRemotePlaces(
  query: string,
  bias?: PhotonBias,
  signal?: AbortSignal,
  fetchImpl: BrowserFetch = defaultFetch,
  photonFetchImpl?: PhotonFetch,
): Promise<FoundPlace[]> {
  const trimmed = query.trim();
  if (trimmed === "") {
    return [];
  }

  const shouldTryProxy =
    fetchImpl !== defaultFetch ||
    cachedStatus === null ||
    cachedStatus.status.enabled ||
    Date.now() - cachedStatus.fetchedAt >= STATUS_CACHE_TTL_MS;

  if (shouldTryProxy) {
    try {
      const response = await fetchImpl(PLACES_SEARCH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          query: trimmed,
          ...(bias === undefined ? {} : { bias }),
        }),
        ...(signal === undefined ? {} : { signal }),
      });

      if (response.ok) {
        const payload: unknown = await response.json();
        if (isRecord(payload) && Array.isArray(payload.results)) {
          const results: FoundPlace[] = [];
          for (const item of payload.results) {
            const parsed = parseFoundPlace(item);
            if (parsed !== null) {
              rememberAwsCandidate(parsed);
              results.push(parsed);
            }
          }
          if (fetchImpl === defaultFetch) {
            cachedStatus = {
              status: { enabled: true, provider: "amazon-location" },
              fetchedAt: Date.now(),
            };
          }
          return results;
        }
      } else if (
        (response.status === 404 || response.status === 503) &&
        fetchImpl === defaultFetch
      ) {
        cachedStatus = {
          status: { enabled: false, provider: "fallback" },
          fetchedAt: Date.now(),
        };
      }
      // Fall back to Photon on 404/429/502/503 or unexpected static response.
    } catch (error) {
      if (signal?.aborted === true) {
        throw error;
      }
      // Network or static-host error: fall back to Photon below.
    }
  }

  return searchPhoton(trimmed, photonFetchImpl, bias, signal);
}

// Upgrades a single Amazon Location placeId to IntendedUse="Storage" via the
// Worker proxy so persisted IndexedDB entries comply with AWS Service Terms.
async function confirmAwsPlaceStorage(
  placeId: string,
  fetchImpl: BrowserFetch = defaultFetch,
): Promise<FoundPlace | null> {
  const response = await fetchImpl(PLACES_SAVE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({ placeId }),
  });
  if (!response.ok) {
    return null;
  }
  const payload: unknown = await response.json();
  if (!isRecord(payload)) {
    return null;
  }
  return parseFoundPlace(payload.place);
}

// Inspects an outgoing Waybook action batch and upgrades any newly added place
// sourced from Amazon Location SingleUse search to IntendedUse="Storage".
export async function confirmActionsForAwsStorage(
  actions: readonly Action[],
  fetchImpl: BrowserFetch = defaultFetch,
): Promise<Action[]> {
  if (recentAwsCandidates.size === 0 && recentBasemapPoiKeys.size === 0) {
    return [...actions];
  }

  const next: Action[] = [];
  for (const action of actions) {
    if (
      action.op !== "place.add" ||
      typeof action.place.lat !== "number" ||
      typeof action.place.lon !== "number"
    ) {
      next.push(action);
      continue;
    }

    const key = candidateKey(action.place.lat, action.place.lon, action.place.name);
    let awsPlaceId = recentAwsCandidates.get(key);

    // Clicked basemap POIs don't have a PlaceId yet; resolve tightly near the
    // clicked coordinates to fetch the street address and record Storage intent.
    if (
      awsPlaceId === undefined &&
      recentBasemapPoiKeys.has(key) &&
      (fetchImpl !== defaultFetch || peekCachedLocationStatus()?.enabled === true)
    ) {
      recentBasemapPoiKeys.delete(key);
      try {
        const searchRes = await fetchImpl(PLACES_SEARCH_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            query: action.place.name,
            bias: { lat: action.place.lat, lon: action.place.lon },
          }),
        });
        if (searchRes.ok) {
          const payload: unknown = await searchRes.json();
          if (isRecord(payload) && Array.isArray(payload.results)) {
            for (const raw of payload.results) {
              const parsed = parseFoundPlace(raw);
              if (
                parsed !== null &&
                approxDistanceMeters(action.place.lat, action.place.lon, parsed.lat, parsed.lon) <=
                  BASEMAP_POI_MATCH_METERS
              ) {
                const matchedId = awsPlaceIdFromFoundId(parsed.id);
                if (matchedId !== null) {
                  awsPlaceId = matchedId;
                  break;
                }
              }
            }
          }
        }
      } catch {
        // Proceed with the clicked coordinates if enrichment fails transiently.
      }
    }

    if (awsPlaceId === undefined || confirmedAwsPlaceIds.has(awsPlaceId)) {
      next.push(action);
      continue;
    }

    try {
      const confirmed = await confirmAwsPlaceStorage(awsPlaceId, fetchImpl);
      if (confirmed !== null) {
        rememberConfirmedPlaceId(awsPlaceId);
        next.push({
          op: "place.add",
          place: {
            ...action.place,
            lat: confirmed.lat,
            lon: confirmed.lon,
            ...(action.place.address === undefined && confirmed.address !== ""
              ? { address: confirmed.address }
              : {}),
          },
        });
        continue;
      }
    } catch {
      // Do not discard the user's save action if the confirmation call fails transiently.
    }

    next.push(action);
  }
  return next;
}
