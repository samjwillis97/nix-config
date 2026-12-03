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
  # resolve against the project's canonical checkout, which f keeps at
  # <repo>/<branch>, so ".." puts new worktrees beside the existing branches.
  settings = {
    "$schema" = "https://opencode.ai/config.json";
    worktree.directory = "..";

    # The strategy plugin shells out to f and git, so bake in the store paths
    # instead of relying on the PATH that the desktop app's server process
    # inherits.
    plugins = lib.optional config.my.f.enable "${pluginDir}";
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

  configFile = jsonFormat.generate "opencode.json" settings;

  # Drop packages that llm-agents does not build for this platform.
  filterPackages = lib.filter (lib.meta.availableOn pkgs.stdenv.hostPlatform);

  # The v2 package installs its binary as opencode2 so it can sit beside v1.
  # Provide a plain `opencode` command that points at whichever package is
  # selected, unless that package already ships a binary with that name.
  commandName = "opencode";
  commandAlias = pkgs.runCommand "opencode-command-alias" { } ''
    mkdir -p $out/bin
    ln -s ${lib.getExe config.my.opencode.package} $out/bin/${commandName}
  '';
  needsCommandAlias = baseNameOf (lib.getExe config.my.opencode.package) != commandName;
in
{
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
  };

  config = lib.mkIf config.my.opencode.enable {
    # Home Manager's programs.opencode module writes opencode.json and
    # AGENTS.md, which would duplicate this module's opencode.jsonc, so the
    # packages are installed directly instead.
    home.packages = filterPackages (
      [ config.my.opencode.package ]
      ++ lib.optional needsCommandAlias commandAlias
      ++ lib.optional config.my.opencode.desktop.enable config.my.opencode.desktop.package
    );

    xdg.configFile = {
      # Declarative config: writes from OpenCode's own settings screens or from
      # `opencode mcp add --global` fail against the read-only store symlink.
      "opencode/opencode.jsonc".source = configFile;
    };
  };
}
