{
  inputs,
  pkgs,
  ...
}:
let
  fakeSpindle = pkgs.writeShellScriptBin "spindle" ''
    set -euo pipefail

    test "$SPINDLE_SERVER_HOSTNAME" = "spindle.example.test"
    test "$SPINDLE_SERVER_LISTEN_ADDR" = "127.0.0.1:6555"
    test "$SPINDLE_SERVER_OWNER" = "did:plc:syntheticowner1234567890"
    test "$SPINDLE_SERVER_ADMISSION" = "closed"
    test "$SPINDLE_SERVER_SECRETS_PROVIDER" = "openbao"
    test "$SPINDLE_SERVER_SECRETS_OPENBAO_PROXY_ADDR" = "http://127.0.0.1:8210"
    test "$SPINDLE_SERVER_SECRETS_OPENBAO_MOUNT" = "spindle"
    test "$SPINDLE_OIDC_ISSUER" = "https://spindle.example.test"
    test "$SPINDLE_OIDC_KEY_PATH" = "/etc/spindle-oidc.pem"
    test "$SPINDLE_SERVER_KEY_PATH" = "/etc/spindle-key.pem"
    test "$SPINDLE_ARTIFACT_STORES_S3_BUCKET" = ""
    test "$SPINDLE_CACHE_BACKEND" = "disk"
    test "$SPINDLE_CACHE_DISK_DIR" = "/var/lib/spindle/cache"
    test -L /var/lib/spindle/images/nixos
    test -L /var/lib/spindle/images/nixos-large

    ${pkgs.coreutils}/bin/touch /var/lib/spindle/spindle-started
    exec ${pkgs.coreutils}/bin/sleep infinity
  '';

  fakeOpenBao = pkgs.writeShellScriptBin "bao" ''
    set -euo pipefail
    test "$1" = "proxy"
    test "$2" = "-config"
    test -r "$3"
    ${pkgs.gnugrep}/bin/grep -Eq '"127\.0\.0\.1:8210"' "$3"
    ${pkgs.gnugrep}/bin/grep -Eq '"use_auto_auth_token":[[:space:]]*true' "$3"
    ${pkgs.coreutils}/bin/touch /run/spindle-openbao-proxy/proxy-started
    exec ${pkgs.coreutils}/bin/sleep infinity
  '';

  fakeImage = pkgs.runCommand "fake-spindle-image" { } ''
    mkdir -p "$out"
    touch "$out/spec.json"
  '';
in
pkgs.testers.runNixOSTest {
  name = "tangled-spindle";

  nodes = {
    machine = {
      imports = [
        inputs.tangled.nixosModules.spindle
        ../openbao/default.nix
        ../ingress.nix
        ./default.nix
      ];

      _module.args.inputs = inputs;

      environment.etc."spindle-key.pem" = {
        text = "synthetic-spindle-key\n";
        mode = "0600";
      };
      environment.etc."spindle-oidc.pem" = {
        text = "synthetic-spindle-oidc-key\n";
        mode = "0600";
      };

      # Serve a synthetic JWT on loopback so the refresh oneshot succeeds offline.
      systemd.services.fake-whois-jwt = {
        wantedBy = [ "multi-user.target" ];
        before = [ "spindle-openbao-proxy-jwt-refresh.service" ];
        serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 -c 'import http.server; h=type(\"H\",(http.server.BaseHTTPRequestHandler,),{\"do_GET\":lambda s:(s.send_response(200),s.end_headers(),s.wfile.write(b\"synthetic.jwt.token\"))}); http.server.HTTPServer((\"127.0.0.1\",18205),h).serve_forever()'";
      };

      my.tangledSpindle = {
        enable = true;
        package = fakeSpindle;
        hostname = "spindle.example.test";
        owner = "did:plc:syntheticowner1234567890";
        contactEmail = "admin@example.test";
        keyPath = "/etc/spindle-key.pem";
        oidc.keyPath = "/etc/spindle-oidc.pem";
        images = {
          nixos = fakeImage;
          nixosLarge = fakeImage;
        };
        openbao = {
          enable = true;
          package = fakeOpenBao;
          address = "https://127.0.0.1:8200";
          role = "machine";
          jwtTokenUrl = "http://127.0.0.1:18205/token?format=raw&aud=openbao";
        };
        ingress = {
          enable = true;
          subdomain = "spindle";
        };
      };
    };

    disabled =
      { config, ... }:
      {
        imports = [
          inputs.tangled.nixosModules.spindle
          ../openbao/default.nix
          ../ingress.nix
          ./default.nix
        ];

        _module.args.inputs = inputs;

        assertions = [
          {
            assertion =
              !(config.systemd.services ? spindle) && !(config.systemd.services ? spindle-openbao-proxy);
            message = "Disabled Tangled Spindle must not create spindle or proxy services.";
          }
        ];
      };
  };

  testScript = ''
    machine.start()
    machine.wait_for_unit("spindle-openbao-proxy.service")
    machine.wait_for_unit("spindle.service")
    machine.wait_for_unit("nginx.service")
    machine.wait_until_succeeds("test -e /run/spindle-openbao-proxy/proxy-started", timeout=30)
    machine.wait_until_succeeds("test -e /run/spindle-openbao-proxy/jwt-token", timeout=30)
    machine.wait_until_succeeds("test -e /var/lib/spindle/spindle-started", timeout=30)
    machine.succeed("test $(stat -c %a /run/spindle-openbao-proxy/jwt-token) = 600")
    discovery = machine.succeed(
        "curl -fsS -H 'Host: spindle' http://127.0.0.1:8080/.well-known/openid-configuration"
    )
    assert '"issuer":"https://spindle.example.test"' in discovery, discovery
    assert '"jwks_uri":"https://spindle.example.test/jwks"' in discovery, discovery
    assert '"response_types_supported":["id_token"]' in discovery, discovery
    assert '"subject_types_supported":["public"]' in discovery, discovery
    assert '"authorization_endpoint":"https://spindle.example.test/authorize"' in discovery, discovery
    machine.succeed(
        "curl -fsSI -H 'Host: spindle' http://127.0.0.1:8080/.well-known/openid-configuration | grep -iq '^content-type: application/json'"
    )

    disabled.start()
    disabled.succeed("! systemctl list-unit-files | grep -q '^spindle'")
  '';
}
