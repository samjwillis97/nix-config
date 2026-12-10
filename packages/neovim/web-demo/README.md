# Neovim web demo (spike)

A self-hosted browser demo of the Neovim config: a static page boots a Linux
VM in the tab with [unkernel](https://github.com/pithings/unkernel) (Linux
compiled to WebAssembly, running aarch64 user space), and the visitor lands in
nvim inside a copy of this repo with its full git history.

This directory is a spike, not the finished demo. What works today:

- **The `neovim-demo` package** (`profiles/demo.nix`): the Nix-only profile.
  Builds natively; not yet booted inside the VM (see "Known gaps").
- **Root image** (`nix/rootfs.nix`): the erofs image (label `kwroot`) as a
  reproducible Nix derivation holding the runtime closure of the guest
  (aarch64) packages — nixvim's nvim or **stock** nvim, nixd, git-minimal,
  ripgrep, fd, busybox — taken from cache.nixos.org and never built locally.
  The guest boots into nvim as uid 1000; `kwdemo.shell=1` on the kernel command
  line gives a root shell instead.
- **Repo image** (`scripts/build-repo.sh`): a full-history clone of this repo
  as a second erofs disk, mounted read-only with a tmpfs overlay at
  `/home/user/nix-config`, so visitors can edit and commit; everything resets
  on reload.
- **Node harness** (`node/`): boots both images headless and measures them.
- **Page** (`page/`): xterm.js + unkernel, no bundler, with the fullscreen +
  `navigator.keyboard.lock()` "Enter demo" button.

## Prerequisites

- Nix with flakes. Any host can build the images: aarch64 paths are only
  substituted, so no aarch64 builder is needed.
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

The root image is a Nix derivation, `nix/rootfs.nix`. It copies the runtime
closure of the guest (aarch64) packages into an erofs image (label `kwroot`,
lz4hc, one fixed timestamp, every file root-owned) and adds `/etc`, a busybox
`/bin`, the terminfo database, `kw-init` (PID 1: mounts the repo disk) and
`kw-session` (drops to uid 1000 and runs nvim). The derivation itself builds on
the host; only its _inputs_ are aarch64 store paths, so they must be
substitutable — a host without an aarch64 builder still produces the image. The
output keeps no references to that closure (`unsafeDiscardReferences`), and two
builds from the same inputs are byte-identical (fixed UUID and timestamp,
sorted copy order).

