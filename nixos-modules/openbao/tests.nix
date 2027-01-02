{
  pkgs,
  openbaoPlugins ? null,
  ...
}:
let
  system = pkgs.stdenv.hostPlatform.system;
  hasGithubPlugin = openbaoPlugins != null && openbaoPlugins ? secrets-github;
  githubHelpers = import ../../lib/github-token-helpers.nix {
    inherit pkgs;
    inherit (pkgs) lib;
  };
  mockGithubTls = pkgs.runCommand "mock-github-tls" { nativeBuildInputs = [ pkgs.openssl ]; } ''
    mkdir -p "$out"
    openssl req -x509 -newkey rsa:2048 -nodes \
      -keyout "$out/key.pem" \
      -out "$out/cert.pem" \
      -days 365 \
      -subj "/CN=127.0.0.1" \
      -addext "subjectAltName=IP:127.0.0.1,DNS:localhost"
  '';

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
          sharedCredentialsFile = "/run/secrets/openbao-aws-credentials";
        };
      };
    };
  };
  awskmsSharedCredsConfig = evalOpenbao {
    my.openbao.server = {
      enable = true;
      seal = {
        type = "awskms";
        awskms = {
          region = "us-east-1";
          kmsKeyId = "alias/openbao-test-unseal";
          sharedCredentialsFile = "/run/secrets/openbao-aws-credentials";
          credentialsEnvironmentFile = "/run/secrets/openbao-kms-env";
        };
      };
    };
  };
  awskmsLegacyEnvFailures = failedAssertions {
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
  tsidpDefaultConfig = evalOpenbao {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      tsidp.enable = true;
    };
  };
  tsidpFunnelBlockedFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      tsidp = {
        enable = true;
        enableFunnel = true;
      };
    };
  };
  tsidpFunnelAllowedFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      tsidp = {
        enable = true;
        enableFunnel = true;
        allowPublicFunnel = true;
      };
    };
  };
  tailscaleServeConfig = evalOpenbao {
    services.tailscale.enable = true;
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      tailscaleServe.enable = true;
    };
  };
  badSecretTraversalFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      secrets."../escape" = {
        secretPath = "hosts/test/foo";
        key = "value";
      };
    };
  };
  badSecretAbsFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      secrets."/abs" = {
        secretPath = "hosts/test/foo";
        key = "value";
      };
    };
  };
  badSecretWhitespaceFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      secrets."bad name" = {
        secretPath = "hosts/test/foo";
        key = "value";
      };
    };
  };
  badTemplateTraversalFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      templates."../escape.env" = {
        content = "FOO=BAR\n";
      };
    };
  };
  badTokenFileFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      auth.jwt.tokenFile = "/tmp/jwt";
    };
  };
  badTokenSinkFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      tokenSinkPath = "/tmp/token-sink";
    };
  };
  badTokenUrlHttpFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      auth.jwt.tokenUrl = "http://127.0.0.1:8205/token";
    };
  };
  badGithubTokenPermSetFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      githubTokens.agent = {
        permissionSet = "bad/set";
      };
    };
  };
  badGithubTokenDirFailures = failedAssertions {
    my.openbao.agent = {
      enable = true;
      githubTokens.agent = {
        permissionSet = "agent";
        dir = "/tmp/outside-run";
      };
    };
  };
  agentGithubTokenPath =
    (evalOpenbao {
      my.openbao.agent = {
        enable = true;
        githubTokens.agent = {
          permissionSet = "agent";
          group = "secretgroup";
        };
      };
    }).my.openbao.agent.githubTokens.agent.path;
  agentHttpsRefreshConfig = evalOpenbao {
    my.openbao.agent = {
      enable = true;
      auth.jwt.tokenUrl = "https://ts-whois-jwt.example.ts.net/token";
    };
  };
  backupHttpsConfig = evalOpenbao {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "b2:example-bucket:openbao";
        b2AccountIdFile = "/run/secrets/b2-account-id";
        b2AccountKeyFile = "/run/secrets/b2-account-key";
        passwordFile = "/run/secrets/restic-password";
      };
    };
  };
  backupMissingPasswordFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "/var/lib/openbao-test-restic";
      };
    };
  };
  backupB2MissingCredsFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "b2:example-bucket:openbao";
        passwordFile = "/run/secrets/restic-password";
      };
    };
  };
  backupPartialB2CredsFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "/var/lib/openbao-test-restic";
        b2AccountIdFile = "/run/secrets/b2-account-id";
        passwordFile = "/run/secrets/restic-password";
      };
    };
  };
  backupHttpJwtBlockedFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "/var/lib/openbao-test-restic";
        passwordFile = "/run/secrets/restic-password";
        jwtTokenUrl = "http://127.0.0.1:8205/token";
      };
    };
  };
  backupNoJwtSourceFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      backup = {
        enable = true;
        repository = "/var/lib/openbao-test-restic";
        passwordFile = "/run/secrets/restic-password";
        jwtTokenUrl = null;
      };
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
  invalidPluginFailures = failedAssertions {
    my.openbao.server = {
      enable = true;
      seal.type = "shamir";
      plugins = [ pkgs.hello ];
    };
  };
  duplicatePluginNameFailures = failedAssertions (
    let
      mkDummyPlugin =
        {
          pluginName,
          mainProgram,
        }:
        pkgs.hello.overrideAttrs (old: {
          passthru = (old.passthru or { }) // {
            pluginType = "secret";
            inherit pluginName;
          };
          meta = (old.meta or { }) // {
            inherit mainProgram;
          };
        });
    in
    {
      my.openbao.server = {
        enable = true;
        seal.type = "shamir";
        plugins = [
          (mkDummyPlugin {
            pluginName = "dummy";
            mainProgram = "dummy-a";
          })
          (mkDummyPlugin {
            pluginName = "dummy";
            mainProgram = "dummy-b";
          })
        ];
      };
    }
  );
  duplicatePluginBinaryFailures = failedAssertions (
    let
      mkDummyPlugin =
        {
          pluginName,
          mainProgram,
        }:
        pkgs.hello.overrideAttrs (old: {
          passthru = (old.passthru or { }) // {
            pluginType = "secret";
            inherit pluginName;
          };
          meta = (old.meta or { }) // {
            inherit mainProgram;
          };
        });
    in
    {
      my.openbao.server = {
        enable = true;
        seal.type = "shamir";
        plugins = [
          (mkDummyPlugin {
            pluginName = "dummy-a";
            mainProgram = "same-bin";
          })
          (mkDummyPlugin {
            pluginName = "dummy-b";
            mainProgram = "same-bin";
          })
        ];
      };
    }
  );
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
  agentNoWaitUnitConfig =
    (evalOpenbao {
      my.openbao.agent = {
        enable = true;
        waitForSecretsTimeoutSeconds = 0;
        beforeUnits = [ "extra-consumer.service" ];
        secrets."foo" = {
          secretPath = "hosts/test/foo";
          key = "value";
          restartUnits = [
            "app.service"
            "extra-consumer.service"
          ];
          reloadUnits = [ "app-reload.service" ];
        };
      };
    }).systemd.services.openbao-agent;

  # Tiny stdlib-only Python mock OIDC/JWKS server using openssl to generate a
  # P-256 keypair and mint signed ES256 JWTs matching ts-whois-jwt.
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
            "${pkgs.openssl}/bin/openssl", "ecparam", "-name", "prime256v1",
            "-genkey", "-noout", "-out", KEY_PATH
        ])

    def b64url(data: bytes) -> str:
        return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

    def der_to_raw_es256(der: bytes) -> bytes:
        # ASN.1 DER: 0x30 <len> 0x02 <r_len> <r> 0x02 <s_len> <s>
        assert der[0] == 0x30
        idx = 2
        if der[1] & 0x80:
            idx = 2 + (der[1] & 0x7F)
        assert der[idx] == 0x02
        r_len = der[idx + 1]
        r = der[idx + 2 : idx + 2 + r_len]
        idx = idx + 2 + r_len
        assert der[idx] == 0x02
        s_len = der[idx + 1]
        s = der[idx + 2 : idx + 2 + s_len]
        r_int = int.from_bytes(r, "big")
        s_int = int.from_bytes(s, "big")
        return r_int.to_bytes(32, "big") + s_int.to_bytes(32, "big")

    # Extract uncompressed P-256 EC point (0x04 || x || y) from SubjectPublicKeyInfo DER.
    spki_der = subprocess.check_output([
        "${pkgs.openssl}/bin/openssl", "ec", "-in", KEY_PATH, "-pubout", "-outform", "DER"
    ])
    assert len(spki_der) >= 65 and spki_der[-65] == 0x04
    x_bytes = spki_der[-64:-32]
    y_bytes = spki_der[-32:]

    jwks_payload = json.dumps({
        "keys": [{
            "kty": "EC",
            "crv": "P-256",
            "kid": KID,
            "use": "sig",
            "alg": "ES256",
            "x": b64url(x_bytes),
            "y": b64url(y_bytes),
        }]
    }).encode("utf-8")

    discovery_payload = json.dumps({
        "issuer": ISSUER,
        "jwks_uri": f"{ISSUER}/.well-known/jwks.json",
        "response_types_supported": ["id_token"],
        "subject_types_supported": ["public"],
        "id_token_signing_alg_values_supported": ["ES256"],
    }).encode("utf-8")

    def mint_jwt(sub="test-host", aud="openbao", ttl=3600):
        now = int(time.time())
        header = {"alg": "ES256", "typ": "JWT", "kid": KID}
        claims = {
            "iss": ISSUER,
            "sub": sub,
            "aud": aud,
            "iat": now,
            "nbf": now - 5,
            "exp": now + ttl,
        }
        signing_input = f"{b64url(json.dumps(header).encode())}.{b64url(json.dumps(claims).encode())}"
        der_sig = subprocess.check_output(
            ["${pkgs.openssl}/bin/openssl", "dgst", "-sha256", "-sign", KEY_PATH],
            input=signing_input.encode("ascii"),
        )
        raw_sig = der_to_raw_es256(der_sig)
        return f"{signing_input}.{b64url(raw_sig)}"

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
assert !(disabledConfig.systemd.services ? openbao-backup);
assert !(disabledConfig.systemd.timers ? openbao-backup);
assert !(disabledConfig.systemd.services ? openbao-agent);
assert !(disabledConfig.systemd.services ? openbao-tailscale-serve);
assert !(disabledConfig.systemd.services ? ts-whois-jwt);
assert !(disabledConfig.systemd.services ? tsidp);
# Production AWS KMS config evaluates cleanly with zero failed assertions.
assert awskmsValidFailures == baselineFailures;
assert awskmsLegacyEnvFailures == baselineFailures;
assert builtins.elem "aws-credentials:/run/secrets/openbao-aws-credentials"
  awskmsSharedCredsConfig.systemd.services.openbao.serviceConfig.LoadCredential;
