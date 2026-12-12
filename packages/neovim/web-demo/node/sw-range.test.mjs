// Unit tests for page/sw.js, run in Node against a fake service-worker host.
//
// The real worker is loaded unmodified: the test installs fake `self`,
// `caches`, and `fetch` globals, evaluates sw.js, then drives the captured
// event handlers with real Request/Response objects. The fake fetch serves
// one synthetic image split into contract chunks, so corrupt-chunk,
// corrupt-cache, missing-manifest, and cache-hit cases are all staged by
// flipping stub state rather than by touching the worker.
//
// Run: nix shell nixpkgs#nodejs -c node node/sw-range.test.mjs
// Exits non-zero when any check fails.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/** Origin every fake URL lives under; registration scope is its root. */
const TEST_ORIGIN = "https://sw.test";

/** Image name the synthetic manifest is built for (`img/test.erofs`). */
const IMAGE_NAME = "test";

/** Contract chunk size used by the fixture image. */
const CHUNK_SIZE = 262144;

/** Chunk cache name sw.js must use (contract constant, mirrored here). */
const CHUNK_CACHE_NAME = "nvim-web-demo-chunks-v1";

/** Message types shared with sw.js (contract constants, mirrored here). */
const STATS_MESSAGE_TYPE = "nwd:stats";
const PREFETCH_MESSAGE_TYPE = "nwd:prefetch";
const WARM_PREFETCH_MESSAGE_TYPE = "nwd:warm-prefetch";
const PREFETCH_CANCEL_MESSAGE_TYPE = "nwd:prefetch-cancel";
const PREFETCH_DONE_MESSAGE_TYPE = "nwd:prefetch-done";

/** Deterministic synthetic image bytes: every byte depends on its offset. */
function makeImageBytes(size) {
  const bytes = new Uint8Array(size);

  for (let i = 0; i < size; i++) {
    bytes[i] = (i * 31 + 7) % 251;
  }

  return bytes;
}

/** Lowercase hex sha256 of a byte array, computed with Node's crypto. */
function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

// The fixture image: two full chunks and one short tail chunk.
const IMAGE_SIZE = 700000;
const imageBytes = makeImageBytes(IMAGE_SIZE);
const wholeSha256 = sha256Hex(imageBytes);
const chunkBytesByHex = new Map();
const chunkHexes = [];

for (let offset = 0; offset < IMAGE_SIZE; offset += CHUNK_SIZE) {
  const slice = imageBytes.slice(offset, offset + CHUNK_SIZE);
  const hex = sha256Hex(slice);
  chunkBytesByHex.set(hex, slice);
  chunkHexes.push(hex);
}

const manifest = {
  version: 1,
  name: IMAGE_NAME,
  size: IMAGE_SIZE,
  chunkSize: CHUNK_SIZE,
  sha256: wholeSha256,
  chunks: chunkHexes,
};

/** The quoted ETag sw.js must put on every synthesized response. */
const EXPECTED_ETAG = `"${wholeSha256}"`;

// ---------------------------------------------------------------------------
// Fake Cache API
// ---------------------------------------------------------------------------

/** Cache keys are URL strings; Request inputs key by their URL. */
function cacheKeyOf(input) {
  return typeof input === "string" ? input : input.url;
}

/**
 * In-memory Cache stand-in. match() hands back a fresh copy each time, like
 * the real Cache API, so consuming one response cannot drain the next.
 */
class FakeCache {
  constructor() {
    this.entries = new Map();
  }

  async match(input) {
    const entry = this.entries.get(cacheKeyOf(input));

    if (!entry) {
      return undefined;
    }

    return new Response(entry.bytes.slice(), { headers: entry.headers });
  }

  async put(input, response) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    this.entries.set(cacheKeyOf(input), {
      bytes,
      headers: Object.fromEntries(response.headers.entries()),
    });
  }

  async delete(input) {
    return this.entries.delete(cacheKeyOf(input));
  }
}

/** In-memory CacheStorage stand-in keyed by cache name. */
class FakeCaches {
  constructor() {
    this.byName = new Map();
  }

  async open(name) {
    if (!this.byName.has(name)) {
      this.byName.set(name, new FakeCache());
    }

    return this.byName.get(name);
  }

