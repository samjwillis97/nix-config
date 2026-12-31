# The nixpkgs image of the browser demo: an erofs filesystem (volume label
# kwpkgs) holding the nixpkgs source tree at /source, attached read-only as
# the third disk (/dev/wdc, mounted at /mnt/pkgs by kw-init).
#
# nixd needs an evaluation target to complete and hover package attributes
# (pkgs.hel, pkgs.hello); the demo profile points it at
# `import /mnt/pkgs/source { }`. The tree is the flake's `unstable` input
# source -- the same source flake.nix imports to build nvimGuestPkgs, so the
# packages nixd completes are the packages the guest is built from.
#
# Like rootfs.nix, the derivation runs on the build host, keeps no
# references to its (large) source input, and is byte-identical between
# builds from the same inputs (fixed timestamp and UUID, root-owned files).
{
  lib,
  runCommand,
  erofs-utils,
  # The nixpkgs source tree to pack (flake.nix passes inputs.unstable, the
  # source nvimGuestPkgs is imported from).
  nixpkgsSource,
  # erofs compression, as `mkfs.erofs -z` takes it. Measured in the Node
  # harness (cold pkgs.hel completion, chunks local): lzma,9 gave a
  # 120,647,680-byte image at 2691 ms; lz4hc,9 gave 135,708,672 bytes at
  # 2537-2637 ms -- the guest decompression difference is within noise, so
  # lzma wins on deployed size and on bytes a visitor downloads. Only the
  # two measured algorithms are accepted.
  compression ? "lzma,9",
  # Timestamp of every file and of the image, matching rootfs.nix and
  # repo.nix so every demo image shares one epoch: 2025-12-06T05:46:40Z.
  sourceDateEpoch ? 1765000000,
  # erofs otherwise generates a random filesystem UUID per build.
  imageUUID ? "7a3e9c21-4b5d-4e8f-a1c2-9d0e5f6b7a83",
}:
assert lib.assertMsg (
  compression == "lz4hc,9" || compression == "lzma,9"
) "pkgs image: compression ${compression} must be lz4hc,9 or lzma,9";
runCommand "nvim-web-demo-pkgs-image"
  {
    nativeBuildInputs = [ erofs-utils ];
    # The image packs a ~0.5 GB source tree; a remote builder buys nothing.
    preferLocalBuild = true;
    # The image contains the whole source tree as data. Discarding
    # references keeps the output from depending on the rare input path.
    __structuredAttrs = true;
    unsafeDiscardReferences.out = true;
  }
  ''
    set -euo pipefail

    # Deterministic permissions and timestamps.
    umask 022
    mkdir -p "$out"

    # Stage a writable copy of the source tree at /source in the image:
    # store paths are read-only, and their timestamps must become the fixed
    # epoch so the image bytes depend only on the tree's contents.
    staging=$PWD/pkgs-stage
    mkdir -p "$staging/source"
    cp -a ${nixpkgsSource}/. "$staging/source/"
    chmod -R u+w "$staging"
    find "$staging" -exec touch -h -d @${toString sourceDateEpoch} {} +

    # The image: kwpkgs, every file root-owned (nixd only reads the tree,
    # as the visitor), no xattrs, fixed UUID and timestamp (see above).
    mkfs.erofs \
      -L kwpkgs \
      -z ${lib.escapeShellArg compression} \
      --all-root \
      -T ${toString sourceDateEpoch} \
      -U ${lib.escapeShellArg imageUUID} \
      -x-1 \
      -d0 \
      "$out/pkgs.erofs" "$staging"

    # The digest the page and the harnesses expect next to the image.
    (cd "$out" && sha256sum pkgs.erofs > pkgs.erofs.sha256)
  ''
