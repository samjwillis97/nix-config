{
  lib,
  stdenvNoCC,
  importNpmLock,
  nodejs_24,
  design-system,
}:

let
  modules = importNpmLock.buildNodeModules {
    npmRoot = ./.;
    nodejs = nodejs_24;
  };
in
stdenvNoCC.mkDerivation {
  pname = "travel-planner";
  version = "0.1.0";
  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./index.html
      ./offline.mjs
      ./package.json
      ./public
      ./relay
      ./server
      ./src
      ./test
      ./tsconfig.json
      ./worker.js
    ];
  };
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
    node --test test/*.test.ts
    test -s dist/sw.js
    test -s dist/world.svg
  '';
  installPhase = ''
    cp -r dist "$out"
    cp ${design-system}/foundations/fonts/*-LICENSE.txt "$out/"
  '';

  passthru.relayWorker = stdenvNoCC.mkDerivation {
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
}
