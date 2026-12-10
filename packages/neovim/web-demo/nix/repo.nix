# The repository image of the browser demo: an erofs filesystem (label
# kwrepo) holding this repository at the pinned revision, git history
# included, as the read-only second disk at /home/user/nix-config.
#
# A flake source has no .git, so the history cannot come from `self`: it is
# fetched (full history, .git kept) at the revision pinned in repo-pin.json
# next to this file. The pin is a fixed-output derivation, so
# the Terranix configuration stays reproducible -- any host rendering it
# fetches exactly the pinned history. The pin lags main by design; the
# nvim-web-demo-repo-pin workflow bumps it on a schedule (see the pin file).
{
  cacert,
  erofs-utils,
  git,
  lib,
  runCommand,
}:
let
  # The pinned revision and the fixed-output hash of its fetch. Bumped by
  # .github/workflows/nvim-web-demo-repo-pin.yml; never edit the hash by
  # hand (a wrong hash fails the build with the correct one in the message).
  repoPin = builtins.fromJSON (builtins.readFile ./repo-pin.json);

  # The visitor (uid/gid 1000) owns every file in the image: the guest
  # mounts it through an overlay as that user, and overlayfs refuses writes
  # to files owned by somebody else (see scripts/build-repo.sh).
  visitorUid = 1000;
  visitorGid = 1000;

  # One timestamp for every file and for the image, matching rootfs.nix and
  # scripts/build-repo.sh, so two builds from the same pin are byte-identical.
  repoEpoch = 1765000000;

  # erofs otherwise generates a random filesystem UUID per build, which
  # would make the image (and every chunk hash derived from it) differ
  # between builds of the same pin.
  repoImageUuid = "3d2a1b94-7c5e-4f08-9a6b-1e2d3c4a5b60";

  repoImageLabel = "kwrepo";

  # The branch the visitor finds checked out.
  repoBranch = "main";

  # Where the history is fetched from.
  repoUrl = "https://github.com/samjwillis97/nix-config.git";

  # git settings for every command in the fetch. git fetch otherwise starts
  # auto-maintenance in a detached background process, which can write
  # commit-graph files into the output after the build step has finished
  # with it -- the same pin then hashed differently on different runners.
  gitQuietConfig = {
    GIT_CONFIG_NOSYSTEM = "1";
    GIT_CONFIG_COUNT = "3";
    GIT_CONFIG_KEY_0 = "maintenance.auto";
    GIT_CONFIG_VALUE_0 = "false";
    GIT_CONFIG_KEY_1 = "gc.auto";
    GIT_CONFIG_VALUE_1 = "0";
    GIT_CONFIG_KEY_2 = "fetch.writeCommitGraph";
    GIT_CONFIG_VALUE_2 = "false";
  };

  # The full-history checkout at the pinned revision, as a fixed-output
  # derivation. The name avoids a "-source" suffix so the cachix push filter
  # in CI does not skip it.
  #
  # Not fetchgit: its deepClone fetches every remote branch and its gc keeps
  # the largest pack, so objects of unrelated branches stayed in .git and the
  # hash changed whenever anyone pushed any branch. This fetches only the
  # pinned commit's history (GitHub serves any reachable commit by id),
  # repacks it single-threaded and uncompressed (a level-0 pack does not
  # depend on the zlib build; the image below recompresses it), and writes
  # the config by hand so no host probe ends up in it. Logs, FETCH_HEAD,
  # ORIG_HEAD and the index go because they carry timestamps or stat data.
  # The repack is -F (--no-reuse-object), not -f: -f only recomputes deltas
  # and copies the other objects' compressed bytes from the pack GitHub
  # sent, whose compression varies between fetches, so the level-0 setting
  # never reached them and the hash differed on every runner.
  repoHistory =
    runCommand "nvim-web-demo-repo-history"
      (
        gitQuietConfig
        // {
          nativeBuildInputs = [
            git
            cacert
          ];
          SSL_CERT_FILE = "${cacert}/etc/ssl/certs/ca-bundle.crt";
          impureEnvVars = lib.fetchers.proxyImpureEnvVars;
          outputHashMode = "recursive";
          outputHashAlgo = "sha256";
          outputHash = repoPin.hash;
        }
      )
      ''
        set -euo pipefail
        export HOME="$TMPDIR"

        git init --quiet --template= --initial-branch=${repoBranch} "$out"
        git -C "$out" fetch --quiet --no-tags ${repoUrl} ${repoPin.rev}
        git -C "$out" update-ref refs/heads/${repoBranch} ${repoPin.rev}
        git -C "$out" reset --quiet --hard ${repoBranch}
        git -C "$out" -c pack.threads=1 -c pack.compression=0 \
          -c core.compression=0 repack -a -d -F -n -q

        rm -rf "$out/.git/logs" "$out/.git/FETCH_HEAD" "$out/.git/ORIG_HEAD" \
          "$out/.git/index" "$out/.git/objects/info/commit-graph" \
          "$out/.git/objects/info/commit-graphs"
        printf '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n' \
          > "$out/.git/config"
      '';
in
runCommand "nvim-web-demo-repo-image"
  {
    nativeBuildInputs = [
      erofs-utils
      git
    ];

    # The fetched history this image was built from, for callers that want
    # to reuse it (the pin workflow builds it to learn a new pin's hash).
    passthru.src = repoHistory;
  }
  ''
    set -euo pipefail

    # Deterministic permissions and timestamps.
    umask 022
    mkdir -p "$out"

    # Stage a writable copy: store paths are read-only (0555/0444), and the
    # image must carry writable-by-owner modes because the visitor edits
    # worktree files and commits through the guest overlay.
    staging=$PWD/repo-stage
    mkdir -p "$staging"
    cp -a ${repoHistory}/. "$staging"/
    chmod -R u+w "$staging"

    # The fetch keeps no index, so git in the guest would report every file
    # as deleted and untracked. read-tree (without -u) writes an index whose
    # entries carry zeroed stat data: deterministic, and the guest's first
    # `git status` re-hashes the files once and finds them clean.
    git -C "$staging" read-tree HEAD

    # Recompress the pack the fetch stored uncompressed (see repoHistory);
    # -F because -f would copy the level-0 bytes unchanged. zlib-ng does not
    # promise identical output across architectures, which an
    # input-addressed image does not need.
    git -C "$staging" -c pack.threads=1 repack -a -d -F -q
    find "$staging" -exec touch -h -d @${toString repoEpoch} {} +

    # The image: kwrepo, lz4hc like scripts/build-repo.sh, every file owned
    # by the visitor, and a fixed UUID and timestamp (see above).
    mkfs.erofs \
      -L ${repoImageLabel} \
      -z lz4hc,9 \
      --force-uid=${toString visitorUid} \
      --force-gid=${toString visitorGid} \
      -T ${toString repoEpoch} \
      -U ${repoImageUuid} \
      -x-1 \
      -d0 \
      "$out/repo.erofs" "$staging"

    # The digest the page and the harnesses expect next to the image.
    (cd "$out" && sha256sum repo.erofs > repo.erofs.sha256)
  ''
