import type { Place } from "./types.ts";

// Photon is used only after an explicit submit; this module never schedules a request.
export const PHOTON_ENDPOINT = "https://photon.komoot.io/api/";
export const PHOTON_LIMIT = 6;

const PHOTON_ACCEPT = "application/json";
const PHOTON_ATTRIBUTION_URL = "https://photon.komoot.io/";
const PHOTON_LOCATION_BIAS_SCALE = 0.5;
const MIN_BIAS_ZOOM = 1;
const MAX_BIAS_ZOOM = 18;
const DEFAULT_BIAS_ZOOM = 14;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;
const POINT_DECIMALS = 6;
const WHITESPACE = /\s+/g;
const DIACRITICS = /\p{Diacritic}/gu;
const EXACT_NAME_SCORE = 100;
const NAME_MATCH_SCORE = 60;
const NAME_PREFIX_SCORE = 20;
const ADDRESS_MATCH_SCORE = 10;
const ADDRESS_PREFIX_SCORE = 5;
const NETWORK_ERROR =
  "Could not reach Photon. Check your connection and try again.";
const PAYLOAD_ERROR = "Photon returned an unexpected response.";
const UNREADABLE_ERROR = "Photon returned an unreadable response.";

export type SearchOrigin = "local" | "remote";

export interface FoundPlace {
  id: string;
  name: string;
  address: string;
  lat: number;
  lon: number;
  origin: SearchOrigin;
}

export interface PhotonBias {
  lat: number;
  lon: number;
  zoom?: number;
  lang?: string;
}

export interface PhotonFetchInit {
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export interface PhotonFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  json(): Promise<unknown>;
}

export type PhotonFetch = (
  url: string,
  init: PhotonFetchInit,
) => Promise<PhotonFetchResponse>;

const browserFetch: PhotonFetch = (url, init) => fetch(url, init);

export function photonAttributionUrl(): string {
  return PHOTON_ATTRIBUTION_URL;
}

function validBiasCoordinates(bias: PhotonBias | undefined): boolean {
  if (bias === undefined) {
    return false;
  }
  return (
    Number.isFinite(bias.lat) &&
    Number.isFinite(bias.lon) &&
    bias.lat >= MIN_LAT &&
    bias.lat <= MAX_LAT &&
    bias.lon >= MIN_LON &&
    bias.lon <= MAX_LON
  );
}

function clampedBiasZoom(zoom: number | undefined): number {
  if (zoom === undefined || !Number.isFinite(zoom)) {
    return DEFAULT_BIAS_ZOOM;
  }
  const rounded = Math.round(zoom);
  return Math.min(MAX_BIAS_ZOOM, Math.max(MIN_BIAS_ZOOM, rounded));
}

