{
  pkgs,
  inputs,
  config,
  lib,
  osConfig ? null,
  ...
}:
let
  cfg = config.my.antigravity;
  githubHelpers = import ../lib/github-token-helpers.nix { inherit pkgs lib; };
  jsonFormat = pkgs.formats.json { };
  llmAgentsPackages = inputs.llm-agents.packages.${pkgs.stdenv.hostPlatform.system};
  pythonExecutable = lib.getExe pkgs.python3;

  # Drop packages that llm-agents does not build for this platform.
  filterPackages = lib.filter (lib.meta.availableOn pkgs.stdenv.hostPlatform);

  githubAppGhBin =
    if cfg.githubApp.enable then
      githubHelpers.mkGhBinDir {
        name = "antigravity-gh-github-app";
        tokenFile = cfg.githubApp.tokenFile;
      }
    else
      null;

  githubAppGitCredHelper =
    if cfg.githubApp.enable then
      githubHelpers.mkGitCredentialHelper {
        name = "antigravity-github-app-git-credential";
        tokenFile = cfg.githubApp.tokenFile;
      }
    else
      null;

  githubAppGitConfigPairs = lib.optionals cfg.githubApp.enable (
    lib.optional (cfg.githubApp.gitName != null) {
      key = "user.name";
      value = cfg.githubApp.gitName;
    }
    ++ lib.optional (cfg.githubApp.gitEmail != null) {
      key = "user.email";
      value = cfg.githubApp.gitEmail;
    }
    ++ lib.optional cfg.githubApp.disableCommitSigning {
      key = "commit.gpgsign";
      value = "false";
    }
    ++ [
      {
        key = "url.https://github.com/.insteadOf";
        value = "git@github.com:";
      }
      {
        key = "url.https://github.com/.insteadOf";
        value = "ssh://git@github.com/";
      }
      {
        key = "credential.https://github.com.helper";
        value = "";
      }
      {
        key = "credential.https://github.com.helper";
        value = "!${githubAppGitCredHelper}";
      }
    ]
  );

  githubAppWrapArgs = lib.optionals cfg.githubApp.enable (
    [
      "--prefix"
      "PATH"
      ":"
      "${githubAppGhBin}/bin"
      "--set"
      "GIT_CONFIG_COUNT"
      (toString (builtins.length githubAppGitConfigPairs))
    ]
    ++ lib.concatLists (
      lib.imap0 (i: pair: [
        "--set"
        "GIT_CONFIG_KEY_${toString i}"
        pair.key
        "--set"
        "GIT_CONFIG_VALUE_${toString i}"
        pair.value
      ]) githubAppGitConfigPairs
    )
  );

  wrapArgs =
    lib.optionals (config.my.agents.standardPackages != [ ]) [
      "--suffix"
      "PATH"
      ":"
      (lib.makeBinPath config.my.agents.standardPackages)
    ]
    ++ [
      "--set-default"
      "ANTIGRAVITY_PYTHON"
      pythonExecutable
    ]
    ++ githubAppWrapArgs;

  # Both the CLI and the desktop app start shell commands and MCP servers from
  # the environment they inherit. Suffix the shared agent tool PATH so project
  # devShells still take precedence, and point Dynamic Workflows at Nix's
  # Python instead of Antigravity's bundled foreign binary. A symlinkJoin keeps
  # the package's share tree, so the desktop app's .desktop entry, icons, and
  # antigravity:// handler survive the wrapper.
  wrapAntigravityPackage =
    name: package:
    if !(lib.meta.availableOn pkgs.stdenv.hostPlatform package) then
      package
    else
      pkgs.symlinkJoin {
        name = "${name}-agent-path";
        paths = [ package ];
        nativeBuildInputs = [ pkgs.makeWrapper ];
        postBuild = ''
          wrapProgram "$out/bin/${baseNameOf (lib.getExe package)}" ${lib.escapeShellArgs wrapArgs}
        '';
        meta.mainProgram = baseNameOf (lib.getExe package);
      };

  cliPackage = wrapAntigravityPackage "antigravity-cli" llmAgentsPackages.antigravity-cli;
  desktopPackage = wrapAntigravityPackage "antigravity-hub" llmAgentsPackages.antigravity-hub;
  cliExecutable = lib.getExe cliPackage;

  # The CLI lives in the read-only Nix store, so its self-updater cannot work.
  # Point Dynamic Workflows at Nix's Python so the desktop app and Remote
  # Control daemon do not unpack Antigravity's bundled foreign Python binary.
  antigravityEnvironment = {
    AGY_CLI_DISABLE_AUTO_UPDATE = "true";
    ANTIGRAVITY_PYTHON = pythonExecutable;
  };

  # Deliver declarative MCP servers as a global plugin rather than symlinking
  # ~/.gemini/config/mcp_config.json, so `agy mcp add` and UI edits stay writable.
  pluginManifest = jsonFormat.generate "antigravity-hm-plugin.json" {
    name = "home-manager";
    version = "1.0.0";
  };

  pluginMcpConfig = jsonFormat.generate "antigravity-hm-mcp-config.json" {
    inherit (cfg) mcpServers;
  };

  homeManagerPluginDir = pkgs.runCommand "antigravity-home-manager-plugin" { } ''
    mkdir -p "$out"
    install -m 0444 ${pluginManifest} "$out/plugin.json"
    install -m 0444 ${pluginMcpConfig} "$out/mcp_config.json"
  '';

  graphicalSessionTarget = "graphical-session.target";
