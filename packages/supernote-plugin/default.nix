{
  lib,
  writeShellApplication,
  coreutils,
  findutils,
  gnused,
  gnugrep,
  gawk,
  gzip,
  gnutar,
  which,
  zip,
  jq,
  python3,
  cacert,
  nodejs,
  jdk,
  gradle,
  androidSdk,
}:

let
  source = lib.cleanSourceWith {
    src = ./.;
    filter =
      path: _type:
      let
        name = baseNameOf (toString path);
      in
      !(builtins.elem name [
        "node_modules"
        "build"
        ".gradle"
        ".amp"
      ]);
  };
in
writeShellApplication {
  name = "build-supernote-plugin";
  runtimeInputs = [
    coreutils
    findutils
    gnused
    gnugrep
    gawk
    gzip
    gnutar
    which
    zip
    jq
    python3
    cacert
    nodejs
    jdk
    gradle
  ];
  runtimeEnv = {
    ANDROID_HOME = "${androidSdk}/libexec/android-sdk";
    ANDROID_SDK_ROOT = "${androidSdk}/libexec/android-sdk";
    JAVA_HOME = "${jdk.home}";
    SSL_CERT_FILE = "${cacert}/etc/ssl/certs/ca-bundle.crt";
    NODE_EXTRA_CA_CERTS = "${cacert}/etc/ssl/certs/ca-bundle.crt";
    CI = "1";
  };
  text = ''
    set -euo pipefail

    if [[ $# -gt 1 ]]; then
      printf 'usage: %s [OUTPUT_DIRECTORY]\n' "$0" >&2
      exit 2
    fi

    output_dir="''${1:-$PWD}"
    workdir="$(mktemp -d)"
    trap 'rm -rf "$workdir"' EXIT

    cp -a "${source}/." "$workdir/"
    chmod -R u+w "$workdir"
    cd "$workdir"

    export GRADLE_USER_HOME="''${GRADLE_USER_HOME:-$HOME/.gradle}"
    export PATH="$ANDROID_HOME/platform-tools:$PATH"

    npm ci --no-audit --no-fund
    ./buildPlugin.sh

    mkdir -p "$output_dir"
    install -m 0644 build/outputs/supernote-plugin.snplg \
      "$output_dir/supernote-plugin.snplg"

    printf '%s\n' "$output_dir/supernote-plugin.snplg"
  '';
  meta = {
    description = "Build the Supernote Agent .snplg package with the pinned Node, JDK and Android SDK";
    mainProgram = "build-supernote-plugin";
    platforms = lib.platforms.linux;
  };
}
