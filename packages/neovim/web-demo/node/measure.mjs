// Final measurement harness: boot, nvim, nixd LSP (attach + diagnostics),
// git, rg/fd, pty TUI path, treesitter parser, guest/host memory.
import { createKernel, checkSupport } from "unkernel/node";
import fs from "node:fs";
import { DISTRO as IMG, REPO, disks, shellCmdline } from "./kernel-args.mjs";
const REPO_PATH = "/home/user/nix-config";
const RUNS = Number(process.env.RUNS ?? 3);
const OUT_JSON = process.env.OUT_JSON ?? "results.json";
const TSNIX = process.env.TSNIX ?? "";

const t0 = performance.now();
const log = (...a) =>
  console.error(`[${(performance.now() - t0).toFixed(0)}ms]`, ...a);

const support = await checkSupport();
log("support", JSON.stringify(support));

let consoleOut = "";
let promptAt = null;
const vm = await createKernel({
  distro: IMG,
  disks: disks(),
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  // A root shell instead of nvim: the benchmarks below drive commands.
  cmdline: await shellCmdline(),
  onOutput: (b) => {
    const s = new TextDecoder().decode(b);
    consoleOut += s;
    if (promptAt === null && consoleOut.includes("kwdemo:")) {
      promptAt = performance.now();
    }
  },
});
const createKernelMs = performance.now() - t0;
log("createKernel resolved", createKernelMs.toFixed(0));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (pred, ms) => {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (pred()) {
      return true;
    }
    await wait(25);
  }
  return false;
};

const booted = await until(() => promptAt !== null, 90000);
const bootMs = promptAt === null ? null : promptAt - t0;

const GUEST_ENV = {
  PATH: "/usr/local/sbin:/usr/local/bin:/usr/bin:/bin",
  TERM: "xterm-256color",
  TERMINFO_DIRS: "/usr/share/terminfo",
  HOME: "/root",
  XDG_CONFIG_HOME: "/root/.config",
  XDG_DATA_HOME: "/root/.local/share",
  XDG_STATE_HOME: "/root/.local/state",
  XDG_CACHE_HOME: "/root/.cache",
};

async function sh(cmd, { timeout = 180000, input } = {}) {
  const t = performance.now();
  try {
    const r = await vm.exec("/bin/sh", ["-c", cmd], {
      user: "root",
      env: GUEST_ENV,
      timeout,
      input,
    });
    return { ms: performance.now() - t, ...r };
  } catch (e) {
    return {
      ms: performance.now() - t,
      error: `${e.code ?? e.name}: ${e.message}`,
    };
  }
}

async function put(path, body) {
  const r = await sh(`cat > ${path}`, { input: body });
  if (r.exitCode !== 0) {
    throw new Error(`put ${path} failed: ${JSON.stringify(r)}`);
  }
}

const results = {
  measuredAt: new Date().toISOString(),
  support,
  images: {
    distro: {
      file: IMG,
      bytes: fs.statSync(IMG).size,
      sha256: fs.readFileSync(`${IMG}.sha256`, "utf8").split(/\s+/)[0],
    },
    repo: {
      file: REPO,
      bytes: fs.statSync(REPO).size,
      sha256: fs.readFileSync(`${REPO}.sha256`, "utf8").split(/\s+/)[0],
    },
  },
  boot: {
    booted,
    createKernelMs: Math.round(createKernelMs),
    toPromptMs: bootMs === null ? null : Math.round(bootMs),
    compileMs: vm.stats().compileMs,
    cmdline: vm.cmdline,
    consoleTail: consoleOut.slice(-160),
  },
  commands: {},
  pty: {},
  treesitter: {},
  memory: {},
};

results.commands.uname = (
  await sh("uname -a; nproc; cat /proc/version")
).stdout?.trim();
results.commands.execOverheadMs = Math.round((await sh("/bin/true")).ms);

const bench = async (name, cmd, opts = {}) => {
  const runs = [];
  for (let i = 0; i < (opts.runs ?? RUNS); i++) {
    const r = await sh(cmd, opts);
    runs.push({
      ms: Math.round(r.ms),
      exitCode: r.exitCode ?? null,
      error: r.error,
      stdoutLen: r.stdout?.length ?? 0,
      stdout: r.stdout?.slice(0, opts.full ? 2000 : 300),
      stderr: r.stderr?.slice(0, 300),
    });
    log(
      name,
      i,
      runs.at(-1).ms,
      "ms",
      runs.at(-1).exitCode ?? runs.at(-1).error,
    );
  }
  const warm = runs
    .slice(1)
    .map((r) => r.ms)
    .sort((a, b) => a - b);
  results.commands[name] = {
    cmd,
    runs,
    coldMs: runs[0].ms,
    warmMs: runs.slice(1).map((r) => r.ms),
    warmMedianMs: warm.length ? warm[Math.floor(warm.length / 2)] : null,
  };
};

