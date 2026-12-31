{
  config,
  lib,
  pkgs,
  ...
}:

let
  pathOrString =
    with lib.types;
    oneOf [
      path
      str
    ];
in
{
  options.my.supernote = {
    enable = lib.mkEnableOption "Supernote private cloud";

    ingress.enable = lib.mkEnableOption "Supernote private cloud ingress route";

    dataDir = lib.mkOption {
      type = pathOrString;
      default = "/var/lib/supernote";
      description = "Directory for Supernote private cloud persistent data.";
    };

    secrets = {
      mysqlRootPassword = lib.mkOption {
        type = lib.types.str;
        description = "Name of the SOPS secret containing the MariaDB root password.";
      };

      mysqlPassword = lib.mkOption {
        type = lib.types.str;
        description = "Name of the SOPS secret containing the Supernote MariaDB password.";
      };

      redisPassword = lib.mkOption {
        type = lib.types.str;
        description = "Name of the SOPS secret containing the Redis password.";
      };
    };

    databaseInitScript = lib.mkOption {
      type = pathOrString;
      default = "/etc/supernote/supernotedb.sql";
      description = ''
        Path to the supernotedb.sql file mounted read-only into MariaDB for
        first-time database setup. The default uses the bundled schema.
      '';
    };

    databaseUser = lib.mkOption {
      type = lib.types.str;
      default = "supernote";
      description = "MariaDB user used by the Supernote service.";
    };

    networkName = lib.mkOption {
      type = lib.types.str;
      default = "supernote-net";
      description = "Container network shared by the Supernote services.";
    };

    httpPort = lib.mkOption {
      type = lib.types.port;
      default = 19072;
      description = "Host port mapped to the Supernote HTTP service.";
    };

    https = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = "Expose the Supernote HTTPS service.";
      };

      port = lib.mkOption {
        type = lib.types.port;
        default = 19443;
        description = "Host port mapped to the Supernote HTTPS service.";
      };

      domain = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Domain name for a custom Supernote HTTPS certificate.";
      };

      certificateDirectory = lib.mkOption {
        type = pathOrString;
        default = "${config.my.supernote.dataDir}/sndata/cert";
        description = "Directory containing the custom HTTPS certificate and key.";
      };

      certificateFile = lib.mkOption {
        type = lib.types.nullOr pathOrString;
        default = null;
        description = "Optional SOPS-decrypted custom HTTPS certificate file.";
      };

      keyFile = lib.mkOption {
        type = lib.types.nullOr pathOrString;
        default = null;
        description = "Optional SOPS-decrypted custom HTTPS private key file.";
      };

      certificateName = lib.mkOption {
        type = lib.types.str;
        default = "server.crt";
        description = "Public certificate filename inside certificateDirectory.";
      };

      keyName = lib.mkOption {
        type = lib.types.str;
        default = "server.key";
        description = "Private key filename inside certificateDirectory.";
      };
    };

    automaticSync.enable = lib.mkOption {
      type = lib.types.bool;
      default = true;
      description = "Expose the fixed Supernote automatic synchronization port.";
    };

    epubCss = {
      enable = lib.mkEnableOption ''
        automatic CSS injection into EPUB files synced to the INBOX
      '';

      package = lib.mkOption {
        type = lib.types.package;
        default = pkgs.callPackage ../../packages/supernote-epub-css { };
        defaultText = lib.literalExpression "pkgs.supernote-epub-css";
        description = "The supernote-epub-css package providing the injection tool.";
      };

      css = lib.mkOption {
        type = lib.types.str;
        default = "html, body { font-size: 16pt; }";
        description = "CSS text injected into every EPUB content document.";
      };

      interval = lib.mkOption {
        type = lib.types.str;
        default = "2min";
        description = "How often to scan the INBOX directories for new EPUB files.";
      };
    };

    images = {
      mariadb = lib.mkOption {
        type = lib.types.str;
        default = "mariadb:10.6.24";
        description = "MariaDB image used by the Supernote private cloud.";
      };

      redis = lib.mkOption {
        type = lib.types.str;
        default = "redis:7.4.7";
        description = "Redis image used by the Supernote private cloud.";
      };

      notelib = lib.mkOption {
        type = lib.types.str;
        default = "docker.io/supernote/notelib:6.9.3";
        description = "Supernote note conversion image.";
      };

      service = lib.mkOption {
        type = lib.types.str;
        default = "docker.io/supernote/supernote-service:26.06.04";
        description = "Supernote private cloud service image.";
      };
    };
  };

  config = lib.mkIf config.my.supernote.enable (
    let
      cfg = config.my.supernote;
      backend = config.virtualisation.oci-containers.backend;
      runtimePackage =
        if backend == "docker" then
          config.virtualisation.docker.package
        else
          config.virtualisation.podman.package;
      runtime = lib.getExe runtimePackage;
      containerNames = [
        "supernote-mariadb"
        "supernote-redis"
        "supernote-notelib"
        "supernote-service"
      ];
      secretEnvironmentFile = "/run/supernote/environment";
      sopsSecretNames = [
        cfg.secrets.mysqlRootPassword
        cfg.secrets.mysqlPassword
        cfg.secrets.redisPassword
      ];
      sopsSecretsConfigured = lib.all (name: builtins.hasAttr name config.sops.secrets) sopsSecretNames;
      secretPlaceholder = name: config.sops.placeholder.${name};
      certificateFiles = cfg.https.certificateFile != null && cfg.https.keyFile != null;
      certificateVolumes =
        if certificateFiles then
          [
            "${cfg.https.certificateFile}:/etc/nginx/cert/${cfg.https.certificateName}:ro"
            "${cfg.https.keyFile}:/etc/nginx/cert/${cfg.https.keyName}:ro"
          ]
        else
          [ "${cfg.https.certificateDirectory}:/etc/nginx/cert" ];
      certificateConditions =
        if certificateFiles then
          [
            cfg.https.certificateFile
            cfg.https.keyFile
          ]
        else
          [
            "${cfg.https.certificateDirectory}/${cfg.https.certificateName}"
            "${cfg.https.certificateDirectory}/${cfg.https.keyName}"
          ];
      sndataDir = "${cfg.dataDir}/sndata";
      databaseDataDir = "${cfg.dataDir}/mariadb";
      redisDataDir = "${cfg.dataDir}/redis";
      supernoteDataDir = "${cfg.dataDir}/supernote_data";
    in
    {
      my.virtualisation.containers.enable = true;
      environment.etc."supernote/supernotedb.sql" = {
        source = ./supernotedb.sql;
        mode = "0640";
      };

      assertions = [
        {
          assertion = sopsSecretsConfigured;
          message = "my.supernote.secrets must reference declared sops.secrets entries.";
        }
        {
          assertion = cfg.https.enable || cfg.https.domain == null;
          message = "my.supernote.https.domain requires my.supernote.https.enable.";
        }
        {
          assertion =
            (cfg.https.certificateFile == null && cfg.https.keyFile == null)
            || (cfg.https.certificateFile != null && cfg.https.keyFile != null);
          message = "my.supernote.https.certificateFile and keyFile must be set together.";
        }
      ];

      my.ingress.routes.supernote = lib.mkIf cfg.ingress.enable {
        upstream = "http://127.0.0.1:${toString cfg.httpPort}";
        websockets = false;
      };

      services.nginx = lib.mkIf cfg.ingress.enable {
        virtualHosts.supernote = {
          locations."/".extraConfig = ''
            proxy_set_header X-Forwarded-Scheme $scheme;
            proxy_set_header X-Forwarded-Port $server_port;

            proxy_buffering on;
            proxy_buffer_size 4k;
            proxy_buffers 8 4k;

            proxy_connect_timeout 6000s;
            proxy_send_timeout 6000s;
            proxy_read_timeout 6000s;
          '';

          extraConfig = ''
            client_max_body_size 20480m;

            location ~ ^/socket.io/(.*) {
              proxy_ignore_client_abort on;
              proxy_http_version 1.1;
              proxy_connect_timeout 60s;
              proxy_read_timeout 3600s;
              proxy_send_timeout 3600s;
              proxy_set_header X-NginX-Proxy true;
              proxy_set_header Upgrade $http_upgrade;
              proxy_set_header Connection "$connection_upgrade";
              proxy_pass http://127.0.0.1:${toString cfg.httpPort};
              proxy_redirect off;
              proxy_set_header Host $host;
              proxy_set_header X-Real-IP $remote_addr;
              proxy_set_header X-Forwarded-Proto $scheme;
              proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
            }
          '';
        };
      };

      sops.templates."supernote-environment" = lib.mkIf sopsSecretsConfigured {
        path = secretEnvironmentFile;
        mode = "0400";
        content = ''
          MYSQL_ROOT_PASSWORD=${secretPlaceholder cfg.secrets.mysqlRootPassword}
          MYSQL_PASSWORD=${secretPlaceholder cfg.secrets.mysqlPassword}
          REDIS_PASSWORD=${secretPlaceholder cfg.secrets.redisPassword}
        '';
        restartUnits = map (name: "${name}.service") containerNames;
      };

      systemd = {
        tmpfiles.rules = map (directory: "d ${directory} 0750 root root -") [
          cfg.dataDir
          databaseDataDir
          redisDataDir
          supernoteDataDir
          "${sndataDir}/cert"
          "${sndataDir}/convert"
          "${sndataDir}/logs/app"
          "${sndataDir}/logs/cloud"
          "${sndataDir}/logs/web"
          "${sndataDir}/recycle"
        ];

        timers.supernote-epub-css = lib.mkIf cfg.epubCss.enable {
          wantedBy = [ "timers.target" ];
          timerConfig = {
            OnBootSec = "5min";
            OnUnitActiveSec = cfg.epubCss.interval;
            AccuracySec = "30s";
          };
        };

        services = lib.mkMerge [
          {
            supernote-network = {
              description = "Create the Supernote container network";
              wantedBy = [ "multi-user.target" ];
              wants = [
                "network-online.target"
                "${backend}.service"
              ];
              after = [
                "network-online.target"
                "${backend}.service"
              ];
              before = map (name: "${name}.service") containerNames;
              path = [ runtimePackage ];
              serviceConfig = {
                Type = "oneshot";
                RemainAfterExit = true;
              };
              script = ''
                if ! ${runtime} network inspect ${lib.escapeShellArg cfg.networkName} >/dev/null 2>&1; then
                  ${runtime} network create ${lib.escapeShellArg cfg.networkName}
                fi
              '';
            };

            supernote-mariadb.unitConfig.ConditionPathExists = [
              secretEnvironmentFile
              cfg.databaseInitScript
            ];
            supernote-redis.unitConfig.ConditionPathExists = secretEnvironmentFile;
            supernote-service.unitConfig.ConditionPathExists = [
              secretEnvironmentFile
              cfg.databaseInitScript
            ]
            ++ lib.optionals (cfg.https.domain != null) certificateConditions;

            supernote-epub-css = lib.mkIf cfg.epubCss.enable {
              description = "Inject CSS into EPUB files in the Supernote INBOX";
              documentation = [
                "file://${toString ../../docs/services.md}#supernote-private-cloud"
              ];
              wantedBy = [ "multi-user.target" ];
              after = [ "supernote-network.service" ];
              unitConfig = {
                # Without the environment file the tool cannot reconcile sync
                # metadata; skip instead of failing repeatedly at boot.
                ConditionPathExists = secretEnvironmentFile;
              };
              serviceConfig = {
                Type = "oneshot";
                ExecStart = lib.concatStringsSep " " [
                  (lib.getExe cfg.epubCss.package)
                  "--data-dir ${supernoteDataDir}"
                  "--container-runtime ${runtime}"
                  "--container supernote-mariadb"
                  "--db-user ${cfg.databaseUser}"
                  "--database supernotedb"
                  "--container-environment-file /run/supernote-environment"
                  "--css-file ${pkgs.writeText "supernote-epub-css.css" cfg.epubCss.css}"
                ];
              };
            };
          }
          (lib.genAttrs containerNames (_: {
            requires = [ "supernote-network.service" ];
            after = [ "supernote-network.service" ];
          }))
        ];
      };
      virtualisation.oci-containers.containers = {
        supernote-mariadb = {
          image = cfg.images.mariadb;
          serviceName = "supernote-mariadb";
          networks = [ cfg.networkName ];
          environmentFiles = [ secretEnvironmentFile ];
          environment = {
            MYSQL_DATABASE = "supernotedb";
            MYSQL_USER = cfg.databaseUser;
          };
          volumes = [
            "${databaseDataDir}:/var/lib/mysql"
            "${cfg.databaseInitScript}:/docker-entrypoint-initdb.d/supernotedb.sql:ro"
          ]
          # Read-only copy of the secret environment so the epub CSS tool can
          # expand MYSQL_PASSWORD inside the container shell instead of a
          # host process argument.
          ++ lib.optionals cfg.epubCss.enable [
            "${secretEnvironmentFile}:/run/supernote-environment:ro"
          ];
        };

        supernote-redis = {
          image = cfg.images.redis;
          serviceName = "supernote-redis";
          networks = [ cfg.networkName ];
          environmentFiles = [ secretEnvironmentFile ];
          cmd = [
            "sh"
            "-c"
            ''exec redis-server --requirepass "$REDIS_PASSWORD" --dir /data --dbfilename dump.rdb''
          ];
          volumes = [ "${redisDataDir}:/data" ];
        };

        supernote-notelib = {
          image = cfg.images.notelib;
          serviceName = "supernote-notelib";
          networks = [ cfg.networkName ];
        };

        supernote-service = {
          image = cfg.images.service;
          serviceName = "supernote-service";
          networks = [ cfg.networkName ];
          dependsOn = [
            "supernote-mariadb"
            "supernote-redis"
            "supernote-notelib"
          ];
          environmentFiles = [ secretEnvironmentFile ];
          environment = {
            DB_HOSTNAME = "supernote-mariadb";
            MYSQL_DATABASE = "supernotedb";
            MYSQL_USER = cfg.databaseUser;
            REDIS_HOST = "supernote-redis";
            REDIS_PORT = "6379";
          }
          // lib.optionalAttrs (cfg.https.domain != null) {
            DOMAIN_NAME = cfg.https.domain;
            SSL_CERT_NAME = cfg.https.certificateName;
            SSL_KEY_NAME = cfg.https.keyName;
          };
          ports = [
            "127.0.0.1:${toString cfg.httpPort}:8080"
          ]
          ++ lib.optional cfg.https.enable "127.0.0.1:${toString cfg.https.port}:443"
          ++ lib.optional cfg.automaticSync.enable "127.0.0.1:18072:18072";
          volumes = [
            "${sndataDir}/recycle:/home/supernote/recycle"
            "${supernoteDataDir}:/home/supernote/data"
            "${sndataDir}/logs/cloud:/home/supernote/cloud/logs"
            "${sndataDir}/logs/app:/home/supernote/logs"
            "${sndataDir}/logs/web:/var/log/nginx"
            "${sndataDir}/convert:/home/supernote/convert"
            "/etc/localtime:/etc/localtime:ro"
          ]
          ++ lib.optionals (cfg.https.domain != null) certificateVolumes;
        };
      };
    }
  );
}
