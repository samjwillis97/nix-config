{
  config,
  lib,
  inputs,
  pkgs,
  ...
}:
let
  cfg = config.my.opencode;

  # Hoisted defaults so the option declarations, the assertion messages, and
  # the service definition all describe the same server.
  defaultServiceAccount = "opencode";
  defaultStateDir = "/var/lib/opencode";
  defaultHostname = "127.0.0.1";
  defaultPort = 4096;
  loopbackHostnames = [
    "127.0.0.1"
    "::1"
    "localhost"
  ];

  # The OpenCode v2 server authenticates HTTP basic auth with the fixed
  # username "opencode" and reads the password from this environment
  # variable. The password option stages the value as a systemd credential.
  passwordCredentialName = "opencode-server-password";
  passwordEnvironmentVariable = "OPENCODE_SERVER_PASSWORD";
  githubTokenCredentialName = "github-token";

  opencodePackage = lib.attrByPath [
    "packages"
    pkgs.stdenv.hostPlatform.system
    "opencode2"
  ] null inputs.llm-agents;

  # `StateDirectory` entries are relative to /var/lib, so the configured
  # state directory must stay below that root.
  stateDirectoryName = lib.removePrefix "/var/lib/" cfg.stateDir;

  configFormat = pkgs.formats.json { };
  configFileName = "opencode.json";
  configFile = configFormat.generate configFileName cfg.settings;

  # Each runtime credential names the systemd credential, the file loaded
  # into it, and the environment variable the server reads from it.
  credentials =
    lib.optional (cfg.passwordFile != null) {
      name = passwordCredentialName;
      environmentVariable = passwordEnvironmentVariable;
      file = cfg.passwordFile;
    }
    ++ lib.optional (cfg.githubTokenFile != null) {
      name = githubTokenCredentialName;
      environmentVariable = "GH_TOKEN";
      file = cfg.githubTokenFile;
    };

  credentialPrelude = lib.optionalString (credentials != [ ]) ''
    : "''${CREDENTIALS_DIRECTORY:?systemd credentials directory is required}"
  '';

  credentialExports = lib.concatMapStrings (credential: ''
    credentialValue="$(< "$CREDENTIALS_DIRECTORY/${credential.name}")"
    if [[ -z "$credentialValue" ]]; then
      printf '%s\n' "The ${credential.name} systemd credential must not be empty" >&2
      exit 1
    fi
    export ${credential.environmentVariable}="$credentialValue"
  '') credentials;

  loadCredentials = map (credential: "${credential.name}:${credential.file}") credentials;

  # The identity is always useful; the GitHub credential helper and URL
  # rewrites are only added when a token can supply the credential.
  gitConfig = pkgs.writeText "opencode-gitconfig" (
    ''
      [user]
        name = ${cfg.gitName}
        email = ${cfg.gitEmail}
    ''
    + lib.optionalString (cfg.githubTokenFile != null) ''
      [credential "https://github.com"]
        helper = !${lib.getExe pkgs.gh} auth git-credential
      [url "https://github.com/"]
        insteadOf = git@github.com:
        insteadOf = ssh://git@github.com/
    ''
  );

  # The agent runs shell commands, Nix builds, and Git operations. These are
  # the same tools the Amp runner exposes, kept in sync with
  # nixos-modules/amp/default.nix.
  paths = with pkgs; [
    bashInteractive
    coreutils
    curl
    direnv
    findutils
    gawk
    gnugrep
    gnused
    git
    gh
    jq
    nix
    unzip
    zip
    tmux
  ];

  # A working directory below the state directory is already writable through
  # StateDirectory; only grant a path outside the state directory explicitly.
  workingDirectoryIsInStateDir = lib.hasPrefix "${cfg.stateDir}/" "${cfg.workingDirectory}/";

  readWritePaths = [
    cfg.stateDir
  ]
  ++ lib.optional (!workingDirectoryIsInStateDir) cfg.workingDirectory
  ++ cfg.extraReadWritePaths;

  serverStart = pkgs.writeShellScript "opencode-server-start" (
    ''
      set -euo pipefail
    ''
    + credentialPrelude
    + credentialExports
    + ''
      exec ${lib.getExe cfg.package} serve \
        --hostname ${lib.escapeShellArg cfg.hostname} \
        --port ${toString cfg.port}
    ''
  );
