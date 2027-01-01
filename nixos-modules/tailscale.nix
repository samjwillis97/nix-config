{ lib, config, ... }:
let
  cfg = config.my.tailscale;
in
{
  options.my.tailscale = {
    enable = lib.mkEnableOption "Enable tailscale VPN";

    exitNode = {
      enable = lib.mkEnableOption "Enable exit node functionality";
    };

    ssh = {
      enable = lib.mkEnableOption "Enable Tailscale SSH";
    };

    tags = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Tailscale ACL tags to advertise on enrollment (for example [ \"tag:server\" ]).";
      example = [ "tag:server" ];
    };

    trustedInterface = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Trust `tailscale0` in the host firewall. Defaults to false because
        Tailscale ACLs are active and hosts open explicit per-interface
        `tailscale0` ports as defense-in-depth.
      '';
    };

    authKeyFile = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.oneOf [
          lib.types.path
          lib.types.str
        ]
      );
      default = null;
      description = "Optional file containing a Tailscale enrollment auth key.";
      example = "/var/lib/myKey";
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        services.tailscale = {
          enable = true;
          extraSetFlags = lib.optional cfg.ssh.enable "--ssh";
          extraUpFlags = lib.optional (cfg.tags != [ ]) (
            "--advertise-tags=" + lib.concatStringsSep "," cfg.tags
          );
        }
        // lib.optionalAttrs (cfg.authKeyFile != null) {
          inherit (cfg) authKeyFile;
        };

        networking.firewall = {
          enable = true;
          trustedInterfaces = lib.optional cfg.trustedInterface "tailscale0";
          allowedUDPPorts = [ config.services.tailscale.port ];
          checkReversePath = "loose";
        };
      }
      (lib.mkIf cfg.exitNode.enable {
        services.tailscale.useRoutingFeatures = "server";
      })
    ]
  );
}
