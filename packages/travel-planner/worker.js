// Cache fresh builds safely without deleting lazy-loaded chunks or downloaded offline city maps.
const prefix = `waybook:${self.registration.scope}:`;
const cacheName = prefix + version;
const MAX_RETAINED_CACHES = 2;
const TILE_CACHE_PREFIX = "waybook-tiles:";
const TILE_HOST = "tiles.openfreemap.org";

async function matchOfflineTile(request) {
  const keys = await caches.keys();
  for (const key of keys) {
    if (!key.startsWith(TILE_CACHE_PREFIX)) {
      continue;
    }
    const cache = await caches.open(key);
    const hit = await cache.match(request);
    if (hit) {
      return hit;
    }
  }
  return null;
}

async function cleanResponse(response) {
  if (!response || !response.redirected) {
    return response;
  }
  const nullBody = response.status === 204 || response.status === 205 || response.status === 304;
  return new Response(nullBody ? null : await response.arrayBuffer(), {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) =>
        Promise.all(
          assets.map(async (asset) => {
            // Fetch index.html from registration scope (/) so canonical 307 /index.html -> / never taints CacheStorage.
            const fetchUrl =
              asset === "index.html"
                ? self.registration.scope
                : new URL(asset, self.registration.scope).href;
            const response = await fetch(fetchUrl, { cache: "reload" });
            if (!response.ok) {
              throw new Error(`Failed to precache ${asset}: ${response.status}`);
            }
            const clean = await cleanResponse(response);
            await cache.put(asset, clean);
          }),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        // Never delete user-downloaded offline tile caches when rotating app-shell builds.
        const previous = keys
          .filter(
            (key) =>
              key.startsWith(prefix) && !key.startsWith(TILE_CACHE_PREFIX) && key !== cacheName,
          )
          .sort();
        // Keep the most recent prior cache so open tabs can finish loading old hashed chunks.
        const keepCount = Math.max(0, MAX_RETAINED_CACHES - 1);
        const toDelete =
          keepCount > 0 ? previous.slice(0, Math.max(0, previous.length - keepCount)) : previous;
        return Promise.all(toDelete.map((key) => caches.delete(key)));
      })
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") {
    return;
  }
  const url = new URL(event.request.url);
  if (url.protocol === "https:" && url.hostname === TILE_HOST) {
    event.respondWith(
      (async () => {
        const hit = await matchOfflineTile(event.request);
        if (hit) {
          return hit;
        }
        return fetch(event.request);
      })(),
    );
    return;
  }
  if (!url.href.startsWith(self.registration.scope)) {
    return;
  }
  const relative = url.href.slice(self.registration.scope.length).split("?")[0] || "index.html";
  const isCurrentAsset = assets.includes(relative);
  const isHashedChunk = relative.startsWith("assets/");
  if (!isCurrentAsset && !isHashedChunk) {
    return;
  }
  event.respondWith(
    (async () => {
      try {
        if (isCurrentAsset) {
          const cache = await caches.open(cacheName);
          const hit = await cache.match(relative);
          if (hit) {
            return await cleanResponse(hit);
          }
        }
        const fallback = await caches.match(relative);
        if (fallback) {
          return await cleanResponse(fallback);
        }
      } catch (err) {
        if (event.request.mode === "navigate") {
          return fetch(event.request);
        }
        throw err;
      }
      return fetch(event.request);
    })(),
  );
});