  async delete(name) {
    return this.byName.delete(name);
  }

  async keys() {
    return [...this.byName.keys()];
  }
}

// ---------------------------------------------------------------------------
// Fake network
// ---------------------------------------------------------------------------

/**
 * Mutable stub state, reset by loadServiceWorker() between test groups:
 * whether the manifest exists, which chunks the network corrupts, and how
 * many network chunk fetches each hex has actually cost.
 */
const stub = {
  manifestPresent: true,
  corruptHexes: new Set(),
  chunkFetches: new Map(),
  manifestFetches: 0,
  proxyResponder: null,
  // When set, chunk fetches wait on this promise after being counted, so a
  // test can hold a prefetch in flight and observe what must not start yet.
  chunkGate: null,
};

/** Restores every stub flag and counter to its initial state. */
function resetStub() {
  stub.manifestPresent = true;
  stub.corruptHexes.clear();
  stub.chunkFetches.clear();
  stub.manifestFetches = 0;
  stub.proxyResponder = null;
  stub.chunkGate = null;
}

/** How many times the network was asked for one chunk hex. */
function networkFetchesFor(hex) {
  return stub.chunkFetches.get(hex) ?? 0;
}

/**
 * The fake global fetch sw.js calls: manifests, chunk files, and (for the
 * missing-manifest case) a stand-in origin that serves the real image file.
 */
async function fakeFetch(input, init) {
  void init;
  const url = new URL(typeof input === "string" ? input : input.url);
  const isRequest = typeof input !== "string";

  // Manifest loads.
  if (url.pathname.endsWith(".chunks.json")) {
    stub.manifestFetches += 1;

    if (!stub.manifestPresent) {
      return new Response("no manifest", { status: 404 });
    }

    return new Response(JSON.stringify(manifest), {
      headers: { "content-type": "application/json" },
    });
  }

  // Chunk loads, optionally corrupted or gated by the test.
  if (url.pathname.includes("/chunks/")) {
    const hex = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
    stub.chunkFetches.set(hex, networkFetchesFor(hex) + 1);

    if (stub.chunkGate) {
      await stub.chunkGate;
    }

    const stored = chunkBytesByHex.get(hex);

    if (!stored) {
      return new Response("no such chunk", { status: 404 });
    }

    const served = stub.corruptHexes.has(hex) ? stored.slice() : stored.slice();

    if (stub.corruptHexes.has(hex)) {
      served[0] = served[0] ^ 0xff;
    }

    return new Response(served, {
      headers: { "content-type": "application/octet-stream" },
    });
  }

  // Anything else is the missing-manifest proxy path: the worker re-fetches
  // the original image request, which a legacy origin answers itself.
  if (isRequest && stub.proxyResponder) {
    return stub.proxyResponder(input);
  }

  return new Response("not found", { status: 404 });
}

// ---------------------------------------------------------------------------
// Worker loading
// ---------------------------------------------------------------------------

/** Event handlers captured from the most recent sw.js evaluation. */
const handlers = { fetch: null, message: null, install: null, activate: null };

/** Lifecycle flags the fake host records for install/activate assertions. */
const lifecycle = { skipWaitingCalls: 0, claimCalls: 0 };

/**
 * Evaluates sw.js fresh against reset fakes, so each test group gets clean
 * worker state (manifest memo, in-flight coalescing, counters).
 */
async function loadServiceWorker() {
  resetStub();
  handlers.fetch = null;
  handlers.message = null;
  handlers.install = null;
  handlers.activate = null;
  lifecycle.skipWaitingCalls = 0;
  lifecycle.claimCalls = 0;

  globalThis.self = globalThis;
  globalThis.registration = { scope: `${TEST_ORIGIN}/` };
  globalThis.caches = new FakeCaches();
  globalThis.fetch = fakeFetch;
  globalThis.clients = {
    claim: async () => {
      lifecycle.claimCalls += 1;
    },
  };
  globalThis.skipWaiting = async () => {
    lifecycle.skipWaitingCalls += 1;
  };
  globalThis.addEventListener = (type, handler) => {
    handlers[type] = handler;
  };

  const source = await readFile(
    new URL("../page/sw.js", import.meta.url),
    "utf8",
  );
  new Function(source)();

  assert.ok(handlers.fetch, "sw.js registered no fetch handler");
  assert.ok(handlers.message, "sw.js registered no message handler");
  assert.ok(handlers.install, "sw.js registered no install handler");
  assert.ok(handlers.activate, "sw.js registered no activate handler");
}

