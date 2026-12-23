// Activate fresh caches immediately so a refresh loads the updated build.
const prefix = `waybook:${self.registration.scope}:`;
const cacheName = prefix + version;
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(cacheName)
      .then((cache) => cache.addAll(assets))
      .then(() => self.skipWaiting()),
  );
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(prefix) && key !== cacheName)
            .map((key) => caches.delete(key)),
        ),
      )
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
  if (!assets.includes(relative)) {
    return;
  }
  event.respondWith(
    caches
      .open(cacheName)
      .then(
        async (cache) => (await cache.match(relative)) ?? fetch(event.request),
      ),
  );
});
