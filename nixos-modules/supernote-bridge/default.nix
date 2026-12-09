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

  # Event types the outbox can emit, mirroring
  # packages/supernote-bridge/internal/state/webhooks.go.
  webhookEventTypes = [
    "request.created"
    "request.claimed"
    "request.completed"
    "request.failed"
    "review.created"
    "review.decided"
  ];
  requestCreatedEvent = "request.created";

  # Two agents must never start a session for the same request, so at most one
  # subscriber may receive request.created.
  requestCreatedSubscribers = lib.filter (
    name:
    let
      events = cfg.webhooks.subscribers.${name}.events;
    in
    events == null || builtins.elem requestCreatedEvent events
  ) (lib.attrNames cfg.webhooks.subscribers);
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

    api = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Serve the authenticated device/agent HTTP API on a loopback listener
          separate from the webhook listener. It stores reviews and requests in
          the bridge's SQLite state.
        '';
      };

      port = lib.mkOption {
        type = lib.types.port;
        default = 18091;
        description = "TCP port for the loopback device/agent API.";
      };

      domain = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        example = "supernote-bridge-teeny.williscloud.org";
        description = ''
          Public hostname of the API ingress route. When set, its first label
          becomes the route subdomain (the Cloudflare zone is appended by the
          ingress/Terranix layer). Requires api.ingress.enable.
        '';
      };

      ingress.enable = lib.mkEnableOption "the device/agent API ingress route";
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

    wikiSteward.enable = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = ''
        Create a wiki request every Sunday at 19:00 in my.supernoteBridge.timezone
        and deliver it to the webhook subscribers whose event filter accepts
        request.created, which start an agent that fixes the OPC wiki in place.
        The timer is only installed when at least one subscriber exists. A fresh
        open or claimed request skips the run; a request older than six days is
        marked failed and replaced, so a dead agent thread cannot block later
        weeks.
      '';
    };

    webhooks = {
      subscribers = lib.mkOption {
        default = { };
        description = ''
          Outbound event subscribers. The attribute name is the reviewer-facing
          subscriber name. Each subscriber's URL and signing secret are SOPS
          values, never Nix store paths or strings: a webhook URL such as Amp's
          acts as a password.
        '';
        type = lib.types.attrsOf (
          lib.types.submodule (
            { name, ... }:
            {
              options = {
                urlSecret = lib.mkOption {
                  type = lib.types.str;
                  default = "supernote-bridge/webhook-${name}-url";
                  description = "SOPS secret name containing the subscriber URL.";
                };

                secretSecret = lib.mkOption {
                  type = lib.types.str;
                  default = "supernote-bridge/webhook-${name}-secret";
                  description = "SOPS secret name containing the HMAC signing secret.";
                };

                events = lib.mkOption {
                  type = lib.types.nullOr (lib.types.nonEmptyListOf (lib.types.enum webhookEventTypes));
                  default = null;
                  description = ''
                    Event types this subscriber receives: any of
                    ${lib.concatStringsSep ", " webhookEventTypes}. Null receives
                    every event type. Filtering happens when the bridge writes
                    the outbox, so a filtered-out event queues no delivery.
                    Every subscriber can keep review.decided; only one
                    subscriber may receive request.created, so two agents never
                    start sessions for the same request.
                  '';
                };
              };
            }
          )
        );
      };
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

      apiDeviceToken = lib.mkOption {
        type = lib.types.str;
        default = "supernote-bridge/api-device-token";
        description = ''
          Name of the SOPS secret containing the bearer token stored on the
          Supernote device. It can list and decide reviews, create and list
          requests, and nothing else.
        '';
      };

      apiAgentToken = lib.mkOption {
        type = lib.types.str;
        default = "supernote-bridge/api-agent-token";
        description = ''
          Name of the SOPS secret containing the agent bearer token. It can
          register and supersede reviews, read decisions, and claim or close
          requests. It is given to agents and webhook consumers, not the device.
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

      webhookSubscriberNames = lib.attrNames cfg.webhooks.subscribers;
      webhookEnvName = name: lib.replaceStrings [ "-" ] [ "_" ] (lib.toUpper name);
      webhookEnvironment =
        lib.optionalAttrs (webhookSubscriberNames != [ ]) {
          SUPERNOTE_BRIDGE_WEBHOOK_SUBSCRIBERS = lib.concatStringsSep "," webhookSubscriberNames;
        }
        // lib.concatMapAttrs (
          name: subscriber:
          let
            envName = webhookEnvName name;
          in
          {
            "SUPERNOTE_BRIDGE_WEBHOOK_${envName}_URL_FILE" = "%d/webhook-${envName}-url";
            "SUPERNOTE_BRIDGE_WEBHOOK_${envName}_SECRET_FILE" = "%d/webhook-${envName}-secret";
          }
          // lib.optionalAttrs (subscriber.events != null) {
            "SUPERNOTE_BRIDGE_WEBHOOK_${envName}_EVENTS" = lib.concatStringsSep "," subscriber.events;
          }
        ) cfg.webhooks.subscribers;
      webhookCredentials = lib.concatLists (
        lib.mapAttrsToList (
          name: subscriber:
          let
            envName = webhookEnvName name;
          in
          [
            "webhook-${envName}-url:${secretPath subscriber.urlSecret}"
            "webhook-${envName}-secret:${secretPath subscriber.secretSecret}"
          ]
        ) cfg.webhooks.subscribers
      );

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
        }
        // lib.optionalAttrs cfg.api.enable {
          SUPERNOTE_BRIDGE_API_LISTEN = "127.0.0.1:${toString cfg.api.port}";
          SUPERNOTE_BRIDGE_API_DEVICE_TOKEN_FILE = "%d/api-device-token";
          SUPERNOTE_BRIDGE_API_AGENT_TOKEN_FILE = "%d/api-agent-token";
        }
        // lib.optionalAttrs (cfg.api.enable && cfg.api.domain != null) {
          SUPERNOTE_BRIDGE_API_DOMAIN = cfg.api.domain;
        }
        // webhookEnvironment;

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
          ]
          ++ lib.optionals cfg.api.enable [
            "api-device-token:${secretPath cfg.secrets.apiDeviceToken}"
            "api-agent-token:${secretPath cfg.secrets.apiAgentToken}"
          ]
          ++ webhookCredentials;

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
          assertion = !cfg.api.enable || builtins.hasAttr cfg.secrets.apiDeviceToken config.sops.secrets;
          message =
            "my.supernoteBridge.secrets.apiDeviceToken must reference a declared sops.secrets entry when"
            + " my.supernoteBridge.api.enable is true. The key \"${cfg.secrets.apiDeviceToken}\" is not"
            + " declared: add it to secrets/supernote-bridge/secrets.yaml and import"
            + " secretModules.supernote-bridge in the host.";
        }
        {
          assertion = !cfg.api.enable || builtins.hasAttr cfg.secrets.apiAgentToken config.sops.secrets;
          message =
            "my.supernoteBridge.secrets.apiAgentToken must reference a declared sops.secrets entry when"
            + " my.supernoteBridge.api.enable is true. The key \"${cfg.secrets.apiAgentToken}\" is not"
            + " declared: add it to secrets/supernote-bridge/secrets.yaml and import"
            + " secretModules.supernote-bridge in the host.";
        }
        {
          assertion = cfg.api.port != cfg.port;
          message = "my.supernoteBridge.api.port must differ from my.supernoteBridge.port.";
        }
        {
          assertion = !cfg.api.ingress.enable || cfg.api.enable;
          message = "my.supernoteBridge.api.ingress.enable requires my.supernoteBridge.api.enable.";
        }
        {
          assertion = cfg.api.domain == null || (cfg.api.enable && cfg.api.ingress.enable);
          message = "my.supernoteBridge.api.domain requires my.supernoteBridge.api.enable and api.ingress.enable.";
        }
        {
          assertion = lib.all (name: builtins.match "[A-Za-z0-9_-]+" name != null) webhookSubscriberNames;
          message = "my.supernoteBridge.webhooks.subscribers names must contain only letters, digits, _ and -.";
        }
        {
          assertion =
            builtins.length (lib.unique (map webhookEnvName webhookSubscriberNames))
            == builtins.length webhookSubscriberNames;
          message = "my.supernoteBridge.webhooks.subscribers names must not collide after environment normalization.";
        }
        {
          assertion = lib.all (
            subscriber:
            builtins.hasAttr subscriber.urlSecret config.sops.secrets
            && builtins.hasAttr subscriber.secretSecret config.sops.secrets
          ) (lib.attrValues cfg.webhooks.subscribers);
          message =
            "Each my.supernoteBridge.webhooks.subscribers entry needs declared sops.secrets for its"
            + " urlSecret and secretSecret. Add both values to secrets/supernote-bridge/secrets.yaml.";
        }
        {
          assertion = builtins.length requestCreatedSubscribers <= 1;
          message =
            "At most one my.supernoteBridge.webhooks.subscribers entry may receive"
            + " \"${requestCreatedEvent}\", or two agents start sessions for the same request."
            + " These subscribers currently receive it: ${lib.concatStringsSep ", " requestCreatedSubscribers}."
            + " Move \"${requestCreatedEvent}\" to one subscriber's events list (null receives every"
            + " event); every subscriber may keep review.decided.";
        }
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

      my.ingress.routes.supernote-bridge = lib.mkIf (cfg.api.enable && cfg.api.ingress.enable) {
        upstream = "http://127.0.0.1:${toString cfg.api.port}";
        # The route contract is a subdomain label within the Cloudflare zone.
        # api.domain is the full public hostname, so its first label is the
        # subdomain for this repository's single-level routes.
        subdomain =
          if cfg.api.domain == null then
            "supernote-bridge-${config.networking.hostName}"
          else
            lib.head (lib.splitString "." cfg.api.domain);
      };

      systemd.services = {
        supernote-bridge = bridgeService;

        # One-shot `supernote-bridge baseline --keep-last 0`, run by hand after
        # deployment and before the first edit (see docs/services.md). It marks
        # every existing page in every watched notebook as handled, so
        # pre-existing writing is not turned into tasks and events. It shares
        # the service's environment, credentials, and state directory, and
        # Conflicts= stops the running bridge first so the two never hold the
        # state database together.
        supernote-bridge-baseline = bridgeService // {
          description = "Supernote bridge: mark every existing watched notebook page as handled";
          wantedBy = [ ];
          conflicts = [ "supernote-bridge.service" ];
          serviceConfig = bridgeService.serviceConfig // {
            Type = "oneshot";
            ExecStart = "${lib.getExe cfg.package} baseline --keep-last 0";
            Restart = "no";
          };
        };

        # One-shot `supernote-bridge tasksync --dry-run`, run by hand before
        # approving a deletion batch. It prints the pending count and OPC task
        # IDs. It shares the service's environment, credentials, and state
        # directory, and Conflicts= stops the running bridge first.
        supernote-bridge-tasksync-dry-run = bridgeService // {
          description = "Supernote bridge: list VTODO deletions waiting for approval";
          wantedBy = [ ];
          conflicts = [ "supernote-bridge.service" ];
          serviceConfig = bridgeService.serviceConfig // {
            Type = "oneshot";
            ExecStart = "${lib.getExe cfg.package} tasksync --dry-run";
            Restart = "no";
          };
        };

        # One-shot `supernote-bridge tasksync --confirm-deletions N`, where N
        # is the instance name, for example:
        #   systemctl start supernote-bridge-tasksync@12.service
        # It refuses before writing when more than N deletions are pending.
        "supernote-bridge-tasksync@" = bridgeService // {
          description = "Supernote bridge: sync tasks with an approved VTODO deletion batch";
          wantedBy = [ ];
          conflicts = [ "supernote-bridge.service" ];
          serviceConfig = bridgeService.serviceConfig // {
            Type = "oneshot";
            ExecStart = "${lib.getExe cfg.package} tasksync --confirm-deletions %i";
            Restart = "no";
          };
        };

        # One-shot `supernote-bridge wiki`, started by the weekly timer. It
        # stops the bridge so only one process owns the state database and the
        # dynamic user, then starts it again so the queued request.created
        # event is delivered and normal webhook handling resumes.
        supernote-bridge-wiki = lib.mkIf (cfg.wikiSteward.enable && webhookSubscriberNames != [ ]) (
          bridgeService
          // {
            description = "Supernote bridge: create the weekly wiki-steward request";
            wantedBy = [ ];
            conflicts = [ "supernote-bridge.service" ];
            onSuccess = [ "supernote-bridge.service" ];
            onFailure = [ "supernote-bridge.service" ];
            serviceConfig = bridgeService.serviceConfig // {
              Type = "oneshot";
              ExecStart = "${lib.getExe cfg.package} wiki";
              Restart = "no";
            };
          }
        );
      };

      systemd.timers.supernote-bridge-wiki =
        lib.mkIf (cfg.wikiSteward.enable && webhookSubscriberNames != [ ])
          {
            description = "Weekly Supernote wiki stewardship";
            wantedBy = [ "timers.target" ];
            timerConfig = {
              OnCalendar = "Sun *-*-* 19:00:00 ${cfg.timezone}";
              Persistent = true;
              Unit = "supernote-bridge-wiki.service";
            };
          };
    }
  );
}
