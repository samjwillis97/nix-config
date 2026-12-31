// The language-server test: boot the images, then run the visitor's own
// configured nvim (as uid 1000, in the repository, under the environment
// kw-session exports) headless against lsp-test.lua, and grade the JSON
// the Lua script writes back.
//
// Unlike measure.mjs, nothing here starts nixd or sets a formatter up:
// the Lua script only opens files and writes them, so a config that stops
// enabling nixd, or a format-on-save timeout too short for the guest,
// fails by name. `nvim -l` would not test the config at all (it skips the
// user init file); `-c luafile` runs after startup, with the config
// loaded. The boot uses the root shell escape hatch only to reach
// vm.exec, which is how the visitor's nvim gets spawned.
import { createKernel } from "unkernel/node";
import fs from "node:fs";
import { DISTRO, PKGS, REPO, disks, shellCmdline } from "./kernel-args.mjs";

// The visitor and the repository: the same uid and working directory
// kw-session uses, asserted from inside nvim by the Lua script.
const VISITOR_UID = 1000;
const REPO_DIR = "/home/user/nix-config";

// Guest paths: the Lua script waits in /tmp (root puts the file there,
// the visitor only reads it), the JSON result and nvim's log live under
// the visitor's home, the one tree in the guest the visitor can write.
const GUEST_LUA_PATH = "/tmp/kw-lsp-test.lua";
const GUEST_RESULT_PATH = "/home/user/kw-lsp-result.json";
const GUEST_LSP_LOG_PATH = "/home/user/.local/state/nvim/lsp.log";

// The root shell prompt that says the guest is up and exec can be used.
const ROOT_PROMPT = "kwdemo:";
const BOOT_PROMPT_TIMEOUT_MS = 120000;

// Bounds for the whole run: the workflow already wraps the harness in
// HARNESS_TIMEOUT, and the deadline here keeps every guest command inside
// the same envelope so a hang reports instead of burning the job.
const WHOLE_RUN_DEADLINE_MS = 600000;
const NVIM_RUN_TIMEOUT_MS = 420000;
const GUEST_COMMAND_TIMEOUT_MS = 60000;
const POWEROFF_TIMEOUT_MS = 20000;
const POLL_INTERVAL_MS = 25;

// How much of a guest stream lands in the report: enough to show the
// failure, bounded so a log tail cannot flood the CI log.
const TAIL_CHARS = 8000;
const LSP_LOG_TAIL_LINES = 100;

// The environment kw-session exports before dropping to the visitor.
// vm.exec defaults would supply a HOME and PATH from /etc/passwd; the
// test pins every variable kw-session sets, NVIM_NOTTYFAST included, so
// the headless run differs from the visitor's session only in having no
// terminal.
const VISITOR_ENV = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/bin:/bin",
  TERM: "xterm-256color",
  TERMINFO_DIRS: "/usr/share/terminfo",
  NVIM_NOTTYFAST: "1",
  // kw-session exports this too: nixd evaluates the mounted nixpkgs tree
  // with no local store behind it, and the default local-store remote
  // deadlocks that evaluation.
  NIX_REMOTE: "dummy://",
  PAGER: "cat",
  HOME: "/home/user",
  XDG_CONFIG_HOME: "/home/user/.config",
  XDG_DATA_HOME: "/home/user/.local/share",
  XDG_STATE_HOME: "/home/user/.local/state",
  XDG_CACHE_HOME: "/home/user/.cache",
};

// The checks the Lua script always runs, in the order it runs them, with
// the visitor environment the host grades last.
const BASE_CHECK_NAMES = [
  "nixdAttachesToFlake",
  "undefinedVariableDiagnostic",
  "goToDefinitionFindsLetBinding",
  "completionOffersLetBinding",
  "formatOnSaveSmallFile",
  "formatOnSaveFlake",
  "runsAsVisitorInRepo",
];

// The nixpkgs checks, run (and expected) only when a pkgs disk is attached
// (PKGS in kernel-args.mjs): nixd completing and hovering the mounted tree.
const PKGS_CHECK_NAMES = [
  "pkgsCompletionOffersHello",
  "hoverOnPkgsHello",
  "libCompletionOffersMkIf",
];

