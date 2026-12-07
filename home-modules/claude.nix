{
  pkgs,
  inputs,
  config,
  lib,
  ...
}:
{
  imports = [
    ./agents.nix
  ];

  options.my.claude = {
    enable = lib.mkEnableOption "Enable the Claude CLI + Desktop module";

    # Headless accounts, such as the OpenCode server, need the CLI but cannot
    # use the desktop app, so keep it optional. It also pulls a large GUI
    # closure that such accounts never launch.
    desktop = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Install the Claude Desktop app.";
      };
    };
  };

  config = lib.mkIf config.my.claude.enable {
    home.packages =
      lib.optional config.my.claude.desktop.enable
        inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-desktop;

    programs.claude-code = {
      enable = true;
      context = config.my.agents.context;
      package = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system}.claude-code;
    };
  };

}
