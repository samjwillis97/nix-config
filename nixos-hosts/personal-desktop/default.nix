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

    my = {
      users = [ "sam" ];
      dix.enable = true;
      home-manager.enable = true;

      styling.enable = true;

      gaming.enable = true;

      desktop = {
        enable = true;
        monitors = {
          DP-3 = {
            mode = "2560x1440@180.002";
            width = 2560;
            height = 1440;
            refreshRate = 180;
            scale = 1;
            x = 2560;
            y = 0;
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
        # CI deploys only teeny; keep this host as a manual deploy target.
        githubActions.enable = false;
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
        githubTokenFile = config.sops.secrets."opencode-github-token".path;
        environmentFile = config.sops.secrets."opencode-env".path;

        # Headless server, so each MCP server authenticates with a token
        # from the environment file instead of an interactive OAuth flow.
        settings = {
          "$schema" = "https://opencode.ai/config.json";
          mcp = {
            posthog = {
              type = "remote";
              url = "https://mcp.posthog.com/mcp";
              headers.Authorization = "Bearer {env:POSTHOG_API_KEY}";
            };
            supabase = {
              type = "remote";
              url = "https://mcp.supabase.com/mcp?read_only=true";
              headers.Authorization = "Bearer {env:SUPABASE_ACCESS_TOKEN}";
            };
            fastmail = {
              type = "remote";
              url = "https://api.fastmail.com/mcp";
              headers.Authorization = "Bearer {env:FASTMAIL_API_TOKEN}";
            };
          };
        };
      };

    };
  };
}
