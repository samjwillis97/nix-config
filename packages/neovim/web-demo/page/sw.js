// Service worker that synthesizes HTTP Range responses for the virtual disk
// image URLs handed to unkernel.
//
// Why this exists: the deployment target (Cloudflare Workers static assets)
// answers Range requests with 200 + the full body, but unkernel's HTTP disk
// layer hard-requires 206. The images are therefore deployed as
// content-addressed chunk files plus a per-image manifest, and this worker
// reassembles 206 responses on the fly.
//
// What the pinned SDK (unkernel 0.3.0-261208-e33fa0c, dist/_chunks/core.mjs,
// HttpBase) actually sends, checked against the source:
//   - open(): one GET with `Range: bytes=0-262143` and `cache: "no-cache"`.
//     It throws unless the status is 206, and `rangeSize()` requires an exact
//     `Content-Range: bytes <start>-<min(end,size)-1>/<size>` header. It keeps
//     the response ETag (or Last-Modified) as a validator and, for read-only
//     disks (strict mode), rejects any later response whose validator differs.
//   - reads: single explicit ranges `bytes=<start>-<end-1>`, at most
//     maxRequest (4 MiB) per request, first with `cache: "force-cache"` and,
//     if validation fails, retried with `cache: "reload"` (#get).
//   - prefetch: ranges as above, except a whole-image prefetch sends a plain
//     GET and expects 200 (only reachable for unkernel's own sparse distro
//     format, whose header carries a prefetch size; erofs images have none).
//   - never sent by HttpBase: HEAD, If-Range, suffix ranges, multi-ranges.
//     They are still handled below so other clients and probes behave sanely.
//
// Contract (shared with the chunking build):
//   - virtual image URL (never deployed): <site>/img/<name>.erofs
//   - manifest: <site>/img/<name>.chunks.json
//       {"version":1,"name":<name>,"size":<bytes>,"chunkSize":<n>,
//        "sha256":"<hex of whole image>","chunks":["<hex>",...]}
//   - chunk files: <site>/chunks/<sha256hex> (raw bytes, shared across images)
//
// A request with no matching manifest is proxied to the network untouched, so
// legacy sites that deploy the real .erofs file (and ?distro= overrides) keep
// working with this worker registered.
//
// Registration and first-visit control are the page's job (main.js): a worker
// created by a controlled page (unkernel's worker mode) is itself controlled
// by the same service worker, so the worker-mode disk fetches land here too.

"use strict";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Cache API cache holding verified chunk bytes, keyed by chunk URL. */
const CHUNK_CACHE_NAME = "nvim-web-demo-chunks-v1";

/** Prefix of every chunk cache version; activate() deletes older versions. */
const CHUNK_CACHE_PREFIX = "nvim-web-demo-chunks-";

/** Directory (relative to the image URL's directory parent) holding chunks. */
const CHUNK_DIR_NAME = "chunks";

/** Suffix replacing `.erofs` to address an image's manifest. */
const MANIFEST_SUFFIX = ".chunks.json";

/** Matches `/img/<name>.erofs` at the end of a URL path, capturing <name>. */
const IMAGE_PATH_RE = /(?:^|\/)img\/([^/]+)\.erofs$/;

/** A lowercase hex sha256 digest (chunk file names and manifest entries). */
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

/** A non-negative decimal integer token (Range components, manifest fields). */
const DECIMAL_RE = /^\d+$/;

/** Message type the page sends to ask for the counters below. */
const STATS_MESSAGE_TYPE = "nwd:stats";

/** Message type that lists the chunks to download ahead of the guest. */
const PREFETCH_MESSAGE_TYPE = "nwd:prefetch";

/** Message type that lists the background (warm) chunks to download next. */
const WARM_PREFETCH_MESSAGE_TYPE = "nwd:warm-prefetch";

/** Message type that cancels a prefetch phase's not-yet-started chunks. */
const PREFETCH_CANCEL_MESSAGE_TYPE = "nwd:prefetch-cancel";

/** Message type of the reply that tells the page a prefetch phase finished. */
const PREFETCH_DONE_MESSAGE_TYPE = "nwd:prefetch-done";

/** Prefetch phases, as named in messages and counter fields. */
const PREFETCH_PHASE_BOOT = "boot";
const PREFETCH_PHASE_WARM = "warm";