in
{
  options.my.opencode = {
    enable = lib.mkEnableOption "the OpenCode headless server";

    package = lib.mkOption {
      type = lib.types.nullOr lib.types.package;
      default = opencodePackage;
      description = "OpenCode CLI package used by the server.";
    };

    user = lib.mkOption {
      type = lib.types.str;
      default = defaultServiceAccount;
      description = "Dedicated system account created for the server.";
    };

    group = lib.mkOption {
      type = lib.types.str;
      default = defaultServiceAccount;
      description = "Dedicated system group created for the server.";
    };

    stateDir = lib.mkOption {
      type = lib.types.str;
      default = defaultStateDir;
      description = ''
        State directory below `/var/lib` holding the account's home, generated
        config, session data, and workspace. `StateDirectory` creates the
        directory and the workspace on first start.
      '';
    };

    settings = lib.mkOption {
      inherit (configFormat) type;
      default = {
        "$schema" = "https://opencode.ai/config.json";
      };
      description = ''
        Configuration document written to the Nix store and selected through
        `OPENCODE_CONFIG`. Defining any value replaces the default document, so
        include `"$schema"` when overriding it. API tokens referenced with
        `{env:...}` come from `environmentFile`; OpenCode substitutes those
        references before parsing the document.
      '';
      example = {
        "$schema" = "https://opencode.ai/config.json";
        mcp = {
          posthog = {
            type = "remote";
            url = "https://mcp.posthog.com/mcp";
            headers.Authorization = "Bearer {env:POSTHOG_API_KEY}";
          };
          supabase = {
            type = "remote";
            url = "https://mcp.supabase.com/mcp?read_only=true";
            headers.Authorization = "Bearer {env:SUPABASE_ACCESS_TOKEN}";
          };
          fastmail = {
            type = "remote";
            url = "https://api.fastmail.com/mcp";
            headers.Authorization = "Bearer {env:FASTMAIL_API_TOKEN}";
          };
        };
      };
    };

    hostname = lib.mkOption {
      type = lib.types.str;
      default = defaultHostname;
      description = ''
        Address the HTTP server binds. Loopback addresses are the default; a
        routable address requires `passwordFile` because the server accepts
        unauthenticated requests when no password is set.
      '';
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = defaultPort;
      description = "TCP port the HTTP server listens on.";
    };

    passwordFile = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.oneOf [
          lib.types.path
          lib.types.str
        ]
      );
      default = null;
      description = ''
        Runtime file containing the server password. The file is loaded as a
        systemd credential and exported as `${passwordEnvironmentVariable}`
        for the server. When null the server is unauthenticated, which is only
        permitted with a loopback `hostname`.
      '';
    };

    environmentFile = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.oneOf [
          lib.types.path
          lib.types.str
        ]
      );
      default = null;
      description = ''
        Runtime `KEY=value` file passed as a systemd `EnvironmentFile`, for
        provider credentials such as `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`.
        Alternatively, run `sudo -u ${defaultServiceAccount} -H opencode2 auth
        login` once to populate
        `${defaultStateDir}/.local/share/opencode/auth.json` instead.
      '';
    };

    githubTokenFile = lib.mkOption {
      type = lib.types.nullOr (
        lib.types.oneOf [
          lib.types.path
          lib.types.str
        ]
      );
      default = null;
      description = ''
        Runtime file containing a fine-grained GitHub token. The file is
        loaded as the `github-token` systemd credential and exported as
        `GH_TOKEN`, which also enables the GitHub credential helper and URL
        rewrites in the generated gitconfig.
      '';
    };

    gitName = lib.mkOption {
      type = lib.types.str;
      default = "opencode";
      description = "Git author name for commits made by the server.";
    };

    gitEmail = lib.mkOption {
      type = lib.types.str;
      default = "opencode@localhost";
      description = "Git author email for commits made by the server.";
    };

    openFirewall = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Open `port` in the host firewall.";
    };

    workingDirectory = lib.mkOption {
      type = lib.types.str;
      default = "${cfg.stateDir}/workspace";
      description = ''
        Directory the server starts in and the initial project location for
        clients. Projects outside the state directory need an entry in
        `extraReadWritePaths` to be editable.
      '';
    };

    extraReadWritePaths = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = ''
        Absolute paths granted write access inside the service sandbox, for
        project checkouts outside `stateDir`. Every path must exist when the
        service starts; systemd refuses to start the unit otherwise.
        `ProtectHome` keeps `/home`, `/root`, and `/run/user` inaccessible, so
        checkouts below those roots cannot be granted here.
      '';
      example = [ "/srv/opencode-projects" ];
    };

    extraEnvironment = lib.mkOption {
      type = lib.types.attrsOf lib.types.str;
      default = { };
      description = "Additional environment variables for the server process.";
      example = {
        OPENCODE_DISABLE_MODELS_FETCH = "true";
      };
    };
  };

  config = lib.mkMerge [
    {
      assertions = [
        {
          assertion = !cfg.enable || cfg.package != null;
          message = "my.opencode.enable requires the pinned OpenCode CLI package to be available for the system.";
        }
        {
          assertion = !cfg.enable || lib.hasPrefix "/var/lib/" cfg.stateDir;
          message = "my.opencode.stateDir must be below /var/lib so systemd StateDirectory can create it.";
        }
        {
          assertion = !cfg.enable || cfg.passwordFile != null || builtins.elem cfg.hostname loopbackHostnames;
          message = "my.opencode.hostname must be loopback when my.opencode.passwordFile is null, because the server is unauthenticated without a password.";
        }
      ];
    }

    (lib.mkIf cfg.enable {
      environment.systemPackages = lib.optional (cfg.package != null) cfg.package;

      networking.firewall.allowedTCPPorts = lib.optional cfg.openFirewall cfg.port;

      # The service account owns only the state directory. StateDirectory
      # creates it and the workspace with the account's ownership, so the
      # module does not need createHome.
      users.groups.${cfg.group} = { };

      users.users.${cfg.user} = {
        isSystemUser = true;
        inherit (cfg) group;
        home = cfg.stateDir;
        shell = pkgs.bashInteractive;
        hashedPassword = "!";
      };

      systemd.services.opencode-server = {
        description = "OpenCode headless server";
        wantedBy = [ "multi-user.target" ];
        wants = [ "network-online.target" ];
        after = [ "network-online.target" ];

        path = paths ++ [ cfg.package ];

        environment = {
          HOME = cfg.stateDir;
          XDG_CONFIG_HOME = "${cfg.stateDir}/.config";
          XDG_DATA_HOME = "${cfg.stateDir}/.local/share";
          XDG_CACHE_HOME = "${cfg.stateDir}/.cache";
          XDG_STATE_HOME = "${cfg.stateDir}/.local/state";
          # The module owns the config file, so a home-manager checkout cannot
          # drift this service away from cfg.settings.
          OPENCODE_CONFIG = toString configFile;
          SHELL = "${pkgs.bashInteractive}/bin/bash";
          SSL_CERT_FILE = "${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt";
          NIX_REMOTE = "daemon";
          GH_CONFIG_DIR = "${cfg.stateDir}/.config/gh";
          GIT_CONFIG_GLOBAL = toString gitConfig;
          # The package is a pinned Nix store path; an in-place self-update
          # cannot succeed and would only spam the journal.
          OPENCODE_DISABLE_AUTOUPDATE = "true";
        }
        // cfg.extraEnvironment;

        serviceConfig = {
          User = cfg.user;
          Group = cfg.group;
          WorkingDirectory = cfg.workingDirectory;
          StateDirectory = [
            stateDirectoryName
            "${stateDirectoryName}/workspace"
          ];
          StateDirectoryMode = "0700";
          LoadCredential = loadCredentials;
          EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
          ExecStart = serverStart;
          Restart = "on-failure";
          RestartSec = "5s";
          TimeoutStopSec = "30s";

          # The account is dedicated, so the whole system can be read-only.
          # Only the state directory, the working directory when it sits
          # outside the state directory, and explicitly granted checkouts are
          # writable. ProtectHome is safe because HOME is under /var/lib.
          NoNewPrivileges = true;
          PrivateTmp = true;
          ProtectSystem = "strict";
          ProtectHome = true;
          ReadWritePaths = readWritePaths;
          ProtectClock = true;
          ProtectControlGroups = true;
          ProtectHostname = true;
          ProtectKernelLogs = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          RestrictSUIDSGID = true;
          CapabilityBoundingSet = "";
          AmbientCapabilities = "";
          LockPersonality = true;
        };
      };
    })

    # Runtime credential files normally come from sops-nix. Order the server
    # after the secret installation only when the host declares secrets.
    (lib.mkIf
      (
        cfg.enable
        && (cfg.passwordFile != null || cfg.githubTokenFile != null || cfg.environmentFile != null)
        && config ? sops
        && config.sops.secrets != { }
      )
      {
        systemd.services.opencode-server = {
          requires = [ "sops-install-secrets.service" ];
          after = [ "sops-install-secrets.service" ];
        };
      }
    )
  ];
}
