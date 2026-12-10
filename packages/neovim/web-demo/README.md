# Neovim web demo (spike)

A self-hosted browser demo of the Neovim config: a static page boots a Linux
VM in the tab with [unkernel](https://github.com/pithings/unkernel) (Linux
compiled to WebAssembly, running aarch64 user space), and the visitor lands in
nvim inside a copy of this repo with its full git history.

This directory is a spike, not the finished demo. What works today:

- **The `neovim-demo` package** (`profiles/demo.nix`): the Nix-only profile.
  Builds natively; not yet booted inside the VM (see "Known gaps").
- **Root image** (`scripts/build-image.sh`): an erofs image (label `kwroot`)
  holding **stock** aarch64 nvim, nixd, git-minimal, ripgrep, fd and busybox,
  substituted from cache.nixos.org (never built locally).
- **Repo image** (`scripts/build-repo.sh`): a full-history clone of this repo
  as a second erofs disk, mounted read-only with a tmpfs overlay at
  `/home/user/nix-config`, so visitors can edit and commit; everything resets
  on reload.
- **Site** (`nix/site.nix`): the static page as a derivation: the page files,
  the pinned npm packages unpacked from their registry tarballs, the Nerd Font
  as woff2, and the two images copied in under content-hashed names with a
  `site.json` manifest the page reads.
- **Page** (`page/`): xterm.js + unkernel, no bundler, with a launch screen,
  boot progress, keyboard capture and a key cheatsheet.
- **Node harness** (`node/`): boots both images headless and measures them.

## Prerequisites

- Nix with flakes. Any host can build the images and the site: aarch64 paths
  are only substituted, so no aarch64 builder is needed.
- For the browser: Chrome / Edge 137+ (JSPI). Firefox 153+ and Safari 27+ boot
  too, but cannot lock the keyboard.
- The page must be opened from `localhost` (or HTTPS). Keyboard Lock and
  cross-origin isolation need a secure context, so a plain-HTTP LAN address
  will not work. On a remote machine, forward the port instead:
  `ssh -L 8765:127.0.0.1:8765 <host>`.

## 1. Try the profile natively

```sh
nix run .#neovim-demo -- flake.nix
```

Expect nixd to attach (`:LspInfo`), nix treesitter highlighting, gitsigns,
diffview (`:DiffviewFileHistory`), and the snacks picker/explorer.

## 2. Build the images

From this directory (`packages/neovim/web-demo`):

```sh
./scripts/build-image.sh   # img/nvim.erofs, ~160 MiB
./scripts/build-repo.sh    # img/repo.erofs, ~14 MiB, clones the current checkout
```

`img/`, `node_modules/` and `page/fonts/` are git-ignored. The site build makes
its own font from nixpkgs, so `scripts/build-font.sh` is only needed when
previewing the raw `page/` tree with a local npm install.

## 3. Headless check in Node

```sh
(cd node && nix shell nixpkgs#nodejs -c npm ci)
nix shell nixpkgs#nodejs -c node node/smoke.mjs     # boot, git log count, tool versions, poweroff
nix shell nixpkgs#nodejs -c node node/measure.mjs   # timings -> results.json
```

`smoke.mjs` should print a `kwdemo:/home/user/nix-config#` prompt, the commit
count, the paths of nvim/nixd/git/rg/fd, and exit with `{"code":0,"kind":"halt"}`.

Spike numbers (Node 24, x86_64 host): boot to prompt ~0.37 s; `nvim
--headless +qa` ~0.18 s; nixd attach ~0.4-0.5 s, first diagnostics
~0.6-0.9 s; `git log` over all commits ~0.17 s.

## 4. The static site

`nix/site.nix` is `callPackage`-able and takes the images as optional
arguments, so the same file builds a complete site or a page-only one:

```sh
cd packages/neovim/web-demo

# Page only: no images, the launch screen starts unkernel's base shell.
nix build --impure --expr '
  let
    f = builtins.getFlake "git+file://'"$(git rev-parse --show-toplevel)"'";
    pkgs = f.inputs.nixpkgs.legacyPackages.x86_64-linux;
  in
  pkgs.callPackage ./nix/site.nix { }'

# With the images that the scripts above built.
nix build --impure --print-out-paths --expr '
  let
    f = builtins.getFlake "git+file://'"$(git rev-parse --show-toplevel)"'";
    pkgs = f.inputs.nixpkgs.legacyPackages.x86_64-linux;
    asFile = src: pkgs.runCommand "image-file" { } "cp ${src} $out";
  in
  pkgs.callPackage ./nix/site.nix {
    rootfs = asFile ./img/nvim.erofs;
    repoImage = asFile ./img/repo.erofs;
  }'
```

The images land in the output as `img/nvim-<sha256 prefix>.erofs` and
`img/repo-<sha256 prefix>.erofs`, and `site.json` names them. Nothing else in
the site changes when an image is rebuilt, so a host can serve `site.json` with
`no-cache`, everything under `img/`, `vendor/` and `fonts/` as `immutable`, and
`index.html` revalidated.