/** Message type that asks a waiting worker to take over immediately. */
const SKIP_WAITING_MESSAGE_TYPE = "SKIP_WAITING";

/** How many chunk loads may run at once while assembling one range. */
const FETCH_CONCURRENCY = 6;

/**
 * How many prefetch downloads may run at once. A chunk missing from the edge
 * cache waits 0.3-0.6 s for its first byte, so the prefetch has to overlap
 * those waits; HTTP/2 carries all of them on one connection.
 */
const PREFETCH_CONCURRENCY = 48;

/**
 * How many warm downloads may run at once. The guest is already running when
 * the warm list starts, so it downloads gently in the background and never
 * competes with the guest's own reads for bandwidth.
 */
const WARM_PREFETCH_CONCURRENCY = 16;

/** Network attempts per chunk before giving up (force-cache, then reload). */
const MAX_CHUNK_ATTEMPTS = 2;

/** Ranges longer than this stream instead of being assembled in memory. */
const STREAM_THRESHOLD_BYTES = 32 * 1024 * 1024;

const METHOD_GET = "GET";
const METHOD_HEAD = "HEAD";

const STATUS_OK = 200;
const STATUS_PARTIAL_CONTENT = 206;
const STATUS_RANGE_NOT_SATISFIABLE = 416;
const STATUS_INTERNAL_ERROR = 500;

const RANGE_UNIT_BYTES = "bytes";
const RANGE_SEPARATOR = "-";
const RANGE_STAR = "*";

const CONTENT_TYPE_OCTET_STREAM = "application/octet-stream";
const CONTENT_TYPE_TEXT = "text/plain; charset=utf-8";
const CORP_SAME_ORIGIN = "same-origin";
const ACCEPT_RANGES_BYTES = "bytes";

/**
 * Cache policy for synthesized image responses: this worker's Cache API chunk
 * store is the cache, so the HTTP cache must not keep range responses keyed
 * by the stable virtual URL across deploys.
 */
const IMAGE_RESPONSE_CACHE_CONTROL = "private, no-store";

/** Chunk responses are content-addressed, so they may be cached forever. */
const CHUNK_CACHE_CONTROL = "public, max-age=31536000, immutable";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * Counters for the local tests and the page's diagnostics. `bytesServed`
 * counts bytes the worker itself synthesized (proxied responses excluded).
 */
const counters = {
  imageRequests: 0,
  rangeRequests: 0,
  bytesServed: 0,
  chunkNetworkFetches: 0,
  chunkNetworkBytes: 0,
  chunkCacheHits: 0,
  chunkVerifications: 0,
  manifestFetches: 0,
  // Per-phase prefetch tallies: requested when a phase starts processing,
  // then how many of its chunks landed, failed, or were skipped (cancelled
  // or never started because the phase was cancelled first).
  bootPrefetchChunks: 0,
  bootPrefetchedChunks: 0,
  bootPrefetchFailedChunks: 0,
  bootPrefetchSkippedChunks: 0,
  warmPrefetchChunks: 0,
  warmPrefetchedChunks: 0,
  warmPrefetchFailedChunks: 0,
  warmPrefetchSkippedChunks: 0,
};

/** In-flight and settled manifest loads, keyed by manifest URL. */
const manifestPromises = new Map();

/** In-flight chunk loads, keyed by chunk sha256 hex, for coalescing. */
const chunkInflight = new Map();

/** The opened chunk cache, as a promise so concurrent opens share one. */
let chunkCachePromise = null;

/**
 * The live prefetch job per phase ({ cancelled, promise } or null). The
 * warm job waits on the boot job captured here, and a cancel message flips
 * its job's flag so not-yet-started chunks are skipped instead of fetched.
 */
const prefetchJobs = {
  [PREFETCH_PHASE_BOOT]: null,
  [PREFETCH_PHASE_WARM]: null,
};

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

/** Takes over as soon as the worker installs; the page re-checks control. */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

/** Claims existing clients and drops chunk caches from older versions. */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (name.startsWith(CHUNK_CACHE_PREFIX) && name !== CHUNK_CACHE_NAME) {
          await caches.delete(name);
        }
      }

      await self.clients.claim();
    })(),
  );
});

