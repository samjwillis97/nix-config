{ pkgs, ... }:
let
  system = pkgs.stdenv.hostPlatform.system;

  # Minimal stand-in for the OpenCode v2 CLI. It records how the service
  # invoked it, which lets the test verify the arguments, the working
  # directory, the credential staging, and the inherited environment without
  # running the real agent.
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
  assertionConfig =
    opencode:
    (import (pkgs.path + "/nixos/lib/eval-config.nix") {
      inherit system;
      specialArgs = {
        inputs = fakeInputs;
      };
      modules = [
        ./default.nix
        testUser
        { my.opencode = opencode; }
      ];
    }).config;

  # Count failed assertions without forcing their messages: nixpkgs has
  # assertion messages that are only valid when the assertion passes.
  failedAssertions =
    opencode:
    builtins.length (
      builtins.filter (assertion: !assertion.assertion) (assertionConfig opencode).assertions
    );

  loopbackFailures = failedAssertions { enable = true; };
  nonLoopbackFailures = failedAssertions {
    enable = true;
    hostname = "0.0.0.0";
  };
  defaultServicePort = (assertionConfig { enable = true; }).my.opencode.servicePort;
in
# A non-loopback bind without a password must add exactly one failed assertion.
assert nonLoopbackFailures == loopbackFailures + 1;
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
        ];

        my.opencode = {
          enable = true;
          package = fakeOpenCode;
          servicePort = 61001;
          extraReadWritePaths = [ "/var/lib/opencode-extra" ];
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
