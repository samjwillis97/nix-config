# Split one boot image into the chunk store the Cloudflare deployment serves.
#
# Why chunks at all: Workers static assets answer a Range request with 200 and
# the full body (developers.cloudflare.com/workers/static-assets/
# billing-and-limitations/), and unkernel's HttpBase throws unless the probe
# comes back 206 with an exact Content-Range. So the site ships no .erofs file:
# this helper turns an image into
#
#   chunks/<sha256hex>          raw bytes, one file per chunk, shared across
#                               images by content (dedup is just the filename)
#   img/<name>.chunks.json      the manifest: {"version":1,"name":...,
#                               "size":...,"chunkSize":...,"sha256":...,
#                               "chunks":["<hex>",...]}
#
# and the page's service worker answers unkernel's virtual
# img/<name>.erofs Range GETs by fetching the chunks a range touches. The
# manifest carries chunkSize, so the worker never hard-codes it.
#
# The output directory (chunks/ + img/) merges straight into the site tree;
# site.nix does that for both images.
{
  lib,
  runCommand,
  writeText,
  python3,
}:
let
  # Storage chunk size in bytes. unkernel's HttpBase defaults chunkSize to
  # 262144 (core.mjs HttpBase.open) and the page passes no override, and every
  # Range it issues starts and ends on that grid (maxRequest 4194304 = 16
  # chunks per request). Equal-and-aligned storage chunks therefore map one
  # SDK request onto whole chunk files with no slicing waste, and the 221 MiB
  # real image lands at ~884 files, far under the 20,000-file free limit.
  defaultChunkSize = 262144;

  # Image names become file names (img/<name>.chunks.json), so keep them to
  # lowercase alphanumerics and dashes.
  validateName =
    name:
    assert lib.assertMsg (
      builtins.match "[a-z0-9][a-z0-9-]*" name != null
    ) "chunk-image: name ${name} must match [a-z0-9][a-z0-9-]*";
    name;

  # The splitter: stdlib only, one streaming pass (hash the whole image and
  # each chunk as it goes, write each distinct chunk once). A shell split/
  # sha256sum loop would fork twice per chunk; this is one process for ~900.
  splitScript = writeText "chunk-image.py" ''
    #!/usr/bin/env python3
    """Split an image file into content-addressed chunks and a manifest."""

    import argparse
    import hashlib
    import json
    import re
    import sys
    from pathlib import Path

    # Image names become file names under img/, so they stay URL-safe.
    NAME_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]*$")

    MANIFEST_VERSION = 1


    def parse_args():
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--src", required=True, help="image file to split")
        parser.add_argument("--out", required=True, help="output directory")
        parser.add_argument("--name", required=True, help="logical image name, e.g. nvim")
        parser.add_argument("--chunk-size", required=True, type=int, help="chunk size in bytes")
        return parser.parse_args()


    def main():
        args = parse_args()

        if args.chunk_size <= 0:
            print(f"chunk-image: --chunk-size must be positive, got {args.chunk_size}", file=sys.stderr)
            return 2

        if not NAME_PATTERN.match(args.name):
            print(f"chunk-image: --name {args.name!r} is not a valid image name", file=sys.stderr)
            return 2

        src = Path(args.src)
        if not src.is_file():
            print(f"chunk-image: --src {src} is not a file", file=sys.stderr)
            return 2

        # Output layout: <out>/chunks/<sha256> and <out>/img/<name>.chunks.json.
        out = Path(args.out)
        chunks_dir = out / "chunks"
        img_dir = out / "img"
        chunks_dir.mkdir(parents=True, exist_ok=True)
        img_dir.mkdir(parents=True, exist_ok=True)

        # Single streaming pass: hash the whole image and each chunk, store
        # each distinct chunk once (a repeated chunk is already on disk).
        whole = hashlib.sha256()
        chunk_hashes = []
        size = 0
        with src.open("rb") as handle:
            while True:
                block = handle.read(args.chunk_size)
                if not block:
                    break
                size += len(block)
                whole.update(block)
                digest = hashlib.sha256(block).hexdigest()
                chunk_hashes.append(digest)
                dest = chunks_dir / digest
                if dest.exists():
                    continue
                dest.write_bytes(block)

        # The manifest is the contract the service worker codes against.
        # Insertion order is fixed so the bytes are a function of the inputs.
        manifest = {
            "version": MANIFEST_VERSION,
            "name": args.name,
            "size": size,
            "chunkSize": args.chunk_size,
            "sha256": whole.hexdigest(),
            "chunks": chunk_hashes,
        }
        manifest_path = img_dir / f"{args.name}.chunks.json"
        manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
        return 0


    if __name__ == "__main__":
        sys.exit(main())
  '';
in
{
  name,
  src,
  chunkSize ? defaultChunkSize,
}:
let
  # Checked here so the name is forced (and rejected) at evaluation time.
  checkedName = validateName name;
in
runCommand "nvim-web-demo-chunks-${checkedName}"
  {
    nativeBuildInputs = [ python3 ];
    # The splitter reads and writes a couple of hundred megabytes; shipping
    # that to a remote builder buys nothing.
    preferLocalBuild = true;
  }
  ''
    python3 ${splitScript} \
      --src ${lib.escapeShellArg "${src}"} \
      --out $out \
      --name ${lib.escapeShellArg checkedName} \
      --chunk-size ${toString chunkSize}
  ''
