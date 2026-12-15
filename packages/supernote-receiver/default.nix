{
  lib,
  stdenvNoCC,
  bun,
  makeWrapper,
  runCommand,
}:

# Supernote bridge OpenCode receiver.
#
# The receiver is TypeScript executed directly by Bun, so the package ships the
# source tree unchanged instead of compiling it. The wrapper names the binary
# the NixOS module runs and pins the Bun interpreter that runs it.
let
  # The runtime source needs only src/: main.ts imports the shared core by a
  # path inside this directory.
  sourceTree = lib.fileset.toSource {
    root = ./.;
    fileset = ./src;
  };

  # The Amp plugin imports the shared core by a repository-relative path
  # (`../../packages/supernote-receiver/src/core/index.ts`), so the test source
  # must keep packages/supernote-receiver/src and .amp/plugins in their
  # original layout.
  testTree = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ./src
      ../../.amp/plugins
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "supernote-receiver";
  version = "0.1.0";

  src = sourceTree;

  nativeBuildInputs = [ makeWrapper ];

  # There is no build step: Bun executes the TypeScript at runtime.
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    install -d "$out/share/supernote-receiver"
    cp -R src "$out/share/supernote-receiver/src"
    makeWrapper ${lib.getExe bun} "$out/bin/supernote-opencode-receiver" \
      --add-flags "$out/share/supernote-receiver/src/opencode/main.ts"

    runHook postInstall
  '';

  # Both test suites import the shared core. The Amp plugin suite imports it
  # through its repository-relative path, which only resolves when the test
  # tree preserves that layout.
  passthru.tests.unit =
    runCommand "supernote-receiver-unit-tests"
      {
        nativeBuildInputs = [ bun ];
      }
      ''
        export HOME="$TMPDIR/home"
        export BUN_INSTALL="$TMPDIR/bun-install"
        export XDG_CACHE_HOME="$TMPDIR/cache"
        export NO_COLOR=1
        mkdir -p "$HOME" "$BUN_INSTALL" "$XDG_CACHE_HOME"

        cd ${testTree}/packages/supernote-receiver
        bun test

        cd ${testTree}/.amp/plugins
        bun test

        touch "$out"
      '';

  meta = {
    description = "Supernote bridge OpenCode webhook receiver";
    mainProgram = "supernote-opencode-receiver";
    platforms = lib.platforms.unix;
  };
}
