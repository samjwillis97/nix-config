{
  config,
  lib,
  pkgs,
  ...
}:

# Supernote Open Private Cloud event bridge.
#
# Open Private Cloud (nixos-modules/supernote-opc) POSTs a signed webhook when
# a notebook page has been processed. The bridge receives that webhook and
# catches up the server's event log over its loopback MCP port from a saved
# cursor. It is a skeleton today: it logs what it sees and writes nothing back
# to OPC or Fastmail.
#
# The webhook crosses from the OPC container to the host. The container reaches
# the host through Podman's bridge gateway (normally 10.88.0.1), so the server
# binds 0.0.0.0 and the firewall opens the port only on podman0. Binding the
# gateway address directly would fail at boot when the interface does not exist
# yet.

let
  cfg = config.my.supernoteBridge;

  pathOrString =
    with lib.types;
    oneOf [
      path
      str
    ];

  defaultPackage = pkgs.callPackage ../../packages/supernote-bridge { };

  opcWebhookSecretName = "supernote-opc/webhook-secret";
  opcWebhookSecretDeclared = builtins.hasAttr opcWebhookSecretName config.sops.secrets;

  # Keep the default evaluable when the OPC secret module is not imported, so
  # the assertion below reports the missing declaration instead of a raw
  # "attribute missing" error while the unit is rendered.
  defaultWebhookSecretFile =
    if opcWebhookSecretDeclared then
      config.sops.secrets.${opcWebhookSecretName}.path
    else
      "/run/secrets/${opcWebhookSecretName}";

  llmEnabled = cfg.llm.baseUrl != null;
