// Tests offline city tile pack math, clustering, zoom capping, concurrency/byte limits, and cache lifecycle.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
  MAX_CONCURRENT_TILE_FETCHES,
  MAX_OFFLINE_BYTES,
  MAX_OFFLINE_TILES,
  OFFLINE_TILE_CACHE_PREFIX,
  buildCityTileRegions,
  clearOfflineCityPack,
  computeTripTilePlan,
  downloadOfflineCityPack,
  formatOfflineBytes,
  getOfflineCityPackStatus,
  lonLatToTile,
  type OfflineTileProgress,
} from "../src/offlineTiles.ts";
import type { Place, Trip } from "../src/types.ts";

function makeTrip(places: Place[], id = "trip-offline"): Trip {
  return {
    id,
    revision: 1,
    title: "Offline test trip",
    currency: "EUR",
    days: [],
    entries: [],
    places,
  };
}

class MockCache {
  readonly entries = new Map<string, Response>();

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    const key = request instanceof Request ? request.url : String(request);
    const hit = this.entries.get(key);
    return hit ? hit.clone() : undefined;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    const key = request instanceof Request ? request.url : String(request);
    this.entries.set(key, response.clone());
  }
}

class MockCacheStorage {
  readonly stores = new Map<string, MockCache>();

  async open(cacheName: string): Promise<Cache> {
    let store = this.stores.get(cacheName);
    if (!store) {
      store = new MockCache();
      this.stores.set(cacheName, store);
    }
    return store as unknown as Cache;
  }

  async keys(): Promise<string[]> {
    return [...this.stores.keys()];
  }

  async delete(cacheName: string): Promise<boolean> {
    return this.stores.delete(cacheName);
  }
}

test("lonLatToTile computes standard Web Mercator slippy map coordinates and clamps safely", () => {
  assert.deepEqual(lonLatToTile(0, 0, 0), { x: 0, y: 0 });
  assert.deepEqual(lonLatToTile(0, 0, 1), { x: 1, y: 1 });
  // Eiffel Tower (2.2945, 48.8584) at z=12 -> tile (2074, 1409).
  assert.deepEqual(lonLatToTile(2.2945, 48.8584, 12), { x: 2074, y: 1409 });
  // Boundary clamping at extremes.
  assert.deepEqual(lonLatToTile(-180, 90, 4), { x: 0, y: 0 });
  assert.deepEqual(lonLatToTile(180, -90, 4), { x: 15, y: 15 });
  assert.deepEqual(lonLatToTile(Number.NaN, Number.POSITIVE_INFINITY, 3), { x: 4, y: 7 });
});

test("buildCityTileRegions clusters Paris and Istanbul separately without empty countryside", () => {
  const trip = makeTrip([
    { id: "p1", name: "Eiffel Tower", lat: 48.8584, lon: 2.2945 },
    { id: "p2", name: "Louvre", lat: 48.8606, lon: 2.3376 },
    { id: "p3", name: "Hagia Sophia", lat: 41.0086, lon: 28.9802 },
    { id: "p4", name: "Galata Tower", lat: 41.0256, lon: 28.9741 },
    { id: "p5", name: "Unlocated note" },
  ]);

  const regions = buildCityTileRegions(trip);
  assert.equal(regions.length, 2);

  const paris = regions[0];
  const istanbul = regions[1];
  assert.equal(paris.label, "Eiffel Tower");
  assert.equal(paris.placeCount, 2);
  assert.ok(paris.east - paris.west < 0.25, "Paris bbox should stay compact");
  assert.ok(paris.north - paris.south < 0.15, "Paris bbox should stay compact");

  assert.equal(istanbul.label, "Hagia Sophia");
  assert.equal(istanbul.placeCount, 2);
  assert.ok(istanbul.east - istanbul.west < 0.25, "Istanbul bbox should stay compact");
  assert.ok(
    istanbul.west > paris.east + 20,
    "Empty countryside between Paris and Istanbul skipped",
  );
});

