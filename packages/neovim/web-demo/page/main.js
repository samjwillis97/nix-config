// Static page for the browser Neovim demo.
//
// No bundler: this file is an ES module that imports the vendored packages
// through the import map in index.html. Everything it loads is a static file
// next to it in the served directory; the only dynamic input is site.json,
// which names the content-hashed boot images.

import {
  bundledBoot,
  bundledKernelUrl,
  checkSupport,
  createKernel,
} from "unkernel";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Font family the terminal opens with. Must match the @font-face in style.css. */
const FONT_FAMILY = '"JetBrainsMono Nerd Font Mono", ui-monospace, monospace';
const FONT_SIZE = 16;
const MIN_TEXT_CONTRAST = 4.5;

/** How long to wait for the webfont before opening the terminal anyway. */
const FONT_TIMEOUT_MS = 3000;

/** Guest memory. 2048 MiB is the safe default for nvim + an LSP. */
const DEFAULT_MEMORY_MIB = 2048;

/** Where the build writes the image manifest. */
const SITE_MANIFEST_URL = "site.json";

/**
 * Service worker that answers unkernel's Range requests for the virtual
 * `img/<name>.erofs` URLs from the chunk store (see sw.js). Registered before
 * any boot: a worker created by a controlled page is itself controlled, so
 * unkernel's worker-mode disk fetches are intercepted too.
 */
const SERVICE_WORKER_URL = "sw.js";

/**
 * Registration scope: this page's directory, which is `/` at the site root.
 * A scope wider than the script's directory would be refused, so the page
 * directory is the widest scope that always registers.
 */
const SERVICE_WORKER_SCOPE = "./";

/** How long a chunked deployment may take to hand over control. */
const SW_CONTROL_TIMEOUT_MS = 10000;

/** Shorter control wait on legacy deployments, where the SW is optional. */
const SW_CONTROL_TIMEOUT_LEGACY_MS = 2000;

/** Message type that asks sw.js for its counters (see `swStats` below). */
const SW_STATS_MESSAGE_TYPE = "nwd:stats";

/** Message type that hands sw.js the chunks to download ahead of the boot. */
const SW_PREFETCH_MESSAGE_TYPE = "nwd:prefetch";

/** Message type that hands sw.js the background (warm) chunks to download. */
const SW_WARM_MESSAGE_TYPE = "nwd:warm-prefetch";

/** Message type that asks sw.js to stop a prefetch phase's remaining chunks. */
const SW_PREFETCH_CANCEL_MESSAGE_TYPE = "nwd:prefetch-cancel";

/** Message type of sw.js's reply that one prefetch phase has settled. */
const SW_PREFETCH_DONE_MESSAGE_TYPE = "nwd:prefetch-done";

/** Prefetch phases, as named in messages to and replies from sw.js. */
const PREFETCH_PHASE_BOOT = "boot";
const PREFETCH_PHASE_WARM = "warm";

/** How long to wait for one stats reply from the service worker. */
const SW_STATS_TIMEOUT_MS = 2000;

/**
 * The virtual image URLs of a chunked deployment. Only these names are ever
 * synthesized by sw.js; any other `img/*.erofs` URL is a real deployed file.
 */
const CHUNKED_IMAGE_RE = /(?:^|\/)img\/(?:nvim|repo|pkgs)\.erofs$/;

/** Kernel command line escape hatch: boot the guest's plain shell instead. */
const SHELL_CMDLINE = "kwdemo.shell=1";

const OSC_BACKGROUND = 11;
const OSC_QUERY = "?";
const OSC_TERMINATOR = "\x1b\\";

const THEME = {
  background: "#11131a",
  foreground: "#c8ccd4",
  cursor: "#7aa2f7",
  selectionBackground: "#33467c",
  black: "#15161e",
  red: "#f7768e",
  green: "#9ece6a",
  yellow: "#e0af68",
  blue: "#7aa3f7",
  magenta: "#bb9af7",
  cyan: "#7dcfff",
  white: "#a9b1d6",
};

/** Boot bar positions for the stages that have no byte count of their own. */
const BAR_DOWNLOAD_MAX = 0.5;
const BAR_COMPILED = 0.6;
const BAR_MEMORY = 0.75;
const BAR_INSTANTIATE = 0.9;
const BAR_START = 0.95;
const BAR_DONE = 1;

