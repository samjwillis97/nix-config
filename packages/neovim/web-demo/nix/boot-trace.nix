# The list of image chunks a boot downloads, as boot.json: an array of
# [site.json image key, chunk index] in request order.
#
# The page downloads these up front. They change with every image, so the build
# records them by booting the images it ships (node/trace-boot.mjs): unkernel
# is wasm, so this needs neither KVM nor an aarch64 builder. It also means a
# site whose guest does not reach nvim fails to build, and so never deploys.
{
  runCommand,
  nodejs,
}:
{
  unkernelSrc,
  rootfs,
  repoImage,
  chunkSize,
}:
runCommand "nvim-web-demo-boot-trace"
  {
    nativeBuildInputs = [ nodejs ];
    env = {
      DISTRO = "${rootfs}";
      REPO = "${repoImage}";
      CHUNK_SIZE = toString chunkSize;
    };
  }
  ''
    # The harness resolves the pinned SDK from node_modules next to it.
    mkdir -p node_modules/unkernel $out
    tar -xzf ${unkernelSrc} --strip-components=1 -C node_modules/unkernel
    cp ${../node/trace-boot.mjs} trace-boot.mjs
    cp ${../node/kernel-args.mjs} kernel-args.mjs

    node trace-boot.mjs $out/boot.json
  ''
