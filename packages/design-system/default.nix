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
      (lib.fileset.fileFilter (
        file:
        builtins.any file.hasExt [
          "html"
          "css"
          "js"
        ]
      ) ./.)
      ./foundations
      ./.opencode/skills/design-system/SKILL.md
      ./DESIGN.md
      ./KIT.md
      ./build-kit.py
      ./tests/package.py
    ];
  };

  outputs = [
    "out"
    "manual"
  ];
  nativeBuildInputs = [ python3 ];

  buildPhase = ''
    runHook preBuild
    python3 build-kit.py
    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    # The downloadable kit is the single manifest for the dependency.
    python3 -m zipfile -e design-system-kit.zip "$out"

    # Keep the manual's relative URLs intact, including the hidden skill link.
    mkdir -p "$manual"
    cp -R *.html *.css *.js components experiments foundations .opencode \
      DESIGN.md design-system-kit.zip "$manual/"

    runHook postInstall
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    python3 tests/package.py "$out" "$manual"
    runHook postInstallCheck
  '';

  meta = {
    description = "Plotter design tokens, web components and interactive design manual";
    platforms = lib.platforms.unix;
  };
}