// Every check the exit code turns on: the pkgs checks sit where the Lua
// script runs them (after the let-binding completion, before the saves),
// and drop out entirely when no pkgs disk is attached.
const CHECK_NAMES =
  PKGS === null
    ? BASE_CHECK_NAMES
    : [
        ...BASE_CHECK_NAMES.slice(0, 4),
        ...PKGS_CHECK_NAMES,
        ...BASE_CHECK_NAMES.slice(4),
      ];

// The Lua checks, as opposed to the environment check the host derives.
const LUA_CHECK_NAMES = CHECK_NAMES.filter(
  (name) => name !== "runsAsVisitorInRepo",
);

const t0 = performance.now();
const deadlineMs = t0 + WHOLE_RUN_DEADLINE_MS;
const log = (...args) =>
  console.error(`[${Math.round(performance.now() - t0)}ms]`, ...args);

// Milliseconds left before the whole-run deadline, never negative.
function remainingMs() {
  return Math.max(0, Math.round(deadlineMs - performance.now()));
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Polls a condition until it holds or the named timeout runs out.
async function waitFor(predicate, timeoutMs, what) {
  const end = performance.now() + timeoutMs;
  while (performance.now() < end) {
    if (predicate()) {
      return;
    }
    await wait(POLL_INTERVAL_MS);
  }
  throw new Error(`${what}: not satisfied after ${timeoutMs} ms`);
}

// The last TAIL_CHARS of a guest stream, or the whole stream.
function tailOf(text) {
  if (typeof text !== "string") {
    return "";
  }
  if (text.length <= TAIL_CHARS) {
    return text;
  }
  return text.slice(-TAIL_CHARS);
}

// A report with every check failing and every timing empty, so a run
// that dies before the Lua script answers still grades as a failure
// with the full shape intact.
function emptyReport() {
  return {
    distro: DISTRO,
    repo: REPO,
    pkgs: PKGS,
    checks: Object.fromEntries(CHECK_NAMES.map((name) => [name, false])),
    timings: {
      attachMs: null,
      firstDiagnosticMs: null,
      pkgsCompletionMs: null,
      pkgsHoverMs: null,
      libCompletionMs: null,
      formatSmallSaveMs: null,
      formatFlakeSaveMs: null,
      bootMs: null,
      totalMs: null,
    },
    details: {},
  };
}

const report = emptyReport();
let vm = null;
let guestOutput = "";
let nvimRun = null;

try {
  // Boot to the root shell: the escape hatch is only the way in for
  // vm.exec; the nvim under test is spawned below as the visitor.
  const bootStartedMs = performance.now();
  vm = await createKernel({
    distro: DISTRO,
    disks: disks(),
    memoryMiB: 2048,
    consoleSize: { cols: 120, rows: 40 },
    cmdline: await shellCmdline(),
    onOutput: (bytes) => {
      guestOutput += new TextDecoder().decode(bytes);
    },
  });
  await waitFor(
    () => guestOutput.includes(ROOT_PROMPT),
    Math.min(BOOT_PROMPT_TIMEOUT_MS, remainingMs()),
    "root shell prompt",
  );
  report.timings.bootMs = Math.round(performance.now() - bootStartedMs);
  log("guest booted", `${report.timings.bootMs}ms`);

  // Install the Lua script where the visitor's nvim can read it.
  const luaSource = fs.readFileSync(
    new URL("./lsp-test.lua", import.meta.url),
    "utf8",
  );
  const putRun = await vm.exec("/bin/sh", ["-c", `cat > ${GUEST_LUA_PATH}`], {
    user: "root",
    timeout: GUEST_COMMAND_TIMEOUT_MS,
    input: luaSource,
  });
  if (putRun.exitCode !== 0) {
    throw new Error(
      `writing ${GUEST_LUA_PATH} failed: ${JSON.stringify(putRun)}`,
    );
  }

  // Run the configured nvim as the visitor. The deadline caps the run;
  // an exec error is recorded and grading continues with whatever the
  // Lua script managed to write before the run ended.
  const nvimTimeoutMs = Math.min(NVIM_RUN_TIMEOUT_MS, remainingMs());
  if (nvimTimeoutMs <= 0) {
    throw new Error(`whole-run deadline reached before nvim started`);
  }
  try {
    nvimRun = await vm.exec(
      "/usr/bin/nvim",
      ["--headless", "-c", `luafile ${GUEST_LUA_PATH}`],
      {
        user: VISITOR_UID,
        cwd: REPO_DIR,
        env: VISITOR_ENV,
        timeout: nvimTimeoutMs,
      },
    );
  } catch (error) {
    nvimRun = { error: `${error.code ?? error.name}: ${error.message}` };
  }
  log("configured nvim exited", `exit=${nvimRun.exitCode ?? nvimRun.error}`);

  // Fetch the Lua result and merge the graded fields into the report.
  const resultRun = await vm.exec(
    "/bin/sh",
    ["-c", `cat ${GUEST_RESULT_PATH}`],
    { user: "root", timeout: GUEST_COMMAND_TIMEOUT_MS },
  );
  if (resultRun.exitCode === 0) {
    const guestResult = JSON.parse(resultRun.stdout);
    for (const name of LUA_CHECK_NAMES) {
      if (typeof guestResult.checks?.[name] === "boolean") {
        report.checks[name] = guestResult.checks[name];
      }
    }
    for (const name of Object.keys(report.timings)) {
      if (typeof guestResult.timings?.[name] === "number") {
        report.timings[name] = guestResult.timings[name];
      }
    }
    report.details = guestResult.details ?? {};
    report.details.environment = guestResult.environment ?? {};
    report.checks.runsAsVisitorInRepo =
      guestResult.environment?.uid === VISITOR_UID &&
      guestResult.environment?.cwd === REPO_DIR;
  } else {
    report.details.resultFile = {
      exitCode: resultRun.exitCode,
      stdoutTail: tailOf(resultRun.stdout),
      stderrTail: tailOf(resultRun.stderr),
    };
  }
} catch (error) {
  report.details.fatalError = `${error.code ?? error.name}: ${error.message}`;
}

// What nvim printed, for the report and for the failure output below:
// the Lua script's :messages tail when the script captured any,
// otherwise the headless run's stderr, which carries the same write
// and formatter messages.
report.details.nvim = {
  exitCode: nvimRun?.exitCode ?? null,
  error: nvimRun?.error ?? null,
  stdoutTail: tailOf(nvimRun?.stdout),
  stderrTail: tailOf(nvimRun?.stderr),
};
const luaMessages = report.details.messages;
report.details.messages =
  typeof luaMessages === "string" && luaMessages.length > 0
    ? luaMessages
    : report.details.nvim.stderrTail;

const failedChecks = CHECK_NAMES.filter((name) => !report.checks[name]);

// On failure, fetch nvim's LSP log tail while the guest is still up:
// the log explains attach and request failures the checks cannot.
if (failedChecks.length > 0 && vm !== null) {
  const fetchTimeoutMs = Math.min(GUEST_COMMAND_TIMEOUT_MS, remainingMs());
  if (fetchTimeoutMs > 0) {
    try {
      const logRun = await vm.exec(
        "/bin/sh",
        ["-c", `tail -n ${LSP_LOG_TAIL_LINES} ${GUEST_LSP_LOG_PATH}`],
        { user: "root", timeout: fetchTimeoutMs },
      );
      report.details.lspLogTail = tailOf(logRun.stdout || logRun.stderr);
    } catch (error) {
      report.details.lspLogTailError = `${error.code ?? error.name}: ${error.message}`;
    }
  } else {
    report.details.lspLogTailError =
      "whole-run deadline reached before the log fetch";
  }
}

// Power the guest off whatever the grades are, bounded so a hung guest
// cannot hold the harness past its deadline.
if (vm !== null) {
  try {
    vm.write("poweroff\r");
    await Promise.race([
      vm.exited,
      wait(POWEROFF_TIMEOUT_MS).then(() => "timeout"),
    ]);
  } catch (error) {
    log("poweroff failed", error.message);
  }
}

report.timings.totalMs = Math.round(performance.now() - t0);

// A failure shows nvim's own messages and the LSP log tail on stderr;
// the same text rides in the JSON report on stdout.
if (failedChecks.length > 0) {
  console.error("--- nvim :messages ---");
  console.error(report.details.messages || "(no messages captured)");
  console.error("--- lsp log tail ---");
  console.error(report.details.lspLogTail || "(no lsp log captured)");
  console.error(`failed checks: ${failedChecks.join(", ")}`);
}

console.log(JSON.stringify(report, null, 2));
process.exit(failedChecks.length === 0 ? 0 : 1);
