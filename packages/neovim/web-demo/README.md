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

From this directory (`packages/neovim/web-demo`):

```sh
./scripts/build-image.sh   # img/nvim.erofs, ~160 MiB
./scripts/build-repo.sh    # img/repo.erofs, ~14 MiB, clones the current checkout
./scripts/build-font.sh    # page/fonts/JetBrainsMonoNerdFontMono-Regular.woff2
```

`img/`, `node_modules/` and `page/fonts/` are git-ignored.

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
`coi=true` and `transport=shared`. At the prompt (already in the repo):

```sh
git log --oneline | wc -l
nvim flake.nix
```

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
- **`E1568`**: nvim 0.12 warns that the terminal did not answer its
  background-colour query. Cosmetic.
- **Hosting.** Nothing is deployed. GitHub Pages cannot send COOP/COEP;
  Cloudflare Pages caps files at 25 MiB. The plan is teeny's nginx with COOP/COEP
  headers and immutable caching for content-hashed images.
- **Licensing.** `unkernel.wasm` is GPL-2.0; a public deployment needs a source
  page for the pinned unkernel commit.
