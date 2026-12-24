// Explicit user-initiated offline city tile pack planner and Cache API manager.
// Pure math/planning helpers have no browser globals so Node tests and the UI share them.
import { distanceKm } from "./mapsLinks.ts";
import type { Place, Trip } from "./types.ts";

export const OFFLINE_TILE_CACHE_PREFIX = "waybook-tiles:v1:";
export const MAX_OFFLINE_TILES = 3000;
export const MAX_OFFLINE_BYTES = 50 * 1024 * 1024;
export const MAX_CONCURRENT_TILE_FETCHES = 4;

const OFFLINE_PACK_META_URL = "https://waybook.local/__offline_pack_meta__.json";
const DEFAULT_STYLE_URLS: readonly string[] = [
  "https://tiles.openfreemap.org/styles/liberty",
  "https://tiles.openfreemap.org/styles/dark",
];

const DEFAULT_PADDING_KM = 2.5;
const DEFAULT_CLUSTER_KM = 25;
const DEFAULT_MIN_ZOOM = 10;
const DEFAULT_MAX_ZOOM = 14;
const MAX_SAFE_ZOOM = 20;
const KM_PER_DEGREE_LAT = 111.32;
const MIN_COS_LAT = 0.05;
const MAX_MERCATOR_LAT = 85.0511287798066;
const ESTIMATED_BYTES_PER_TILE = 16 * 1024;
const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

interface TileCoord {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

export interface CityTileRegion {
  readonly label: string;
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
  readonly placeCount: number;
}

export interface TripTilePlan {
  readonly regions: readonly CityTileRegion[];
  readonly tiles: readonly TileCoord[];
  readonly tileCount: number;
  readonly maxZoomUsed: number;
  readonly estimatedBytes: number;
  readonly capped: boolean;
}

export interface OfflineTileProgress {
  readonly phase: "style" | "tiles" | "done" | "aborted" | "capped";
  readonly completed: number;
  readonly total: number;
  readonly bytes: number;
  readonly maxBytes: number;
  readonly cachedTiles: number;
}

export interface OfflinePackStatus {
  readonly tripId: string;
  readonly cachedTiles: number;
  readonly totalBytes: number;
  readonly cities: number;
  readonly maxZoom: number;
  readonly updatedAt: string;
}

export interface DownloadOfflinePackOptions {
  styleUrls?: readonly string[];
  minZoom?: number;
  maxZoom?: number;
  maxTiles?: number;
  onProgress?: (progress: OfflineTileProgress) => void;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  cachesImpl?: CacheStorage;
}

interface LocatedPlace {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
}

interface StyleSpriteEntry {
  readonly url?: unknown;
}

interface StyleSourceEntry {
  readonly type?: unknown;
  readonly url?: unknown;
  readonly tiles?: unknown;
}

interface StyleDocument {
  readonly sources?: Record<string, StyleSourceEntry>;
  readonly sprite?: unknown;
}

interface TileJsonDocument {
  readonly tiles?: unknown;
  readonly maxzoom?: unknown;
}

interface TileSourceTemplate {
  readonly template: string;
  readonly maxZoom?: number;
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.max(min, Math.min(max, value));
}

function normalizeLon(lon: number): number {
  if (!Number.isFinite(lon)) {
    return 0;
  }
  let normalized = ((((lon + 180) % 360) + 360) % 360) - 180;
  if (normalized === -180 && lon > 0) {
    normalized = 180;
  }
  return normalized;
}

function isValidPlace(place: Place): place is Place & { lat: number; lon: number } {
  return (
    typeof place.lat === "number" &&
    Number.isFinite(place.lat) &&
    place.lat >= -90 &&
    place.lat <= 90 &&
    typeof place.lon === "number" &&
    Number.isFinite(place.lon) &&
    place.lon >= -180 &&
    place.lon <= 180
  );
}

function packCacheName(tripId: string): string {
  return `${OFFLINE_TILE_CACHE_PREFIX}${tripId}`;
}

function copyHeadersWithoutEncoding(headers: Headers, byteLength: number): Headers {
  const next = new Headers();
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    // fetch() returns decoded bytes from arrayBuffer(), so strip encoding/vary headers before storing.
    if (lower === "content-encoding" || lower === "content-length" || lower === "vary") {
      return;
    }
    next.set(key, value);
  });
  next.set("content-length", String(byteLength));
  return next;
}