/** Kernel exit reasons that are fatal for the page rather than a normal exit. */
const FATAL_EXIT_KINDS = new Set(["trap", "panic"]);

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const dom = {
  screen: document.getElementById("screen"),
  terminal: document.getElementById("terminal"),
  landing: document.getElementById("landing"),
  launch: document.getElementById("launch"),
  boot: document.getElementById("boot"),
  bootText: document.getElementById("boot-text"),
  bootBar: document.getElementById("boot-bar"),
  support: document.getElementById("support"),
  hud: document.getElementById("hud"),
  keys: document.getElementById("keys"),
  help: document.getElementById("help"),
  helpClose: document.getElementById("help-close"),
  banner: document.getElementById("banner"),
  status: document.getElementById("status"),
  error: document.getElementById("error"),
};

// ---------------------------------------------------------------------------
// URL parameters
// ---------------------------------------------------------------------------

const params = new URLSearchParams(location.search);

/** `?distro=<url>` overrides the image named in site.json. */
const distroOverride = params.get("distro") ?? "";
/** `?repo=<url>` overrides the repository image named in site.json. */
const repoOverride = params.get("repo") ?? "";
/** `?pkgs=<url>` overrides the nixpkgs source image named in site.json. */
const pkgsOverride = params.get("pkgs") ?? "";
/** `?worker=0` runs the kernel on the page thread; default is a Web Worker. */
const useWorker = params.get("worker") !== "0";
/** `?mem=<MiB>` overrides the guest memory. */
const memoryMiB = Number(params.get("mem")) || DEFAULT_MEMORY_MIB;
/** `?autoboot=1` boots without waiting for the launch click (tests). */
const autoBoot = params.get("autoboot") === "1";
/** `?shell=1` boots with `kwdemo.shell=1` instead of the guest's autostart. */
const bootShell = params.get("shell") === "1";
/** `?nowarm=1` skips the background warm prefetch (tests and A/B timing). */
const noWarmPrefetch = params.get("nowarm") === "1";

// ---------------------------------------------------------------------------
// Page state, exposed for headless tests
// ---------------------------------------------------------------------------

const IDLE = "idle";
const BOOTING = "booting";
const RUNNING = "running";
const STOPPED = "stopped";
const FAILED = "failed";

const state = {
  phase: IDLE,
  /** @type {import("unkernel").KernelInstance | import("unkernel").WorkerKernel | null} */
  vm: null,
  term: null,
  fit: null,
  support: null,
  /** The parsed site.json, or {} when there is none. */
  site: {},
  /** Service-worker registration state; see ensureServiceWorkerControl(). */
  sw: {
    supported: false,
    chunked: false,
    controlled: false,
    registration: null,
    error: "",
  },
  banner: "",
  error: "",
  bootStartedAt: 0,
  bootMs: 0,
  bootStage: "",
  bootPromise: null,
  unloadGuardArmed: false,
  prefetchStarted: false,
  warmPrefetchStarted: false,
  bootPrefetchDone: false,
  warmPrefetchDone: false,
};

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const log = (...args) => console.log("[demo]", ...args);

/** Show a message in the bottom banner. An empty message hides the banner. */
function setBanner(message) {
  state.banner = message;

  if (!message) {
    dom.banner.hidden = true;
    dom.banner.textContent = "";
    return;
  }

  dom.banner.hidden = false;
  dom.banner.textContent = message;
}

/** Show a fatal error under the terminal, and keep it in `state.error`. */
function setError(message) {
  state.error = message;
  dom.error.hidden = !message;
  dom.error.textContent = message ?? "";
}

/** Replace the top-right diagnostic line. */
function setStatus(lines) {
  dom.status.textContent = lines.filter(Boolean).join("  ·  ");
}

/** Resolve after `ms` whether or not the font ever loads. */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** "8.4 MB" for a byte count, for the boot progress line. */
function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }

  const units = ["B", "kB", "MB", "GB"];
  const exponent = Math.min(
    Math.floor(Math.log10(bytes) / 3),
    units.length - 1,
  );
  const value = bytes / 1000 ** exponent;
  return `${value.toFixed(exponent === 0 ? 0 : 1)} ${units[exponent]}`;
}

/** Updates the boot screen: stage text, and the bar position (0..1, or null to keep it). */
function setBootProgress(text, fraction) {
  state.bootStage = text;
  dom.boot.hidden = false;
  dom.bootText.textContent = text;

  if (fraction !== null) {
    dom.bootBar.style.width = `${Math.round(fraction * 100)}%`;
  }
}

/**
 * Waits for the configured terminal font to be usable.
 *
 * `document.fonts.load()` resolves with an empty array when no face matches,
 * so a missing font file is not an error: the terminal just opens in the
 * fallback family. The timeout guards against a stuck font load.
 */