assert builtins.elem "AWS_SHARED_CREDENTIALS_FILE=%d/aws-credentials"
  awskmsSharedCredsConfig.systemd.services.openbao.serviceConfig.Environment;
assert
  !(awskmsSharedCredsConfig.systemd.services.openbao.serviceConfig ? EnvironmentFile)
  || awskmsSharedCredsConfig.systemd.services.openbao.serviceConfig.EnvironmentFile == [ ];
# tsidp defaults to enableSts = false and gates enableFunnel behind allowPublicFunnel.
assert !tsidpDefaultConfig.my.openbao.server.tsidp.enableSts;
assert tsidpFunnelBlockedFailures == baselineFailures + 1;
assert tsidpFunnelAllowedFailures == baselineFailures;
# tailscaleServe configures ExecStop cleanup.
assert
  builtins.match ".*serve --https=443 off" tailscaleServeConfig.systemd.services.openbao-tailscale-serve.serviceConfig.ExecStop
  != null;
# Invalid configurations must each trip assertions.
assert awskmsMissingFailures == baselineFailures + 1;
assert whoisJwtMissingPkgFailures == baselineFailures + 1;
assert tailscaleServeWithoutTailscaleFailures == baselineFailures + 1;
assert approleMissingFilesFailures == baselineFailures + 1;
assert staticSealMissingKeyFailures == baselineFailures + 1;
assert invalidPluginFailures == baselineFailures + 1;
assert duplicatePluginNameFailures == baselineFailures + 1;
assert duplicatePluginBinaryFailures == baselineFailures + 1;
assert badSecretTraversalFailures == baselineFailures + 1;
assert badSecretAbsFailures == baselineFailures + 1;
assert badSecretWhitespaceFailures == baselineFailures + 1;
assert badTemplateTraversalFailures == baselineFailures + 1;
assert badTokenFileFailures == baselineFailures + 1;
assert badTokenSinkFailures == baselineFailures + 1;
assert badTokenUrlHttpFailures == baselineFailures + 1;
assert badGithubTokenPermSetFailures == baselineFailures + 1;
assert badGithubTokenDirFailures == baselineFailures + 1;
assert agentGithubTokenPath == "/run/github-agent-tokens/agent";
assert backupMissingPasswordFailures == baselineFailures + 1;
assert backupB2MissingCredsFailures == baselineFailures + 1;
assert backupPartialB2CredsFailures == baselineFailures + 1;
assert backupHttpJwtBlockedFailures == baselineFailures + 1;
assert backupNoJwtSourceFailures == baselineFailures + 1;
assert builtins.elem "b2-account-id:/run/secrets/b2-account-id"
  backupHttpsConfig.systemd.services.openbao-backup.serviceConfig.LoadCredential;