function resolveUrl(raw: string, baseUrl: string): string | null {
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return null;
  }
}

function collectSpriteAssetUrls(sprite: unknown, baseStyleUrl: string, target: Set<string>): void {
  const rawUrls: string[] = [];
  if (typeof sprite === "string") {
    rawUrls.push(sprite);
  } else if (Array.isArray(sprite)) {
    for (const item of sprite as StyleSpriteEntry[]) {
      if (item && typeof item.url === "string") {
        rawUrls.push(item.url);
      }
    }
  }
  for (const raw of rawUrls) {
    const resolved = resolveUrl(raw, baseStyleUrl);
    if (!resolved) {
      continue;
    }
    target.add(`${resolved}.json`);
    target.add(`${resolved}.png`);
    target.add(`${resolved}@2x.json`);
    target.add(`${resolved}@2x.png`);
  }
}

function parseJsonSafe<T>(buffer: ArrayBuffer): T | null {
  try {
    const text = new TextDecoder().decode(buffer);
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as T) : null;
  } catch {
    return null;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function runWithConcurrency(
  count: number,
  limit: number,
  worker: (index: number) => Promise<void>,
  shouldStop: () => boolean,
): Promise<void> {
  if (count <= 0) {
    return;
  }
  let nextIndex = 0;
  const poolSize = Math.min(Math.max(1, limit), count);
  const runners: Promise<void>[] = [];
  for (let i = 0; i < poolSize; i++) {
    runners.push(
      (async () => {
        while (!shouldStop()) {
          const index = nextIndex;
          if (index >= count) {
            return;
          }
          nextIndex += 1;
          await worker(index);
        }
      })(),
    );
  }
  await Promise.all(runners);
}

// Converts WGS84 lon/lat to standard Web Mercator Slippy Map tile coordinates, clamped to [0, 2^z - 1].
export function lonLatToTile(lon: number, lat: number, z: number): { x: number; y: number } {
  const zoom = Math.max(0, Math.floor(Number.isFinite(z) ? z : 0));
  const n = 2 ** zoom;
  const safeLon = normalizeLon(lon);
  const safeLat = clamp(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
  const xRaw = Math.floor(((safeLon + 180) / 360) * n);
  const latRad = (safeLat * Math.PI) / 180;
  const yRaw = Math.floor(
    ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n,
  );
  return {
    x: clamp(xRaw, 0, n - 1),
    y: clamp(yRaw, 0, n - 1),
  };
}

// Groups trip places into compact city bounding boxes so multi-country trips skip empty countryside.
export function buildCityTileRegions(
  trip: Trip,
  options?: { paddingKm?: number; clusterKm?: number },
): CityTileRegion[] {
  const paddingKm = Math.max(0, options?.paddingKm ?? DEFAULT_PADDING_KM);
  const clusterKm = Math.max(0, options?.clusterKm ?? DEFAULT_CLUSTER_KM);
  const points: LocatedPlace[] = [];
  for (const place of trip.places) {
    if (isValidPlace(place)) {
      points.push({
        name: place.name.trim() || place.address?.trim() || "Area",
        lat: place.lat,
        lon: place.lon,
      });
    }
  }
  if (points.length === 0) {
    return [];
  }

  // Connected-components clustering keeps metro areas together independent of place order.
  const visited = new Uint8Array(points.length);
  const regions: CityTileRegion[] = [];
  for (let start = 0; start < points.length; start++) {
    if (visited[start]) {
      continue;
    }
    const queue = [start];
    visited[start] = 1;
    const members: LocatedPlace[] = [];
    for (let head = 0; head < queue.length; head++) {
      const current = points[queue[head]];
      members.push(current);
      for (let candidate = 0; candidate < points.length; candidate++) {
        if (visited[candidate]) {
          continue;
        }
        if (distanceKm(current, points[candidate]) <= clusterKm) {
          visited[candidate] = 1;
          queue.push(candidate);
        }
      }
    }

    let minLat = members[0].lat;
    let maxLat = members[0].lat;
    let minLon = members[0].lon;
    let maxLon = members[0].lon;
    for (let i = 1; i < members.length; i++) {
      const m = members[i];
      if (m.lat < minLat) {
        minLat = m.lat;
      }
      if (m.lat > maxLat) {
        maxLat = m.lat;
      }
      if (m.lon < minLon) {
        minLon = m.lon;
      }
      if (m.lon > maxLon) {
        maxLon = m.lon;
      }
    }

    const latPad = paddingKm / KM_PER_DEGREE_LAT;
    const south = clamp(minLat - latPad, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    const north = clamp(maxLat + latPad, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    const maxAbsLat = Math.max(Math.abs(south), Math.abs(north));
    const cosLat = Math.max(MIN_COS_LAT, Math.cos((maxAbsLat * Math.PI) / 180));
    const lonPad = paddingKm / (KM_PER_DEGREE_LAT * cosLat);
    const west = clamp(minLon - lonPad, -180, 180);
    const east = clamp(maxLon + lonPad, -180, 180);

    regions.push({
      label: members[0].name,
      south,
      north,
      west,
      east,
      placeCount: members.length,
    });
  }

  return regions;
}

// Plans unique vector tile coordinates across minZoom..maxZoom, trimming highest zoom levels under maxTiles.
export function computeTripTilePlan(
  trip: Trip,
  options?: { minZoom?: number; maxZoom?: number; maxTiles?: number },
): TripTilePlan {
  const minZoom = clamp(Math.floor(options?.minZoom ?? DEFAULT_MIN_ZOOM), 0, MAX_SAFE_ZOOM);
  const maxZoom = clamp(Math.floor(options?.maxZoom ?? DEFAULT_MAX_ZOOM), minZoom, MAX_SAFE_ZOOM);
  const maxTiles = Math.max(0, Math.floor(options?.maxTiles ?? MAX_OFFLINE_TILES));
  const regions = buildCityTileRegions(trip);

  if (regions.length === 0 || maxTiles === 0) {
    return {
      regions,
      tiles: [],
      tileCount: 0,
      maxZoomUsed: minZoom,
      estimatedBytes: 0,
      capped: regions.length > 0 && maxTiles === 0,
    };
  }

  const tiles: TileCoord[] = [];
  let maxZoomUsed = minZoom;
  let capped = false;

  for (let z = minZoom; z <= maxZoom; z++) {
    const remaining = maxTiles - tiles.length;
    const seen = new Set<string>();
    const zoomTiles: TileCoord[] = [];
    let overflow = false;

    for (const region of regions) {
      const topLeft = lonLatToTile(region.west, region.north, z);
      const bottomRight = lonLatToTile(region.east, region.south, z);
      const minX = Math.min(topLeft.x, bottomRight.x);
      const maxX = Math.max(topLeft.x, bottomRight.x);
      const minY = Math.min(topLeft.y, bottomRight.y);
      const maxY = Math.max(topLeft.y, bottomRight.y);

      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          const key = `${x}/${y}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          if (zoomTiles.length >= remaining) {
            overflow = true;
            break;
          }
          zoomTiles.push({ z, x, y });
        }
        if (overflow) {
          break;
        }
      }
      if (overflow) {
        break;
      }
    }

    if (overflow) {
      capped = true;
      if (z === minZoom) {
        // Even the base zoom exceeded the cap; keep a strict <= maxTiles subset so callers stay within limits.
        tiles.push(...zoomTiles);
        maxZoomUsed = minZoom;
      } else {
        maxZoomUsed = z - 1;
      }
      break;
    }

    tiles.push(...zoomTiles);
    maxZoomUsed = z;
  }

  return {
    regions,
    tiles,
    tileCount: tiles.length,
    maxZoomUsed,
    estimatedBytes: tiles.length * ESTIMATED_BYTES_PER_TILE,
    capped,
  };
}

// Downloads style JSON, TileJSON, sprites, and city vector tiles into waybook-tiles:v1:<trip.id>.
export async function downloadOfflineCityPack(
  trip: Trip,
  options?: DownloadOfflinePackOptions,
): Promise<OfflinePackStatus> {
  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const cachesApi = options?.cachesImpl ?? globalThis.caches;
  if (!fetchFn || !cachesApi) {
    throw new Error("Offline tile caching is unavailable in this environment.");
  }

  const signal = options?.signal;
  const onProgress = options?.onProgress;
  const styleUrls = options?.styleUrls ?? DEFAULT_STYLE_URLS;
  const plan = computeTripTilePlan(trip, {
    minZoom: options?.minZoom,
    maxZoom: options?.maxZoom,
    maxTiles: options?.maxTiles,
  });

  try {
    await globalThis.navigator?.storage?.persist?.();
  } catch {
    // Persistent storage is best-effort and may be unsupported or declined.
  }

  const cache = await cachesApi.open(packCacheName(trip.id));
  let totalBytes = 0;
  let cachedTiles = 0;
  let cappedByBytes = false;

  const shouldStop = (): boolean => Boolean(signal?.aborted) || cappedByBytes;

  const fetchAndStore = async (url: string): Promise<ArrayBuffer | null> => {
    if (shouldStop()) {
      return null;
    }
    if (totalBytes >= MAX_OFFLINE_BYTES) {
      cappedByBytes = true;
      return null;
    }
    let response: Response;
    try {
      response = await fetchFn(url, signal ? { signal } : undefined);
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        return null;
      }
      return null;
    }
    if (!response.ok) {
      return null;
    }
    let buffer: ArrayBuffer;
    try {
      buffer = await response.arrayBuffer();
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        return null;
      }
      return null;
    }
    if (shouldStop()) {
      return null;
    }
    const size = buffer.byteLength;
    if (totalBytes + size > MAX_OFFLINE_BYTES) {
      cappedByBytes = true;
      return null;
    }
    totalBytes += size;
    const stored = new Response(buffer, {
      status: response.status,
      statusText: response.statusText,
      headers: copyHeadersWithoutEncoding(response.headers, size),
    });
    await cache.put(url, stored);
    return buffer;
  };

  onProgress?.({
    phase: "style",
    completed: 0,
    total: plan.tileCount,
    bytes: 0,
    maxBytes: MAX_OFFLINE_BYTES,
    cachedTiles: 0,
  });

  const tileJsonUrls = new Set<string>();
  const spriteUrls = new Set<string>();
  const templatesByUrl = new Map<string, TileSourceTemplate>();
  const uniqueStyleUrls = [...new Set(styleUrls)];

  await runWithConcurrency(
    uniqueStyleUrls.length,
    MAX_CONCURRENT_TILE_FETCHES,
    async (index) => {
      const styleUrl = uniqueStyleUrls[index];
      const buffer = await fetchAndStore(styleUrl);
      if (!buffer) {
        return;
      }
      const style = parseJsonSafe<StyleDocument>(buffer);
      if (!style) {
        return;
      }
      collectSpriteAssetUrls(style.sprite, styleUrl, spriteUrls);
      if (style.sources && typeof style.sources === "object") {
        for (const source of Object.values(style.sources)) {
          if (!source || typeof source !== "object" || source.type !== "vector") {
            continue;
          }
          if (typeof source.url === "string") {
            const resolved = resolveUrl(source.url, styleUrl);
            if (resolved) {
              tileJsonUrls.add(resolved);
            }
          } else if (Array.isArray(source.tiles) && typeof source.tiles[0] === "string") {
            const template = source.tiles[0];
            if (!templatesByUrl.has(template)) {
              templatesByUrl.set(template, { template });
            }
          }
        }
      }
    },
    shouldStop,
  );

  const uniqueTileJsonUrls = [...tileJsonUrls];
  await runWithConcurrency(
    uniqueTileJsonUrls.length,
    MAX_CONCURRENT_TILE_FETCHES,
    async (index) => {
      const buffer = await fetchAndStore(uniqueTileJsonUrls[index]);
      if (!buffer) {
        return;
      }
      const tileJson = parseJsonSafe<TileJsonDocument>(buffer);
      if (!tileJson || !Array.isArray(tileJson.tiles) || typeof tileJson.tiles[0] !== "string") {
        return;
      }
      const template = tileJson.tiles[0];
      const maxZoom =
        typeof tileJson.maxzoom === "number" && Number.isFinite(tileJson.maxzoom)
          ? Math.floor(tileJson.maxzoom)
          : undefined;
      if (!templatesByUrl.has(template)) {
        templatesByUrl.set(template, { template, maxZoom });
      }
    },
    shouldStop,
  );

  const uniqueSpriteUrls = [...spriteUrls];
  await runWithConcurrency(
    uniqueSpriteUrls.length,
    MAX_CONCURRENT_TILE_FETCHES,
    async (index) => {
      await fetchAndStore(uniqueSpriteUrls[index]);
    },
    shouldStop,
  );

  const tileUrls: string[] = [];
  const seenTileUrls = new Set<string>();
  for (const source of templatesByUrl.values()) {
    for (const tile of plan.tiles) {
      if (source.maxZoom !== undefined && tile.z > source.maxZoom) {
        continue;
      }
      const url = source.template
        .replaceAll("{z}", String(tile.z))
        .replaceAll("{x}", String(tile.x))
        .replaceAll("{y}", String(tile.y));
      if (!seenTileUrls.has(url)) {
        seenTileUrls.add(url);
        tileUrls.push(url);
      }
    }
  }

  let completed = 0;
  const total = tileUrls.length;
  onProgress?.({
    phase: "tiles",
    completed: 0,
    total,
    bytes: totalBytes,
    maxBytes: MAX_OFFLINE_BYTES,
    cachedTiles: 0,
  });

  await runWithConcurrency(
    tileUrls.length,
    MAX_CONCURRENT_TILE_FETCHES,
    async (index) => {
      const buffer = await fetchAndStore(tileUrls[index]);
      completed += 1;
      if (buffer) {
        cachedTiles += 1;
      }
      if (!signal?.aborted) {
        onProgress?.({
          phase: cappedByBytes ? "capped" : "tiles",
          completed,
          total,
          bytes: totalBytes,
          maxBytes: MAX_OFFLINE_BYTES,
          cachedTiles,
        });
      }
    },
    shouldStop,
  );

  const status: OfflinePackStatus = {
    tripId: trip.id,
    cachedTiles,
    totalBytes,
    cities: plan.regions.length,
    maxZoom: plan.maxZoomUsed,
    updatedAt: new Date().toISOString(),
  };

  await cache.put(
    OFFLINE_PACK_META_URL,
    new Response(JSON.stringify(status), {
      headers: { "content-type": "application/json" },
    }),
  );

  onProgress?.({
    phase: signal?.aborted ? "aborted" : cappedByBytes ? "capped" : "done",
    completed,
    total,
    bytes: totalBytes,
    maxBytes: MAX_OFFLINE_BYTES,
    cachedTiles,
  });

  return status;
}

// Reads the saved manifest for a trip's offline city tile pack without creating an empty cache.
export async function getOfflineCityPackStatus(
  tripId: string,
  cachesImpl?: CacheStorage,
): Promise<OfflinePackStatus | null> {
  const cachesApi = cachesImpl ?? globalThis.caches;
  if (!cachesApi || !tripId) {
    return null;
  }
  const cacheName = packCacheName(tripId);
  const keys = await cachesApi.keys();
  if (!keys.includes(cacheName)) {
    return null;
  }
  const cache = await cachesApi.open(cacheName);
  const hit = await cache.match(OFFLINE_PACK_META_URL);
  if (!hit) {
    return null;
  }
  const parsed = (await hit.json()) as Partial<OfflinePackStatus>;
  if (
    typeof parsed.tripId !== "string" ||
    typeof parsed.cachedTiles !== "number" ||
    typeof parsed.totalBytes !== "number" ||
    typeof parsed.cities !== "number" ||
    typeof parsed.maxZoom !== "number" ||
    typeof parsed.updatedAt !== "string"
  ) {
    return null;
  }
  return {
    tripId: parsed.tripId,
    cachedTiles: parsed.cachedTiles,
    totalBytes: parsed.totalBytes,
    cities: parsed.cities,
    maxZoom: parsed.maxZoom,
    updatedAt: parsed.updatedAt,
  };
}

// Deletes a trip's downloaded offline city tile pack cache.
export async function clearOfflineCityPack(
  tripId: string,
  cachesImpl?: CacheStorage,
): Promise<void> {
  const cachesApi = cachesImpl ?? globalThis.caches;
  if (!cachesApi || !tripId) {
    return;
  }
  await cachesApi.delete(packCacheName(tripId));
}

// Formats a byte count concisely for offline pack UI labels (e.g. "12.4 MB", "840 KB").
export function formatOfflineBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < BYTES_PER_KB) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < BYTES_PER_MB) {
    return `${Math.round(bytes / BYTES_PER_KB)} KB`;
  }
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}