async function waitForFont(family) {
  if (!document.fonts) {
    return { loaded: false, reason: "no document.fonts" };
  }

  const descriptor = `${FONT_SIZE}px ${family}`;

  try {
    const faces = await Promise.race([
      document.fonts.load(descriptor, "abc"),
      delay(FONT_TIMEOUT_MS).then(() => null),
    ]);

    if (faces === null) {
      return { loaded: false, reason: `timed out after ${FONT_TIMEOUT_MS} ms` };
    }

    if (faces.length === 0) {
      return { loaded: false, reason: "no matching font face" };
    }

    return { loaded: true, reason: `${faces.length} face(s)` };
  } catch (err) {
    return { loaded: false, reason: String(err) };
  }
}

/**
 * Reads site.json, which the Nix build writes next to the page.
 *
 * The values are page-relative image paths (or null); a missing or broken
 * manifest is not fatal, because every image can also be named in the URL.
 */
async function loadSiteManifest() {
  try {
    const response = await fetch(SITE_MANIFEST_URL, { cache: "no-cache" });

    if (!response.ok) {
      log("no site.json:", response.status);
      return {};
    }

    const manifest = await response.json();
    log("site manifest", manifest);
    return manifest;
  } catch (err) {
    log("site.json unreadable:", err);
    return {};
  }
}

// ---------------------------------------------------------------------------
// Service worker (chunk store)
// ---------------------------------------------------------------------------

/** True when a page-relative or absolute URL is a virtual chunked image. */
function isChunkedImageUrl(value) {
  if (!value) {
    return false;
  }

  try {
    return CHUNKED_IMAGE_RE.test(new URL(value, location.href).pathname);
  } catch {
    return false;
  }
}

/**
 * True when this deployment serves its images as chunks: site.json names the
 * virtual `img/nvim.erofs` / `img/repo.erofs` / `img/pkgs.erofs` URLs, which
 * no server hosts, so the service worker is the only thing that can answer
 * unkernel's reads. `rootfs` is the chunked contract key; `distro` is the
 * pre-chunk site.json key for the same image, and either spelling is honored.
 */
function isChunkedSite() {
  const distroUrl =
    distroOverride || state.site.rootfs || state.site.distro || "";
  const repoUrl = repoOverride || state.site.repo || "";
  const pkgsUrl = pkgsOverride || state.site.pkgs || "";
  return (
    isChunkedImageUrl(distroUrl) ||
    isChunkedImageUrl(repoUrl) ||
    isChunkedImageUrl(pkgsUrl)
  );
}

/**
 * Resolves true once this page is controlled, false when the timeout expires.
 *
 * The check runs again after the listener is attached, because clients.claim()
 * in the worker (or control from a previous visit) may already have happened
 * by the time registration resolves.
 */
function waitForServiceWorkerControl(timeoutMs) {
  if (navigator.serviceWorker.controller) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);

    const onControllerChange = () => {
      if (!navigator.serviceWorker.controller) {
        return;
      }

      cleanup();
      resolve(true);
    };

    const cleanup = () => {
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        onControllerChange,
      );
    };

    navigator.serviceWorker.addEventListener(
      "controllerchange",
      onControllerChange,
    );

    if (navigator.serviceWorker.controller) {
      onControllerChange();
    }
  });
}

/**
 * Registers sw.js and waits until this page is controlled by it.
 *
 * On a first visit nothing controls the page until the worker activates and
 * claims its clients, so boot must wait for `controllerchange` rather than
 * racing createKernel() against activation. The outcome is recorded in
 * `state.sw`; a chunked deployment treats failure as fatal (see boot()),
 * while a legacy deployment serving real .erofs files can boot without it.
 */
async function ensureServiceWorkerControl() {
  state.sw.chunked = isChunkedSite();
  state.sw.supported = "serviceWorker" in navigator;

  if (!state.sw.supported) {
    state.sw.controlled = false;
    state.sw.error = "this browser has no service workers";
    log("service worker unavailable:", state.sw.error);
    return false;
  }

  try {
    const registration = await navigator.serviceWorker.register(
      new URL(SERVICE_WORKER_URL, location.href).href,
      {
        scope: new URL(SERVICE_WORKER_SCOPE, location.href).href,
        updateViaCache: "none",
      },
    );
    state.sw.registration = registration;

    await navigator.serviceWorker.ready;

    const timeoutMs = state.sw.chunked
      ? SW_CONTROL_TIMEOUT_MS
      : SW_CONTROL_TIMEOUT_LEGACY_MS;
    state.sw.controlled = await waitForServiceWorkerControl(timeoutMs);

    if (!state.sw.controlled) {
      state.sw.error = `service worker did not take control within ${timeoutMs} ms`;
      log("service worker not controlling:", state.sw.error);
      return false;
    }

    state.sw.error = "";
    log("service worker controlling this page");
    return true;
  } catch (err) {
    state.sw.controlled = false;
    state.sw.error = String(err?.message ?? err);
    log("service worker registration failed:", err);
    return false;
  }
}