/** Answers SKIP_WAITING, the page's prefetch list and its stats requests. */
self.addEventListener("message", (event) => {
  if (event.data?.type === SKIP_WAITING_MESSAGE_TYPE) {
    self.skipWaiting();
    return;
  }

  if (
    event.data?.type === PREFETCH_MESSAGE_TYPE ||
    event.data?.type === WARM_PREFETCH_MESSAGE_TYPE
  ) {
    startPrefetchPhase(event);
    return;
  }

  if (event.data?.type === PREFETCH_CANCEL_MESSAGE_TYPE) {
    cancelPrefetchPhase(event.data.phase);
    return;
  }

  if (event.data?.type !== STATS_MESSAGE_TYPE) {
    return;
  }

  // Reply on the transferred port when the page provided one (MessageChannel);
  // a plain client source only needs postMessage.
  const snapshot = { type: STATS_MESSAGE_TYPE, counters: { ...counters } };

  if (event.ports && event.ports.length > 0) {
    event.ports[0].postMessage(snapshot);
    return;
  }

  if (event.source && typeof event.source.postMessage === "function") {
    event.source.postMessage(snapshot);
  }
});

// ---------------------------------------------------------------------------
// Manifests
// ---------------------------------------------------------------------------

/**
 * Validates one parsed manifest against the contract shape.
 *
 * A shape failure is a broken deployment, not a missing manifest, so it
 * throws: the fetch handler turns it into a 500 instead of silently proxying
 * the virtual URL to a server that does not have the file.
 */
function validateManifest(manifest, imageName, manifestUrl) {
  const fail = (what) => {
    throw new Error(`${manifestUrl}: invalid chunk manifest: ${what}`);
  };

  if (!manifest || typeof manifest !== "object") {
    fail("not an object");
  }

  if (manifest.version !== 1) {
    fail(`unsupported version ${manifest.version}`);
  }

  if (manifest.name !== imageName) {
    fail(`name is ${manifest.name}, expected ${imageName}`);
  }

  if (!Number.isSafeInteger(manifest.size) || manifest.size < 0) {
    fail(`size is ${manifest.size}`);
  }

  if (!Number.isSafeInteger(manifest.chunkSize) || manifest.chunkSize <= 0) {
    fail(`chunkSize is ${manifest.chunkSize}`);
  }

  if (!SHA256_HEX_RE.test(manifest.sha256 ?? "")) {
    fail(`sha256 is ${manifest.sha256}`);
  }

  if (!Array.isArray(manifest.chunks)) {
    fail("chunks is not an array");
  }

  // The chunk list must cover the image exactly: ceil(size / chunkSize)
  // entries, the last of which may be short.
  const expectedChunks =
    manifest.size === 0 ? 0 : Math.ceil(manifest.size / manifest.chunkSize);

  if (manifest.chunks.length !== expectedChunks) {
    fail(`has ${manifest.chunks.length} chunks, expected ${expectedChunks}`);
  }

  for (const hex of manifest.chunks) {
    if (!SHA256_HEX_RE.test(hex)) {
      fail(`chunk entry is not a sha256 hex digest: ${hex}`);
    }
  }

  return manifest;
}

/**
 * Loads (once per worker lifetime) the manifest for one virtual image URL.
 *
 * Returns null only when the server answers 404: that is the legacy layout,
 * where the real .erofs file is deployed and the caller proxies the request.
 * The no-cache fetch mode makes a restarted worker revalidate the manifest,
 * so a new deploy is picked up without serving a stale chunk list.
 */
function loadManifest(imageUrl, imageName) {
  const manifestUrl = new URL(
    `${imageName}${MANIFEST_SUFFIX}`,
    new URL("./", imageUrl),
  );
  const key = manifestUrl.href;
  const existing = manifestPromises.get(key);

  if (existing) {
    return existing;
  }

  const promise = (async () => {
    counters.manifestFetches += 1;

    const response = await fetch(manifestUrl.href, { cache: "no-cache" });

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error(`${manifestUrl.href}: HTTP ${response.status}`);
    }

    const manifest = await response.json();
    return validateManifest(manifest, imageName, manifestUrl.href);
  })();

  manifestPromises.set(key, promise);

  // A 404 verdict must not stick for the worker's whole lifetime, or a chunked
  // deploy added later would stay invisible until the worker restarts.
  promise.then(
    (manifest) => {
      if (manifest === null) {
        manifestPromises.delete(key);
      }
    },
    () => {
      manifestPromises.delete(key);
    },
  );

  return promise;
}

