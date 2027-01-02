{
  config,
  lib,
  pkgs,
  inputs,
  ...
}:
let
  jsonFormat = pkgs.formats.json { };

  # OpenCode's only worktree setting is the parent directory. Relative paths
  # resolve against the project's canonical checkout. f keeps that checkout at
  # <repo>/<branch>, so worktrees belong beside the existing branches. Without
  # f the checkout is the repository root itself, and a sibling directory would
  # land outside the repository, so worktrees stay inside it instead.
  # home-modules/git.nix ignores .worktrees/ for accounts that enable my.git.
  defaultWorktreeDirectory = if config.my.f.enable then ".." else ".worktrees";

  defaultSettings = {
    "$schema" = "https://opencode.ai/config.json";
    worktree.directory = defaultWorktreeDirectory;

    # Each plugin shells out to a tool, so bake in its store path instead of
    # relying on the PATH that the desktop app's server process inherits. The
    # list is assembled here with lib.optional; a user-supplied `plugins` value
    # in my.opencode.settings replaces the whole list at the recursiveUpdate
    # below, so never merge plugin lists with recursiveUpdate.
    plugins =
      lib.optional config.my.f.enable "${pluginDir}"
      ++ lib.optional config.my.opencode.githubPrs.enable "${githubPrsPluginDir}";
  };

  # f owns the workspace layout, so the plugin makes worktree create, list, and
  # remove go through f instead of the bundled Git strategy.
  pluginFile = pkgs.replaceVars ./f-worktrees.ts.in {
    f = "${pkgs.f}/bin/f";
    git = "${pkgs.git}/bin/git";
  };

  # OpenCode's plugin loader will not load a symlinked entry point, and Home
  # Manager links files out of the store. Keep the entry point a real file
  # inside a store directory and point the config at that directory.
  pluginDir = pkgs.runCommand "opencode-f-worktrees" { } ''
    mkdir -p $out
    install -m 0444 ${pluginFile} $out/index.ts
  '';

  # The GitHub PR watcher entry imports its runtime and core modules by
  # relative path. Copy all three into one store directory as real files, for
  # the same symlink reason as the f plugin, and keep the source filenames so
  # the relative imports resolve.
  githubPrsPluginFile = pkgs.replaceVars ./github-prs.ts.in {
    gh = lib.getExe config.my.opencode.githubPrs.ghPackage;
  };

  githubPrsPluginDir = pkgs.runCommand "opencode-github-prs" { } ''
    mkdir -p $out
    install -m 0444 ${githubPrsPluginFile} $out/index.ts
    install -m 0444 ${./github-prs-runtime.ts} $out/github-prs-runtime.ts
    install -m 0444 ${./github-prs-core.ts} $out/github-prs-core.ts
  '';

  settings = lib.recursiveUpdate defaultSettings (
    {
      instructions = [ "${pkgs.writeText "opencode-agents.md" config.my.agents.context}" ];
      skills = map (p: "${p}") config.my.agents.skills;
    }
    // config.my.opencode.settings
  );

  configFile = jsonFormat.generate "opencode.json" settings;

  # Drop packages that llm-agents does not build for this platform.
  filterPackages = lib.filter (lib.meta.availableOn pkgs.stdenv.hostPlatform);

  # The CLI and the desktop app's bundled server both start shell commands
  # from the environment they inherit. Add the same standard tool set that the
  # other agent modules pass to their harnesses. A symlinkJoin keeps the
  # package's share tree, so Desktop's .desktop entry, icons, and opencode://
  # handler survive the wrapper.
  wrapWithAgentPath =
    name: package:
    if
      config.my.agents.standardPackages == [ ] || !(lib.meta.availableOn pkgs.stdenv.hostPlatform package)
    then
      package
    else
      pkgs.symlinkJoin {
        name = "${name}-agent-path";
        paths = [ package ];
        nativeBuildInputs = [ pkgs.makeWrapper ];
        postBuild = ''
          wrapProgram $out/bin/${baseNameOf (lib.getExe package)} \
            --suffix PATH : ${lib.escapeShellArg (lib.makeBinPath config.my.agents.standardPackages)}
        '';
        meta.mainProgram = baseNameOf (lib.getExe package);
      };

  # The v2 package installs its binary as opencode2 so it can sit beside v1.
  # Wrap it before adding the plain `opencode` alias below.
  cliPackage = wrapWithAgentPath "opencode-cli" config.my.opencode.package;
  desktopPackage = wrapWithAgentPath "opencode-desktop" config.my.opencode.desktop.package;

  # Provide a plain `opencode` command that points at whichever package is
  # selected, unless that package already ships a binary with that name.
  commandName = "opencode";
  commandAlias = pkgs.runCommand "opencode-command-alias" { } ''
    mkdir -p $out/bin
    ln -s ${lib.getExe cliPackage} $out/bin/${commandName}
  '';
  needsCommandAlias = baseNameOf (lib.getExe cliPackage) != commandName;
in
{
  imports = [ ../agents.nix ];

  options.my.opencode = {
    enable = lib.mkEnableOption "OpenCode CLI and Desktop module";

    # The f-worktrees plugin uses the OpenCode v2 plugin API, and the installed
    # desktop app is v2, so both packages default to the opencode2 line. Set
    # these to the opencode packages to run the v1 release instead.
    package = lib.mkOption {
      type = lib.types.package;
      default = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.opencode2;
      description = "OpenCode CLI package.";
    };

    desktop = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Install the OpenCode Desktop app.";
      };

      package = lib.mkOption {
        type = lib.types.package;
        default = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.opencode2-desktop;
        description = "OpenCode Desktop package.";
      };
    };

    githubPrs = {
      # The watcher is for the headless server account, which has a GitHub
      # token in its environment. Workstations do not need it, so it stays off
      # unless an account opts in.
      enable = lib.mkEnableOption ''
        the OpenCode GitHub PR watcher plugin. The plugin shells out to the
        GitHub CLI, so the OpenCode process needs a working `gh` authentication
        (for example a `GH_TOKEN` from the server's environment file or a
        dynamic token-file `gh` wrapper via `ghPackage`)
      '';

      ghPackage = lib.mkOption {
        type = lib.types.package;
        default = pkgs.gh;
        defaultText = lib.literalExpression "pkgs.gh";
        description = "GitHub CLI package (or wrapper) invoked by the PR watcher plugin.";
      };
    };

    settings = lib.mkOption {
      inherit (jsonFormat) type;
      default = { };
      description = ''
        Additional OpenCode configuration merged over this module's defaults.
        Use this for MCP servers and other account-specific settings. Values
        are written to the read-only `opencode/opencode.jsonc` store symlink.
      '';
      example = {
        mcp = {
          posthog = {
            type = "remote";
            url = "https://mcp.posthog.com/mcp";
            headers.Authorization = "Bearer {env:POSTHOG_API_KEY}";
          };
        };
      };
    };
  };

  config = lib.mkIf config.my.opencode.enable {
    # Home Manager's programs.opencode module writes opencode.json and
    # AGENTS.md, which would duplicate this module's opencode.jsonc, so the
    # packages are installed directly instead.
    home.packages = filterPackages (
      [ cliPackage ]
      ++ lib.optional needsCommandAlias commandAlias
      ++ lib.optional config.my.opencode.desktop.enable desktopPackage
    );

    xdg.configFile = {
      # Declarative config: writes from OpenCode's own settings screens or from
      # `opencode mcp add --global` fail against the read-only store symlink.
      "opencode/opencode.jsonc".source = configFile;
    };
  };
}
