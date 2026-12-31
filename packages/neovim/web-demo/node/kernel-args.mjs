// Image paths and kernel command line shared by the harnesses.
//
// DISTRO, REPO and PKGS override the images (defaults: img/nvim.erofs, the
// img/repo.erofs that build-repo.sh writes, and img/pkgs.erofs when that
// file exists, all relative to the web-demo directory), so a derivation's
// image can be tested in place without copying it around. PKGS is optional:
// with no nixpkgs image the guest boots exactly as before (kw-init tolerates
// the absent disk), and only the lsp.mjs pkgs checks are skipped.
//
// createKernel's `cmdline` *replaces* the command line the kernel was built
// with (unkernel's bundled one is "console=hvc0 rdinit=/init"; its own zram,
// zswap and aslr options append to that default, and there is no
// append-instead-of-replace option). The bundled command line is read out of
// the kernel's custom section at run time, so an upstream change to it does
// not leave the harnesses booting the guest with a stale line.
//
// kwdemo.shell=1 is the guest's escape hatch: kw-session runs a root shell
// (with the "kwdemo:" prompt) instead of nvim when it finds the marker in
// /proc/cmdline.
import fs from "node:fs";
import { bundledBoot, bundledKernelUrl, loadKernelModule } from "unkernel/node";

export const DISTRO = process.env.DISTRO ?? "img/nvim.erofs";
export const REPO = process.env.REPO ?? "img/repo.erofs";

/** Default nixpkgs image path, attached only when the file exists. */
const DEFAULT_PKGS = "img/pkgs.erofs";

/**
 * The nixpkgs source image to attach, or null for none. PKGS names one
 * explicitly; without it, img/pkgs.erofs is attached when present, so a
 * plain `node node/lsp.mjs` after building the image into img/ exercises
 * the pkgs checks, and a boot-trace sandbox (no img/) attaches nothing.
 */
export const PKGS =
  process.env.PKGS ?? (fs.existsSync(DEFAULT_PKGS) ? DEFAULT_PKGS : null);

export const SHELL_MARKER = "kwdemo.shell=1";

// The bundled command line plus extra options: the options the guest reads
// (kwdemo.shell=1, and kw.zram=/kw.aslr= if a harness asks for them).
export async function bundledCmdline(extra = []) {
  const boot = bundledBoot(await loadKernelModule(bundledKernelUrl));
  if (!boot.cmdline) {
    throw new Error("the bundled kernel has no bundled command line");
  }
  return [boot.cmdline, ...extra].join(" ");
}

// The command line that lands in the root shell instead of nvim.
export function shellCmdline() {
  return bundledCmdline([SHELL_MARKER]);
}

// The disks every harness boots with, in guest device order: the repo image
// read-only first (/dev/wdb; the guest never writes it, kw-init makes the
// writable copy), then the nixpkgs source image read-only (/dev/wdc) when
// PKGS names one.
export function disks() {
  const result = [{ kind: "file", path: REPO, readOnly: true }];

  if (PKGS !== null) {
    result.push({ kind: "file", path: PKGS, readOnly: true });
  }

  return result;
}