assert builtins.elem "b2-account-key:/run/secrets/b2-account-key"
  backupHttpsConfig.systemd.services.openbao-backup.serviceConfig.LoadCredential;
assert builtins.elem "restic-password:/run/secrets/restic-password"
  backupHttpsConfig.systemd.services.openbao-backup.serviceConfig.LoadCredential;
# Computed output paths mirror sops-nix conventions.
assert agentSecretPath.secrets."foo".path == "/run/openbao-secrets/foo";
assert agentSecretPath.templates."bar.env".path == "/run/openbao-secrets/bar.env";
# waitForSecretsTimeoutSeconds = 0 omits ExecStartPost; beforeUnits merges and deduplicates.
assert !(agentNoWaitUnitConfig.serviceConfig ? ExecStartPost);
assert
  agentNoWaitUnitConfig.before == [
    "extra-consumer.service"
    "app.service"
    "app-reload.service"
  ];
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

      environment = {
        variables = {
          BAO_ADDR = "http://127.0.0.1:8200";
          BAO_FORMAT = "json";
        };

        # Expose the default (allowInsecureHttp = false) refresh and backup
        # scripts for pure, IFD-free verification inside the VM test.
        etc = {
          "openbao-https-refresh-script".source =
            agentHttpsRefreshConfig.systemd.services.openbao-agent-jwt-refresh.serviceConfig.ExecStart;
          "openbao-https-backup-script".source =
            backupHttpsConfig.systemd.services.openbao-backup.serviceConfig.ExecStart;
          "openbao-test-aws-creds".text = ''
            [default]
            aws_access_key_id = AKIAKMSDUMMY
            aws_secret_access_key = kmsdummysecret
          '';
        };
      };

      services.logrotate.enable = true;
      security.pki.certificateFiles = pkgs.lib.optional hasGithubPlugin "${mockGithubTls}/cert.pem";

      my.openbao.server = {
        enable = true;
        seal.type = "shamir";
        listenAddress = "127.0.0.1:8200";
        auditLog.enable = true;
        plugins =
          pkgs.lib.optional (openbaoPlugins != null) openbaoPlugins.secrets-aws
          ++ pkgs.lib.optional hasGithubPlugin openbaoPlugins.secrets-github;
        backup = {
          enable = true;
          repository = "/var/lib/openbao-test-restic";
          passwordFile = "/run/openbao-test-backup/restic-password";
          jwtTokenFile = "/run/mock-oidc/test.jwt";
          jwtRole = "openbao-snapshot";
          hostLabel = "test-backup-host";
          retention = {
            daily = 7;
            weekly = 4;
            monthly = 6;
          };
        };
      };

      my.openbao.agent = {
        enable = true;
        address = "http://127.0.0.1:8200";
        staticSecretRenderInterval = "2s";
        waitForSecretsTimeoutSeconds = 5;
        beforeUnits = [ "test-before.service" ];
        auth = {
          method = "jwt";
          jwt = {
            role = "test-host";
            tokenFile = "/run/openbao-agent/jwt";
            tokenUrl = "http://127.0.0.1:8205/token";
            allowInsecureHttp = true;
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
        templates."app-json.yaml" = {
          content = ''
            {"token":{{ with secret "kv/data/hosts/test/app" }}{{ index .Data.data "api-key" | toJSON }}{{ end }}}
          '';
          owner = "1000";
          group = "1000";
          mode = "0640";
        };
        githubTokens = pkgs.lib.optionalAttrs hasGithubPlugin {
          "agent" = {
            permissionSet = "agent";
            owner = "root";
            group = "secretgroup";
            mode = "0440";
            dir = "/run/github-agent-tokens";
            dirMode = "0750";
          };
        };
      };

      systemd.services = {
        # Mirror teeny's awskms environment so the VM test catches regressions
        # where openbao-plugin-secrets-aws inherits AWS_SHARED_CREDENTIALS_FILE.
        openbao.serviceConfig.Environment = [
          "AWS_SHARED_CREDENTIALS_FILE=/etc/openbao-test-aws-creds"
        ];

        mock-github = pkgs.lib.mkIf hasGithubPlugin {
          description = "Mock GitHub API for OpenBao github secrets engine test";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            Type = "simple";
            ExecStart =
              pkgs.writers.writePython3 "mock-github-server"
                {
                  flakeIgnore = [
                    "E501"
                    "W503"
                  ];
                }
                ''
                  import datetime
                  import http.server
                  import json
                  import socketserver
                  import ssl

                  state = {"counter": 0, "revoked": []}


                  class Handler(http.server.BaseHTTPRequestHandler):
                      def log_message(self, fmt, *args):
                          return

                      def do_POST(self):
                          if self.path == "/app/installations/42/access_tokens":
                              auth = self.headers.get("Authorization", "")
                              if not auth.startswith("Bearer "):
                                  self.send_response(401)
                                  self.end_headers()
                                  return
                              length = int(self.headers.get("Content-Length", "0"))
                              if length:
                                  self.rfile.read(length)
                              state["counter"] += 1
                              tok = f"ghs_test_token_{state['counter']}"
                              exp = (
                                  datetime.datetime.now(datetime.timezone.utc)
                                  + datetime.timedelta(seconds=12)
                              ).strftime("%Y-%m-%dT%H:%M:%SZ")
                              body = json.dumps({
                                  "token": tok,
                                  "expires_at": exp,
                                  "permissions": {"contents": "write", "pull_requests": "write"},
                                  "repository_selection": "selected",
                              }).encode()
                              self.send_response(201)
                              self.send_header("Content-Type", "application/json")
                              self.send_header("Content-Length", str(len(body)))
                              self.end_headers()
                              self.wfile.write(body)
                              return
                          self.send_response(404)
                          self.end_headers()

                      def do_DELETE(self):
                          if self.path == "/installation/token":
                              state["revoked"].append(self.headers.get("Authorization", ""))
                              self.send_response(204)
                              self.end_headers()
                              return
                          self.send_response(404)
                          self.end_headers()


                  class Server(socketserver.TCPServer):
                      allow_reuse_address = True


                  httpd = Server(("127.0.0.1", 18443), Handler)
                  ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
                  ctx.load_cert_chain(
                      certfile="${mockGithubTls}/cert.pem",
                      keyfile="${mockGithubTls}/key.pem",
                  )
                  httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)
                  httpd.serve_forever()
                '';
          };
        };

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

        test-before = {
          description = "Dummy service verifying beforeUnits ordering";
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            Type = "simple";
            ExecStart = "${pkgs.coreutils}/bin/sleep infinity";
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

  testScript =
    { nodes, ... }:
    ''
      import json

      machine.start()

      with subtest("Deploy/boot safety: agent starts non-blockingly before OpenBao is initialized"):
          machine.wait_for_unit("openbao.service")
          machine.wait_for_open_port(8200)
          machine.wait_for_unit("mock-oidc.service")
          machine.wait_for_open_port(8205)
          machine.wait_for_unit("test-consumer.service")
          machine.wait_for_unit("test-restart.service")
          machine.wait_for_unit("test-before.service")
          machine.wait_for_unit("openbao-agent.service")
          machine.wait_for_unit("multi-user.target")
          # ExecStartPost wait must warn and exit 0 when OpenBao is uninitialized.
          machine.succeed("journalctl -u openbao-agent.service --no-pager | grep -q 'WARN: openbao-agent timed out after 5s waiting for secrets:'")
          # beforeUnits and restartUnits/reloadUnits must be ordered after openbao-agent.service.
          before_prop = machine.succeed("systemctl show -p Before --value openbao-agent.service")
          assert "test-consumer.service" in before_prop, before_prop
          assert "test-restart.service" in before_prop, before_prop
          assert "test-before.service" in before_prop, before_prop
          machine.succeed("test $(systemctl show -p ProtectSystem --value openbao-agent.service) = strict")
          machine.succeed("test $(systemctl show -p NoNewPrivileges --value openbao-agent.service) = yes")
          machine.succeed("test $(systemctl show -p Restart --value openbao-agent.service) = on-failure")
          machine.succeed("test $(systemctl show -p StartLimitIntervalUSec --value openbao-agent.service) = 0")
          machine.succeed("test $(systemctl show -p DevicePolicy --value openbao-agent.service) = closed")
          machine.succeed("test $(systemctl show -p ProtectProc --value openbao-agent.service) = invisible")
          machine.succeed("test $(systemctl show -p ProcSubset --value openbao-agent.service) = pid")
          machine.succeed("systemctl cat openbao-agent.service | grep -q '^SystemCallFilter=@system-service'")

          # Verify openbao.service hardening (SEC-06).
          machine.succeed("test $(systemctl show -p MemorySwapMax --value openbao.service) = 0")
          machine.succeed("test -z \"$(systemctl show -p CapabilityBoundingSet --value openbao.service)\"")
          machine.succeed("test -z \"$(systemctl show -p AmbientCapabilities --value openbao.service)\"")
          machine.succeed("test $(systemctl show -p ProtectProc --value openbao.service) = invisible")
          machine.succeed("test $(systemctl show -p ProcSubset --value openbao.service) = pid")
          machine.succeed("test $(systemctl show -p RestrictNamespaces --value openbao.service) = yes")
          machine.succeed("test $(systemctl show -p RestrictRealtime --value openbao.service) = yes")
          machine.succeed("test $(systemctl show -p SystemCallArchitectures --value openbao.service) = native")
          machine.succeed("systemctl cat openbao.service | grep -q '^SystemCallFilter=@system-service'")
          machine.succeed("test $(stat -c '%a' /run/openbao-secrets) = 751")

          # Verify logrotate configuration for audit log (SEC-14).
          machine.succeed("grep -q '/var/log/openbao/\\*.log' ${nodes.machine.services.logrotate.configFile}")
          machine.succeed("grep -q 'nocreate' ${nodes.machine.services.logrotate.configFile}")
          machine.succeed("grep -q 'su root root' ${nodes.machine.services.logrotate.configFile}")
          machine.succeed("grep -q 'maxsize 50M' ${nodes.machine.services.logrotate.configFile}")
          machine.succeed("systemctl start logrotate-checkconf.service")

      with subtest("Verify mock OIDC discovery and JWKS endpoints"):
          disc = json.loads(machine.succeed("curl --fail --silent http://127.0.0.1:8205/.well-known/openid-configuration"))
          assert disc["issuer"] == "http://127.0.0.1:8205", disc
          jwks = json.loads(machine.succeed("curl --fail --silent http://127.0.0.1:8205/.well-known/jwks.json"))
          assert len(jwks["keys"]) == 1 and jwks["keys"][0]["alg"] == "ES256", jwks
          assert jwks["keys"][0]["kty"] == "EC" and jwks["keys"][0]["crv"] == "P-256", jwks

      with subtest("Initialize, unseal, and configure OpenBao"):
          init_output = json.loads(machine.succeed("bao operator init"))
          for key in init_output["unseal_keys_b64"][:init_output["unseal_threshold"]]:
              machine.succeed(f"bao operator unseal {key}")
          # Wait until OpenBao finishes acquiring its active lock (initialized,
          # unsealed, and active leader -> HTTP 200) to avoid the standby
          # readonly-storage race before login.
          machine.wait_until_succeeds(
              "test \"$(curl -fsS -o /dev/null -w '%{http_code}' http://127.0.0.1:8200/v1/sys/health)\" = 200",
              timeout=30,
          )
          machine.succeed(f"bao login {init_output['root_token']}")

          # Verify declarative file audit device is active, writing, and mode 0600.
          machine.succeed("test -s /var/log/openbao/audit.log")
          assert machine.succeed("stat -c '%a' /var/log/openbao/audit.log").strip() == "600"

          machine.succeed("bao secrets enable -path=kv kv-v2")
          machine.succeed("bao auth enable jwt")
          jwt_cfg = json.dumps({
              "jwks_url": "http://127.0.0.1:8205/.well-known/jwks.json",
              "bound_issuer": "http://127.0.0.1:8205",
              "jwt_supported_algs": ["ES256"],
          })
          machine.succeed(f"echo '{jwt_cfg}' | bao write auth/jwt/config -")
          machine.succeed(
              'printf \'path "kv/data/hosts/test/*" { capabilities = ["read"] }\\n${pkgs.lib.optionalString hasGithubPlugin ''path "github/token/agent" { capabilities = ["read"] }\\n''}\' | bao policy write test-host-policy -'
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

      ${pkgs.lib.optionalString (openbaoPlugins != null) ''
        with subtest("Verify declarative AWS secrets plugin registration and mount"):
            aws_plugin_info = json.loads(
                machine.succeed("bao plugin info -version v${openbaoPlugins.secrets-aws.version} secret aws")
            )
            assert aws_plugin_info["version"] == "v${openbaoPlugins.secrets-aws.version}", aws_plugin_info
            assert not aws_plugin_info["builtin"], aws_plugin_info
            machine.succeed("bao secrets enable -path=aws aws")
            mounts = json.loads(machine.succeed("bao secrets list"))
            assert "aws/" in mounts, mounts
            machine.succeed(
                "bao write aws/roles/test-state "
                "credential_type=assumed_role "
                "role_arns=arn:aws:iam::123456789012:role/OpenBaoOperatorState "
                "default_sts_ttl=900 max_sts_ttl=3600"
            )
            aws_role = json.loads(machine.succeed("bao read aws/roles/test-state"))
            assert aws_role["data"]["credential_type"] == "assumed_role", aws_role
            assert aws_role["data"]["role_arns"] == ["arn:aws:iam::123456789012:role/OpenBaoOperatorState"], aws_role

            # Regression test: even when openbao.service has AWS_SHARED_CREDENTIALS_FILE
            # pointing to a [default] INI file (as on teeny for awskms auto-unseal),
            # openbao-plugin-secrets-aws must strip it so awsutil/v2 does not fail with
            # `failed to get shared config profile, default` before dialing IAM.
            machine.succeed(
                "bao write aws/config/root "
                "access_key=AKIAEXAMPLE secret_key=examplesecret "
                "region=ap-southeast-2 max_retries=0 "
                "iam_endpoint=http://127.0.0.1:1"
            )
            rotate_out = machine.fail("bao write -f aws/config/rotate-root 2>&1")
            assert "failed to get shared config profile" not in rotate_out, rotate_out
            assert "error calling GetUser" in rotate_out, rotate_out
      ''}

      ${pkgs.lib.optionalString hasGithubPlugin ''
        with subtest("Verify declarative GitHub secrets plugin registration and configuration"):
            gh_plugin_info = json.loads(
                machine.succeed("bao plugin info -version v${openbaoPlugins.secrets-github.version} secret github")
            )
            assert gh_plugin_info["version"] == "v${openbaoPlugins.secrets-github.version}", gh_plugin_info
            assert not gh_plugin_info["builtin"], gh_plugin_info
            machine.succeed("bao secrets enable -path=github github")
            github_info = json.loads(machine.succeed("bao read github/info"))
            assert github_info["data"]["project_name"] == "vault-plugin-secrets-github", github_info
            assert github_info["data"]["build_version"] == "${openbaoPlugins.secrets-github.version}", github_info

            machine.wait_for_open_port(18443)
            machine.succeed("${pkgs.openssl}/bin/openssl genrsa -traditional 2048 > /tmp/test-gh-app.pem 2>/dev/null")
            machine.succeed(
                "bao write github/config app_id=12345 base_url=https://127.0.0.1:18443 prv_key=@/tmp/test-gh-app.pem"
            )
            machine.succeed("rm -f /tmp/test-gh-app.pem")
            gh_cfg = json.loads(machine.succeed("bao read github/config"))
            assert gh_cfg["data"]["prv_key"] == "<configured>", gh_cfg
            machine.succeed("bao write github/permissionset/agent installation_id=42")
      ''}

      with subtest("Verify logrotate service and real audit log rotation"):
          machine.succeed("systemctl start logrotate.service")
          before_inode = machine.succeed("stat -c '%i' /var/log/openbao/audit.log").strip()
          machine.succeed("${pkgs.logrotate}/bin/logrotate -f -s /var/lib/logrotate.status ${nodes.machine.services.logrotate.configFile}")
          machine.wait_until_succeeds("test -s /var/log/openbao/audit.log.1", timeout=15)
          machine.succeed("bao status")
          machine.succeed("bao kv put kv/hosts/test/rotate-check ok=true")
          machine.wait_until_succeeds("test -s /var/log/openbao/audit.log", timeout=15)
          after_inode = machine.succeed("stat -c '%i' /var/log/openbao/audit.log").strip()
          rotated_inode = machine.succeed("stat -c '%i' /var/log/openbao/audit.log.1").strip()
          assert rotated_inode == before_inode, f"rotated inode {rotated_inode} != {before_inode}"
          assert after_inode != before_inode, f"audit.log inode did not change after rotation: {after_inode}"
          assert machine.succeed("stat -c '%a' /var/log/openbao/audit.log").strip() == "600"
          machine.succeed("grep -q 'rotate-check' /var/log/openbao/audit.log")

      with subtest("Trigger JWT refresh and verify initial rendered secret and template"):
          machine.succeed("systemctl start openbao-agent-jwt-refresh.service")
          machine.succeed("test $(systemctl show -p DevicePolicy --value openbao-agent-jwt-refresh.service) = closed")
          machine.succeed("test $(systemctl show -p ProtectProc --value openbao-agent-jwt-refresh.service) = invisible")
          machine.succeed("test $(systemctl show -p ProcSubset --value openbao-agent-jwt-refresh.service) = pid")
          machine.succeed("systemctl cat openbao-agent-jwt-refresh.service | grep -q '^SystemCallFilter=@system-service'")
          machine.succeed('grep -qF -- "--proto \'=https\'" /etc/openbao-https-refresh-script')
          machine.succeed('grep -qF -- "--max-filesize 65536" /etc/openbao-https-refresh-script')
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

          machine.wait_until_succeeds("test -s /run/openbao-secrets/app-json.yaml", timeout=60)
          json_tpl = json.loads(machine.succeed("cat /run/openbao-secrets/app-json.yaml"))
          assert json_tpl == {"token": "initial-secret-value"}, json_tpl
          stat_json = machine.succeed("stat -c '%u:%g:%a' /run/openbao-secrets/app-json.yaml").strip()
          assert stat_json == "1000:1000:640", stat_json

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

      with subtest("Verify automated Raft snapshot backup and snapshot-only JWT role"):
          machine.succeed("test $(systemctl show -p NoNewPrivileges --value openbao-backup.service) = yes")
          machine.succeed("test $(systemctl show -p PrivateTmp --value openbao-backup.service) = yes")
          machine.succeed("test $(systemctl show -p ProtectSystem --value openbao-backup.service) = strict")
          machine.succeed("test $(systemctl show -p ProtectHome --value openbao-backup.service) = yes")
          machine.succeed("test $(systemctl show -p MemorySwapMax --value openbao-backup.service) = 0")
          machine.succeed("test $(systemctl show -p Persistent --value openbao-backup.timer) = yes")
          machine.succeed('grep -qF -- "--proto \'=https\'" /etc/openbao-https-backup-script')

          machine.succeed(
              'printf \'path "sys/storage/raft/snapshot" { capabilities = ["read"] }\\n\' '
              '| bao policy write openbao-snapshot -'
          )
          snapshot_role_cfg = json.dumps({
              "role_type": "jwt",
              "bound_audiences": ["openbao"],
              "bound_claims": {"sub": "test-host"},
              "user_claim": "sub",
              "token_policies": ["openbao-snapshot"],
              "token_ttl": "5m",
              "token_max_ttl": "10m",
              "token_explicit_max_ttl": "10m",
          })
          machine.succeed(f"echo '{snapshot_role_cfg}' | bao write auth/jwt/role/openbao-snapshot -")

          # Confirm the snapshot-only JWT role cannot read KV secrets (HTTP 403).
          login_body = json.dumps({
              "role": "openbao-snapshot",
              "jwt": machine.succeed("cat /run/mock-oidc/test.jwt").strip(),
          })
          snap_token = json.loads(
              machine.succeed(
                  "curl --fail --silent --request POST "
                  "--header 'Content-Type: application/json' "
                  f"--data '{login_body}' "
                  "http://127.0.0.1:8200/v1/auth/jwt/login"
              )
          )["auth"]["client_token"]
          kv_status = machine.succeed(
              "curl --silent --output /dev/null --write-out '%{http_code}' "
              f"--header 'X-Vault-Token: {snap_token}' "
              "http://127.0.0.1:8200/v1/kv/data/hosts/test/app"
          ).strip()
          assert kv_status == "403", f"expected HTTP 403 for snapshot-only token on KV, got {kv_status}"
          machine.succeed(
              "curl --fail --silent --request POST "
              f"--header 'X-Vault-Token: {snap_token}' "
              "http://127.0.0.1:8200/v1/auth/token/revoke-self"
          )

          # Run openbao-backup.service against a local restic repository (twice to cover init + existing repo).
          machine.succeed("install -d -m 0700 /run/openbao-test-backup /var/lib/openbao-test-restic")
          machine.succeed("printf 'test-backup-password\\n' > /run/openbao-test-backup/restic-password")
          machine.succeed("chmod 0400 /run/openbao-test-backup/restic-password")
          machine.succeed("systemctl start openbao-backup.service")
          machine.succeed("systemctl start openbao-backup.service")

          # Temporary Raft snapshot must not remain on disk after exit.
          machine.succeed("test ! -e /run/openbao-backup/openbao.snap")

          # Verify snapshot exists in restic and restores as a valid gzip tar Raft snapshot.
          restic_env = "RESTIC_REPOSITORY=/var/lib/openbao-test-restic RESTIC_PASSWORD=test-backup-password RESTIC_CACHE_DIR=/tmp/restic-test-cache"
          snapshots = json.loads(
              machine.succeed(f"{restic_env} ${pkgs.restic}/bin/restic snapshots --host test-backup-host --tag openbao-raft --json")
          )
          assert len(snapshots) >= 1, snapshots

          machine.succeed("rm -rf /tmp/openbao-restore && mkdir -p /tmp/openbao-restore")
          machine.succeed(
              f"{restic_env} ${pkgs.restic}/bin/restic restore latest "
              "--host test-backup-host --tag openbao-raft --target /tmp/openbao-restore"
          )
          restored = "/tmp/openbao-restore/run/openbao-backup/openbao.snap"
          machine.succeed(f"test -s {restored}")
          machine.succeed(f"${pkgs.gzip}/bin/gzip -t {restored}")
          machine.succeed(f"${pkgs.gnutar}/bin/tar -tzf {restored} | grep -q 'meta.json'")

      ${pkgs.lib.optionalString hasGithubPlugin ''
        with subtest("Verify OpenBao GitHub secrets engine auto-rotation and helper wrappers"):
            machine.wait_until_succeeds("test -s /run/github-agent-tokens/agent", timeout=60)
            stat_dir = machine.succeed("stat -c '%U:%G:%a' /run/github-agent-tokens").strip()
            assert stat_dir == "root:secretgroup:750", stat_dir
            stat_tok = machine.succeed("stat -c '%U:%G:%a' /run/github-agent-tokens/agent").strip()
            assert stat_tok == "root:secretgroup:440", stat_tok

            tok1 = machine.succeed("cat /run/github-agent-tokens/agent").strip()
            assert tok1.startswith("ghs_test_token_"), repr(tok1)

            # Host JWT policy must not allow reading github/config or minting unconstrained github/token.
            host_login = json.dumps({
                "role": "test-host",
                "jwt": machine.succeed("cat /run/mock-oidc/test.jwt").strip(),
            })
            host_token = json.loads(
                machine.succeed(
                    "curl --fail --silent --request POST "
                    "--header 'Content-Type: application/json' "
                    f"--data '{host_login}' "
                    "http://127.0.0.1:8200/v1/auth/jwt/login"
                )
            )["auth"]["client_token"]
            cfg_status = machine.succeed(
                "curl --silent --output /dev/null --write-out '%{http_code}' "
                f"--header 'X-Vault-Token: {host_token}' "
                "http://127.0.0.1:8200/v1/github/config"
            ).strip()
            assert cfg_status == "403", f"expected 403 on github/config, got {cfg_status}"
            raw_tok_status = machine.succeed(
                "curl --silent --output /dev/null --write-out '%{http_code}' "
                "--request POST --header 'Content-Type: application/json' "
                "--data '{\"installation_id\":42}' "
                f"--header 'X-Vault-Token: {host_token}' "
                "http://127.0.0.1:8200/v1/github/token"
            ).strip()
            assert raw_tok_status == "403", f"expected 403 on bare github/token, got {raw_tok_status}"

            # Wait for OpenBao agent to automatically rotate the leased GitHub token before the 12s TTL expires.
            machine.wait_until_succeeds(
                f"test \"$(cat /run/github-agent-tokens/agent)\" != '{tok1}'",
                timeout=40,
            )
            tok2 = machine.succeed("cat /run/github-agent-tokens/agent").strip()
            assert tok2.startswith("ghs_test_token_") and tok2 != tok1, (tok1, tok2)

            # Verify the git credential helper returns the rotated token ONLY for github.com.
            cred_helper = "${
              githubHelpers.mkGitCredentialHelper {
                tokenFile = "/run/github-agent-tokens/agent";
              }
            }"
            gh_cred_out = machine.succeed(
                f"printf 'protocol=https\\nhost=github.com\\n\\n' | {cred_helper} get"
            )
            assert f"password={tok2}" in gh_cred_out and "username=x-access-token" in gh_cred_out, gh_cred_out
            other_cred_out = machine.succeed(
                f"printf 'protocol=https\\nhost=tangled.org\\n\\n' | {cred_helper} get"
            )
            assert other_cred_out == "", repr(other_cred_out)

            # Verify the gh wrapper injects the rotated token into GH_TOKEN on demand.
            mock_gh_wrapper = "${
              githubHelpers.mkGhBinDir {
                gh = pkgs.writeShellScriptBin "gh" ''
                  printf 'GH_TOKEN=%s ARGS=%s\n' "''${GH_TOKEN:-}" "$*"
                '';
                tokenFile = "/run/github-agent-tokens/agent";
              }
            }/bin/gh"
            gh_out = machine.succeed(f"{mock_gh_wrapper} pr list").strip()
            assert gh_out == f"GH_TOKEN={tok2} ARGS=pr list", repr(gh_out)
      ''}
    '';
}
