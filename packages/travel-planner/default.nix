{
  lib,
  stdenvNoCC,
  runCommand,
  importNpmLock,
  nodejs_24,
  oxfmt,
  oxlint,
  design-system,
}:

let
  modules = importNpmLock.buildNodeModules {
    npmRoot = ./.;
    nodejs = nodejs_24;
  };

  buildSource = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./e2e
      ./index.html
      ./offline.mjs
      ./package.json
      ./public
      ./relay
      ./server
      ./src
      ./test
      ./tsconfig.json
      ./tsconfig.server.json
      ./worker.js
    ];
  };

  checkSource = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./.oxfmtrc.json
      ./.oxlintrc.json
      ./e2e
      ./index.html
      ./knip.json
      ./offline.mjs
      ./package.json
      ./public
      ./relay
      ./server
      ./src
      ./test
      ./tsconfig.check.json
      ./tsconfig.json
      ./tsconfig.server.json
      ./worker.js
    ];
  };

  mcpSource = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./package.json
      ./server
      ./src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "travel-planner";
  version = "0.1.0";
  src = buildSource;
  nativeBuildInputs = [ nodejs_24 ];
  buildPhase = ''
    runHook preBuild
    ln -s ${modules}/node_modules node_modules
    ln -s ${design-system} ../design-system
    npm run build
    runHook postBuild
  '';
  doCheck = true;
  checkPhase = ''
    ./node_modules/.bin/tsc -p tsconfig.server.json --noEmit
    node --test test/*.test.ts
    test -s dist/sw.js
    test -s dist/world.svg
  '';
  installPhase = ''
    cp -r dist "$out"
    cp ${design-system}/foundations/fonts/*-LICENSE.txt "$out/"
  '';

  passthru = {
    relayWorker = stdenvNoCC.mkDerivation {
      pname = "waybook-relay-worker";
      version = "0.1.0";

      # Bundle only the relay entrypoint and its shared protocol module; the
      # relative import from relay/index.ts to src/syncProtocol.ts must stay.
      src = lib.fileset.toSource {
        root = ./.;
        fileset = lib.fileset.unions [
          ./relay
          ./src/syncProtocol.ts
        ];
      };

      nativeBuildInputs = [ nodejs_24 ];

      dontBuild = true;
      dontFixup = true;

      installPhase = ''
        runHook preInstall
        mkdir -p "$out"
        ${modules}/node_modules/.bin/esbuild relay/worker.ts \
          --bundle \
          --format=esm \
          --platform=neutral \
          --target=es2022 \
          --outfile="$out/index.js"
        runHook postInstall
      '';
    };

    # Self-contained stdio MCP server wrapper with nodejs_24 baked in so
    # `nix run .#waybook-mcp` works from any working directory.
    mcp = stdenvNoCC.mkDerivation {
      pname = "waybook-mcp";
      version = "0.1.0";
      src = mcpSource;
      dontBuild = true;
      dontFixup = true;

      installPhase = ''
        runHook preInstall
        mkdir -p "$out/bin" "$out/share/waybook-mcp"
        cp -R package.json server src "$out/share/waybook-mcp/"
        ln -s ${modules}/node_modules "$out/share/waybook-mcp/node_modules"
        cat > "$out/bin/waybook-mcp" <<EOF
        #!/bin/sh
        exec ${nodejs_24}/bin/node "$out/share/waybook-mcp/server/mcp.ts" "\$@"
        EOF
        chmod +x "$out/bin/waybook-mcp"
        runHook postInstall
      '';

      meta = {
        description = "Waybook local stdio MCP server (Node 24 wrapper)";
        mainProgram = "waybook-mcp";
        platforms = lib.platforms.unix;
      };
    };

    # Ready-to-wire checks for Wave 2 once existing files are formatted and
    # baseline oxlint/knip/test-tsconfig issues are cleaned up.
    tests = {
      lint =
        runCommand "travel-planner-lint"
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

      knip =
        runCommand "travel-planner-knip"
          {
            nativeBuildInputs = [ nodejs_24 ];
          }
          ''
            cp -R ${checkSource}/. .
            chmod -R u+w .
            ln -s ${modules}/node_modules node_modules
            ./node_modules/.bin/knip
            touch $out
          '';

      typecheckAll =
        runCommand "travel-planner-typecheck-all"
          {
            nativeBuildInputs = [ nodejs_24 ];
          }
          ''
            cp -R ${checkSource}/. .
            chmod -R u+w .
            ln -s ${modules}/node_modules node_modules
            ./node_modules/.bin/tsc -p tsconfig.check.json --noEmit
            touch $out
          '';
    };
  };
}
