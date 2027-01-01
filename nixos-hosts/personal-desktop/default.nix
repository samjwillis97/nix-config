{
  config,
  ...
}:
{
  imports = [
    ./hardware-configuration.nix
  ];

  config = {
    networking = {
      networkmanager.enable = true;
      # Keep opencode-server (0.0.0.0:4096) reachable from group:admin over
      # Tailscale while tailscale0 stays untrusted and LAN remains blocked.
      firewall.interfaces.tailscale0.allowedTCPPorts = [ 4096 ];
    };

    # Enable 1Password CLI/GUI system-wide for native polkit and SSH agent integration.
    programs._1password.enable = true;
    programs._1password-gui = {
      enable = true;
      polkitPolicyOwners = [ "sam" ];
    };

    # Sam's home.nix is shared by every host, so enable Antigravity,
    # Tangled SSH auth, and the read-only Home Assistant MCP proxy here.
    home-manager.users.sam.my = {
      antigravity = {
        enable = true;
        remoteControl.enable = true;
      };
      git.authentication.tangled = {
        enable = true;
        keyFile = config.my.openbao.agent.secrets."tangled-ssh-key".path;
      };
      homeAssistantMcp = {
        enable = true;
        urlFile = config.my.openbao.agent.secrets."homeassistant-mcp-url".path;
      };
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
        ssh.enable = true;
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
      };

      openbao.agent = {
        enable = true;
        address = "https://teeny.tailfba7c.ts.net";
        auth.jwt.tokenUrl = "https://ts-whois-jwt.tailfba7c.ts.net/token?format=raw&aud=openbao";
        secrets = {
          "tangled-ssh-key" = {
            secretPath = "shared/development/tangled";
            key = "private-key";
            owner = "sam";
            group = "users";
            mode = "0400";
          };
          "amp-api-key" = {
            secretPath = "hosts/personal-desktop/amp";
            key = "api-key";
            restartUnits = [ "amp-runner.service" ];
          };
          "amp-github-token" = {
            secretPath = "hosts/personal-desktop/amp";
            key = "github-token";
            restartUnits = [ "amp-runner.service" ];
          };
          "opencode-server-password" = {
            secretPath = "hosts/personal-desktop/opencode";
            key = "server-password";
            restartUnits = [ "opencode-server.service" ];
          };
          "opencode-github-token" = {
            secretPath = "hosts/personal-desktop/opencode";
            key = "github-token";
            restartUnits = [ "opencode-server.service" ];
          };
          "opencode-env" = {
            secretPath = "hosts/personal-desktop/opencode";
            key = "env";
            restartUnits = [ "opencode-server.service" ];
          };
          "homeassistant-mcp-url" = {
            secretPath = "shared/homeassistant/mcp";
            key = "url";
            owner = "sam";
            group = "users";
            mode = "0400";
          };
          "homeassistant-mcp-token" = {
            secretPath = "shared/homeassistant/mcp";
            key = "token";
            owner = "sam";
            group = "users";
            mode = "0400";
          };
        };
      };

      amp = {
        enable = true;
        runner = {
          enable = true;
          desktop.enable = true;
          apiKeyFile = config.my.openbao.agent.secrets."amp-api-key".path;
          githubTokenFile = config.my.openbao.agent.secrets."amp-github-token".path;
        };
      };

      opencode = {
        enable = true;
        # Bind all interfaces and let the firewall control reachability:
        # tailscale0 explicitly allows TCP 4096, while the LAN stays blocked
        # because openFirewall is off and all other unlisted ports remain
        # blocked on tailscale0. Do not bind a Tailscale address here; it can
        # change, and a wildcard bind has no boot-order dependency on it.
        hostname = "0.0.0.0";
        passwordFile = config.my.openbao.agent.secrets."opencode-server-password".path;
        githubTokenFile = config.my.openbao.agent.secrets."opencode-github-token".path;
        environmentFile = config.my.openbao.agent.secrets."opencode-env".path;
      };

    };
  };
}
