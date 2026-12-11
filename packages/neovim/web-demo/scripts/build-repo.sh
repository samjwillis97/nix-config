#!/usr/bin/env bash
# Build img/repo.erofs, the second disk: the full history of the commit checked
# out in REPO_SRC (default: this repository). The image comes from the same
# derivation the deployed site uses (nix/repo.nix).
set -euo pipefail
cd "$(dirname "$0")/.."

IMG_DIR=${IMG_DIR:-$PWD/img}

WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

NVIM_WEB_DEMO_REPO_HISTORY=$(./scripts/repo-history.sh "$WORK/history")
export NVIM_WEB_DEMO_REPO_HISTORY
IMAGE=$(nix build --impure --no-link --print-out-paths ../../..#nvim-web-demo-repo-image)

# Replace the old copies rather than writing through their read-only modes.
mkdir -p "$IMG_DIR"
install -m644 "$IMAGE/repo.erofs" "$IMAGE/repo.erofs.sha256" "$IMG_DIR/"
ls -l "$IMG_DIR/repo.erofs"
