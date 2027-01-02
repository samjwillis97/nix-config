{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.tangledSpindle;
  system = pkgs.stdenv.hostPlatform.system;
  tangledPackages = inputs.tangled.packages.${system};

  proxyDir = "/run/spindle-openbao-proxy";
  proxyJwtFile = "${proxyDir}/jwt-token";

  proxyConfig = {
    vault.address = cfg.openbao.address;
    auto_auth = {
      method = [
        {
          type = "jwt";
          mount_path = cfg.openbao.mountPath;
          config = {
            role = cfg.openbao.role;
            path = proxyJwtFile;
            remove_jwt_after_reading = false;
          };
        }
      ];
    };
    api_proxy.use_auto_auth_token = true;
    listener = [
      {
        tcp = {
          address = cfg.openbao.proxyListenAddr;
          tls_disable = true;
        };
      }
    ];
  };

  proxyConfigFile = (pkgs.formats.json { }).generate "spindle-openbao-proxy.json" proxyConfig;

  oidcIssuer = lib.removeSuffix "/" cfg.oidc.issuer;

  # Upstream Tangled Spindle currently emits only issuer, jwks_uri, and
  # id_token_signing_alg_values_supported. AWS IAM CreateOpenIDConnectProvider
  # validates OpenID Connect Discovery 1.0 required fields (such as
  # response_types_supported, subject_types_supported, and
  # authorization_endpoint), so serve the complete discovery document from nginx
  # while continuing to proxy /jwks directly to Spindle.
  oidcDiscoveryFile = pkgs.writeText "spindle-openid-configuration.json" (
    builtins.toJSON {
      issuer = oidcIssuer;
      jwks_uri = "${oidcIssuer}/jwks";
      authorization_endpoint = "${oidcIssuer}/authorize";
      response_types_supported = [ "id_token" ];
      subject_types_supported = [ "public" ];
      id_token_signing_alg_values_supported = [ "ES256" ];
      claims_supported = [
        "sub"
        "aud"
        "exp"
        "iat"
        "iss"
        "jti"
        "nbf"
        "repository"
        "ref"
        "sha"
        "actor"
        "engine"
      ];
      scopes_supported = [ "openid" ];
    }
  );

  proxyJwtRefreshScript = pkgs.writeShellScript "spindle-openbao-proxy-jwt-refresh" ''
    set -euo pipefail
    umask 0077

    url=${lib.escapeShellArg (toString cfg.openbao.jwtTokenUrl)}
    dest=${lib.escapeShellArg proxyJwtFile}
    dest_dir="$(${lib.getExe' pkgs.coreutils "dirname"} "$dest")"
    ${lib.getExe' pkgs.coreutils "install"} -d -m 0700 "$dest_dir"

    tmp="$(${lib.getExe' pkgs.coreutils "mktemp"} "$dest_dir/.jwt-tmp.XXXXXX")"
    trap '${lib.getExe' pkgs.coreutils "rm"} -f "$tmp"' EXIT

    ${lib.getExe pkgs.curl} \
      --fail \
      --silent \
      --show-error \
      --retry 3 \
      --retry-delay 2 \
      --max-time 15 \
      -o "$tmp" \
      "$url"

    if [ ! -s "$tmp" ]; then
      echo "spindle-openbao-proxy-jwt-refresh: empty JWT response from $url" >&2
      exit 1
    fi

    ${lib.getExe' pkgs.coreutils "chmod"} 0600 "$tmp"
    ${lib.getExe' pkgs.coreutils "mv"} -f "$tmp" "$dest"
    trap - EXIT
  '';
in
{
  options.my.tangledSpindle = {
    enable = lib.mkEnableOption "self-hosted Tangled Spindle CI runner";

    package = lib.mkOption {
      type = lib.types.package;
      default = tangledPackages.spindle;
      defaultText = lib.literalExpression "inputs.tangled.packages.\${pkgs.stdenv.hostPlatform.system}.spindle";
      description = "Tangled Spindle package.";
    };

    hostname = lib.mkOption {
      type = lib.types.str;
      example = "spindle.williscloud.org";
      description = "Public HTTPS hostname serving this Spindle's did:web document, XRPC API, and OIDC endpoints.";
    };

    listenAddr = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1:6555";
      description = "Local HTTP address Spindle listens on behind the reverse proxy.";
    };

    owner = lib.mkOption {
      type = lib.types.str;
      example = "did:plc:fiej6bmj7qi7ss7b42ze5gdy";
      description = "ATProto DID of the Spindle owner.";
    };

    contactEmail = lib.mkOption {
      type = lib.types.str;
      example = "sam@williscloud.org";
      description = "Operator contact email published by org.tangled.spindle.describeSpindle.";
    };

    admission = lib.mkOption {
      type = lib.types.enum [
        "closed"
        "open"
      ];
      default = "closed";
      description = "Admission policy; keep 'closed' so only the owner and allow-list can run workflows.";
    };

    maxJobCount = lib.mkOption {
      type = lib.types.ints.positive;
      default = 2;
      description = "Maximum number of concurrent workflow jobs.";
    };

    workflowTimeout = lib.mkOption {
      type = lib.types.str;
      default = "20m";
      description = "Maximum runtime for a single workflow.";
    };

    cacheMaxBytes = lib.mkOption {
      type = lib.types.ints.unsigned;
      default = 20 * 1024 * 1024 * 1024;
      description = "Maximum disk cache size in bytes for Spindle workflow caches.";
    };

    keyPath = lib.mkOption {
      type = lib.types.oneOf [
        lib.types.path
        lib.types.str
      ];
      description = "Runtime path to the EC P-256 PEM signing key behind did:web:<hostname>.";
    };

    oidc = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Enable OIDC ID token minting (TANGLED_ID_TOKEN) for trusted workflows.";
      };

      issuer = lib.mkOption {
        type = lib.types.str;
        default = "https://${cfg.hostname}";
        defaultText = lib.literalExpression ''"https://''${config.my.tangledSpindle.hostname}"'';
        description = "HTTPS origin serving /.well-known/openid-configuration and /jwks.";
      };

      keyPath = lib.mkOption {
        type = lib.types.nullOr (
          lib.types.oneOf [
            lib.types.path
            lib.types.str
          ]
        );
        default = null;
        description = "Runtime path to the EC P-256 PEM signing key used for OIDC tokens.";
      };
    };

    images = {
      nixos = lib.mkOption {
        type = lib.types.nullOr lib.types.package;
        default = tangledPackages.spindle-nixos-image;
        defaultText = lib.literalExpression "inputs.tangled.packages.\${pkgs.stdenv.hostPlatform.system}.spindle-nixos-image";
        description = "Default NixOS microVM image exposed as `image: nixos`.";
      };

      nixosLarge = lib.mkOption {
        type = lib.types.nullOr lib.types.package;
        default = tangledPackages.spindle-nixos-large-image;
        defaultText = lib.literalExpression "inputs.tangled.packages.\${pkgs.stdenv.hostPlatform.system}.spindle-nixos-large-image";
        description = "Large NixOS microVM image exposed as `image: nixos-large`.";
      };
    };

    nixCache = {
      readUrls = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [
          "https://cache.nixos.org"
          "https://nix-community.cachix.org"
          "https://cachix.cachix.org"
          "https://cache.numtide.com"
        ];
        description = "Binary cache URLs configured inside Spindle microVM guests.";
      };

      trustedPublicKeys = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [
          "cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY="
          "nix-community.cachix.org-1:mB9FSh9qf2dCimDSUo8Zy7bkq5CX+/rkCWyvRCYg3Fs="
          "cachix.cachix.org-1:eWNHQldwUO7G2VkjpnjDbWwy4KQ/HNxht7H4SSoMckM="
          "niks3.numtide.com-1:DTx8wZduET09hRmMtKdQDxNNthLQETkc/yaX7M4qK0g="
        ];
        description = "Public keys trusted for nixCache.readUrls.";
      };
    };

    openbao = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Back Spindle repository secrets with OpenBao via a local loopback bao proxy.";
      };

      package = lib.mkOption {
        type = lib.types.package;
        default = pkgs.openbao;
        defaultText = lib.literalExpression "pkgs.openbao";
        description = "OpenBao package used for the local bao proxy.";
      };

      address = lib.mkOption {
        type = lib.types.str;
        default = config.my.openbao.agent.address;
        defaultText = lib.literalExpression "config.my.openbao.agent.address";
        description = "Upstream OpenBao server URL reached over Tailscale.";
      };

      mount = lib.mkOption {
        type = lib.types.str;
        default = "spindle";
        description = "OpenBao KV v2 mount dedicated to Spindle repository secrets.";
      };

      mountPath = lib.mkOption {
        type = lib.types.str;
        default = "auth/jwt";
        description = "OpenBao JWT auth mount used by the local bao proxy.";
      };

      role = lib.mkOption {
        type = lib.types.str;
        default = config.networking.hostName;
        defaultText = lib.literalExpression "config.networking.hostName";
        description = "OpenBao JWT role used by the local bao proxy.";
      };

      jwtTokenUrl = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = config.my.openbao.agent.auth.jwt.tokenUrl;
        defaultText = lib.literalExpression "config.my.openbao.agent.auth.jwt.tokenUrl";
        description = "Tailscale WhoIs JWT URL polled to authenticate the local bao proxy.";
      };

      jwtRefreshInterval = lib.mkOption {
        type = lib.types.str;
        default = "30m";
        description = "Refresh cadence for the bao proxy's Tailscale WhoIs JWT.";
      };

      proxyListenAddr = lib.mkOption {
        type = lib.types.str;
        default = "127.0.0.1:8210";
        description = "Loopback address exposed by the local bao proxy to Spindle.";
      };
    };

    ingress = {
      enable = lib.mkEnableOption "exposing Spindle through my.ingress.routes";

      subdomain = lib.mkOption {
        type = lib.types.str;
        default = "spindle";
        description = "Cloudflare zone subdomain for Spindle ingress.";
      };
    };
  };

  config = lib.mkIf cfg.enable (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = !cfg.oidc.enable || cfg.oidc.keyPath != null;
            message = "my.tangledSpindle.oidc.keyPath must be set when my.tangledSpindle.oidc.enable is true.";
          }
          {
            assertion = !cfg.openbao.enable || cfg.openbao.jwtTokenUrl != null;
            message = "my.tangledSpindle.openbao.jwtTokenUrl must be set when my.tangledSpindle.openbao.enable is true.";
          }
          {
            assertion =
              !cfg.openbao.enable
              || lib.hasPrefix "127.0.0.1:" cfg.openbao.proxyListenAddr
              || lib.hasPrefix "[::1]:" cfg.openbao.proxyListenAddr;
            message = "my.tangledSpindle.openbao.proxyListenAddr must bind loopback only.";
          }
        ];

        services.tangled.spindle = {
          enable = true;
          inherit (cfg) package;

          keyPath = toString cfg.keyPath;
          contact.email = cfg.contactEmail;

          server = {
            inherit (cfg)
              hostname
              listenAddr
              owner
              admission
              maxJobCount
              ;
            secrets = {
              provider = if cfg.openbao.enable then "openbao" else "sqlite";
              openbao = {
                proxyAddr = "http://${cfg.openbao.proxyListenAddr}";
                inherit (cfg.openbao) mount;
              };
            };
          };

          # Keep pipeline logs on local disk (/var/log/spindle) instead of S3.
          artifactStores.s3.bucket = "";

          cache = {
            backend = "disk";
            diskDir = "/var/lib/spindle/cache";
            maxBytes = cfg.cacheMaxBytes;
          };

          pipelines = {
            inherit (cfg) workflowTimeout;
            nixCache = {
              inherit (cfg.nixCache) readUrls trustedPublicKeys;
            };
          };

          oidc = lib.mkIf cfg.oidc.enable {
            inherit (cfg.oidc) issuer;
            keyPath = toString cfg.oidc.keyPath;
          };
        };

        systemd.tmpfiles.rules = [
          "d /var/lib/spindle/images 0755 root root -"
          "d /var/lib/spindle/cache 0750 root root -"
        ]
        ++ lib.optional (
          cfg.images.nixos != null
        ) "L+ /var/lib/spindle/images/nixos - - - - ${cfg.images.nixos}"
        ++ lib.optional (
          cfg.images.nixosLarge != null
        ) "L+ /var/lib/spindle/images/nixos-large - - - - ${cfg.images.nixosLarge}";

        systemd.services.spindle = {
          after =
            lib.optional cfg.openbao.enable "spindle-openbao-proxy.service"
            ++ lib.optional config.my.openbao.agent.enable "openbao-agent.service";
          wants =
            lib.optional cfg.openbao.enable "spindle-openbao-proxy.service"
            ++ lib.optional config.my.openbao.agent.enable "openbao-agent.service";
          # Avoid deploy-rs rollback if OpenBao secrets are not yet provisioned
          # on first boot; Restart = "always" retries automatically once ready.
          startLimitIntervalSec = 0;
          serviceConfig.RestartSec = "5s";
        };
      }

      (lib.mkIf cfg.ingress.enable {
        my.ingress.routes.spindle = {
          inherit (cfg.ingress) subdomain;
          upstream = "http://${cfg.listenAddr}";
          websockets = true;
        };

        services.nginx.virtualHosts.spindle.locations."= /.well-known/openid-configuration" =
          lib.mkIf cfg.oidc.enable
            {
              alias = oidcDiscoveryFile;
              extraConfig = ''
                types { }
                default_type application/json;
                add_header Cache-Control "public, max-age=300" always;
              '';
            };
      })

      (lib.mkIf cfg.openbao.enable {
        systemd = {
          timers.spindle-openbao-proxy-jwt-refresh = {
            description = "Refresh OpenBao proxy JWT for Tangled Spindle";
            wantedBy = [ "timers.target" ];
            timerConfig = {
              OnBootSec = "0s";
              OnUnitActiveSec = cfg.openbao.jwtRefreshInterval;
              AccuracySec = "5s";
            };
          };

          services = {
            spindle-openbao-proxy-jwt-refresh = {
              description = "Fetch Tailscale WhoIs JWT for Spindle OpenBao proxy";
              wants = [ "network-online.target" ];
              after = [ "network-online.target" ];
              serviceConfig = {
                Type = "oneshot";
                ExecStart = proxyJwtRefreshScript;
                RuntimeDirectory = "spindle-openbao-proxy";
                RuntimeDirectoryMode = "0700";
                RuntimeDirectoryPreserve = "yes";

                DeviceAllow = "";
                DevicePolicy = "closed";
                NoNewPrivileges = true;
                PrivateDevices = true;
                PrivateTmp = true;
                ProcSubset = "pid";
                ProtectControlGroups = true;
                ProtectHome = true;
                ProtectKernelLogs = true;
                ProtectKernelModules = true;
                ProtectKernelTunables = true;
                ProtectProc = "invisible";
                ProtectSystem = "strict";
                ReadWritePaths = [ proxyDir ];
                RestrictAddressFamilies = [
                  "AF_INET"
                  "AF_INET6"
                  "AF_UNIX"
                ];
                RestrictNamespaces = true;
                RestrictRealtime = true;
                RestrictSUIDSGID = true;
                SystemCallArchitectures = "native";
                SystemCallFilter = [ "@system-service" ];
                UMask = "0077";
              };
            };

            spindle-openbao-proxy = {
              description = "Local OpenBao auto-auth proxy for Tangled Spindle";
              wantedBy = [ "multi-user.target" ];
              wants = [
                "network-online.target"
                "spindle-openbao-proxy-jwt-refresh.service"
              ];
              after = [
                "network-online.target"
                "spindle-openbao-proxy-jwt-refresh.service"
              ];
              before = [ "spindle.service" ];
              startLimitIntervalSec = 0;

              environment = {
                HOME = proxyDir;
              };

              serviceConfig = {
                Type = "simple";
                ExecStart = lib.escapeShellArgs [
                  (lib.getExe cfg.openbao.package)
                  "proxy"
                  "-config"
                  (toString proxyConfigFile)
                ];
                KillSignal = "SIGINT";
                Restart = "on-failure";
                RestartSec = "5s";

                RuntimeDirectory = "spindle-openbao-proxy";
                RuntimeDirectoryMode = "0700";
                RuntimeDirectoryPreserve = "yes";

                DeviceAllow = "";
                DevicePolicy = "closed";
                LockPersonality = true;
                NoNewPrivileges = true;
                PrivateDevices = true;
                PrivateTmp = true;
                ProcSubset = "pid";
                ProtectClock = true;
                ProtectControlGroups = true;
                ProtectHome = true;
                ProtectKernelLogs = true;
                ProtectKernelModules = true;
                ProtectKernelTunables = true;
                ProtectProc = "invisible";
                ProtectSystem = "strict";
                ReadWritePaths = [ proxyDir ];
                RestrictAddressFamilies = [
                  "AF_INET"
                  "AF_INET6"
                  "AF_UNIX"
                ];
                RestrictNamespaces = true;
                RestrictRealtime = true;
                RestrictSUIDSGID = true;
                SystemCallArchitectures = "native";
                SystemCallFilter = [ "@system-service" ];
                UMask = "0077";
              };
            };
          };
        };
      })
    ]
  );
}