/**
 * Drives one fetch event. Returns the responded Response, or null when the
 * worker correctly stayed out of the way (no respondWith call).
 */
async function dispatchFetch(request) {
  let responsePromise = null;
  handlers.fetch({
    request,
    respondWith(promise) {
      responsePromise = promise;
    },
    waitUntil() {},
  });

  if (!responsePromise) {
    return null;
  }

  return responsePromise;
}

/** Builds a GET (or HEAD) Request for the virtual image URL. */
function imageRequest({ range, ifRange, method = "GET" } = {}) {
  const headers = {};

  if (range !== undefined) {
    headers.range = range;
  }

  if (ifRange !== undefined) {
    headers["if-range"] = ifRange;
  }

  return new Request(`${TEST_ORIGIN}/img/${IMAGE_NAME}.erofs`, {
    method,
    headers,
  });
}

/** Asks the worker for its counters through the message-handler port reply. */
async function workerStats() {
  let snapshot = null;
  const port = {
    postMessage(data) {
      snapshot = data;
    },
    close() {},
  };

  handlers.message({ data: { type: STATS_MESSAGE_TYPE }, ports: [port] });
  assert.ok(snapshot, "worker sent no stats snapshot");
  return snapshot.counters;
}

/** Reads a response body as bytes for exact comparison. */
async function bodyBytes(response) {
  return new Uint8Array(await response.arrayBuffer());
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

let failures = 0;

/** Runs one named check, recording (not throwing) failures so all report. */
async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`FAIL - ${name}\n  ${err?.stack ?? err}`);
  }
}

// HttpBase.open(): GET Range bytes=0-262143 must come back 206 with an exact
// Content-Range and a stable ETag validator.
await check(
  "open range returns exact 206 headers and first chunk",
  async () => {
    await loadServiceWorker();
    const response = await dispatchFetch(
      imageRequest({ range: `bytes=0-${CHUNK_SIZE - 1}` }),
    );

    assert.equal(response.status, 206);
    assert.equal(
      response.headers.get("content-range"),
      `bytes 0-${CHUNK_SIZE - 1}/${IMAGE_SIZE}`,
    );
    assert.equal(response.headers.get("content-length"), String(CHUNK_SIZE));
    assert.equal(response.headers.get("accept-ranges"), "bytes");
    assert.equal(response.headers.get("etag"), EXPECTED_ETAG);
    assert.equal(
      response.headers.get("cross-origin-resource-policy"),
      "same-origin",
    );
    assert.deepEqual(
      await bodyBytes(response),
      imageBytes.slice(0, CHUNK_SIZE),
    );
  },
);

// HttpBase reads are unaligned runs across its own 256 KiB chunks; the
// worker must slice across its chunk boundaries exactly.
await check("unaligned range slices across chunk boundaries", async () => {
  const response = await dispatchFetch(
    imageRequest({ range: "bytes=100000-400000" }),
  );

  assert.equal(response.status, 206);
  assert.equal(
    response.headers.get("content-range"),
    `bytes 100000-400000/${IMAGE_SIZE}`,
  );
  assert.deepEqual(await bodyBytes(response), imageBytes.slice(100000, 400001));
});

// rangeSize() in the SDK expects the end clamped to size-1 when the client
// asks past the end of a short image; the worker must clamp, not 416.
await check("range past EOF clamps to the last byte", async () => {
  const response = await dispatchFetch(
    imageRequest({ range: `bytes=${IMAGE_SIZE - 10}-999999999` }),
  );

  assert.equal(response.status, 206);
  assert.equal(
    response.headers.get("content-range"),
    `bytes ${IMAGE_SIZE - 10}-${IMAGE_SIZE - 1}/${IMAGE_SIZE}`,
  );
  assert.deepEqual(await bodyBytes(response), imageBytes.slice(-10));
});

