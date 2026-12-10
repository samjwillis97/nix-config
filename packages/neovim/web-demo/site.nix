{
  lib,
  stdenv,
  buildNpmPackage,
  nerd-fonts,
  woff2,
  writeText,
  # Role -> erofs image. `nvim` is the distro image the kernel boots, `repo` is
  # the read-only second disk holding the git history. Scripts that build them
  # live in ./scripts; either can be omitted while the images are still being
  # produced, in which case the page falls back to unkernel's base shell.
  images ? { },
  ...
}:
let
  # `nix run nixpkgs#prefetch-npm-deps -- page/package-lock.json`
  npmDepsHash = "sha256-RBl2O+je9GfakR+p6eLJVYhC3RZPCqYX127BAo7LsSA=";

  # The page is plain ESM resolved through an import map, so the npm packages
  # are served verbatim instead of being bundled.
  pageSrc = lib.fileset.toSource {
    root = ./page;
    fileset = lib.fileset.unions [
      ./page/index.html
      ./page/main.js
      ./page/package.json
      ./page/package-lock.json
    ];
  };

  # Bump when the vendored file list changes without a dependency change.
  vendorRevision = "1";

  # The immutable /vendor/<key>/ prefix has to change whenever the bytes below
  # it can change. The npm lock file plus the vendored file list is the whole
  # input.
  vendorKey = builtins.substring 0 12 (
    builtins.hashString "sha256" ''
      ${npmDepsHash}
      ${vendorRevision}
      ${builtins.readFile ./page/package-lock.json}
    ''
  );

  # Nerd Font, compressed once here rather than in the browser. woff2_compress
  # names its output after the input file.
  fontName = "JetBrainsMonoNerdFontMono-Regular";
  font = stdenv.mkDerivation {
    name = "${fontName}.woff2";

    nativeBuildInputs = [ woff2 ];
    dontUnpack = true;

    buildPhase = ''
      runHook preBuild
      cp ${nerd-fonts.jetbrains-mono}/share/fonts/truetype/NerdFonts/JetBrainsMono/${fontName}.ttf ./${fontName}.ttf
      chmod u+w ./${fontName}.ttf
      woff2_compress ./${fontName}.ttf
      runHook postBuild
    '';

    installPhase = ''
      runHook preInstall
      install -Dm644 ${fontName}.woff2 $out/share/fonts/${fontName}.woff2
      runHook postInstall
    '';
  };

  imageRoles = lib.filterAttrs (role: image: image != null) {
    nvim = images.nvim or null;
    repo = images.repo or null;
  };

  # Content-hashed file name, so a rebuild that changes an image produces a new
  # URL and the immutable cache rule stays honest.
  imageFileName =
    role: image: "img/${role}-${builtins.substring 0 12 (builtins.hashFile "sha256" image)}.erofs";

  imageUrls = lib.mapAttrs (role: image: "/${imageFileName role image}") imageRoles;

  # Consumed by main.js when the page is opened without ?distro=/?repo=.
  siteJson = writeText "site.json" (
    builtins.toJSON {
      distro = imageUrls.nvim or "";
      repo = imageUrls.repo or "";
    }
  );

  # One `install` per image: each lands under its own content-hashed name.
  installImages = lib.concatStrings (
    lib.mapAttrsToList (role: image: ''
      install -Dm644 ${image} "$out/${imageFileName role image}"
    '') imageRoles
  );
in
buildNpmPackage {
  pname = "nvim-web-demo-site";
  version = "0.1.0";

  src = pageSrc;
  inherit npmDepsHash;

  # Dependencies only: nothing in page/ is compiled.
  dontNpmBuild = true;

  installPhase = ''
    runHook preInstall

    # Vendor tree: the whole unkernel dist, because web.mjs resolves its wasm
    # blobs through `new URL("./...", import.meta.url)`, plus the two xterm
    # entry points the import map and the stylesheet link name.
    vendor="$out/vendor/${vendorKey}"
    mkdir -p "$vendor/unkernel" "$vendor/@xterm/xterm/lib" "$vendor/@xterm/xterm/css" \
      "$vendor/@xterm/addon-fit/lib"
    cp -r node_modules/unkernel/dist "$vendor/unkernel/"
    cp node_modules/@xterm/xterm/lib/xterm.mjs "$vendor/@xterm/xterm/lib/"
    cp node_modules/@xterm/xterm/css/xterm.css "$vendor/@xterm/xterm/css/"
    cp node_modules/@xterm/addon-fit/lib/addon-fit.mjs "$vendor/@xterm/addon-fit/lib/"

    # Source maps are debugging aids the demo never loads.
    find "$vendor" -name '*.map' -delete

    # Entry points, with the import map and the stylesheet link pointing at
    # this deploy's vendor tree.
    install -Dm644 index.html "$out/index.html"
    install -Dm644 main.js "$out/main.js"
    substituteInPlace "$out/index.html" --replace-fail "/node_modules/" "/vendor/${vendorKey}/"

    install -Dm644 ${font}/share/fonts/${fontName}.woff2 "$out/fonts/${fontName}.woff2"

    ${installImages}
    install -Dm644 ${siteJson} "$out/site.json"

    runHook postInstall
  '';
}
