#!/usr/bin/env bash
# Extract the history the demo ships: a clean clone of the commit checked out
# in REPO_SRC (default: this repository), with that commit as `main`.
#
# A flake source has no .git, so Nix cannot read the history itself. Callers
# export the printed directory as NVIM_WEB_DEMO_REPO_HISTORY and evaluate with
# --impure; flake.nix hands the directory to nix/repo.nix.
#
# Usage: NVIM_WEB_DEMO_REPO_HISTORY=$(repo-history.sh DEST)
set -euo pipefail

DEST=${1:?usage: repo-history.sh DEST}
REPO_SRC=${REPO_SRC:-$(git -C "$(dirname "$0")" rev-parse --show-toplevel)}
BRANCH=main

# A shallow checkout would silently ship a truncated git log.
if [ "$(git -C "$REPO_SRC" rev-parse --is-shallow-repository)" = true ]; then
  echo "repo-history: $REPO_SRC is a shallow clone; fetch the full history first" >&2
  exit 1
fi

if [ -e "$DEST" ]; then
  echo "repo-history: $DEST already exists" >&2
  exit 1
fi

# Fetch only HEAD, so other branches, remotes, hooks and the source checkout's
# git config stay out of the published image.
git init --quiet --template= --initial-branch="$BRANCH" "$DEST"
git -C "$DEST" fetch --quiet --no-tags "file://$REPO_SRC" HEAD
git -C "$DEST" reset --quiet --hard FETCH_HEAD

# Drop the files that record local paths, timestamps or stat data.
rm -rf "$DEST/.git/logs" "$DEST/.git/FETCH_HEAD" "$DEST/.git/ORIG_HEAD" \
  "$DEST/.git/index"

echo "repo-history: $(git -C "$DEST" rev-list --count HEAD) commits at $(git -C "$DEST" rev-parse HEAD)" >&2
realpath "$DEST"
