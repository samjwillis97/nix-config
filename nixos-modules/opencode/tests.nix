{ pkgs, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;

  # Minimal stand-in for the OpenCode v2 CLI. It records how the service
  # invoked it, which lets the test verify the arguments, the working
  # directory, the credential staging, and the inherited environment without
  # running the real agent.
  checkNetworkIsolation = pkgs.writeText "opencode-check-network-isolation.py" ''
    import errno
    import socket


    def check_blocked(host, port, expected_errnos, allow_timeout=False):
        s = socket.socket()
        s.settimeout(1)
        try:
            s.connect((host, port))
        except TimeoutError:
            if not allow_timeout:
                raise AssertionError(f"{host}:{port} unexpectedly timed out")
        except OSError as e:
            assert e.errno in expected_errnos, (
                f"{host}:{port} raised unexpected errno {e.errno}: {e}"
            )
        else:
            raise AssertionError(f"{host}:{port} unexpectedly succeeded")
        finally:
            s.close()


    check_blocked("127.0.0.1", 8200, {errno.ECONNREFUSED})
    # Depending on kernel/BPF path, cgroup IPAddressDeny returns EPERM/EACCES or drops packets (timeout).
    check_blocked("100.64.0.1", 4096, {errno.EPERM, errno.EACCES}, allow_timeout=True)
    check_blocked("100.64.0.1", 8200, {errno.EPERM, errno.EACCES}, allow_timeout=True)

    with socket.create_connection(("127.0.0.1", 4096), timeout=2):
        pass
  '';

  isolationFixtureServer = pkgs.writeText "opencode-isolation-fixtures.py" ''
    import socket
    import threading


    def serve(addr, port):
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind((addr, port))
        s.listen(16)
        while True:
            c, _ = s.accept()
            c.close()


    for target in [
        ("127.0.0.1", 8200),
        ("127.0.0.1", 4096),
        ("100.64.0.1", 4096),
        ("100.64.0.1", 8200),
    ]:
        threading.Thread(target=serve, args=target, daemon=True).start()
    threading.Event().wait()
  '';

  waitIsolationFixtures = pkgs.writeText "opencode-isolation-fixtures-wait.py" ''
    import socket
    import time

    for target in [
        ("127.0.0.1", 8200),
        ("127.0.0.1", 4096),
        ("100.64.0.1", 4096),
        ("100.64.0.1", 8200),
    ]:
        for _ in range(100):
            try:
                with socket.create_connection(target, timeout=0.5):
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise RuntimeError(f"fixture listener {target} did not become ready")
  '';

  fakeOpenCode =
    (pkgs.writeShellScriptBin "opencode2" ''
      set -eu

      # The module sets the managed service port before starting the server.
      # Record that request without starting the fake service.
      if [ "$1" = "service" ] && [ "$2" = "set" ] && [ "$3" = "port" ]; then
        mkdir -p "''${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
        printf '{"port":%s}\n' "$4" > "''${XDG_CONFIG_HOME:-$HOME/.config}/opencode/service.json"
        exit 0
      fi

      printf '%s\n' "$@" > "$HOME/opencode-server-arguments"
      printf '%s' "''${OPENCODE_SERVER_PASSWORD:-}" > "$HOME/opencode-server-password-seen"
      env > "$HOME/opencode-server-environment"

      # Verify protected host paths are inaccessible inside the service sandbox.
      for path in \
        /run/secrets/opencode-host-readable \
        /run/secrets.d/opencode-host-readable \
        /run/openbao-secrets/opencode-host-readable \
        /run/openbao-agent/opencode-host-readable \
        /var/lib/deploy/opencode-host-readable \
        /var/lib/openbao/opencode-host-readable \
        /var/lib/openbao-bootstrap/opencode-host-readable \
        /var/lib/ts-whois-jwt/opencode-host-readable \
        /var/log/openbao/opencode-host-readable \
        /data/opencode-host-readable \
        /var/lib/supernote/opencode-host-readable \
        /var/lib/supernote-opc/opencode-host-readable \
        /var/lib/supernote-bridge/opencode-host-readable \
        /var/lib/actual/opencode-host-readable \
        /var/lib/postgresql/opencode-host-readable \
        /var/lib/jellyfin/opencode-host-readable \
        /var/lib/decypharr/opencode-host-readable \
        /var/lib/victorialogs/opencode-host-readable; do
        test ! -r "$path"
      done

      # Verify per-UID loopback isolation and cgroup Tailscale egress denial.
      if [ "''${OPENCODE_TEST_NETWORK_ISOLATION:-0}" = "1" ]; then
        ${pkgs.python3}/bin/python3 ${checkNetworkIsolation}
      fi

      touch "$HOME/opencode-server-started"
      exec ${pkgs.coreutils}/bin/sleep infinity
    '').overrideAttrs
      (old: {
        meta = (old.meta or { }) // {
          mainProgram = "opencode2";
        };
      });

  fakeInputs = {
    "llm-agents".packages.${system}.opencode2 = fakeOpenCode;
  };

  # The production account is defined by users/opencode/default.nix and
  # selected through my.users. The module test supplies the same account
  # because it imports only the NixOS module.
  testUser = {
    users.users.opencode = {
      isSystemUser = true;
      group = "opencode";
      home = "/var/lib/opencode";
      createHome = true;
      shell = pkgs.bashInteractive;
      hashedPassword = "!";
    };
  };

  # Evaluate the module in a throwaway NixOS configuration so the test can
  # inspect an assertion that an invalid host must reject without tripping
  # the assertion while evaluating the test itself.
  assertionConfigWith =
    extraModule: opencode:
    (import (pkgs.path + "/nixos/lib/eval-config.nix") {
      inherit system;
      specialArgs = {
        inputs = fakeInputs;
      };
      modules = [
        ./default.nix
        testUser
        extraModule
        { my.opencode = opencode; }
      ];
    }).config;

  assertionConfig = assertionConfigWith { };

  # Count failed assertions without forcing their messages: nixpkgs has
  # assertion messages that are only valid when the assertion passes.
  failedAssertionsWith =
    extraModule: opencode:
    builtins.length (
      builtins.filter (assertion: !assertion.assertion)
        (assertionConfigWith extraModule opencode).assertions
    );

  failedAssertions = failedAssertionsWith { };

  loopbackFailures = failedAssertions { enable = true; };
  nonLoopbackFailures = failedAssertions {
    enable = true;
    hostname = "0.0.0.0";
  };
  tailscaleServeNoTailscaleFailures = failedAssertions {
    enable = true;
    passwordFile = "/etc/opencode-password";
    tailscaleServe.enable = true;
  };
  tailscaleServeNoPasswordFailures = failedAssertionsWith { services.tailscale.enable = true; } {
    enable = true;
    tailscaleServe.enable = true;
  };
  tailscaleServeNonLoopbackFailures = failedAssertionsWith { services.tailscale.enable = true; } {
    enable = true;
    hostname = "0.0.0.0";
    passwordFile = "/etc/opencode-password";
    tailscaleServe.enable = true;
  };
  tailscaleServeValidConfig = assertionConfigWith { services.tailscale.enable = true; } {
    enable = true;
    passwordFile = "/etc/opencode-password";
    tailscaleServe.enable = true;
  };
  tailscaleServeValidFailures = builtins.length (
    builtins.filter (assertion: !assertion.assertion) tailscaleServeValidConfig.assertions
  );
  tailscaleServeUnit = tailscaleServeValidConfig.systemd.services.opencode-tailscale-serve;
  defaultServicePort = (assertionConfig { enable = true; }).my.opencode.servicePort;
