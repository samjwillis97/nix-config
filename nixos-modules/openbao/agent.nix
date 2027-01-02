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

  isUnderOpenbaoAgentRun =
    p:
    lib.hasPrefix "/run/openbao-agent/" p
    && !(lib.hasInfix ".." p)
    && builtins.match "[^[:space:][:cntrl:]]+" p != null;

  isSafeRunDir =
    p:
    lib.hasPrefix "/run/" p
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
      dirGroup ? "root",
      dirMode ? "0751",
      reloadUnits,
      restartUnits,
    }:
    pkgs.writeShellScript "openbao-agent-apply-${scriptName}" ''
      set -euo pipefail
      umask 0077

      staging=${lib.escapeShellArg stagingPath}
      dest=${lib.escapeShellArg destPath}
      dest_dir="$(${lib.getExe' pkgs.coreutils "dirname"} "$dest")"
      ${lib.getExe' pkgs.coreutils "install"} -d -o root -g ${lib.escapeShellArg dirGroup} -m ${lib.escapeShellArg dirMode} "$dest_dir"

      tmp="$(${lib.getExe' pkgs.coreutils "mktemp"} "$dest_dir/.openbao-tmp.XXXXXX")"
      trap '${lib.getExe' pkgs.coreutils "rm"} -f "$tmp"' EXIT

      ${lib.getExe' pkgs.coreutils "install"} \
        -o ${lib.escapeShellArg owner} \
        -g ${lib.escapeShellArg group} \
        -m ${lib.escapeShellArg mode} \
        "$staging" "$tmp"
      ${lib.getExe' pkgs.coreutils "mv"} -f "$tmp" "$dest"
      trap - EXIT

      ${lib.concatMapStringsSep "\n" (unit: ''
        ${lib.getExe' pkgs.systemd "systemctl"} --no-block try-reload-or-restart ${lib.escapeShellArg unit} \
          || echo "warning: failed to reload ${lib.escapeShellArg unit}" >&2
      '') reloadUnits}
      ${lib.concatMapStringsSep "\n" (unit: ''
        ${lib.getExe' pkgs.systemd "systemctl"} --no-block try-restart ${lib.escapeShellArg unit} \
          || echo "warning: failed to restart ${lib.escapeShellArg unit}" >&2
      '') restartUnits}
    '';

  secretTemplateEntries = lib.mapAttrsToList (
    name: secret:
    let
      safeName = "secret-${sanitizeName name}";
      stagingPath = "/run/openbao-agent/rendered/${safeName}";
      applyScript = mkApplyScript {
        scriptName = safeName;
        inherit stagingPath;
        destPath = secret.path;
        inherit (secret)
          owner
          group
          mode
          reloadUnits
          restartUnits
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

  customTemplateEntries = lib.mapAttrsToList (
    name: tpl:
    let
      safeName = "template-${sanitizeName name}";
      stagingPath = "/run/openbao-agent/rendered/${safeName}";
      applyScript = mkApplyScript {
        scriptName = safeName;
        inherit stagingPath;
        destPath = tpl.path;
        inherit (tpl)
          owner
          group
          mode
          reloadUnits
          restartUnits
          ;
      };
    in
    {
      contents = tpl.content;
      destination = stagingPath;
      perms = "0400";
      create_dest_dirs = true;
      left_delimiter = tpl.leftDelimiter;
      right_delimiter = tpl.rightDelimiter;
      error_on_missing_key = tpl.errorOnMissingKey;
      exec = {
        command = [ (toString applyScript) ];
        timeout = "30s";
      };
    }
  ) cfg.templates;

  githubTokenTemplateEntries = lib.mapAttrsToList (
    name: tok:
    let
      safeName = "github-token-${sanitizeName name}";
      stagingPath = "/run/openbao-agent/rendered/${safeName}";
      mountPath = lib.removePrefix "/" (lib.removeSuffix "/" tok.mount);
      tokenPathExpr = builtins.toJSON "${mountPath}/token/${tok.permissionSet}";
      applyScript = mkApplyScript {
        scriptName = safeName;
        inherit stagingPath;
        destPath = tok.path;
        inherit (tok)
          owner
          group
          mode
          dirMode
          reloadUnits
          restartUnits
          ;
        dirGroup = tok.group;
      };
    in
    {
      contents = "{{- with secret ${tokenPathExpr} }}{{ .Data.token }}{{ end -}}";
      destination = stagingPath;
      perms = "0400";
      create_dest_dirs = true;
      error_on_missing_key = tok.errorOnMissingKey;
      exec = {
        command = [ (toString applyScript) ];
        timeout = "30s";
      };
    }
  ) cfg.githubTokens;

  allTemplates = secretTemplateEntries ++ customTemplateEntries ++ githubTokenTemplateEntries;

  autoAuthMethod =
    if cfg.auth.method == "jwt" then
      {
        type = "jwt";
        mount_path = if cfg.auth.mountPath != null then cfg.auth.mountPath else "auth/jwt";
        config = {
          role = cfg.auth.jwt.role;
          path = cfg.auth.jwt.tokenFile;
          remove_jwt_after_reading = cfg.auth.jwt.removeJwtAfterReading;
        };
      }
    else
      {
        type = "approle";
        mount_path = if cfg.auth.mountPath != null then cfg.auth.mountPath else "auth/approle";
        config = {
          role_id_file_path = toString cfg.auth.approle.roleIdFile;
          secret_id_file_path = toString cfg.auth.approle.secretIdFile;
          remove_secret_id_file_after_reading = cfg.auth.approle.removeSecretIdFileAfterReading;
        };
      };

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
      method = [ autoAuthMethod ];
    }
    // lib.optionalAttrs (cfg.tokenSinkPath != null) {
      sink = [
        {
          type = "file";
          config = {
            path = cfg.tokenSinkPath;
            mode = 384; # 0600
          };
        }
      ];
    };

    template_config = {
      exit_on_retry_failure = false;
      static_secret_render_interval = cfg.staticSecretRenderInterval;
    };
  }
  // lib.optionalAttrs (allTemplates != [ ]) {
    template = allTemplates;
  };

  agentConfigFile = settingsFormat.generate "openbao-agent.json" agentSettings;

  allRenderedPaths =
    map (s: s.path) (lib.attrValues cfg.secrets)
    ++ map (t: t.path) (lib.attrValues cfg.templates)
    ++ map (g: g.path) (lib.attrValues cfg.githubTokens);

  allBeforeUnits = lib.unique (
    cfg.beforeUnits
    ++ lib.concatMap (s: s.restartUnits ++ s.reloadUnits) (lib.attrValues cfg.secrets)
    ++ lib.concatMap (t: t.restartUnits ++ t.reloadUnits) (lib.attrValues cfg.templates)
    ++ lib.concatMap (g: g.restartUnits ++ g.reloadUnits) (lib.attrValues cfg.githubTokens)
  );

  githubTokenDirs = lib.unique (map (g: g.dir) (lib.attrValues cfg.githubTokens));

  githubTokenTmpfilesRules = lib.mapAttrsToList (
    _name: g: "d ${g.dir} ${g.dirMode} root ${g.group} - -"
  ) cfg.githubTokens;

  waitForSecretsEnabled = cfg.waitForSecretsTimeoutSeconds > 0 && allRenderedPaths != [ ];

  waitForSecretsScript = pkgs.writeShellScript "openbao-agent-wait-for-secrets" ''
    set -euo pipefail

    timeout_seconds=${lib.escapeShellArg (toString cfg.waitForSecretsTimeoutSeconds)}
    max_attempts=$((timeout_seconds * 2))
    attempt=0
    paths=(
      ${lib.concatMapStringsSep "\n      " lib.escapeShellArg allRenderedPaths}
    )

    while true; do
      missing=()
      for p in "''${paths[@]}"; do
        if [ ! -s "$p" ]; then
          missing+=("$p")
        fi
      done

      if [ "''${#missing[@]}" -eq 0 ]; then
        exit 0
      fi

      attempt=$((attempt + 1))
      if [ "$attempt" -ge "$max_attempts" ]; then
        # Never exit non-zero: deploy-rs rolls back on failing units, and
        # OpenBao may be sealed or unreachable during boot or deploy.
        printf 'WARN: openbao-agent timed out after %ss waiting for secrets: %s\n' \
          "$timeout_seconds" "''${missing[*]}" >&2
        exit 0
      fi

      ${lib.getExe' pkgs.coreutils "sleep"} 0.5
    done
  '';

  jwtRefreshEnabled = cfg.auth.method == "jwt" && cfg.auth.jwt.tokenUrl != null;

  localServerAfter = lib.optionals (config.my.openbao.server.enable or false) [
    "openbao.service"
    "openbao-tailscale-serve.service"
    "ts-whois-jwt.service"
  ];

  jwtRefreshScript = pkgs.writeShellScript "openbao-agent-jwt-refresh" ''
        set -euo pipefail
        umask 0077

        url=${lib.escapeShellArg (toString cfg.auth.jwt.tokenUrl)}
        dest=${lib.escapeShellArg cfg.auth.jwt.tokenFile}
        dest_dir="$(${lib.getExe' pkgs.coreutils "dirname"} "$dest")"
        ${lib.getExe' pkgs.coreutils "install"} -d -m 0700 "$dest_dir"

        tmp="$(${lib.getExe' pkgs.coreutils "mktemp"} "$dest_dir/.jwt-tmp.XXXXXX")"
        trap '${lib.getExe' pkgs.coreutils "rm"} -f "$tmp"' EXIT

        if ${lib.getExe pkgs.curl} \
          --fail \
          --silent \
          --show-error \
          --max-filesize 65536 \
    ${
      lib.optionalString (!cfg.auth.jwt.allowInsecureHttp) "      --proto '=https' \\\n"
    }      --max-time ${lib.escapeShellArg (toString cfg.auth.jwt.requestTimeoutSeconds)} \
          "$url" > "$tmp" && [ -s "$tmp" ]; then
          ${lib.getExe' pkgs.coreutils "chmod"} 0400 "$tmp"
          ${lib.getExe' pkgs.coreutils "mv"} -f "$tmp" "$dest"
          trap - EXIT
        else
          # Do not exit non-zero: deploy-rs rolls back on failing units, and
          # OpenBao / ts-whois-jwt may be momentarily unavailable at boot/deploy.
          printf 'WARN: openbao-agent failed to refresh JWT from %s\n' "$url" >&2
        fi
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
          example = "hosts/teeny/supernote-opc";
        };

        key = lib.mkOption {
          type = lib.types.str;
          description = "Field name inside the secret object to render.";
          example = "mysql_password";
        };

        owner = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner user of the rendered secret file.";
        };

        group = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner group of the rendered secret file.";
        };

        mode = lib.mkOption {
          type = lib.types.str;
          default = "0400";
          description = "File mode of the rendered secret file.";
        };

        restartUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Systemd units to try-restart (--no-block) when this secret changes.";
        };

        reloadUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Systemd units to try-reload-or-restart (--no-block) when this secret changes.";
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

  templateSubmodule = lib.types.submodule (
    { name, ... }:
    {
      options = {
        content = lib.mkOption {
          type = lib.types.str;
          description = "Go template content rendered by OpenBao agent.";
        };

        owner = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner user of the rendered template file.";
        };

        group = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner group of the rendered template file.";
        };

        mode = lib.mkOption {
          type = lib.types.str;
          default = "0400";
          description = "File mode of the rendered template file.";
        };

        leftDelimiter = lib.mkOption {
          type = lib.types.str;
          default = "{{";
          description = "Opening template delimiter.";
        };

        rightDelimiter = lib.mkOption {
          type = lib.types.str;
          default = "}}";
          description = "Closing template delimiter.";
        };

        restartUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Systemd units to try-restart (--no-block) when this template changes.";
        };

        reloadUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Systemd units to try-reload-or-restart (--no-block) when this template changes.";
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
          description = "Computed filesystem path where the rendered template file is placed.";
        };
      };
    }
  );

  githubTokenSubmodule = lib.types.submodule (
    { name, config, ... }:
    {
      options = {
        mount = lib.mkOption {
          type = lib.types.str;
          default = "github";
          description = "OpenBao github secrets engine mount path.";
        };

        permissionSet = lib.mkOption {
          type = lib.types.str;
          description = "Server-side permission set name under <mount>/permissionset/<name>.";
          example = "agent";
        };

        dir = lib.mkOption {
          type = lib.types.str;
          default = "/run/github-agent-tokens";
          description = ''
            Runtime directory outside /run/openbao-secrets where the rotated
            GitHub App installation token file is installed, so sandboxed
            agents can read the token without gaining access to other host
            secrets.
          '';
        };

        dirMode = lib.mkOption {
          type = lib.types.str;
          default = "0750";
          description = "File mode of the runtime directory containing the token file.";
        };

        owner = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner user of the rendered token file.";
        };

        group = lib.mkOption {
          type = lib.types.str;
          default = "root";
          description = "Owner group of the rendered token file and its directory.";
        };

        mode = lib.mkOption {
          type = lib.types.str;
          default = "0440";
          description = "File mode of the rendered token file.";
        };

        restartUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Optional systemd units to try-restart when the token rotates (usually empty when consumers read the file on demand).";
        };

        reloadUnits = lib.mkOption {
          type = lib.types.listOf lib.types.str;
          default = [ ];
          description = "Optional systemd units to try-reload-or-restart when the token rotates.";
        };

        errorOnMissingKey = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "Whether a missing token field should be treated as a template rendering error.";
        };

        path = lib.mkOption {
          type = lib.types.str;
          readOnly = true;
          default = "${config.dir}/${name}";
          defaultText = lib.literalExpression ''"''${dir}/<name>"'';
          description = "Computed filesystem path where the auto-rotated GitHub installation token is placed.";
        };
      };
    }
  );
