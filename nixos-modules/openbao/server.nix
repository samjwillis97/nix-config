args@{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.openbao.server;
  pathOrStr =
    with lib.types;
    oneOf [
      path
      str
    ];

  listenerConfig = {
    type = "tcp";
    address = cfg.listenAddress;
  }
  // (
    if cfg.tls.disable then
      { tls_disable = true; }
    else
      {
        tls_cert_file = "/run/credentials/openbao.service/tls.crt";
        tls_key_file = "/run/credentials/openbao.service/tls.key";
      }
  );

  sealConfig =
    if cfg.seal.type == "awskms" then
      {
        awskms = {
          region = cfg.seal.awskms.region;
          kms_key_id = cfg.seal.awskms.kmsKeyId;
        }
        // lib.optionalAttrs (cfg.seal.awskms.endpoint != null) {
          endpoint = cfg.seal.awskms.endpoint;
        };
      }
    else if cfg.seal.type == "static" then
      {
        static = {
          current_key_id = cfg.seal.static.currentKeyId;
          current_key = "file:///run/credentials/openbao.service/static-unseal-key";
        }
        // lib.optionalAttrs (cfg.seal.static.previousKeyFile != null) {
          previous_key_id = cfg.seal.static.previousKeyId;
          previous_key = "file:///run/credentials/openbao.service/static-unseal-previous-key";
        };
      }
    else
      { };

  baseSettings = {
    inherit (cfg) ui;
    disable_mlock = cfg.disableMlock;
    log_level = cfg.logLevel;

    listener.default = listenerConfig;

    storage.raft = {
      path = cfg.dataDir;
      node_id = cfg.nodeId;
    };

    cluster_addr = cfg.clusterAddress;
    api_addr = cfg.apiAddress;
  }
  // lib.optionalAttrs (cfg.seal.type != "shamir") {
    seal = sealConfig;
  }
  // lib.optionalAttrs cfg.auditLog.enable {
    audit.file.${cfg.auditLog.deviceName} = {
      description = "Declarative file audit device";
      options = {
        file_path = cfg.auditLog.path;
        mode = "0600";
      };
    };
  };

  mergedSettings = lib.recursiveUpdate baseSettings cfg.extraSettings;

  pluginDirectory = "/run/openbao/plugins";

  # Non-KMS plugins (such as openbao-plugin-secrets-aws) must not inherit
  # openbao.service's KMS auto-unseal AWS_SHARED_CREDENTIALS_FILE: besides
  # isolating KMS unseal creds from secrets engines, go-secure-stdlib/awsutil/v2
  # crashes with `failed to get shared config profile, default` whenever
  # AWS_SHARED_CREDENTIALS_FILE contains `[default]` and no `~/.aws/config`
  # exists.
  wrapPlugin =
    plugin:
    if plugin.pluginType == "kms" then
      lib.getExe plugin
    else
      pkgs.writeShellScript "openbao-plugin-${plugin.meta.mainProgram}" ''
        unset AWS_SHARED_CREDENTIALS_FILE AWS_CONFIG_FILE AWS_PROFILE AWS_DEFAULT_PROFILE AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
        export AWS_EC2_METADATA_DISABLED=true
        exec ${lib.escapeShellArg (lib.getExe plugin)} "$@"
      '';

  pluginsConfigFile =
    pkgs.runCommand "openbao-plugins.hcl.json"
      {
        nativeBuildInputs = [
          pkgs.coreutils
          pkgs.jq
        ];
      }
      ''
        jq -n \
          --arg dir ${lib.escapeShellArg pluginDirectory} \
          '{ plugin_directory: $dir, plugin_auto_register: true, plugin: {} }' > "$out"

        ${lib.concatMapStringsSep "\n" (plugin: ''
          sha="$(sha256sum ${lib.escapeShellArg (wrapPlugin plugin)} | cut -d' ' -f1)"
          jq \
            --arg type ${lib.escapeShellArg plugin.pluginType} \
            --arg name ${lib.escapeShellArg plugin.pluginName} \
            --arg cmd ${lib.escapeShellArg plugin.meta.mainProgram} \
            --arg ver ${lib.escapeShellArg "v${plugin.version}"} \
            --arg sha "$sha" \
            '.plugin[$type][$name] = { command: $cmd, version: $ver, sha256sum: $sha }' \
            "$out" > "$out.tmp"
          mv "$out.tmp" "$out"
        '') cfg.plugins}
      '';

  openbaoCredentials =
    lib.optionals (!cfg.tls.disable) [
      "tls.crt:${toString cfg.tls.certFile}"
      "tls.key:${toString cfg.tls.keyFile}"
    ]
    ++ lib.optionals (cfg.seal.type == "awskms" && cfg.seal.awskms.sharedCredentialsFile != null) [
      "aws-credentials:${toString cfg.seal.awskms.sharedCredentialsFile}"
    ]
    ++ lib.optionals (cfg.seal.type == "static") [
      "static-unseal-key:${toString cfg.seal.static.currentKeyFile}"
    ]
    ++ lib.optionals (cfg.seal.type == "static" && cfg.seal.static.previousKeyFile != null) [
      "static-unseal-previous-key:${toString cfg.seal.static.previousKeyFile}"
    ];

  whoisJwtCfg = cfg.whoisJwt;
  whoisJwtCredentials = lib.optional (
    whoisJwtCfg.authKeyFile != null
  ) "ts-authkey:${toString whoisJwtCfg.authKeyFile}";
  whoisJwtArgs = [
    "-state-dir"
    "/var/lib/ts-whois-jwt"
    "-jwks-listen"
    whoisJwtCfg.listenAddr
    "-hostname"
    whoisJwtCfg.hostname
    "-default-audience"
    whoisJwtCfg.audience
    "-ttl"
    whoisJwtCfg.tokenTtl
    "-use-tls=${lib.boolToString whoisJwtCfg.useTls}"
    "-ts-ephemeral=${lib.boolToString whoisJwtCfg.ephemeral}"
    "-log-level"
    whoisJwtCfg.logLevel
  ]
  ++ lib.optionals (whoisJwtCfg.allowedAudiences != [ ]) [
    "-allowed-audiences"
    (lib.concatStringsSep "," whoisJwtCfg.allowedAudiences)
  ]
  ++ lib.optionals (whoisJwtCfg.issuer != null) [
    "-issuer"
    whoisJwtCfg.issuer
  ]
  ++ lib.optionals (whoisJwtCfg.jwksUri != null) [
    "-jwks-uri"
    whoisJwtCfg.jwksUri
  ]
  ++ lib.optionals (whoisJwtCfg.tsnetListen != null) [
    "-tsnet-listen"
    whoisJwtCfg.tsnetListen
  ]
  ++ whoisJwtCfg.extraArgs;
  whoisJwtStart = pkgs.writeShellScript "ts-whois-jwt-start" ''
    set -euo pipefail

    authkey_args=()
    if [ -n "''${CREDENTIALS_DIRECTORY:-}" ] && [ -r "$CREDENTIALS_DIRECTORY/ts-authkey" ]; then
      authkey_args=(-ts-authkey-file "$CREDENTIALS_DIRECTORY/ts-authkey")
    fi

    exec ${lib.getExe whoisJwtCfg.package} \
      ${lib.escapeShellArgs whoisJwtArgs} \
      "''${authkey_args[@]}"
  '';
