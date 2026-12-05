# The pinned Open Private Cloud container image used by the bridge end-to-end
# check. The digest and nar hash match nixos-modules/supernote-bridge/tests-opc.nix,
# which cannot be imported here without also running its test.
{ pkgs }:
pkgs.dockerTools.pullImage {
  imageName = "ghcr.io/allenporter/supernote";
  imageDigest = "sha256:1df31d2c08e1f6c2db6e6508f2b80c16c7d844277fea96ab7cc6bdb77f112c99";
  hash = "sha256-mS2ngfZHUwnQ2MtS18ap4j1XBGy9jYNJXf3LdCMyqs8=";
  finalImageName = "ghcr.io/allenporter/supernote";
  finalImageTag = "v0.30.0";
}
