{
  config,
  lib,
  pkgs,
  secretModules,
  ...
}:
{
  imports = [ secretModules.development ];

  config = {
    home = {
      username = "sam";
      stateVersion = "23.11";
    };

    my = {
      git = {
        enable = true;

        email = "sam@williscloud.org";

        authentication.github = {
          enable = true;
          keyFile = config.sops.secrets."git-identity-file".path;
        };

        signedCommits.github = {
          enable = true;
          keyFile = config.sops.secrets."git-identity-file".path;
          publicKey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB0JQTnmK59i/vGOzMb4MR3KphYThSxEOorbribPp/Y1 sam@williscloud.org";
        };
      };

      _1password.enable = true;

      development.enable = true;

      agents.provider = "openai-codex";

      omp = {
        enable = true;
      };

      pi = {
        enable = true;
      };

      amp = {
        enable = true;
      };

      claude = {
        enable = true;
      };

      opencode = {
        enable = true;

        settings.mcp.waybook = {
          type = "local";
          command = [ "waybook-mcp" ];
        };
      };

      antigravity.mcpServers.waybook = {
        command = "waybook-mcp";
      };

      chrome = {
        enable = true;
      };
    };

    # Use the store path because home-modules/claude.nix does not add
    # my.agents.standardPackages to PATH on hosts without my.antigravity.enable.
    programs.claude-code.mcpServers.waybook = {
      type = "stdio";
      command = lib.getExe pkgs.waybook-mcp;
    };
  };
}
