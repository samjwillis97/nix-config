{
  config,
  lib,
  pkgs,
  ...
}:

# Supernote bridge OpenCode receiver.
#
# The bridge on teeny posts the same signed webhook it sends to Amp. This
# receiver verifies it, keeps a durable event log in its state directory, and
# turns request and review events into OpenCode sessions and prompts through
# the local OpenCode server's authenticated HTTP API. It is the OpenCode
# counterpart of .amp/plugins/supernote-bridge.ts, not a replacement for it.
#
# Disabled by default: importing the module defines no service, user, or open
# port until my.supernoteReceiver.enable is set.

let
  cfg = config.my.supernoteReceiver;

  defaultPackage = pkgs.callPackage ../../packages/supernote-receiver { };

  # systemd credential name for each runtime secret, and the /run/secrets
  # fallback the unit uses while the enabling assertion reports a missing
  # option. The credential names are also the filenames under %d.
  webhookSecretCredential = "webhook-secret";
  agentTokenCredential = "agent-token";
  openCodePasswordCredential = "opencode-password";
  credentialFallback = credential: "/run/secrets/${credential}";

  stateDirectoryName = "supernote-receiver";

  # A null option must not blow up the unit rendering before its assertion is
  # reported, so a missing value falls back to something the assertion names.
  credentialFile = value: credential: if value == null then credentialFallback credential else value;

  requiredString = value: fallback: if value == null then fallback else value;

  isHttpURL =
    value: value != null && (lib.hasPrefix "http://" value || lib.hasPrefix "https://" value);

  # The module's file options are runtime paths: a Nix store path would put a
  # secret in the world-readable store, so reject one explicitly.
  isRuntimePath =
    value: value != null && lib.hasPrefix "/" value && !lib.hasPrefix "${builtins.storeDir}/" value;

  # provider/model with an optional #variant, matching the receiver's parser.
  isModelSelection =
    value:
    value == null || builtins.match "[^[:space:]/]+/[^[:space:]/]+(#[^[:space:]#]+)?" value != null;
