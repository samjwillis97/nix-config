// Records which image chunks a visitor's boot downloads, and which a first
// `.nix` file then downloads, for the page to fetch up front. nix/boot-trace.nix
// runs this as part of the site build, so the lists always match the images it
// ships with.
//
// Boots the real session (nvim on the README, no shell escape hatch) with the
// images served over HTTP, as in the browser, and lets nvim come up until the
// requests have stopped. Going through HTTP matters: unkernel reads ahead in
// batches, and one chunk missing from a batch holds up the whole batch, so the
// lists have to contain the read-ahead too and not only the guest's reads.
//
// The second phase then opens a `.nix` file inside the guest (`:e flake.nix`
// on the hvc0 console), waits for nixd to attach to that buffer, and waits for
// the disks to go quiet again. When a `pkgs` image is supplied via PKGS it is
// attached as the third disk and one direct `pkgs.` completion request is
// issued inside the guest, so the chunks evaluating the nixpkgs expression
// are recorded too. A slow or missing completion marker is logged and the
// trace still settles on the quiet wait after it, because the recorded
// chunks are a prefetch hint, never a correctness list.
//
// The boot list ends where nixd starts. A config that starts nixd in the
// background shortly after the first paint (the demo profile's
// my.languages.nix.startEarly) reads nixd and the nixpkgs evaluation while
// the first phase is still settling; those reads are not needed for the
// first paint, so they belong in the warm list, which the page downloads
// after the guest runs, and not in the boot list every visitor downloads on
// page load. A watcher in the guest reports when the first nixd process
// started, and every chunk first read after that moment (or after the second
// phase began, whichever is earlier) is a warm chunk.
//
// Writes two JSON arrays of [image, chunkIndex] in first-request order, where
// image is the site.json key ("rootfs", "repo", or "pkgs"): the boot list,
// and the warm list (chunks first read after the boundary above).
//
// Usage: DISTRO=... REPO=... [PKGS=...] CHUNK_SIZE=... node trace-boot.mjs BOOT_OUT WARM_OUT
import fs from "node:fs";
import http from "node:http";
import { createKernel } from "unkernel/node";
import { DISTRO, REPO, bundledCmdline } from "./kernel-args.mjs";

const BOOT_OUT = process.argv[2];
const WARM_OUT = process.argv[3];
const CHUNK_SIZE = Number(process.env.CHUNK_SIZE);

// The optional nixpkgs source image (site.json key "pkgs"), attached after
// the repo disk so it lands on /dev/wdc in the guest. Empty means absent.
const PKGS = process.env.PKGS || "";

if (!BOOT_OUT || !WARM_OUT || !(CHUNK_SIZE > 0)) {
  console.error(
    "usage: CHUNK_SIZE=<bytes> node trace-boot.mjs BOOT_OUT WARM_OUT",
  );
  process.exit(2);
}

// nvim takes the alternate screen when it starts drawing.
const ALT_SCREEN_ON = "\x1b[?1049h";

// Loading the config pauses between requests, so "quiet" has to outlast the
// longest such pause, on a slow CI runner too.
const QUIET_MS = 5000;
const BOOT_TIMEOUT_MS = 180000;
const POLL_MS = 100;

// The file the warm phase opens, relative to the guest's repository home.
const WARM_FILE = "flake.nix";

// Bounds for the warm phase. nixd attaches in a few seconds once its chunks
// are local; these ceilings only fire on a broken guest or a hung server.
const ATTACH_TIMEOUT_MS = 120000;
const COMPLETION_TIMEOUT_MS = 120000;
const COMPLETION_QUIET_TIMEOUT_MS = 180000;

// Console markers the guest prints for the host. Each marker is assembled in
// the guest from two string fragments, so the marker text itself never
// appears in the echoed typed command and cannot match itself.
const NIXD_ATTACHED_MARKER = "KWNIXDATTACHED";
const PKGS_COMPLETION_RE = /KWPKGS=(\d+)/;

