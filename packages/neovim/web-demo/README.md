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
- **Nixpkgs image** (`nix/pkgs.nix`): the flake's `unstable` nixpkgs source
  tree (the same source the guest packages are imported from) as a third
  erofs disk (label `kwpkgs`, tree at `/source`), mounted read-only at
  `/mnt/pkgs` so the demo profile's nixd can complete and hover packages
  against `import /mnt/pkgs/source { }`. Sites built without it leave nixd
  diagnostics-only, as before.
- **Site** (`nix/site.nix`): the static page as a derivation: the page files,
  the pinned npm packages unpacked from their registry tarballs, the Nerd Font
  as woff2, and the images split into a content-addressed chunk store
  (`chunks/<sha256>` plus an `img/<name>.chunks.json` manifest per image, via
  `nix/chunk-image.nix`) with a `site.json` manifest the page reads. No
  `.erofs` file is deployed: the page's service worker answers unkernel's
  Range requests for the virtual `img/nvim.erofs` / `img/repo.erofs` /
  `img/pkgs.erofs` URLs
  with synthesized 206 responses assembled from chunks (Cloudflare Workers
  static assets answer Range with 200 + the full body, which unkernel
  rejects). Its response headers (immutable chunks/vendor, no-cache entry
  points, COOP/COEP) live in `nix/headers.txt` and reach Cloudflare as
  configuration, not as a file in the site.
- **Page** (`page/`): xterm.js + unkernel, no bundler, with a launch screen,
  boot progress, keyboard capture and a key cheatsheet.
- **Node harness** (`node/`): boots the images headless and measures them.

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

