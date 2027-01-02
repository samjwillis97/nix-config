{
  config,
  lib,
  pkgs,
  ...
}:
let
  # Radarr and Sonarr can be unresponsive for minutes while a generation
  # switch pulls a container image, and recyclarr's own HTTP client gives up
  # after 100 s. A catch-up run started by the persistent timer during a
  # switch therefore fails — and a failed (or auto-restarting) unit makes
  # switch-to-configuration exit 4, which rolls the whole deploy back. Wait
  # for both APIs to answer (authenticated, so the database is actually
  # reachable) before syncing instead.
  waitArrsReady = pkgs.writeShellScript "recyclarr-wait-for-arrs" ''
    set -eu
    sonarr_key="$(<"$CREDENTIALS_DIRECTORY/2__run_openbao-secrets_sonarr_api-key")"
    radarr_key="$(<"$CREDENTIALS_DIRECTORY/1__run_openbao-secrets_radarr_api-key")"
    attempts=40
    until
      ${lib.getExe pkgs.curl} -fsS -H "X-Api-Key: $sonarr_key" http://127.0.0.1:8989/api/v3/system/status >/dev/null &&
        ${lib.getExe pkgs.curl} -fsS -H "X-Api-Key: $radarr_key" http://127.0.0.1:7878/api/v1/system/status >/dev/null
    do
      attempts=$((attempts - 1))
      if [ "$attempts" -le 0 ]; then
        echo "Radarr/Sonarr APIs not ready after 10 minutes" >&2
        exit 1
      fi
      sleep 15
    done
  '';

  # Retry the sync in-process: while this script sleeps between attempts the
  # unit is "activating", which the activation's unit scan treats as healthy —
  # unlike a failed unit or one sitting in auto-restart, either of which fails
  # the whole switch.
  recyclarrSync = pkgs.writeShellScript "recyclarr-sync-with-retries" ''
    set -eu
    attempt=1
    until ${config.services.recyclarr.package}/bin/recyclarr sync --config /var/lib/recyclarr/config.yml; do
      if [ "$attempt" -ge 3 ]; then
        exit 1
      fi
      attempt=$((attempt + 1))
      echo "recyclarr sync failed (attempt $attempt of 3); retrying in 60 s" >&2
      sleep 60
    done
  '';
