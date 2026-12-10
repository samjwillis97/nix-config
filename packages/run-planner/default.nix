{
  lib,
  stdenvNoCC,
  runCommand,
  oxfmt,
  oxlint,
  nodejs_22,
}:

let
  # The site is served as three artefacts and has no build step: the browser
  # loads the HTML, the stylesheet, and the native ES modules from src.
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

    runHook postInstall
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
