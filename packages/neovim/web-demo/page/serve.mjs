// Minimal static file server for the demo page.
//
// Jobs the deployment target must also do:
//   1. answer single-range GETs with 206 + an exact Content-Range, which is what
//      unkernel's HTTP disk layer requires (a 200 is a hard error);
//   2. optionally send COOP/COEP so the page is cross-origin isolated, which is
//      what SharedArrayBuffer (fast keyboard transport) and cpus > 1 need;
//   3. with --no-range, answer Range requests with 200 + the full body, which
//      mimics Cloudflare Workers static assets. That is the honest local test
//      for the chunked deployment: the server cannot satisfy unkernel's
//      ranges at all, so only the service worker (page/sw.js) synthesizing
//      206 responses from chunk files can boot the demo;
//   4. apply a Cloudflare-style `_headers` file (exact paths and trailing-`*`
//      prefix patterns), so the headers a Workers deployment would send are
//      what local tests exercise. The file is `--headers FILE`, else
//      `_headers` at the site root when present. A built site carries no
//      `_headers` (the deployment passes nix/headers.txt to Cloudflare as
//      configuration), so pass `--headers nix/headers.txt` for it.
//
// Node stdlib only. Usage:
//   node serve.mjs [--root DIR] [--port 8765] [--coi] [--no-range]
//                  [--headers FILE] [--host 127.0.0.1]

import { createReadStream, promises as fs } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { createServer } from "node:http";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".erofs": "application/octet-stream",
  ".img": "application/octet-stream",
  ".snap": "application/octet-stream",
  ".md": "text/markdown; charset=utf-8",
};

const DEFAULT_PORT = 8765;
const DEFAULT_HOST = "127.0.0.1";
const ONE_HOUR = 60 * 60;
const ONE_YEAR = 365 * 24 * ONE_HOUR;

/**
 * Directories whose paths change with their content (the site build
 * hashes the image names and puts the pinned versions in the vendor path), so
 * they can be cached forever. site.json names the images and is revalidated;
 * the font keeps its name across rebuilds, so it falls through to the default.
 * Chunk files are named by their sha256, so chunks/ is immutable too, while
 * the manifests that list them (and sw.js, which must update in place) are
 * revalidated like the entry points.
 */
const IMMUTABLE_PREFIXES = ["chunks/", "img/", "vendor/"];
const REVALIDATE_NAMES = new Set(["site.json", "sw.js"]);
const REVALIDATE_SUFFIXES = [".chunks.json"];

/** Name of the Cloudflare-style header rules file at the site root. */
const HEADERS_FILE_NAME = "_headers";

/** The cache policy for a file: revalidate the entry points, freeze assets. */
function cacheControl(root, filePath) {
  const relative = filePath.slice(root.length + 1);

  if (
    REVALIDATE_NAMES.has(relative) ||
    REVALIDATE_SUFFIXES.some((suffix) => relative.endsWith(suffix)) ||
    extname(relative).toLowerCase() === ".html"
  ) {
    return "no-cache";
  }

  if (IMMUTABLE_PREFIXES.some((prefix) => relative.startsWith(prefix))) {
    return `public, max-age=${ONE_YEAR}, immutable`;
  }

  return `public, max-age=${ONE_HOUR}`;
}

/** Parses `--key value` and boolean flags off the command line. */
function parseArgs(argv) {
  const args = { coi: false, noRange: false };

  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];

    if (token === "--coi") {
      args.coi = true;
      continue;
    }

    if (token === "--no-range") {
      args.noRange = true;
      continue;
    }

    if (
      token === "--root" ||
      token === "--port" ||
      token === "--host" ||
      token === "--headers"
    ) {
      args[token.slice(2)] = argv[++i];
      continue;
    }

    throw new Error(`unknown argument: ${token}`);
  }

  return args;
}

/** Turns a URL path into an absolute file path inside `root`, or null if it escapes. */
function resolvePath(root, urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const relative = normalize(decoded).replace(/^(\.\.[/\\])+/, "");
  const absolute = join(root, relative);

  if (absolute !== root && !absolute.startsWith(root + sep)) {
    return null;
  }

  return absolute;
}