// ---- b. nvim startup
await bench("nvim-version", "nvim --version | head -2");
await bench("nvim-headless-quit", "nvim --headless +qa");
await bench("nvim-headless-quit-uNONE", "nvim --headless -u NONE +qa");
await bench(
  "nvim-edit-flake-quit",
  `nvim --headless -u NONE ${REPO_PATH}/flake.nix +qa`,
);

// ---- c1. nixd over LSP on the real flake.nix (attach + diagnostics)
const LSP_LUA = `
local uv = vim.uv
local function ms() return uv.hrtime() / 1e6 end
local t0 = ms()
local out = {}
vim.cmd("edit ${REPO_PATH}/flake.nix")
out.edit_ms = ms() - t0
local attached, diag, n = nil, nil, 0
local ok, err = pcall(vim.lsp.start, {
  name = "nixd",
  cmd = { "nixd" },
  root_dir = "${REPO_PATH}",
  on_attach = function(c)
    attached = ms() - t0
    c.handlers["textDocument/publishDiagnostics"] = function(_, result)
      n = #(((result or {}).diagnostics) or {})
      if not diag then diag = ms() - t0 end
    end
  end,
})
out.start_ok = ok
out.start_err = (not ok) and tostring(err) or nil
vim.wait(60000, function() return diag ~= nil end, 50)
out.attach_ms = attached and math.floor(attached)
out.diag_ms = diag and math.floor(diag)
out.diags = n
out.clients = #vim.lsp.get_clients()
out.total_ms = math.floor(ms() - t0)
local f = assert(io.open("/tmp/lsp.json", "w"))
f:write(vim.json.encode(out))
f:close()
vim.cmd("qa!")
`;
await put("/tmp/lsp.lua", LSP_LUA);
await bench(
  "nixd-lsp-flake",
  "rm -f /tmp/lsp.json; nvim --headless -u NONE -l /tmp/lsp.lua 2>/tmp/lsp.err; cat /tmp/lsp.json",
  { full: true, runs: 3, timeout: 180000 },
);

// ---- c2. nixd reports a syntax error (proves the LSP does real work)
const BAD_LUA = `
local uv = vim.uv
local function ms() return uv.hrtime() / 1e6 end
local t0 = ms()
local out = {}
vim.cmd("edit ${REPO_PATH}/kw-spike-bad.nix")
local diag, msg, sev = nil, nil, nil
vim.lsp.start({
  name = "nixd", cmd = { "nixd" }, root_dir = "${REPO_PATH}",
  on_attach = function(c)
    c.handlers["textDocument/publishDiagnostics"] = function(_, result)
      local d = ((result or {}).diagnostics) or {}
      if not diag and #d > 0 then
        diag = ms() - t0
        msg = d[1].message
        sev = d[1].severity
      end
    end
  end,
})
vim.wait(60000, function() return diag ~= nil end, 50)
out.diag_ms = diag and math.floor(diag)
out.count = diag and 1 or 0
out.first_message = msg
out.first_severity = sev
local f = assert(io.open("/tmp/lspbad.json", "w"))
f:write(vim.json.encode(out))
f:close()
vim.cmd("qa!")
`;
await put(`${REPO_PATH}/kw-spike-bad.nix`, "{ foo = ;\n");
await put("/tmp/lspbad.lua", BAD_LUA);
await bench(
  "nixd-lsp-syntax-error",
  `rm -f /tmp/lspbad.json; nvim --headless -u NONE -l /tmp/lspbad.lua; cat /tmp/lspbad.json`,
  { full: true, runs: 2, timeout: 180000 },
);
await sh(`rm -f ${REPO_PATH}/kw-spike-bad.nix`);

// ---- d. git
await bench("git-log-count", `git -C ${REPO_PATH} log --oneline | wc -l`);
await bench("git-log-p-1", `git -C ${REPO_PATH} log -p -1 | wc -c`);
await bench("git-log-p-50", `git -C ${REPO_PATH} log -p -50 | wc -c`);
await bench("git-status", `git -C ${REPO_PATH} status`);
await bench("git-log-200", `git -C ${REPO_PATH} log -200 --oneline | wc -l`);

