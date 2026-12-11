// The real session: boot with no escape hatch and check that the guest lands
// in nvim, as uid 1000, inside the repository — then leave the way a visitor
// would (quit nvim, get the hint, quit again to a shell, power off).
//
// Distinctive output strings are the assertions: the terminal stream is full
// of escape sequences, so every check writes a marker and looks for it.
import { createKernel } from "unkernel/node";
import { DISTRO, disks, bundledCmdline } from "./kernel-args.mjs";

// What nvim's terminal does when it takes the screen, and when it gives it
// back: enough to know nvim started and quit without reading the screen.
const ALT_SCREEN_ON = "\x1b[?1049h";
const ALT_SCREEN_OFF = "\x1b[?1049l";
const HINT = "[nvim exited]";
const PROMPT = "kwdemo:";
// The guest-side marker of the previous gap: nvim warns E1568 when the
// terminal never answers its background-colour query.
const E1568 = "E1568";

const t0 = performance.now();
const el = () => Math.round(performance.now() - t0);

let out = "";
let altOn = 0;
let altOff = 0;
const vm = await createKernel({
  distro: DISTRO,
  disks: disks(),
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  // The default command line: nvim, not the shell escape hatch.
  cmdline: await bundledCmdline(),
  onOutput: (b) => {
    const s = new TextDecoder().decode(b);
    out += s;
    altOn += s.split(ALT_SCREEN_ON).length - 1;
    altOff += s.split(ALT_SCREEN_OFF).length - 1;
  },
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(needle, ms, what) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (out.includes(needle)) {
      return;
    }
    await wait(25);
  }
  throw new Error(
    `${what}: no ${JSON.stringify(needle)} after ${ms} ms; tail: ${JSON.stringify(out.slice(-400))}`,
  );
}

async function waitAltScreen(target, ms, what) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (altOn >= target) {
      return;
    }
    await wait(25);
  }
  throw new Error(
    `${what}: nvim did not take the screen (${altOn} alt screens) after ${ms} ms`,
  );
}

const report = { distro: DISTRO, checks: {}, timings: {} };

// Boot: nvim must come up by itself.
const bootStart = performance.now();
await waitAltScreen(1, 120000, "boot");
report.timings.toNvimAltScreenMs = Math.round(performance.now() - bootStart);
report.checks.nvimStarted = true;

// Let nvim settle (it draws, then the terminal is quiet).
await wait(2000);
report.checks.e1568Warned = out.includes(E1568);

// The first buffer is the repository's README. The name is computed by nvim,
// so the needle cannot match the echo of the typed command.
out = "";
vm.write(':echo "BUFFER=" . expand("%:p")\r');
await waitFor(
  "BUFFER=/home/user/nix-config/README.md",
  10000,
  "README is the first buffer",
);
report.checks.opensReadme = true;

// Who is running, and where? A file write proves the overlay really is
// writable by that uid, which the repo image's ownership decides.
out = "";
vm.write(":!echo WHO=$(id -u):$(id -g) CWD=$(pwd)\r");
await waitFor("WHO=1000:1000 CWD=/home/user/nix-config", 60000, "identity");
report.checks.runsAsVisitor = true;
report.checks.cwdIsRepo = true;
vm.write("\r");

// The marker is assembled by a subshell so that it appears only in the
// command's output: a marker spelled out in the command would match the
// console echo of what was typed. (No '%': nvim expands it to the current
// file name in :! commands.)
out = "";
vm.write(":!echo probe >> flake.nix && echo WROTE-$(echo OK)\r");
await waitFor("WROTE-OK", 60000, "write through the overlay");
report.checks.writesRepoFile = true;
vm.write("\r");

// Quit nvim: the session script offers it again.
out = "";
vm.write("\x1b:q!\r");
await waitFor(HINT, 60000, "quit nvim");
report.checks.relaunchHint = true;

// Enter restarts nvim, in the same terminal.
const relaunchStart = performance.now();
vm.write("\r");
await waitAltScreen(2, 60000, "relaunch");
report.timings.relaunchMs = Math.round(performance.now() - relaunchStart);
report.checks.relaunches = true;

// Quit again, then ask for the root shell instead.
out = "";
vm.write("\x1b:q!\r");
await waitFor(HINT, 60000, "quit nvim again");
vm.write("shell\r");
await waitFor(PROMPT, 60000, "root shell");
report.checks.shellFallback = true;

vm.write("poweroff\r");
const exit = await Promise.race([vm.exited, wait(20000).then(() => "timeout")]);
report.exit = exit;
report.checks.halts = typeof exit === "object" && exit !== null;
report.stats = vm.stats();

console.log(JSON.stringify(report, null, 2));
const failed = Object.entries(report.checks).filter(
  ([name, ok]) => name !== "e1568Warned" && !ok,
);
process.exit(failed.length === 0 ? 0 : 1);
