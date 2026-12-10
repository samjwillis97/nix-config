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

      ## Raising pull requests
      - When asked to raise a PR, commit and push the branch, then call the plugin's `github_prs_create_pr` tool instead of running `gh pr create`. The tool creates the PR and starts watching it.
      - To follow an existing PR, call `github_prs_watch_pr`. Use `github_prs_watch_status` to list watches and `github_prs_unwatch_pr` to stop.
      - Watch in `notify` mode by default; the plugin only annotates the session when a review arrives or checks settle. Use `follow-through` only when asked to shepherd, fix, or respond until the PR is green or merged.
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
      githubPrs.enable = true;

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

      # Code Mode's agent() and llm() primitives, and the codemode-agents
      # skill that documents them, are registered by a plugin gated behind
      # this flag. Release builds default every flag off, so the swarm skill
      # cannot run against this server without it.
      settings.experimental.codemode_agents = true;
    };
  };
}