/**
 * True when a URL parameter swaps in an image site.json does not name. The
 * recorded chunk lists only describe the site's own images, so neither
 * prefetch phase runs then.
 */
function hasImageOverride() {
  return Boolean(distroOverride || repoOverride || pkgsOverride);
}

/**
 * Maps one recorded chunk list (`boot` or `warm` in site.json) to the
 * {url, index} shape sw.js expects. Entries naming an image the site does
 * not carry are skipped, so a list recorded against other images degrades
 * to downloading nothing instead of fetching virtual 404s.
 */
function siteChunkList(list) {
  const chunks = [];

  for (const [image, index] of list ?? []) {
    const imageUrl = state.site[image];

    if (!imageUrl) {
      continue;
    }

    chunks.push({ url: new URL(imageUrl, location.href).href, index });
  }

  return chunks;
}

/**
 * Hands one prefetch phase to sw.js and resolves when the worker reports
 * the phase settled (landed, failed, or skipped chunks all settle it).
 * Resolves immediately when no worker is controlling the page, because a
 * legacy deployment has no chunk store to prefetch into.
 */
function postPrefetch(messageType, phase, chunks, onSettled) {
  const controller = navigator.serviceWorker?.controller;

  if (!controller) {
    onSettled();
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    const channel = new MessageChannel();

    channel.port1.onmessage = (event) => {
      if (event.data?.type === SW_PREFETCH_DONE_MESSAGE_TYPE) {
        channel.port1.close();
        onSettled();
        resolve();
        return;
      }
    };

    try {
      controller.postMessage({ type: messageType, chunks }, [channel.port2]);
    } catch (err) {
      log(`${phase} prefetch handoff failed:`, err);
      channel.port1.close();
      onSettled();
      resolve();
    }
  });
}

/**
 * Starts downloading what a boot needs: the kernel, and the image chunks the
 * build recorded a boot reading (`boot` in site.json). The guest reads its
 * disk mostly one chunk at a time, so without this every chunk adds a full
 * round trip to the first visit.
 */
function prefetchBoot() {
  if (state.prefetchStarted) {
    return;
  }

  state.prefetchStarted = true;

  // Fills the HTTP cache; createKernel() downloads the same immutable URL.
  fetch(bundledKernelUrl)
    .then((response) => response.arrayBuffer())
    .catch((err) => log("kernel prefetch failed:", err));

  // The recorded chunks only describe the images this site was built with.
  if (hasImageOverride()) {
    return;
  }

  void postPrefetch(
    SW_PREFETCH_MESSAGE_TYPE,
    PREFETCH_PHASE_BOOT,
    siteChunkList(state.site.boot),
    () => {
      state.bootPrefetchDone = true;
      log("boot prefetch settled");
    },
  );
}

/**
 * Starts the background download of what opening a first `.nix` file reads
 * (`warm` in site.json, disjoint from `boot`).
 *
 * Called only once the guest is running; sw.js additionally queues the warm
 * phase behind the boot phase, so the two downloads never compete and the
 * guest's own reads (which join in-flight loads) always win. Skipped on
 * data-saver connections and by `?nowarm=1`; failures are the worker's to
 * log, because the guest's read of a missed chunk retries for real.
 */
function prefetchWarm() {
  if (state.warmPrefetchStarted) {
    return;
  }

  if (state.phase !== RUNNING) {
    log("warm prefetch deferred: guest is not running");
    return;
  }

  if (navigator.connection?.saveData) {
    log("warm prefetch skipped: connection saveData");
    return;
  }

  if (noWarmPrefetch) {
    log("warm prefetch skipped: ?nowarm=1");
    return;
  }

  // The recorded chunks only describe the images this site was built with.
  if (hasImageOverride()) {
    return;
  }

  const chunks = siteChunkList(state.site.warm);

  if (chunks.length === 0) {
    return;
  }

  state.warmPrefetchStarted = true;
  log(`warm prefetch starting: ${chunks.length} chunks`);

  void postPrefetch(SW_WARM_MESSAGE_TYPE, PREFETCH_PHASE_WARM, chunks, () => {
    state.warmPrefetchDone = true;
    log("warm prefetch settled");
  });
}

/**
 * Asks sw.js to stop starting new warm downloads. In-flight chunks still
 * land in the cache; called when the guest exits, and exposed for tests.
 */
