# The repository image of the browser demo: an erofs filesystem (label
# kwrepo) holding this repository with its full git history, as the read-only
# second disk at /home/user/nix-config.
#
# A flake source has no .git, so the history cannot come from `self`. The
# caller extracts it from a checkout with scripts/repo-history.sh and flake.nix
# passes that directory in as `history`.
{
  erofs-utils,
  git,
  runCommand,
  # Clean clone to pack. Null still evaluates, so pure evaluation of the site
  # and the Terranix configuration works, but the build fails: a deployment
  # must never ship a demo without its repository.
  history ? null,
}:
let
  # The visitor (uid/gid 1000) owns every file in the image: the guest
  # mounts it through an overlay as that user, and overlayfs refuses writes
  # to files owned by somebody else.
  visitorUid = 1000;
  visitorGid = 1000;

  # One timestamp for every file and for the image, matching rootfs.nix, so two
  # builds of the same commit are byte-identical.
  repoEpoch = 1765000000;

  # erofs otherwise generates a random filesystem UUID per build, which
  # would make the image (and every chunk hash derived from it) differ
  # between builds of the same commit.
  repoImageUuid = "3d2a1b94-7c5e-4f08-9a6b-1e2d3c4a5b60";

  repoImageLabel = "kwrepo";

in
if history == null then
  runCommand "nvim-web-demo-repo-image" { } ''
    echo "NVIM_WEB_DEMO_REPO_HISTORY is not set, so there is no git history to pack." >&2
    echo "Run packages/neovim/web-demo/scripts/repo-history.sh, export the variable and pass --impure to nix." >&2
    exit 1
  ''
else
  runCommand "nvim-web-demo-repo-image"
    {
      nativeBuildInputs = [
        erofs-utils
        git
      ];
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
      cp -a ${history}/. "$staging"/
      chmod -R u+w "$staging"

      # The history carries no index, so git in the guest would report every file
      # as deleted and untracked. read-tree (without -u) writes an index whose
      # entries carry zeroed stat data: deterministic, and the guest's first
      # `git status` re-hashes the files once and finds them clean.
      git -C "$staging" read-tree HEAD

      # Repack into one pack whose bytes depend only on the commit. -F, not -f:
      # -f copies compressed objects from the existing pack, which differs
      # between clones.
      git -C "$staging" -c pack.threads=1 repack -a -d -F -q
      find "$staging" -exec touch -h -d @${toString repoEpoch} {} +

      # The image: kwrepo, lz4hc, every file owned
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
