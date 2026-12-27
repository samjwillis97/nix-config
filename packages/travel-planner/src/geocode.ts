// City-aware Photon geocoding with distance sanity checks so agents and users
// can locate hotels and stops without ever dropping pins in the wrong city.
// Runs identically in browsers, Node, and Cloudflare Workers (zero Node built-ins).

import { distanceKm } from "./mapsLinks.ts";
import { searchPhoton, type FoundPlace, type PhotonBias, type PhotonFetch } from "./photon.ts";
import type { Id, Place, Trip } from "./types.ts";

export const DEFAULT_CITY_RADIUS_KM = 50;
const DEFAULT_GEOCODE_TIMEOUT_MS = 3500;
const CITY_BIAS_ZOOM = 12;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;
const DIACRITICS_PATTERN = /\p{Diacritic}/gu;
const NON_ALNUM_PATTERN = /[^\p{L}\p{N}]+/gu;
const DAY_TITLE_PREFIX_PATTERN =
  /^(?:day\s+\d+|transit|before|after|travel|fly|flight|ideas)\s*[·•:\-–—]\s*/i;
const PAREN_SUFFIX_PATTERN = /\s*\([^)]*\)\s*/g;
const ARROW_SPLIT_PATTERN = /\s*(?:→|->|=>)\s*/;
const NON_CITY_TITLE_WORDS = new Set([
  "departure",
  "arrival",
  "overnight train",
  "overnight",
  "sleeper train",
  "flight",
  "transit",
  "travel",
  "free day",
  "rest day",
  "untitled",
  "untitled day",
  "ideas",
]);

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface CityContext {
  cityName?: string;
  anchor?: GeoPoint;
}

export interface GeocodedPlaceResult {
  lat: number;
  lon: number;
  address?: string;
}

export interface UnlocatedTripPlace {
  placeId: Id;
  name: string;
  address?: string;
  dayId?: Id;
  entryIds: Id[];
}

export interface LocatedPlacePatch {
  placeId: Id;
  name: string;
  lat: number;
  lon: number;
  address?: string;
  dayId?: Id;
}

export interface LocatePlacesResult {
  located: LocatedPlacePatch[];
  failed: Array<{ placeId: Id; name: string; dayId?: Id }>;
}

function foldText(value: string): string {
  return value.normalize("NFD").replace(DIACRITICS_PATTERN, "").toLowerCase().trim();
}

function tokenize(value: string): string[] {
  return foldText(value)
    .split(NON_ALNUM_PATTERN)
    .filter((token) => token.length >= 2);
}

// Checks whether a Place carries finite, in-range geographic coordinates.
export function hasValidCoordinates(
  place: Pick<Place, "lat" | "lon"> | undefined | null,
): place is { lat: number; lon: number } {
  if (place === undefined || place === null) {
    return false;
  }
  const { lat, lon } = place;
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= MIN_LAT &&
    lat <= MAX_LAT &&
    lon >= MIN_LON &&
    lon <= MAX_LON
  );
}

// Extracts the most likely destination city name from a day title such as
// "Day 5 · Berlin", "Day 13 · Novi Sad → Belgrade", or "Day 21 · Istanbul (Departure)".
export function extractCityNameFromDayTitle(title: string): string | undefined {
  let cleaned = title.trim();
  while (DAY_TITLE_PREFIX_PATTERN.test(cleaned)) {
    cleaned = cleaned.replace(DAY_TITLE_PREFIX_PATTERN, "").trim();
  }
  cleaned = cleaned.replace(PAREN_SUFFIX_PATTERN, " ").replace(/\s+/g, " ").trim();
  if (cleaned === "") {
    return undefined;
  }

  const segments = cleaned
    .split(ARROW_SPLIT_PATTERN)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  if (segments.length === 0) {
    return undefined;
  }

  // Prefer the destination segment (last segment after →) unless it's a generic
  // transport label like "Overnight Train" (e.g. "Plovdiv → Overnight Train").
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const candidate = segments[index];
    if (!NON_CITY_TITLE_WORDS.has(foldText(candidate))) {
      return candidate;
    }
  }
  return undefined;
}

