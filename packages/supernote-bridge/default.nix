{
  lib,
  buildGoModule,
}:

buildGoModule {
  pname = "supernote-bridge";
  version = "0.1.0";
  src = ./.;
  subPackages = [ "." ];
  env.CGO_ENABLED = "0";
  vendorHash = "sha256-JIqffDGU076jdWEEW6Uw7c1oC3ZHrr+gEqi6sfdIgAk=";
  checkPhase = ''
    go test ./...
  '';
  meta = {
    description = "Bridge Supernote Open Private Cloud webhook events into ordered catch-up processing";
    mainProgram = "supernote-bridge";
    platforms = lib.platforms.unix;
  };
}
