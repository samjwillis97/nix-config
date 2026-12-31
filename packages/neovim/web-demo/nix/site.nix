# The static site for the browser Neovim demo.
#
# Every file the page loads lives in $out: the page itself, the pinned npm
# packages (unpacked from their registry tarballs, so nothing runs npm at
# build time), the Nerd Font as woff2, and the boot images as a content-
# addressed chunk store (see nix/chunk-image.nix): chunks/<sha256> files plus
# an img/<name>.chunks.json manifest per image. There is no .erofs file in
# the output. Cloudflare Workers static assets answer Range requests with
# 200 + the full body, which unkernel's HttpBase rejects, so the page hands
# unkernel the virtual URLs img/nvim.erofs, img/repo.erofs and img/pkgs.erofs
# and the service worker (page/sw.js) synthesizes the 206 responses from the
# chunk files. site.json names those virtual URLs.
#
# The response headers live in nix/headers.txt (Cloudflare `_headers`
# syntax) and are exposed as passthru.headers rather than written into $out:
# the OpenTofu cloudflare provider uploads every file in the assets directory
# as a plain asset and only applies headers passed as the
# assets.config.headers string (terranix/cloudflare.nix does that). Local
# previews pass the same file to page/serve.mjs with --headers.
#
# There is no bundler: the page is an ES module whose bare imports resolve
# through the import map in index.html, and each vendored directory holds
# exactly the files that map can reach, plus the package's licence.
{
  lib,
  runCommand,
  fetchurl,
  nerd-fonts,
  woff2,
  python3,
  writeText,
  nodejs,
  design-system,
  # Root image (erofs, label kwroot) to boot: a derivation, a store path, or
  # a plain file path (CI builds the repo image outside Nix). Null builds a
  # site without one, which can only start unkernel's built-in base shell.
  rootfs ? null,
  # Git-history image (erofs, label kwrepo) to attach as the read-only second
  # disk. Null builds a site with no repository. The flake passes the
  # nix/repo.nix image; a local preview can pass one from scripts/build-repo.sh:
  #   .override { repoImage = builtins.path { path = ./img/repo.erofs; name = "repo.erofs"; }; }
  repoImage ? null,
  # Nixpkgs source image (erofs, label kwpkgs) to attach as the read-only
  # third disk, so the guest's nixd can complete and hover packages. Null
  # builds a site whose nixd stays diagnostics-only. The flake passes the
  # nix/pkgs.nix image. The boot trace attaches it too, so the nixpkgs
  # evaluation's chunks land in the warm list.
  pkgsImage ? null,
  # Chunk size for the image store; see nix/chunk-image.nix. Equal to
  # unkernel's HttpBase default so SDK ranges land on chunk boundaries.
  chunkSize ? 262144,
}:

let
  # Pinned versions. unkernel moves about a release a day and renames things
  # between 0.x releases, so it stays exact; xterm.js and the addon are
  # independent of it.
  unkernelVersion = "0.3.0-261208-e33fa0c";
  xtermVersion = "6.0.0";
  addonFitVersion = "0.11.0";

  # Source of the pinned unkernel.wasm, which index.html has to link.
  unkernelSourceUrl = "https://github.com/pithings/unkernel/tree/v${unkernelVersion}";

  # These hashes are the `dist.integrity` values npm publishes, which are SRI
  # digests (`npm view <pkg>@<version> dist.integrity`).
  unkernelSrc = fetchurl {
    url = "https://registry.npmjs.org/unkernel/-/unkernel-${unkernelVersion}.tgz";
    hash = "sha512-6+to7Y3fOcTYrIeR5dzPgK3lRAcPTcl1NeNhL39yTIuWvCXGcv9DSfIYG0dAMlgvGYcsYO5afTVQcGSrYNs0CQ==";
  };
  xtermSrc = fetchurl {
    url = "https://registry.npmjs.org/@xterm/xterm/-/xterm-${xtermVersion}.tgz";
    hash = "sha512-TQwDdQGtwwDt+2cgKDLn0IRaSxYu1tSUjgKarSDkUM0ZNiSRXFpjxEsvc/Zgc5kq5omJ+V0a8/kIM2WD3sMOYg==";
  };
  addonFitSrc = fetchurl {
    url = "https://registry.npmjs.org/@xterm/addon-fit/-/addon-fit-${addonFitVersion}.tgz";
    hash = "sha512-jYcgT6xtVYhnhgxh3QgYDnnNMYTcf8ElbxxFzX0IZo+vabQqSPAjC3c1wJrKB5E19VwQei89QCiZZP86DCPF7g==";
  };

  # The terminal font: the single Regular face of JetBrainsMono Nerd Font Mono.
  # The Mono variant keeps every glyph one cell wide, which is what a terminal
  # needs. Its family name must match FONT_FAMILY in page/main.js.
  fontName = "JetBrainsMonoNerdFontMono-Regular";
  fontDir = "${nerd-fonts.jetbrains-mono}/share/fonts/truetype/NerdFonts/JetBrainsMono";

  # The vendored modules live under a directory named after the pinned
  # versions, so a bump changes every vendored URL and a host can serve
  # vendor/ with an immutable cache policy. index.html's import map and
  # stylesheet link are rewritten to it below.
  vendorKey = "unkernel-${unkernelVersion}_xterm-${xtermVersion}_addon-fit-${addonFitVersion}";
  vendorDir = "$out/vendor/${vendorKey}";

  # Chunk each image in its own derivation (nix/chunk-image.nix): the images
  # chunk in parallel, and an unchanged image stays cached. Names are the
  # contract names: "nvim" for the root image, "repo" for the repo image and
  # "pkgs" for the nixpkgs source image.
  chunkImage = import ./chunk-image.nix {
    inherit
      lib
      runCommand
      writeText
      python3
      ;
  };
  nvimChunks =
    if rootfs == null then
      null
    else
      chunkImage {
        name = "nvim";
        src = rootfs;
        inherit chunkSize;
      };
  repoChunks =
    if repoImage == null then
      null
    else
      chunkImage {
        name = "repo";
        src = repoImage;
        inherit chunkSize;
      };
  pkgsChunks =
    if pkgsImage == null then
      null
    else
      chunkImage {
        name = "pkgs";
        src = pkgsImage;
        inherit chunkSize;
      };

  # The chunks a boot reads, and the extra chunks opening a first .nix file
  # reads, for the page to download up front (boot immediately, warm in the
  # background once the guest runs). Only a site with both images boots to
  # nvim, so any other one has nothing to record.
  bootTrace =
    if rootfs == null || repoImage == null then
      null
    else
      import ./boot-trace.nix { inherit runCommand nodejs; } {
        inherit
          unkernelSrc
          rootfs
          repoImage
          chunkSize
          pkgsImage
          ;
      };

  # Virtual image URLs handed to unkernel (no such files are deployed): the
  # service worker intercepts them.
  rootfsVirtualUrl = "img/nvim.erofs";
  repoVirtualUrl = "img/repo.erofs";
  pkgsVirtualUrl = "img/pkgs.erofs";

  # Response headers for the deployment, in Cloudflare `_headers` syntax.
  # Cross-origin isolation applies to every asset response; Cache-Control is
  # set only on specific rules (a header matched by two rules would be joined
  # with a comma). Chunk and vendor names carry their content, so they freeze
  # forever; everything with a stable name revalidates. The rules never apply
  # to the service worker's synthesized 206s, which set their own headers.
  headersFile = ./headers.txt;
