import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const TILE_CACHE_PREFIX = "waybook-tiles:";
const WORKER_SOURCE = readFileSync(new URL("../worker.js", import.meta.url), "utf8");

class MockCache {
  readonly entries = new Map<string, Response>();

  private keyOf(request: RequestInfo | URL): string {
    if (typeof request === "string") {
      return request;
    }
    if (request instanceof URL) {
      return request.href;
    }
    return request.url;
  }

  async put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.entries.set(this.keyOf(request), response);
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    return this.entries.get(this.keyOf(request));
  }
}

class MockCacheStorage {
  readonly stores = new Map<string, MockCache>();

  async open(name: string): Promise<MockCache> {
    let cache = this.stores.get(name);
    if (!cache) {
      cache = new MockCache();
      this.stores.set(name, cache);
    }
    return cache;
  }

  async keys(): Promise<string[]> {
    return Array.from(this.stores.keys());
  }

  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name);
  }

  async match(request: RequestInfo | URL): Promise<Response | undefined> {
    for (const cache of this.stores.values()) {
      const hit = await cache.match(request);
      if (hit) {
        return hit;
      }
    }
    return undefined;
  }
}

function makeRedirectedResponse(body: string, status = 200, contentType = "text/html"): Response {
  const response = new Response(body, {
    status,
    statusText: "OK",
    headers: { "content-type": contentType },
  });
  Object.defineProperty(response, "redirected", { value: true });
  return response;
}

function loadWorker(options: {
  scope?: string;
  version?: string;
  assets?: string[];
  caches?: MockCacheStorage;
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}) {
  const scope = options.scope ?? "https://waybook.williscloud.org/";
  const version = options.version ?? "build-v2";
  const assets = options.assets ?? ["index.html", "assets/app.js"];
  const caches = options.caches ?? new MockCacheStorage();
  const listeners = new Map<string, (event: unknown) => void>();
  let skippedWaiting = false;
  let claimed = false;

  const context = {
    version,
    assets,
    URL,
    Headers,
    Response,
    caches,
    fetch: options.fetchImpl ?? (async () => new Response("ok", { status: 200 })),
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

  vm.runInNewContext(WORKER_SOURCE, context, { filename: "worker.js" });

  return {
    scope,
    cacheName: `waybook:${scope}:${version}`,
    caches,
    listeners,
    didSkipWaiting: () => skippedWaiting,
    didClaim: () => claimed,
  };
}

test("install fetches index.html from registration scope, strips redirected flag, and calls skipWaiting", async () => {
  const fetchedUrls: string[] = [];
  const worker = loadWorker({
    scope: "https://waybook.williscloud.org/",
    assets: ["index.html", "assets/app.js"],
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetchedUrls.push(url);
      if (url === "https://waybook.williscloud.org/") {
        return new Response("<!doctype html><title>Waybook</title>", {
          status: 200,
          headers: { "content-type": "text/html" },
        });
      }
      // Simulate an asset that unexpectedly went through a redirect chain.
      return makeRedirectedResponse("console.log('ok');", 200, "text/javascript");
    },
  });

  let installDone: Promise<unknown> = Promise.resolve();
  worker.listeners.get("install")?.({
    waitUntil: (promise: Promise<unknown>) => {
      installDone = promise;
    },
  });
  await installDone;

  // Must request canonical scope URL (/), never redirected /index.html.
  assert.deepEqual(fetchedUrls, [
    "https://waybook.williscloud.org/",
    "https://waybook.williscloud.org/assets/app.js",
  ]);

  const cache = await worker.caches.open(worker.cacheName);
  const cachedIndex = await cache.match("index.html");
  assert.ok(cachedIndex);
  assert.equal(cachedIndex.redirected, false);
  assert.equal(await cachedIndex.text(), "<!doctype html><title>Waybook</title>");

  const cachedJs = await cache.match("assets/app.js");
  assert.ok(cachedJs);
  assert.equal(cachedJs.redirected, false);
  assert.equal(cachedJs.headers.get("content-type"), "text/javascript");
  assert.equal(await cachedJs.text(), "console.log('ok');");

  assert.equal(worker.didSkipWaiting(), true);
});

