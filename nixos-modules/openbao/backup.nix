{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.openbao.server.backup;

  pathOrStr =
    with lib.types;
    oneOf [
      path
      str
    ];

  localRepoPath =
    if lib.hasPrefix "local:" cfg.repository then
      lib.removePrefix "local:" cfg.repository
    else if lib.hasPrefix "/" cfg.repository then
      cfg.repository
    else
      null;

  hasB2Creds = cfg.b2AccountIdFile != null && cfg.b2AccountKeyFile != null;

  credentials = [
    "restic-password:${toString cfg.passwordFile}"
  ]
  ++ lib.optionals hasB2Creds [
    "b2-account-id:${toString cfg.b2AccountIdFile}"
    "b2-account-key:${toString cfg.b2AccountKeyFile}"
  ]
  ++ lib.optional (cfg.jwtTokenFile != null) "jwt-token:${toString cfg.jwtTokenFile}";

  localServerAfter = lib.optionals (config.my.openbao.server.enable or false) [
    "openbao.service"
    "ts-whois-jwt.service"
  ];

  fetchJwtScript =
    if cfg.jwtTokenFile != null then
      ''
        cp "$CREDENTIALS_DIRECTORY/jwt-token" "$jwt_file"
        chmod 0600 "$jwt_file"
      ''
    else
      ''
        curl \
          --fail \
          --silent \
          --show-error \
          --max-filesize 65536 \
          ${lib.optionalString (!cfg.allowInsecureHttpJwt) "--proto '=https' \\"}
          --max-time 15 \
          ${lib.escapeShellArg (toString cfg.jwtTokenUrl)} > "$jwt_file"
        chmod 0600 "$jwt_file"
      '';

  backupScript = pkgs.writeShellScript "openbao-backup" ''
    set -euo pipefail
    umask 0077

    export RESTIC_REPOSITORY=${lib.escapeShellArg cfg.repository}
    export RESTIC_CACHE_DIR=/var/cache/restic-openbao
    RESTIC_PASSWORD="$(<"$CREDENTIALS_DIRECTORY/restic-password")"
    export RESTIC_PASSWORD

    if [ -r "$CREDENTIALS_DIRECTORY/b2-account-id" ]; then
      B2_ACCOUNT_ID="$(<"$CREDENTIALS_DIRECTORY/b2-account-id")"
      export B2_ACCOUNT_ID
    fi
    if [ -r "$CREDENTIALS_DIRECTORY/b2-account-key" ]; then
      B2_ACCOUNT_KEY="$(<"$CREDENTIALS_DIRECTORY/b2-account-key")"
      export B2_ACCOUNT_KEY
    fi

    snap_dir=/run/openbao-backup
    snap_file="$snap_dir/openbao.snap"
    install -d -m 0700 "$snap_dir"

    tmpdir="$(mktemp -d "$snap_dir/tmp.XXXXXX")"
    jwt_file="$tmpdir/jwt"
    login_payload="$tmpdir/login.json"
    login_resp="$tmpdir/login-resp.json"
    token_hdr="$tmpdir/token.hdr"
    bao_addr=${lib.escapeShellArg cfg.openbaoAddress}
    bao_token=""

    revoke_token() {
      if [ -n "$bao_token" ]; then
        printf 'X-Vault-Token: %s\n' "$bao_token" > "$token_hdr" 2>/dev/null || true
        chmod 0600 "$token_hdr" 2>/dev/null || true
        curl --fail --silent --max-time 10 \
          --request POST \
          --header "@$token_hdr" \
          "$bao_addr/v1/auth/token/revoke-self" >/dev/null 2>&1 || true
        bao_token=""
        rm -f "$token_hdr"
      fi
    }

    cleanup() {
      rc=$?
      revoke_token
      rm -f "$snap_file"
      rm -rf "$tmpdir"
      exit "$rc"
    }
    trap cleanup EXIT

    ${fetchJwtScript}
    if [ ! -s "$jwt_file" ]; then
      echo "Obtained JWT is empty" >&2
      exit 1
    fi

    jq -n \
      --rawfile jwt "$jwt_file" \
      --arg role ${lib.escapeShellArg cfg.jwtRole} \
      '{role: $role, jwt: ($jwt | gsub("\\s+"; ""))}' > "$login_payload"
    chmod 0600 "$login_payload"

    curl \
      --fail \
      --silent \
      --show-error \
      --max-time 15 \
      --request POST \
      --header 'Content-Type: application/json' \
      --data-binary "@$login_payload" \
      "$bao_addr/v1/auth/jwt/login" > "$login_resp"
    chmod 0600 "$login_resp"

    bao_token="$(jq -er '.auth.client_token' "$login_resp")"
    rm -f "$jwt_file" "$login_payload" "$login_resp"

    export BAO_ADDR="$bao_addr"
    export BAO_TOKEN="$bao_token"
    bao operator raft snapshot save "$snap_file"
    unset BAO_TOKEN

    # Revoke immediately after the snapshot finishes; EXIT trap stays armed as a backstop.
    revoke_token

    if [ ! -s "$snap_file" ]; then
      echo "OpenBao Raft snapshot is empty: $snap_file" >&2
      exit 1
    fi

    if ! restic snapshots --host ${lib.escapeShellArg cfg.hostLabel} --tag openbao-raft >/dev/null 2>&1; then
      restic init
    fi

    restic backup \
      --host ${lib.escapeShellArg cfg.hostLabel} \
      --tag openbao-raft \
      "$snap_file"

    restic forget \
      --host ${lib.escapeShellArg cfg.hostLabel} \
      --tag openbao-raft \
      --keep-daily ${toString cfg.retention.daily} \
      --keep-weekly ${toString cfg.retention.weekly} \
      --keep-monthly ${toString cfg.retention.monthly} \
      --prune
  '';
in
{
  options.my.openbao.server.backup = {
    enable = lib.mkEnableOption "automated encrypted OpenBao Raft snapshot backups via restic";

    repository = lib.mkOption {
      type = lib.types.str;
      example = "b2:swillis-media-backups:openbao";
      description = ''
        restic repository URL (for example `b2:<bucket>:<prefix>` or a local
        repository path for testing).
      '';
    };

    b2AccountIdFile = lib.mkOption {
      type = lib.types.nullOr pathOrStr;
      default = null;
      description = "Optional path to the Backblaze B2 account ID file loaded via LoadCredential.";
    };

    b2AccountKeyFile = lib.mkOption {
      type = lib.types.nullOr pathOrStr;
      default = null;
      description = "Optional path to the Backblaze B2 application key file loaded via LoadCredential.";
    };

    passwordFile = lib.mkOption {
      type = lib.types.nullOr pathOrStr;
      default = null;
      description = "Path to the restic repository password file loaded via LoadCredential (required when enabled).";
    };

    hostLabel = lib.mkOption {
      type = lib.types.str;
      default = config.networking.hostName;
      defaultText = lib.literalExpression "config.networking.hostName";
      description = "restic --host label used for OpenBao Raft snapshot backups and retention.";
    };

    openbaoAddress = lib.mkOption {
      type = lib.types.str;
      default = "http://${config.my.openbao.server.listenAddress}";
      defaultText = lib.literalExpression ''"http://''${config.my.openbao.server.listenAddress}"'';
      description = "OpenBao API address used to authenticate and save Raft snapshots.";
    };

    jwtTokenUrl = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = "https://ts-whois-jwt.tailfba7c.ts.net/token?format=raw&aud=openbao";
      description = "HTTPS URL returning a raw short-lived JWT for OpenBao auth/jwt login.";
    };

    jwtTokenFile = lib.mkOption {
      type = lib.types.nullOr pathOrStr;
      default = null;
      description = "Optional JWT file loaded via LoadCredential instead of fetching jwtTokenUrl (for local VM testing).";
    };

    jwtRole = lib.mkOption {
      type = lib.types.str;
      default = "openbao-snapshot";
      description = "OpenBao auth/jwt role name bound to the snapshot-only policy.";
    };

    allowInsecureHttpJwt = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = ''
        Allow non-HTTPS jwtTokenUrl values (for local VM testing only). Keep
        false in production so curl enforces --proto '=https'.
      '';
    };

    schedule = lib.mkOption {
      type = lib.types.str;
      default = "*-*-* 03:30:00";
      description = "systemd OnCalendar expression for automated Raft snapshot backups.";
    };

    retention = {
      daily = lib.mkOption {
        type = lib.types.int;
        default = 14;
        description = "Daily OpenBao Raft snapshots to retain.";
      };

      weekly = lib.mkOption {
        type = lib.types.int;
        default = 4;
        description = "Weekly OpenBao Raft snapshots to retain.";
      };

      monthly = lib.mkOption {
        type = lib.types.int;
        default = 6;
        description = "Monthly OpenBao Raft snapshots to retain.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.passwordFile != null;
        message = "my.openbao.server.backup.passwordFile is required when backup.enable is true.";
      }
      {
        assertion = (cfg.b2AccountIdFile == null) == (cfg.b2AccountKeyFile == null);
        message = "my.openbao.server.backup.b2AccountIdFile and b2AccountKeyFile must be set together.";
      }
      {
        assertion = !(lib.hasPrefix "b2:" cfg.repository) || hasB2Creds;
        message = "my.openbao.server.backup.b2AccountIdFile and b2AccountKeyFile are required for Backblaze B2 repositories.";
      }
      {
        assertion = cfg.jwtTokenFile != null || cfg.jwtTokenUrl != null;
        message = "Either my.openbao.server.backup.jwtTokenUrl or jwtTokenFile must be set.";
      }
      {
        assertion =
          cfg.jwtTokenFile != null
          || cfg.jwtTokenUrl == null
          || cfg.allowInsecureHttpJwt
          || lib.hasPrefix "https://" (toString cfg.jwtTokenUrl);
        message = "my.openbao.server.backup.jwtTokenUrl must use https:// unless allowInsecureHttpJwt = true.";
      }
    ];

    systemd = {
      services.openbao-backup = {
        description = "Encrypted OpenBao Raft snapshot backup via restic";
        wants = [ "network-online.target" ];
        after = [ "network-online.target" ] ++ localServerAfter;

        path = [
          pkgs.coreutils
          pkgs.curl
          pkgs.jq
          pkgs.restic
          config.my.openbao.server.package
        ];

        serviceConfig = {
          Type = "oneshot";
          User = "root";
          Group = "root";

          LoadCredential = credentials;

          RuntimeDirectory = "openbao-backup";
          RuntimeDirectoryMode = "0700";
          CacheDirectory = "restic-openbao";
          CacheDirectoryMode = "0700";

          ExecStart = backupScript;
          TimeoutStartSec = "30m";
          UMask = "0077";

          AmbientCapabilities = "";
          CapabilityBoundingSet = "";
          DeviceAllow = "";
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
          ReadWritePaths = lib.mkIf (localRepoPath != null) [ localRepoPath ];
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
        };
      };

      timers.openbao-backup = {
        description = "Scheduled OpenBao Raft snapshot backup";
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnCalendar = cfg.schedule;
          Persistent = true;
          RandomizedDelaySec = "15m";
          Unit = "openbao-backup.service";
        };
      };
    };
  };
}
