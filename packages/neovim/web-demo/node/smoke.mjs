// Smoke test: boot the custom image, dump the console, check the repo disk.
// Boots with the shell escape hatch (kwdemo.shell=1), because every check here
// wants a shell; session.mjs covers the real session (nvim as uid 1000).
import { createKernel, checkSupport } from "unkernel/node";
import { DISTRO, disks, shellCmdline } from "./kernel-args.mjs";

const t0 = performance.now();
const el = () => (performance.now() - t0).toFixed(0);

const support = await checkSupport();
console.log("support", JSON.stringify(support));

let out = "";
let firstPromptAt = null;
const vm = await createKernel({
  distro: DISTRO,
  disks: disks(),
  memoryMiB: 2048,
  consoleSize: { cols: 120, rows: 40 },
  // A root shell instead of nvim, so the checks below can run.
  cmdline: await shellCmdline(),
  onProgress: (p) => console.log(`[${el()}ms] progress ${p.stage}`),
  onOutput: (b) => {
    const s = new TextDecoder().decode(b);
    out += s;
    process.stdout.write(s);
    if (firstPromptAt === null && out.includes("kwdemo:")) {
      firstPromptAt = performance.now();
      console.log(`\n[${el()}ms] FIRST PROMPT`);
    }
  },
});
console.log(
  `[${el()}ms] createKernel resolved; transport=${vm.transport} compileMs=${vm.stats().compileMs}`,
);
console.log("cmdline:", vm.cmdline);

const deadline = performance.now() + 60000;
while (firstPromptAt === null && performance.now() < deadline) {
  await new Promise((r) => setTimeout(r, 50));
}
console.log(`[${el()}ms] waited for prompt`);

vm.write(
  "mount | head -20; echo ---; ls /home/user/nix-config | head; echo ---; git -C /home/user/nix-config log --oneline | wc -l; echo ---; which nvim nixd git rg fd; nvim --version | head -3; echo ---DONE\n",
);
const d2 = performance.now() + 120000;
while (!out.includes("---DONE") && performance.now() < d2) {
  await new Promise((r) => setTimeout(r, 100));
}
console.log(`\n[${el()}ms] commands done`);
console.log("stats", JSON.stringify(vm.stats()));
vm.write("poweroff\n");
console.log("exited", JSON.stringify(await vm.exited));