The derivation vendors the npm packages as tarballs
(`npm view <pkg>@<version> dist.integrity` gives the hashes) and installs only
the files the page loads: `unkernel`'s `web.mjs`, the `_chunks/core.mjs` it
imports and `unkernel.wasm`; xterm.js's ESM build and stylesheet; the fit
addon. Guest GL (`virgl.mjs`, `virgl.wasm`), guest Vulkan
(`kwvk-naga.wasm`), the Node entry and the Tailscale client are not shipped:
this page runs a terminal, and the pruned site boots (checked in the browser).

To serve a built site:

```sh
nix shell nixpkgs#nodejs -c node page/serve.mjs --root <result> --port 8765 --coi
```

`serve.mjs` answers HTTP Range requests (unkernel's disk layer needs `206`
responses) and, with `--coi`, sends COOP/COEP so the page is cross-origin
isolated (faster `shared` keyboard transport).

Open `http://localhost:8765/` and click **Launch Neovim**. The page enters
full screen, locks the keyboard, shows the kernel download and boot stages, and
hands over to the guest. The top bar keeps a **Keys** button (the cheatsheet:
`<leader>ff`, `<leader>sf`, `Ctrl-n`, `<leader>gg`, `<leader>dvo`,
`<leader>fh`, `[g` / `]g`) and the boot diagnostics.

URL parameters, all optional and mainly for testing:

| Parameter | Effect |
|---|---|
| `?distro=<url>` | boot this image instead of the one in `site.json` |
| `?repo=<url>` | attach this repository image instead of the one in `site.json` |
| `?shell=1` | append `kwdemo.shell=1` to the kernel command line (the guest's escape hatch to a plain shell) |
| `?mem=<MiB>` | guest memory, default 2048 |
| `?worker=0` | run the kernel on the page thread instead of a Worker |
| `?autoboot=1` | skip the launch click (tests; no full screen or key lock) |

`?shell=1` works by reading the command line out of the bundled kernel and
appending to it: `CreateKernelOptions.cmdline` in unkernel 0.3.0 replaces the
whole command line, and the bundled one is what makes the bundled initramfs
mount the distro disk. Verified in the guest: `Kernel command line:
console=hvc0 rdinit=/init kwdemo.shell=1`.

### Terminal behaviour worth knowing

- **`E1568` is gone.** Neovim 0.12 probes the terminal with `OSC 11 ; ?` and
  `CSI 5n` before its configuration loads. xterm.js answers the DSR itself
  (`CSI 0n`), which is what the warning waits for: a browser run of `nvim
  --clean` emits no `E1568`, and suppressing that reply makes it appear. The
  page also answers the OSC 11 query with its background colour (registered
  with `term.parser.registerOscHandler`), so Neovim classifies the terminal as
  dark instead of keeping its default.
- **Resize reaches the guest.** `term.onResize` calls `vm.resize(cols, rows)`;
  `stty size` in the guest matches at 80×25 and 130×30.
- **No `addon-webgl`.** The DOM renderer sustains ~16 MB/s of terminal output
  in headless Chromium (1 MB in 63 ms), i.e. ~2.4 ms for a full 130×29 screen,
  so a WebGL renderer would not change what a visitor sees, and it adds a GPU
  dependency. `addon-unicode11` is unnecessary with the Mono Nerd Font: its
  icon glyphs are single-width, which is what xterm's default tables assume.

### Keyboard checks worth doing by hand

In Chrome/Edge, after **Launch Neovim** (fullscreen + keyboard lock):

- `Ctrl-W`, `Ctrl-T`, `Ctrl-N` reach nvim instead of the browser
  (try `<C-w>v` then `<C-w>l` in nvim).
- A short `Esc` press reaches nvim; holding `Esc` exits fullscreen.

In Firefox/Safari: a banner warns that browser shortcuts are not captured,
and closing the tab while the VM runs asks for confirmation.

## Known gaps

- **Stock nvim, not this config.** The image carries `neovim-unwrapped`; the
  nixvim-wrapped `neovim-demo` needs 34 small aarch64 derivations built,
  which this x86_64 host cannot do. Next step: build
  `.#packages.aarch64-linux.neovim-demo` on an `ubuntu-24.04-arm` CI runner
  and put it in the image.
- **The console shell is root**, and nvim is started by hand; the finished
  demo should launch nvim directly as `user`.
- **nixd is diagnostics-only.** Hover/completion need an evaluation target
  (nixpkgs + flake inputs in the image).
- **The site derivation is not wired into `flake.nix` yet**, and the images
  are still built by the shell scripts rather than by Nix.
- **Hosting.** Nothing is deployed. GitHub Pages cannot send COOP/COEP;
  Cloudflare Pages caps files at 25 MiB. The plan is teeny's nginx with COOP/COEP
  headers and immutable caching for content-hashed images.
- **Licensing.** `unkernel.wasm` is GPL-2.0; a public deployment needs a source
  page for the pinned unkernel commit. The site ships unkernel's licence files.
