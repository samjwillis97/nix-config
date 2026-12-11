// Records which image chunks a visitor's boot downloads, for the page to fetch
// up front. nix/boot-trace.nix runs this as part of the site build, so the
// list always matches the images it ships with.
//
// Boots the real session (nvim on the README, no shell escape hatch) with both
// images served over HTTP, as in the browser, and stops once nvim is up and
// the requests have stopped. Going through HTTP matters: unkernel reads ahead
// in batches, and one chunk missing from a batch holds up the whole batch, so
// the list has to contain the read-ahead too and not only the guest's reads.
//
// Writes a JSON array of [image, chunkIndex] in request order, where image is
// the site.json key ("rootfs" or "repo").
//
// Usage: DISTRO=... REPO=... CHUNK_SIZE=... node trace-boot.mjs OUT
import fs from "node:fs";
import http from "node:http";
import { createKernel } from "unkernel/node";
import { DISTRO, REPO, bundledCmdline } from "./kernel-args.mjs";

const OUT = process.argv[2];
const CHUNK_SIZE = Number(process.env.CHUNK_SIZE);

if (!OUT || !(CHUNK_SIZE > 0)) {
  console.error("usage: CHUNK_SIZE=<bytes> node trace-boot.mjs OUT");
  process.exit(2);
}

// nvim takes the alternate screen when it starts drawing.
const ALT_SCREEN_ON = "\x1b[?1049h";

// Loading the config pauses between requests, so "quiet" has to outlast the
// longest such pause, on a slow CI runner too.
const QUIET_MS = 5000;
const BOOT_TIMEOUT_MS = 180000;
const POLL_MS = 100;

const trace = [];
const seen = new Set();
let lastReadAt = performance.now();

/** Records the chunks one request covers, each at its first use. */
function record(image, start, end) {
  lastReadAt = performance.now();

  for (
    let index = Math.floor(start / CHUNK_SIZE);
    index <= Math.floor(end / CHUNK_SIZE);
    index++
  ) {
    const key = `${image}:${index}`;

    if (!seen.has(key)) {
      seen.add(key);
      trace.push([image, index]);
    }
  }
}

// The images by site.json key, which is also their path on the server below.
const images = new Map(
  Object.entries({ rootfs: DISTRO, repo: REPO }).map(([image, path]) => {
    const fd = fs.openSync(path, "r");
    return [image, { fd, size: fs.fstatSync(fd).size }];
  }),
);

// Answers the single explicit ranges unkernel's HTTP disk sends, and nothing
// else: anything new in the SDK should fail the build, not go unrecorded.
const server = http.createServer((request, response) => {
  const name = request.url.slice(1);
  const image = images.get(name);
  const range = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range ?? "");

  if (!image || !range) {
    response.writeHead(400).end();
    return;
  }

  const start = Number(range[1]);
  const end = Math.min(Number(range[2]), image.size - 1);
  const body = Buffer.alloc(end - start + 1);
  fs.readSync(image.fd, body, 0, body.length, start);
  record(name, start, end);
  response.writeHead(206, {
    "content-range": `bytes ${start}-${end}/${image.size}`,
    "content-length": body.length,
    etag: `"${name}"`,
  });
  response.end(body);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

/** The disk spec the page passes for the same image. */
function httpDisk(image) {
  return {
    kind: "http",
    url: `http://127.0.0.1:${server.address().port}/${image}`,
    readOnly: true,
  };
}

let output = "";
const decoder = new TextDecoder();
const vm = await createKernel({
  distro: httpDisk("rootfs"),
  disks: [httpDisk("repo")],
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  cmdline: await bundledCmdline(),
  onOutput: (bytes) => {
    output += decoder.decode(bytes, { stream: true });
  },
});

const deadline = performance.now() + BOOT_TIMEOUT_MS;

while (
  !output.includes(ALT_SCREEN_ON) ||
  performance.now() - lastReadAt < QUIET_MS
) {
  if (performance.now() > deadline) {
    console.error(`trace-boot: no settled nvim after ${BOOT_TIMEOUT_MS} ms`);
    console.error(output.slice(-2000));
    process.exit(1);
  }

  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}

fs.writeFileSync(OUT, JSON.stringify(trace));
const mib = (trace.length * CHUNK_SIZE) / 1024 / 1024;
console.log(
  `trace-boot: ${trace.length} chunks, at most ${mib.toFixed(1)} MiB`,
);

// The guest is still running nvim; there is nothing in it worth a shutdown.
void vm;
process.exit(0);
