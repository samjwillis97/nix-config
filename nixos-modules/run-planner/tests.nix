# Boots a VM with the run planner ingress route enabled, then requests the page
# from nginx with the Host header that the Cloudflare Tunnel sends.
{ pkgs, ... }:
let
  routeName = "run-planner";
in
pkgs.testers.runNixOSTest {
  name = "run-planner";

  nodes.machine =
    { config, ... }:
    {
      imports = [
        ../ingress.nix
        ./default.nix
      ];

      environment.variables.INGRESS_URL = "http://127.0.0.1:${toString config.my.ingress.listenPort}/";

      my.runPlanner = {
        enable = true;
        ingress.enable = true;
      };
    };

  # The served page must be HTML and byte-for-byte equal to the committed file.
  testScript = ''
    machine.wait_for_unit("nginx.service")
    machine.succeed("curl -fsS -D /tmp/headers -o /tmp/page -H 'Host: ${routeName}' $INGRESS_URL")
    machine.succeed("cmp /tmp/page ${./site/index.html}")
    machine.succeed("grep -qi '^content-type: text/html' /tmp/headers")
  '';
}
