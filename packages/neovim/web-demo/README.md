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

`site.nix` assembles everything a browser needs into one directory:

```
index.html                   entry point; import map rewritten to vendor/<key>/
main.js                      page logic; reads site.json for the image URLs
site.json                    { "distro": "/img/nvim-<hash>.erofs", "repo": ... }
vendor/<key>/...             unkernel + xterm modules, key derived from the lock file
fonts/*.woff2                JetBrainsMono Nerd Font Mono
img/<role>-<hash>.erofs      content-hashed disk images
```

It is callPackage-able and not wired into `flake.nix` yet:

```nix
packages.nvim-web-demo-site = pkgs.callPackage ./packages/neovim/web-demo/site.nix {
  images = { inherit nvim repo; }; # each a path to an erofs image
};
```

Build it, or check the layout without images:

```sh
nix build --impure --expr 'let f = builtins.getFlake "'"$PWD"'";
  in (import f.inputs.nixpkgs { system = "x86_64-linux"; })
       .callPackage ./packages/neovim/web-demo/site.nix { }'
find result -maxdepth 2
```

`images.nvim` is the distro image and `images.repo` the read-only git-history
disk; either may be omitted, and the page then boots unkernel's base shell.
After `page/package-lock.json` changes, update `npmDepsHash` in `site.nix`:

```sh
nix run nixpkgs#prefetch-npm-deps -- page/package-lock.json
```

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

| path | `Cache-Control` | why |
| --- | --- | --- |
| `/` and other unhashed entry points | `no-cache` | stable name across deploys; revalidate with the ETag |
| `/img/` | `public, max-age=31536000, immutable` | file names carry a content hash |
| `/vendor/` | `public, max-age=31536000, immutable` | the path carries a hash of the npm dependency set |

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
`Content-Range`; a plain `200` is a hard error. nginx serves static files with
byte ranges by default, and the module leaves compression off (NixOS enables
gzip only when a host sets `services.nginx.recommendedGzipSettings`, and this
repository does not). Compression would break the `.erofs` range contract
anyway: do not add `recommendedGzipSettings` to a host serving this route, and
do not add a Cloudflare compression rule for `/img/`.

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

