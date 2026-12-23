{
  config,
  secretModules,
  ...
}:
{
  imports = [
    ./hardware-configuration.nix
    secretModules.tailscale
    secretModules.amp
    secretModules.buildkite
    secretModules.opencode
  ];

  config = {
    networking.networkmanager.enable = true;

    # Sam's home.nix is shared by every host, so enable Antigravity here to
    # keep the app and its remote access on this machine only.
    home-manager.users.sam.my.antigravity = {
      enable = true;
      remoteControl.enable = true;
    };

    my = {
      users = [
        "sam"
        "opencode"
      ];
      home-manager.enable = true;

      styling.enable = true;

      gaming.enable = true;

      desktop = {
        enable = true;
        monitors = {
          DP-3 = {
            mode = "2560x1440@239.970";
            width = 2560;
            height = 1440;
            refreshRate = 240;
            scale = 1;
            x = 2560;
            y = 0;
            # FreeSync range is 48-240 Hz over DisplayPort.
            vrr = "on";
          };
          HDMI-A-1 = {
            mode = "2560x1440@144.000";
            width = 2560;
            height = 1440;
            refreshRate = 144;
            scale = 1;
            x = 0;
            y = 0;
          };
        };
      };

      tailscale = {
        enable = true;
        authKeyFile = config.sops.secrets."tailscale-auth-key".path;
      };

      virtualisation.containers.enable = true;

      deploy-rs = {
        enable = true;
        # This host is in use interactively, so it deploys only when a merged
        # pull request asks for it, and it builds its own closure because the
        # desktop closure is far too slow to compile on a hosted runner.
        githubActions = {
          enable = true;
          auto = false;
        };
        remoteBuild = true;
        authorizedKeys = [
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA2FeFN6YQEUr22lJCeuQHcDawLuAPnoizlZLJOwhch4 sam@williscloud.org"
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJYyMM/qTTLsXdPvvfkhdufg9gLYOI2y8d1oDpAgI0ft samjwillis97@gmail.com"
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIK+XxL2uM1FT0dR3T5cOJxJd+9luPMctdZd+O2LlJsRk sam@Sams-MacBook-Air.local"
          # Deploy RS
          "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJZUYj/cMiEqPoxH7Uut5VS9Phl2dtCWMOxKf8YyCuY/ sam@williscloud.org"
        ];
      };

      amp = {
        enable = true;
        runner = {
          enable = true;
          desktop.enable = true;
          apiKeyFile = config.sops.secrets."amp-api-key".path;
          githubTokenFile = config.sops.secrets."amp-github-token".path;
        };
      };

      buildkite = {
        enable = true;
        tokenFile = config.sops.secrets."buildkite-agent-token".path;
        agents.desktop.tags = {
          queue = "linux-selfhosted";
          host = "personal-desktop";
        };
      };

      opencode = {
        enable = true;
        # Bind all interfaces and let the firewall control reachability:
        # tailscale0 is trusted, while the LAN stays blocked because
        # openFirewall is off. Do not bind a Tailscale address here; it can
        # change, and a wildcard bind has no boot-order dependency on it.
        hostname = "0.0.0.0";
        passwordFile = config.sops.secrets."opencode-server-password".path;
        githubTokenFile = config.sops.secrets."opencode-github-token".path;
        environmentFile = config.sops.secrets."opencode-env".path;
      };

    };
  };
}