function cancelWarmPrefetch() {
  navigator.serviceWorker?.controller?.postMessage({
    type: SW_PREFETCH_CANCEL_MESSAGE_TYPE,
    phase: PREFETCH_PHASE_WARM,
  });
}

/**
 * Asks the controlling worker for its counters (chunk fetches, cache hits,
 * bytes served), for headless tests and the console. Null when unavailable.
 */
async function requestServiceWorkerStats() {
  const controller = navigator.serviceWorker?.controller;

  if (!controller) {
    return null;
  }

  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;

    const finish = (value) => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      channel.port1.close();
      resolve(value);
    };

    const timer = setTimeout(() => {
      finish(null);
    }, SW_STATS_TIMEOUT_MS);

    channel.port1.onmessage = (event) => {
      finish(event.data?.counters ?? null);
    };

    try {
      controller.postMessage({ type: SW_STATS_MESSAGE_TYPE }, [channel.port2]);
    } catch (err) {
      log("service worker stats request failed:", err);
      finish(null);
    }
  });
}

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

/** "#11131a" -> "1111/1313/1a1a", the X11 colour form OSC 11 uses. */
function x11Colour(hex) {
  const value = hex.replace(/^#/, "");
  const channels = [0, 2, 4].map((offset) => value.slice(offset, offset + 2));
  return channels.map((channel) => channel.repeat(2)).join("/");
}

/**
 * Answers the terminal queries Neovim sends during startup.
 *
 * Neovim emits `OSC 11 ; ?` and `CSI 5n` before its configuration loads and
 * waits for a reply. xterm.js answers the DSR (`CSI 5n` -> `CSI 0n`) itself,
 * which is what keeps E1568 away, but it knows nothing about the OSC 11
 * background query: without a reply Neovim keeps its built-in 'background'
 * default. This handler replies with the page's background colour so the TUI
 * classifies the terminal as dark and loads the matching colourscheme.
 */
function installColourResponder(term) {
  const reply = `\x1b]${OSC_BACKGROUND};rgb:${x11Colour(THEME.background)}${OSC_TERMINATOR}`;

  term.parser.registerOscHandler(OSC_BACKGROUND, (data) => {
    // Anything but a query (`OSC 11 ; ?`) is a real colour set; xterm drops
    // those, and so does this handler.
    if (data !== OSC_QUERY) {
      return false;
    }

    log("answering OSC 11 with", reply);
    state.vm?.write(reply);
    return true;
  });
}

/** Opens xterm and wires it to the VM as soon as the VM exists. */
function openTerminal() {
  const term = new Terminal({
    fontFamily: FONT_FAMILY,
    fontSize: FONT_SIZE,
    lineHeight: 1.1,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
    minimumContrastRatio: MIN_TEXT_CONTRAST,
    allowProposedApi: true,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);
  term.open(dom.terminal);

  // Fit once the element has its layout size, then track it.
  fit.fit();

  // Guest input
  term.onData((data) => {
    state.vm?.write(data);
  });

  term.onBinary((data) => {
    state.vm?.write(Uint8Array.from(data, (c) => c.charCodeAt(0)));
  });

  // Terminal size drives the guest tty size (SIGWINCH in the guest).
  term.onResize(({ cols, rows }) => {
    log("terminal resize", cols, rows);
    state.vm?.resize(cols, rows);
  });

  const observer = new ResizeObserver(() => {
    // fit() throws while the element has no layout size.
    try {
      fit.fit();
    } catch {
      // Ignore: the next visible resize fits again.
    }
  });
  observer.observe(dom.terminal);

  installColourResponder(term);

  state.term = term;
  state.fit = fit;

  // Convenience handles for headless tests and the console.
  window.term = term;

  return term;
}

/** Writes the guest's console output to xterm. */
function pipeOutput(bytes) {
  state.term.write(bytes);
}

// ---------------------------------------------------------------------------
// VM lifecycle
// ---------------------------------------------------------------------------

/**
 * Loads the bundled kernel and appends `extra` to its command line.
 *
 * `cmdline` in createKernel() replaces the whole command line, and with a
 * distro image the bundled command line is what makes the bundled initramfs
 * mount it, so the extra argument is appended to the kernel's own text. The
 * compiled module is handed to createKernel() so the download and compile are
 * not repeated.
 */
async function kernelWithCmdline(extra) {
  const response = await fetch(bundledKernelUrl);

  if (!response.ok) {
    throw new Error(`kernel download failed: HTTP ${response.status}`);
  }

  const module = await WebAssembly.compileStreaming(response);
  const bundled = bundledBoot(module);

  if (!bundled.cmdline) {
    throw new Error("the bundled kernel carries no command line to append to");
  }

  log("kernel cmdline", `${bundled.cmdline} ${extra}`);
  return { kernel: module, cmdline: `${bundled.cmdline} ${extra}` };
}

/** Boots the kernel with the terminal's current size. */
async function boot() {
  if (state.phase !== IDLE) {
    return state.bootPromise;
  }

  prefetchBoot();
  state.phase = BOOTING;
  state.bootStartedAt = performance.now();
  dom.launch.disabled = true;
  dom.boot.hidden = false;
  dom.boot.scrollIntoView({ block: "nearest" });
  setError("");

  state.bootPromise = (async () => {
    if (!state.support?.ok) {
      state.phase = FAILED;
      setError(
        `This browser cannot run the demo:\n${state.support?.problems.join("\n") ?? "unknown reason"}`,
      );
      return;
    }

    setBootProgress("checking browser support", null);

    // A chunked deployment has no real image files to fall back on: without a
    // controlling service worker the virtual URLs would 404 (or, against a
    // range-less host, download whole images unkernel then rejects). main()
    // already registered the worker; this re-check covers a boot() call that
    // races page startup, and fails with the worker's own error noted.
    if (isChunkedSite() && !navigator.serviceWorker?.controller) {
      setBootProgress("waiting for the service worker", null);

      if (!(await ensureServiceWorkerControl())) {
        state.phase = FAILED;
        setError(
          "This deployment serves its disk images as chunks and needs a service worker to answer the guest's reads, but it is not running:\n" +
            `${state.sw.error || "unknown reason"}\n` +
            "Try reloading the page in a current Chrome or Edge over HTTPS (or localhost).",
        );
        return;
      }
    }

    const options = {
      memoryMiB,
      consoleSize: { cols: state.term.cols, rows: state.term.rows },
      onOutput: pipeOutput,
      onProgress: (progress) => {
        log("boot stage", progress.stage, progress);
        progressToBootScreen(progress);
      },
      // The SDK logs kernel and disk messages through this callback.
      log: (message) => {
        log("sdk:", message);
      },
    };

    // A distro image replaces the built-in base shell. unkernel needs 206
    // responses for disks: a legacy deployment serves the real file with
    // Range support, a chunked deployment serves the virtual img/nvim.erofs
    // URL that sw.js answers. `rootfs` is the chunked site.json key for this
    // image; `distro` is the pre-chunk key and still honored.
    const distroUrl =
      distroOverride || state.site.rootfs || state.site.distro || "";
    if (distroUrl) {
      options.distro = new URL(distroUrl, location.href).href;
    }

    // The additional disks, in guest device order: the repo image first
    // (/dev/wdb) and the nixpkgs source image second (/dev/wdc). Both are
    // read-only; kw-init overlays a tmpfs on the repo so visitors can still
    // edit and commit, and mounts the nixpkgs tree at /mnt/pkgs for nixd.
    // A worker needs absolute URLs.
    const repoUrl = repoOverride || state.site.repo || "";
    const pkgsUrl = pkgsOverride || state.site.pkgs || "";
    const disks = [];

    if (repoUrl) {
      disks.push({
        kind: "http",
        url: new URL(repoUrl, location.href).href,
        readOnly: true,
      });
    }

    if (pkgsUrl) {
      disks.push({
        kind: "http",
        url: new URL(pkgsUrl, location.href).href,
        readOnly: true,
      });
    }

    if (disks.length > 0) {
      options.disks = disks;
    }

    if (useWorker) {
      options.worker = true;
    }

    // The shell escape hatch needs the kernel's own command line first.
    if (bootShell) {
      setBootProgress("loading the kernel", null);

      try {
        Object.assign(options, await kernelWithCmdline(SHELL_CMDLINE));
      } catch (err) {
        state.phase = FAILED;
        setError(
          `cannot append to the kernel command line:\n${err?.stack ?? err}`,
        );
        return;
      }
    }

    let vm;

    try {
      vm = await createKernel(options);
    } catch (err) {
      state.phase = FAILED;
      setError(`createKernel failed:\n${err?.stack ?? err}`);
      return;
    }

    state.vm = vm;
    state.phase = RUNNING;
    state.bootMs = Math.round(performance.now() - state.bootStartedAt);

    const stats = typeof vm.stats === "function" ? vm.stats() : null;
    setStatus([
      `boot ${state.bootMs} ms`,
      stats ? `compile ${Math.round(stats.compileMs)} ms` : "",
      vm.transport ? `transport=${vm.transport}` : "",
      `coi=${String(crossOriginIsolated)}`,
      `sw=${navigator.serviceWorker?.controller ? "on" : "off"}`,
    ]);

    // The VM is up: reveal it. The guest's own init paints from here on.
    setBootProgress("running", BAR_DONE);
    dom.landing.hidden = true;
    dom.hud.hidden = false;
    dom.screen.inert = false;
    state.fit?.fit();
    state.term.focus();

    armUnloadGuard();

    // The guest runs from here on: start the background warm download. The
    // service worker queues it behind the boot prefetch, so this never
    // competes with the chunks the boot itself still needs.
    prefetchWarm();

    vm.exited.then((result) => {
      log("vm exited", result);
      cancelWarmPrefetch();
      state.phase = STOPPED;
      disarmUnloadGuard();
      setStatus([
        `exited code=${result.code} kind=${result.kind}`,
        `coi=${String(crossOriginIsolated)}`,
      ]);

      if (FATAL_EXIT_KINDS.has(result.kind)) {
        setError(
          `guest ${result.kind}: ${result.reason ?? ""}\n${result.error ?? ""}`,
        );
      }
    });

    return vm;
  })();

  return state.bootPromise;
}

/** Maps an unkernel boot progress event onto the boot screen. */
function progressToBootScreen(progress) {
  switch (progress.stage) {
    case "download": {
      // The kernel download is the first half of the bar; the compile and the
      // boot stages that follow own the rest.
      const fraction = progress.total
        ? (progress.loaded / progress.total) * BAR_DOWNLOAD_MAX
        : null;
      const total = progress.total ? ` / ${formatBytes(progress.total)}` : "";
      setBootProgress(
        `downloading ${progress.what} ${formatBytes(progress.loaded)}${total}`,
        fraction,
      );
      return;
    }

    case "compile":
      setBootProgress("compiling the kernel", BAR_DOWNLOAD_MAX);
      return;

    case "compiled":
      setBootProgress(
        `kernel compiled in ${Math.round(progress.ms)} ms`,
        BAR_COMPILED,
      );
      return;

    case "memory":
      setBootProgress("allocating guest memory", BAR_MEMORY);
      return;

    case "instantiate":
      setBootProgress("instantiating the kernel", BAR_INSTANTIATE);
      return;

    case "start":
      setBootProgress("booting Linux", BAR_START);
      return;

    default:
      // "worker" is an internal detail; leave the previous line alone.
      return;
  }
}

/** Asks the browser to warn before a reload or tab close while the VM runs. */
function armUnloadGuard() {
  if (state.unloadGuardArmed) {
    return;
  }

  window.addEventListener("beforeunload", onBeforeUnload);
  state.unloadGuardArmed = true;
}

function disarmUnloadGuard() {
  if (!state.unloadGuardArmed) {
    return;
  }

  window.removeEventListener("beforeunload", onBeforeUnload);
  state.unloadGuardArmed = false;
}

/**
 * Keeps the page from being reloaded while the guest is alive: a reload today
 * throws away the whole boot, and the guest's state lives only in this tab.
 */
function onBeforeUnload(event) {
  if (state.phase !== RUNNING) {
    return;
  }

  event.preventDefault();
  // Chromium still requires returnValue to be set for the prompt to appear.
  event.returnValue = "";
  return "";
}

// ---------------------------------------------------------------------------
// "Launch": fullscreen + Keyboard Lock
// ---------------------------------------------------------------------------

/** True when this browser exposes the Keyboard Lock API. */
function hasKeyboardLock() {
  return Boolean(
    navigator.keyboard && typeof navigator.keyboard.lock === "function",
  );
}

/**
 * Enters fullscreen and locks the keyboard, then boots.
 *
 * Both requests go out synchronously from the click handler so they keep the
 * user activation: an `await` between them would drop it. Failures are not
 * fatal, because the demo still works without either.
 */
async function enterDemo() {
  const pending = [];

  try {
    pending.push(document.documentElement.requestFullscreen());
  } catch (err) {
    log("fullscreen rejected:", err);
  }

  if (hasKeyboardLock()) {
    try {
      // No key list: lock every key, so Ctrl-W / Ctrl-T reach nvim.
      pending.push(navigator.keyboard.lock());
    } catch (err) {
      log("keyboard.lock rejected:", err);
    }
  } else {
    log("no navigator.keyboard.lock in this browser");
  }

  const results = await Promise.allSettled(pending);
  for (const result of results) {
    if (result.status === "rejected") {
      log("fullscreen/lock failed:", result.reason);
    }
  }

  await boot();
}

/** Releases the keyboard lock when the user leaves fullscreen. */
function onFullscreenChange() {
  if (document.fullscreenElement) {
    return;
  }

  if (hasKeyboardLock() && typeof navigator.keyboard.unlock === "function") {
    navigator.keyboard.unlock();
    log("keyboard unlocked (left fullscreen)");
  }
}

// ---------------------------------------------------------------------------
// Key cheatsheet
// ---------------------------------------------------------------------------

/** Keep keyboard input in the shortcut list until it closes. */
function setHelpOpen(open) {
  if (open) {
    dom.help.showModal();
  } else {
    dom.help.close();
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------

async function main() {
  state.site = await loadSiteManifest();

  // Register the chunk-store worker before anything can boot. On a first
  // visit this costs one activation; on later visits the page is controlled
  // immediately. A legacy (non-chunked) deployment boots without it.
  const swControlled = await ensureServiceWorkerControl();

  const font = await waitForFont(FONT_FAMILY);
  log("font", font);

  const term = openTerminal();

  const support = await checkSupport();
  state.support = support;

  if (!support.ok) {
    dom.support.textContent = `unsupported browser: ${support.problems.join("; ")}`;
    dom.support.classList.add("bad");
    dom.launch.disabled = true;
    setError(
      `This browser cannot run the demo:\n${support.problems.join("\n")}`,
    );
    return;
  }

  // A chunked deployment cannot boot without its service worker: the image
  // URLs in site.json are virtual, and no server response can satisfy
  // unkernel's reads. Fail here with the reason instead of at createKernel.
  if (state.sw.chunked && !swControlled) {
    dom.support.textContent = `service worker unavailable: ${state.sw.error}`;
    dom.support.classList.add("bad");
    dom.launch.disabled = true;
    setError(
      "This deployment serves its disk images as chunks and needs a service worker to answer the guest's reads, but it is not running:\n" +
        `${state.sw.error || "unknown reason"}\n` +
        "Try reloading the page in a current Chrome or Edge over HTTPS (or localhost).",
    );
    return;
  }

  // Start downloading while the visitor reads the page, unless the browser
  // asks to save data; boot() then starts the download instead.
  if (!navigator.connection?.saveData) {
    prefetchBoot();
  }

  dom.support.classList.add("ok");
  dom.support.textContent = [
    "JSPI ok",
    `keyboard.lock ${hasKeyboardLock() ? "available" : "unavailable"}`,
    `crossOriginIsolated ${String(crossOriginIsolated)}`,
    `service worker ${swControlled ? "controlling" : "off"}`,
    `font ${font.loaded ? "loaded" : `fallback (${font.reason})`}`,
  ].join(" · ");

  if (!hasKeyboardLock()) {
    setBanner(
      "This browser has no Keyboard Lock API: Ctrl-W and Ctrl-T will act on the tab, not on Neovim.",
    );
  }

  setStatus([
    `xterm ${term.cols}×${term.rows}`,
    `worker=${useWorker ? "yes" : "no"}`,
    `coi=${String(crossOriginIsolated)}`,
    `sw=${swControlled ? "on" : "off"}`,
  ]);

  dom.launch.disabled = false;
  dom.launch.addEventListener("click", enterDemo);
  document.addEventListener("fullscreenchange", onFullscreenChange);
  dom.keys.addEventListener("click", () => setHelpOpen(true));
  dom.helpClose.addEventListener("click", () => setHelpOpen(false));
  dom.help.addEventListener("close", () => term.focus());

  if (autoBoot) {
    dom.landing.hidden = true;
    dom.hud.hidden = false;
    setBootProgress("starting", null);
    state.fit?.fit();
    await boot();
  }
}

/** Headless-test and console handle. `window.demo.term` == `window.term`. */
window.demo = {
  state,
  boot,
  enterDemo,
  prefetchWarm,
  cancelWarmPrefetch,
  ensureServiceWorkerControl,
  /** Counters from sw.js (chunk fetches, cache hits, bytes), or null. */
  swStats: requestServiceWorkerStats,
  setBanner,
  setHelpOpen,
  get term() {
    return state.term;
  },
  get vm() {
    return state.vm;
  },
  /** Text of the visible xterm buffer, one string per row. */
  bufferLines() {
    const buffer = state.term?.buffer?.active;
    if (!buffer) {
      return [];
    }

    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
      lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
    }

    return lines;
  },
  /** The whole visible screen as one string, for substring assertions. */
  screen() {
    return this.bufferLines().join("\n");
  },
};

main().catch((err) => {
  console.error("[demo] fatal:", err);
  setError(`page failed:\n${err?.stack ?? err}`);
});
