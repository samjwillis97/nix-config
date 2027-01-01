# Home Assistant MCP server (`homeassistant-ai/ha-mcp`), built reproducibly
# from the release and wheels locked in ./uv.lock via uv2nix.
{
  callPackage,
  lib,
  python314,
  runCommand,

  # Flake inputs
  pyproject-build-systems,
  pyproject-nix,
  uv2nix,
}:
let
  inherit (lib.importTOML ./pyproject.toml) project;

  # Keep workspaceRoot a plain path: uv2nix reads uv.lock during evaluation, and
  # a filtered copy would not exist in the store under `nix flake check --no-build`.
  workspace = uv2nix.lib.workspace.loadWorkspace { workspaceRoot = ./.; };

  pythonSet = (callPackage pyproject-nix.build.packages { python = python314; }).overrideScope (
    lib.composeManyExtensions [
      pyproject-build-systems.overlays.wheel
      (workspace.mkPyprojectOverlay { sourcePreference = "wheel"; })
    ]
  );

  environment = pythonSet.mkVirtualEnv "ha-mcp-${project.version}" {
    ha-mcp = [ ];
  };
in
environment.overrideAttrs (old: {
  passthru = (old.passthru or { }) // {
    tests.smoke = runCommand "ha-mcp-smoke-test" { } ''
      set -euo pipefail
      "${environment}/bin/python" -c "import ha_mcp, ha_mcp.config_settings as s; assert hasattr(s.Settings, 'model_fields')"
      test -x "${environment}/bin/ha-mcp"
      mkdir -p "$out"
    '';
  };

  meta = (old.meta or { }) // {
    description = "Home Assistant Model Context Protocol (MCP) server";
    homepage = "https://github.com/homeassistant-ai/ha-mcp";
    license = lib.licenses.mit;
    mainProgram = "ha-mcp";
    platforms = lib.platforms.linux ++ lib.platforms.darwin;
  };
})
