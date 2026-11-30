{
  config,
  lib,
  pkgs,
  unstable,
  ...
}:
let
  pathOrString =
    with lib.types;
    oneOf [
      path
      str
    ];

  secretFileOption =
    name:
    lib.mkOption {
      type = pathOrString;
      description = "Path to the file containing the ${name}";
    };

  cfg = config.my.media.arr;
in
{
  options.my.media.arr = {
    enable = lib.mkEnableOption "Radarr, Sonarr, Prowlarr and Seerr";

    radarr.apiKeyFile = secretFileOption "Radarr API key";
    sonarr.apiKeyFile = secretFileOption "Sonarr API key";
    prowlarr.apiKeyFile = secretFileOption "Prowlarr API key";
    seerr.apiKeyFile = secretFileOption "Seerr API key";

    adminPasswordFile = secretFileOption "shared password for the Radarr, Sonarr and Prowlarr web interfaces";

    openFirewall = lib.mkEnableOption "open firewall ports for the arr services, independent of ingress";

    ingress = {
      enable = lib.mkEnableOption "expose Seerr over ingress";
      exposeAdmin = lib.mkEnableOption "expose Radarr, Sonarr and Prowlarr over ingress";
    };
  };

  config = lib.mkIf (config.my.media.enable && cfg.enable) (
    lib.mkMerge [
      {
        assertions = [
          {
            assertion = config.my.media.jellyfin.enable;
            message = "my.media.arr requires my.media.jellyfin.enable: Seerr authenticates against Jellyfin.";
          }
        ];

        nixflix = {
          radarr = {
            enable = true;
            inherit (cfg) openFirewall;
            config = {
              apiKey._secret = cfg.radarr.apiKeyFile;
              hostConfig = {
                password._secret = cfg.adminPasswordFile;
                # The repository uses my.ingress rather than nixflix's own reverse
                # proxy, so nixflix would otherwise leave these on 0.0.0.0.
                bindAddress = lib.mkDefault "127.0.0.1";
              };
            };
          };

          sonarr = {
            enable = true;
            inherit (cfg) openFirewall;
            config = {
              apiKey._secret = cfg.sonarr.apiKeyFile;
              hostConfig = {
                password._secret = cfg.adminPasswordFile;
                bindAddress = lib.mkDefault "127.0.0.1";
              };
            };
          };

          prowlarr = {
            enable = true;
            inherit (cfg) openFirewall;
            config = {
              apiKey._secret = cfg.prowlarr.apiKeyFile;
              hostConfig = {
                password._secret = cfg.adminPasswordFile;
                bindAddress = lib.mkDefault "127.0.0.1";
              };
            };
          };

          seerr = {
            enable = true;
            # The nixpkgs Seerr is older than the 3.5.0 that nixflix requires.
            package = unstable.seerr;
            inherit (cfg) openFirewall;
            apiKey._secret = cfg.seerr.apiKeyFile;
          };
        };

        # Seerr only sets HOST when nixflix's own reverse proxy is enabled.
        systemd.services = {
          seerr.environment.HOST = lib.mkDefault "127.0.0.1";

          # Seerr's first start runs database migrations and can take longer
          # than the 60 seconds nixflix's setup script waits. Wait for the API
          # first so seerr-setup does not fail on a slow host.
          seerr-wait-for-api = {
            description = "Wait for the Seerr API";
            after = [ "seerr.service" ];
            requires = [ "seerr.service" ];
            wantedBy = [ "multi-user.target" ];

            serviceConfig = {
              Type = "oneshot";
              RemainAfterExit = true;
              TimeoutStartSec = 360;
            };

            script = ''
              for _ in $(${pkgs.coreutils}/bin/seq 1 300); do
                if ${pkgs.curl}/bin/curl -sf "http://${config.nixflix.seerr.connectionAddress}:${toString config.nixflix.seerr.port}/api/v1/status" >/dev/null 2>&1; then
                  exit 0
                fi
                ${pkgs.coreutils}/bin/sleep 1
              done

              echo "Seerr API did not become ready" >&2
              exit 1
            '';
          };

          seerr-setup = {
            after = [ "seerr-wait-for-api.service" ];
            requires = [ "seerr-wait-for-api.service" ];
          };
        };
      }

      {
        # nixflix's ExecStartPost polls each API for 90 seconds, but the units
        # keep systemd's default 90-second start timeout, which also covers
        # ExecStartPost. When a deploy restarts Postgres and the rest of the
        # media stack, Sonarr and Radarr have taken 85 to 90 seconds to answer,
        # so systemd killed them and every unit requiring them failed. nixflix's
        # consumers order directly after these services, so the services must
        # stay activating until the API answers: wait on the anonymous /ping
        # endpoint first, with a longer start timeout.
        systemd.services = lib.genAttrs [ "sonarr" "radarr" "prowlarr" ] (
          name:
          let
            inherit (config.nixflix.${name}.config.hostConfig) port urlBase;
          in
          {
            serviceConfig = {
              TimeoutStartSec = 360;
              ExecStartPost = lib.mkBefore [
                (pkgs.writeShellScript "${name}-wait-for-ping" ''
                  for _ in $(${pkgs.coreutils}/bin/seq 1 300); do
                    if ${pkgs.curl}/bin/curl -sf --max-time 5 "http://127.0.0.1:${toString port}${urlBase}/ping" >/dev/null 2>&1; then
                      exit 0
                    fi
                    ${pkgs.coreutils}/bin/sleep 1
                  done

                  echo "${name} did not answer /ping" >&2
                  exit 1
                '')
              ];
            };
          }
        );
      }

      {
        # nixflix's prowlarr-applications oneshot orders after the *arr config
        # services but has no readiness wait on Prowlarr itself. During a
        # deploy, Prowlarr can spend minutes restarting (its own unit stays
        # activating while ExecStartPost polls /ping), and a curl into a
        # stopped API fails the whole activation and rolls it back. Wait for
        # the API the same way before talking to it.
        systemd.services."prowlarr-applications" = {
          after = [ "prowlarr.service" ];
          serviceConfig = {
            TimeoutStartSec = 360;
            ExecStartPre =
              let
                inherit (config.nixflix.prowlarr.config.hostConfig) port urlBase;
              in
              pkgs.writeShellScript "prowlarr-applications-wait-for-api" ''
                for _ in $(${pkgs.coreutils}/bin/seq 1 300); do
                  if ${pkgs.curl}/bin/curl -sf --max-time 5 "http://127.0.0.1:${toString port}${urlBase}/ping" >/dev/null 2>&1; then
                    exit 0
                  fi
                  ${pkgs.coreutils}/bin/sleep 1
                done

                echo "Prowlarr API did not become ready" >&2
                exit 1
              '';
          };
        };
      }

      (lib.mkIf cfg.ingress.enable {
        my.ingress.routes.seerr = {
          upstream = "http://127.0.0.1:${toString config.nixflix.seerr.port}";
          websockets = true;
        };
      })

      (lib.mkIf cfg.ingress.exposeAdmin {
        my.ingress.routes = {
          radarr = {
            upstream = "http://127.0.0.1:${toString config.nixflix.radarr.config.hostConfig.port}";
            websockets = true;
          };
          sonarr = {
            upstream = "http://127.0.0.1:${toString config.nixflix.sonarr.config.hostConfig.port}";
            websockets = true;
          };
          prowlarr = {
            upstream = "http://127.0.0.1:${toString config.nixflix.prowlarr.config.hostConfig.port}";
            websockets = true;
          };
        };
      })
    ]
  );
}
