// Minimal static file server for the demo page.
//
// Two jobs the deployment target must also do:
//   1. answer single-range GETs with 206 + an exact Content-Range, which is what
//      unkernel's HTTP disk layer requires (a 200 is a hard error);
//   2. optionally send COOP/COEP so the page is cross-origin isolated, which is
//      what SharedArrayBuffer (fast keyboard transport) and cpus > 1 need.
//
// Node stdlib only. Usage:
//   node serve.mjs [--root DIR] [--port 8765] [--coi] [--host 127.0.0.1]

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
 */
const IMMUTABLE_PREFIXES = ["img/", "vendor/"];
const REVALIDATE_NAMES = new Set(["site.json"]);

/** The cache policy for a file: revalidate the entry points, freeze assets. */
function cacheControl(root, filePath) {
  const relative = filePath.slice(root.length + 1);

  if (
    REVALIDATE_NAMES.has(relative) ||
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
  const args = { coi: false };

  for (let i = 2; i < argv.length; i++) {
    const token = argv[i];

    if (token === "--coi") {
      args.coi = true;
      continue;
    }

    if (token === "--root" || token === "--port" || token === "--host") {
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

  const range = parseRange(request.headers.range, stat.size);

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
const config = {
  root: resolve(args.root ?? process.cwd()),
  coi: args.coi,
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
    `serving ${config.root} on http://${host}:${port}/ (coi=${config.coi})`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