test("computeTripTilePlan plans compact city tiles and auto-caps within MAX_OFFLINE_TILES", () => {
  const compactTrip = makeTrip([
    { id: "p1", name: "Paris", lat: 48.8584, lon: 2.2945 },
    { id: "p2", name: "Istanbul", lat: 41.0086, lon: 28.9802 },
  ]);
  const compactPlan = computeTripTilePlan(compactTrip);
  assert.equal(compactPlan.regions.length, 2);
  assert.equal(compactPlan.capped, false);
  assert.equal(compactPlan.maxZoomUsed, 14);
  assert.ok(compactPlan.tileCount > 0 && compactPlan.tileCount <= MAX_OFFLINE_TILES);
  assert.ok(compactPlan.estimatedBytes > 0);

  // Many separated cities across zoom 10..16 force graceful zoom trimming below MAX_OFFLINE_TILES.
  const hugePlaces: Place[] = [];
  for (let i = 0; i < 40; i++) {
    hugePlaces.push({
      id: `city-${i}`,
      name: `City ${i}`,
      lat: 35 + (i % 5) * 4,
      lon: -10 + Math.floor(i / 5) * 5,
    });
  }
  const hugePlan = computeTripTilePlan(makeTrip(hugePlaces), { minZoom: 10, maxZoom: 16 });
  assert.equal(hugePlan.capped, true);
  assert.ok(hugePlan.maxZoomUsed < 16);
  assert.ok(hugePlan.tileCount <= MAX_OFFLINE_TILES);
  assert.equal(hugePlan.tiles.length, hugePlan.tileCount);
});

test("computeTripTilePlan handles empty trips and base-zoom overflow cleanly", () => {
  const emptyPlan = computeTripTilePlan(makeTrip([{ id: "n1", name: "No coords" }]));
  assert.equal(emptyPlan.tileCount, 0);
  assert.equal(emptyPlan.regions.length, 0);
  assert.equal(emptyPlan.capped, false);

  const tinyCapPlan = computeTripTilePlan(
    makeTrip([{ id: "p1", name: "Paris", lat: 48.8584, lon: 2.2945 }]),
    { minZoom: 12, maxZoom: 14, maxTiles: 3 },
  );
  assert.equal(tinyCapPlan.capped, true);
  assert.equal(tinyCapPlan.maxZoomUsed, 12);
  assert.ok(tinyCapPlan.tileCount <= 3);
});