// The guest-side nixd watcher. It runs as root over the SDK's exec channel,
// not on the console, so it types nothing into nvim. It scans /proc for the
// first nixd process (the guest's busybox has no pidof) and prints the
// guest's uptime and that process's start time (field 22 of /proc/PID/stat,
// in clock ticks since boot); the host turns the difference into the moment
// nixd started. The scan uses shell builtins only, so polling costs one
// sleep per interval of the one guest CPU; the start time is exact either
// way.
const NIXD_PROCESS_NAME = "nixd";
const NIXD_WATCH_INTERVAL_S = "0.2";
const NIXD_WATCH_SCRIPT = `
while :; do
  for dir in /proc/[0-9]*; do
    read -r stat < "$dir/stat" 2>/dev/null || continue
    case "$stat" in
      *" (${NIXD_PROCESS_NAME}) "*)
        set -- $stat
        read uptime idle < /proc/uptime
        echo "$uptime \${22}"
        exit 0
        ;;
    esac
  done
  sleep ${NIXD_WATCH_INTERVAL_S}
done
`;
const NIXD_WATCH_OUTPUT_RE = /^(\d+(?:\.\d+)?) (\d+)$/m;

// /proc/PID/stat counts start time in USER_HZ ticks, fixed at 100 on arm64.
const GUEST_USER_HZ = 100;
const MS_PER_SECOND = 1000;

// Every chunk at its first request: site.json image key, chunk index, and
// the host time of that request.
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

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    trace.push({ image, index, at: lastReadAt });
  }
}

// The images by site.json key, which is also their path on the server below.
// The repo disk comes first and the pkgs disk second, matching the order the
// page attaches them in (repo on /dev/wdb, pkgs on /dev/wdc).
const imageEntries = [
  ["rootfs", DISTRO],
  ["repo", REPO],
];

if (PKGS) {
  imageEntries.push(["pkgs", PKGS]);
}