// A non-empty query becomes one Photon URL capped at six results.
// Without a bias the URL stays byte-for-byte identical to the plain search URL.
export function buildPhotonUrl(
  query: string,
  bias?: PhotonBias,
): string | null {
  const normalized = query.trim().replace(WHITESPACE, " ");
  if (normalized === "") {
    return null;
  }
  const url = new URL(PHOTON_ENDPOINT);
  url.searchParams.set("q", normalized);
  url.searchParams.set("limit", String(PHOTON_LIMIT));
  if (bias === undefined || !validBiasCoordinates(bias)) {
    return url.toString();
  }
  url.searchParams.set("lat", String(bias.lat));
  url.searchParams.set("lon", String(bias.lon));
  url.searchParams.set("zoom", String(clampedBiasZoom(bias.zoom)));
  url.searchParams.set(
    "location_bias_scale",
    String(PHOTON_LOCATION_BIAS_SCALE),
  );
  const lang = bias.lang?.trim() ?? "";
  if (lang !== "") {
    url.searchParams.set("lang", lang);
  }
  return url.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readCoordinate(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function fold(value: string): string {
  return value.normalize("NFKD").replace(DIACRITICS, "").toLowerCase();
}

// Address lines omit anything already shown as the result name and drop duplicates.
function addressFrom(parts: ReadonlyArray<string>, name: string): string {
  const seen = new Set<string>([fold(name)]);
  const kept: string[] = [];
  for (const part of parts) {
    const text = part.trim();
    if (text === "") {
      continue;
    }
    const key = fold(text);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    kept.push(text);
  }
  return kept.join(", ");
}

function featureToPlace(feature: unknown): FoundPlace | null {
  if (
    !isRecord(feature) ||
    !isRecord(feature.geometry) ||
    !isRecord(feature.properties)
  ) {
    return null;
  }
  const coordinates = feature.geometry.coordinates;
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    return null;
  }
  const lon = readCoordinate(coordinates[0]);
  const lat = readCoordinate(coordinates[1]);
  if (
    lat === null ||
    lon === null ||
    lat < MIN_LAT ||
    lat > MAX_LAT ||
    lon < MIN_LON ||
    lon > MAX_LON
  ) {
    return null;
  }

  const properties = feature.properties;
  const named = readText(properties.name);
  const housenumber = readText(properties.housenumber);
  const street = readText(properties.street);
  const streetLine = [housenumber, street].filter(Boolean).join(" ");
  const postcode = readText(properties.postcode);
  const city = readText(properties.city);
  const cityLine = [postcode, city].filter(Boolean).join(" ");
  const district = readText(properties.district);
  const locality = readText(properties.locality);
  const state = readText(properties.state);
  const country = readText(properties.country);
  const fallbackName =
    streetLine ||
    city ||
    district ||
    locality ||
    readText(properties.county) ||
    state ||
    country;
  const name = named || fallbackName;
  if (name === "") {
    return null;
  }

  const address = addressFrom([streetLine, cityLine, state, country], name);
  const osmType = readText(properties.osm_type);
  const rawOsmId = properties.osm_id;
  const osmId =
    typeof rawOsmId === "number" && Number.isFinite(rawOsmId)
      ? String(rawOsmId)
      : readText(rawOsmId);
  const id =
    osmType !== "" && osmId !== ""
      ? `photon:${osmType}/${osmId}`
      : `photon:${lon.toFixed(POINT_DECIMALS)},${lat.toFixed(POINT_DECIMALS)}`;

  return { id, name, address, lat, lon, origin: "remote" };
}

// Photon GeoJSON features become flat results; malformed features are skipped.
export function parsePhotonResponse(payload: unknown): FoundPlace[] {
  if (!isRecord(payload) || !Array.isArray(payload.features)) {
    throw new Error(PAYLOAD_ERROR);
  }
  const results: FoundPlace[] = [];
  const seen = new Set<string>();
  for (const feature of payload.features) {
    if (results.length >= PHOTON_LIMIT) {
      break;
    }
    const place = featureToPlace(feature);
    if (place === null || seen.has(place.id)) {
      continue;
    }
    seen.add(place.id);
    results.push(place);
  }
  return results;
}

// Saved trip places with coordinates match every query token by name or address.
export function searchLocalPlaces(
  places: ReadonlyArray<Place>,
  query: string,
): FoundPlace[] {
  const foldedQuery = fold(query).trim();
  const terms = foldedQuery.split(WHITESPACE).filter(Boolean);
  if (terms.length === 0) {
    return [];
  }

  const ranked: Array<{ place: FoundPlace; score: number }> = [];
  const seen = new Set<string>();
  for (const place of places) {
    const lat = place.lat;
    const lon = place.lon;
    if (
      typeof lat !== "number" ||
      !Number.isFinite(lat) ||
      lat < MIN_LAT ||
      lat > MAX_LAT ||
      typeof lon !== "number" ||
      !Number.isFinite(lon) ||
      lon < MIN_LON ||
      lon > MAX_LON
    ) {
      continue;
    }
    const name = place.name.trim();
    if (name === "") {
      continue;
    }
    const address = (place.address ?? "").trim();
    const foldedName = fold(name);
    const foldedAddress = fold(address);
    const combined = `${foldedName} ${foldedAddress}`;
    if (!terms.every((term) => combined.includes(term))) {
      continue;
    }
    const id = `place:${place.id}`;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);

    const nameMatch = terms.every((term) => foldedName.includes(term));
    let score = nameMatch ? NAME_MATCH_SCORE : ADDRESS_MATCH_SCORE;
    if (foldedName === foldedQuery) {
      score += EXACT_NAME_SCORE;
    } else if (foldedName.startsWith(terms[0] ?? "")) {
      score += nameMatch ? NAME_PREFIX_SCORE : ADDRESS_PREFIX_SCORE;
    }
    ranked.push({
      place: { id, name, address, lat, lon, origin: "local" },
      score,
    });
  }
  ranked.sort((left, right) => right.score - left.score);
  return ranked.map((entry) => entry.place);
}

// One explicit request to Photon; callers own when a query is submitted.
export async function searchPhoton(
  query: string,
  fetchImpl: PhotonFetch = browserFetch,
  bias?: PhotonBias,
  signal?: AbortSignal,
): Promise<FoundPlace[]> {
  const url = buildPhotonUrl(query, bias);
  if (url === null) {
    return [];
  }
  let response: PhotonFetchResponse;
  try {
    response = await fetchImpl(url, {
      headers: { Accept: PHOTON_ACCEPT },
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (error) {
    if (signal?.aborted === true) {
      throw error;
    }
    throw new Error(NETWORK_ERROR);
  }
  if (!response.ok) {
    throw new Error(`Photon search failed (HTTP ${response.status}).`);
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error(UNREADABLE_ERROR);
  }
  return parsePhotonResponse(payload);
}

const MERGE_DISTANCE_METERS = 150;
const EARTH_METERS_PER_DEGREE = 111_320;

function sameNearbyPlace(left: FoundPlace, right: FoundPlace): boolean {
  const latMeters = (left.lat - right.lat) * EARTH_METERS_PER_DEGREE;
  const lonMeters =
    (left.lon - right.lon) *
    EARTH_METERS_PER_DEGREE *
    Math.cos(((left.lat + right.lat) / 2) * (Math.PI / 180));
  if (
    latMeters * latMeters + lonMeters * lonMeters >
    MERGE_DISTANCE_METERS ** 2
  ) {
    return false;
  }
  if (fold(left.name).trim() === fold(right.name).trim()) {
    return true;
  }
  const leftAddress = fold(left.address).trim();
  return leftAddress !== "" && leftAddress === fold(right.address).trim();
}

// Keep saved rows first and hide remote copies of the same nearby place.
export function mergeSearchResults(
  local: ReadonlyArray<FoundPlace>,
  remote: ReadonlyArray<FoundPlace>,
): FoundPlace[] {
  const merged = [...local];
  for (const result of remote) {
    if (!merged.some((existing) => sameNearbyPlace(existing, result))) {
      merged.push(result);
    }
  }
  return merged;
}