The root image is a Nix derivation, `nix/rootfs.nix`. It copies the runtime
closure of the guest (aarch64) packages into an erofs image (label `kwroot`,
lz4hc, one fixed timestamp, every file root-owned) and adds `/etc`, a busybox
`/bin`, the terminfo database, `kw-init` (PID 1: mounts the repo disk) and
`kw-session` (drops to uid 1000 and opens the repository's README in nvim). The derivation itself builds on
the host; only its _inputs_ are aarch64 store paths, so they must be
substitutable — a host without an aarch64 builder still produces the image. The
output keeps no references to that closure (`unsafeDiscardReferences`), and two
builds from the same inputs are byte-identical (fixed UUID and timestamp,
sorted copy order).

The flake exposes two variants (Linux systems only):

```sh
nix build .#nvim-web-demo-rootfs-stock   # stock neovim-unwrapped + nixd; substitutes, builds anywhere
nix build .#nvim-web-demo-rootfs         # the demo profile (profiles/demo.nix); needs the aarch64
                                         # neovim-demo closure: built by CI, or by an aarch64 host
```

`result/nvim.erofs` (167 MB for the stock variant) and `result/nvim.erofs.sha256`
are what the page and the harnesses want; point `DISTRO=` at it or copy both
into `img/`. On x86_64, `.#nvim-web-demo-rootfs` only builds once the arm CI job
has pushed the aarch64 `neovim-demo` closure to the `samjwillis97` cache
(`nix build --dry-run --max-jobs 0` shows whether anything aarch64 is missing).

Then the repository image:

```sh
./scripts/build-repo.sh    # img/repo.erofs, ~14 MiB, the current commit's full history
```

And the nixpkgs source image (label `kwpkgs`, ~120 MB lzma-compressed):

```sh
nix build .#nvim-web-demo-pkgs-image   # result/pkgs.erofs; copy it to img/ for the harnesses
```

The repo image's files belong to uid/gid 1000, the visitor: the guest writes
through an overlay, and overlayfs refuses a write when the lower file's owner is
somebody else, so a root-owned image would make every edit of an existing file
fail with EACCES.

`img/`, `node_modules` and `page/fonts/` are git-ignored. The site build makes
its own font from nixpkgs, so `scripts/build-font.sh` is only needed when
previewing the raw `page/` tree with a local npm install.

## 3. Headless check in Node

```sh
(cd node && nix shell nixpkgs#nodejs -c npm ci)
nix shell nixpkgs#nodejs -c node node/smoke.mjs     # escape-hatch shell: boot, git log, tool versions, poweroff
nix shell nixpkgs#nodejs -c node node/session.mjs   # the real session: nvim as uid 1000, quit, relaunch, poweroff
nix shell nixpkgs#nodejs -c node node/lsp.mjs       # nixd + format-on-save through the configured nvim; JSON to stdout
nix shell nixpkgs#nodejs -c node node/measure.mjs   # timings -> results.json
```

`DISTRO=` and `REPO=` point all of them at other images
(`DISTRO=/nix/store/…-nvim-web-demo-rootfs/nvim.erofs`), and `session.mjs`
and `lsp.mjs` exit non-zero if a check fails.

`smoke.mjs` and `measure.mjs` boot with `kwdemo.shell=1` on the kernel command
line, which `kw-session` honours by running a root shell with the old
`kwdemo:` prompt; `smoke.mjs` should print `kwdemo:/home/user/nix-config#`, the
commit count, the paths of nvim/nixd/git/rg/fd, and exit with
`{"code":0,"kind":"halt"}`. `createKernel`'s `cmdline` _replaces_ unkernel's
bundled line (`console=hvc0 rdinit=/init`) rather than appending, so
`node/kernel-args.mjs` reads the bundled line out of the kernel and appends the
marker. `session.mjs` boots without it and asserts nvim comes up by itself
(`\x1b[?1049h`) with the repository's README open, that `:!id -u` is 1000 in `/home/user/nix-config`, that a file
in the repo can be written, and that quitting nvim offers the relaunch hint.

`lsp.mjs` boots the same images and spawns the configured nvim headless
as uid 1000 in `/home/user/nix-config`, under the environment `kw-session`
exports, and runs `node/lsp-test.lua` inside it (`-c luafile`, after
startup with the user config loaded; `nvim -l` would skip the config).
Nothing in the test starts nixd or sets conform up: opening a `.nix` file
must attach nixd by itself, and a plain `:w` must format by itself. The
checks, each reported by name and each polling with a named timeout
instead of sleeping, are: nixd attaches to `flake.nix`; an undefined
variable in a new file gets a nixd diagnostic; go-to-definition on a local
`let` binding lands on the binding's line; completion at a prefix offers
the binding; `:w` of a small badly formatted new file writes formatted
text; and `:w` of `flake.nix` after a trailing-whitespace-only change
restores the original bytes (the small file's save runs first, so the
cold formatter start counts there). When a nixpkgs disk is attached
(`PKGS=`, or `img/pkgs.erofs` when present) three more checks run against
the mounted tree at `/mnt/pkgs/source`: completion at `pkgs.hel` offers
`hello` (the cold nixpkgs evaluation), hover on `pkgs.hello` mentions
`hello-<version>`, and completion at `lib.mkI` offers `mkIf`. Timings
(attach, first diagnostic, the pkgs requests, both saves, boot, total)
and per-check details ride in the JSON report on
stdout; on failure the harness prints nvim's `:messages` and the tail of
the LSP log to stderr as well. `measure.mjs` covers neither job: it
starts its own nixd with `-u NONE` and never formats on save.

Spike numbers (Node 24, x86_64 host, stock image): boot to the shell prompt
~0.46-0.51 s, boot to nvim's alt screen ~0.40-0.46 s, nvim relaunch after the
hint ~0.07-0.12 s, `nvim --headless +qa` ~0.22 s, `nvim --headless -u NONE +qa`
~0.09 s, nixd attach ~1.4 s, `git log` over all commits ~0.23 s. The image is
167.4 MB.

## 4. The static site

`nix/site.nix` takes `design-system` from the flake and the images as optional
arguments. The launch screen and key list share the Plotter styles and fonts.
`page/keycap.js` uses the halftone sampler to print the Esc switch in the
system finish. The terminal keeps its own Nerd Font and colour palette.
Preview the built site so the shared assets are available:

```sh
# The flake output: the real root image and the repository image. Same x86_64
# caveat as .#nvim-web-demo-rootfs; --impure lets the flake read the history
# directory, because a flake source has no git history.
export NVIM_WEB_DEMO_REPO_HISTORY=$(./scripts/repo-history.sh "$(mktemp -d)/history")
nix build --impure .#nvim-web-demo-site

# Local testing: the stock root image plus the repository image built above.
nix build --impure --print-out-paths --expr '
  let
    f = builtins.getFlake "git+file://'"$(git rev-parse --show-toplevel)"'";
    p = f.packages.x86_64-linux;
  in
  p.nvim-web-demo-site.override {
    rootfs = "${p.nvim-web-demo-rootfs-stock}/nvim.erofs";
    repoImage = builtins.path { path = '"$PWD"'/img/repo.erofs; name = "repo.erofs"; };
  }'
```

`rootfs` and `repoImage` both default to null; a site with neither boots
unkernel's base shell.

The images land in the output as a chunk store: `chunks/<sha256>` files
(shared across all images) and `img/nvim.chunks.json` / `img/repo.chunks.json`
/ `img/pkgs.chunks.json`
manifests (`version`, `name`, `size`, `chunkSize`, whole-image `sha256`, and
the ordered chunk hashes; the last chunk may be short). Chunk size is
262144 bytes — unkernel's `HttpBase` default — so every Range the SDK issues
starts and ends on a chunk boundary. `site.json` names the _virtual_ image
URLs (`{"rootfs": "img/nvim.erofs", "repo": "img/repo.erofs", "pkgs": "img/pkgs.erofs"}`, or null when
an image was not built in) and lists the chunks to download up front; the service worker intercepts those URLs, and no
`.erofs` file exists in the output. `rootfs` may be a store path or a plain
file path, and `repoImage` likewise. The flake output passes the
repository image (`nix/repo.nix`, see [Hosting](#hosting)); a local preview
can override it with e.g. `.override { repoImage = builtins.path { path =
./img/repo.erofs; name = "repo.erofs"; }; }`. Nothing else in the site
changes when an image is rebuilt, so `nix/headers.txt` serves `site.json`,
`index.html`, `sw.js` and the manifests with `no-cache`, and everything under
`chunks/` and `vendor/<pinned versions>/` as `immutable`. The site output
carries no `_headers` file: the OpenTofu provider would upload it as an
ordinary asset, so the rules are exposed as `passthru.headers` and passed as
`assets.config.headers`.

The derivation vendors the npm packages as tarballs
(`npm view <pkg>@<version> dist.integrity` gives the hashes) and installs only
the files the page loads: `unkernel`'s `web.mjs`, the `_chunks/core.mjs` it
imports and `unkernel.wasm`; xterm.js's ESM build and stylesheet; the fit
addon. Guest GL (`virgl.mjs`, `virgl.wasm`), guest Vulkan
(`kwvk-naga.wasm`), the Node entry and the Tailscale client are not shipped:
this page runs a terminal, and the pruned site boots (checked in the browser).

To serve a built site:

```sh
nix shell nixpkgs#nodejs -c node page/serve.mjs --root <result> --port 8765 \
  --coi --no-range --headers nix/headers.txt
```

`serve.mjs` answers HTTP Range requests and, with `--coi`, sends COOP/COEP so
the page is cross-origin isolated (faster `shared` keyboard transport). For a
built (chunked) site the Range answers that matter come from the page's
service worker in the browser, not from the server: `serve.mjs` just serves
the files. Its own Range handling only matters when previewing the raw
`page/` tree against real `.erofs` files in `img/`. With `--no-range` it
answers Range requests with `200` and the full body, mimicking Cloudflare
Workers static assets (see the next subsection), and it applies a
Cloudflare-style `_headers` file: `--headers FILE`, else `_headers` at the
site root when present.

Open `http://localhost:8765/` and click **Launch Neovim**. The page enters
full screen, locks the keyboard, shows the kernel download and boot stages, and
hands over to the guest. The top bar keeps a **Keys** button (the cheatsheet:
`<leader>ff`, `<leader>sf`, `Ctrl-n`, `<leader>gg`, `<leader>dvo`,
`<leader>fh`, `[g` / `]g`) and the boot diagnostics. Closing the key list
returns keyboard focus to the terminal.

### Chunked images and the service worker

The Cloudflare deployment cannot serve the image files directly: Workers
static assets answer Range requests with `200` plus the full body, and
unkernel's HTTP disk layer throws unless every range comes back `206` with an
exact `Content-Range`. The deployed layout is therefore chunked:

| Path                                                 | Content                                                                         |
| ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| `img/nvim.erofs`, `img/repo.erofs`, `img/pkgs.erofs` | _virtual_ — never deployed; these are the URLs handed to unkernel               |
| `img/<name>.chunks.json`                             | `{"version":1,"name":…,"size":…,"chunkSize":…,"sha256":…,"chunks":["<hex>",…]}` |
| `chunks/<sha256hex>`                                 | raw chunk bytes, content-addressed and shared across images                     |

`page/sw.js` is registered by `main.js` at page load, before anything can
boot. The page waits for `navigator.serviceWorker.ready` and for control
(the worker claims clients on activate) before `createKernel` runs — on a
first visit the worker is not controlling yet, so this wait is what makes
first-visit boots work. A dedicated worker created by a controlled page is
itself controlled by the same service worker, and worker-mode boots were
verified to read their disk through it. The service worker:

- intercepts only `GET`/`HEAD` requests for `/img/<name>.erofs`;
- loads the matching `.chunks.json` once per worker lifetime with
  `cache: "no-cache"` (a stopped-and-restarted worker picks up a new deploy;
  while one worker lives, a stale manifest can only serve the previous
  consistent image, because every chunk is verified against that manifest);
- copies the image's `sha256` into a quoted `ETag` (the validator unkernel's
  strict read-only disks compare across responses) and answers ranges with
  `206`, exact `Content-Range`/`Content-Length`, `Accept-Ranges: bytes` and
  `Cross-Origin-Resource-Policy: same-origin`, with `Cache-Control: private,
no-store` (the chunk cache below is the real cache);
- fetches chunks through the Cache API cache `nvim-web-demo-chunks-v1`,
  coalescing concurrent loads of the same chunk and fetching with limited
  concurrency, and verifies every chunk's sha256 with WebCrypto — network
  bytes and cache hits alike. A chunk that fails verification is evicted or
  refetched bypassing the HTTP cache, never served;
- handles the shapes the pinned SDK does not send anyway: `HEAD`, suffix and
  open-ended ranges, `If-Range`, and no-range whole-image `GET`s (streamed
  from chunks, `200`). Out-of-bounds and multi-range requests get `416`;
- proxies the original request untouched when no manifest exists, so legacy
  sites serving a real `.erofs` file keep working with the worker registered.

If the browser has no service worker (or registration/control fails) and
`site.json` names the virtual chunked images (`rootfs`/`distro`, `repo` or `pkgs`),
the page shows an error and disables Launch rather than booting into
certain `404`/`200`-instead-of-`206` failures. There is no non-worker
fallback. On a legacy deployment the worker is best-effort only.

Counters (image/range requests, chunk network fetches and bytes, cache hits,
verifications, manifest fetches) are available in the console and to tests as
`await window.demo.swStats()`.

Local, honest test of the whole path — a range-less origin, so only the
service worker can satisfy unkernel:

```sh
nix shell nixpkgs#nodejs -c node packages/neovim/web-demo/page/serve.mjs \
  --root <chunked-site> --port 8781 --no-range --coi
# then open http://127.0.0.1:8781/?autoboot=1
```

Measured headless (Chromium, stock rootfs image): first visit to nvim's
first paint fetched 97 chunks / 25,182,208 bytes in 71 range requests; a
repeat visit fetched **0** chunk bytes (97 Cache API hits; `:e flake.nix`
added 6 more hits and no network fetches). `worker=0` and `?shell=1` boot
the same way. The worker logic itself is unit-tested without a browser:

```sh
nix shell nixpkgs#nodejs -c node packages/neovim/web-demo/node/sw-range.test.mjs
```

URL parameters, all optional and mainly for testing:

| Parameter       | Effect                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------- |
| `?distro=<url>` | boot this image instead of the one in `site.json`                                              |
| `?repo=<url>`   | attach this repository image instead of the one in `site.json`                                 |
| `?pkgs=<url>`   | attach this nixpkgs source image instead of the one in `site.json`                             |
| `?shell=1`      | append `kwdemo.shell=1` to the kernel command line (the guest's escape hatch to a plain shell) |
| `?mem=<MiB>`    | guest memory, default 2048                                                                     |
| `?worker=0`     | run the kernel on the page thread instead of a Worker                                          |
| `?nowarm=1`     | skip the background warm prefetch of a first `.nix` file's chunks                              |
| `?autoboot=1`   | skip the launch click (tests; no full screen or key lock)                                      |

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

After the launch, nvim comes up as the visitor (uid 1000) in the repository.
Quitting nvim leaves a one-line hint: Enter starts it again, `shell` gives a
root shell.

### Keyboard checks worth doing by hand

In Chrome/Edge, after **Launch Neovim** (fullscreen + keyboard lock):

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

- Triggers: every pull request, plus `workflow_dispatch`. It does not run on
  `main`: `tofu-apply.yml` deploys on merge without waiting for it, so a
  failure only helps before the merge. It has no paths filter, so that it can
  be made a required check without blocking unrelated pull requests.
- Job `image`: checks out with `fetch-depth: 0` (the repo image packs the whole
  history), builds `.#nvim-web-demo-rootfs`, runs `scripts/build-repo.sh`,
  builds `.#nvim-web-demo-pkgs-image`, then
  runs `node/sw-range.test.mjs`, `node/smoke.mjs`, `node/session.mjs`,
  `node/lsp.mjs` and `node/measure.mjs`. `lsp.mjs` (after `session.mjs`, log in
  `logs/lsp.log`) checks nixd and format-on-save through the configured nvim —
  attach, diagnostics, go-to-definition, completion, the nixpkgs completion
  and hover checks (the job attaches the pkgs image via `PKGS=`), and plain
  `:w` formatting
  of a small file and of `flake.nix` — and fails the job if any check fails,
  which is what stops a format-on-save timeout too short for the guest from
  shipping again.
- The measurement tables are written to the run summary, and all the images,
  `results.json` and the harness logs are uploaded as the `nvim-web-demo`
  artifact for 7 days.
- Built paths are pushed to the `samjwillis97` cachix cache, so a later run,
  and the tofu apply after the merge, substitute the nixvim wrappers and the
  image instead of rebuilding them.
- The site itself is built by `tofu-plan.yml` on the same pull request, which
  also boots it once to record its boot chunks.

CI boots the guest and measures it; the browser page and the keyboard lock are
still checked by hand (section 4).

## Known gaps

- **Stock nvim locally, this config in CI.** The nixvim-wrapped `neovim-demo`
  needs ~36 small aarch64 derivations built (treesitter query packages, the
  wrapper), which an x86_64 host cannot do; locally only
  `.#nvim-web-demo-rootfs-stock` builds. The CI job above builds
  `.#nvim-web-demo-rootfs` on an `ubuntu-24.04-arm` runner, so the measured
  image there is the real config.
- **nixd completion needs the pkgs disk.** The demo profile evaluates
  `import /mnt/pkgs/source { }` from the third disk; a site built without
  that image (and every pre-pkgs deployment) leaves nixd diagnostics-only.
- **Early nixd costs every session.** nixd and its nixpkgs evaluation start
  whether or not the visitor opens a `.nix` file: about 2 s of the guest's
  one CPU after the first paint, ~26 MB plus the evaluation helpers'
  memory, and the warm list's download.
- **Still slow, not yet done:** README paint is mostly nvim's own startup in
  wasm. Next steps, measured as prototypes but not shipped: a build-time
  snapshot restored on Launch; lazy-loading plugins (`my.lazyLoading`
  currently fails to evaluate: `modules/git.nix` uses `list.map`);
  shipping catppuccin's compiled cache; and an `lzma` + 256 KiB-cluster
  root image, which reads fewer chunks at high latency.
- **`E1568` is gone** in Node as well as in the browser (where xterm.js
  answers the DSR itself, see section 4) for the session and for the shell: `kw-session` and
  `/etc/profile` export `NVIM_NOTTYFAST=1`, which skips the background-colour
  query nvim 0.12 sends before `--cmd` and the user config run (`:help
'ttyfast'`). It also turns `'ttyfast'` off, which is the wrong trade only on a
  fast terminal; the guest is a wasm VM.
- **Hosting.** Cloudflare Workers static assets, declared in Terranix and
  applied by `tofu-apply.yml` after merge to main; see [Hosting](#hosting).

## Hosting

The demo is served by **Cloudflare Workers static assets**, the same
mechanism as the run planner: `terranix/cloudflare.nix` declares an
assets-only `cloudflare_workers_script.nvim_web_demo` whose
`assets.directory` is `.#nvim-web-demo-site`, with `run_worker_first = false`,
and a `cloudflare_workers_custom_domain.nvim_web_demo`. The hostname is the
single constant `nvimWebDemo.hostname` in that file (`nvim.williscloud.org`).
`tofu-plan.yml` plans it on pull requests touching `packages/neovim/**` and
`tofu-apply.yml` applies it after merge to main, behind the
`cloudflare-apply` environment's reviewer gate. Both run on
`ubuntu-24.04-arm`, where the aarch64 root image builds natively or
substitutes, so a plan never waits on the image job's cache push.

### Why chunks and a service worker

Workers static assets answer a `Range` request with `200` and the whole file
(no `Content-Range`), and cap a file at 25 MiB; unkernel's HTTP disk layer
requires `206 Partial Content` with an exact `Content-Range` (`HttpBase.open`
throws "server does not support Range requests" otherwise). So the site
ships no `.erofs`: each image is split into 256 KiB content-addressed
`chunks/<sha256>` files plus an `img/<name>.chunks.json` manifest, and
`page/sw.js` intercepts the virtual `img/<name>.erofs` URLs, fetches the
chunks a range covers (Cache API first, every chunk sha256-verified), and
answers with a synthesized `206`. The page waits for the service worker to
control it before booting; unkernel's disk reads run in a blob-URL dedicated
worker, which inherits the page's controller (checked in Chromium and
Firefox).

### Downloading ahead of the boot

The guest reads its disk mostly one chunk at a time, and a chunk that is not in
Cloudflare's nearest cache takes 0.3-0.6 s to start arriving. Those waits added
up to a first visit of about 40 s. So the page starts downloading the kernel
and the chunks a boot needs as soon as it loads, 48 at a time (on Launch
instead, when the browser asks to save data). That is about 49 MiB, whether or
not the visitor launches.

The chunk list is `boot` in `site.json`. `nix/boot-trace.nix` records it during
the site build by booting the images in Node (`node/trace-boot.mjs`), so it
follows every image change by itself, and a site whose guest does not reach
nvim fails to build. It includes unkernel's read-ahead: one chunk missing from
a read-ahead batch holds up the whole batch. The list is only a hint: anything
missing from it is fetched when the guest asks.

With 450 ms added to every response, the README was on screen 5-6 s after
Launch, against 50 s without the list and 4 s with no added delay.

The same trace continues into a second phase: once the boot settles it
opens `flake.nix` in the guest, waits for nixd to attach (an `LspAttach`
autocmd prints a marker; nothing else is typed, because input delays the
attach) and the disks to go quiet, and, when a `pkgs` image is attached,
issues one `pkgs.` completion. Every chunk first read after nixd started (or
after the second phase began, whichever is earlier) is `warm` in
`site.json`; a guest-side watcher reports nixd's start time from
`/proc/<pid>/stat`. The demo profile starts nixd in the background after the
first paint (below), so without that split nixd's startup and the nixpkgs
evaluation would land in the boot list every visitor downloads on page load:
406 chunks instead of 196. The page downloads the warm list in the
background at lower concurrency (16 at a time) once the guest is running —
the service worker queues it behind the boot phase, so the two never
compete — unless the connection asks to save data or `?nowarm=1` is set.

### Starting the guest's nvim faster

The demo profile, and only it, sets two things that the everyday `neovim` and
`neovim-full` packages do not (their store paths are unchanged):

- `performance.byteCompileLua` (init, plugins, nvim's runtime): the guest has
  no persistent `vim.loader` cache, so every visitor's nvim parsed all of its
  Lua from source.
- `my.languages.nix.startEarly`: 1.5 s after `VimEnter`, the configured nixd
  client starts without attaching a buffer, rooted where `vim.lsp.enable`
  would root a file in the working directory, so the first `.nix` buffer
  reuses it (one nixd process) instead of waiting for nixd's own startup.
  With the nixpkgs setting, nixd evaluates nixpkgs during that start too.

Measured in headless Chromium against a local HTTP/2 server, patched
real-config image, two or three fresh sessions each (origin/main before):

|                                                   | 0 ms added                 | 450 ms added         |
| ------------------------------------------------- | -------------------------- | -------------------- |
| Launch → README                                   | 4.3–4.5 s → 3.7 s          | 4.7–4.8 s → 4.1 s    |
| `:e flake.nix` → nixd attached, 10 s after README | 3.9–4.0 s → 0.94–0.96 s    | 26.6 s → 0.93–0.96 s |
| Ctrl-Space at `pkgs.hel` → `hello` listed         | none (no nixpkgs) → 0.40 s | none → 0.40–0.42 s   |

Echoing a command at the console took up to 0.1 s while nixd starts and
evaluates, against 0.03 s otherwise.

### Cost

Requests to static assets are free and unlimited on the Workers Free plan,
with no storage or egress charge; no Worker code runs because the script
has none and `run_worker_first = false`. Free limits are 20,000 files per
version and 25 MiB per file; the site is ~10^3 files, the largest the 13 MB
`unkernel.wasm`. Do not set `cache_options` (Workers Caching) on the
script: it bills every request, static ones included.

### Repository image

The demo ships the history of the commit being deployed. A flake source has
no `.git`, so `scripts/repo-history.sh` extracts a clean clone from a checkout
and names it in `NVIM_WEB_DEMO_REPO_HISTORY`; the flake reads that variable
(hence `--impure`) and `nix/repo.nix` packs the clone into the `kwrepo` erofs
with a fixed timestamp and UUID, so one commit always gives the same chunks.
Without the variable the site still evaluates but refuses to build.

The tofu jobs do this from their own checkout. A merge outside
`tofu-apply.yml`'s path filter shows up in the demo with the next apply, or
after dispatching that workflow by hand.

### Serving policy

| path                                | `Cache-Control`                       | why                                                  |
| ----------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| `/` and other unhashed entry points | `no-cache`                            | stable name across deploys; revalidate with the ETag |
| `/img/*` (the manifests)            | `no-cache`                            | stable name; revalidate so a new image is picked up  |
| `/chunks/`                          | `public, max-age=31536000, immutable` | file names are content hashes                        |
| `/vendor/`                          | `public, max-age=31536000, immutable` | the path carries the pinned npm versions             |
| `/fonts/`                           | `no-cache`                            | stable file name; revalidated with the ETag          |
| `/design-system/*`                  | `no-cache`                            | shared styles, fonts and renderer have stable names  |

Every response also carries `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp` and
`Cross-Origin-Resource-Policy: same-origin`. Without the first two the page is
not cross-origin isolated: `navigator.keyboard.lock()` and the `shared` keyboard
transport do not work, and `cpus > 1` fails. The rules live in
`nix/headers.txt`; `page/serve.mjs --headers nix/headers.txt` applies the
same file locally.

### Licensing

`unkernel.wasm` is GPL-2.0, and serving it is distribution. The landing page
links the upstream source at the exact pinned version, plus its third-party
notices; `nix/site.nix` fails the build if that link and the pinned version
disagree. The licence files also ship under `vendor/`.