in
{
  imports = [
    ./hardware-configuration.nix
  ];

  config = {
    boot.plymouth.enable = lib.mkForce false;

    networking = {
      nameservers = [
        "1.1.1.1"
        "8.8.8.8"
      ];
      networkmanager.enable = true;

      # Expose *arr (Radarr/Sonarr/Prowlarr), Seerr, and Decypharr admin UIs
      # only on tailscale0 (never LAN). Jellyfin remains open on LAN for local
      # streaming clients.
      firewall.interfaces.tailscale0.allowedTCPPorts = [
        5055
        7878
        8282
        8989
        9696
      ];
    };

    services.postgresql.settings = {
      # Every nixflix service (Radarr, Sonarr, Prowlarr, Seerr) shares this
      # instance and its *arr apps hold per-database connection pools. From
      # 2026-11-27 20:25 AEDT a pool grew past the default 100 slots and
      # stayed there, breaking Radarr and Seerr with 53300 errors until the
      # next reboot (logs could not pin which client leaked). Headroom and a
      # server-side reaper guard against a repeat without a reboot.
      max_connections = 300;

      # Kill connections the client never reuses. Pooled *arr connections are
      # picked up again well inside this window; the apps reconnect on the
      # next query. idle_in_transaction_session_timeout catches clients that
      # open a transaction and stall in it.
      idle_session_timeout = "10min";
      idle_in_transaction_session_timeout = "5min";
    };

    # Keep Nix builds from monopolizing this shared media server.
    nix.settings = {
      max-jobs = 1;
      cores = 2;
    };

    systemd = {
      enableEmergencyMode = false;
      services = {
        nix-daemon.serviceConfig = {
          CPUWeight = 50;
          IOWeight = 50;
        };
        # Seerr is loopback-only by default; bind all interfaces so it is
        # reachable over tailscale0 (firewall blocks LAN access).
        seerr.environment.HOST = lib.mkForce "0.0.0.0";

        # nixflix's downloadarr also tries to add the Decypharr Usenet
        # SABnzbd client to Prowlarr. Prowlarr rejects that client with HTTP
        # 400 and does not need a download client; Radarr/Sonarr still get it.
        prowlarr-downloadclients = {
          enable = false;
          wantedBy = lib.mkForce [ ];
        };

        # Recyclarr must not fail a generation switch: see waitArrsReady and
        # recyclarrSync above for how a switch-time run stays healthy. Don't
        # restart it on unit changes (the running instance keeps syncing fine),
        # and retry failed runs instead of staying failed until the next day.
        recyclarr = {
          restartIfChanged = false;
          serviceConfig = {
            Restart = "on-failure";
            RestartSec = "5min";
            ExecStartPre = [ waitArrsReady ];
            ExecStart = lib.mkForce recyclarrSync;
          };
        };
      };
    };

    my = {
      users = [ "sam" ];
      dix.enable = true;
      actual = {
        enable = true;
        ingress.enable = true;
      };

      amp = {
        enable = true;
        runner = {
          enable = true;
          desktop.enable = true;
          apiKeyFile = config.my.openbao.agent.secrets."amp-api-key".path;
          githubTokenFile = config.my.openbao.agent.secrets."amp-github-token".path;
        };
      };

      observability = {
        logs = {
          enable = true;
          retention = "14d";
          mcp.enable = true;
        };
        probe.enable = true;
        triage = {
          enable = true;
          runnerDir = "/var/lib/amp/code/code/github.com/samjwillis97/nix-config";
        };
      };

      # Network-wide DNS ad blocking. Point the router's DHCP DNS (or
      # individual clients) at the LAN address below; Tailscale clients can use
      # the Tailscale address as a custom nameserver. The LAN address must stay
      # reserved for teeny in the router's DHCP settings.
      adguardhome = {
        enable = true;
        openFirewall = true;
        listenAddresses = [
          "127.0.0.1"
          "192.168.4.97"
          "100.121.18.32"
        ];
      };

      # Open Private Cloud (nixos-modules/supernote-opc) — the live Supernote
      # server and Amp MCP endpoint.
      supernoteOpc = {
        enable = true;
        ingress.enable = true;
        mcp.enable = true;
        # Gemini OCR + embeddings and the LLM Wiki. Store the key
        # "gemini-api-key" (a paid-tier Gemini API key) in OpenBao at
        # kv/shared/supernote-opc/app (mapped to
        # my.openbao.agent.secrets."supernote-opc/gemini-api-key").
        ai.gemini.enable = true;
        wiki.enable = true;
        mcpDomain = "supernote-opc-mcp-teeny.williscloud.org";
        domain = "supernote-opc-teeny.williscloud.org";
        adminEmail = "sam@williscloud.org"; # confirm address before deploy
        secrets.adminPassword = "supernote-opc/admin-password";
        # Signed webhooks to the bridge below. 10.88.0.1 is Podman's default
        # gateway; the supernote-bridge-opc VM check confirms it.
        webhooks = {
          enable = true;
          url = "http://10.88.0.1:18090/webhook";
        };
      };

      # Turns handwriting synced to OPC into Supernote tasks and Fastmail
      # events (nixos-modules/supernote-bridge, docs/services.md).
      supernoteBridge = {
        enable = true;
        api = {
          ingress.enable = true;
          domain = "supernote-bridge-teeny.williscloud.org";
        };
        # Amp orb webhook that starts agent threads for device requests. Its URL
        # and signing secret are the OpenBao agent secrets
        # supernote-bridge/webhook-amp-url and
        # supernote-bridge/webhook-amp-secret.
        webhooks.subscribers.amp = { };
        caldav.user = "swillis@fastmail.com";
        llm = {
          baseUrl = "https://opencode.ai/inference/go/openai/v1";
          model = "glm-5.3";
          structuredOutput = "none";
        };
      };

      media = {
        enable = true;

        jellyfin = {
          enable = true;
          apiKeyFile = config.my.openbao.agent.secrets."jellyfin/api-key".path;
          adminPasswordFile = config.my.openbao.agent.secrets."jellyfin/admin-password".path;
          openFirewall = true;
          ingress.enable = true;
          # A merge should not restart the media stack while someone is
          # watching, so CI skips this host while a Jellyfin session plays.
          holdDeploysWhileStreaming = true;

          # Automatically map the users from secrets to the jellyfin configuration. The secrets are expected to be in the format "jellyfin/users/<username>/password".
          users =
            lib.mapAttrs'
              (name: _value: {
                name = builtins.elemAt (builtins.match "jellyfin/users/(.*)/password" name) 0;
                value = {
                  password = config.my.openbao.agent.secrets.${name}.path;
                };
              })
              (
                lib.filterAttrs (
                  _name: _value: builtins.match "jellyfin/users/(.*)/password" _name != null
                ) config.my.openbao.agent.secrets
              );

          xtream = {
            baseUrlFile = config.my.openbao.agent.secrets."xtream/base-url".path;
            usernameFile = config.my.openbao.agent.secrets."xtream/username".path;
            passwordFile = config.my.openbao.agent.secrets."xtream/password".path;

            channels = {
              "234" = [
                "441368"
                "441313"
                "441312"
                "441311"
                "441310"
                "441309"
                "441308"
                "441307"
                "441306"
                "441305"
                "441304"
                "441360"
                "441302"
                "441301"
              ];

              "303" = [
                "588072"
                "588070"
                "588067"
                "588066"
                "2043935"
                "588063"
                "707004"
                "1744758"
              ];

              "1731" = [
                "1290246"
                "1290245"
                "1290247"
                "1290248"
              ];

              "1984" = [
                "1537642"
                "1537641"
                "1537640"
                "1537637"
              ];
            };
          };
        };

        arr = {
          enable = true;
          radarr.apiKeyFile = config.my.openbao.agent.secrets."radarr/api-key".path;
          sonarr.apiKeyFile = config.my.openbao.agent.secrets."sonarr/api-key".path;
          prowlarr.apiKeyFile = config.my.openbao.agent.secrets."prowlarr/api-key".path;
          seerr.apiKeyFile = config.my.openbao.agent.secrets."seerr/api-key".path;
          adminPasswordFile = config.my.openbao.agent.secrets."arr/admin-password".path;
          # Seerr is the user-facing request UI (also behind Cloudflare
          # ingress). The admin UIs and Seerr direct port are exposed only on
          # tailscale0 via networking.firewall.interfaces.tailscale0, never on
          # the LAN.
          ingress.enable = true;
          openFirewall = false;
        };

        decypharr = {
          enable = true;
          apiTokenFile = config.my.openbao.agent.secrets."decypharr/api-token".path;
          # The web interface can delete downloads. Expose it only on
          # tailscale0 via networking.firewall.interfaces.tailscale0, never on
          # the LAN or through the Cloudflare ingress.
          ingress.enable = false;
          openFirewall = false;
          bindAddress = "0.0.0.0";

          usenet = {
            enable = true;
            host = "news.newshosting.com";
            backbone = "omicron";
            maxConnections = 20;
            usernameFile = config.my.openbao.agent.secrets."newshosting/username".path;
            passwordFile = config.my.openbao.agent.secrets."newshosting/password".path;
          };
        };

        backup = {
          enable = true;
          repository = "b2:swillis-media-backups:teeny";
          b2AccountIdFile = config.my.openbao.agent.secrets."media-backup/b2-account-id".path;
          b2AccountKeyFile = config.my.openbao.agent.secrets."media-backup/b2-application-key".path;
          passwordFile = config.my.openbao.agent.secrets."media-backup/restic-password".path;
        };
      };

      cloudflared = {
        enable = true;
        connector = {
          enable = true;
          tokenFile = config.my.openbao.agent.secrets."cloudflared-token".path;
        };
      };

      tailscale = {
        enable = true;
        ssh.enable = true;
      };

      openbao = {
        agent = {
          enable = true;
          tailscaleTag = "tag:server";
          beforeUnits = [
            "decypharr.service"
            "jellyfin.service"
            "jellyfin-api-key.service"
            "jellyfin-livetv.service"
            "jellyfin-setup-wizard.service"
            "jellyfin-users.service"
            "prowlarr.service"
            "prowlarr-applications.service"
            "prowlarr-indexers.service"
            "prowlarr-setup.service"
            "radarr.service"
            "radarr-setup.service"
            "recyclarr.service"
            "seerr.service"
            "seerr-env.service"
            "seerr-jellyfin.service"
            "seerr-radarr.service"
            "seerr-setup.service"
            "seerr-sonarr.service"
            "seerr-users.service"
            "sonarr.service"
            "sonarr-setup.service"
            "supernote-opc.service"
            "supernote-opc-register.service"
          ];
          secrets = {
            "media-backup/b2-account-id" = {
              secretPath = "shared/media-backup/b2";
              key = "account-id";
            };
            "media-backup/b2-application-key" = {
              secretPath = "shared/media-backup/b2";
              key = "application-key";
            };
            "media-backup/restic-password" = {
              secretPath = "shared/media-backup/restic";
              key = "password";
            };
            "cloudflared-token" = {
              secretPath = "hosts/teeny/cloudflared";
              key = "token";
              restartUnits = [ "cloudflared-tunnel.service" ];
            };
            "amp-api-key" = {
              secretPath = "hosts/teeny/amp";
              key = "api-key";
              restartUnits = [ "amp-runner.service" ];
            };
            "amp-github-token" = {
              secretPath = "hosts/teeny/amp";
              key = "github-token";
              restartUnits = [ "amp-runner.service" ];
            };
            "supernote-opc/admin-password" = {
              secretPath = "shared/supernote-opc/app";
              key = "admin-password";
            };
            "supernote-opc/gemini-api-key" = {
              secretPath = "shared/supernote-opc/app";
              key = "gemini-api-key";
              restartUnits = [ "supernote-opc.service" ];
            };
            "supernote-opc/webhook-secret" = {
              secretPath = "shared/supernote-opc/app";
              key = "webhook-secret";
              restartUnits = [
                "supernote-opc.service"
                "supernote-bridge.service"
              ];
            };
            "supernote-bridge/opc-api-key" = {
              secretPath = "shared/supernote-bridge/app";
              key = "opc-api-key";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/llm-api-key" = {
              secretPath = "shared/supernote-bridge/app";
              key = "llm-api-key";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/caldav-password" = {
              secretPath = "shared/supernote-bridge/app";
              key = "caldav-password";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/api-device-token" = {
              secretPath = "shared/supernote-bridge/app";
              key = "api-device-token";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/api-agent-token" = {
              secretPath = "shared/supernote-bridge/app";
              key = "api-agent-token";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/webhook-amp-url" = {
              secretPath = "shared/supernote-bridge/app";
              key = "webhook-amp-url";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "supernote-bridge/webhook-amp-secret" = {
              secretPath = "shared/supernote-bridge/app";
              key = "webhook-amp-secret";
              restartUnits = [ "supernote-bridge.service" ];
            };
            "jellyfin/api-key" = {
              secretPath = "shared/media/jellyfin";
              key = "api-key";
            };
            "jellyfin/admin-password" = {
              secretPath = "shared/media/jellyfin";
              key = "admin-password";
            };
            "jellyfin/users/sam/password" = {
              secretPath = "shared/media/jellyfin";
              key = "user-sam-password";
            };
            "xtream/base-url" = {
              secretPath = "shared/media/xtream";
              key = "base-url";
            };
            "xtream/username" = {
              secretPath = "shared/media/xtream";
              key = "username";
            };
            "xtream/password" = {
              secretPath = "shared/media/xtream";
              key = "password";
            };
            "arr/admin-password" = {
              secretPath = "shared/media/arr";
              key = "admin-password";
            };
            "radarr/api-key" = {
              secretPath = "shared/media/arr";
              key = "radarr-api-key";
            };
            "sonarr/api-key" = {
              secretPath = "shared/media/arr";
              key = "sonarr-api-key";
            };
            "prowlarr/api-key" = {
              secretPath = "shared/media/arr";
              key = "prowlarr-api-key";
            };
            "seerr/api-key" = {
              secretPath = "shared/media/arr";
              key = "seerr-api-key";
            };
            "usenet-indexer/base-url" = {
              secretPath = "shared/media/usenet-indexer";
              key = "base-url";
            };
            "usenet-indexer/api-key" = {
              secretPath = "shared/media/usenet-indexer";
              key = "api-key";
            };
            "newshosting/username" = {
              secretPath = "shared/media/newshosting";
              key = "username";
            };
            "newshosting/password" = {
              secretPath = "shared/media/newshosting";
              key = "password";
            };
            "decypharr/api-token" = {
              secretPath = "shared/media/decypharr";
              key = "api-token";
            };
          };
        };

        server = {
          enable = true;
          apiAddress = "https://teeny.tailfba7c.ts.net";
          plugins = [
            pkgs.openbaoPlugins.secrets-aws
            pkgs.openbaoPlugins.secrets-github
          ];
          seal = {
            type = "awskms";
            awskms = {
              region = "ap-southeast-2";
              kmsKeyId = "alias/openbao-teeny-unseal";
              sharedCredentialsFile = "/var/lib/openbao-bootstrap/aws-credentials";
            };
          };
          tailscaleServe = {
            enable = true;
            httpsPort = 443;
          };
          # Both tsnet nodes now use persisted state in /var/lib/ts-whois-jwt
          # and /var/lib/tsidp; the one-time bootstrap auth keys are consumed.
          whoisJwt.enable = true;
          tsidp.enable = true;
          backup = {
            enable = true;
            repository = "b2:swillis-media-backups:openbao";
            b2AccountIdFile = config.my.openbao.agent.secrets."media-backup/b2-account-id".path;
            b2AccountKeyFile = config.my.openbao.agent.secrets."media-backup/b2-application-key".path;
            passwordFile = config.my.openbao.agent.secrets."media-backup/restic-password".path;
          };
        };
      };

      deploy-rs = {
        enable = true;
        githubActions.enable = true;
      };
    };

    nixflix = {
      radarr.config.hostConfig.bindAddress = lib.mkForce "0.0.0.0";
      sonarr.config.hostConfig.bindAddress = lib.mkForce "0.0.0.0";
      prowlarr.config.hostConfig.bindAddress = lib.mkForce "0.0.0.0";

      # The TRaSH 4K profiles include 1080p/720p fallbacks, so a single
      # Radarr/Sonarr instance can prefer 4K and still grab HD when needed.
      recyclarr = {
        enable = true;
        radarrQuality = "4K";
        sonarrQuality = "4K";
      };

      # Sonarr has no season-vs-episode weight. The TRaSH "Season Pack"
      # custom format scores full-season releases at +10, which also makes a
      # pack count as an upgrade for episodes already on disk. Sonarr still
      # requires every episode in the season to have aired, and quality still
      # ranks above custom-format score.
      recyclarr.config.sonarr.sonarr.custom_formats = [
        {
          trash_ids = [ "3bc5f395426614e155e585a2f056cdf1" ]; # Season Pack
          assign_scores_to = [
            {
              trash_id = "dfa5eaae7894077ad6449169b6eb03e0"; # WEB-2160p (Alternative)
              score = 10;
            }
          ];
        }
      ];

      # Keep Seerr on the combined 4K profiles. These remain the default
      # (non-4K) instances; the profiles handle the 4K-to-1080p fallback.
      seerr = {
        radarr.Radarr = {
          apiKey = config.nixflix.radarr.config.apiKey;
          activeProfileName = "[SQP] SQP-1 (2160p)";
          isDefault = true;
        };
        sonarr.Sonarr = {
          apiKey = config.nixflix.sonarr.config.apiKey;
          activeProfileName = "WEB-2160p (Alternative)";
          isDefault = true;
        };
      };

      # The Prowlarr reconciler deletes indexers that are not listed here on
      # every deploy. Keep the indexer identity out of this public repo: use
      # the generic Newznab schema and read the base URL and API key from
      # OpenBao at runtime.
      prowlarr.config.indexers = [
        {
          name = "Usenet Indexer";
          schemaName = "Generic Newznab";
          baseUrl._secret = config.my.openbao.agent.secrets."usenet-indexer/base-url".path;
          apiKey._secret = config.my.openbao.agent.secrets."usenet-indexer/api-key".path;
        }
      ];
    };

  };

}
