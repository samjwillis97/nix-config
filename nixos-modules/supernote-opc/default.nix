{
  config,
  lib,
  pkgs,
  ...
}:

# Supernote Open Private Cloud pilot (https://github.com/allenporter/supernote).
#
# This module runs the community Python/SQLite implementation of the Supernote
# Private Cloud protocol alongside the vendor stack, so the vendor stack can
# stay deployed untouched as the rollback. It follows the same shape as
# nixos-modules/supernote/default.nix: an opt-in option set, a loopback-only
# container mapping, an optional ingress route, and a SOPS-backed one-shot that
# registers the first (admin) account.

let
  pathOrString =
    with lib.types;
    oneOf [
      path
      str
    ];
in
{
  options.my.supernoteOpc = {
    enable = lib.mkEnableOption ''
      the Supernote Open Private Cloud pilot server. This is the community
      Python/SQLite implementation of the Supernote private cloud protocol,
      deployed for evaluation alongside the vendor containers
      (nixos-modules/supernote) with its own data directory and ports.
    '';

    ingress.enable = lib.mkEnableOption "Open Private Cloud ingress route";

    mcp.enable = lib.mkEnableOption ''
      the loopback-only Open Private Cloud MCP port for agent access
    '';

    ai.gemini = {
      enable = lib.mkEnableOption ''
        Google Gemini for the server's AI pipeline. The API key reaches the
        container as SUPERNOTE_GEMINI_API_KEY, which turns on handwriting OCR
        (so notebook transcripts exist), summaries and embeddings for hybrid
        search. Use a key from a project with a billing account (paid tier):
        the free tier trains on API data
      '';

      secret = lib.mkOption {
        type = lib.types.str;
        default = "supernote-opc/gemini-api-key";
        description = "Name of the SOPS secret containing the Gemini API key.";
      };
    };

    wiki.enable = lib.mkEnableOption ''
      the opt-in LLM Wiki: a background compiler turns synced notebooks and
      tasks into a cross-linked Markdown wiki that agents read and edit over
      MCP and that can be exported as an Obsidian vault. Needs ai.gemini.enable
      for the model that compiles it. Older notebooks are compiled by starting
      a backfill from the Wiki tab of the Web UI
    '';

    dataDir = lib.mkOption {
      type = pathOrString;
      default = "/var/lib/supernote-opc";
      description = "Directory for Open Private Cloud persistent data (mapped to /data in the container).";
    };

    image = lib.mkOption {
      type = lib.types.str;
      default = "ghcr.io/allenporter/supernote:v0.30.0";
      description = "Open Private Cloud container image.";
    };

    httpPort = lib.mkOption {
      type = lib.types.port;
      default = 19081;
      description = "Loopback host port mapped to the Open Private Cloud HTTP service (container port 8080).";
    };

    mcpPort = lib.mkOption {
      type = lib.types.port;
      default = 18081;
      description = "Loopback host port mapped to the Open Private Cloud MCP service (container port 8081).";
    };

    domain = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Public domain of the ingress route (for example
        supernote-opc-teeny.williscloud.org). When set, it is written to the
        server's config.yaml as base_url so links and OAuth discovery point at
        the ingress route instead of the container's own host name.
      '';
    };

    mcpDomain = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Public domain of the MCP ingress route (for example
        supernote-opc-mcp-teeny.williscloud.org). When set, it is written to
        the server's config.yaml as mcp_base_url so the MCP server's OAuth
        protected-resource metadata advertises the public route instead of the
        container's internal localhost address. Requires mcp.enable and
        ingress.enable.
      '';
    };

    adminEmail = lib.mkOption {
      type = lib.types.str;
      description = "Email address of the first (admin) account created by the bootstrap one-shot.";
    };

    secrets.adminPassword = lib.mkOption {
      type = lib.types.str;
      description = "Name of the SOPS secret containing the Open Private Cloud admin password.";
    };

    bootstrap.enable = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Whether a one-shot service registers the first admin account through
        /api/user/register using the SOPS-managed password. The first user on
        an empty server becomes the administrator. After a successful
        registration the service drops a marker file in dataDir and does not
        run again; delete that marker to re-run registration against a fresh
        database.
      '';
    };
  };

  config = lib.mkIf config.my.supernoteOpc.enable (
    let
      cfg = config.my.supernoteOpc;
      # /run/supernote-opc is the container unit's RuntimeDirectory, so every
      # stop/start (including every deploy switch) wipes it while sops only
      # re-renders when its manifest changes. Render the environment to a
      # sibling directory that no unit owns instead. sops-nix creates the
      # parent directory when it renders templates, so no tmpfiles rule is
      # needed.
      secretEnvironmentFile = "/run/supernote-opc-register/environment";
      markerFile = "${cfg.dataDir}/.admin-registered";
      configFile = pkgs.writeText "supernote-opc-config.yaml" (
        lib.generators.toYAML { } (
          {
            # Legacy top-level aliases, supported identically by the server's
            # config loader. Notebook preview rendering stays on: agents read
            # handwritten notebook pages through get_page_image, which uses
            # the same rasterizer. Measured peak memory on teeny (353 MiB
            # container peak against 11 GiB host RAM) fits comfortably.
            proxy_mode = "relaxed";
            trusted_proxies = [
              "127.0.0.1"
              "::1"
            ];
            mcp_enabled = cfg.mcp.enable;
            mcp_port = 8081;
          }
          // lib.optionalAttrs cfg.wiki.enable {
            # auto_compile defaults to true: new notebook pages and tasks are
            # compiled into the wiki shortly after they sync.
            wiki.enabled = true;
          }
          // lib.optionalAttrs (cfg.domain != null) {
            base_url = "https://${cfg.domain}";
          }
          // lib.optionalAttrs (cfg.mcpDomain != null) {
            mcp_base_url = "https://${cfg.mcpDomain}";
          }
        )
      );
      bootstrapScript = pkgs.writeShellScript "supernote-opc-register" ''
        set -euo pipefail

        response="$(mktemp)"
        trap 'rm -f "$response"' EXIT

        # The register API requires the password as a 32-character md5 hex
        # digest, so the human-readable password from the sops secret is hashed
        # here and never sent or logged in the clear.
        password_hash="$(${pkgs.coreutils}/bin/printf '%s' "$ADMIN_PASSWORD" | ${pkgs.coreutils}/bin/md5sum | ${pkgs.coreutils}/bin/cut -d' ' -f1)"

        status="$(
          ${lib.getExe pkgs.curl} \
            --silent \
            --show-error \
            --output "$response" \
            --write-out '%{http_code}' \
            --request POST \
            --header 'Content-Type: application/json' \
            --data "$(${lib.getExe pkgs.jq} -n \
              --arg email "$ADMIN_EMAIL" \
              --arg password "$password_hash" \
              --arg userName "$ADMIN_USER_NAME" \
              '{email: $email, password: $password, userName: $userName}')" \
            http://127.0.0.1:${toString cfg.httpPort}/api/user/register
        )" || {
          cat "$response" >&2
          exit 1
        }

        case "$status" in
          200)
            touch ${lib.escapeShellArg markerFile}
            ;;
          *)
            # E0121: the user already exists. Registration ran before (or the
            # account was created through the Web UI), so record the marker
            # and move on; anything else fails the unit.
            if ${lib.getExe pkgs.gnugrep} -q 'E0121' "$response"; then
              touch ${lib.escapeShellArg markerFile}
            else
              printf 'registration failed with HTTP %s:\n' "$status" >&2
              cat "$response" >&2
              exit 1
            fi
            ;;
        esac
      '';
    in
    {
      my = {
        virtualisation.containers.enable = true;

        ingress.routes.supernote-opc = lib.mkIf cfg.ingress.enable {
          upstream = "http://127.0.0.1:${toString cfg.httpPort}";
          # The server keeps a live Socket.IO connection to connected devices.
          websockets = true;
        };

        ingress.routes.supernote-opc-mcp = lib.mkIf (cfg.mcp.enable && cfg.mcpDomain != null) {
          # Streamable HTTP: keep the connection upgrades alive for SSE responses.
          upstream = "http://127.0.0.1:${toString cfg.mcpPort}";
          websockets = true;
        };
      };

      assertions = [
        {
          assertion = builtins.hasAttr cfg.secrets.adminPassword config.sops.secrets;
          message =
            "my.supernoteOpc.secrets.adminPassword must reference a declared sops.secrets"
            + " entry. The key \"${cfg.secrets.adminPassword}\" is not declared: import"
            + " the secret module that declares it in the host's imports list (for"
            + " teeny: secretModules.supernote-opc), and make sure its secrets.yaml"
            + " is tracked by Git.";
        }
        {
          assertion = !cfg.ai.gemini.enable || builtins.hasAttr cfg.ai.gemini.secret config.sops.secrets;
          message =
            "my.supernoteOpc.ai.gemini.secret must reference a declared sops.secrets entry. The key"
            + " \"${cfg.ai.gemini.secret}\" is not declared: add it to secrets/supernote-opc/secrets.yaml"
            + " (nix develop -c sops secrets/supernote-opc/secrets.yaml).";
        }
        {
          assertion = !cfg.wiki.enable || cfg.ai.gemini.enable;
          message = "my.supernoteOpc.wiki.enable requires my.supernoteOpc.ai.gemini.enable, which supplies the model that compiles the wiki.";
        }
        {
          assertion = cfg.domain == null || cfg.ingress.enable;
          message = "my.supernoteOpc.domain requires my.supernoteOpc.ingress.enable.";
        }
        {
          assertion = !cfg.mcp.enable || cfg.mcpPort != cfg.httpPort;
          message = "my.supernoteOpc.mcpPort must differ from my.supernoteOpc.httpPort.";
        }
        {
          assertion = cfg.mcpDomain == null || (cfg.mcp.enable && cfg.ingress.enable);
          message = "my.supernoteOpc.mcpDomain requires my.supernoteOpc.mcp.enable and my.supernoteOpc.ingress.enable.";
        }
      ];

      # Rendered to sops-nix's default /run/secrets/rendered/ directory, which
      # no unit owns, so it survives container restarts. Changing the key
      # restarts the container so the server picks it up.
      sops.templates."supernote-opc-ai-environment" = lib.mkIf cfg.ai.gemini.enable {
        mode = "0400";
        content = ''
          SUPERNOTE_GEMINI_API_KEY=${config.sops.placeholder.${cfg.ai.gemini.secret}}
        '';
        restartUnits = [ "supernote-opc.service" ];
      };

      sops.templates."supernote-opc-environment" = {
        path = secretEnvironmentFile;
        mode = "0400";
        content = ''
          ADMIN_EMAIL=${cfg.adminEmail}
          ADMIN_USER_NAME=${lib.head (lib.splitString "@" cfg.adminEmail)}
          ADMIN_PASSWORD=${config.sops.placeholder.${cfg.secrets.adminPassword}}
        '';
      };

      systemd = {
        tmpfiles.rules = [
          "d ${cfg.dataDir} 0750 1000 1000 -"
          "d ${cfg.dataDir}/config 0755 1000 1000 -"
        ];

        services.supernote-opc = {
          # The server reads /data/config/config.yaml inside the container, which
          # is this dataDir's config subdirectory. Refresh it from the store on
          # every start so configuration changes in Nix reach the server.
          preStart = ''
            install -Dm 0644 ${configFile} ${cfg.dataDir}/config/config.yaml
          '';
          unitConfig.ConditionPathExists = cfg.dataDir;
          # The oci-containers unit's ExecStop is `podman stop` with no -t
          # flag, so podman applies its own 10-second default: SIGTERM, then
          # SIGKILL (exit 137) before the server finishes shutting down, on
          # every deploy switch. Give the server a real grace period and keep
          # systemd's timeout (2 min) above it so systemd never wins the race
          # before podman's stop does.
          preStop = lib.mkForce ''
            podman stop --ignore --time 90 --cidfile=/run/supernote-opc/ctr-id
          '';
          serviceConfig.TimeoutStopSec = lib.mkForce "2min";
        };

        services.supernote-opc-register = lib.mkIf cfg.bootstrap.enable {
          description = "Register the first Open Private Cloud admin account";
          wantedBy = [ "multi-user.target" ];
          requires = [ "supernote-opc.service" ];
          after = [ "supernote-opc.service" ];
          unitConfig.ConditionPathExists = [
            "!${markerFile}"
            secretEnvironmentFile
          ];
          serviceConfig = {
            Type = "oneshot";
            EnvironmentFile = secretEnvironmentFile;
            ExecStart = bootstrapScript;
            # The unit starts with its container but "started" does not mean the
            # HTTP API inside the container is listening yet. Retry a few times
            # over a minute before the unit fails for good.
            Restart = "on-failure";
            RestartSec = "15s";
          };
        };
      };

      virtualisation.oci-containers.containers.supernote-opc = {
        inherit (cfg) image;
        serviceName = "supernote-opc";
        environmentFiles =
          lib.optional cfg.ai.gemini.enable
            config.sops.templates."supernote-opc-ai-environment".path;
        # Loopback-only mappings; the ingress module is the public boundary.
        ports = [
          "127.0.0.1:${toString cfg.httpPort}:8080"
        ]
        ++ lib.optionals cfg.mcp.enable [
          "127.0.0.1:${toString cfg.mcpPort}:8081"
        ];
        volumes = [
          "${cfg.dataDir}:/data"
          "/etc/localtime:/etc/localtime:ro"
        ];
      };
    }
  );
}