const images = new Map(
  imageEntries.map(([image, path]) => {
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
  disks: imageEntries.slice(1).map(([image]) => httpDisk(image)),
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  cmdline: await bundledCmdline(),
  onOutput: (bytes) => {
    output += decoder.decode(bytes, { stream: true });
  },
});

/** Sleeps for one poll interval. */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fails the trace, with the guest's recent output for diagnosis. */
function fail(message) {
  console.error(`trace-boot: ${message}`);
  console.error(output.slice(-2000));
  process.exit(1);
}

/** True when the disks have been quiet for QUIET_MS. */
function disksQuiet() {
  return performance.now() - lastReadAt >= QUIET_MS;
}

// Start the nixd watcher alongside the boot. It resolves with the host time
// at which the first nixd process started, or null when the watcher could
// not run or its output did not parse (then only the phase boundary splits
// the lists). The exec is never awaited by the phases themselves: without
// an early start it only answers in phase 2, and the trace may finish first.
let nixdStartedAt = null;

const nixdWatch = vm
  .exec("/bin/sh", ["-c", NIXD_WATCH_SCRIPT], {
    user: "root",
    timeout: BOOT_TIMEOUT_MS,
  })
  .then((result) => {
    const receivedAt = performance.now();
    const match = NIXD_WATCH_OUTPUT_RE.exec(result.stdout);

    if (!match) {
      console.error(
        `trace-boot: nixd watcher gave no start time (exit ${result.exitCode}): ` +
          `${result.stdout}${result.stderr}`,
      );
      return;
    }

    // Seconds between nixd's start and the watcher reading the uptime,
    // mapped back onto the host clock the chunk times use.
    const uptimeS = Number(match[1]);
    const startedS = Number(match[2]) / GUEST_USER_HZ;
    nixdStartedAt = receivedAt - (uptimeS - startedS) * MS_PER_SECOND;
  })
  .catch((err) => {
    console.error(`trace-boot: nixd watcher failed: ${err?.message ?? err}`);
  });
void nixdWatch;

// Phase 1: boot to nvim on the README, then let the requests stop.
const bootDeadline = performance.now() + BOOT_TIMEOUT_MS;

while (!output.includes(ALT_SCREEN_ON) || !disksQuiet()) {
  if (performance.now() > bootDeadline) {
    fail(`no settled nvim after ${BOOT_TIMEOUT_MS} ms`);
  }

  await sleep(POLL_MS);
}

// Phase 2: open a .nix file in the running guest and record what nixd reads.
// The attach autocmd is installed before the `:edit`, so a fast attach
// cannot be missed. Nothing else is typed while waiting: input the guest
// has to process delays nixd's attach by tens of seconds. The marker is
// fragment-assembled in the guest, so the host searches only output
// produced after the command.
const phase2StartedAt = performance.now();
lastReadAt = phase2StartedAt;
const attachSearchFrom = output.length;

vm.write(
  `:lua vim.api.nvim_create_autocmd("LspAttach",{callback=function(a) ` +
    `local c=vim.lsp.get_client_by_id(a.data.client_id) ` +
    `if c and c.name=="nixd" then ` +
    `vim.api.nvim_echo({{"KW".."NIXDATTACHED"}},false,{}) ` +
    `end end})\r`,
);
vm.write(`:e ${WARM_FILE}\r`);

const attachDeadline = performance.now() + ATTACH_TIMEOUT_MS;

while (!output.slice(attachSearchFrom).includes(NIXD_ATTACHED_MARKER)) {
  if (performance.now() > attachDeadline) {
    fail(`nixd did not attach to ${WARM_FILE} after ${ATTACH_TIMEOUT_MS} ms`);
  }

  await sleep(POLL_MS);
}

/** Waits for QUIET_MS without disk reads, failing after `timeoutMs`. */
async function settle(timeoutMs, what) {
  const quietDeadline = performance.now() + timeoutMs;

  while (!disksQuiet()) {
    if (performance.now() > quietDeadline) {
      fail(`disks never went quiet after ${what} within ${timeoutMs} ms`);
    }

    await sleep(POLL_MS);
  }
}

// With a pkgs disk attached, issue one direct completion request at the
// first `pkgs.` in the buffer. The request runs inside the guest so nixd
// performs the same nixpkgs evaluation a visitor's first completion would.
if (images.has("pkgs")) {
  const completionSearchFrom = output.length;
  const completionStartedAt = performance.now();

  vm.write(
    [
      ':lua local c=vim.lsp.get_clients({bufnr=0,name="nixd"})[1]',
      "if c then",
      "for i,l in",
      "ipairs(vim.api.nvim_buf_get_lines(0,0,-1,false))",
      'do local s=l:find("pkgs%.")',
      "if s then vim.api.nvim_win_set_cursor(0,{i,s+4}) break end end",
      "local p=vim.lsp.util.make_position_params(0,c.offset_encoding)",
      "p.context={triggerKind=1}",
      'c:request("textDocument/completion",p,function(_,r)',
      'local n=type(r)=="table" and #(r.items or r) or 0',
      "vim.schedule(function()",
      'vim.api.nvim_echo({{"KW".."PKGS="..n}},false,{})',
      "end) end,0) end\r",
    ].join(" "),
  );

  let completionSeen = false;

  while (performance.now() - completionStartedAt < COMPLETION_TIMEOUT_MS) {
    if (PKGS_COMPLETION_RE.test(output.slice(completionSearchFrom))) {
      completionSeen = true;
      break;
    }

    await sleep(POLL_MS);
  }

  if (!completionSeen) {
    console.error(
      `trace-boot: no pkgs completion marker after ${COMPLETION_TIMEOUT_MS} ms; ` +
        "recording the chunks read so far",
    );
  }

  // The completion reply (or its timeout) is not the end of the reads: nixd
  // may still be fetching for documentation or folding. Settle on quiet.
  await settle(COMPLETION_QUIET_TIMEOUT_MS, "the pkgs completion");
} else {
  // No pkgs disk: settling on quiet after the attach (and its diagnostics)
  // is the whole warm phase.
  await settle(COMPLETION_QUIET_TIMEOUT_MS, "nixd attach");
}

// Split at the earlier of nixd's start and the second phase's start.
const boundaryAt =
  nixdStartedAt === null
    ? phase2StartedAt
    : Math.min(nixdStartedAt, phase2StartedAt);
const toEntry = ({ image, index }) => [image, index];
const bootTrace = trace.filter(({ at }) => at < boundaryAt).map(toEntry);
const warmTrace = trace.filter(({ at }) => at >= boundaryAt).map(toEntry);

fs.writeFileSync(BOOT_OUT, JSON.stringify(bootTrace));
fs.writeFileSync(WARM_OUT, JSON.stringify(warmTrace));

/** The at-most size of a chunk list in MiB (the last chunk may be short). */
function listMiB(list) {
  return ((list.length * CHUNK_SIZE) / 1024 / 1024).toFixed(1);
}

// Where the boundary came from, for the build log.
const boundarySource =
  boundaryAt === phase2StartedAt
    ? "the .nix file opening"
    : `nixd's start, ${Math.round(phase2StartedAt - boundaryAt)} ms before the .nix file opened`;

console.log(
  `trace-boot: boot ${bootTrace.length} chunks, at most ${listMiB(bootTrace)} MiB; ` +
    `warm ${warmTrace.length} chunks, at most ${listMiB(warmTrace)} MiB; ` +
    `split at ${boundarySource}`,
);

// The guest is still running nvim; there is nothing in it worth a shutdown.
void vm;
process.exit(0);