/** Parses `bytes=start-end` into {start, end} clamped to the file size, or null. */
function parseRange(header, size) {
  if (!header) {
    return null;
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) {
    // Multi-range and non-byte units are not used by unkernel.
    return null;
  }

  const [, rawStart, rawEnd] = match;

  // A suffix range (`bytes=-500`) means the last N bytes.
  if (rawStart === "") {
    const length = Number(rawEnd);
    if (!Number.isFinite(length) || length <= 0) {
      return null;
    }

    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd === "" ? size - 1 : Math.min(Number(rawEnd), size - 1);

  if (!Number.isFinite(start) || start >= size || end < start) {
    return null;
  }

  return { start, end };
}

/**
 * Loads `_headers` rules from `path`, if the file exists.
 *
 * Format (the subset of Cloudflare's that the deployment uses): a path line
 * (`/`, `/chunks/*`, ...) followed by indented `Name: value` lines; `#` lines
 * and blank lines are ignored. Placeholder patterns (`:name`) are not
 * supported; such a pattern simply never matches a literal path.
 */
async function loadHeadersRules(path) {
  let text;

  try {
    text = await fs.readFile(path, "utf8");
  } catch {
    return [];
  }

  const rules = [];
  let current = null;

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();

    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    // A path line starts in column 0; header lines are indented under it.
    if (!/^\s/.test(line)) {
      current = { pattern: trimmed, headers: new Map() };
      rules.push(current);
      continue;
    }

    if (!current) {
      continue;
    }

    const colon = trimmed.indexOf(":");

    if (colon > 0) {
      current.headers.set(
        trimmed.slice(0, colon).trim().toLowerCase(),
        trimmed.slice(colon + 1).trim(),
      );
    }
  }

  return rules;
}

/** True when a `_headers` pattern matches a request path (`/chunks/ab…`). */
function headersPatternMatches(pattern, requestPath) {
  if (pattern.endsWith("*")) {
    return requestPath.startsWith(pattern.slice(0, -1));
  }

  return requestPath === pattern;
}

/** Applies every matching `_headers` rule to the response headers, in order. */
function applyHeadersRules(headers, rules, relativePath) {
  const requestPath = `/${relativePath}`;

  for (const rule of rules) {
    if (!headersPatternMatches(rule.pattern, requestPath)) {
      continue;
    }

    for (const [name, value] of rule.headers) {
      headers[name] = value;
    }
  }
}

async function handle(request, response, config) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD" });
    response.end();
    return;
  }

  let filePath = resolvePath(config.root, request.url ?? "/");

  if (!filePath) {
    response.writeHead(403);
    response.end("forbidden");
    return;
  }

  let stat = await fs.stat(filePath).catch(() => null);

  // Directory request: serve its index.html.
  if (stat?.isDirectory()) {
    filePath = join(filePath, "index.html");
    stat = await fs.stat(filePath).catch(() => null);
  }

  if (!stat?.isFile()) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return;
  }

  const headers = {
    "content-type":
      MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream",
    "accept-ranges": "bytes",
    // HTML and the manifest are revalidated so a rebuilt page is picked up;
    // content-hashed images and pinned vendor files are immutable.
    "cache-control": cacheControl(config.root, filePath),
    // A stable validator makes unkernel's strict disk mode happy; a timestamp
    // is what every static host sends anyway.
    etag: `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`,
    "last-modified": stat.mtime.toUTCString(),
  };

  if (config.coi) {
    headers["cross-origin-opener-policy"] = "same-origin";
    headers["cross-origin-embedder-policy"] = "require-corp";
    headers["cross-origin-resource-policy"] = "same-origin";
  }

  // _headers rules win over both built-in policies, in file order, which is
  // what lets a Workers-style site carry its own COOP/COEP and cache rules.
  applyHeadersRules(
    headers,
    config.headersRules,
    filePath.slice(config.root.length + 1),
  );

  // --no-range mimics Workers static assets: the Range header is ignored and
  // the whole file goes out with a 200, however the client asked.
  const range = config.noRange
    ? null
    : parseRange(request.headers.range, stat.size);

  if (!range) {
    headers["content-length"] = String(stat.size);
    response.writeHead(200, headers);

    if (request.method === "HEAD") {
      response.end();
      return;
    }

    createReadStream(filePath).pipe(response);
    return;
  }

  // Single range: 206 with the exact interval unkernel validated against.
  headers["content-range"] = `bytes ${range.start}-${range.end}/${stat.size}`;
  headers["content-length"] = String(range.end - range.start + 1);
  response.writeHead(206, headers);

  if (request.method === "HEAD") {
    response.end();
    return;
  }

  createReadStream(filePath, { start: range.start, end: range.end }).pipe(
    response,
  );
}

const args = parseArgs(process.argv);
const root = resolve(args.root ?? process.cwd());

// An explicit --headers file wins; otherwise a `_headers` at the site root.
const headersPath = args.headers
  ? resolve(args.headers)
  : join(root, HEADERS_FILE_NAME);

const config = {
  root,
  coi: args.coi,
  noRange: args.noRange,
  headersRules: await loadHeadersRules(headersPath),
};
const port = Number(args.port ?? DEFAULT_PORT);
const host = args.host ?? DEFAULT_HOST;

const server = createServer((request, response) => {
  handle(request, response, config).catch((err) => {
    console.error("serve: request failed", err);
    response.writeHead(500);
    response.end("internal error");
  });
});

server.listen(port, host, () => {
  console.log(
    `serving ${config.root} on http://${host}:${port}/ (coi=${config.coi}, noRange=${config.noRange}, headersRules=${config.headersRules.length})`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
