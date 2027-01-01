{
  config,
  lib,
  pkgs,
  ...
}:
{
  options.my.deploy-rs = {
    enable = lib.mkEnableOption "deploy-rs remote deployment access.";

    authorizedKeys = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "List of authorized SSH public keys for the deploy user.";
    };

    # Desktop-class closures take far too long to compile on hosted runners,
    # so those hosts build their own closure and the runner only copies
    # derivations to them.
    remoteBuild = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Build the deployment closure on the target host instead of the CI runner.";
    };

    githubActions = {
      enable = lib.mkEnableOption "deployment of this host through GitHub Actions.";

      # A host someone may be using interactively should not restart because a
      # pull request was merged, so its deploys are opt-in per merge.
      auto = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Deploy this host on every push to main. When false, deploy it only
          for a merged pull request labelled `deploy:<host>`, or from a manual
          workflow dispatch.
        '';
      };
    };
  };

  config = lib.mkMerge [
    {
      assertions = [
        {
          assertion = !config.my.deploy-rs.githubActions.enable || config.my.deploy-rs.enable;
          message = "my.deploy-rs.githubActions requires my.deploy-rs.enable";
        }
      ];
    }

    (lib.mkIf config.my.deploy-rs.enable {
      assertions = [
        {
          assertion =
            config.my.deploy-rs.authorizedKeys != [ ]
            || (config.my.tailscale.enable && config.my.tailscale.ssh.enable);
          message = "my.deploy-rs.authorizedKeys must contain at least one key unless Tailscale SSH is enabled.";
        }
      ];

      users.groups.deploy = { };

      users.users.deploy = {
        isSystemUser = true;
        group = "deploy";

        shell = pkgs.bashInteractive;

        home = "/var/lib/deploy";
        createHome = true;

        hashedPassword = "!";

        openssh.authorizedKeys.keys = config.my.deploy-rs.authorizedKeys;
      };

      # The Nix daemon must accept unsigned store paths copied by deploy-rs.
      # This is root-equivalent trust, matching the sudo capability below.
      nix.settings.trusted-users = [ "deploy" ];

      security.sudo.extraRules = [
        {
          users = [ "deploy" ];
          commands = [
            {
              command = "ALL";
              options = [ "NOPASSWD" ];
            }
          ];
        }
      ];
    })
  ];
}