in
# A non-loopback bind without a password must add exactly one failed assertion.
assert nonLoopbackFailures == loopbackFailures + 1;
# tailscaleServe requires services.tailscale.enable, passwordFile, and loopback hostname.
assert tailscaleServeNoTailscaleFailures == loopbackFailures + 1;
assert tailscaleServeNoPasswordFailures == loopbackFailures + 1;
assert tailscaleServeNonLoopbackFailures == loopbackFailures + 1;
assert tailscaleServeValidFailures == loopbackFailures;
assert tailscaleServeUnit.serviceConfig.TimeoutStartSec == "60s";
assert pkgs.lib.hasInfix "serve --bg '--https=4096' http://127.0.0.1:4096"
  tailscaleServeUnit.serviceConfig.ExecStart;
assert pkgs.lib.hasInfix "serve --https=4096 off" tailscaleServeUnit.serviceConfig.ExecStop;
# The system server must stay off the CLI's default background service port.
assert defaultServicePort == 61000;
pkgs.testers.runNixOSTest {
  name = "opencode-server";

  nodes = {
    # Verify the dedicated account, the service environment, hardening, and
    # the default loopback bind. Static assertions catch a regression during
    # evaluation; the script checks the deployed unit.
    machine =
      { config, ... }:
      {
        imports = [
          ./default.nix
          testUser
        ];

        _module.args.inputs = fakeInputs;

        systemd.tmpfiles.rules = [
          "d /var/lib/opencode-extra 0700 opencode opencode - -"
          "d /run/secrets 0755 root root - -"
          "f /run/secrets/opencode-host-readable 0444 root root - synthetic"
          "d /run/secrets.d 0755 root root - -"
          "f /run/secrets.d/opencode-host-readable 0444 root root - synthetic"
          "d /run/openbao-secrets 0755 root root - -"
          "f /run/openbao-secrets/opencode-host-readable 0444 root root - synthetic"
          "d /run/openbao-agent 0755 root root - -"
          "f /run/openbao-agent/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/deploy 0755 root root - -"
          "f /var/lib/deploy/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/openbao 0755 root root - -"
          "f /var/lib/openbao/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/openbao-bootstrap 0755 root root - -"
          "f /var/lib/openbao-bootstrap/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/ts-whois-jwt 0755 root root - -"
          "f /var/lib/ts-whois-jwt/opencode-host-readable 0444 root root - synthetic"
          "d /var/log/openbao 0755 root root - -"
          "f /var/log/openbao/opencode-host-readable 0444 root root - synthetic"
          "d /data 0755 root root - -"
          "f /data/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/supernote 0755 root root - -"
          "f /var/lib/supernote/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/supernote-opc 0755 root root - -"
          "f /var/lib/supernote-opc/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/supernote-bridge 0755 root root - -"
          "f /var/lib/supernote-bridge/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/actual 0755 root root - -"
          "f /var/lib/actual/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/postgresql 0755 root root - -"
          "f /var/lib/postgresql/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/jellyfin 0755 root root - -"
          "f /var/lib/jellyfin/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/decypharr 0755 root root - -"
          "f /var/lib/decypharr/opencode-host-readable 0444 root root - synthetic"
          "d /var/lib/victorialogs 0755 root root - -"
          "f /var/lib/victorialogs/opencode-host-readable 0444 root root - synthetic"
        ];

        systemd.services = {
          opencode-isolation-fixtures = {
            wantedBy = [ "multi-user.target" ];
            before = [ "opencode-server.service" ];
            after = [
              "network.target"
              "firewall.service"
            ];
            requires = [ "firewall.service" ];
            serviceConfig = {
              ExecStart = pkgs.writeShellScript "opencode-isolation-fixtures" ''
                set -eu
                ${pkgs.iproute2}/bin/ip addr add 100.64.0.1/32 dev lo 2>/dev/null || true
                exec ${pkgs.python3}/bin/python3 ${isolationFixtureServer}
              '';
              ExecStartPost = "${pkgs.python3}/bin/python3 ${waitIsolationFixtures}";
            };
          };
          opencode-server = {
            requires = [ "opencode-isolation-fixtures.service" ];
            after = [ "opencode-isolation-fixtures.service" ];
          };
        };

        my.opencode = {
          enable = true;
          package = fakeOpenCode;
          servicePort = 61001;
          extraReadWritePaths = [ "/var/lib/opencode-extra" ];
          extraEnvironment.OPENCODE_TEST_NETWORK_ISOLATION = "1";
        };

        assertions = [
          {
            assertion = config.users.users ? opencode && config.users.groups ? opencode;
            message = "The test account and the module-owned group must exist.";
          }
          {
            assertion =
              config.systemd.services.opencode-server.serviceConfig.User == "opencode"
              && config.systemd.services.opencode-server.serviceConfig.Group == "opencode";
            message = "The OpenCode service must run as the dedicated account.";
          }
          {
            assertion = config.systemd.services.opencode-server.environment.HOME == "/var/lib/opencode";
            message = "The OpenCode service HOME must be the state directory.";
          }
          {
            assertion = config.users.users.opencode.home == config.my.opencode.stateDir;
            message = "my.opencode.stateDir must match the account home.";
          }
          {
            assertion = !(config.systemd.services.opencode-server.environment ? OPENCODE_CONFIG);
            message = "The service must read Home Manager's config instead of OPENCODE_CONFIG.";
          }
          {
            assertion = builtins.elem "home-manager-opencode.service" config.systemd.services.opencode-server.after;
            message = "The OpenCode service must start after Home Manager's activation.";
          }
          {
            assertion = builtins.elem "/etc/profiles/per-user/opencode" config.systemd.services.opencode-server.path;
            message = "The service PATH must include the Home Manager profile.";
          }
          {
            assertion = config.systemd.services.opencode-server.serviceConfig.ProtectHome == true;
            message = "The OpenCode service must protect home directories.";
          }
          {
            assertion = config.systemd.services.opencode-server.serviceConfig.ProtectSystem == "strict";
            message = "The OpenCode service must mount the system read-only.";
          }
          {
            assertion = builtins.elem "/var/lib/opencode" config.systemd.services.opencode-server.serviceConfig.ReadWritePaths;
            message = "The state directory must stay writable under ProtectSystem=strict.";
          }
          {
            assertion = builtins.elem "/var/lib/opencode-extra" config.systemd.services.opencode-server.serviceConfig.ReadWritePaths;
            message = "extraReadWritePaths must be passed through to ReadWritePaths.";
          }
          {
            assertion = config.my.opencode.servicePort == 61001;
            message = "servicePort must be passed through to the managed service configuration.";
          }
          {
            assertion = config.systemd.services.opencode-server.environment ? GIT_CONFIG_GLOBAL;
            message = "The OpenCode service must always select a generated gitconfig.";
          }
          {
            assertion =
              config.systemd.services.opencode-server.environment.GH_CONFIG_DIR == "/var/lib/opencode/.config/gh";
            message = "The OpenCode service must keep GitHub CLI state inside the state directory.";
          }
        ];
      };

    # Verify a GitHub token becomes a credential exported as GH_TOKEN and
    # enables the credential helper and URL rewrites in the gitconfig.
    github =
      { config, ... }:
      {
        imports = [
          ./default.nix
          testUser
        ];

        _module.args.inputs = fakeInputs;

        environment.etc."opencode-github-token".text = "synthetic-github-token\n";

        my.opencode = {
          enable = true;
          package = fakeOpenCode;
          githubTokenFile = "/etc/opencode-github-token";
        };

        assertions = [
          {
            assertion = builtins.elem "github-token:/etc/opencode-github-token" config.systemd.services.opencode-server.serviceConfig.LoadCredential;
            message = "githubTokenFile must be staged as the github-token systemd credential.";
          }
        ];
      };

    # Verify a password file and an environment file become runtime systemd
    # inputs rather than values baked into the Nix store.
    secured =
      { config, ... }:
      {
        imports = [
          ./default.nix
          testUser
        ];

        _module.args.inputs = fakeInputs;

        environment.etc = {
          "opencode-password".text = "synthetic-opencode-password\n";
          "opencode.env".text = "ANTHROPIC_API_KEY=synthetic-anthropic-key\n";
        };

        my.opencode = {
          enable = true;
          package = fakeOpenCode;
          passwordFile = "/etc/opencode-password";
          environmentFile = "/etc/opencode.env";
        };

        assertions = [
          {
            assertion =
              config.systemd.services.opencode-server.serviceConfig.EnvironmentFile == [ "/etc/opencode.env" ];
            message = "environmentFile must be rendered as a systemd EnvironmentFile entry.";
          }
        ];
      };

    # Verify the disabled module contributes no service or group and does not
    # create the account; the account belongs to users/opencode/default.nix.
    disabled =
      { config, ... }:
      {
        imports = [ ./default.nix ];

        _module.args.inputs = fakeInputs;

        assertions = [
          {
            assertion =
              !(config.systemd.services ? opencode-server)
              && !(config.users.users ? opencode)
              && !(config.users.groups ? opencode);
            message = "Disabled OpenCode must not define the service, account, or group.";
          }
        ];
      };
  };

  testScript = ''
    machine.start()
    machine.wait_for_unit("opencode-server.service")
    machine.wait_until_succeeds("test -e /var/lib/opencode/opencode-server-started", timeout=30)
    machine.succeed("id opencode")
    machine.succeed("getent group opencode")
    machine.succeed("test $(systemctl show -p User --value opencode-server.service) = opencode")
    machine.succeed("test $(systemctl show -p Group --value opencode-server.service) = opencode")
    machine.succeed("test $(systemctl show -p WorkingDirectory --value opencode-server.service) = /var/lib/opencode/workspace")
    machine.succeed("test $(stat -c %U /var/lib/opencode/workspace) = opencode")
    machine.succeed("test -d /var/lib/opencode")
    machine.succeed("systemctl show -p After --value opencode-server.service | grep -F 'home-manager-opencode.service'")
    machine.succeed("grep -F '/etc/profiles/per-user/opencode/bin' /var/lib/opencode/opencode-server-environment")
    machine.succeed("! grep -q '^OPENCODE_CONFIG=' /var/lib/opencode/opencode-server-environment")
    machine.succeed("grep -Fx serve /var/lib/opencode/opencode-server-arguments")
    machine.succeed("grep -Fx -- '--hostname' /var/lib/opencode/opencode-server-arguments")
    machine.succeed("grep -Fx -- '--port' /var/lib/opencode/opencode-server-arguments")
    machine.succeed("grep -Fx -- '127.0.0.1' /var/lib/opencode/opencode-server-arguments")
    machine.succeed("grep -Fx -- '4096' /var/lib/opencode/opencode-server-arguments")
    machine.succeed("grep -F '\"port\":61001' /var/lib/opencode/.config/opencode/service.json")
    machine.succeed("systemctl show -p ExecStartPre --value opencode-server.service | grep -F 'opencode-service-port'")
    machine.succeed("test $(systemctl show -p ProtectHome --value opencode-server.service) = yes")
    machine.succeed("test $(systemctl show -p ProtectSystem --value opencode-server.service) = strict")
    machine.succeed("systemctl show -p IPAddressDeny --value opencode-server.service | grep -F '100.64.0.0/10'")
    machine.succeed("systemctl show -p IPAddressDeny --value opencode-server.service | grep -F 'fd7a:115c:a1e0::/48'")
    machine.succeed("${pkgs.python3}/bin/python3 -c 'import socket; socket.create_connection((\"127.0.0.1\", 8200), 2).close(); socket.create_connection((\"100.64.0.1\", 4096), 2).close()'")
    machine.succeed("systemctl cat opencode-server.service | grep -F 'ReadWritePaths=/var/lib/opencode'")
    machine.succeed("systemctl cat opencode-server.service | grep -F '/var/lib/opencode-extra'")
    machine.succeed("test $(stat -c %U /var/lib/opencode-extra) = opencode")
    machine.succeed("! systemctl cat opencode-server.service | grep -q '^LoadCredential='")
    machine.succeed("test -z \"$(systemctl show -p EnvironmentFiles --value opencode-server.service)\"")
    machine.succeed("test ! -s /var/lib/opencode/opencode-server-password-seen")
    machine.succeed("! grep -q '^OPENCODE_SERVER_PASSWORD=' /var/lib/opencode/opencode-server-environment")
    machine.succeed("! grep -q '^GH_TOKEN=' /var/lib/opencode/opencode-server-environment")
    machine.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F '[user]' \"$gitConfig\"")
    machine.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F 'name = opencode' \"$gitConfig\"")
    machine.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F 'email = opencode@localhost' \"$gitConfig\"")
    machine.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); ! grep -q 'helper = ' \"$gitConfig\"")
    machine.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); ! grep -q '\\[credential' \"$gitConfig\"")

    github.start()
    github.wait_for_unit("opencode-server.service")
    github.wait_until_succeeds("test -e /var/lib/opencode/opencode-server-started", timeout=30)
    github.succeed("grep -Fx 'GH_TOKEN=synthetic-github-token' /var/lib/opencode/opencode-server-environment")
    github.succeed("systemctl cat opencode-server.service | grep -F 'LoadCredential=github-token:/etc/opencode-github-token'")
    github.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F 'helper = !' \"$gitConfig\"")
    github.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F 'insteadOf = git@github.com:' \"$gitConfig\"")
    github.succeed("gitConfig=$(grep '^GIT_CONFIG_GLOBAL=' /var/lib/opencode/opencode-server-environment | cut -d= -f2-); grep -F 'insteadOf = ssh://git@github.com/' \"$gitConfig\"")
    github.succeed("! systemctl cat opencode-server.service | grep -F synthetic-github-token")

    secured.start()
    secured.wait_for_unit("opencode-server.service")
    secured.wait_until_succeeds("test -e /var/lib/opencode/opencode-server-started", timeout=30)
    secured.succeed("test $(cat /var/lib/opencode/opencode-server-password-seen) = synthetic-opencode-password")
    secured.succeed("systemctl cat opencode-server.service | grep -F 'LoadCredential=opencode-server-password:/etc/opencode-password'")
    secured.succeed("systemctl show -p EnvironmentFiles --value opencode-server.service | grep -F '/etc/opencode.env'")
    secured.succeed("grep -Fx 'ANTHROPIC_API_KEY=synthetic-anthropic-key' /var/lib/opencode/opencode-server-environment")
    secured.succeed("! systemctl cat opencode-server.service | grep -F synthetic-opencode-password")
    secured.succeed("! systemctl cat opencode-server.service | grep -F synthetic-anthropic-key")
  '';
}
