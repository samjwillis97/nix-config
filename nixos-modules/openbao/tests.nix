{ pkgs, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;

  # Evaluate the module in a throwaway NixOS configuration to assert that
  # invalid combinations fail assertions without breaking evaluation of the
  # test itself.
  evalOpenbao =
    module:
    (import (pkgs.path + "/nixos/lib/eval-config.nix") {
      inherit system;
      modules = [
        ./default.nix
        module
      ];
    }).config;

  failedAssertions =
    module:
    builtins.length (builtins.filter (assertion: !assertion.assertion) (evalOpenbao module).assertions);

  disabledConfig = evalOpenbao { };
  baselineFailures = failedAssertions { };
  awskmsValidFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal = {
        type = "awskms";
        awskms = {
          region = "us-east-1";
          kmsKeyId = "alias/openbao-test-unseal";
          credentialsEnvironmentFile = "/run/secrets/openbao-kms-env";
        };
      };
    };
  };
  awskmsMissingFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "awskms";
    };
  };
  whoisJwtMissingPkgFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      whoisJwt.enable = true;
    };
  };
  tailscaleServeWithoutTailscaleFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      tailscaleServe.enable = true;
    };
  };
  approleMissingFilesFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      auth.method = "approle";
    };
  };
  staticSealMissingKeyFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "static";
    };
  };
  agentSecretPath =
    (evalOpenbao {
      my.openbao.agent = {
        enable = true;
        secrets."foo" = {
          secretPath = "hosts/test/foo";
          key = "value";
        };
        templates."bar.env" = {
          content = "FOO=BAR\n";
        };
      };
    }).my.openbao.agent;

  # Tiny stdlib-only Python mock OIDC/JWKS server using openssl to generate an
  # RSA-2048 keypair and mint signed RS256 JWTs for OpenBao auth/jwt testing.
  mockOidcServer = pkgs.writeScript "mock-oidc-server" ''
    #!${pkgs.python3}/bin/python3
    import base64
    import json
    import os
    import subprocess
    import time
    from http.server import BaseHTTPRequestHandler, HTTPServer

    KEY_PATH = "/run/mock-oidc/private.pem"
    TOKEN_OUT = "/run/mock-oidc/test.jwt"
    ISSUER = "http://127.0.0.1:8205"
    PORT = 8205
    KID = "mock-key-1"

    os.makedirs("/run/mock-oidc", exist_ok=True)
    if not os.path.exists(KEY_PATH):
        subprocess.check_call([
            "${pkgs.openssl}/bin/openssl", "genrsa", "-out", KEY_PATH, "2048"
        ])

    def b64url(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

    # Extract RSA modulus (n) and public exponent (e) via openssl text output.
    rsa_text = subprocess.check_output([
        "${pkgs.openssl}/bin/openssl", "rsa", "-in", KEY_PATH, "-noout", "-modulus"
    ]).decode("ascii").strip()
    modulus_hex = rsa_text.split("=", 1)[1]
    n_bytes = bytes.fromhex(modulus_hex)
    e_bytes = (65537).to_bytes(3, "big")

    jwks_payload = json.dumps({
        "keys": [{
            "kty": "RSA",
            "kid": KID,
            "use": "sig",
            "alg": "RS256",
            "n": b64url(n_bytes),
            "e": b64url(e_bytes),
        }]
    }).encode("utf-8")

    discovery_payload = json.dumps({
        "issuer": ISSUER,
        "jwks_uri": f"{ISSUER}/.well-known/jwks.json",
        "response_types_supported": ["id_token"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["RS256"],
    }).encode("utf-8")

    def mint_jwt(sub="test-host", aud="openbao", ttl=3600):
        now = int(time.time())
        header = {"alg": "RS256", "typ": "JWT", "kid": KID}
        claims = {
            "iss": ISSUER,
            "sub": sub,
            "aud": aud,
            "iat": now,
            "nbf": now - 5,
            "exp": now + ttl,
        }
        signing_input = f"{b64url(json.dumps(header).encode())}.{b64url(json.dumps(claims).encode())}"
        sig = subprocess.check_output(
            ["${pkgs.openssl}/bin/openssl", "dgst", "-sha256", "-sign", KEY_PATH],
            input=signing_input.encode("ascii"),
        )
        return f"{signing_input}.{b64url(sig)}"

    # Write a ready-to-use JWT to disk as well as serving /token dynamically.
    with open(TOKEN_OUT, "w", encoding="utf-8") as fh:
        fh.write(mint_jwt())
    os.chmod(TOKEN_OUT, 0o400)

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/.well-known/openid-configuration":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(discovery_payload)
            elif self.path == "/.well-known/jwks.json":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(jwks_payload)
            elif self.path == "/token":
                token = mint_jwt().encode("ascii")
                self.send_response(200)
                self.send_header("Content-Type", "text/plain")
                self.end_headers()
                self.wfile.write(token)
            else:
                self.send_response(404)
                self.end_headers()

        def log_message(self, format, *args):
            pass

    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
  '';
in
# Disabled module must not create any services.
assert !(disabledConfig.systemd.services ? openbao);
assert !(disabledConfig.systemd.services ? openbao-agent);
assert !(disabledConfig.systemd.services ? openbao-tailscale-serve);
assert !(disabledConfig.systemd.services ? ts-whois-jwt);
assert !(disabledConfig.systemd.services ? tsidp);
# Production AWS KMS config evaluates cleanly with zero failed assertions.
assert awskmsValidFailures == baselineFailures;
# Invalid configurations must each trip assertions.
assert awskmsMissingFailures == baselineFailures + 1;
assert whoisJwtMissingPkgFailures == baselineFailures + 1;
assert tailscaleServeWithoutTailscaleFailures == baselineFailures + 1;
assert approleMissingFilesFailures == baselineFailures + 1;
assert staticSealMissingKeyFailures == baselineFailures + 1;
# Computed output paths mirror sops-nix conventions.
assert agentSecretPath.secrets."foo".path == "/run/openbao-secrets/foo";
assert agentSecretPath.templates."bar.env".path == "/run/openbao-secrets/bar.env";
pkgs.testers.runNixOSTest {
  name = "openbao";

  nodes.machine =
    { config, pkgs, ... }:
    {
      imports = [ ./default.nix ];

      users.groups.secretgroup = { };
      users.users.secretuser = {
        isSystemUser = true;
        group = "secretgroup";
      };

      environment.variables = {
        BAO_ADDR = "http://127.0.0.1:8200";
        BAO_FORMAT = "json";
      };

      my.openbao.server = {
        enable = true;
        seal.type = "shamir";
        listenAddress = "127.0.0.1:8200";
        auditLog.enable = true;
      };

      my.openbao.agent = {
        enable = true;
        address = "http://127.0.0.1:8200";
        staticSecretRenderInterval = "2s";
        auth = {
          method = "jwt";
          jwt = {
            role = "test-host";
            tokenFile = "/run/openbao-agent/jwt";
            tokenUrl = "http://127.0.0.1:8205/token";
            refreshInterval = "15s";
            removeJwtAfterReading = false;
          };
        };
        secrets."app-password" = {
          mount = "kv";
          secretPath = "hosts/test/app";
          key = "api-key";
          owner = "secretuser";
          group = "secretgroup";
          mode = "0440";
          reloadUnits = [ "test-consumer.service" ];
          restartUnits = [ "test-restart.service" ];
        };
        templates."app.env" = {
          content = ''
            APP_TOKEN={{ with secret "kv/data/hosts/test/app" }}{{ index .Data.data "api-key" }}{{ end }}
          '';
          owner = "root";
          group = "root";
          mode = "0400";
          reloadUnits = [ "test-consumer.service" ];
        };
      };

      systemd.services = {
        mock-oidc = {
          description = "Mock OIDC and JWKS server for OpenBao JWT auth test";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            Type = "simple";
            ExecStart = mockOidcServer;
            RuntimeDirectory = "mock-oidc";
            RuntimeDirectoryMode = "0700";
          };
        };

        test-consumer = {
          description = "Dummy service verifying reloadUnits trigger";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            Type = "simple";
            ExecStart = "${pkgs.coreutils}/bin/sleep infinity";
            ExecReload = pkgs.writeShellScript "test-consumer-reload" ''
              ${pkgs.coreutils}/bin/date +%s%N >> /run/test-consumer-reloads
              if [ -r ${config.my.openbao.agent.secrets."app-password".path} ]; then
                ${pkgs.coreutils}/bin/cat ${
                  config.my.openbao.agent.secrets."app-password".path
                } > /run/test-consumer-seen
              fi
            '';
          };
        };

        test-restart = {
          description = "Dummy service verifying restartUnits trigger";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            Type = "simple";
            ExecStart = pkgs.writeShellScript "test-restart-run" ''
              printf '%s\n' "$$" > /run/test-restart-pid
              exec ${pkgs.coreutils}/bin/sleep infinity
            '';
          };
        };
      };

      assertions = [
        {
          assertion =
            config.my.openbao.agent.secrets."app-password".path == "/run/openbao-secrets/app-password";
          message = "Computed secret path must be /run/openbao-secrets/<name>.";
        }
        {
          assertion = config.my.openbao.agent.templates."app.env".path == "/run/openbao-secrets/app.env";
          message = "Computed template path must be /run/openbao-secrets/<name>.";
        }
      ];
    };

  testScript = ''
    import json

    machine.start()

    with subtest("Deploy/boot safety: agent starts non-blockingly before OpenBao is initialized"):
        machine.wait_for_unit("openbao.service")
        machine.wait_for_open_port(8200)
        machine.wait_for_unit("mock-oidc.service")
        machine.wait_for_open_port(8205)
        machine.wait_for_unit("test-consumer.service")
        machine.wait_for_unit("test-restart.service")
        machine.wait_for_unit("openbao-agent.service")
        machine.wait_for_unit("multi-user.target")
        machine.succeed("test $(systemctl show -p ProtectSystem --value openbao-agent.service) = strict")
        machine.succeed("test $(systemctl show -p NoNewPrivileges --value openbao-agent.service) = yes")
        machine.succeed("test $(systemctl show -p Restart --value openbao-agent.service) = on-failure")
        machine.succeed("test $(systemctl show -p StartLimitIntervalUSec --value openbao-agent.service) = 0")

    with subtest("Verify mock OIDC discovery and JWKS endpoints"):
        disc = json.loads(machine.succeed("curl --fail --silent http://127.0.0.1:8205/.well-known/openid-configuration"))
        assert disc["issuer"] == "http://127.0.0.1:8205", disc
        jwks = json.loads(machine.succeed("curl --fail --silent http://127.0.0.1:8205/.well-known/jwks.json"))
        assert len(jwks["keys"]) == 1 and jwks["keys"][0]["alg"] == "RS256", jwks

    with subtest("Initialize, unseal, and configure OpenBao"):
        init_output = json.loads(machine.succeed("bao operator init"))
        for key in init_output["unseal_keys_b64"][:init_output["unseal_threshold"]]:
            machine.succeed(f"bao operator unseal {key}")
        machine.succeed(f"bao login {init_output['root_token']}")

        # Verify declarative file audit device is active and writing.
        machine.succeed("test -s /var/log/openbao/audit.log")

        machine.succeed("bao secrets enable -path=kv kv-v2")
        machine.succeed("bao auth enable jwt")
        machine.succeed(
            "bao write auth/jwt/config "
            "jwks_url=http://127.0.0.1:8205/.well-known/jwks.json "
            "bound_issuer=http://127.0.0.1:8205"
        )
        machine.succeed(
            'printf \'path "kv/data/hosts/test/*" { capabilities = ["read"] }\\n\' '
            '| bao policy write test-host-policy -'
        )
        role_cfg = json.dumps({
            "role_type": "jwt",
            "bound_audiences": ["openbao"],
            "bound_claims": {"sub": "test-host"},
            "user_claim": "sub",
            "token_policies": ["test-host-policy"],
            "token_ttl": "5m",
        })
        machine.succeed(f"echo '{role_cfg}' | bao write auth/jwt/role/test-host -")
        machine.succeed("bao kv put kv/hosts/test/app api-key=initial-secret-value")

    with subtest("Trigger JWT refresh and verify initial rendered secret and template"):
        machine.succeed("systemctl start openbao-agent-jwt-refresh.service")
        machine.succeed("test -s /run/openbao-agent/jwt")
        machine.wait_until_succeeds("test -s /run/openbao-secrets/app-password", timeout=60)
        machine.wait_until_succeeds("test -s /run/openbao-secrets/app.env", timeout=60)

        secret_val = machine.succeed("cat /run/openbao-secrets/app-password")
        assert secret_val == "initial-secret-value", repr(secret_val)
        stat_secret = machine.succeed("stat -c '%U:%G:%a' /run/openbao-secrets/app-password").strip()
        assert stat_secret == "secretuser:secretgroup:440", stat_secret

        tpl_val = machine.succeed("cat /run/openbao-secrets/app.env").strip()
        assert tpl_val == "APP_TOKEN=initial-secret-value", repr(tpl_val)
        stat_tpl = machine.succeed("stat -c '%U:%G:%a' /run/openbao-secrets/app.env").strip()
        assert stat_tpl == "root:root:400", stat_tpl

        # Ensure initial apply triggered reload and recorded initial PID.
        machine.wait_until_succeeds("test -s /run/test-consumer-seen", timeout=30)
        seen_initial = machine.succeed("cat /run/test-consumer-seen").strip()
        assert seen_initial == "initial-secret-value", repr(seen_initial)

    with subtest("Verify secret rotation updates files and triggers reloadUnits and restartUnits"):
        reloads_before = int(machine.succeed("wc -l < /run/test-consumer-reloads").strip())
        pid_before = machine.succeed("cat /run/test-restart-pid").strip()

        machine.succeed("bao kv put kv/hosts/test/app api-key=rotated-secret-value")
        machine.wait_until_succeeds(
            "test \"$(cat /run/openbao-secrets/app-password)\" = rotated-secret-value",
            timeout=60,
        )
        machine.wait_until_succeeds(
            "test \"$(cat /run/openbao-secrets/app.env)\" = APP_TOKEN=rotated-secret-value",
            timeout=60,
        )
        machine.wait_until_succeeds(
            f"test \"$(wc -l < /run/test-consumer-reloads)\" -gt {reloads_before}",
            timeout=30,
        )
        machine.wait_until_succeeds(
            "test \"$(cat /run/test-consumer-seen)\" = rotated-secret-value",
            timeout=30,
        )
        machine.wait_until_succeeds(
            f"test \"$(cat /run/test-restart-pid)\" != '{pid_before}'",
            timeout=30,
        )
  '';
}
