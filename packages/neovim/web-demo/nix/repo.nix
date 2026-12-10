# The repository image of the browser demo: an erofs filesystem (label
# kwrepo) holding this repository at the pinned revision, git history
# included, as the read-only second disk at /home/user/nix-config.
#
# A flake source has no .git, so the history cannot come from `self`: it is
# fetched with fetchgit (leaveDotGit + deepClone) at the revision pinned in
# repo-pin.json next to this file. The pin is a fixed-output derivation, so
# the Terranix configuration stays reproducible -- any host rendering it
# fetches exactly the pinned history. The pin lags main by design; the
# nvim-web-demo-repo-pin workflow bumps it on a schedule (see the pin file).
{
  erofs-utils,
  fetchgit,
  git,
  runCommand,
}:
let
  # The pinned revision and its fetchgit hash. Bumped by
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

  # The branch the visitor finds checked out. fetchgit's own branch is
  # called "fetchgit", which means nothing inside the demo.
  repoBranch = "main";

  # The full-history checkout at the pinned revision. The name avoids a
  # "-source" suffix so the cachix push filter in CI does not skip it.
  #
  # fetchgit's deepClone fetches every remote branch, and its gc keeps the
  # largest pack, so objects of unrelated branches stay in .git and the hash
  # would change whenever anyone pushes any branch. postFetch therefore
  # rebuilds .git from scratch holding only the objects reachable from the
  # pinned revision: a fresh repository fetches HEAD from the checkout (a
  # local fetch transfers reachable objects only) and repacks
  # single-threaded, as nixpkgs' make_deterministic_repo does. The pack is
  # stored uncompressed (compression level 0): nixpkgs' git links zlib-ng,
  # whose deflate output differs between x86_64 and aarch64, so a compressed
  # pack gave the same pin a different hash on each architecture. The image
  # below recompresses it. git fetch would also start auto-maintenance in a
  # detached background process that writes commit-graph files while the
  # repack and the move run, so maintenance and gc are off for every command
  # and any commit-graph is removed. The config is written by hand so no host
  # probe ends up in it, and logs and FETCH_HEAD go because they carry
  # timestamps.
  repoHistory = fetchgit {
    name = "nvim-web-demo-repo-history";
    url = "https://github.com/samjwillis97/nix-config.git";
    inherit (repoPin) rev hash;
    leaveDotGit = true;
    deepClone = true;
    postFetch = ''
      export GIT_CONFIG_COUNT=3
      export GIT_CONFIG_KEY_0=maintenance.auto GIT_CONFIG_VALUE_0=false
      export GIT_CONFIG_KEY_1=gc.auto GIT_CONFIG_VALUE_1=0
      export GIT_CONFIG_KEY_2=fetch.writeCommitGraph GIT_CONFIG_VALUE_2=false

      rebuilt="$(mktemp -d)"
      git init --quiet --template= --initial-branch=${repoBranch} "$rebuilt"
      git -C "$rebuilt" fetch --quiet --no-tags --update-head-ok \
        "$out" HEAD:refs/heads/${repoBranch}
      git -C "$rebuilt" -c pack.threads=1 -c pack.compression=0 \
        -c core.compression=0 repack -a -d -f -q
      rm -rf "$rebuilt/.git/logs" "$rebuilt/.git/FETCH_HEAD" \
        "$rebuilt/.git/objects/info/commit-graph" \
        "$rebuilt/.git/objects/info/commit-graphs"
      printf '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n' \
        > "$rebuilt/.git/config"
      rm -rf "$out/.git"
      mv "$rebuilt/.git" "$out/.git"
    '';
  };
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

    # Recompress the pack the fetch stored uncompressed (see repoHistory).
    # zlib-ng's output depends on the build architecture, so the image is
    # reproducible per architecture, which is what the input-addressed
    # store path promises.
    git -C "$staging" -c pack.threads=1 repack -a -d -f -q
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