// ---------------------------------------------------------------------------
// Chunks: fetch, verify, cache, coalesce
// ---------------------------------------------------------------------------

/** Opens the chunk cache once and shares the promise between callers. */
function openChunkCache() {
  if (!chunkCachePromise) {
    chunkCachePromise = caches.open(CHUNK_CACHE_NAME);
  }

  return chunkCachePromise;
}

/** The content-addressed URL of one chunk, relative to the image's site. */
function chunkUrlFor(imageUrl, hex) {
  // The image lives at <site>/img/<name>.erofs, so ../chunks/ is <site>/chunks/.
  return new URL(`../${CHUNK_DIR_NAME}/${hex}`, imageUrl);
}

/** Lowercase hex sha256 of a byte array, via WebCrypto. */
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** True when the bytes hash to the expected chunk hex digest. */
async function verifyChunk(bytes, expectedHex) {
  counters.chunkVerifications += 1;
  return (await sha256Hex(bytes)) === expectedHex;
}

/**
 * Fetches one chunk from the network and verifies it before returning.
 *
 * The first attempt may use the HTTP cache (the URL is content-addressed, so
 * a cached body can only be the right bytes or a poisoned cache); a failed
 * verification retries with cache:"reload" to bypass a poisoned HTTP cache.
 */
async function fetchChunkFromNetwork(chunkUrl, expectedHex) {
  const cacheModes = ["force-cache", "reload"];

  for (let attempt = 0; attempt < MAX_CHUNK_ATTEMPTS; attempt++) {
    counters.chunkNetworkFetches += 1;

    const response = await fetch(chunkUrl.href, {
      cache: cacheModes[Math.min(attempt, cacheModes.length - 1)],
    });

    if (!response.ok) {
      throw new Error(`${chunkUrl.href}: HTTP ${response.status}`);
    }

    const bytes = new Uint8Array(await response.arrayBuffer());
    counters.chunkNetworkBytes += bytes.length;

    if (await verifyChunk(bytes, expectedHex)) {
      return bytes;
    }

    if (attempt + 1 >= MAX_CHUNK_ATTEMPTS) {
      throw new Error(
        `${chunkUrl.href}: sha256 mismatch (expected ${expectedHex})`,
      );
    }
  }

  // Unreachable: the loop either returns or throws on its last attempt.
  throw new Error(
    `${chunkUrl.href}: sha256 mismatch (expected ${expectedHex})`,
  );
}

/**
 * Loads one chunk by index: Cache API first, network second, always verified.
 *
 * Expected length is derived from the manifest position, so a truncated or
 * padded body fails even before the digest check. A cached entry that fails
 * either check is evicted and refetched from the network.
 */
async function loadChunk(manifest, imageUrl, index) {
  const hex = manifest.chunks[index];
  const chunkUrl = chunkUrlFor(imageUrl, hex);
  const expectedLength =
    index < manifest.chunks.length - 1
      ? manifest.chunkSize
      : manifest.size - index * manifest.chunkSize;
  const cache = await openChunkCache();
  const cached = await cache.match(chunkUrl.href);

  if (cached) {
    const bytes = new Uint8Array(await cached.arrayBuffer());

    if (bytes.length === expectedLength && (await verifyChunk(bytes, hex))) {
      counters.chunkCacheHits += 1;
      return bytes;
    }

    await cache.delete(chunkUrl.href);
  }

  const bytes = await fetchChunkFromNetwork(chunkUrl, hex);

  if (bytes.length !== expectedLength) {
    throw new Error(
      `${chunkUrl.href}: ${bytes.length} bytes, expected ${expectedLength}`,
    );
  }

  // Caching is best-effort: a full Cache API store must not fail the read.
  try {
    await cache.put(
      chunkUrl.href,
      new Response(bytes, {
        headers: {
          "content-type": CONTENT_TYPE_OCTET_STREAM,
          "cache-control": CHUNK_CACHE_CONTROL,
          "cross-origin-resource-policy": CORP_SAME_ORIGIN,
        },
      }),
    );
  } catch (err) {
    console.warn(`[sw] caching ${hex} failed:`, err);
  }

  return bytes;
}