test("downloadOfflineCityPack enforces <=4 concurrency, caches style/tilejson/sprites/tiles, and reads/clears status", async () => {
  const trip = makeTrip([{ id: "p1", name: "Paris", lat: 48.8584, lon: 2.2945 }], "trip-paris");
  const caches = new MockCacheStorage();
  const progressEvents: OfflineTileProgress[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const requestedUrls: string[] = [];

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    requestedUrls.push(url);
    inFlight += 1;
    if (inFlight > maxInFlight) {
      maxInFlight = inFlight;
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
    try {
      if (url === "https://tiles.openfreemap.org/styles/liberty") {
        return new Response(
          JSON.stringify({
            sprite: "https://tiles.openfreemap.org/sprites/ofm",
            sources: {
              openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://tiles.openfreemap.org/styles/dark") {
        return new Response(
          JSON.stringify({
            sprite: "https://tiles.openfreemap.org/sprites/ofm",
            sources: {
              openmaptiles: { type: "vector", url: "https://tiles.openfreemap.org/planet" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url === "https://tiles.openfreemap.org/planet") {
        return new Response(
          JSON.stringify({
            tiles: ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"],
            maxzoom: 14,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.startsWith("https://tiles.openfreemap.org/sprites/")) {
        return new Response(new Uint8Array(64), {
          status: 200,
          headers: { "content-type": "application/octet-stream" },
        });
      }
      return new Response(new Uint8Array(128), {
        status: 200,
        headers: {
          "content-type": "application/x-protobuf",
          "content-encoding": "gzip",
          vary: "Origin",
        },
      });
    } finally {
      inFlight -= 1;
    }
  }) as typeof fetch;

  // Before downloading, status is null and no empty cache is created.
  assert.equal(
    await getOfflineCityPackStatus("trip-paris", caches as unknown as CacheStorage),
    null,
  );
  assert.equal(caches.stores.size, 0);

  const plan = computeTripTilePlan(trip, { minZoom: 11, maxZoom: 12 });
  const status = await downloadOfflineCityPack(trip, {
    minZoom: 11,
    maxZoom: 12,
    onProgress: (p) => progressEvents.push(p),
    fetchImpl: mockFetch,
    cachesImpl: caches as unknown as CacheStorage,
  });

  assert.ok(
    maxInFlight <= MAX_CONCURRENT_TILE_FETCHES,
    `expected <=4 concurrent, got ${maxInFlight}`,
  );
  assert.ok(maxInFlight >= 2, "expected parallel fetches within pool");
  assert.equal(status.tripId, "trip-paris");
  assert.equal(status.cachedTiles, plan.tileCount);
  assert.equal(status.cities, 1);
  assert.equal(status.maxZoom, 12);
  assert.ok(status.totalBytes > plan.tileCount * 128);
  assert.equal(progressEvents.at(-1)?.phase, "done");

  const tileStore = caches.stores.get(`${OFFLINE_TILE_CACHE_PREFIX}trip-paris`);
  assert.ok(tileStore);
  assert.ok(tileStore.entries.has("https://tiles.openfreemap.org/styles/liberty"));
  assert.ok(tileStore.entries.has("https://tiles.openfreemap.org/styles/dark"));
  assert.ok(tileStore.entries.has("https://tiles.openfreemap.org/planet"));
  assert.ok(tileStore.entries.has("https://tiles.openfreemap.org/sprites/ofm.json"));
  assert.ok(tileStore.entries.has("https://tiles.openfreemap.org/sprites/ofm@2x.png"));

  // Shared TileJSON & sprite assets should be deduplicated across light and dark styles.
  assert.equal(requestedUrls.filter((u) => u === "https://tiles.openfreemap.org/planet").length, 1);

  // Stored tile responses must strip content-encoding/vary after arrayBuffer() decoding.
  const firstTileUrl = requestedUrls.find((u) => u.endsWith(".pbf"));
  assert.ok(firstTileUrl);
  const cachedTile = tileStore.entries.get(firstTileUrl);
  assert.ok(cachedTile);
  assert.equal(cachedTile.headers.get("content-encoding"), null);
  assert.equal(cachedTile.headers.get("vary"), null);
  assert.equal(cachedTile.headers.get("content-length"), "128");

  const readBack = await getOfflineCityPackStatus("trip-paris", caches as unknown as CacheStorage);
  assert.deepEqual(readBack, status);

  await clearOfflineCityPack("trip-paris", caches as unknown as CacheStorage);
  assert.equal(
    await getOfflineCityPackStatus("trip-paris", caches as unknown as CacheStorage),
    null,
  );
});

test("downloadOfflineCityPack stops cleanly at MAX_OFFLINE_BYTES", async () => {
  const trip = makeTrip([{ id: "p1", name: "Paris", lat: 48.8584, lon: 2.2945 }], "trip-cap");
  const caches = new MockCacheStorage();
  const progressEvents: OfflineTileProgress[] = [];
  const chunk = new Uint8Array(20 * 1024 * 1024);

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/liberty")) {
      return new Response(
        JSON.stringify({
          sources: {
            openmaptiles: {
              type: "vector",
              tiles: ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(chunk, { status: 200 });
  }) as typeof fetch;

  const status = await downloadOfflineCityPack(trip, {
    styleUrls: ["https://tiles.openfreemap.org/styles/liberty"],
    minZoom: 12,
    maxZoom: 13,
    onProgress: (p) => progressEvents.push(p),
    fetchImpl: mockFetch,
    cachesImpl: caches as unknown as CacheStorage,
  });

  assert.ok(status.totalBytes <= MAX_OFFLINE_BYTES);
  assert.equal(status.cachedTiles, 2);
  assert.equal(progressEvents.at(-1)?.phase, "capped");
});

test("downloadOfflineCityPack stops cleanly on AbortSignal", async () => {
  const trip = makeTrip([{ id: "p1", name: "Paris", lat: 48.8584, lon: 2.2945 }], "trip-abort");
  const caches = new MockCacheStorage();
  const controller = new AbortController();
  const progressEvents: OfflineTileProgress[] = [];
  let tileFetches = 0;

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/liberty")) {
      return new Response(
        JSON.stringify({
          sources: {
            openmaptiles: {
              type: "vector",
              tiles: ["https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf"],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    tileFetches += 1;
    if (tileFetches === 1) {
      controller.abort();
    }
    return new Response(new Uint8Array(64), { status: 200 });
  }) as typeof fetch;

  const status = await downloadOfflineCityPack(trip, {
    styleUrls: ["https://tiles.openfreemap.org/styles/liberty"],
    minZoom: 11,
    maxZoom: 13,
    signal: controller.signal,
    onProgress: (p) => progressEvents.push(p),
    fetchImpl: mockFetch,
    cachesImpl: caches as unknown as CacheStorage,
  });

  assert.equal(status.tripId, "trip-abort");
  assert.equal(progressEvents.at(-1)?.phase, "aborted");
  assert.ok(tileFetches <= MAX_CONCURRENT_TILE_FETCHES);
});

test("formatOfflineBytes formats bytes, KB, and MB cleanly", () => {
  assert.equal(formatOfflineBytes(0), "0 B");
  assert.equal(formatOfflineBytes(-10), "0 B");
  assert.equal(formatOfflineBytes(512), "512 B");
  assert.equal(formatOfflineBytes(840 * 1024), "840 KB");
  assert.equal(formatOfflineBytes(12.4 * 1024 * 1024), "12.4 MB");
});

test("worker.js preserves waybook-tiles:* caches on activate and serves cached OpenFreeMap tiles offline", async () => {
  const scope = "https://waybook.test/app/";
  const caches = new MockCacheStorage();
  await caches.open(`waybook:${scope}:old-1`);
  await caches.open(`waybook:${scope}:old-2`);
  await caches.open(`waybook:${scope}:old-3`);
  const tileCache = (await caches.open(
    `${OFFLINE_TILE_CACHE_PREFIX}trip-1`,
  )) as unknown as MockCache;
  const cachedTileUrl = "https://tiles.openfreemap.org/planet/12/2074/1409.pbf";
  const missedTileUrl = "https://tiles.openfreemap.org/planet/12/2075/1409.pbf";
  await tileCache.put(cachedTileUrl, new Response("cached-tile", { status: 200 }));

  const listeners = new Map<string, (event: unknown) => void>();
  let skippedWaiting = false;
  let claimed = false;
  const networkCalls: string[] = [];

  const context = {
    version: "new-build",
    assets: ["index.html"],
    URL,
    caches,
    fetch: async (req: Request) => {
      networkCalls.push(req.url);
      return new Response("network-tile", { status: 200 });
    },
    self: {
      registration: { scope },
      skipWaiting: () => {
        skippedWaiting = true;
      },
      clients: {
        claim: async () => {
          claimed = true;
        },
      },
      addEventListener: (type: string, handler: (event: unknown) => void) => {
        listeners.set(type, handler);
      },
    },
  };

  const workerSource = readFileSync(new URL("../worker.js", import.meta.url), "utf8");
  vm.runInNewContext(workerSource, context, { filename: "worker.js" });

  // SKIP_WAITING stays intact.
  listeners.get("message")?.({ data: { type: "SKIP_WAITING" } });
  assert.equal(skippedWaiting, true);

  // activate rotates old app-shell caches but NEVER deletes waybook-tiles:* caches.
  let activateDone: Promise<unknown> = Promise.resolve();
  listeners.get("activate")?.({
    waitUntil: (promise: Promise<unknown>) => {
      activateDone = promise;
    },
  });
  await activateDone;
  assert.equal(claimed, true);
  assert.equal(caches.stores.has(`${OFFLINE_TILE_CACHE_PREFIX}trip-1`), true);
  assert.equal(caches.stores.has(`waybook:${scope}:old-1`), false);
  assert.equal(caches.stores.has(`waybook:${scope}:old-2`), false);
  assert.equal(caches.stores.has(`waybook:${scope}:old-3`), true);

  // Cached tile serves immediately with zero network fetch.
  let cachedPromise: Promise<Response> | undefined;
  listeners.get("fetch")?.({
    request: new Request(cachedTileUrl, { method: "GET" }),
    respondWith: (promise: Promise<Response>) => {
      cachedPromise = promise;
    },
  });
  assert.ok(cachedPromise);
  assert.equal(await (await cachedPromise).text(), "cached-tile");
  assert.deepEqual(networkCalls, []);

  // Uncached tile falls through to network WITHOUT auto-caching.
  let missPromise: Promise<Response> | undefined;
  listeners.get("fetch")?.({
    request: new Request(missedTileUrl, { method: "GET" }),
    respondWith: (promise: Promise<Response>) => {
      missPromise = promise;
    },
  });
  assert.ok(missPromise);
  assert.equal(await (await missPromise).text(), "network-tile");
  assert.deepEqual(networkCalls, [missedTileUrl]);
  assert.equal(tileCache.entries.has(missedTileUrl), false);
});
