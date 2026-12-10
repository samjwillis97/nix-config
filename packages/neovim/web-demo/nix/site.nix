# The static site for the browser Neovim demo.
#
# Every file the page loads lives in $out: the page itself, the pinned npm
# packages (unpacked from their registry tarballs, so nothing runs npm at
# build time), the Nerd Font as woff2, and the boot images as a content-
# addressed chunk store (see nix/chunk-image.nix): chunks/<sha256> files plus
# an img/<name>.chunks.json manifest per image. There is no .erofs file in
# the output. Cloudflare Workers static assets answer Range requests with
# 200 + the full body, which unkernel's HttpBase rejects, so the page hands
# unkernel the virtual URLs img/nvim.erofs and img/repo.erofs and the service
# worker (page/sw.js, when present) synthesizes the 206 responses from the
# chunk files. site.json names those virtual URLs; _headers (which Workers
# static assets applies to asset responses) freezes the chunk and vendor
# trees immutably and revalidates everything whose name is stable.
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
  # Root image (erofs, label kwroot) to boot: a derivation, a store path, or
  # a plain file path (CI builds the repo image outside Nix). Null builds a
  # site without one, which can only start unkernel's built-in base shell.
  rootfs ? null,
  # Git-history image (erofs, label kwrepo) to attach as the read-only second
  # disk. Null builds a site with no repository; a deployment overrides this
  # with an image built by scripts/build-repo.sh, e.g.
  #   .override { repoImage = builtins.path { path = ./img/repo.erofs; name = "repo.erofs"; }; }
  repoImage ? null,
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

  # Chunk each image in its own derivation (nix/chunk-image.nix): the two
  # images chunk in parallel, and an unchanged image stays cached. Names are
  # the contract names: "nvim" for the root image, "repo" for the repo image.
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

  # Virtual image URLs handed to unkernel (no such files are deployed): the
  # service worker intercepts them. site.json carries "distro" as an alias of
  # "rootfs" until page/main.js reads the contract key alone.
  rootfsVirtualUrl = "img/nvim.erofs";
  repoVirtualUrl = "img/repo.erofs";

  # The service worker is written by its own track; copy it when it exists so
  # this file builds before and after that lands. ${../page/sw.js} would fail
  # evaluation while the file is absent, hence pathExists.
  hasServiceWorker = builtins.pathExists ../page/sw.js;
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
        chunkSize
        nvimChunks
        repoChunks
        ;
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

    # The page. main.js is served as-is; index.html carries the import map that
    # points at the directories above.
    install -m644 ${../page/index.html} $out/index.html
    substituteInPlace $out/index.html --replace-fail "./vendor/" "./vendor/${vendorKey}/"
    install -m644 ${../page/main.js} $out/main.js
    ${lib.optionalString hasServiceWorker "install -m644 ${../page/sw.js} $out/sw.js"}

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

    cat > $out/site.json <<EOF
    {
      "rootfs": $(json_string "$distro_rel"),
      "distro": $(json_string "$distro_rel"),
      "repo": $(json_string "$repo_rel")
    }
    EOF

    # Workers static assets headers. Cross-origin isolation applies to every
    # asset response; Cache-Control is set only on the specific rules below
    # (a header matched by two rules would be joined with a comma). Chunk and
    # vendor names carry their content, so they freeze forever; everything
    # with a stable name revalidates. Note _headers never applies to responses
    # a Worker generates — the service worker sets its own headers on the
    # synthesized 206s, which no _headers rule could match anyway (the .erofs
    # URLs are virtual).
    cat > $out/_headers <<'EOF'
    /*
      Cross-Origin-Opener-Policy: same-origin
      Cross-Origin-Embedder-Policy: require-corp
      Cross-Origin-Resource-Policy: same-origin

    /index.html
      Cache-Control: no-cache

    /main.js
      Cache-Control: no-cache

    /site.json
      Cache-Control: no-cache

    /sw.js
      Cache-Control: no-cache

    /fonts/*
      Cache-Control: no-cache

    /img/*.chunks.json
      Cache-Control: no-cache

    /chunks/*
      Cache-Control: public, max-age=31536000, immutable

    /vendor/*
      Cache-Control: public, max-age=31536000, immutable
    EOF

    # A manifest of what went into the site, useful when debugging a deploy.
    echo "unkernel ${unkernelVersion}" > ${vendorDir}/versions.txt
    echo "xterm ${xtermVersion}" >> ${vendorDir}/versions.txt
    echo "addon-fit ${addonFitVersion}" >> ${vendorDir}/versions.txt
  ''