// Open-ended and suffix forms are not sent by HttpBase but must not break.
await check(
  "open-ended and suffix ranges resolve to the image tail",
  async () => {
    const openEnded = await dispatchFetch(
      imageRequest({ range: "bytes=699000-" }),
    );
    assert.equal(openEnded.status, 206);
    assert.deepEqual(await bodyBytes(openEnded), imageBytes.slice(699000));

    const suffix = await dispatchFetch(imageRequest({ range: "bytes=-100" }));
    assert.equal(suffix.status, 206);
    assert.equal(
      suffix.headers.get("content-range"),
      `bytes ${IMAGE_SIZE - 100}-${IMAGE_SIZE - 1}/${IMAGE_SIZE}`,
    );
    assert.deepEqual(await bodyBytes(suffix), imageBytes.slice(-100));
  },
);

// Every chunk touched so far came from the network exactly once; repeating a
// range must be served from the Cache API with no new network fetches.
await check(
  "repeat ranges hit the Cache API without network fetches",
  async () => {
    const before = (await workerStats()).chunkNetworkFetches;
    const response = await dispatchFetch(
      imageRequest({ range: `bytes=0-${CHUNK_SIZE - 1}` }),
    );

    assert.equal(response.status, 206);
    assert.deepEqual(
      await bodyBytes(response),
      imageBytes.slice(0, CHUNK_SIZE),
    );

    const stats = await workerStats();
    assert.equal(stats.chunkNetworkFetches, before);
    assert.ok(
      stats.chunkCacheHits >= 1,
      `expected cache hits, got ${stats.chunkCacheHits}`,
    );
    assert.equal(stats.manifestFetches, 1);
  },
);

// HEAD carries the 206 headers (including the would-be length) and no body.
await check("HEAD range returns headers only", async () => {
  const response = await dispatchFetch(
    imageRequest({ method: "HEAD", range: "bytes=10-19" }),
  );

  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-length"), "10");
  assert.equal(
    response.headers.get("content-range"),
    `bytes 10-19/${IMAGE_SIZE}`,
  );
  assert.equal((await bodyBytes(response)).length, 0);
});

// A no-range GET is the SDK's whole-image prefetch shape: 200, full length,
// streamed body equal to the image. (erofs prefetch is 0, so unkernel never
// actually asks; the path exists so the shape is safe if it ever does.)
await check("no-range GET streams the whole image with 200", async () => {
  const response = await dispatchFetch(imageRequest());

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), String(IMAGE_SIZE));
  assert.equal(response.headers.get("etag"), EXPECTED_ETAG);
  assert.deepEqual(await bodyBytes(response), imageBytes);
});

// Ranges starting at EOF, and multi-range requests, are 416 with the size.
await check(
  "out-of-bounds and multi ranges are 416 with Content-Range */size",
  async () => {
    const atEof = await dispatchFetch(
      imageRequest({ range: `bytes=${IMAGE_SIZE}-${IMAGE_SIZE + 10}` }),
    );
    assert.equal(atEof.status, 416);
    assert.equal(atEof.headers.get("content-range"), `bytes */${IMAGE_SIZE}`);

    const multi = await dispatchFetch(
      imageRequest({ range: "bytes=0-10,20-30" }),
    );
    assert.equal(multi.status, 416);
    assert.equal(multi.headers.get("content-range"), `bytes */${IMAGE_SIZE}`);
  },
);

// If-Range gates on the validator: a stale validator yields the whole body,
// the current ETag yields the range. HttpBase never sends If-Range; this
// pins the worker's behavior for other clients.
await check(
  "If-Range mismatch falls back to 200, match honors the range",
  async () => {
    const stale = await dispatchFetch(
      imageRequest({ range: "bytes=0-99", ifRange: '"stale"' }),
    );
    assert.equal(stale.status, 200);
    assert.deepEqual(await bodyBytes(stale), imageBytes);

    const current = await dispatchFetch(
      imageRequest({ range: "bytes=0-99", ifRange: EXPECTED_ETAG }),
    );
    assert.equal(current.status, 206);
    assert.deepEqual(await bodyBytes(current), imageBytes.slice(0, 100));
  },
);

