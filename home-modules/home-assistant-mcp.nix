{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.homeAssistantMcp;

  wrapper = pkgs.writeShellScriptBin "ha-mcp-readonly" ''
    set -euo pipefail

    token_file=${lib.escapeShellArg cfg.tokenFile}
    if [[ ! -r "$token_file" || ! -s "$token_file" ]]; then
      echo "ha-mcp-readonly: Home Assistant token file is missing, empty, or unreadable: $token_file" >&2
      echo "Ensure openbao-agent rendered kv/shared/homeassistant/mcp (field: token) on this host." >&2
      exit 1
    fi

    HOMEASSISTANT_TOKEN="$(${lib.getExe' pkgs.coreutils "tr"} -d '\r\n' < "$token_file")"
    export HOMEASSISTANT_URL=${lib.escapeShellArg cfg.url}
    export HOMEASSISTANT_TOKEN
    export READ_ONLY_MODE=${lib.escapeShellArg (lib.boolToString cfg.readOnly)}

    exec ${lib.getExe cfg.package} "$@"
  '';
in
{
  options.my.homeAssistantMcp = {
    enable = lib.mkEnableOption "Home Assistant MCP server (read-only by default) for coding agents";

    package = lib.mkPackageOption pkgs "ha-mcp" { };

    url = lib.mkOption {
      type = lib.types.str;
      default = "http://homeassistant.tailfba7c.ts.net:8123";
      description = "Home Assistant base URL reachable over Tailscale.";
    };

    tokenFile = lib.mkOption {
      type = lib.types.str;
      default = "/run/openbao-secrets/homeassistant-mcp-token";
      description = "Runtime file containing the Home Assistant Long-Lived Access Token (rendered by openbao-agent).";
    };

    readOnly = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Lock ha-mcp into READ_ONLY_MODE=true so agents can inspect registries, traces, logs, and templates without mutating Home Assistant.";
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages = [ wrapper ];

    my = {
      antigravity.mcpServers.homeassistant = {
        command = lib.getExe wrapper;
      };

      opencode.settings.mcp.homeassistant = {
        type = "local";
        command = [ (lib.getExe wrapper) ];
      };
    };

    programs.claude-code.mcpServers.homeassistant = {
      type = "stdio";
      command = lib.getExe wrapper;
    };
  };
}
