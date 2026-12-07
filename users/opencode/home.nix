_: {
  home = {
    username = "opencode";
    homeDirectory = "/var/lib/opencode";
    stateVersion = "26.05";
  };

  my = {
    # This account is a service, not a workstation. Replace the shared
    # workstation checkout/rebuild guidance rather than advertising paths and
    # commands this account cannot use.
    agents.personalSetup = ''
      ## This server's setup
      - This account runs the OpenCode headless server for sam on personal-desktop.
      - The server workspace is `/var/lib/opencode/workspace`; the account home is `/var/lib/opencode` and is the only writable area.
      - The NixOS configuration belongs to sam. Do not run `sudo`, `nixos-rebuild`, or `f`, and do not modify system files or checkouts outside the workspace.
      - Use the tools already on PATH and the shared skills. Do not install software imperatively.
    '';

    # The OpenCode server shells out to the Claude CLI for delegated work, but
    # the desktop app is unusable on a headless host.
    claude = {
      enable = true;
      desktop.enable = false;
    };

    opencode = {
      enable = true;
      desktop.enable = false;

      # Keep the headless server's MCP configuration next to the account that
      # runs it. Tokens come from the systemd environment file, not this store
      # path.
      settings.mcp = {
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
        # The OPC server and its MCP ingress run on teeny. The bridge's OPC
        # client uses the same bearer API key against /mcp.
        supernote = {
          type = "remote";
          url = "https://supernote-opc-mcp-teeny.williscloud.org/mcp";
          headers.Authorization = "Bearer {env:SUPERNOTE_OPC_API_KEY}";
        };
      };
    };
  };
}