// ---- e. rg / fd
await bench("rg-nixvim", `rg -c nixvim ${REPO_PATH} | wc -l`);
await bench("rg-nix-files", `rg --files ${REPO_PATH} | wc -l`);
await bench("fd-nix", `fd -e nix . ${REPO_PATH} | wc -l`);

// ---- f. free
results.memory.guestDuring = (await sh("free -m")).stdout;

// ---- pty: the demo path (nvim TUI on a terminal)
async function ptyNvim(label, extraArgs) {
  const t = performance.now();
  const pty = await vm.spawn("/bin/sh", ["-l"], {
    cols: 120,
    rows: 40,
    timeout: 60000,
  });
  let p = "";
  const reader = pty.output.getReader();
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      p += new TextDecoder().decode(value);
    }
  })();
  await until(() => p.includes("kwdemo:"), 30000);
  const tStart = performance.now();
  await pty.write(`nvim ${extraArgs} ${REPO_PATH}/flake.nix\n`);
  await until(() => p.includes("\x1b[?1049h"), 60000);
  const altMs = Math.round(performance.now() - tStart);
  await wait(3000);
  const out = {
    altScreenMs: altMs,
    e1568: p.includes("E1568"),
    showsFile: p.includes("flake.nix"),
    statusLine: /flake\.nix.*Top/.test(p),
    bytes: p.length,
  };
  const tq = performance.now();
  await pty.write("\x1b:q!\n");
  await until(() => p.includes("\x1b[?1049l"), 30000);
  out.quitMs = Math.round(performance.now() - tq);
  await until(() => p.trimEnd().endsWith("kwdemo:~/nix-config$"), 10000);
  out.promptBack = p.trimEnd().endsWith("kwdemo:~/nix-config$");
  await pty.close().catch(() => {});
  await pump.catch(() => {});
  results.pty[label] = out;
  log("pty", label, JSON.stringify(out));
}
await ptyNvim("default", "-u NONE");
await ptyNvim("background-dark", "-u NONE --cmd 'set background=dark'");

// ---- stretch: nix treesitter parser from aarch64 nixpkgs
const TS_LUA = `
local out = { path = "${TSNIX}" }
local ok, err = pcall(vim.treesitter.language.add, "nix", { path = "${TSNIX}" })
out.add_ok = ok
out.add_err = ok and nil or tostring(err)
if ok then
  local src = table.concat(vim.fn.readfile("${REPO_PATH}/flake.nix"), "\\n")
  local pok, perr = pcall(function()
    local p = vim.treesitter.get_string_parser(src, "nix")
    local tree = p:parse()[1]
    out.root = tree:root():type()
    out.children = tree:root():child_count()
  end)
  out.parse_ok = pok
  out.parse_err = pok and nil or tostring(perr)
end
local f = assert(io.open("/tmp/ts.json", "w"))
f:write(vim.json.encode(out))
f:close()
vim.cmd("qa!")
`;
if (TSNIX) {
  await put("/tmp/ts.lua", TS_LUA);
  const r = await sh(
    "rm -f /tmp/ts.json; nvim --headless -u NONE -l /tmp/ts.lua; cat /tmp/ts.json",
    { timeout: 120000 },
  );
  results.treesitter = {
    ms: Math.round(r.ms),
    exitCode: r.exitCode ?? null,
    output: r.stdout,
    stderr: r.stderr,
    runs: 2,
  };
  const r2 = await sh("nvim --headless -u NONE -l /tmp/ts.lua", {
    timeout: 120000,
  });
  results.treesitter.warmMs = Math.round(r2.ms);
  log("treesitter", JSON.stringify(results.treesitter));
}

// ---- memory
results.memory.guestAfter = (
  await sh("free -m; grep -E 'MemTotal|MemFree|Cached' /proc/meminfo")
).stdout;
results.memory.vmStats = { ...vm.stats(), block: vm.stats().block };
const hostStatus = fs.readFileSync("/proc/self/status", "utf8");
results.memory.hostRssKb = Number(hostStatus.match(/VmRSS:\s+(\d+)/)[1]);
results.memory.hostPeakRssKb = Number(hostStatus.match(/VmHWM:\s+(\d+)/)[1]);
results.memory.hostMemoryUsageMiB = Object.fromEntries(
  Object.entries(process.memoryUsage()).map(([k, v]) => [
    k,
    Math.round(v / 1048576),
  ]),
);

fs.writeFileSync(OUT_JSON, JSON.stringify(results, null, 2));
log("wrote", OUT_JSON);

vm.write("poweroff\n");
log(
  "exited",
  JSON.stringify(
    await Promise.race([vm.exited, wait(15000).then(() => "timeout")]),
  ),
);
process.exit(0);
