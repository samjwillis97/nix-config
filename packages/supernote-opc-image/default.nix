{
  dockerTools,
  gnutar,
  jq,
  lib,
  patch,
  runCommand,
}:
let
  # Pinned upstream Open Private Cloud image, plus one layer that replaces
  # supernote/models/auth.py with a patched copy. Upstream serializes the
  # login challenge `timestamp` as a JSON string, but the API spec says
  # int64, and the "Send to Supernote" browser extension rejects strings,
  # so the extension cannot log in against the unpatched image.
  imageName = "ghcr.io/allenporter/supernote";
  upstreamTag = "v0.30.0";
  imageTag = "${upstreamTag}-int64-timestamp";

  # The pinned digest is amd64-only.
  upstreamArchitecture = "amd64";
  upstreamDigest = "sha256:1df31d2c08e1f6c2db6e6508f2b80c16c7d844277fea96ab7cc6bdb77f112c99";
  upstreamHash = "sha256-mS2ngfZHUwnQ2MtS18ap4j1XBGy9jYNJXf3LdCMyqs8=";

  upstream = dockerTools.pullImage {
    inherit imageName;
    imageDigest = upstreamDigest;
    hash = upstreamHash;
    finalImageName = imageName;
    finalImageTag = upstreamTag;
    arch = upstreamArchitecture;
  };

  # The full upstream image config (except Env, which dockerTools preserves
  # from the base image) restated verbatim. dockerTools.buildLayeredImage
  # keeps only Env from the base config, so User, Cmd, WorkingDir,
  # ExposedPorts, Volumes (and Labels/ArgsEscaped) must be restated here.
  # The checked wrapper below compares the final config against the base
  # config at build time, so any upstream drift fails the build loudly.
  upstreamConfig = {
    User = "supernote";
    ExposedPorts = {
      "8080/tcp" = { };
    };
    Cmd = [
      "supernote-server"
      "serve"
    ];
    Volumes = {
      "/data" = { };
    };
    WorkingDir = "/app";
    ArgsEscaped = true;
    Labels = {
      "org.opencontainers.image.created" = "2026-11-30T05:58:53.498Z";
      "org.opencontainers.image.description" =
        "Open Private Cloud for Supernote is a lightweight, self-hosted Python server and optional AI intelligence layer for your Ratta Supernote.";
      "org.opencontainers.image.licenses" = "Apache-2.0";
      "org.opencontainers.image.revision" = "76e79b793c96c11dcc317ba6099dd58c0f179245";
      "org.opencontainers.image.source" = "https://github.com/allenporter/supernote";
      "org.opencontainers.image.title" = "supernote";
      "org.opencontainers.image.url" = "https://github.com/allenporter/supernote";
      "org.opencontainers.image.version" = upstreamTag;
    };
  };

  # Extract the site-packages copy of supernote/models/auth.py from the
  # top-most upstream layer that contains it, and apply the patch with zero
  # fuzz so a future upstream bump fails loudly if it no longer applies.
  # Also records the absolute in-image path of auth.py (derived from the
  # layer contents, never guessed from a Python version) and the absolute
  # paths of any stale auth bytecode files shipped next to it.
  patchedAuth =
    runCommand "supernote-opc-auth-py-int64-timestamp"
      {
        nativeBuildInputs = [
          gnutar
          jq
          patch
        ];
      }
      ''
        set -euo pipefail

        # Normalise a tar entry name to a bare relative path.
        stripEntryPrefix() {
          local entry="$1"
          while true; do
            case "$entry" in
              ./*) entry="''${entry#./}" ;;
              /*) entry="''${entry#/}" ;;
              *) break ;;
            esac
          done
          printf '%s' "$entry"
        }

        mkdir -p unpacked "work/supernote/models"
        tar -C unpacked -xf ${upstream}
        mapfile -t layers < <(jq -r '.[0].Layers[]' unpacked/manifest.json)

        # Find the top-most layer containing
        # site-packages/supernote/models/auth.py.
        authEntry=""
        authRawEntry=""
        authLayer=""
        layerIndex=$((''${#layers[@]} - 1))
        while [ "$layerIndex" -ge 0 ]; do
          layer="''${layers[$layerIndex]}"
          layerEntries="$(tar -tf "unpacked/$layer")"
          while IFS= read -r rawEntry; do
            entry="$(stripEntryPrefix "$rawEntry")"
            case "$entry" in
              site-packages/supernote/models/auth.py|*/site-packages/supernote/models/auth.py)
                if [ -n "$authEntry" ]; then
                  echo "multiple site-packages auth.py entries in layer $layer" >&2
                  exit 1
                fi
                authEntry="$entry"
                authRawEntry="$rawEntry"
                authLayer="$layer"
                ;;
            esac
          done <<< "$layerEntries"
          if [ -n "$authEntry" ]; then
            break
          fi
          layerIndex=$((layerIndex - 1))
        done
        if [ -z "$authEntry" ]; then
          echo "no site-packages/supernote/models/auth.py found in any upstream layer" >&2
          exit 1
        fi
        echo "patching /$authEntry from layer $authLayer"

        # Collect every stale auth bytecode file in every layer. Python
        # validates timestamp-based bytecode by source mtime and size; the
        # patched file differs in size, but whiteouting the bytecode makes
        # stale-code reuse impossible regardless of validation details.
        : > pyc-whiteouts.unsorted
        for layer in "''${layers[@]}"; do
          while IFS= read -r rawEntry; do
            entry="$(stripEntryPrefix "$rawEntry")"
            case "$entry" in
              */site-packages/supernote/models/__pycache__/auth.cpython-*.pyc)
                printf '/%s\n' "$entry" >> pyc-whiteouts.unsorted
                ;;
            esac
          done < <(tar -tf "unpacked/$layer")
        done

        tar -xOf "unpacked/$authLayer" "$authRawEntry" > work/supernote/models/auth.py
        chmod u+w work/supernote/models/auth.py
        patch -d work -p1 --batch --fuzz=0 -i ${./random-code-int64-timestamp.patch}
        if ! grep -q 'serialize=int' work/supernote/models/auth.py; then
          echo "patched auth.py does not contain the int64 timestamp serialization" >&2
          exit 1
        fi
        if grep -q 'timestamp: str = ""' work/supernote/models/auth.py; then
          echo "patched auth.py still contains the unpatched string timestamp" >&2
          exit 1
        fi

        mkdir -p "$out"
        # A regular file copied from the patched content; no store symlink
        # can leak into the image at this path.
        cp work/supernote/models/auth.py "$out/auth.py"
        chmod 0644 "$out/auth.py"
        printf '/%s\n' "$authEntry" > "$out/auth-path.txt"
        sort -u pyc-whiteouts.unsorted > "$out/pyc-whiteouts.txt"
      '';

  # The image whose only change over upstream is the customisation layer
  # below: the patched auth.py plus whiteouts for the stale auth bytecode.
  layeredImage = dockerTools.buildLayeredImage {
    name = imageName;
    tag = imageTag;
    fromImage = upstream;
    architecture = upstreamArchitecture;
    config = upstreamConfig;
    # Nothing from the Nix store may appear as image content; the patched
    # file reaches the layer as a plain copy made by extraCommands.
    includeStorePaths = false;
    extraCommands = ''
      set -euo pipefail

      # extraCommands runs with the layer root as the working directory,
      # so in-image absolute paths are written as ".<path>".
      fixParentModes() {
        local dir="$1"
        while [ "$dir" != "/" ] && [ "$dir" != "." ] && [ -n "$dir" ]; do
          chmod 0755 ".$dir"
          dir="$(dirname "$dir")"
        done
        chmod 0755 .
      }

      authPath="$(cat ${patchedAuth}/auth-path.txt)"
      authDir="$(dirname "$authPath")"
      mkdir -p ".$authDir"
      cp ${patchedAuth}/auth.py ".$authPath"
      chmod 0644 ".$authPath"
      fixParentModes "$authDir"

      while IFS= read -r pycPath; do
        if [ -z "$pycPath" ]; then
          continue
        fi
        pycDir="$(dirname "$pycPath")"
        mkdir -p ".$pycDir"
        : > ".$pycDir/.wh.$(basename "$pycPath")"
        chmod 0644 ".$pycDir/.wh.$(basename "$pycPath")"
        fixParentModes "$pycDir"
      done < ${patchedAuth}/pyc-whiteouts.txt
    '';
  };