in
{
  options.my.supernoteReceiver = {
    enable = lib.mkEnableOption ''
      the Supernote bridge OpenCode receiver. It verifies the bridge's signed
      webhook, records deliveries in a durable event log, and creates OpenCode
      sessions and prompts for new requests and review decisions. Requires a
      reachable bridge API, an OpenCode server, and the three runtime secret
      files below
    '';

    package = lib.mkOption {
      type = lib.types.package;
      default = defaultPackage;
      defaultText = lib.literalExpression "pkgs.callPackage ../../packages/supernote-receiver { }";
      description = "supernote-receiver package.";
    };

    listenAddress = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1";
      description = ''
        Address the receiver's HTTP server binds. The default is loopback. A
        receiver that must accept webhooks from another host binds 0.0.0.0 and
        relies on a trusted interface such as tailscale0; openFirewall is only
        for a listener that must also be reachable from every interface.
      '';
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = 18093;
      description = "TCP port the receiver listens on for bridge webhooks.";
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Open port in the host firewall on every interface. The default leaves
        the firewall untouched, which keeps the receiver reachable only through
        trusted interfaces such as my.tailscale's tailscale0.
      '';
    };

    bridgeApiUrl = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "https://supernote-bridge-teeny.williscloud.org";
      description = ''
        Base URL of the Supernote bridge API, used to fetch the request or
        review named by an event. Required when the receiver is enabled.
      '';
    };

    openCodeUrl = lib.mkOption {
      type = lib.types.str;
      default = "http://127.0.0.1:4096";
      description = ''
        Base URL of the local OpenCode server. The receiver authenticates with
        HTTP Basic auth as user "opencode" and the serverPasswordFile value.
      '';
    };

    sessionDirectory = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "/var/lib/opencode/workspace";
      description = ''
        Absolute directory OpenCode creates request sessions in. It must be a
        directory the OpenCode server can open as a project; the receiver only
        passes the path to OpenCode. Required when the receiver is enabled.
      '';
    };

    model = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      example = "claude-agent/opus#medium";
      description = ''
        Optional `provider/model` (`#variant` optional) selection for sessions
        the receiver creates. Null leaves OpenCode's server default model.
      '';
    };

    webhookSecretFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Runtime file containing the HMAC secret the bridge signs deliveries
        with. The value must match the bridge subscriber's signing secret
        (supernote-bridge/webhook-opencode-secret). The file is loaded as the
        ${webhookSecretCredential} systemd credential, so the value never enters
        the Nix store. Required when the receiver is enabled.
      '';
    };

    agentTokenFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Runtime file containing the bridge agent bearer token, used to fetch
        requests and reviews. The file is loaded as the ${agentTokenCredential}
        systemd credential, so the value never enters the Nix store. Required
        when the receiver is enabled.
      '';
    };

    serverPasswordFile = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = ''
        Runtime file containing the OpenCode server password for Basic auth as
        user "opencode". The file is loaded as the
        ${openCodePasswordCredential} systemd credential, so the value never
        enters the Nix store. Required when the receiver is enabled.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = isHttpURL cfg.bridgeApiUrl;
        message = "my.supernoteReceiver.bridgeApiUrl must be an http or https URL when my.supernoteReceiver.enable is true.";
      }
      {
        assertion = cfg.sessionDirectory != null && lib.hasPrefix "/" cfg.sessionDirectory;
        message = "my.supernoteReceiver.sessionDirectory must be an absolute path when my.supernoteReceiver.enable is true.";
      }
      {
        assertion = isRuntimePath cfg.webhookSecretFile;
        message = "my.supernoteReceiver.webhookSecretFile must be an absolute runtime path when my.supernoteReceiver.enable is true. Point it at the SOPS-rendered signing secret, not a Nix store path.";
      }
      {
        assertion = isRuntimePath cfg.agentTokenFile;
        message = "my.supernoteReceiver.agentTokenFile must be an absolute runtime path when my.supernoteReceiver.enable is true. Point it at the SOPS-rendered bridge agent token, not a Nix store path.";
      }
      {
        assertion = isRuntimePath cfg.serverPasswordFile;
        message = "my.supernoteReceiver.serverPasswordFile must be an absolute runtime path when my.supernoteReceiver.enable is true. Point it at the SOPS-rendered OpenCode server password, not a Nix store path.";
      }
      {
        assertion = isModelSelection cfg.model;
        message = "my.supernoteReceiver.model must look like provider/model[#variant] when it is set.";
      }
      {
        assertion = cfg.listenAddress != "";
        message = "my.supernoteReceiver.listenAddress must not be empty.";
      }
    ];

    networking.firewall.allowedTCPPorts = lib.optional cfg.openFirewall cfg.port;

    systemd.services.supernote-receiver = {
      description = "Supernote bridge OpenCode webhook receiver";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [
        "network-online.target"
        "sops-install-secrets.service"
      ];

      environment = {
        SUPERNOTE_RECEIVER_LISTEN_HOST = cfg.listenAddress;
        SUPERNOTE_RECEIVER_PORT = toString cfg.port;
        SUPERNOTE_RECEIVER_BRIDGE_API_URL = requiredString cfg.bridgeApiUrl "";
        SUPERNOTE_RECEIVER_OPENCODE_URL = cfg.openCodeUrl;
        SUPERNOTE_RECEIVER_SESSION_DIRECTORY = requiredString cfg.sessionDirectory "/";
        SUPERNOTE_RECEIVER_WEBHOOK_SECRET_FILE = "%d/${webhookSecretCredential}";
        SUPERNOTE_RECEIVER_AGENT_TOKEN_FILE = "%d/${agentTokenCredential}";
        SUPERNOTE_RECEIVER_OPENCODE_PASSWORD_FILE = "%d/${openCodePasswordCredential}";
      }
      // lib.optionalAttrs (cfg.model != null) {
        SUPERNOTE_RECEIVER_MODEL = cfg.model;
      };

      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        DynamicUser = true;
        StateDirectory = stateDirectoryName;
        StateDirectoryMode = "0700";
        Restart = "on-failure";
        RestartSec = "5s";
        TimeoutStopSec = "30s";
        UMask = "0077";

        LoadCredential = [
          "${webhookSecretCredential}:${credentialFile cfg.webhookSecretFile webhookSecretCredential}"
          "${agentTokenCredential}:${credentialFile cfg.agentTokenFile agentTokenCredential}"
          "${openCodePasswordCredential}:${credentialFile cfg.serverPasswordFile openCodePasswordCredential}"
        ];

        # Hardening matches the bridge. The receiver needs the network for the
        # bridge API and the loopback OpenCode server, and its state directory
        # for the SQLite event log; everything else stays read-only.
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
  };
}