test("install rejects and does not skipWaiting when a precached asset returns a non-OK status", async () => {
  const worker = loadWorker({
    assets: ["index.html", "assets/missing.js"],
    fetchImpl: async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("missing.js")) {
        return new Response("not found", { status: 404 });
      }
      return new Response("ok", { status: 200 });
    },
  });

  let installDone: Promise<unknown> = Promise.resolve();
  worker.listeners.get("install")?.({
    waitUntil: (promise: Promise<unknown>) => {
      installDone = promise;
    },
  });

  await assert.rejects(() => installDone, /Failed to precache assets\/missing\.js: 404/);
  assert.equal(worker.didSkipWaiting(), false);
});

test("fetch for navigation strips redirected:true even from a poisoned cache entry and falls back to network on cache error", async () => {
  const caches = new MockCacheStorage();
  const scope = "https://waybook.williscloud.org/";
  const cacheName = `waybook:${scope}:build-v2`;
  const poisonedCache = await caches.open(cacheName);
  await poisonedCache.put(
    "index.html",
    makeRedirectedResponse("<!doctype html><title>Recovered</title>"),
  );

  const worker = loadWorker({
    scope,
    version: "build-v2",
    assets: ["index.html"],
    caches,
    fetchImpl: async () => new Response("<!doctype html><title>Network</title>", { status: 200 }),
  });

  let navPromise: Promise<Response> | undefined;
  worker.listeners.get("fetch")?.({
    request: new Request(`${scope}`, { method: "GET", redirect: "manual" }),
    respondWith: (promise: Promise<Response>) => {
      navPromise = promise;
    },
  });
  assert.ok(navPromise);
  const navResponse = await navPromise;
  assert.equal(navResponse.redirected, false);
  assert.equal(await navResponse.text(), "<!doctype html><title>Recovered</title>");

  // Simulate cache lookup throwing during a navigate request -> falls back to network.
  const brokenCaches = {
    open: async () => {
      throw new Error("CacheStorage unavailable");
    },
    keys: async () => [],
    delete: async () => false,
    match: async () => undefined,
  } as unknown as MockCacheStorage;
  const fallbackWorker = loadWorker({
    scope,
    version: "build-v2",
    assets: ["index.html"],
    caches: brokenCaches,
    fetchImpl: async () =>
      new Response("<!doctype html><title>Network Fallback</title>", { status: 200 }),
  });

  let fallbackPromise: Promise<Response> | undefined;
  const navRequest = {
    url: scope,
    method: "GET",
    mode: "navigate",
    redirect: "manual",
  } as Request;
  fallbackWorker.listeners.get("fetch")?.({
    request: navRequest,
    respondWith: (promise: Promise<Response>) => {
      fallbackPromise = promise;
    },
  });
  assert.ok(fallbackPromise);
  const fallbackResponse = await fallbackPromise;
  assert.equal(fallbackResponse.redirected, false);
  assert.equal(await fallbackResponse.text(), "<!doctype html><title>Network Fallback</title>");
});

test("activate deletes stale shell caches beyond MAX_RETAINED_CACHES while preserving waybook-tiles:* caches", async () => {
  const scope = "https://waybook.williscloud.org/";
  const caches = new MockCacheStorage();
  await caches.open(`waybook:${scope}:2026-01`);
  await caches.open(`waybook:${scope}:2026-02`);
  await caches.open(`waybook:${scope}:2026-03`);
  await caches.open(`${TILE_CACHE_PREFIX}melbourne`);

  const worker = loadWorker({
    scope,
    version: "2026-04",
    assets: ["index.html"],
    caches,
  });

  let activateDone: Promise<unknown> = Promise.resolve();
  worker.listeners.get("activate")?.({
    waitUntil: (promise: Promise<unknown>) => {
      activateDone = promise;
    },
  });
  await activateDone;

  assert.equal(worker.didClaim(), true);
  assert.equal(caches.stores.has(`waybook:${scope}:2026-01`), false);
  assert.equal(caches.stores.has(`waybook:${scope}:2026-02`), false);
  assert.equal(caches.stores.has(`waybook:${scope}:2026-03`), true);
  assert.equal(caches.stores.has(`${TILE_CACHE_PREFIX}melbourne`), true);
});