in
{
  imports = [ ./agents.nix ];

  options.my.antigravity = {
    enable = lib.mkEnableOption "the Google Antigravity CLI and desktop app";

    # Headless accounts can use the CLI without the GUI closure.
    desktop.enable = lib.mkOption {
      type = lib.types.bool;
      default = config.my.desktop.enable;
      defaultText = lib.literalExpression "config.my.desktop.enable";
      description = "Install the Antigravity desktop app.";
    };

    remoteControl = {
      enable = lib.mkEnableOption ''
        the Antigravity Remote Control daemon, which lets the web and mobile
        apps signed in to the same Google account drive this machine
      '';

      name = lib.mkOption {
        type = lib.types.str;
        default = if osConfig != null then osConfig.networking.hostName else "";
        defaultText = lib.literalExpression "osConfig.networking.hostName";
        description = "Instance name shown in the Remote Control device list.";
      };
    };

    mcpServers = lib.mkOption {
      type = lib.types.attrsOf jsonFormat.type;
      default = { };
      description = ''
        MCP servers exposed to Antigravity through a global Home Manager plugin
        at `~/.gemini/config/plugins/home-manager`, leaving
        `~/.gemini/config/mcp_config.json` mutable for UI and `agy mcp` edits.
      '';
      example = {
        waybook = {
          serverUrl = "https://waybook.williscloud.org/mcp";
        };
      };
    };

    githubApp = {
      enable = lib.mkEnableOption ''
        autonomous GitHub App authentication for Antigravity (CLI, desktop app,
        and Remote Control daemon) using an OpenBao-rotated installation token
        file, without altering the user's interactive shell Git/1Password config
      '';

      tokenFile = lib.mkOption {
        type = lib.types.nullOr (
          lib.types.oneOf [
            lib.types.path
            lib.types.str
          ]
        );
        default = null;
        description = "Path to the dynamically rotated GitHub App installation token file rendered by OpenBao agent.";
      };

      gitName = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional Git author name override (for example '<app-slug>[bot]').";
      };

      gitEmail = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional Git author email override (for example '<id>+<app-slug>[bot]@users.noreply.github.com').";
      };

      disableCommitSigning = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Override commit.gpgsign=false inside Antigravity so headless commits do not block waiting on 1Password op-ssh-sign.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = !cfg.githubApp.enable || cfg.githubApp.tokenFile != null;
            message = "my.antigravity.githubApp.tokenFile must be set when my.antigravity.githubApp.enable is true.";
          }
        ];

        # Antigravity SSH sessions download and run a standalone language_server
        # outside the Nix store, bypassing wrapAntigravityPackage. Installing
        # the shared agent packages in the user profile puts node (required by
        # sidecars such as swarm_board) and the other shared tools on SSH PATH
        # while still letting project devShells prepend and take precedence.
        home = {
          packages = filterPackages (
            [
              cliPackage
            ]
            ++ lib.optional cfg.desktop.enable desktopPackage
            ++ config.my.agents.standardPackages
          );

          sessionVariables = antigravityEnvironment;

          file = lib.mkIf (cfg.mcpServers != { }) {
            ".gemini/config/plugins/home-manager".source = homeManagerPluginDir;
          };
        };
      }

      (lib.mkIf cfg.remoteControl.enable {
        assertions = [
          {
            assertion = pkgs.stdenv.hostPlatform.isLinux;
            message = "my.antigravity.remoteControl.enable requires Linux with systemd.";
          }
          {
            assertion = cfg.remoteControl.name != "";
            message = "my.antigravity.remoteControl.name must not be empty.";
          }
        ];

        # The daemon inherits its environment from the systemd user manager.
        systemd.user.sessionVariables = antigravityEnvironment;

        # `agy remote-control start` writes and starts its own user unit,
        # antigravity-cli-daemon.service, which names the CLI by store path.
        # Registering through this unit refreshes that path on every upgrade.
        systemd.user.services.antigravity-remote-control = {
          Unit = {
            Description = "Register the Antigravity Remote Control daemon";
            # The CLI reads its sign-in from the login keyring, which is only
            # unlocked once the graphical session starts.
            After = [ graphicalSessionTarget ];
            PartOf = [ graphicalSessionTarget ];
          };

          Service = {
            Type = "oneshot";
            RemainAfterExit = true;
            Environment = [ "PATH=${lib.makeBinPath [ pkgs.systemd ]}" ];
            # The "-" prefix ignores failure: registration fails until the
            # first interactive sign-in, which must not fail activation.
            ExecStart = "-${cliExecutable} remote-control start --session --name ${lib.escapeShellArg cfg.remoteControl.name}";
            ExecStop = "-${cliExecutable} remote-control stop";
          };

          Install.WantedBy = [ graphicalSessionTarget ];
        };
      })
    ]
  );
}
