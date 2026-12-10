# The static site for the browser Neovim demo.
#
# Every file the page loads lives in $out: the page itself, the pinned npm
# packages (unpacked from their registry tarballs, so nothing runs npm at build
# time), the Nerd Font as woff2, and the boot images under content-hashed names
# so a static host can serve them with an immutable cache policy. There is no
# bundler either: the page is an ES module whose bare imports resolve through
# the import map in index.html, and each vendored directory holds exactly the
# files that map can reach, plus the package's licence.
{
  lib,
  runCommand,
  fetchurl,
  nerd-fonts,
  woff2,
  # Root image (erofs, label kwroot) to boot. Null builds a site without one,
  # which can only start unkernel's built-in base shell.
  rootfs ? null,
  # Git-history image (erofs, label kwrepo) to attach as the read-only second
  # disk. Null builds a site with no repository.
  repoImage ? null,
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

  # Path of an optional image, or the empty string when it was not given.
  imagePath = image: if image == null then "" else "${image}";
in
runCommand "nvim-web-demo-site"
  {
    nativeBuildInputs = [ woff2 ];

    # The images the site was built against, for callers that want to reuse
    # them (a deploy step can read the hashed names back out of site.json).
    passthru = {
      inherit rootfs repoImage;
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

    # Optional boot images, copied under a content-hashed name. Returns the
    # relative path it installed, which goes into site.json.
    install -d $out/img
    add_image() {
      src=$1
      stem=$2
      hash=$(sha256sum "$src" | cut -c1-16)
      name=$stem-$hash.erofs
      install -m644 "$src" "$out/img/$name"
      printf 'img/%s' "$name"
    }

    # Quotes a value for JSON, or writes null for the empty string.
    json_string() {
      if [ -z "$1" ]; then
        printf null
        return
      fi
      printf '"%s"' "$1"
    }

    rootfs_path=${lib.escapeShellArg (imagePath rootfs)}
    repo_path=${lib.escapeShellArg (imagePath repoImage)}

    distro_rel=""
    if [ -n "$rootfs_path" ]; then
      distro_rel=$(add_image "$rootfs_path" nvim)
    fi

    repo_rel=""
    if [ -n "$repo_path" ]; then
      repo_rel=$(add_image "$repo_path" repo)
    fi

    # What the page reads to find its images: page-relative paths, or null when
    # that image was not built in. site.json is the only file whose name is
    # stable across image rebuilds, so a host can send it no-cache and
    # everything it names immutable.
    cat > $out/site.json <<EOF
    {
      "distro": $(json_string "$distro_rel"),
      "repo": $(json_string "$repo_rel")
    }
    EOF

    # A manifest of what went into the site, useful when debugging a deploy.
    echo "unkernel ${unkernelVersion}" > ${vendorDir}/versions.txt
    echo "xterm ${xtermVersion}" >> ${vendorDir}/versions.txt
    echo "addon-fit ${addonFitVersion}" >> ${vendorDir}/versions.txt
  ''
