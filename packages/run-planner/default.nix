{
  lib,
  stdenvNoCC,
  runCommand,
  oxfmt,
  oxlint,
  nodejs_22,
  design-system,
}:

let
  # The site has no build step: the browser loads the HTML, the local
  # stylesheets, the native ES modules from src and the vendored design-system
  # foundation assets assembled during install.
  siteFiles = [
    ./index.html
    ./style.css
    ./src
  ];

  # The checks additionally read the lint configuration and the tests, which
  # the installed package never ships.
  checkFiles = siteFiles ++ [
    ./test
    ./README.md
    ./.oxlintrc.json
    ./.oxfmtrc.json
  ];

  packageSource = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions siteFiles;
  };

  checkSource = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions checkFiles;
  };
in
stdenvNoCC.mkDerivation {
  pname = "run-planner";
  version = "1.0.0";

  src = packageSource;

  # The package is a static tree; the install phase copies the site files out.
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p $out
    cp -R index.html style.css src $out/

    # Vendor only the runtime design-system foundation files the page loads:
    # the stylesheet graph, Plotter fonts, icon sheet and drawing modules.
    # Declarations, components and kit documentation stay out.
    foundations=$out/vendor/design-system/foundations
    mkdir -p "$foundations"
    cp ${design-system}/foundations/{base,typography,colours,geometry,motion,roles,controls}.css \
      ${design-system}/foundations/{graphics,halftone}.js \
      ${design-system}/foundations/industrial.svg \
      "$foundations/"
    cp -R ${design-system}/foundations/fonts "$foundations/"

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck

    # Every local asset referenced from the page must exist in the installed
    # tree. Fragments (the icon sprite symbol) are not filesystem paths.
    for ref in $(grep -oE '(href|src)="\./[^"]+"' "$out/index.html" | cut -d'"' -f2); do
      path=$out/''${ref#./}
      path=''${path%%#*}
      if [ ! -f "$path" ]; then
        echo "missing local asset: $ref" >&2
        exit 1
      fi
    done

    foundations=$out/vendor/design-system/foundations
    if find "$foundations" -name '*.d.ts' | grep -q .; then
      echo "unexpected TypeScript declarations in vendored design system" >&2
      exit 1
    fi

    runHook postInstallCheck
  '';

  passthru.tests = {
    # Copies the source into a writable build directory, then fails if oxfmt
    # would rewrite a file or oxlint reports a violation.
    lint =
      runCommand "run-planner-lint"
        {
          nativeBuildInputs = [
            oxfmt
            oxlint
          ];
        }
        ''
          cp -R ${checkSource}/. .
          chmod -R u+w .

          oxfmt --check .
          oxlint .

          touch $out
        '';

    # Runs the node:test suite from the package directory, so the tests import
    # the same module paths that the browser uses.
    unit =
      runCommand "run-planner-unit"
        {
          nativeBuildInputs = [ nodejs_22 ];
        }
        ''
          cp -R ${checkSource}/. .
          chmod -R u+w .

          node --test test/*.test.js

          touch $out
        '';
  };

  meta = {
    description = "Single-page Leaflet run route planner served as Cloudflare Workers static assets";
    platforms = lib.platforms.unix;
  };
}
