// Static-page prototype for the browser nvim demo.
//
// No bundler: this file is an ES module that imports the npm packages through
// the import map in index.html. Everything it needs is a static file next to
// it in the served directory.

import { checkSupport, createKernel } from "unkernel";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Font family the terminal opens with. The font file is optional for now. */
const FONT_FAMILY = '"JetBrainsMono Nerd Font Mono", ui-monospace, monospace';
const FONT_SIZE = 16;

/** How long to wait for the webfont before opening the terminal anyway. */
const FONT_TIMEOUT_MS = 3000;

/** Guest memory. 2048 MiB is the safe default for nvim + an LSP. */
const DEFAULT_MEMORY_MIB = 2048;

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

/** Kernel exit reasons that are fatal for the page rather than a normal exit. */
const FATAL_EXIT_KINDS = new Set(["trap", "panic"]);

// ---------------------------------------------------------------------------
// DOM
// ---------------------------------------------------------------------------

const dom = {
  terminal: document.getElementById("terminal"),
  overlay: document.getElementById("overlay"),
  enter: document.getElementById("enter"),
  support: document.getElementById("support"),
  banner: document.getElementById("banner"),
  status: document.getElementById("status"),
  error: document.getElementById("error"),
};

// ---------------------------------------------------------------------------
// URL parameters
// ---------------------------------------------------------------------------

const params = new URLSearchParams(location.search);

/** `?distro=<url>` boots a distro image instead of the built-in base shell. */
const distroUrl = params.get("distro") ?? "";
/** `?repo=<url>` attaches the git-history image as the second disk (/dev/wdb). */
const repoUrl = params.get("repo") ?? "";

/** Manifest the site package writes next to the page, naming its images. */
const SITE_MANIFEST_URL = "site.json";

/**
 * Reads the deployment's `site.json`, which points at the content-hashed disk
 * images this build ships.
 *
 * A missing or broken manifest is not an error: the dev server has none, and
 * the page then boots unkernel's base shell, exactly as without ?distro=.
 */
async function loadSiteManifest() {
  try {
    const response = await fetch(SITE_MANIFEST_URL, { cache: "no-cache" });

    if (!response.ok) {
      return {};
    }

    return await response.json();
  } catch {
    return {};
  }
}
/** `?worker=0` runs the kernel on the page thread; default is a Web Worker. */
const useWorker = params.get("worker") !== "0";
/** `?mem=<MiB>` overrides the guest memory. */
const memoryMiB = Number(params.get("mem")) || DEFAULT_MEMORY_MIB;
/** `?autoboot=1` boots without waiting for the "Enter demo" click (tests). */
const autoBoot = params.get("autoboot") === "1";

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
  banner: "",
  error: "",
  bootStartedAt: 0,
  bootMs: 0,
  bootPromise: null,
  unloadGuardArmed: false,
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

// ---------------------------------------------------------------------------
// Terminal
// ---------------------------------------------------------------------------

/** Opens xterm and wires it to the VM as soon as the VM exists. */
function openTerminal() {
  const term = new Terminal({
    fontFamily: FONT_FAMILY,
    fontSize: FONT_SIZE,
    lineHeight: 1.1,
    cursorBlink: true,
    scrollback: 5000,
    theme: THEME,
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
    // fit() throws while the element is hidden behind the overlay.
    try {
      fit.fit();
    } catch {
      // Ignore: the next visible resize fits again.
    }
  });
  observer.observe(dom.terminal);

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

/** Boots the kernel with the terminal's current size. */
async function boot() {
  if (state.phase !== IDLE) {
    return state.bootPromise;
  }

  state.phase = BOOTING;
  state.bootStartedAt = performance.now();
  dom.enter.disabled = true;
  setError("");

  state.bootPromise = (async () => {
    const support = await checkSupport();
    state.support = support;

    if (!support.ok) {
      state.phase = FAILED;
      setError(`This browser cannot run the demo:\n${support.problems.join("\n")}`);
      return;
    }

    setStatus([
      "JSPI ok",
      `worker=${useWorker ? "yes" : "no"}`,
      `coi=${String(crossOriginIsolated)}`,
    ]);

    const options = {
      memoryMiB,
      consoleSize: { cols: state.term.cols, rows: state.term.rows },
      onOutput: pipeOutput,
      onProgress: (progress) => {
        log("boot stage", progress.stage, progress);
        setStatus([`stage=${progress.stage}`, `coi=${String(crossOriginIsolated)}`]);
      },
      // The SDK logs kernel and disk messages through this callback.
      log: (message) => {
        log("sdk:", message);
      },
    };

    // A custom distro image replaces the built-in base shell. The image URL is
    // served with Range support; unkernel needs 206 responses for disks. With
    // neither parameter given, the manifest decides.
    const site = await loadSiteManifest();
    const bootDistroUrl = distroUrl || site.distro || "";
    const bootRepoUrl = repoUrl || site.repo || "";

    if (bootDistroUrl) {
      options.distro = bootDistroUrl;
    }

    // The repo image is read-only; the guest's kw-init overlays a tmpfs on it so
    // visitors can still edit and commit. A worker needs an absolute URL.
    if (bootRepoUrl) {
      options.disks = [{ kind: "http", url: new URL(bootRepoUrl, location.href).href, readOnly: true }];
    }

    if (useWorker) {
      options.worker = true;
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
    ]);

    armUnloadGuard();

    vm.exited.then((result) => {
      log("vm exited", result);
      state.phase = STOPPED;
      disarmUnloadGuard();
      setStatus([
        `exited code=${result.code} kind=${result.kind}`,
        `coi=${String(crossOriginIsolated)}`,
      ]);

      if (FATAL_EXIT_KINDS.has(result.kind)) {
        setError(`guest ${result.kind}: ${result.reason ?? ""}\n${result.error ?? ""}`);
      }
    });

    return vm;
  })();

  return state.bootPromise;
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
// "Enter demo": fullscreen + Keyboard Lock
// ---------------------------------------------------------------------------

/** True when this browser exposes the Keyboard Lock API. */
function hasKeyboardLock() {
  return Boolean(navigator.keyboard && typeof navigator.keyboard.lock === "function");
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

  dom.overlay.hidden = true;
  state.fit?.fit();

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
// Bootstrap
// ---------------------------------------------------------------------------

async function main() {
  const font = await waitForFont(FONT_FAMILY);
  log("font", font);

  const term = openTerminal();

  const support = await checkSupport();
  state.support = support;

  if (!support.ok) {
    dom.support.textContent = `unsupported browser: ${support.problems.join("; ")}`;
    dom.enter.disabled = true;
    setError(`This browser cannot run the demo:\n${support.problems.join("\n")}`);
    return;
  }

  dom.support.textContent = [
    "JSPI ok",
    `keyboard.lock ${hasKeyboardLock() ? "available" : "unavailable"}`,
    `crossOriginIsolated ${String(crossOriginIsolated)}`,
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
  ]);

  document.addEventListener("fullscreenchange", onFullscreenChange);
  dom.enter.addEventListener("click", enterDemo);

  if (autoBoot) {
    dom.overlay.hidden = true;
    state.fit?.fit();
    await boot();
  }
}

/** Headless-test and console handle. `window.demo.term` == `window.term`. */
window.demo = {
  state,
  boot,
  enterDemo,
  setBanner,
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
