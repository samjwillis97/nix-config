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
# cursor. For each completed notebook it runs page inference, writes extracted
# tasks to OPC, writes extracted events to a Fastmail CalDAV calendar, and
# optionally mirrors task completion with a Fastmail VTODO list. Items below the
# confidence threshold are appended to proposals.jsonl in the state directory
# instead of being written.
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
  caldavEnabled = cfg.caldav.user != null;
in
{
  options.my.supernoteBridge = {
    enable = lib.mkEnableOption ''
      the Supernote Open Private Cloud event bridge. It receives OPC's signed
      webhook, catches up the event log over OPC's MCP port from a saved
      cursor, runs page inference over notebooks in the watched folders, writes
      tasks to OPC and events to Fastmail, records proposals in
      proposals.jsonl, and optionally syncs task completion with a Fastmail
      VTODO list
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

    watchPrefixes = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ "/NOTE" ];
      description = ''
        OPC folder prefixes whose .note notebooks the bridge processes at any
        depth. Leading and trailing slashes are optional. The default watches
        every notebook under /NOTE. The old Supernote Bridge.note outbox is
        always skipped, wherever it is found.
      '';
    };

    excludePaths = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Exact notebook paths or folders under watched prefixes that the bridge
        must not process. A folder excludes every notebook beneath it.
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

    caldav = {
      url = lib.mkOption {
        type = lib.types.str;
        default = "https://caldav.fastmail.com";
        description = "CalDAV base URL. Fastmail's endpoint is the default.";
      };

      user = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          Fastmail login email used for CalDAV. Null disables CalDAV, events,
          and task sync; the bridge then only writes tasks to OPC and logs
          notebook events.
        '';
      };
    };

    calendarName = lib.mkOption {
      type = lib.types.str;
      default = "Supernote";
      description = "Display name of the Fastmail calendar that receives extracted events.";
    };

    taskListName = lib.mkOption {
      type = lib.types.str;
      default = "Supernote Tasks";
      description = "Display name of the Fastmail VTODO list used for task sync.";
    };

    timezone = lib.mkOption {
      type = lib.types.str;
      default = "Australia/Sydney";
      description = "IANA time zone used to interpret dates written on notebook pages.";
    };

    minConfidence = lib.mkOption {
      type = lib.types.float;
      default = 0.7;
      description = "Lowest model confidence, in (0, 1], accepted for a task or event.";
    };

    logLevel = lib.mkOption {
      type = lib.types.enum [
        "debug"
        "info"
        "warn"
        "error"
      ];
      default = "info";
      description = ''
        Log level. Every extracted item is logged at info with its outcome and
        confidence, never with page text. "debug" also logs the page text, the
        model's raw reply and each item's quote and reason, so use it only while
        diagnosing why an item was or was not written.
      '';
    };

    taskSyncInterval = lib.mkOption {
      type = lib.types.str;
      default = "2m";
      description = ''
        Go duration between Fastmail task-list syncs (for example "2m" or
        "15m"). "0" disables task sync. Fastmail cannot push task changes, so
        the list is polled.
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
          loaded only when llm.baseUrl is set.
        '';
      };

      caldavPassword = lib.mkOption {
        type = lib.types.str;
        default = "supernote-bridge/caldav-password";
        description = ''
          Name of the SOPS secret containing the Fastmail app password. Create
          an app password limited to Mail, Contacts & Calendars. It is loaded
          only when caldav.user is set.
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

      bridgeService = {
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
          SUPERNOTE_BRIDGE_WATCH_PREFIXES = lib.concatStringsSep "," cfg.watchPrefixes;
          SUPERNOTE_BRIDGE_EXCLUDE_PATHS = lib.concatStringsSep "," cfg.excludePaths;
          SUPERNOTE_BRIDGE_CALDAV_URL = cfg.caldav.url;
          SUPERNOTE_BRIDGE_CALENDAR_NAME = cfg.calendarName;
          SUPERNOTE_BRIDGE_TASK_LIST_NAME = cfg.taskListName;
          SUPERNOTE_BRIDGE_TIMEZONE = cfg.timezone;
          SUPERNOTE_BRIDGE_MIN_CONFIDENCE = builtins.toJSON cfg.minConfidence;
          SUPERNOTE_BRIDGE_TASK_SYNC_INTERVAL = cfg.taskSyncInterval;
          SUPERNOTE_BRIDGE_LOG_LEVEL = cfg.logLevel;
        }
        // lib.optionalAttrs (cfg.reconcileInterval != null) {
          SUPERNOTE_BRIDGE_RECONCILE_INTERVAL = cfg.reconcileInterval;
        }
        // lib.optionalAttrs caldavEnabled {
          SUPERNOTE_BRIDGE_CALDAV_USER = cfg.caldav.user;
          SUPERNOTE_BRIDGE_CALDAV_PASSWORD_FILE = "%d/caldav-password";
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
          ]
          ++ lib.optionals caldavEnabled [
            "caldav-password:${secretPath cfg.secrets.caldavPassword}"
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
        {
          assertion = !caldavEnabled || builtins.hasAttr cfg.secrets.caldavPassword config.sops.secrets;
          message =
            "my.supernoteBridge.secrets.caldavPassword must reference a declared sops.secrets entry when"
            + " my.supernoteBridge.caldav.user is set. The key \"${cfg.secrets.caldavPassword}\" is not"
            + " declared: add it to secrets/supernote-bridge/secrets.yaml (nix develop -c sops"
            + " secrets/supernote-bridge/secrets.yaml) and import secretModules.supernote-bridge"
            + " in the host.";
        }
        {
          assertion = cfg.minConfidence > 0 && cfg.minConfidence <= 1;
          message = "my.supernoteBridge.minConfidence must be in (0, 1].";
        }
        {
          assertion = cfg.watchPrefixes != [ ];
          message = "my.supernoteBridge.watchPrefixes must contain at least one OPC folder prefix.";
        }
      ];

      networking.firewall.interfaces = lib.mkIf (cfg.firewallInterface != null) {
        ${cfg.firewallInterface}.allowedTCPPorts = [ cfg.port ];
      };

      systemd.services.supernote-bridge = bridgeService;

      # One-shot `supernote-bridge baseline --keep-last 0`, run by hand after
      # deployment and before the first edit (see docs/services.md). It marks
      # every existing page in every watched notebook as handled, so pre-existing
      # writing is not turned into tasks and events. It shares the service's
      # environment, credentials, and state directory, and Conflicts= stops the
      # running bridge first so the two never hold the state database together.
      systemd.services.supernote-bridge-baseline = bridgeService // {
        description = "Supernote bridge: mark every existing watched notebook page as handled";
        wantedBy = [ ];
        conflicts = [ "supernote-bridge.service" ];
        serviceConfig = bridgeService.serviceConfig // {
          Type = "oneshot";
          ExecStart = "${lib.getExe cfg.package} baseline --keep-last 0";
          Restart = "no";
        };
      };
    }
  );
}