// Non-image requests and non-GET/HEAD methods are not intercepted at all.
await check(
  "non-image and non-GET requests are left to the network",
  async () => {
    const page = await dispatchFetch(new Request(`${TEST_ORIGIN}/index.html`));
    assert.equal(page, null);

    const chunk = await dispatchFetch(
      new Request(`${TEST_ORIGIN}/chunks/${chunkHexes[0]}`),
    );
    assert.equal(chunk, null);

    const post = await dispatchFetch(
      new Request(`${TEST_ORIGIN}/img/${IMAGE_NAME}.erofs`, { method: "POST" }),
    );
    assert.equal(post, null);
  },
);

// A corrupt network chunk must fail the read and must not be cached; once
// the network serves the right bytes again, the same range succeeds.
await check(
  "corrupt network chunk fails, is not cached, then recovers",
  async () => {
    await loadServiceWorker();
    stub.corruptHexes.add(chunkHexes[1]);

    const failed = await dispatchFetch(
      imageRequest({ range: `bytes=${CHUNK_SIZE}-${CHUNK_SIZE + 99}` }),
    );
    assert.equal(failed.status, 500);

    const cache = await globalThis.caches.open(CHUNK_CACHE_NAME);
    const cached = await cache.match(`${TEST_ORIGIN}/chunks/${chunkHexes[1]}`);
    assert.equal(cached, undefined);

    stub.corruptHexes.clear();
    const recovered = await dispatchFetch(
      imageRequest({ range: `bytes=${CHUNK_SIZE}-${CHUNK_SIZE + 99}` }),
    );
    assert.equal(recovered.status, 206);
    assert.deepEqual(
      await bodyBytes(recovered),
      imageBytes.slice(CHUNK_SIZE, CHUNK_SIZE + 100),
    );
    assert.ok(
      networkFetchesFor(chunkHexes[1]) >= 2,
      "expected corrupt attempts plus a clean refetch",
    );
  },
);

// A corrupted Cache API entry is detected by the same verification, evicted,
// and replaced by a clean network fetch instead of being served.
await check("corrupt cache entry is evicted and refetched", async () => {
  await loadServiceWorker();

  const first = await dispatchFetch(imageRequest({ range: "bytes=0-99" }));
  assert.equal(first.status, 206);
  await bodyBytes(first);
  const fetchesBefore = networkFetchesFor(chunkHexes[0]);

  const cache = await globalThis.caches.open(CHUNK_CACHE_NAME);
  const poisoned = chunkBytesByHex.get(chunkHexes[0]).slice();
  poisoned[10] = poisoned[10] ^ 0xff;
  await cache.put(
    `${TEST_ORIGIN}/chunks/${chunkHexes[0]}`,
    new Response(poisoned),
  );

  const second = await dispatchFetch(imageRequest({ range: "bytes=0-99" }));
  assert.equal(second.status, 206);
  assert.deepEqual(await bodyBytes(second), imageBytes.slice(0, 100));
  assert.ok(
    networkFetchesFor(chunkHexes[0]) > fetchesBefore,
    "expected a network refetch after cache corruption",
  );
});

// Without a manifest the worker proxies the original request, so a legacy
// site serving the real .erofs file behaves exactly as if no worker existed.
await check(
  "missing manifest proxies the original request untouched",
  async () => {
    await loadServiceWorker();
    stub.manifestPresent = false;
    stub.proxyResponder = (request) => {
      const range = request.headers.get("range");
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? "");

      if (!match) {
        return new Response(imageBytes.slice(), { status: 200 });
      }

      const start = Number(match[1]);
      const end = Math.min(Number(match[2]), IMAGE_SIZE - 1);
      return new Response(imageBytes.slice(start, end + 1), {
        status: 206,
        headers: {
          "content-range": `bytes ${start}-${end}/${IMAGE_SIZE}`,
          etag: '"legacy-origin"',
        },
      });
    };

    const response = await dispatchFetch(imageRequest({ range: "bytes=5-14" }));
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("etag"), '"legacy-origin"');
    assert.deepEqual(await bodyBytes(response), imageBytes.slice(5, 15));
  },
);

/**
 * Sends one prefetch-phase message and returns the worker's finish promise
 * (the promise it kept itself alive with), so a test can hold several
 * phases in flight at once instead of awaiting each in turn.
 */