/**
 * Coalesces concurrent loads of the same chunk onto one promise, so parallel
 * range requests (reads, read-ahead) fetch each chunk from the network once.
 */
function getChunk(manifest, imageUrl, index) {
  const hex = manifest.chunks[index];
  const existing = chunkInflight.get(hex);

  if (existing) {
    return existing;
  }

  const promise = loadChunk(manifest, imageUrl, index);
  chunkInflight.set(hex, promise);
  promise.then(
    () => {
      chunkInflight.delete(hex);
    },
    () => {
      chunkInflight.delete(hex);
    },
  );
  return promise;
}

/**
 * Puts one chunk of an image into the chunk cache unless it is there already.
 * The cached bytes are not read back here: loadChunk() verifies them when the
 * guest asks.
 */
async function prefetchChunk(imageUrl, index) {
  const imageName = IMAGE_PATH_RE.exec(imageUrl.pathname)?.[1];
  const manifest = imageName ? await loadManifest(imageUrl, imageName) : null;
  const hex = manifest?.chunks[index];

  if (!hex) {
    throw new Error(`${imageUrl.href} has no chunk ${index}`);
  }

  const cache = await openChunkCache();

  if (await cache.match(chunkUrlFor(imageUrl, hex).href)) {
    return;
  }

  await getChunk(manifest, imageUrl, index);
}

/**
 * Starts one prefetch phase from a page message.
 *
 * The boot phase runs at the full prefetch concurrency; the warm phase
 * waits for the boot job captured at message time, so the two never compete
 * (the page also only sends warm once the guest runs). When the page lends
 * a reply port, the worker answers on it once the phase settles: landed,
 * failed, or skipped chunks are all counted in the stats snapshot either
 * way, and a failed chunk never rejects the phase.
 */
function startPrefetchPhase(event) {
  const isWarm = event.data.type === WARM_PREFETCH_MESSAGE_TYPE;
  const phase = isWarm ? PREFETCH_PHASE_WARM : PREFETCH_PHASE_BOOT;

  const job = { cancelled: false, promise: null };
  prefetchJobs[phase] = job;

  const waitFor = isWarm
    ? (prefetchJobs[PREFETCH_PHASE_BOOT]?.promise ?? null)
    : null;
  const concurrency = isWarm ? WARM_PREFETCH_CONCURRENCY : PREFETCH_CONCURRENCY;

  const promise = prefetchChunks(event.data.chunks ?? [], {
    phase,
    concurrency,
    waitFor,
    job,
  });
  job.promise = promise;

  const replyPort =
    event.ports && event.ports.length > 0 ? event.ports[0] : null;
  const settled = replyPort
    ? promise.then(() => {
        replyPort.postMessage({
          type: PREFETCH_DONE_MESSAGE_TYPE,
          phase,
          counters: { ...counters },
        });
      })
    : promise;

  event.waitUntil(settled);
}

/**
 * Cancels one prefetch phase: chunks not yet started are skipped, in-flight
 * loads finish and populate the cache, and the guest's own reads are
 * unaffected either way. Unknown phases and phases with no live job are
 * no-ops; the default phase is warm, the only one the page cancels.
 */
function cancelPrefetchPhase(phase) {
  const targetPhase =
    phase === PREFETCH_PHASE_BOOT ? PREFETCH_PHASE_BOOT : PREFETCH_PHASE_WARM;
  const job = prefetchJobs[targetPhase];

  if (job) {
    job.cancelled = true;
  }
}

/**
 * Downloads one phase's chunks in the given order.
 *
 * Guest reads do not queue behind this: they start their own load, or join
 * the one already in flight. Failures are only logged and counted, because
 * the guest's read of the same chunk retries and reports for real. A phase
 * cancelled before it starts (still waiting on the boot phase) skips every
 * chunk without touching the network.
 */
