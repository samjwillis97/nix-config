{
  lib,
  python3,
  stdenvNoCC,
  typescript,
}:

stdenvNoCC.mkDerivation {
  pname = "design-system";
  version = "1.0.0";

  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./components
      ./foundations
      ./.opencode/skills/design-system/SKILL.md
      ./DESIGN.md
      ./package.json
    ];
  };

  buildPhase = ''
    runHook preBuild

    # --module NodeNext selects NodeNext resolution, so imports use .js.
    ${typescript}/bin/tsc \
      --strict \
      --target ES2022 \
      --module NodeNext \
      --declaration \
      components/plate-studio.ts \
      foundations/graphics.ts \
      foundations/halftone.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    # Compiled modules sit beside their sources; drop sources, keep .d.ts.
    find . -name '*.ts' ! -name '*.d.ts' -delete

    mkdir -p "$out"
    cp -R --no-preserve=mode foundations components .opencode DESIGN.md package.json "$out/"

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck

    ${python3.interpreter} ${./tests/package.py} "$out"

    # Compile a strict consumer in an isolated build directory against $out.
    mkdir -p consumer/tests
    cp ${./tests/consumer.ts} consumer/tests/consumer.ts
    cp "$out/package.json" consumer/package.json
    ln -s "$out/foundations" consumer/foundations
    ln -s "$out/components" consumer/components

    ${typescript}/bin/tsc \
      --strict \
      --target ES2022 \
      --module NodeNext \
      --noEmit \
      consumer/tests/consumer.ts

    runHook postInstallCheck
  '';

  meta = {
    description = "Plotter design tokens, fonts, graphics and web components";
    platforms = lib.platforms.unix;
  };
}