in
# Assert the final image config equals the upstream config (architecture,
# os, and every config key, with Env compared order-insensitively) so any
# upstream config drift fails this build instead of silently changing the
# container's user, command, working directory, ports, or volumes.
runCommand "supernote-opc-image-${imageTag}.tar.gz"
  {
    nativeBuildInputs = [
      gnutar
      jq
    ];
    inherit imageName imageTag;
    passthru = {
      inherit upstream;
      ref = "${imageName}:${imageTag}";
    };
    meta = {
      description = "Open Private Cloud for Supernote (${upstreamTag}) with the login challenge timestamp serialized as int64";
      homepage = "https://github.com/allenporter/supernote";
      license = lib.licenses.asl20;
      platforms = [ "x86_64-linux" ];
    };
  }
  ''
    set -euo pipefail

    mkdir base final
    tar -C base -xf ${upstream}
    tar -C final -xzf ${layeredImage}

    expectedTag="${imageName}:${imageTag}"
    actualTag="$(jq -r '.[0].RepoTags[0]' final/manifest.json)"
    if [ "$actualTag" != "$expectedTag" ]; then
      echo "final image tag $actualTag does not match expected $expectedTag" >&2
      exit 1
    fi

    normaliseConfig() {
      jq -S '
        {
          architecture,
          os,
          config: (.config + { Env: ((.config.Env // []) | sort) })
        }' "$1"
    }

    baseConfigName="$(jq -r '.[0].Config' base/manifest.json)"
    finalConfigName="$(jq -r '.[0].Config' final/manifest.json)"
    normaliseConfig "base/$baseConfigName" > base-config.json
    normaliseConfig "final/$finalConfigName" > final-config.json
    if ! diff -u base-config.json final-config.json; then
      echo "final image config differs from the upstream config (Env order ignored)" >&2
      echo "update upstreamConfig in packages/supernote-opc-image/default.nix to match" >&2
      exit 1
    fi

    cp ${layeredImage} $out
  ''