function sendPrefetch(type, indexes, ports = []) {
  let finished = null;
  handlers.message({
    data: {
      type,
      chunks: indexes.map((index) => ({
        url: `${TEST_ORIGIN}/img/${IMAGE_NAME}.erofs`,
        index,
      })),
    },
    ports,
    waitUntil(promise) {
      finished = promise;
    },
  });
  assert.ok(finished, "worker did not keep itself alive for the prefetch");
  return finished;
}

/** Sends the page's boot prefetch message and waits for the worker to finish. */
async function prefetch(indexes) {
  await sendPrefetch(PREFETCH_MESSAGE_TYPE, indexes);
}

/** Sends a prefetch-cancel message for one phase. */
function cancelPrefetch(phase) {
  handlers.message({
    data: { type: PREFETCH_CANCEL_MESSAGE_TYPE, phase },
    ports: [],
    waitUntil() {},
  });
}

// The page lists the chunks a boot reads: each must be in the cache before
// the guest asks, so the guest's own read costs no network fetch.
await check("prefetched chunks are served without the network", async () => {
  await loadServiceWorker();
  await prefetch([0, 2]);
  assert.equal(networkFetchesFor(chunkHexes[0]), 1);
  assert.equal(networkFetchesFor(chunkHexes[1]), 0);
  assert.equal(networkFetchesFor(chunkHexes[2]), 1);

  const response = await dispatchFetch(imageRequest({ range: "bytes=0-99" }));
  assert.deepEqual(await bodyBytes(response), imageBytes.slice(0, 100));
  assert.equal(networkFetchesFor(chunkHexes[0]), 1);

  // A repeat visit finds everything cached.
  await prefetch([0, 2]);
  assert.equal(networkFetchesFor(chunkHexes[0]), 1);
});

// A guest read that arrives during the prefetch shares its download.
await check("a read during the prefetch fetches each chunk once", async () => {
  await loadServiceWorker();
  const [, response] = await Promise.all([
    prefetch([0, 1, 2]),
    dispatchFetch(imageRequest({ range: `bytes=0-${IMAGE_SIZE - 1}` })),
  ]);
  assert.deepEqual(await bodyBytes(response), imageBytes);

  for (const hex of chunkHexes) {
    assert.equal(networkFetchesFor(hex), 1);
  }
});

// The prefetch is a hint: one bad chunk neither rejects nor stops the rest.
await check("a failing prefetch leaves the other chunks cached", async () => {
  await loadServiceWorker();
  stub.corruptHexes.add(chunkHexes[0]);
  await prefetch([0, 1]);
  stub.corruptHexes.clear();

  const response = await dispatchFetch(imageRequest({ range: "bytes=0-99" }));
  assert.deepEqual(await bodyBytes(response), imageBytes.slice(0, 100));
  assert.equal(networkFetchesFor(chunkHexes[1]), 1);
});

// The warm phase must not start a single download while the boot phase is
// still running: the gated boot chunk proves the boot phase is in flight,
// and the warm counters must still read zero until the gate opens.
await check("warm prefetch waits for the boot prefetch", async () => {
  await loadServiceWorker();
  let releaseChunks = null;
  stub.chunkGate = new Promise((resolve) => {
    releaseChunks = resolve;
  });

  const bootDone = sendPrefetch(PREFETCH_MESSAGE_TYPE, [0]);
  const warmDone = sendPrefetch(WARM_PREFETCH_MESSAGE_TYPE, [1, 2]);
  await new Promise((resolve) => setTimeout(resolve, 50));

  assert.equal(networkFetchesFor(chunkHexes[0]), 1);
  assert.equal(networkFetchesFor(chunkHexes[1]), 0);
  assert.equal(networkFetchesFor(chunkHexes[2]), 0);
  assert.equal((await workerStats()).warmPrefetchChunks, 0);

  stub.chunkGate = null;
  releaseChunks();
  await Promise.all([bootDone, warmDone]);

  const stats = await workerStats();
  assert.equal(stats.bootPrefetchedChunks, 1);
  assert.equal(stats.warmPrefetchChunks, 2);
  assert.equal(stats.warmPrefetchedChunks, 2);
  assert.equal(stats.warmPrefetchFailedChunks, 0);
  assert.equal(networkFetchesFor(chunkHexes[1]), 1);
  assert.equal(networkFetchesFor(chunkHexes[2]), 1);
});

