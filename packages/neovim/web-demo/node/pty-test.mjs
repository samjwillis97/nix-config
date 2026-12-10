// Focused pty test: what does the demo path (shell -> nvim TUI) actually do?
import { createKernel } from "unkernel/node";
import { DISTRO, disks, shellCmdline } from "./kernel-args.mjs";

let out = "";
const vm = await createKernel({
  distro: DISTRO,
  disks: disks(),
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  // A root shell, so the pty below can be started by hand.
  cmdline: await shellCmdline(),
  onOutput: (b) => {
    out += new TextDecoder().decode(b);
  },
});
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
await until(() => out.includes("kwdemo:"), 60000);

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
await pty.write(
  "id; echo HOME=$HOME TERM=$TERM; ls -ld $HOME /root 2>&1; echo SESSION-OK\n",
);
await wait(1500);
console.log("--- shell:", JSON.stringify(p.slice(-600)));

let t = performance.now();
await pty.write("nvim -u NONE /home/user/nix-config/flake.nix\n");
await until(() => p.includes("\x1b[?1049h"), 60000);
console.log("--- alt screen after", Math.round(performance.now() - t), "ms");
await wait(4000);
console.log("--- screen:", JSON.stringify(p.slice(-1200)));
await pty.write("\x1b:q!\n");
const res = await Promise.race([pty.ended, wait(10000).then(() => "timeout")]);
console.log(
  "--- quit:",
  JSON.stringify(res),
  "after",
  Math.round(performance.now() - t),
  "ms",
);
console.log("--- tail:", JSON.stringify(p.slice(-400)));

// Now with a HOME that exists and is root's, as the guest init would set it.
const pty2 = await vm.spawn(
  "/bin/sh",
  [
    "-c",
    "export HOME=/root; exec nvim -u NONE /home/user/nix-config/flake.nix",
  ],
  {
    cols: 120,
    rows: 40,
    timeout: 60000,
    env: { HOME: "/root", TERM: "xterm-256color" },
  },
);
let q = "";
const r2 = pty2.output.getReader();
(async () => {
  for (;;) {
    const { value, done } = await r2.read();
    if (done) {
      break;
    }
    q += new TextDecoder().decode(value);
  }
})();
await until(() => q.includes("\x1b[?1049h"), 60000);
await wait(3000);
console.log("--- pty2 has flake:", q.includes("flake.nix"), "len", q.length);
const errs = q.match(/E\d+: .*/g);
console.log("--- pty2 errors:", JSON.stringify(errs));
await pty2.write("\x1b:q!\n");
console.log(
  "--- pty2 end:",
  JSON.stringify(
    await Promise.race([pty2.ended, wait(10000).then(() => "timeout")]),
  ),
);
vm.write("poweroff\n");
console.log(
  "exited",
  JSON.stringify(
    await Promise.race([vm.exited, wait(10000).then(() => "timeout")]),
  ),
);
process.exit(0);
