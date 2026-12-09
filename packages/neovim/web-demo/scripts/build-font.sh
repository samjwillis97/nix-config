#!/usr/bin/env bash
# Build the page's Nerd Font: JetBrainsMono Nerd Font Mono Regular from
# nixpkgs, compressed to woff2 into page/fonts/ (git-ignored).
set -euo pipefail
cd "$(dirname "$0")/.."

FONT_NAME=JetBrainsMonoNerdFontMono-Regular
OUT_DIR=$PWD/page/fonts

# Find the TTF in the nixpkgs nerd-fonts package.
FONT_PKG=$(nix build --no-link --print-out-paths nixpkgs#nerd-fonts.jetbrains-mono)
TTF=$(find "$FONT_PKG" -name "$FONT_NAME.ttf" | head -1)
if [ -z "$TTF" ]; then
  echo "build-font: $FONT_NAME.ttf not found in $FONT_PKG" >&2
  exit 1
fi

# woff2_compress writes next to its input, so compress a scratch copy.
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
cp "$TTF" "$WORK/"
chmod u+w "$WORK/$FONT_NAME.ttf"
# nixpkgs#woff2 has an outputsToInstall quirk; take the out output by path.
WOFF2=$(nix build --no-link --print-out-paths "nixpkgs#woff2^out")
"$WOFF2/bin/woff2_compress" "$WORK/$FONT_NAME.ttf" >/dev/null

mkdir -p "$OUT_DIR"
cp "$WORK/$FONT_NAME.woff2" "$OUT_DIR/"
ls -l "$OUT_DIR/$FONT_NAME.woff2"