in
runCommand "nvim-web-demo-site"
  {
    nativeBuildInputs = [ woff2 ];

    # The images the site was built against, for callers that want to reuse
    # them (a deploy step can read the virtual names back out of site.json,
    # and the chunk derivations back out of here).
    passthru = {
      inherit
        rootfs
        repoImage
        pkgsImage
        chunkSize
        nvimChunks
        repoChunks
        pkgsChunks
        bootTrace
        headersFile
        ;
      headers = builtins.readFile headersFile;
    };
  }
  ''
    # Unpack the npm tarballs; each one has a single `package/` root. Only the
    # files the page can reach are installed below.
    mkdir -p unpack
    tar -xzf ${unkernelSrc} --strip-components=1 -C unpack --one-top-level=unkernel
    tar -xzf ${xtermSrc} --strip-components=1 -C unpack --one-top-level=xterm
    tar -xzf ${addonFitSrc} --strip-components=1 -C unpack --one-top-level=addon-fit

    # unkernel: the web entry, the chunk it imports at load, and the kernel
    # bundle it resolves next to itself (new URL("./unkernel.wasm")). The other
    # dist files are only touched by features this page does not use: virgl.*
    # and kwvk-naga.wasm for guest GL/Vulkan, _chunks/client.mjs for Tailscale,
    # node.mjs and cli.mjs for the Node entry. Leaving them out keeps the site
    # at ~15 MB instead of ~18 MB, and the wasm is the only large file either
    # way.
    install -d ${vendorDir}/unkernel/_chunks
    install -m644 unpack/unkernel/dist/web.mjs ${vendorDir}/unkernel/web.mjs
    install -m644 unpack/unkernel/dist/_chunks/core.mjs ${vendorDir}/unkernel/_chunks/core.mjs
    install -m644 unpack/unkernel/dist/unkernel.wasm ${vendorDir}/unkernel/unkernel.wasm

    # unkernel is GPL-2.0 (the wasm) and MIT (the SDK); its licence files ship
    # with the site because serving the wasm is distribution.
    install -m644 unpack/unkernel/LICENSE unpack/unkernel/LICENSE-MIT \
      unpack/unkernel/THIRD-PARTY.md ${vendorDir}/unkernel/

    # xterm.js: the ESM build, its stylesheet and the licence.
    install -d ${vendorDir}/xterm
    install -m644 unpack/xterm/lib/xterm.mjs unpack/xterm/css/xterm.css \
      unpack/xterm/LICENSE ${vendorDir}/xterm/

    # The one addon the page loads.
    install -d ${vendorDir}/addon-fit
    install -m644 unpack/addon-fit/lib/addon-fit.mjs unpack/addon-fit/LICENSE \
      ${vendorDir}/addon-fit/

    # The font: nixpkgs carries the TTF, browsers want woff2.
    install -d $out/fonts
    cp ${fontDir}/${fontName}.ttf .
    ${woff2}/bin/woff2_compress ${fontName}.ttf >/dev/null
    install -m644 ${fontName}.woff2 $out/fonts/

    # Keep the unversioned foundations outside the immutable npm vendor path.
    install -d $out/design-system
    cp ${design-system}/foundations/{base,typography,colours,geometry,motion,roles,controls}.css \
      ${design-system}/foundations/halftone.js $out/design-system/
    cp -R ${design-system}/foundations/fonts $out/design-system/

    # The page. main.js is served as-is; index.html carries the import map that
    # points at the directories above.
    install -m644 ${../page/index.html} $out/index.html
    substituteInPlace $out/index.html --replace-fail "./vendor/" "./vendor/${vendorKey}/"

    # Firefox ignores import maps after the first module, leaving Launch disabled.
    if ! grep -m1 -E 'type="(importmap|module)"' "$out/index.html" | grep -qF 'type="importmap"'; then
      echo "index.html must declare its import map before any module" >&2
      exit 1
    fi

    # The page offers the GPL source of exactly the kernel it ships; a version
    # bump that forgets the link must not build.
    if ! grep -qF "${unkernelSourceUrl}" $out/index.html; then
      echo "index.html does not link ${unkernelSourceUrl}" >&2
      exit 1
    fi

    install -m644 ${../page/main.js} $out/main.js
    install -m644 ${../page/keycap.js} $out/keycap.js
    install -m644 ${../page/style.css} $out/style.css
    install -m644 ${../page/sw.js} $out/sw.js

    # The image chunk store: one shared chunks/ tree (identical chunk files
    # from the two derivations overwrite with identical bytes) and one
    # manifest per image under img/. No .erofs file is deployed; the service
    # worker synthesizes Range responses for the virtual URLs in site.json.
    # Plain cp -r (not -a): -a would copy the store directory's read-only
    # mode onto $out/chunks and refuse every subsequent file.
    install -d $out/chunks $out/img
    ${lib.optionalString (nvimChunks != null) ''
      cp -r ${nvimChunks}/chunks/. $out/chunks/
      install -m644 ${nvimChunks}/img/nvim.chunks.json $out/img/nvim.chunks.json
    ''}
    ${lib.optionalString (repoChunks != null) ''
      cp -r ${repoChunks}/chunks/. $out/chunks/
      install -m644 ${repoChunks}/img/repo.chunks.json $out/img/repo.chunks.json
    ''}
    ${lib.optionalString (pkgsChunks != null) ''
      cp -r ${pkgsChunks}/chunks/. $out/chunks/
      install -m644 ${pkgsChunks}/img/pkgs.chunks.json $out/img/pkgs.chunks.json
    ''}

    # Quotes a value for JSON, or writes null for the empty string.
    json_string() {
      if [ -z "$1" ]; then
        printf null
        return
      fi
      printf '"%s"' "$1"
    }

    # What the page reads to find its images: the virtual URLs the service
    # worker intercepts, or null when that image was not built in. site.json
    # is the only file whose name is stable across image rebuilds, so a host
    # can send it no-cache and everything it names immutable.
    distro_rel=""
    ${lib.optionalString (nvimChunks != null) "distro_rel=${rootfsVirtualUrl}"}

    repo_rel=""
    ${lib.optionalString (repoChunks != null) "repo_rel=${repoVirtualUrl}"}

    pkgs_rel=""
    ${lib.optionalString (pkgsChunks != null) "pkgs_rel=${pkgsVirtualUrl}"}

    # The chunks to download ahead of the guest's reads (nix/boot-trace.nix):
    # the boot list up front, then the warm list (a first .nix file's extra
    # chunks, disjoint from boot) in the background once the guest runs.
    boot_chunks="[]"
    warm_chunks="[]"
    ${lib.optionalString (bootTrace != null) ''
      boot_chunks=$(cat ${bootTrace}/boot.json)
      warm_chunks=$(cat ${bootTrace}/warm.json)
    ''}

    cat > $out/site.json <<EOF
    {
      "rootfs": $(json_string "$distro_rel"),
      "repo": $(json_string "$repo_rel"),
      "pkgs": $(json_string "$pkgs_rel"),
      "boot": $boot_chunks,
      "warm": $warm_chunks
    }
    EOF

    # A manifest of what went into the site, useful when debugging a deploy.
    echo "unkernel ${unkernelVersion}" > ${vendorDir}/versions.txt
    echo "xterm ${xtermVersion}" >> ${vendorDir}/versions.txt
    echo "addon-fit ${addonFitVersion}" >> ${vendorDir}/versions.txt
  ''