in
{
  options.my.openbao.agent = {
    enable = lib.mkEnableOption "OpenBao agent for declarative secret rendering";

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

    tailscaleTag = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default =
        if (config.my.tailscale.tags or [ ]) != [ ] then builtins.head config.my.tailscale.tags else null;
      defaultText = lib.literalExpression ''
        if (config.my.tailscale.tags or [ ]) != [ ] then builtins.head config.my.tailscale.tags else null
      '';
      description = "Primary Tailscale ACL tag bound on this host's OpenBao auth/jwt role (defaults to the first entry of my.tailscale.tags).";
    };

    secretsDir = lib.mkOption {
      type = lib.types.str;
      default = "/run/openbao-secrets";
      description = "Directory where rendered secret and template files are installed.";
    };

    staticSecretRenderInterval = lib.mkOption {
      type = lib.types.str;
      default = "5m";
      description = "Polling interval for re-rendering static KV secrets to pick up rotations.";
    };

    restartSec = lib.mkOption {
      type = lib.types.str;
      default = "10s";
      description = "Delay before restarting openbao-agent after an unexpected exit.";
    };

    waitForSecretsTimeoutSeconds = lib.mkOption {
      type = lib.types.ints.unsigned;
      default = 60;
      description = ''
        Maximum time in seconds for ExecStartPost to poll (every 0.5s) until all
        declared secrets and templates exist and are non-empty. On timeout, a
        warning is logged to stderr and the script exits 0 so boot and deploy-rs
        never roll back when OpenBao is sealed or unreachable. Set to 0 to
        disable the wait.
      '';
    };

    beforeUnits = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Additional systemd units ordered after openbao-agent.service (merged
        with every unit referenced in secrets/templates restartUnits and
        reloadUnits).
      '';
    };

    tokenSinkPath = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "Optional file sink path where OpenBao agent writes its active client token (0600).";
    };

    auth = {
      method = lib.mkOption {
        type = lib.types.enum [
          "jwt"
          "approle"
        ];
        default = "jwt";
        description = "Auto-auth method used by OpenBao agent.";
      };

      mountPath = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "Auth mount path override (defaults to auth/jwt or auth/approle).";
      };

      jwt = {
        role = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = config.networking.hostName;
          defaultText = lib.literalExpression "config.networking.hostName";
          description = "OpenBao JWT auth role name.";
        };

        tokenFile = lib.mkOption {
          type = lib.types.str;
          default = "/run/openbao-agent/jwt";
          description = "Path to the JWT file read by OpenBao agent.";
        };

        tokenUrl = lib.mkOption {
          type = lib.types.nullOr lib.types.str;
          default = null;
          description = ''
            Optional HTTP(S) URL returning a raw JWT (for example
            https://ts-whois-jwt.<tailnet>.ts.net/token?format=raw) polled
            periodically to refresh tokenFile without blocking deploys or boot.
          '';
        };

        refreshInterval = lib.mkOption {
          type = lib.types.str;
          default = "30s";
          description = "Interval between JWT refreshes when auth.jwt.tokenUrl is set.";
        };

        requestTimeoutSeconds = lib.mkOption {
          type = lib.types.int;
          default = 10;
          description = "HTTP timeout in seconds when fetching a JWT from tokenUrl.";
        };

        allowInsecureHttp = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = ''
            Allow non-HTTPS auth.jwt.tokenUrl values (for local VM testing only).
            Keep false in production so curl enforces --proto '=https'.
          '';
        };

        removeJwtAfterReading = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "Whether bao agent should delete tokenFile after reading it (keep false for timer-refreshed or static test JWTs).";
        };
      };

      approle = {
        roleIdFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = "Path to the AppRole role_id file.";
        };

        secretIdFile = lib.mkOption {
          type = lib.types.nullOr pathOrStr;
          default = null;
          description = "Path to the AppRole secret_id file.";
        };

        removeSecretIdFileAfterReading = lib.mkOption {
          type = lib.types.bool;
          default = false;
          description = "Whether bao agent should delete secret_id after reading it.";
        };
      };
    };

    secrets = lib.mkOption {
      type = lib.types.attrsOf secretSubmodule;
      default = { };
      description = "Declarative single-key secrets rendered from OpenBao KV to /run/openbao-secrets/<name>.";
    };

    templates = lib.mkOption {
      type = lib.types.attrsOf templateSubmodule;
      default = { };
      description = "Declarative Go templates rendered by OpenBao agent to /run/openbao-secrets/<name>.";
    };

    githubTokens = lib.mkOption {
      type = lib.types.attrsOf githubTokenSubmodule;
      default = { };
      description = ''
        Declarative short-lived GitHub App installation tokens minted from
        OpenBao's github secrets engine (<mount>/token/<permissionSet>) and
        automatically rotated by OpenBao agent before lease expiry.
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.auth.method != "jwt" || cfg.auth.jwt.role != null;
        message = "my.openbao.agent.auth.jwt.role must be set when auth.method is \"jwt\".";
      }
      {
        assertion =
          !(cfg.auth.method == "jwt" && cfg.tailscaleTag != null) || lib.hasPrefix "tag:" cfg.tailscaleTag;
        message = "my.openbao.agent.tailscaleTag must start with \"tag:\" when set.";
      }
      {
        assertion =
          cfg.auth.method != "approle"
          || (cfg.auth.approle.roleIdFile != null && cfg.auth.approle.secretIdFile != null);
        message = "my.openbao.agent.auth.approle.roleIdFile and secretIdFile are required when auth.method is \"approle\".";
      }
      {
        assertion = lib.all isSafeEntryName (builtins.attrNames cfg.secrets);
        message = "my.openbao.agent.secrets.<name> entries must not contain \"..\", leading \"/\", or whitespace/control characters.";
      }
      {
        assertion = lib.all isSafeEntryName (builtins.attrNames cfg.templates);
        message = "my.openbao.agent.templates.<name> entries must not contain \"..\", leading \"/\", or whitespace/control characters.";
      }
      {
        assertion = lib.all isSafeEntryName (builtins.attrNames cfg.githubTokens);
        message = "my.openbao.agent.githubTokens.<name> entries must not contain \"..\", leading \"/\", or whitespace/control characters.";
      }
      {
        assertion = lib.all (g: isSafeEntryName g.permissionSet && !(lib.hasInfix "/" g.permissionSet)) (
          lib.attrValues cfg.githubTokens
        );
        message = "my.openbao.agent.githubTokens.<name>.permissionSet must be a plain segment name without '/', '..', or whitespace.";
      }
      {
        assertion = lib.all (g: isSafeRunDir g.dir) (lib.attrValues cfg.githubTokens);
        message = "my.openbao.agent.githubTokens.<name>.dir must live beneath /run/ without path traversal.";
      }
      {
        assertion = cfg.auth.method != "jwt" || isUnderOpenbaoAgentRun cfg.auth.jwt.tokenFile;
        message = "my.openbao.agent.auth.jwt.tokenFile must live beneath /run/openbao-agent/ without path traversal.";
      }
      {
        assertion = cfg.tokenSinkPath == null || isUnderOpenbaoAgentRun cfg.tokenSinkPath;
        message = "my.openbao.agent.tokenSinkPath must live beneath /run/openbao-agent/ without path traversal.";
      }
      {
        assertion =
          !jwtRefreshEnabled
          || cfg.auth.jwt.allowInsecureHttp
          || lib.hasPrefix "https://" (toString cfg.auth.jwt.tokenUrl);
        message = "my.openbao.agent.auth.jwt.tokenUrl must use https:// unless my.openbao.agent.auth.jwt.allowInsecureHttp = true.";
      }
    ];

    systemd = {
      tmpfiles.rules = [
        "d ${cfg.secretsDir} 0751 root root - -"
        "d /run/openbao-agent 0700 root root - -"
        "d /run/openbao-agent/rendered 0700 root root - -"
      ]
      ++ lib.unique githubTokenTmpfilesRules;

      timers.openbao-agent-jwt-refresh = lib.mkIf jwtRefreshEnabled {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnBootSec = "0s";
          OnUnitActiveSec = cfg.auth.jwt.refreshInterval;
          AccuracySec = "5s";
        };
      };

      services = {
        openbao-agent-jwt-refresh = lib.mkIf jwtRefreshEnabled {
          description = "Refresh OpenBao agent JWT from Tailscale WhoIs issuer";
          wants = [ "network-online.target" ];
          after = [ "network-online.target" ] ++ localServerAfter;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = jwtRefreshScript;
            RuntimeDirectory = "openbao-agent";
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
            ReadWritePaths = [
              "/run/openbao-agent"
              (builtins.dirOf cfg.auth.jwt.tokenFile)
            ];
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

        openbao-agent = {
          description = "OpenBao agent for declarative secret rendering";
          wantedBy = [ "multi-user.target" ];
          wants = [
            "network-online.target"
          ]
          ++ lib.optional jwtRefreshEnabled "openbao-agent-jwt-refresh.service";
          after = [
            "network-online.target"
          ]
          ++ lib.optional jwtRefreshEnabled "openbao-agent-jwt-refresh.service"
          ++ localServerAfter;
          before = allBeforeUnits;

          # Never hit start-limit-hit during boot or deploy when OpenBao is
          # temporarily sealed or unreachable; deploy-rs rolls back on failed units.
          startLimitIntervalSec = 0;

          # bao agent invokes `sh` when initializing its client token helper.
          path = [
            pkgs.bash
            pkgs.coreutils
          ];
          environment = {
            HOME = "/run/openbao-agent";
          };

          serviceConfig = {
            Type = "simple";
            ExecStart = lib.escapeShellArgs [
              (lib.getExe cfg.package)
              "agent"
              "-config"
              (toString agentConfigFile)
            ];
            ExecStartPost = lib.mkIf waitForSecretsEnabled waitForSecretsScript;
            ExecReload = "${lib.getExe' pkgs.coreutils "kill"} -SIGHUP $MAINPID";
            KillSignal = "SIGINT";
            TimeoutStartSec = lib.mkIf waitForSecretsEnabled "${
              toString (cfg.waitForSecretsTimeoutSeconds + 30)
            }s";
            TimeoutStopSec = "30s";
            Restart = "on-failure";
            RestartSec = cfg.restartSec;

            RuntimeDirectory = "openbao-agent";
            RuntimeDirectoryMode = "0700";
            RuntimeDirectoryPreserve = "yes";

            # Root is needed to chown rendered secrets to consumer accounts and
            # call systemctl try-reload-or-restart / try-restart.
            CapabilityBoundingSet = [
              "CAP_CHOWN"
              "CAP_DAC_OVERRIDE"
              "CAP_FOWNER"
            ];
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
            ReadWritePaths = [
              cfg.secretsDir
              "/run/openbao-agent"
            ]
            ++ githubTokenDirs;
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
  };
}