async function prefetchChunks(
  chunks,
  {
    phase = PREFETCH_PHASE_BOOT,
    concurrency = PREFETCH_CONCURRENCY,
    waitFor = null,
    job = null,
  } = {},
) {
  // The warm phase never competes with the boot phase for the connection.
  if (waitFor) {
    await waitFor.catch(() => {});
  }

  const requestedField = `${phase}PrefetchChunks`;
  const prefetchedField = `${phase}PrefetchedChunks`;
  const failedField = `${phase}PrefetchFailedChunks`;

  if (job?.cancelled) {
    counters[`${phase}PrefetchSkippedChunks`] += chunks.length;
    console.warn(
      `[sw] ${phase} prefetch cancelled before starting; skipped ${chunks.length} chunks`,
    );
    return;
  }

  counters[requestedField] += chunks.length;
  let failed = 0;

  await mapWithConcurrency(
    chunks,
    async ({ url, index }) => {
      // Cancellation is checked per chunk: the queue stops starting new
      // downloads, while in-flight ones still land in the cache.
      if (job?.cancelled) {
        counters[`${phase}PrefetchSkippedChunks`] += 1;
        return;
      }

      try {
        await prefetchChunk(new URL(url), index);
        counters[prefetchedField] += 1;
      } catch (err) {
        failed += 1;
        counters[failedField] += 1;
        console.warn("[sw] prefetch failed:", err);
      }
    },
    concurrency,
  );

  if (failed > 0) {
    console.warn(`[sw] ${failed} of ${chunks.length} prefetches failed`);
  }
}

/**
 * Runs `runOne` over `items` with at most `concurrency` calls in flight,
 * preserving order. Settles every item first so one failure does not orphan
 * the sibling loads (which still populate the cache for the retry).
 */
async function mapWithConcurrency(
  items,
  runOne,
  concurrency = FETCH_CONCURRENCY,
) {
  const results = Array.from({ length: items.length });
  let nextIndex = 0;

  async function worker() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;

      if (index >= items.length) {
        return;
      }

      results[index] = await runOne(items[index], index);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  const workers = Array.from({ length: workerCount }, () => worker());
  const settled = await Promise.allSettled(workers);

  for (const outcome of settled) {
    if (outcome.status === "rejected") {
      throw outcome.reason;
    }
  }

  return results;
}

// ---------------------------------------------------------------------------
// Byte ranges over the virtual image
// ---------------------------------------------------------------------------

/**
 * Parses a Range header against the image size.
 *
 * Returns one of:
 *   { kind: "none" }                          no usable Range (absent, or a
 *                                             unit this worker does not serve)
 *   { kind: "range", start, end }             inclusive, clamped to the image
 *   { kind: "unsatisfiable" }                 well-formed but outside the image
 *   { kind: "invalid" }                       malformed or multi-range bytes
 */
function parseRange(header, size) {
  if (!header || !header.trim()) {
    return { kind: "none" };
  }

  const match = /^([a-z]+)=(.*)$/i.exec(header.trim());

  if (!match) {
    return { kind: "invalid" };
  }

  // An unknown range unit is ignored by definition (serve the whole body).
  if (match[1].toLowerCase() !== RANGE_UNIT_BYTES) {
    return { kind: "none" };
  }

  const spec = match[2].trim();

  // Multi-range responses (multipart/byteranges) are not synthesized: the
  // SDK never asks, and a 416 tells the caller plainly instead of guessing.
  if (spec.includes(",")) {
    return { kind: "invalid" };
  }

  const parts = spec.split(RANGE_SEPARATOR);

  if (parts.length !== 2) {
    return { kind: "invalid" };
  }

  const [rawStart, rawEnd] = parts;

  // Suffix range (`bytes=-500`): the last N bytes of the image.
  if (rawStart === "") {
    if (!DECIMAL_RE.test(rawEnd)) {
      return { kind: "invalid" };
    }

    const suffixLength = Number(rawEnd);

    if (suffixLength === 0 || size === 0) {
      return { kind: "unsatisfiable" };
    }

    return {
      kind: "range",
      start: Math.max(0, size - suffixLength),
      end: size - 1,
    };
  }

  if (!DECIMAL_RE.test(rawStart)) {
    return { kind: "invalid" };
  }

  const start = Number(rawStart);

  if (!Number.isSafeInteger(start)) {
    return { kind: "invalid" };
  }

  if (start >= size) {
    return { kind: "unsatisfiable" };
  }

  // Open-ended range (`bytes=500-`): through the end of the image.
  if (rawEnd === "") {
    return { kind: "range", start, end: size - 1 };
  }

  if (!DECIMAL_RE.test(rawEnd)) {
    return { kind: "invalid" };
  }

  const requestedEnd = Number(rawEnd);

  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: "invalid" };
  }

  return { kind: "range", start, end: Math.min(requestedEnd, size - 1) };
}

