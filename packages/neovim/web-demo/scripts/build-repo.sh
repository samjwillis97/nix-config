#!/usr/bin/env bash
# Build the second disk: a full-history clone of nix-config as an erofs image
# (label kwrepo), attached read-only as /dev/wdb.
#
# The image's files are owned by the visitor (uid/gid 1000, the `user` account
# of the root image), not by root: the guest mounts it through an overlay and
# writes as uid 1000, which overlayfs only allows when the lower file's owner
# is the writer. Root-owned lower files would refuse every edit of an existing
# file.
set -euo pipefail
cd "$(dirname "$0")/.."

IMG_DIR=${IMG_DIR:-$PWD/img}
REPO_SRC=${REPO_SRC:-$(git rev-parse --show-toplevel)}
REPO_STAGE=$IMG_DIR/repo
OUT=$IMG_DIR/repo.erofs
VISITOR_UID=1000
VISITOR_GID=1000

if [ -d "$REPO_STAGE" ]; then
  chmod -R u+w "$REPO_STAGE"
  rm -rf "$REPO_STAGE"
fi
mkdir -p "$IMG_DIR"

# --no-local: pack a real transfer, exactly what a CI job would push to Pages.
git clone --quiet --no-local "$REPO_SRC" "$REPO_STAGE"
git -C "$REPO_STAGE" log --oneline | wc -l
du -sh "$REPO_STAGE"

nix shell nixpkgs#erofs-utils -c mkfs.erofs -L kwrepo -z lz4hc,9 \
  --force-uid="$VISITOR_UID" --force-gid="$VISITOR_GID" \
  -T 1765000000 "$OUT" "$REPO_STAGE" 2>&1 | tail -4

ls -l "$OUT"
sha256sum "$OUT" | tee "$OUT.sha256"
