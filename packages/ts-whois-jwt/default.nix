{
  lib,
  buildGo127Module,
}:

buildGo127Module {
  pname = "ts-whois-jwt";
  version = "0.1.0";
  src = ./.;
  subPackages = [ "." ];
  env.CGO_ENABLED = "0";
  vendorHash = "sha256-nFLgVMVHlqzKDVOvvsR0tuwHEvwFcXMQWCAKz+Jk8j8=";
  checkPhase = ''
    go test ./...
  '';
  meta = {
    description = "Issue short-lived ES256 JWTs for Tailscale tailnet peers via tsnet WhoIs";
    mainProgram = "ts-whois-jwt";
    platforms = lib.platforms.unix;
  };
}