`flake.nix` does not expose it yet. Until it does, build the stock variant from
this directory (any host; `x86_64-linux` is this one's system):

```sh
ROOT=$(git rev-parse --show-toplevel)
HERE=$PWD
nix build --impure --no-link --print-out-paths --expr "
let
  f = builtins.getFlake \"git+file://$ROOT\";
  pkgs = f.inputs.nixpkgs.legacyPackages.x86_64-linux;
  guestPkgs = import f.inputs.unstable { system = \"aarch64-linux\"; };
in pkgs.callPackage $HERE/nix/rootfs.nix {
  inherit guestPkgs;
  nvim = guestPkgs.neovim-unwrapped;
  additionalGuestPackages = [
    guestPkgs.nixd
    guestPkgs.vimPlugins.nvim-treesitter.builtGrammars.nix
  ];
}"                                          # -> /nix/store/…-nvim-web-demo-rootfs
```

`$out/nvim.erofs` (167 MB) and `$out/nvim.erofs.sha256` are what the page and
the harnesses want; copy them into `img/` to use the defaults below. For the
nixvim profile, pass `nvim = self.lib.mkNeovim { pkgs = guestPkgs; modules =
[ ./packages/neovim/profiles/demo.nix ]; }` instead (see "Known gaps": it needs
aarch64 builds).

Then the other two artifacts:

```sh
./scripts/build-repo.sh    # img/repo.erofs, ~14 MiB, clones the current checkout
./scripts/build-font.sh    # page/fonts/JetBrainsMonoNerdFontMono-Regular.woff2
```

The repo image's files belong to uid/gid 1000, the visitor: the guest writes
through an overlay, and overlayfs refuses a write when the lower file's owner is
somebody else, so a root-owned image would make every edit of an existing file
fail with EACCES.

`scripts/build-image.sh` is the old imperative version of the derivation. It is
deprecated: it produces the same image content but boots to a root shell, and it
will go once the flake outputs land.

`img/`, `node_modules` and `page/fonts/` are git-ignored.

## 3. Headless check in Node

```sh
(cd node && nix shell nixpkgs#nodejs -c npm ci)
nix shell nixpkgs#nodejs -c node node/smoke.mjs     # escape-hatch shell: boot, git log, tool versions, poweroff
nix shell nixpkgs#nodejs -c node node/session.mjs   # the real session: nvim as uid 1000, quit, relaunch, poweroff
nix shell nixpkgs#nodejs -c node node/measure.mjs   # timings -> results.json
```

`DISTRO=` and `REPO=` point all three at other images
(`DISTRO=/nix/store/…-nvim-web-demo-rootfs/nvim.erofs`), and `session.mjs`
exits non-zero if a check fails.

`smoke.mjs` and `measure.mjs` boot with `kwdemo.shell=1` on the kernel command
line, which `kw-session` honours by running a root shell with the old
`kwdemo:` prompt; `smoke.mjs` should print `kwdemo:/home/user/nix-config#`, the
commit count, the paths of nvim/nixd/git/rg/fd, and exit with
`{"code":0,"kind":"halt"}`. `createKernel`'s `cmdline` _replaces_ unkernel's
bundled line (`console=hvc0 rdinit=/init`) rather than appending, so
`node/kernel-args.mjs` reads the bundled line out of the kernel and appends the
marker. `session.mjs` boots without it and asserts nvim comes up by itself
(`\x1b[?1049h`), that `:!id -u` is 1000 in `/home/user/nix-config`, that a file
in the repo can be written, and that quitting nvim offers the relaunch hint.

Spike numbers (Node 24, x86_64 host, stock image): boot to the shell prompt
~0.46-0.51 s, boot to nvim's alt screen ~0.40-0.46 s, nvim relaunch after the
hint ~0.07-0.12 s, `nvim --headless +qa` ~0.22 s, `nvim --headless -u NONE +qa`
~0.09 s, nixd attach ~1.4 s, `git log` over all commits ~0.23 s. The image is
167.4 MB (the old `build-image.sh` image: 167.6 MB).

## 4. In the browser

```sh
(cd page && nix shell nixpkgs#nodejs -c npm ci)
ln -sfn ../img page/img
nix shell nixpkgs#nodejs -c node page/serve.mjs --root page --port 8765 --coi
```

`serve.mjs` answers HTTP Range requests (unkernel's disk layer needs `206`
responses) and, with `--coi`, sends COOP/COEP so the page is cross-origin
isolated (faster `shared` keyboard transport).

Open:

```
http://localhost:8765/?distro=/img/nvim.erofs&repo=/img/repo.erofs
```

Click **Enter demo**. The status line in the top right should show
`coi=true` and `transport=shared`. nvim comes up as the visitor (uid 1000) in
the repository; try:

```vim
:!git log --oneline | wc -l
:e flake.nix
```

Quitting nvim leaves a one-line hint: Enter starts it again, `shell` gives a
root shell.

Other URL parameters: `?autoboot=1` (skip the button), `?mem=<MiB>`
(guest memory, default 2048), `?worker=0` (kernel on the page thread).
With no `?distro=` the page boots unkernel's built-in base shell.

### Keyboard checks worth doing by hand

In Chrome/Edge, after **Enter demo** (fullscreen + keyboard lock):

- `Ctrl-W`, `Ctrl-T`, `Ctrl-N` reach nvim instead of the browser
  (try `<C-w>v` then `<C-w>l` in nvim).
- A short `Esc` press reaches nvim; holding `Esc` exits fullscreen.

In Firefox/Safari: a banner warns that browser shortcuts are not captured,
and closing the tab while the VM runs asks for confirmation.

## CI

`.github/workflows/nvim-web-demo.yml` builds the real demo image in GitHub
Actions and boots it there. It runs on `ubuntu-24.04-arm`, the one runner that
can build the aarch64 `neovim-demo` closure natively (a 4-core standard runner,
free because this repository is public).

- Triggers: pushes to `main` and `nvim-web-demo` touching
  `packages/neovim/**`, `flake.nix`, `flake.lock` or the workflow itself, plus
  `workflow_dispatch`.
- Job `image`: checks out with `fetch-depth: 0` (the repo image packs the whole
  history), builds `.#nvim-web-demo-rootfs`, runs `scripts/build-repo.sh`, then
  runs `node/smoke.mjs`, `node/session.mjs` and `node/measure.mjs`.
- The measurement tables are written to the run summary, and both images,
  `results.json` and the harness logs are uploaded as the `nvim-web-demo`
  artifact for 7 days.
- Built paths are pushed to the `samjwillis97` cachix cache, so a later run and
  the teeny deployment substitute the nixvim wrappers and the image instead of
  rebuilding them.
- Job `site` builds `.#nvim-web-demo-site` on `ubuntu-latest`. It is not a
  gate: it only proves the static output still evaluates on x86_64, and its
  failure must not hide the measurements.

CI boots the guest and measures it; the browser page and the keyboard lock are
still checked by hand (section 4).

## Known gaps

- **Stock nvim locally, this config in CI.** The nixvim-wrapped `neovim-demo`
  needs ~36 small aarch64 derivations built (treesitter query packages, the
  wrapper), which an x86_64 host cannot do; locally only
  `.#nvim-web-demo-rootfs-stock` builds. The CI job above builds
  `.#nvim-web-demo-rootfs` on an `ubuntu-24.04-arm` runner, so the measured
  image there is the real config.
- **nixd is diagnostics-only.** Hover/completion need an evaluation target
  (nixpkgs + flake inputs in the image).
- **`E1568` is gone** for the session and for the shell: `kw-session` and
  `/etc/profile` export `NVIM_NOTTYFAST=1`, which skips the background-colour
  query nvim 0.12 sends before `--cmd` and the user config run (`:help
'ttyfast'`). It also turns `'ttyfast'` off, which is the wrong trade only on a
  fast terminal; the guest is a wasm VM.
- **Hosting.** Nothing is deployed. GitHub Pages cannot send COOP/COEP;
  Cloudflare Pages caps files at 25 MiB. The plan is teeny's nginx with COOP/COEP
  headers and immutable caching for content-hashed images.
- **Licensing.** `unkernel.wasm` is GPL-2.0; a public deployment needs a source
  page for the pinned unkernel commit.