// The warm phase is a hint like the boot phase: one bad chunk neither
// rejects the phase nor stops the rest, and the counters say which failed.
await check("a failing warm chunk is counted and skipped over", async () => {
  await loadServiceWorker();
  stub.corruptHexes.add(chunkHexes[0]);
  await sendPrefetch(WARM_PREFETCH_MESSAGE_TYPE, [0, 1]);
  stub.corruptHexes.clear();

  const stats = await workerStats();
  assert.equal(stats.warmPrefetchChunks, 2);
  assert.equal(stats.warmPrefetchedChunks, 1);
  assert.equal(stats.warmPrefetchFailedChunks, 1);
  assert.equal(networkFetchesFor(chunkHexes[1]), 1);

  const response = await dispatchFetch(imageRequest({ range: "bytes=0-99" }));
  assert.deepEqual(await bodyBytes(response), imageBytes.slice(0, 100));
});

// Cancelling the warm phase while it still waits on the boot phase means
// it never touches the network: every warm chunk is counted as skipped.
await check(
  "a warm phase cancelled before starting fetches nothing",
  async () => {
    await loadServiceWorker();
    let releaseChunks = null;
    stub.chunkGate = new Promise((resolve) => {
      releaseChunks = resolve;
    });

    const bootDone = sendPrefetch(PREFETCH_MESSAGE_TYPE, [0]);
    const warmDone = sendPrefetch(WARM_PREFETCH_MESSAGE_TYPE, [1, 2]);
    cancelPrefetch("warm");

    stub.chunkGate = null;
    releaseChunks();
    await Promise.all([bootDone, warmDone]);

    assert.equal(networkFetchesFor(chunkHexes[1]), 0);
    assert.equal(networkFetchesFor(chunkHexes[2]), 0);

    const stats = await workerStats();
    assert.equal(stats.bootPrefetchedChunks, 1);
    assert.equal(stats.warmPrefetchChunks, 0);
    assert.equal(stats.warmPrefetchedChunks, 0);
    assert.equal(stats.warmPrefetchSkippedChunks, 2);
  },
);

// The page lends a reply port with each phase message; the worker answers
// on it with the phase name and a counters snapshot once the phase settles.
await check("a settled phase replies on the lent port", async () => {
  await loadServiceWorker();
  let reply = null;
  let resolveReply = null;
  const replyPromise = new Promise((resolve) => {
    resolveReply = resolve;
  });
  const port = {
    postMessage(data) {
      reply = data;
      resolveReply(data);
    },
    close() {},
  };

  const finished = sendPrefetch(WARM_PREFETCH_MESSAGE_TYPE, [2], [port]);
  await finished;
  await replyPromise;

  assert.equal(reply.type, PREFETCH_DONE_MESSAGE_TYPE);
  assert.equal(reply.phase, "warm");
  assert.equal(reply.counters.warmPrefetchedChunks, 1);
});

// install takes over immediately; activate claims clients and deletes chunk
// caches from older worker versions while keeping the current one.
await check(
  "install skips waiting and activate claims plus prunes old caches",
  async () => {
    await loadServiceWorker();
    await globalThis.caches.open("nvim-web-demo-chunks-v0");
    await globalThis.caches.open(CHUNK_CACHE_NAME);

    let installWaited = null;
    handlers.install({
      waitUntil(promise) {
        installWaited = promise;
      },
    });
    await installWaited;
    assert.equal(lifecycle.skipWaitingCalls, 1);

    let activateWaited = null;
    handlers.activate({
      waitUntil(promise) {
        activateWaited = promise;
      },
    });
    await activateWaited;
    assert.equal(lifecycle.claimCalls, 1);
    assert.deepEqual(await globalThis.caches.keys(), [CHUNK_CACHE_NAME]);
  },
);

// ---------------------------------------------------------------------------
// Result
// ---------------------------------------------------------------------------

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}

console.log("\nall sw-range checks passed");