in
{
  options.my.supernoteBridge = {
    enable = lib.mkEnableOption ''
      the Supernote Open Private Cloud event bridge. It receives OPC's signed
      webhook, catches up the event log over OPC's MCP port from a saved
      cursor, and logs what it finds; the current skeleton writes nothing back
      to OPC or Fastmail
    '';

    package = lib.mkOption {
      type = lib.types.package;
      default = defaultPackage;
      defaultText = lib.literalExpression "pkgs.callPackage ../../packages/supernote-bridge { }";
      description = "supernote-bridge package.";
    };

    listenAddress = lib.mkOption {
      type = lib.types.str;
      default = "0.0.0.0";
      description = ''
        Address the bridge's HTTP server binds to. The default lets the OPC
        container reach the webhook through Podman's bridge; firewallInterface
        limits the open port to that bridge rather than the LAN.
      '';
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 18090;
      description = "TCP port the bridge listens on for OPC webhooks.";
    };

    firewallInterface = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = "podman0";
      description = ''
        Interface on which to open port TCP. The default is Podman's bridge,
        which carries traffic from the OPC container to the host. Set to null
        to leave the firewall closed when another rule already permits the
        traffic.
      '';
    };

    opcMcpUrl = lib.mkOption {
      type = lib.types.str;
      default = "http://127.0.0.1:18081/mcp";
      description = ''
        MCP endpoint of the Open Private Cloud server, used to read its event
        log. The default is the loopback mapping created by
        nixos-modules/supernote-opc when mcp.enable is on.
      '';
    };

    notebooks = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "DAILY.note" ];
      description = "Notebook names the bridge tracks, joined with commas in SUPERNOTE_BRIDGE_NOTEBOOKS.";
    };

    dryRun = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Log intended actions without writing to OPC or Fastmail. Leave this on
        until the webhook and event-log catch-up have been checked.
      '';
    };

    reconcileInterval = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Optional Go duration (for example "1h") for a periodic full
        reconciliation of the event log. Null disables it.
      '';
    };

    webhookSecretFile = lib.mkOption {
      type = pathOrString;
      default = defaultWebhookSecretFile;
      defaultText = lib.literalExpression ''config.sops.secrets."supernote-opc/webhook-secret".path'';
      description = ''
        File containing the webhook signing secret shared with Open Private
        Cloud. The default is the SOPS secret declared by the OPC secrets
        module; the module asserts that declaration exists, and the value must
        match my.supernoteOpc.webhooks.secret.
      '';
    };

    secrets = {
      opcApiKey = lib.mkOption {
        type = lib.types.str;
        default = "supernote-bridge/opc-api-key";
        description = ''
          Name of the SOPS secret containing the OPC API key used to read the
          event log over MCP. Create the key in the OPC web UI under Settings,
          Access & API Keys.
        '';
      };

      llmApiKey = lib.mkOption {
        type = lib.types.str;
        default = "supernote-bridge/llm-api-key";
        description = ''
          Name of the SOPS secret containing the LLM provider API key. It is
          declared only when llm.baseUrl is set.
        '';
      };
    };

    llm = {
      baseUrl = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "OpenAI-compatible API base URL. Null leaves LLM configuration off.";
      };

      model = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Model name passed to the provider. Required when llm.baseUrl is set.";
      };

      structuredOutput = lib.mkOption {
        type = lib.types.enum [
          "json_schema"
          "json_object"
          "none"
        ];
        default = "json_object";
        description = "Structured-output mode the provider supports.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    let
      secretPath = name: config.sops.secrets.${name}.path;
    in
    {
      assertions = [
        {
          assertion = builtins.hasAttr cfg.secrets.opcApiKey config.sops.secrets;
          message =
            "my.supernoteBridge.secrets.opcApiKey must reference a declared sops.secrets entry."
            + " The key \"${cfg.secrets.opcApiKey}\" is not declared: add it to"
            + " secrets/supernote-bridge/secrets.yaml (nix develop -c sops"
            + " secrets/supernote-bridge/secrets.yaml) and import"
            + " secretModules.supernote-bridge in the host.";
        }
        {
          assertion = !llmEnabled || builtins.hasAttr cfg.secrets.llmApiKey config.sops.secrets;
          message =
            "my.supernoteBridge.secrets.llmApiKey must reference a declared sops.secrets entry when"
            + " my.supernoteBridge.llm.baseUrl is set. The key \"${cfg.secrets.llmApiKey}\" is not"
            + " declared: add it to secrets/supernote-bridge/secrets.yaml (nix develop -c sops"
            + " secrets/supernote-bridge/secrets.yaml) and import secretModules.supernote-bridge"
            + " in the host.";
        }
        {
          assertion = opcWebhookSecretDeclared || cfg.webhookSecretFile != defaultWebhookSecretFile;
          message =
            "my.supernoteBridge.webhookSecretFile defaults to"
            + " config.sops.secrets.\"${opcWebhookSecretName}\".path, but that secret is not declared."
            + " Enable my.supernoteOpc.webhooks and import the secret module that declares the OPC"
            + " webhook secret (for teeny: secretModules.supernote-opc), or set"
            + " my.supernoteBridge.webhookSecretFile to a different file that holds the same secret.";
        }
        {
          assertion = !llmEnabled || cfg.llm.model != null;
          message = "my.supernoteBridge.llm.model must be set when my.supernoteBridge.llm.baseUrl is set.";
        }
      ];

      networking.firewall.interfaces = lib.mkIf (cfg.firewallInterface != null) {
        ${cfg.firewallInterface}.allowedTCPPorts = [ cfg.port ];
      };

      systemd.services.supernote-bridge = {
        description = "Supernote Open Private Cloud webhook bridge";
        wantedBy = [ "multi-user.target" ];
        wants = [
          "network-online.target"
          "supernote-opc.service"
        ];
        after = [
          "network-online.target"
          "sops-install-secrets.service"
          "supernote-opc.service"
        ];

        environment = {
          SUPERNOTE_BRIDGE_LISTEN = "${cfg.listenAddress}:${toString cfg.port}";
          SUPERNOTE_BRIDGE_STATE_DIR = "/var/lib/supernote-bridge";
          SUPERNOTE_BRIDGE_OPC_MCP_URL = cfg.opcMcpUrl;
          SUPERNOTE_BRIDGE_OPC_API_KEY_FILE = "%d/opc-api-key";
          SUPERNOTE_BRIDGE_WEBHOOK_SECRET_FILE = "%d/webhook-secret";
          SUPERNOTE_BRIDGE_NOTEBOOKS = lib.concatStringsSep "," cfg.notebooks;
          SUPERNOTE_BRIDGE_DRY_RUN = lib.boolToString cfg.dryRun;
        }
        // lib.optionalAttrs (cfg.reconcileInterval != null) {
          SUPERNOTE_BRIDGE_RECONCILE_INTERVAL = cfg.reconcileInterval;
        }
        // lib.optionalAttrs llmEnabled {
          SUPERNOTE_BRIDGE_LLM_BASE_URL = cfg.llm.baseUrl;
          SUPERNOTE_BRIDGE_LLM_MODEL = cfg.llm.model;
          SUPERNOTE_BRIDGE_LLM_API_KEY_FILE = "%d/llm-api-key";
          SUPERNOTE_BRIDGE_LLM_STRUCTURED_OUTPUT = cfg.llm.structuredOutput;
        };

        serviceConfig = {
          ExecStart = lib.getExe cfg.package;
          DynamicUser = true;
          StateDirectory = "supernote-bridge";
          StateDirectoryMode = "0700";
          Restart = "on-failure";
          RestartSec = "5s";
          UMask = "0077";

          LoadCredential = [
            "opc-api-key:${secretPath cfg.secrets.opcApiKey}"
            "webhook-secret:${cfg.webhookSecretFile}"
          ]
          ++ lib.optionals llmEnabled [
            "llm-api-key:${secretPath cfg.secrets.llmApiKey}"
          ];

          NoNewPrivileges = true;
          PrivateTmp = true;
          ProtectHome = true;
          ProtectSystem = "strict";
          CapabilityBoundingSet = "";
          AmbientCapabilities = "";
          LockPersonality = true;
          ProtectClock = true;
          ProtectControlGroups = true;
          ProtectHostname = true;
          ProtectKernelLogs = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          RestrictSUIDSGID = true;
          RestrictAddressFamilies = [
            "AF_INET"
            "AF_INET6"
            "AF_UNIX"
          ];
          SystemCallFilter = [ "@system-service" ];
        };
      };
    }
  );
}