in
{
  options.my.openbao.server = {
    enable = lib.mkEnableOption "OpenBao secrets server with integrated Raft storage";

    package = lib.mkPackageOption pkgs "openbao" { };

    nodeId = lib.mkOption {
      type = lib.types.str;
      default = config.networking.hostName;
      defaultText = lib.literalExpression "config.networking.hostName";
      description = "Raft node ID for OpenBao storage.";
    };

    dataDir = lib.mkOption {
      type = lib.types.str;
      default = "/var/lib/openbao";
      description = "Path for integrated Raft storage data.";
    };

    listenAddress = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1:8200";
      description = "TCP listen address for the OpenBao API and UI.";
    };

    clusterAddress = lib.mkOption {
      type = lib.types.str;
      default = "http://127.0.0.1:8201";
      description = "Cluster address advertised by OpenBao Raft.";
    };

    apiAddress = lib.mkOption {
      type = lib.types.str;
      default = "${if cfg.tls.disable then "http" else "https"}://${cfg.listenAddress}";
      defaultText = lib.literalExpression ''"http(s)://''${config.my.openbao.server.listenAddress}"'';
      description = "Public API address advertised by OpenBao (set to the Tailscale HTTPS URL when using tailscaleServe).";
    };

    ui = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Enable the OpenBao web UI.";
    };

    disableMlock = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Disable mlock (recommended when running under systemd with MemorySwapMax=0 and no CAP_IPC_LOCK).";
    };

    logLevel = lib.mkOption {
      type = lib.types.enum [
        "trace"
        "debug"
        "info"
        "warn"
        "error"
      ];
      default = "info";
      description = "OpenBao server log level.";
    };

    tls = {
      disable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Disable TLS on the OpenBao TCP listener (use true when terminating TLS via tailscale serve on loopback).";
      };

      certFile = lib.mkOption {
        type = lib.types.nullOr pathOrStr;
        default = null;
        description = "Path to the TLS certificate file loaded via systemd LoadCredential.";
      };

      keyFile = lib.mkOption {
        type = lib.types.nullOr pathOrStr;
        default = null;
        description = "Path to the TLS private key file loaded via systemd LoadCredential.";
      };
    };

    auditLog = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Declaratively configure OpenBao's file audit device (OpenBao 2.5+
          disables API-based audit device creation by default) and provision
          /var/log/openbao via systemd LogsDirectory.
        '';
      };

      deviceName = lib.mkOption {
        type = lib.types.str;
        default = "file";
        description = "Audit device mount name configured declaratively in OpenBao.";
      };

      path = lib.mkOption {
        type = lib.types.str;
        default = "/var/log/openbao/audit.log";
        description = "Destination file path (or stdout/discard) for the declarative file audit device.";
      };
    };

    seal = {
      type = lib.mkOption {
        type = lib.types.enum [
          "awskms"
          "shamir"
          "static"
        ];
        default = "awskms";
        description = "Seal mechanism used by OpenBao (awskms for production, shamir or static for offline/VM testing).";
      };

      awskms = {
        region = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          description = "AWS region hosting the KMS auto-unseal key.";
        };

        kmsKeyId = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          description = "AWS KMS key ID, ARN, or alias for auto-unseal.";
        };

        endpoint = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          description = "Optional custom KMS API endpoint URL (for VPC endpoints or local testing).";
        };

        sharedCredentialsFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = ''
            Runtime path to an AWS shared credentials file loaded via systemd
            LoadCredential and exposed through AWS_SHARED_CREDENTIALS_FILE so
            AWS keys never appear in /proc/<pid>/environ. Preferred over
            credentialsEnvironmentFile.
          '';
          example = "/run/secrets/openbao-aws-credentials";
        };

        credentialsEnvironmentFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = ''
            Deprecated: prefer sharedCredentialsFile so AWS keys are loaded via
            systemd LoadCredential instead of /proc/<pid>/environ.
            Runtime systemd EnvironmentFile supplying AWS_ACCESS_KEY_ID,
            AWS_SECRET_ACCESS_KEY, and optionally AWS_SESSION_TOKEN or AWS_REGION.
            Never stored in the Nix store. Ignored when sharedCredentialsFile is set.
          '';
          example = "/run/secrets/openbao-kms-env";
        };
      };

      static = {
        currentKeyId = lib.mkOption {
          type = lib.types.str;
          default = "default";
          description = "Permanent identifier for the active 32-byte static seal key.";
        };

        currentKeyFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = "Runtime path to a 32-byte raw static seal key loaded via systemd LoadCredential.";
        };

        previousKeyId = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          description = "Optional identifier for the previous static seal key during rotation.";
        };

        previousKeyFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = "Optional runtime path to the previous static seal key during rotation.";
        };
      };
    };

    extraSettings = lib.mkOption {
      type = lib.types.attrsOf lib.types.anything;
      default = { };
      description = "Extra settings merged into services.openbao.settings.";
    };

    plugins = lib.mkOption {
      type = lib.types.listOf lib.types.package;
      default = [ ];
      example = lib.literalExpression "[ pkgs.openbaoPlugins.secrets-aws ]";
      description = ''
        External OpenBao plugins (such as `pkgs.openbaoPlugins.secrets-aws`)
        bind-mounted read-only into `/run/openbao/plugins` and registered
        declaratively with build-time SHA-256 verification.
      '';
    };

    tailscaleServe = {
      enable = lib.mkEnableOption "exposing OpenBao over HTTPS on the tailnet via tailscale serve (never public Funnel)";

      httpsPort = lib.mkOption {
        type = lib.types.port;
        default = 443;
        description = "HTTPS port exposed on the node's tailnet hostname.";
      };

      target = lib.mkOption {
        type = lib.types.str;
        default = "${if cfg.tls.disable then "http" else "https"}://${cfg.listenAddress}";
        defaultText = lib.literalExpression ''"http(s)://''${config.my.openbao.server.listenAddress}"'';
        description = "Local OpenBao URL proxied by tailscale serve.";
      };
    };

    tsidp = {
      enable = lib.mkEnableOption "tsidp OIDC identity provider for human OpenBao login";

      package = lib.mkPackageOption pkgs "tsidp" { };

      hostName = lib.mkOption {
        type = lib.types.str;
        default = "idp";
        description = "Tailscale hostname for the tsidp node.";
      };

      port = lib.mkOption {
        type = lib.types.port;
        default = 443;
        description = "Port tsidp listens on.";
      };

      localPort = lib.mkOption {
        type = lib.types.nullOr lib.types.port;
        default = null;
        description = "Optional loopback port for tsidp.";
      };

      useLocalTailscaled = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Use the host's local tailscaled instead of tsnet.";
      };

      enableFunnel = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Expose tsidp via Tailscale Funnel (keep false for tailnet-only human login).";
      };

      allowPublicFunnel = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Explicit opt-in required when setting enableFunnel = true.";
      };

      enableSts = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Enable RFC 8693 OAuth token exchange in tsidp.";
      };

      logLevel = lib.mkOption {
        type = lib.types.enum [
          "debug"
          "info"
          "warn"
          "error"
        ];
        default = "info";
        description = "Log level for tsidp.";
      };

      environmentFile = lib.mkOption {
        type = lib.types.nullOr pathOrStr;
        default = null;
        description = "Optional runtime EnvironmentFile (e.g. TS_AUTHKEY, not TS_AUTH_KEY) for tsidp.";
      };
    };

    whoisJwt = {
      enable = lib.mkEnableOption "Tailscale WhoIs to JWT issuer service for OpenBao auth/jwt";

      package = lib.mkOption {
        type = lib.types.nullOr lib.types.package;
        default =
          if args ? self && args.self ? packages then
            args.self.packages.${pkgs.stdenv.hostPlatform.system}.ts-whois-jwt or null
          else
            null;
        defaultText = lib.literalExpression "self.packages.\${pkgs.stdenv.hostPlatform.system}.ts-whois-jwt or null";
        description = "Package providing the Tailscale WhoIs JWT issuer binary (defaults to the flake's ts-whois-jwt package when self is supplied, or null in standalone tests).";
      };

      listenAddr = lib.mkOption {
        type = lib.types.str;
        default = "127.0.0.1:8205";
        description = "Loopback listen address for OIDC discovery, JWKS, and healthz endpoints.";
      };

      jwksUri = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional override for jwks_uri advertised in OIDC discovery (defaults to http://<listenAddr>/.well-known/jwks.json).";
      };

      tsnetListen = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional tsnet listen address override (defaults to :443 with TLS or :80 without).";
      };

      useTls = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Serve the tsnet /token endpoint over Tailscale-managed HTTPS.";
      };

      ephemeral = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Register the tsnet node as ephemeral.";
      };

      logLevel = lib.mkOption {
        type = lib.types.enum [
          "debug"
          "info"
          "warn"
          "error"
        ];
        default = "info";
        description = "Log level for ts-whois-jwt.";
      };

      hostname = lib.mkOption {
        type = lib.types.str;
        default = "ts-whois-jwt";
        description = "Tailscale node hostname used by the issuer's tsnet listener.";
      };

      issuer = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Optional JWT issuer (iss) claim override (auto-derived from tsnet Self.DNSName when null).";
      };

      audience = lib.mkOption {
        type = lib.types.str;
        default = "openbao";
        description = "Default JWT audience (aud) claim issued for OpenBao auth/jwt.";
      };

      allowedAudiences = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "Optional allowlist of permitted audiences (defaults to [ audience ] in ts-whois-jwt).";
      };

      tokenTtl = lib.mkOption {
        type = lib.types.str;
        default = "60s";
        description = "Lifetime of minted JWTs (range 1s to 1h).";
      };

      authKeyFile = lib.mkOption {
        type = lib.types.nullOr pathOrStr;
        default = null;
        description = "Optional Tailscale auth key file loaded via systemd LoadCredential and passed via -ts-authkey-file.";
      };

      environmentFile = lib.mkOption {
        type = lib.types.nullOr pathOrStr;
        default = null;
        description = "Optional runtime EnvironmentFile passed to the issuer service.";
      };

      environment = lib.mkOption {
        type = lib.types.attrsOf lib.types.str;
        default = { };
        description = "Non-secret environment variables passed to the issuer service.";
      };

      extraArgs = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [ ];
        description = "Additional CLI arguments appended to the issuer command line.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = cfg.tls.disable || (cfg.tls.certFile != null && cfg.tls.keyFile != null);
            message = "my.openbao.server.tls.certFile and keyFile are required when tls.disable is false.";
          }
          {
            assertion =
              cfg.seal.type != "awskms" || (cfg.seal.awskms.region != null && cfg.seal.awskms.kmsKeyId != null);
            message = "my.openbao.server.seal.awskms.region and kmsKeyId are required when seal.type is \"awskms\".";
          }
          {
            assertion = cfg.seal.type != "static" || cfg.seal.static.currentKeyFile != null;
            message = "my.openbao.server.seal.static.currentKeyFile is required when seal.type is \"static\".";
          }
          {
            assertion =
              cfg.seal.type != "static"
              || (cfg.seal.static.previousKeyFile == null) == (cfg.seal.static.previousKeyId == null);
            message = "my.openbao.server.seal.static.previousKeyFile and previousKeyId must be set together.";
          }
          {
            assertion = !cfg.tailscaleServe.enable || config.services.tailscale.enable;
            message = "my.openbao.server.tailscaleServe.enable requires services.tailscale.enable.";
          }
          {
            assertion = !whoisJwtCfg.enable || whoisJwtCfg.package != null;
            message = "my.openbao.server.whoisJwt.package must be set when whoisJwt.enable is true.";
          }
          {
            assertion = !cfg.tsidp.enable || !cfg.tsidp.enableFunnel || cfg.tsidp.allowPublicFunnel;
            message = "my.openbao.server.tsidp.enableFunnel requires explicit opt-in via my.openbao.server.tsidp.allowPublicFunnel = true.";
          }
          {
            assertion = lib.all (
              plugin:
              plugin ? pluginType
              && plugin ? pluginName
              && plugin ? version
              && (plugin.meta.mainProgram or null) != null
            ) cfg.plugins;
            message = "Every package in my.openbao.server.plugins must set pluginType, pluginName, version, and meta.mainProgram.";
          }
          {
            assertion = lib.allUnique (map (plugin: "${plugin.pluginType}/${plugin.pluginName}") cfg.plugins);
            message = "my.openbao.server.plugins contains more than one plugin with the same type and name.";
          }
          {
            assertion = lib.allUnique (map (plugin: plugin.meta.mainProgram) cfg.plugins);
            message = "my.openbao.server.plugins contains more than one plugin with the same binary name.";
          }
        ];

        warnings =
          lib.optional
            (
              cfg.seal.type == "awskms"
              && cfg.seal.awskms.credentialsEnvironmentFile != null
              && cfg.seal.awskms.sharedCredentialsFile == null
            )
            "my.openbao.server.seal.awskms.credentialsEnvironmentFile is deprecated; prefer sharedCredentialsFile so AWS keys never appear in /proc/<pid>/environ.";

        services.openbao = {
          enable = true;
          inherit (cfg) package;
          settings = mergedSettings;
          extraArgs = lib.optionals (cfg.plugins != [ ]) [
            "-config"
            "${pluginsConfigFile}"
          ];
        };

        services.logrotate.settings.openbao = lib.mkIf cfg.auditLog.enable {
          files = "/var/log/openbao/*.log";
          frequency = "daily";
          maxsize = "50M";
          rotate = 14;
          compress = true;
          delaycompress = true;
          missingok = true;
          notifempty = true;
          # services.openbao uses DynamicUser = true so no static openbao user exists;
          # rely on OpenBao reopening/recreating audit.log (mode 0600) on SIGHUP.
          nocreate = true;
          su = "root root";
          postrotate = "${pkgs.systemd}/bin/systemctl kill -s HUP --kill-who=main openbao.service || true";
        };

        systemd.services.openbao = {
          serviceConfig = {
            AmbientCapabilities = "";
            CapabilityBoundingSet = "";
            DevicePolicy = "closed";
            LockPersonality = true;
            MemorySwapMax = 0;
            NoNewPrivileges = true;
            PrivateDevices = true;
            PrivateTmp = true;
            ProcSubset = "pid";
            ProtectClock = true;
            ProtectControlGroups = true;
            ProtectHome = true;
            ProtectHostname = true;
            ProtectKernelLogs = true;
            ProtectKernelModules = true;
            ProtectKernelTunables = true;
            ProtectProc = "invisible";
            ProtectSystem = "strict";
            RestrictAddressFamilies = [
              "AF_INET"
              "AF_INET6"
              "AF_UNIX"
            ];
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            StateDirectoryMode = "0700";
            SystemCallArchitectures = "native";
            SystemCallFilter = [ "@system-service" ];
            UMask = "0077";
            Environment = lib.mkIf (
              cfg.seal.type == "awskms" && cfg.seal.awskms.sharedCredentialsFile != null
            ) [ "AWS_SHARED_CREDENTIALS_FILE=%d/aws-credentials" ];
            EnvironmentFile = lib.mkIf (
              cfg.seal.type == "awskms"
              && cfg.seal.awskms.sharedCredentialsFile == null
              && cfg.seal.awskms.credentialsEnvironmentFile != null
            ) [ (toString cfg.seal.awskms.credentialsEnvironmentFile) ];
            # OpenBao refuses plugins that resolve to a path outside plugin_directory,
            # so binaries (or env-isolating wrappers) are bind-mounted read-only into
            # /run/openbao/plugins.
            BindReadOnlyPaths = lib.mkIf (cfg.plugins != [ ]) (
              map (plugin: "${wrapPlugin plugin}:${pluginDirectory}/${plugin.meta.mainProgram}") cfg.plugins
            );
            LoadCredential = lib.mkIf (openbaoCredentials != [ ]) openbaoCredentials;
            LogsDirectory = lib.mkIf cfg.auditLog.enable "openbao";
            LogsDirectoryMode = lib.mkIf cfg.auditLog.enable "0700";
          };
        };
      }

      (lib.mkIf cfg.tailscaleServe.enable {
        systemd.services.openbao-tailscale-serve = {
          description = "Expose OpenBao over HTTPS on the tailnet via tailscale serve";
          wantedBy = [ "multi-user.target" ];
          wants = [
            "tailscaled.service"
            "openbao.service"
          ];
          after = [
            "tailscaled.service"
            "tailscaled-autoconnect.service"
            "openbao.service"
          ];
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            TimeoutStartSec = "60s";
            ExecStart = lib.escapeShellArgs [
              (lib.getExe config.services.tailscale.package)
              "serve"
              "--bg"
              "--https=${toString cfg.tailscaleServe.httpsPort}"
              cfg.tailscaleServe.target
            ];
            ExecStop = "-${lib.getExe config.services.tailscale.package} serve --https=${toString cfg.tailscaleServe.httpsPort} off";
          };
        };
      })

      (lib.mkIf cfg.tsidp.enable {
        services.tsidp = {
          enable = true;
          inherit (cfg.tsidp) package environmentFile;
          settings = {
            inherit (cfg.tsidp)
              hostName
              port
              localPort
              useLocalTailscaled
              enableFunnel
              enableSts
              logLevel
              ;
          };
        };
      })

      (lib.mkIf (whoisJwtCfg.enable && whoisJwtCfg.package != null) {
        systemd.services.ts-whois-jwt = {
          description = "Tailscale WhoIs to JWT issuer for OpenBao";
          wantedBy = [ "multi-user.target" ];
          wants = [ "network-online.target" ];
          after = [ "network-online.target" ];
          before = [ "openbao.service" ];
          environment = {
            TS_WHOIS_JWT_STATE_DIR = "/var/lib/ts-whois-jwt";
          }
          // whoisJwtCfg.environment;

          serviceConfig = {
            Type = "simple";
            ExecStart = whoisJwtStart;
            ExecReload = "${lib.getExe' pkgs.coreutils "kill"} -SIGHUP $MAINPID";
            Restart = "on-failure";
            RestartSec = "10s";

            DynamicUser = true;
            StateDirectory = "ts-whois-jwt";
            StateDirectoryMode = "0700";
            WorkingDirectory = "/var/lib/ts-whois-jwt";

            EnvironmentFile = lib.mkIf (whoisJwtCfg.environmentFile != null) [
              (toString whoisJwtCfg.environmentFile)
            ];
            LoadCredential = lib.mkIf (whoisJwtCredentials != [ ]) whoisJwtCredentials;

            # Hardening matching tsidp's tsnet profile.
            AmbientCapabilities = "";
            CapabilityBoundingSet = "";
            DeviceAllow = "";
            DevicePolicy = "closed";
            LockPersonality = true;
            NoNewPrivileges = true;
            PrivateDevices = true;
            PrivateTmp = true;
            PrivateUsers = true;
            ProcSubset = "all"; # tsnet inspects /proc/net/route
            ProtectClock = true;
            ProtectControlGroups = true;
            ProtectHome = true;
            ProtectHostname = true;
            ProtectKernelLogs = true;
            ProtectKernelModules = true;
            ProtectKernelTunables = true;
            ProtectProc = "invisible";
            ProtectSystem = "strict";
            RestrictAddressFamilies = [
              "AF_INET"
              "AF_INET6"
              "AF_UNIX"
              "AF_NETLINK"
            ];
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            SystemCallArchitectures = "native";
            SystemCallFilter = [ "@system-service" ];
            UMask = "0077";
          };
        };
      })
    ]
  );
}
