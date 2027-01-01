{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.homeAssistantMcp;

  # Bridges stdio MCP clients (Antigravity, Claude Code, OpenCode) to the
  # Streamable HTTP ha-mcp server running on the Home Assistant Raspberry Pi.
  # Reading the secret connect URL from an OpenBao-rendered file keeps the
  # credential out of /nix/store and ~/.config.
  wrapper = pkgs.writeShellScriptBin "ha-mcp-readonly" ''
    set -euo pipefail

    url_file=${lib.escapeShellArg cfg.urlFile}
    if [[ ! -r "$url_file" || ! -s "$url_file" ]]; then
      echo "ha-mcp-readonly: Home Assistant MCP URL file is missing, empty, or unreadable: $url_file" >&2
      echo "Ensure openbao-agent rendered kv/shared/homeassistant/mcp (field: url) on this host." >&2
      exit 1
    fi

    url="$(${lib.getExe' pkgs.coreutils "tr"} -d '\r\n' < "$url_file")"
    url="''${url%/}"

    if [[ ${lib.escapeShellArg (lib.boolToString cfg.readOnly)} == "true" && "$url" != */readonly ]]; then
      url="$url/readonly"
    fi

    exec ${lib.getExe cfg.proxyPackage} --transport streamablehttp "$url" "$@"
  '';
in
{
  options.my.homeAssistantMcp = {
    enable = lib.mkEnableOption "stdio proxy to the read-only Home Assistant MCP server running on HAOS";

    proxyPackage = lib.mkPackageOption pkgs "mcp-proxy" { };

    urlFile = lib.mkOption {
      type = lib.types.str;
      default = "/run/openbao-secrets/homeassistant-mcp-url";
      description = ''
        Runtime file containing the ha-mcp secret connect URL on the Raspberry Pi
        (for example http://homeassistant.tailfba7c.ts.net:9583/private_<secret>),
        rendered by openbao-agent.
      '';
    };

    readOnly = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Force the /readonly endpoint suffix on ha-mcp so coding agents can inspect registries, traces, logs, and templates without mutating Home Assistant.";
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
