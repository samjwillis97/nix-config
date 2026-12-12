# The lists of image chunks a boot downloads and a first `.nix` file then
# downloads, as boot.json and warm.json: arrays of [site.json image key,
# chunk index] in request order. The warm list holds only chunks the boot
# list does not (the trace records the boot set first, then the second
# phase's new chunks in first-request order).
#
# The page downloads the boot list up front, and the warm list in the
# background once the guest is running. They change with every image, so the
# build records them by booting the images it ships (node/trace-boot.mjs):
# unkernel is wasm, so this needs neither KVM nor an aarch64 builder. It
# also means a site whose guest does not reach nvim, or whose nixd does not
# attach to a .nix file, fails to build, and so never deploys.
{
  runCommand,
  nodejs,
}:
{
  unkernelSrc,
  rootfs,
  repoImage,
  chunkSize,
  # Optional nixpkgs source image (site.json key "pkgs"), attached as the
  # third disk during the trace so one pkgs completion's chunks land in the
  # warm list. Null traces without it, as sites without the image do.
  pkgsImage ? null,
}:
runCommand "nvim-web-demo-boot-trace"
  {
    nativeBuildInputs = [ nodejs ];
    env = {
      DISTRO = "${rootfs}";
      REPO = "${repoImage}";
      PKGS = if pkgsImage == null then "" else "${pkgsImage}";
      CHUNK_SIZE = toString chunkSize;
    };
  }
  ''
    # The harness resolves the pinned SDK from node_modules next to it.
    mkdir -p node_modules/unkernel $out
    tar -xzf ${unkernelSrc} --strip-components=1 -C node_modules/unkernel
    cp ${../node/trace-boot.mjs} trace-boot.mjs
    cp ${../node/kernel-args.mjs} kernel-args.mjs

    node trace-boot.mjs $out/boot.json $out/warm.json
  ''
