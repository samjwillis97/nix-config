{
  config,
  inputs,
  lib,
  secretModules,
  ...
}:
{
  imports = [
    ./hardware-configuration.nix
    secretModules.tailscale
    (inputs.nixpkgs + "/nixos/modules/virtualisation/qemu-vm.nix")
  ];

  config = {
    # qemu-vm boots the kernel directly unless useBootLoader is enabled.
    boot.loader = {
      grub.enable = lib.mkForce false;
      efi.canTouchEfiVariables = lib.mkForce false;
      systemd-boot.enable = lib.mkForce false;
    };

    my = {
      users = [ "sam" ];
      home-manager.enable = true;

      styling.enable = true;

      desktop.enable = true;

      openbao.agent = {
        enable = true;
        address = "https://teeny.tailfba7c.ts.net";
        auth.jwt.tokenUrl = "https://ts-whois-jwt.tailfba7c.ts.net/token?format=raw&aud=openbao";
        secrets = {
          "cloudflared-token" = {
            secretPath = "hosts/staging-vm/cloudflared";
            key = "token";
            restartUnits = [ "cloudflared-tunnel.service" ];
          };
          "jellyfin/api-key" = {
            secretPath = "shared/media/jellyfin";
            key = "api-key";
          };
          "jellyfin/admin-password" = {
            secretPath = "shared/media/jellyfin";
            key = "admin-password";
          };
          "xtream/base-url" = {
            secretPath = "shared/media/xtream";
            key = "base-url";
          };
          "xtream/username" = {
            secretPath = "shared/media/xtream";
            key = "username";
          };
          "xtream/password" = {
            secretPath = "shared/media/xtream";
            key = "password";
          };
        };
      };

      media = {
        enable = false;

        jellyfin = {
          enable = true;
          apiKeyFile = config.my.openbao.agent.secrets."jellyfin/api-key".path;
          adminPasswordFile = config.my.openbao.agent.secrets."jellyfin/admin-password".path;
          openFirewall = true;
          ingress.enable = true;

          xtream = {
            baseUrlFile = config.my.openbao.agent.secrets."xtream/base-url".path;
            usernameFile = config.my.openbao.agent.secrets."xtream/username".path;
            passwordFile = config.my.openbao.agent.secrets."xtream/password".path;

            channels = {
              "234" = [
                "441368"
                "441313"
                "441312"
                "441311"
                "441310"
                "441309"
                "441308"
                "441307"
                "441306"
                "441305"
                "441304"
                "441360"
                "441302"
                "441301"
              ];

              "303" = [
                "588072"
                "588070"
                "588067"
                "588066"
                "2043935"
                "588063"
                "707004"
                "1744758"
              ];

              "1731" = [
                "1290246"
                "1290245"
                "1290247"
                "1290248"
              ];

              "1984" = [
                "1537642"
                "1537641"
                "1537640"
                "1537637"
              ];
            };
          };
        };
      };

      tailscale = {
        enable = true;
        authKeyFile = config.sops.secrets."tailscale-auth-key".path;
      };

      virtualisation.containers.enable = false;

      deploy-rs = {
        enable = true;
        authorizedKeys = [
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA2FeFN6YQEUr22lJCeuQHcDawLuAPnoizlZLJOwhch4 sam@williscloud.org"
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJYyMM/qTTLsXdPvvfkhdufg9gLYOI2y8d1oDpAgI0ft samjwillis97@gmail.com"
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK+XxL2uM1FT0dR3T5cOJxJd+9luPMctdZd+O2LlJsRk sam@Sams-MacBook-Air.local"
        ];
      };
    };
  };

}
