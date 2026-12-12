# Container image for Open Private Cloud for Supernote, built from the release
# and dependencies locked in ./uv.lock plus the patches listed below.
{
  bashInteractive,
  cacert,
  callPackage,
  coreutils,
  dockerTools,
  lib,
  python313,
  sqlite,

  # Flake inputs
  pyproject-build-systems,
  pyproject-nix,
  uv2nix,
}:
let
  inherit (lib.importTOML ./pyproject.toml) project;

  # The Dockerfile's `supernote` user. /data on the host is owned by this uid.
  uid = 1000;
  user = toString uid;
  home = "/home/supernote";
  dataDir = "/data";
  httpPort = 8080;

  # Keep workspaceRoot a plain path: uv2nix reads uv.lock during evaluation, and
  # a filtered copy would not exist in the store under `nix flake check --no-build`.
  workspace = uv2nix.lib.workspace.loadWorkspace { workspaceRoot = ./.; };

  patchSupernote = final: prev: {
    supernote = prev.supernote.overrideAttrs (old: {
      # uv.lock does not record the build system of an sdist.
      nativeBuildInputs = old.nativeBuildInputs ++ final.resolveBuildSystem { setuptools = [ ]; };
      patches = (old.patches or [ ]) ++ [
        # The API spec says the login challenge timestamp is an int64. Upstream
        # sends a string, which the Send to Supernote extension rejects.
        ./random-code-int64-timestamp.patch
      ];
    });
  };

  pythonSet = (callPackage pyproject-nix.build.packages { python = python313; }).overrideScope (
    lib.composeManyExtensions [
      pyproject-build-systems.overlays.wheel
      (workspace.mkPyprojectOverlay { sourcePreference = "wheel"; })
      patchSupernote
    ]
  );

  # The extra upstream's Dockerfile installs: pip install ".[server]".
  environment = pythonSet.mkVirtualEnv "supernote-opc-${project.version}" {
    supernote = [ "server" ];
  };
in
dockerTools.buildLayeredImage {
  name = "localhost/supernote-opc";
  tag = project.version;

  contents = [
    bashInteractive
    coreutils
    environment
    sqlite
    (dockerTools.fakeNss.override {
      extraPasswdLines = [ "supernote:x:${user}:${user}::${home}:/bin/sh" ];
      extraGroupLines = [ "supernote:x:${user}:" ];
    })
  ];

  fakeRootCommands = ''
    install -d -m 1777 tmp
    install -d -o ${user} -g ${user} .${home} .${dataDir} .${dataDir}/config
  '';

  # Mirrors the settings in upstream's Dockerfile.
  config = {
    User = "${user}:${user}";
    Cmd = [
      "supernote-server"
      "serve"
    ];
    Env = [
      "HOME=${home}"
      "PATH=/bin"
      "PYTHONDONTWRITEBYTECODE=1"
      "PYTHONUNBUFFERED=1"
      "SSL_CERT_FILE=${cacert}/etc/ssl/certs/ca-bundle.crt"
      "SUPERNOTE_CONFIG_DIR=${dataDir}/config"
      "SUPERNOTE_HOST=0.0.0.0"
      "SUPERNOTE_PORT=${toString httpPort}"
      "SUPERNOTE_STORAGE_DIR=${dataDir}"
    ];
    ExposedPorts."${toString httpPort}/tcp" = { };
    Volumes.${dataDir} = { };
    WorkingDir = home;
  };

  passthru = { inherit environment; };
  meta = {
    description = "Open Private Cloud for Supernote container image with local patches";
    homepage = "https://github.com/allenporter/supernote";
    license = lib.licenses.asl20;
    platforms = lib.platforms.linux;
  };
}
