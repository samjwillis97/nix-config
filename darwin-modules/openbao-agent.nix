{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.my.openbao.agent;
  settingsFormat = pkgs.formats.json { };

  pathOrStr =
    with lib.types;
    oneOf [
      path
      str
    ];

  sanitizeName = name: builtins.replaceStrings [ "/" " " ":" ] [ "__" "_" "_" ] name;

  isSafeEntryName =
    name:
    !(lib.hasPrefix "/" name)
    && !(lib.hasInfix ".." name)
    && builtins.match "[^[:space:][:cntrl:]]+" name != null;

  isUnderRunDir =
    p:
    lib.hasPrefix "${cfg.runDir}/" p
    && !(lib.hasInfix ".." p)
    && builtins.match "[^[:space:][:cntrl:]]+" p != null;

  secretTemplate =
    secret:
    let
      cleanPath = lib.removePrefix "/" (lib.removeSuffix "/" secret.secretPath);
      fullPath =
        if secret.kvVersion == 2 then
          "${secret.mount}/data/${cleanPath}"
        else
          "${secret.mount}/${cleanPath}";
      pathExpr = builtins.toJSON fullPath;
      keyExpr = builtins.toJSON secret.key;
    in
    if secret.kvVersion == 2 then
      "{{ with secret ${pathExpr} }}{{ index .Data.data ${keyExpr} }}{{ end }}"
    else
      "{{ with secret ${pathExpr} }}{{ index .Data ${keyExpr} }}{{ end }}";

  mkApplyScript =
    {
      scriptName,
      stagingPath,
      destPath,
      owner,
      group,
      mode,
    }:
    pkgs.writeShellScript "openbao-agent-apply-${scriptName}" ''
      set -euo pipefail
      umask 0077

      staging=${lib.escapeShellArg stagingPath}
      dest=${lib.escapeShellArg destPath}
      dest_dir="$(${lib.getExe' pkgs.coreutils "dirname"} "$dest")"
      ${lib.getExe' pkgs.coreutils "install"} -d -o root -g wheel -m 0751 "$dest_dir"

      tmp="$(${lib.getExe' pkgs.coreutils "mktemp"} "$dest_dir/.openbao-tmp.XXXXXX")"
      trap '${lib.getExe' pkgs.coreutils "rm"} -f "$tmp"' EXIT

      ${lib.getExe' pkgs.coreutils "install"} \
        -o ${lib.escapeShellArg owner} \
        -g ${lib.escapeShellArg group} \
        -m ${lib.escapeShellArg mode} \
        "$staging" "$tmp"
      ${lib.getExe' pkgs.coreutils "mv"} -f "$tmp" "$dest"
      trap - EXIT
    '';

  secretTemplateEntries = lib.mapAttrsToList (
    name: secret:
    let
      safeName = "secret-${sanitizeName name}";
      stagingPath = "${cfg.runDir}/rendered/${safeName}";
      applyScript = mkApplyScript {
        scriptName = safeName;
        inherit stagingPath;
        destPath = secret.path;
        inherit (secret)
          owner
          group
          mode
          ;
      };
    in
    {
      contents = secretTemplate secret;
      destination = stagingPath;
      perms = "0400";
      create_dest_dirs = true;
      error_on_missing_key = secret.errorOnMissingKey;
      exec = {
        command = [ (toString applyScript) ];
        timeout = "30s";
      };
    }
  ) cfg.secrets;

  agentSettings = {
    exit_after_auth = false;

    vault = {
      inherit (cfg) address;
      tls_skip_verify = cfg.tlsSkipVerify;
      retry = {
        num_retries = 5;
      };
    }
    // lib.optionalAttrs (cfg.caCertFile != null) {
      ca_cert = toString cfg.caCertFile;
    };

    auto_auth = {
      method = [
        {
          type = "jwt";
          mount_path = cfg.auth.jwt.mountPath;
          config = {
            role = cfg.auth.jwt.role;
            path = cfg.auth.jwt.tokenFile;
            remove_jwt_after_reading = false;
          };
        }
      ];
    };

    template_config = {
      exit_on_retry_failure = false;
      static_secret_render_interval = cfg.staticSecretRenderInterval;
    };
  }
  // lib.optionalAttrs (secretTemplateEntries != [ ]) {
    template = secretTemplateEntries;
  };

  agentConfigFile = settingsFormat.generate "openbao-agent.json" agentSettings;

  jwtRefreshEnabled = cfg.auth.jwt.tokenUrl != null;

  jwtRefreshScript = pkgs.writeShellScript "openbao-agent-jwt-refresh" ''
    set -euo pipefail
    umask 0077

    url=${lib.escapeShellArg (toString cfg.auth.jwt.tokenUrl)}
    dest=${lib.escapeShellArg cfg.auth.jwt.tokenFile}
    dest_dir="$(${lib.getExe' pkgs.coreutils "dirname"} "$dest")"
    ${lib.getExe' pkgs.coreutils "install"} -d -o root -g wheel -m 0700 "$dest_dir"

    tmp="$(${lib.getExe' pkgs.coreutils "mktemp"} "$dest_dir/.jwt-tmp.XXXXXX")"
    trap '${lib.getExe' pkgs.coreutils "rm"} -f "$tmp"' EXIT

    if ${lib.getExe pkgs.curl} \
      --fail \
      --silent \
      --show-error \
      --max-filesize 65536 \
    ${
      lib.optionalString (!cfg.auth.jwt.allowInsecureHttp) "  --proto '=https' \\\n"
    }  --max-time ${lib.escapeShellArg (toString cfg.auth.jwt.requestTimeoutSeconds)} \
      "$url" > "$tmp" && [ -s "$tmp" ]; then
      ${lib.getExe' pkgs.coreutils "chmod"} 0400 "$tmp"
      ${lib.getExe' pkgs.coreutils "chown"} root:wheel "$tmp"
      ${lib.getExe' pkgs.coreutils "mv"} -f "$tmp" "$dest"
      trap - EXIT
    else
      # Never exit non-zero: the Mac may be offline, asleep, or switching Wi-Fi.
      printf 'WARN: openbao-agent failed to refresh JWT from %s\n' "$url" >&2
    fi
  '';

  agentStartScript = pkgs.writeShellScript "openbao-agent-start" ''
    set -euo pipefail
    umask 0077

    ${lib.getExe' pkgs.coreutils "install"} -d -o root -g wheel -m 0700 ${lib.escapeShellArg cfg.runDir}
    ${lib.getExe' pkgs.coreutils "install"} -d -o root -g wheel -m 0700 ${lib.escapeShellArg "${cfg.runDir}/rendered"}
    ${lib.getExe' pkgs.coreutils "install"} -d -o root -g wheel -m 0751 ${lib.escapeShellArg cfg.secretsDir}

    ${lib.optionalString jwtRefreshEnabled "${jwtRefreshScript}"}

    exec ${lib.getExe cfg.package} agent -config ${lib.escapeShellArg (toString agentConfigFile)}
  '';

  secretSubmodule = lib.types.submodule (
    { name, ... }:
    {
      options = {
        mount = lib.mkOption {
          type = lib.types.str;
          default = "kv";
          description = "OpenBao KV secrets engine mount name.";
        };

        kvVersion = lib.mkOption {
          type = lib.types.enum [
            1
            2
          ];
          default = 2;
          description = "OpenBao KV engine version (1 or 2).";
        };

        secretPath = lib.mkOption {
          type = lib.types.str;
          description = "Secret path inside the KV mount (without leading data/ for KV v2).";
          example = "shared/development/tangled";
        };

        key = lib.mkOption {
          type = lib.types.str;
          description = "Field name inside the secret object to render.";
          example = "private-key";
        };

        owner = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner user of the rendered secret file.";
        };

        group = lib.mkOption {
          type = lib.types.str;
          default = "wheel";
          description = "Owner group of the rendered secret file.";
        };

        mode = lib.mkOption {
          type = lib.types.str;
          default = "0400";
          description = "File mode of the rendered secret file.";
        };

        errorOnMissingKey = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "Whether a missing key should be treated as a template rendering error.";
        };

        path = lib.mkOption {
          type = lib.types.str;
          readOnly = true;
          default = "${cfg.secretsDir}/${name}";
          defaultText = lib.literalExpression ''"''${config.my.openbao.agent.secretsDir}/<name>"'';
          description = "Computed filesystem path where the rendered secret file is placed.";
        };
      };
    }
  );
in
{
  options.my.openbao.agent = {
    enable = lib.mkEnableOption "OpenBao agent for declarative secret rendering on macOS via launchd";

    package = lib.mkPackageOption pkgs "openbao" { };

    address = lib.mkOption {
      type = lib.types.str;
      default = "http://127.0.0.1:8200";
      description = "OpenBao server API address.";
    };

    tlsSkipVerify = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Skip TLS certificate verification when connecting to OpenBao.";
    };

    caCertFile = lib.mkOption {
      type = lib.types.nullOr pathOrStr;
      default = null;
      description = "Optional CA certificate file for verifying OpenBao TLS.";
    };

    secretsDir = lib.mkOption {
      type = lib.types.str;
      default = "/var/run/openbao-secrets";
      description = "Runtime directory (cleared on reboot) where rendered secret files are installed.";
    };

    runDir = lib.mkOption {
      type = lib.types.str;
      default = "/var/run/openbao-agent";
      description = "Private root-only runtime directory for JWT files and staged templates.";
    };

    staticSecretRenderInterval = lib.mkOption {
      type = lib.types.str;
      default = "5m";
      description = "Polling interval for re-rendering static KV secrets to pick up rotations.";
    };

    tailscaleHostName = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Tailscale MagicDNS hostname label for this Mac (for example sams-macbook-air), used as the OpenBao JWT role name and openbaoHosts key.";
    };

    tailscaleTag = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Optional Tailscale ACL tag bound on this host's OpenBao auth/jwt role (for tagged hosts).";
    };

    tailscaleUser = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Optional Tailscale user login bound on this host's OpenBao auth/jwt role (for untagged user-owned Macs, e.g. samjwillis97@github).";
    };

    auth.jwt = {
      mountPath = lib.mkOption {
        type = lib.types.str;
        default = "auth/jwt";
        description = "OpenBao JWT auth mount path.";
      };

      role = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = cfg.tailscaleHostName;
        defaultText = lib.literalExpression "config.my.openbao.agent.tailscaleHostName";
        description = "OpenBao JWT auth role name.";
      };

      tokenFile = lib.mkOption {
        type = lib.types.str;
        default = "${cfg.runDir}/jwt";
        defaultText = lib.literalExpression ''"''${config.my.openbao.agent.runDir}/jwt"'';
        description = "Path to the JWT file read by OpenBao agent.";
      };

      tokenUrl = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "HTTPS URL returning a raw Tailscale WhoIs JWT, polled periodically to refresh tokenFile.";
      };

      refreshIntervalSeconds = lib.mkOption {
        type = lib.types.int;
        default = 30;
        description = "Interval in seconds between JWT refreshes when auth.jwt.tokenUrl is set.";
      };

      requestTimeoutSeconds = lib.mkOption {
        type = lib.types.int;
        default = 10;
        description = "HTTP timeout in seconds when fetching a JWT from tokenUrl.";
      };

      allowInsecureHttp = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = "Allow non-HTTPS auth.jwt.tokenUrl values (for testing only; keep false in production).";
      };
    };

    secrets = lib.mkOption {
      type = lib.types.attrsOf secretSubmodule;
      default = { };
      description = "Declarative single-key secrets rendered from OpenBao KV to /var/run/openbao-secrets/<name>.";
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.tailscaleHostName != null && cfg.tailscaleHostName != "";
        message = "my.openbao.agent.tailscaleHostName must be set on Darwin hosts when my.openbao.agent.enable is true.";
      }
      {
        assertion = cfg.tailscaleTag != null || cfg.tailscaleUser != null;
        message = "my.openbao.agent must set tailscaleTag or tailscaleUser (or both) on Darwin hosts so the OpenBao JWT role fails closed.";
      }
      {
        assertion = cfg.tailscaleTag == null || lib.hasPrefix "tag:" cfg.tailscaleTag;
        message = "my.openbao.agent.tailscaleTag must start with \"tag:\".";
      }
      {
        assertion = cfg.auth.jwt.role != null && cfg.auth.jwt.role != "";
        message = "my.openbao.agent.auth.jwt.role must be set when my.openbao.agent.enable is true.";
      }
      {
        assertion = lib.all isSafeEntryName (builtins.attrNames cfg.secrets);
        message = "my.openbao.agent.secrets.<name> entries must not contain \"..\", leading \"/\", or whitespace/control characters.";
      }
      {
        assertion = isUnderRunDir cfg.auth.jwt.tokenFile;
        message = "my.openbao.agent.auth.jwt.tokenFile must live beneath my.openbao.agent.runDir without path traversal.";
      }
      {
        assertion =
          !jwtRefreshEnabled
          || cfg.auth.jwt.allowInsecureHttp
          || lib.hasPrefix "https://" (toString cfg.auth.jwt.tokenUrl);
        message = "my.openbao.agent.auth.jwt.tokenUrl must use https:// unless my.openbao.agent.auth.jwt.allowInsecureHttp = true.";
      }
    ];

    launchd.daemons = {
      openbao-agent-jwt-refresh = lib.mkIf jwtRefreshEnabled {
        serviceConfig = {
          ProgramArguments = [ (toString jwtRefreshScript) ];
          RunAtLoad = true;
          StartInterval = cfg.auth.jwt.refreshIntervalSeconds;
          StandardErrorPath = "/var/log/openbao-agent-jwt-refresh.log";
        };
      };

      openbao-agent = {
        serviceConfig = {
          ProgramArguments = [ (toString agentStartScript) ];
          KeepAlive = true;
          RunAtLoad = true;
          ThrottleInterval = 10;
          EnvironmentVariables = {
            HOME = cfg.runDir;
            PATH = "${pkgs.bash}/bin:${pkgs.coreutils}/bin:/usr/bin:/bin";
          };
          StandardOutPath = "/var/log/openbao-agent.log";
          StandardErrorPath = "/var/log/openbao-agent.log";
        };
      };
    };
  };
}
