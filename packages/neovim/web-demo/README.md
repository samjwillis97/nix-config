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
- **Site** (`nix/site.nix`): the static page as a derivation: the page files,
  the pinned npm packages unpacked from their registry tarballs, the Nerd Font
  as woff2, and the two images split into a content-addressed chunk store
  (`chunks/<sha256>` plus an `img/<name>.chunks.json` manifest per image, via
  `nix/chunk-image.nix`) with a `site.json` manifest the page reads. No
  `.erofs` file is deployed: the page's service worker answers unkernel's
  Range requests for the virtual `img/nvim.erofs` / `img/repo.erofs` URLs
  with synthesized 206 responses assembled from chunks (Cloudflare Workers
  static assets answer Range with 200 + the full body, which unkernel
  rejects). The site also emits `_headers` (immutable chunks/vendor,
  no-cache entry points) for the Cloudflare deployment.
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
./scripts/build-repo.sh    # img/repo.erofs, ~14 MiB, clones the current checkout
```

The repo image's files belong to uid/gid 1000, the visitor: the guest writes
through an overlay, and overlayfs refuses a write when the lower file's owner is
somebody else, so a root-owned image would make every edit of an existing file
fail with EACCES.

`scripts/build-image.sh` is the old imperative version of the derivation. It is
deprecated: it produces the same image content but boots to a root shell, and it
will go once the flake outputs land.

`img/`, `node_modules` and `page/fonts/` are git-ignored. The site build makes
its own font from nixpkgs, so `scripts/build-font.sh` is only needed when
previewing the raw `page/` tree with a local npm install.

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

## 4. The static site

`nix/site.nix` is `callPackage`-able and takes the images as optional
arguments, so the same file builds a complete site or a page-only one:

```sh
# The flake output: the real root image, no repository image (a flake source
# has no git history). Same x86_64 caveat as .#nvim-web-demo-rootfs.
nix build .#nvim-web-demo-site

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
(shared across both images) and `img/nvim.chunks.json` / `img/repo.chunks.json`
manifests (`version`, `name`, `size`, `chunkSize`, whole-image `sha256`, and
the ordered chunk hashes; the last chunk may be short). Chunk size is
262144 bytes — unkernel's `HttpBase` default — so every Range the SDK issues
starts and ends on a chunk boundary. `site.json` names the _virtual_ image
URLs (`{"rootfs": "img/nvim.erofs", "repo": "img/repo.erofs"}`, or null when
an image was not built in); the service worker intercepts those URLs, and no
`.erofs` file exists in the output. `rootfs` may be a store path or a plain
file path, and `repoImage` likewise (CI passes the `build-repo.sh` output):
override with e.g. `.override { repoImage = builtins.path { path =
./img/repo.erofs; name = "repo.erofs"; }; }`. Nothing else in the site
changes when an image is rebuilt, so `_headers` serves `site.json`,
`index.html`, `sw.js` and the manifests with `no-cache`, and everything under
`chunks/` and `vendor/<pinned versions>/` as `immutable`.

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

`serve.mjs` answers HTTP Range requests and, with `--coi`, sends COOP/COEP so
the page is cross-origin isolated (faster `shared` keyboard transport). For a
built (chunked) site the Range answers that matter come from the page's
service worker in the browser, not from the server: `serve.mjs` just serves
the files. Its own Range handling only matters when previewing the raw
`page/` tree against real `.erofs` files in `img/`. With `--no-range` it
answers Range requests with `200` and the full body, mimicking Cloudflare
Workers static assets (see the next subsection), and it applies a
Cloudflare-style `_headers` file at the site root when one is present.

Open `http://localhost:8765/` and click **Launch Neovim**. The page enters
full screen, locks the keyboard, shows the kernel download and boot stages, and
hands over to the guest. The top bar keeps a **Keys** button (the cheatsheet:
`<leader>ff`, `<leader>sf`, `Ctrl-n`, `<leader>gg`, `<leader>dvo`,
`<leader>fh`, `[g` / `]g`) and the boot diagnostics.

### Chunked images and the service worker

The Cloudflare deployment cannot serve the image files directly: Workers
static assets answer Range requests with `200` plus the full body, and
unkernel's HTTP disk layer throws unless every range comes back `206` with an
exact `Content-Range`. The deployed layout is therefore chunked:

| Path | Content |
| ---- | ------- |
| `img/nvim.erofs`, `img/repo.erofs` | *virtual* — never deployed; these are the URLs handed to unkernel |
| `img/<name>.chunks.json` | `{"version":1,"name":…,"size":…,"chunkSize":…,"sha256":…,"chunks":["<hex>",…]}` |
| `chunks/<sha256hex>` | raw chunk bytes, content-addressed and shared across images |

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
`site.json` names the virtual chunked images (`rootfs`/`distro` or `repo`),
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
| `?shell=1`      | append `kwdemo.shell=1` to the kernel command line (the guest's escape hatch to a plain shell) |
| `?mem=<MiB>`    | guest memory, default 2048                                                                     |
| `?worker=0`     | run the kernel on the page thread instead of a Worker                                          |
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
- **`E1568` is gone** in Node as well as in the browser (where xterm.js
  answers the DSR itself, see section 4) for the session and for the shell: `kw-session` and
  `/etc/profile` export `NVIM_NOTTYFAST=1`, which skips the background-colour
  query nvim 0.12 sends before `--cmd` and the user config run (`:help
'ttyfast'`). It also turns `'ttyfast'` off, which is the wrong trade only on a
  fast terminal; the guest is a wasm VM.
- **Hosting.** Nothing is deployed. GitHub Pages cannot send COOP/COEP and
  Cloudflare Pages caps files at 25 MiB, so the target is teeny's nginx; see
  [Hosting](#hosting).
- **Licensing.** `unkernel.wasm` is GPL-2.0; a public deployment needs a source
  page for the pinned unkernel commit.

## Hosting

The demo is a static directory plus two disk images, so hosting needs only a
static file server that answers Range requests with `206` and can send
COOP/COEP. The target is **teeny** (x86_64): nginx on loopback, published by a
Cloudflare Tunnel connector. The route mechanism is
[`nixos-modules/ingress.nix`](../../../nixos-modules/ingress.nix) plus
[`nixos-modules/cloudflared.nix`](../../../nixos-modules/cloudflared.nix), and
the public hostnames/DNS/tunnel ingress are generated by
[`terranix/cloudflare.nix`](../../../terranix/cloudflare.nix) from
`my.ingress.routes`. The tunnel sends every public route to
`http://127.0.0.1:8080` and sets `http_host_header` to the route name, which is
also the nginx virtual host name.

There is no Cloudflare Access application in front of these routes: a route on
teeny with `my.cloudflared.enable` is public once DNS and the ingress rule are
applied.

### The site package

The route serves `.#nvim-web-demo-site` (`nix/site.nix`, section 4). Its
`vendor/<unkernel>-<xterm>-<addon-fit>/` directory is named after the pinned
npm versions, and `index.html`'s import map is rewritten to it at build time,
so a version bump changes every vendored URL and `/vendor/` can be immutable.
The flake output carries the Nix-built root image but no repository image: the
repo image needs the git history, which a flake source does not have, so a
deployment overrides `repoImage` with an image built by
`scripts/build-repo.sh` (or by CI).

### The NixOS module

`nixos-modules/nvim-web-demo.nix` adds `my.nvimWebDemo`. The module scanner
imports it into every NixOS system, but it configures nothing until enabled:

```nix
my.nvimWebDemo = {
  enable = true;
  # package = ...;                  # default: self.packages.<system>.nvim-web-demo-site
  ingress.enable = true;
  # ingress.subdomain = "nvim.williscloud.org";  # default: nvim-web-demo-<host>
};
```

Enabling `ingress.enable` on teeny publishes the demo at
`https://nvim-web-demo-teeny.williscloud.org` (the ingress default is the route
name plus the host name). It is **not enabled in this branch**: enabling it and
merging publishes it on the next deploy, which is the repository owner's call.
Two steps have to happen before the first request works:

1. `nix run .#cloudflare.plan` / `.apply` creates the tunnel ingress rule and
   the proxied CNAME for the new subdomain. Terranix owns those, not NixOS.
2. The host is deployed, which starts nginx serving the route.

Serving policy for the route:

| path                                | `Cache-Control`                       | why                                                  |
| ----------------------------------- | ------------------------------------- | ---------------------------------------------------- |
| `/` and other unhashed entry points | `no-cache`                            | stable name across deploys; revalidate with the ETag |
| `/img/*.chunks.json`                | `no-cache`                            | stable name; revalidate so a new image is picked up  |
| `/chunks/`                          | `public, max-age=31536000, immutable` | file names are content hashes                        |
| `/vendor/`                          | `public, max-age=31536000, immutable` | the path carries the pinned npm versions             |
| `/fonts/`                           | `no-cache` (the `/` policy)           | stable file name; revalidated with the ETag          |

On Cloudflare this table is the `_headers` file `nix/site.nix` emits; a
tunnel/nginx deployment would encode the same policy in its route config.

Every response also carries `Cross-Origin-Opener-Policy: same-origin`,
`Cross-Origin-Embedder-Policy: require-corp` and
`Cross-Origin-Resource-Policy: same-origin`. Without the first two the page is
not cross-origin isolated: `navigator.keyboard.lock()` and the `shared` keyboard
transport do not work, and `cpus > 1` fails. `my.ingress` emits the header set
in every location rather than only at server level, because nginx drops
inherited `add_header` directives as soon as a nested block declares one of its
own.

`my.ingress.routes.<name>.headers` and `.staticLocations` are the generic
options behind that policy; any other static route can use them.

### Range requests and compression

unkernel's HTTP disk layer requires `206 Partial Content` with an exact
`Content-Range`; a plain `200` is a hard error (`HttpBase.open` throws
"server does not support Range requests", and `rangeSize` rejects any range
whose `Content-Range` does not match the request exactly). The chunked site
gets its 206s from the page's service worker, which intercepts the virtual
`/img/*.erofs` URLs and assembles each requested range from `chunks/` files,
so the serving host never sees a Range request for an image at all. (Serving
the raw, unchunked layout, nginx would answer ranges itself; the module
leaves compression off — NixOS enables gzip only when a host sets
`services.nginx.recommendedGzipSettings`, and this repository does not.
Compression would break a `.erofs` range contract anyway: do not add
`recommendedGzipSettings` to a host serving this route, and do not add a
Cloudflare compression rule for `/img/` or `/chunks/`.)

The VM test (`tests/ingress.nix`) covers that contract: it boots nginx with the
module, a fake site and a fake 5 MiB image, then asserts the headers, the cache
policies, the MIME types (`application/wasm`, `text/javascript`,
`font/woff2`, `application/octet-stream` for `.erofs`) and two exact Range
responses.

```sh
nix build -L --impure --expr 'let f = builtins.getFlake "'"$PWD"'";
  in (import f.inputs.nixpkgs { system = "x86_64-linux"; })
       .callPackage ./packages/neovim/web-demo/tests/ingress.nix { }'
```

### Cloudflare specifics

From the Cloudflare docs (checked 2026-12) for a free-plan zone behind a named
tunnel:

- **Cacheable file size on Free is 512 MB** (Pro/Business 512 MB, Enterprise
  5 GB). The distro image is ~160 MiB, so it fits.
- **`.erofs`, `.wasm` and `.mjs` are not in the default cached-extensions
  list** (`js`, `woff2`, `css` are; `html` and `json` are never cached by
  extension). Without a Cache Rule, every visitor pulls the full image from
  teeny through the tunnel. A Cache Rule for `/img/*` with "Eligible for cache"
  moves repeat visits to the edge; that is a dashboard change, not part of this
  module.
- **Range requests survive the proxy.** For a cache miss or a non-cacheable
  response, Cloudflare forwards the client's `Range` to the origin and passes
  the `bytes` `206` through unchanged, and it never compresses a `206`. For a
  cached file Cloudflare serves ranges itself and requires the origin `206` to
  have a matching `Content-Range`, a numeric `Content-Length`, no
  `Content-Encoding` and no `Transfer-Encoding` — exactly what nginx emits.
- **Headers are not stripped**: COOP/COEP/CORP reach the browser, and custom
  headers are stored with a cached response.
- Upload limits (100 MB on Free) do not apply; the demo never uploads.

Unverified: nothing has been requested through the real tunnel or a free-plan
zone yet, so the cache-status details above come from the documentation rather
than from measurement. `cloudflared` itself adds no Range handling — it proxies
`Range` and `206` like any other header/status pair.

### Licensing

`unkernel.wasm` is GPL-2.0. Before the URL is advertised, ship the pinned
source (the `unkernel` version in `page/package.json`,
`0.3.0-261208-e33fa0c`) — for example a page linking the upstream commit.