// Finds places referenced by trip entries that do not have valid coordinates yet.
export function findUnlocatedTripPlaces(
  trip: Trip,
  options: { dayId?: Id; placeIds?: ReadonlyArray<Id> } = {},
): UnlocatedTripPlace[] {
  const placeById = new Map<Id, Place>(trip.places.map((place) => [place.id, place]));
  const allowedPlaceIds =
    options.placeIds !== undefined ? new Set<Id>(options.placeIds) : undefined;
  const byPlaceId = new Map<Id, UnlocatedTripPlace>();

  const recordPlace = (placeId: Id | undefined, entryId: Id, dayId: Id | undefined): void => {
    if (placeId === undefined) {
      return;
    }
    if (allowedPlaceIds !== undefined && !allowedPlaceIds.has(placeId)) {
      return;
    }
    const place = placeById.get(placeId);
    if (place === undefined || hasValidCoordinates(place)) {
      return;
    }
    const existing = byPlaceId.get(placeId);
    if (existing !== undefined) {
      if (!existing.entryIds.includes(entryId)) {
        existing.entryIds.push(entryId);
      }
      if (existing.dayId === undefined && dayId !== undefined) {
        existing.dayId = dayId;
      }
      return;
    }
    byPlaceId.set(placeId, {
      placeId: place.id,
      name: place.name,
      ...(place.address !== undefined && place.address.trim() !== ""
        ? { address: place.address.trim() }
        : {}),
      ...(dayId === undefined ? {} : { dayId }),
      entryIds: [entryId],
    });
  };

  for (const entry of trip.entries) {
    if (options.dayId !== undefined && entry.dayId !== options.dayId) {
      continue;
    }
    recordPlace(entry.placeId, entry.id, entry.dayId);
    recordPlace(entry.toPlaceId, entry.id, entry.dayId);
  }

  // Also include explicitly requested placeIds even if not yet referenced by an entry.
  if (allowedPlaceIds !== undefined && options.dayId === undefined) {
    for (const placeId of allowedPlaceIds) {
      if (byPlaceId.has(placeId)) {
        continue;
      }
      const place = placeById.get(placeId);
      if (place !== undefined && !hasValidCoordinates(place)) {
        byPlaceId.set(placeId, {
          placeId: place.id,
          name: place.name,
          ...(place.address !== undefined && place.address.trim() !== ""
            ? { address: place.address.trim() }
            : {}),
          entryIds: [],
        });
      }
    }
  }

  return [...byPlaceId.values()];
}

