{
  pkgs,
  inputs,
  config,
  lib,
  osConfig ? null,
  ...
}:
let
  cfg = config.my.antigravity;
  llmAgentsPackages = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
  cliPackage = llmAgentsPackages.antigravity-cli;
  cliExecutable = lib.getExe cliPackage;

  # The CLI lives in the read-only Nix store, so its self-updater cannot work.
  updateEnvironment = {
    AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  };

  graphicalSessionTarget = "graphical-session.target";
in
{
  options.my.antigravity = {
    enable = lib.mkEnableOption "the Google Antigravity CLI and desktop app";

    # Headless accounts can use the CLI without the GUI closure.
    desktop.enable = lib.mkOption {
      type = lib.types.bool;
      default = config.my.desktop.enable;
      defaultText = lib.literalExpression "config.my.desktop.enable";
      description = "Install the Antigravity desktop app.";
    };

    remoteControl = {
      enable = lib.mkEnableOption ''
        the Antigravity Remote Control daemon, which lets the web and mobile
        apps signed in to the same Google account drive this machine
      '';

      name = lib.mkOption {
        type = lib.types.str;
        default = if osConfig != null then osConfig.networking.hostName else "";
        defaultText = lib.literalExpression "osConfig.networking.hostName";
        description = "Instance name shown in the Remote Control device list.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        home.packages = [
          cliPackage
        ]
        ++ lib.optional cfg.desktop.enable llmAgentsPackages.antigravity-hub;

        home.sessionVariables = updateEnvironment;
      }

      (lib.mkIf cfg.remoteControl.enable {
        assertions = [
          {
            assertion = pkgs.stdenv.hostPlatform.isLinux;
            message = "my.antigravity.remoteControl.enable requires Linux with systemd.";
          }
          {
            assertion = cfg.remoteControl.name != "";
            message = "my.antigravity.remoteControl.name must not be empty.";
          }
        ];

        # The daemon inherits its environment from the systemd user manager.
        systemd.user.sessionVariables = updateEnvironment;

        # `agy remote-control start` writes and starts its own user unit,
        # antigravity-cli-daemon.service, which names the CLI by store path.
        # Registering through this unit refreshes that path on every upgrade.
        systemd.user.services.antigravity-remote-control = {
          Unit = {
            Description = "Register the Antigravity Remote Control daemon";
            # The CLI reads its sign-in from the login keyring, which is only
            # unlocked once the graphical session starts.
            After = [ graphicalSessionTarget ];
            PartOf = [ graphicalSessionTarget ];
          };

          Service = {
            Type = "oneshot";
            RemainAfterExit = true;
            Environment = [ "PATH=${lib.makeBinPath [ pkgs.systemd ]}" ];
            # The "-" prefix ignores failure: registration fails until the
            # first interactive sign-in, which must not fail activation.
            ExecStart = "-${cliExecutable} remote-control start --session --name ${lib.escapeShellArg cfg.remoteControl.name}";
            ExecStop = "-${cliExecutable} remote-control stop";
          };

          Install.WantedBy = [ graphicalSessionTarget ];
        };
      })
    ]
  );
}