/** The chunk indexes covering the inclusive byte range [start, end]. */
function chunkIndexesFor(manifest, start, end) {
  const first = Math.floor(start / manifest.chunkSize);
  const last = Math.floor(end / manifest.chunkSize);
  const indexes = [];

  for (let index = first; index <= last; index++) {
    indexes.push(index);
  }

  return indexes;
}

/** Assembles one inclusive range into a single buffer (the common path). */
async function assembleRange(manifest, imageUrl, start, end) {
  const indexes = chunkIndexesFor(manifest, start, end);
  const chunks = await mapWithConcurrency(indexes, (index) =>
    getChunk(manifest, imageUrl, index),
  );
  const out = new Uint8Array(end - start + 1);

  for (let i = 0; i < indexes.length; i++) {
    const index = indexes[i];
    const chunkStart = index * manifest.chunkSize;
    const sliceStart = Math.max(start, chunkStart);
    const sliceEnd = Math.min(end, chunkStart + chunks[i].length - 1);
    out.set(
      chunks[i].subarray(sliceStart - chunkStart, sliceEnd - chunkStart + 1),
      sliceStart - start,
    );
  }

  return out;
}

/**
 * Streams one inclusive range for very large requests and whole-image GETs,
 * keeping at most FETCH_CONCURRENCY chunk loads in flight and yielding the
 * chunks in order as their bytes become readable.
 */
function streamRange(manifest, imageUrl, start, end) {
  const firstChunk = Math.floor(start / manifest.chunkSize);
  const lastChunk = Math.floor(end / manifest.chunkSize);
  const pending = new Map();
  let nextToFetch = firstChunk;
  let nextToYield = firstChunk;
  let cancelled = false;

  return new ReadableStream({
    async pull(controller) {
      if (cancelled) {
        return;
      }

      // Top up the lookahead window so slow chunks do not serialize the read.
      while (pending.size < FETCH_CONCURRENCY && nextToFetch <= lastChunk) {
        const index = nextToFetch;
        pending.set(index, getChunk(manifest, imageUrl, index));
        nextToFetch += 1;
      }

      if (nextToYield > lastChunk) {
        controller.close();
        return;
      }

      const promise = pending.get(nextToYield);
      pending.delete(nextToYield);

      let chunk;

      try {
        chunk = await promise;
      } catch (err) {
        controller.error(err);
        return;
      }

      if (cancelled) {
        return;
      }

      const chunkStart = nextToYield * manifest.chunkSize;
      const sliceStart = Math.max(start, chunkStart);
      const sliceEnd = Math.min(end, chunkStart + chunk.length - 1);
      const slice = chunk.subarray(
        sliceStart - chunkStart,
        sliceEnd - chunkStart + 1,
      );

      counters.bytesServed += slice.length;
      controller.enqueue(slice);
      nextToYield += 1;

      if (nextToYield > lastChunk) {
        controller.close();
      }
    },
    cancel() {
      // In-flight chunk loads still finish and populate the cache; their
      // results are simply never enqueued.
      cancelled = true;
    },
  });
}

// ---------------------------------------------------------------------------
// Image request handling
// ---------------------------------------------------------------------------

/** Headers every synthesized image response carries. */
function imageResponseHeaders(manifest) {
  return {
    "content-type": CONTENT_TYPE_OCTET_STREAM,
    "accept-ranges": ACCEPT_RANGES_BYTES,
    // The validator is the whole-image sha256, quoted: HttpBase compares it
    // across responses and refuses the read if it ever changes.
    etag: `"${manifest.sha256}"`,
    "cross-origin-resource-policy": CORP_SAME_ORIGIN,
    "cache-control": IMAGE_RESPONSE_CACHE_CONTROL,
  };
}