async function safeSearchPhoton(
  query: string,
  fetchImpl: PhotonFetch | undefined,
  bias: PhotonBias | undefined,
  timeoutMs: number,
): Promise<FoundPlace[]> {
  const effectiveFetch =
    fetchImpl ??
    (typeof globalThis.fetch === "function"
      ? (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) =>
          globalThis.fetch(url, init)
      : undefined);
  if (effectiveFetch === undefined) {
    return [];
  }

  const controller = new AbortController();
  const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    return await searchPhoton(query, effectiveFetch, bias, controller.signal);
  } catch {
    return [];
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function findLocalAnchorForDay(trip: Trip, dayId: Id, cityName?: string): GeoPoint | undefined {
  const placeById = new Map<Id, Place>(trip.places.map((place) => [place.id, place]));
  const foldedCity = cityName !== undefined ? foldText(cityName) : "";

  const candidates: Array<{ point: GeoPoint; priority: number }> = [];
  const considerPlace = (placeId: Id | undefined, basePriority: number): void => {
    if (placeId === undefined) {
      return;
    }
    const place = placeById.get(placeId);
    if (place === undefined || !hasValidCoordinates(place)) {
      return;
    }
    const nameMatch =
      foldedCity !== "" &&
      (foldText(place.name).includes(foldedCity) ||
        foldText(place.address ?? "").includes(foldedCity));
    candidates.push({
      point: { lat: place.lat, lon: place.lon },
      priority: basePriority + (nameMatch ? 10 : 0),
    });
  };

  for (const entry of trip.entries) {
    if (entry.dayId !== dayId) {
      continue;
    }
    if (entry.kind === "leg") {
      // For arriving legs (e.g. AMS -> BER on Day 5 Berlin), toPlaceId is the day's city.
      considerPlace(entry.toPlaceId, 4);
      // Only consider origin if it matches the day's city name (avoid biasing Berlin to AMS).
      if (foldedCity !== "" && entry.placeId !== undefined) {
        const origin = placeById.get(entry.placeId);
        if (
          origin !== undefined &&
          hasValidCoordinates(origin) &&
          foldText(origin.name).includes(foldedCity)
        ) {
          candidates.push({ point: { lat: origin.lat, lon: origin.lon }, priority: 8 });
        }
      }
      continue;
    }
    considerPlace(entry.placeId, 6);
  }

  // Check any trip place whose name directly matches the city name (e.g. a saved "Berlin" place).
  if (foldedCity !== "") {
    for (const place of trip.places) {
      if (!hasValidCoordinates(place)) {
        continue;
      }
      if (foldText(place.name) === foldedCity) {
        candidates.push({ point: { lat: place.lat, lon: place.lon }, priority: 15 });
      }
    }
  }

  if (candidates.length === 0) {
    return undefined;
  }
  candidates.sort((left, right) => right.priority - left.priority);
  return candidates[0].point;
}

// Resolves a city name and geographic anchor for a day, caching city lookups across a batch.
export async function resolveCityContextForDay(
  trip: Trip,
  dayId: Id | undefined,
  options: {
    fetchImpl?: PhotonFetch;
    cityAnchorCache?: Map<string, GeoPoint | null>;
    timeoutMs?: number;
  } = {},
): Promise<CityContext> {
  if (dayId === undefined) {
    return {};
  }
  const day = trip.days.find((candidate) => candidate.id === dayId);
  if (day === undefined) {
    return {};
  }
  const cityName = extractCityNameFromDayTitle(day.title);
  const localAnchor = findLocalAnchorForDay(trip, dayId, cityName);
  if (localAnchor !== undefined) {
    return {
      ...(cityName === undefined ? {} : { cityName }),
      anchor: localAnchor,
    };
  }
  if (cityName === undefined) {
    return {};
  }

  const cacheKey = foldText(cityName);
  const cache = options.cityAnchorCache;
  if (cache !== undefined && cache.has(cacheKey)) {
    const cached = cache.get(cacheKey) ?? undefined;
    return { cityName, ...(cached === undefined ? {} : { anchor: cached }) };
  }

  // Bias city lookup slightly toward any nearby day anchor so ambiguous city names stay on-continent.
  const dayIndex = trip.days.findIndex((candidate) => candidate.id === dayId);
  let neighborBias: PhotonBias | undefined;
  for (const offset of [-1, 1, -2, 2]) {
    const neighbor = trip.days[dayIndex + offset];
    if (neighbor === undefined) {
      continue;
    }
    const anchor = findLocalAnchorForDay(trip, neighbor.id);
    if (anchor !== undefined) {
      neighborBias = { lat: anchor.lat, lon: anchor.lon, zoom: 5 };
      break;
    }
  }

  const results = await safeSearchPhoton(
    cityName,
    options.fetchImpl,
    neighborBias,
    options.timeoutMs ?? DEFAULT_GEOCODE_TIMEOUT_MS,
  );
  const best = results[0];
  const resolved: GeoPoint | null = best !== undefined ? { lat: best.lat, lon: best.lon } : null;
  cache?.set(cacheKey, resolved);
  return {
    cityName,
    ...(resolved === null ? {} : { anchor: resolved }),
  };
}

function scoreCandidate(
  candidate: FoundPlace,
  queryName: string,
  cityName: string | undefined,
  anchor: GeoPoint | undefined,
): number {
  const targetTokens = tokenize(queryName);
  const candidateText = foldText(`${candidate.name} ${candidate.address}`);
  const candidateName = foldText(candidate.name);
  let score = 0;

  if (candidateName === foldText(queryName)) {
    score += 100;
  }
  let matchedTokens = 0;
  for (const token of targetTokens) {
    if (candidateName.includes(token)) {
      score += 18;
      matchedTokens += 1;
    } else if (candidateText.includes(token)) {
      score += 8;
      matchedTokens += 1;
    }
  }
  if (targetTokens.length > 0 && matchedTokens === targetTokens.length) {
    score += 35;
  }
  if (cityName !== undefined && candidateText.includes(foldText(cityName))) {
    score += 20;
  }
  if (anchor !== undefined) {
    const km = distanceKm(anchor, candidate);
    score += Math.max(0, 25 - km * 0.5);
  }
  return score;
}

function selectBestCandidate(
  candidates: readonly FoundPlace[],
  name: string,
  cityName: string | undefined,
  anchor: GeoPoint | undefined,
  maxDistanceKm: number,
): FoundPlace | null {
  const foldedCity = cityName !== undefined ? foldText(cityName) : "";
  const eligible = candidates.filter((candidate) => {
    if (!hasValidCoordinates(candidate)) {
      return false;
    }
    if (anchor !== undefined) {
      return distanceKm(anchor, candidate) <= maxDistanceKm;
    }
    // Without a numeric anchor, require the city name in the match when a city is known.
    if (foldedCity !== "") {
      const text = foldText(`${candidate.name} ${candidate.address}`);
      return text.includes(foldedCity);
    }
    return true;
  });

  if (eligible.length === 0) {
    return null;
  }

  let best = eligible[0];
  let bestScore = scoreCandidate(best, name, cityName, anchor);
  for (let index = 1; index < eligible.length; index += 1) {
    const candidate = eligible[index];
    const score = scoreCandidate(candidate, name, cityName, anchor);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

// Geocodes one place via Photon using city context and a strict distance sanity cap.
// Never throws on network/offline errors — returns null when no confident match exists.
export async function geocodePlaceInCity(params: {
  name: string;
  address?: string;
  cityName?: string;
  anchor?: GeoPoint;
  fetchImpl?: PhotonFetch;
  maxDistanceKm?: number;
  timeoutMs?: number;
}): Promise<GeocodedPlaceResult | null> {
  const name = params.name.trim();
  if (name === "") {
    return null;
  }

  const cityName = params.cityName?.trim() || undefined;
  const anchor = params.anchor;
  const maxDistanceKm = params.maxDistanceKm ?? DEFAULT_CITY_RADIUS_KM;
  const timeoutMs = params.timeoutMs ?? DEFAULT_GEOCODE_TIMEOUT_MS;
  const bias: PhotonBias | undefined =
    anchor !== undefined ? { lat: anchor.lat, lon: anchor.lon, zoom: CITY_BIAS_ZOOM } : undefined;

  const queries: string[] = [];
  const foldedName = foldText(name);
  const foldedCity = cityName !== undefined ? foldText(cityName) : "";
  if (cityName !== undefined && !foldedName.includes(foldedCity)) {
    queries.push(`${name}, ${cityName}`);
  } else {
    queries.push(name);
  }

  const address = params.address?.trim() || "";
  if (address !== "") {
    const addressQuery =
      cityName !== undefined && !foldText(address).includes(foldedCity)
        ? `${address}, ${cityName}`
        : address;
    if (!queries.includes(addressQuery)) {
      queries.push(addressQuery);
    }
  }

  // Plain name fallback is only safe when anchored so we still enforce maxDistanceKm.
  if (anchor !== undefined && !queries.includes(name)) {
    queries.push(name);
  }

  for (const query of queries) {
    const results = await safeSearchPhoton(query, params.fetchImpl, bias, timeoutMs);
    const picked = selectBestCandidate(results, name, cityName, anchor, maxDistanceKm);
    if (picked !== null) {
      return {
        lat: picked.lat,
        lon: picked.lon,
        ...(picked.address.trim() !== "" ? { address: picked.address.trim() } : {}),
      };
    }
  }

  return null;
}

// Batch-locates unlocated places on a trip (or one day / explicit placeIds) using city-aware Photon search.
export async function locateUnlocatedPlaces(
  trip: Trip,
  options: {
    dayId?: Id;
    placeIds?: ReadonlyArray<Id>;
    fetchImpl?: PhotonFetch;
    maxDistanceKm?: number;
    timeoutMs?: number;
  } = {},
): Promise<LocatePlacesResult> {
  const targets = findUnlocatedTripPlaces(trip, {
    ...(options.dayId === undefined ? {} : { dayId: options.dayId }),
    ...(options.placeIds === undefined ? {} : { placeIds: options.placeIds }),
  });
  const cityAnchorCache = new Map<string, GeoPoint | null>();
  const dayContextCache = new Map<string, CityContext>();
  const located: LocatedPlacePatch[] = [];
  const failed: Array<{ placeId: Id; name: string; dayId?: Id }> = [];

  for (const target of targets) {
    let context: CityContext = {};
    if (target.dayId !== undefined) {
      const cached = dayContextCache.get(target.dayId);
      if (cached !== undefined) {
        context = cached;
      } else {
        context = await resolveCityContextForDay(trip, target.dayId, {
          fetchImpl: options.fetchImpl,
          cityAnchorCache,
          timeoutMs: options.timeoutMs,
        });
        dayContextCache.set(target.dayId, context);
      }
    }

    const result = await geocodePlaceInCity({
      name: target.name,
      address: target.address,
      cityName: context.cityName,
      anchor: context.anchor,
      fetchImpl: options.fetchImpl,
      maxDistanceKm: options.maxDistanceKm,
      timeoutMs: options.timeoutMs,
    });

    if (result !== null) {
      located.push({
        placeId: target.placeId,
        name: target.name,
        lat: result.lat,
        lon: result.lon,
        ...(target.address === undefined && result.address !== undefined
          ? { address: result.address }
          : {}),
        ...(target.dayId === undefined ? {} : { dayId: target.dayId }),
      });
    } else {
      failed.push({
        placeId: target.placeId,
        name: target.name,
        ...(target.dayId === undefined ? {} : { dayId: target.dayId }),
      });
    }
  }

  return { located, failed };
}
