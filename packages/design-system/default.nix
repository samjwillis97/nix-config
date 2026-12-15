{
  lib,
  python3,
  stdenvNoCC,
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
    ];
  };

  dontBuild = true;

  installPhase = ''
    runHook preInstall

    cp -R "$src" "$out"

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    ${python3.interpreter} ${./tests/package.py} "$out"
    runHook postInstallCheck
  '';

  meta = {
    description = "Plotter design tokens, fonts, graphics and web components";
    platforms = lib.platforms.unix;
  };
}