/** A 416 response naming the image size, per RFC 9110 section 15.5.21. */
function rangeNotSatisfiableResponse(manifest, isHead) {
  const headers = imageResponseHeaders(manifest);
  headers["content-range"] =
    `${RANGE_UNIT_BYTES} ${RANGE_STAR}/${manifest.size}`;
  headers["content-length"] = "0";
  return new Response(isHead ? null : "", {
    status: STATUS_RANGE_NOT_SATISFIABLE,
    headers,
  });
}

/**
 * Handles one intercepted image request (GET or HEAD, /img/<name>.erofs).
 *
 * With a manifest, this synthesizes the exact 206/200 responses HttpBase
 * validates. Without one, the original request is proxied to the network so
 * a legacy deployment serving the real file keeps working.
 */
async function handleImageRequest(request, imageUrl, imageName) {
  const manifest = await loadManifest(imageUrl, imageName);

  if (!manifest) {
    return fetch(request);
  }

  counters.imageRequests += 1;
  const isHead = request.method === METHOD_HEAD;
  const etag = `"${manifest.sha256}"`;
  const headers = imageResponseHeaders(manifest);

  // If-Range gates the range on the validator the client last saw. HttpBase
  // never sends it; honor it anyway by falling back to the whole body.
  const ifRange = request.headers.get("if-range");
  const rangeHeader = request.headers.get("range");
  const effectiveRangeHeader =
    ifRange && ifRange.trim() !== etag && ifRange.trim() !== manifest.sha256
      ? null
      : rangeHeader;

  const parsed = parseRange(effectiveRangeHeader, manifest.size);

  if (parsed.kind === "invalid" || parsed.kind === "unsatisfiable") {
    return rangeNotSatisfiableResponse(manifest, isHead);
  }

  // No-range requests are whole-image GETs (status 200, streamed), which
  // HttpBase only issues for a whole-image prefetch.
  if (parsed.kind === "none") {
    headers["content-length"] = String(manifest.size);

    if (isHead || manifest.size === 0) {
      return new Response(null, { status: STATUS_OK, headers });
    }

    return new Response(streamRange(manifest, imageUrl, 0, manifest.size - 1), {
      status: STATUS_OK,
      headers,
    });
  }

  counters.rangeRequests += 1;
  const { start, end } = parsed;
  headers["content-range"] =
    `${RANGE_UNIT_BYTES} ${start}-${end}/${manifest.size}`;
  headers["content-length"] = String(end - start + 1);

  if (isHead) {
    return new Response(null, { status: STATUS_PARTIAL_CONTENT, headers });
  }

  // Ordinary disk reads are at most a few MiB and are assembled whole; the
  // streaming path is for oversized ranges so memory stays bounded.
  if (end - start + 1 > STREAM_THRESHOLD_BYTES) {
    return new Response(streamRange(manifest, imageUrl, start, end), {
      status: STATUS_PARTIAL_CONTENT,
      headers,
    });
  }

  const bytes = await assembleRange(manifest, imageUrl, start, end);
  counters.bytesServed += bytes.length;
  return new Response(bytes, { status: STATUS_PARTIAL_CONTENT, headers });
}

/**
 * Intercepts GET/HEAD requests for virtual image URLs and answers them from
 * the chunk store. Everything else (including chunk files themselves) is
 * left to the network by not calling respondWith at all.
 */
self.addEventListener("fetch", (event) => {
  const { request } = event;

  if (request.method !== METHOD_GET && request.method !== METHOD_HEAD) {
    return;
  }

  let imageUrl;

  try {
    imageUrl = new URL(request.url);
  } catch {
    return;
  }

  const match = IMAGE_PATH_RE.exec(imageUrl.pathname);

  if (!match) {
    return;
  }

  let imageName;

  try {
    imageName = decodeURIComponent(match[1]);
  } catch {
    return;
  }

  event.respondWith(
    (async () => {
      try {
        return await handleImageRequest(request, imageUrl, imageName);
      } catch (err) {
        console.error(`[sw] ${request.url} failed:`, err);
        return new Response(`chunk store error: ${err?.message ?? err}\n`, {
          status: STATUS_INTERNAL_ERROR,
          headers: {
            "content-type": CONTENT_TYPE_TEXT,
            "cross-origin-resource-policy": CORP_SAME_ORIGIN,
          },
        });
      }
    })(),
  );
});
