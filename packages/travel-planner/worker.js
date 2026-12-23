// Cache fresh builds safely without deleting lazy-loaded chunks needed by open tabs.
const prefix = `waybook:${self.registration.scope}:`;
const cacheName = prefix + version;
const MAX_RETAINED_CACHES = 2;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(cacheName).then((cache) => cache.addAll(assets)),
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
        const previous = keys
          .filter((key) => key.startsWith(prefix) && key !== cacheName)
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
  const url = new URL(event.request.url);
  if (
    event.request.method !== "GET" ||
    !url.href.startsWith(self.registration.scope)
  ) {
    return;
  }
  const relative =
    url.href.slice(self.registration.scope.length).split("?")[0] ||
    "index.html";
  const isCurrentAsset = assets.includes(relative);
  const isHashedChunk = relative.startsWith("assets/");
  if (!isCurrentAsset && !isHashedChunk) {
    return;
  }
  event.respondWith(
    (async () => {
      if (isCurrentAsset) {
        const cache = await caches.open(cacheName);
        const hit = await cache.match(relative);
        if (hit) {
          return hit;
        }
      }
      const fallback = await caches.match(relative);
      if (fallback) {
        return fallback;
      }
      return fetch(event.request);
    })(),
  );
});
