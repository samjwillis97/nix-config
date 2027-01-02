{
  config,
  lib,
  inputs,
  pkgs,
  ...
}:
let
  cfg = config.my.opencode;
  githubHelpers = import ../../lib/github-token-helpers.nix { inherit pkgs lib; };
  useDynamicGithubToken = cfg.githubTokenFile != null && cfg.githubTokenMode == "dynamic-file";
  ghPackage =
    if useDynamicGithubToken then
      githubHelpers.mkGhBinDir {
        name = "opencode-gh-github-app";
        tokenFile = cfg.githubTokenFile;
      }
    else
      pkgs.gh;
  gitCredentialHelper =
    if useDynamicGithubToken then
      toString (
        githubHelpers.mkGitCredentialHelper {
          name = "opencode-github-app-git-credential";
          tokenFile = cfg.githubTokenFile;
        }
      )
    else
      "${lib.getExe pkgs.gh} auth git-credential";

  # Hoisted defaults so the option declarations, the assertion messages, and
  # the service definition all describe the same server.
  defaultServiceAccount = "opencode";
  defaultStateDir = "/var/lib/opencode";
  defaultHostname = "127.0.0.1";
  defaultPort = 4096;
  # The OpenCode CLI defaults its background service to 49374, which is also
  # the default for a desktop or TUI client's background service. Keep the
  # system server on a fixed port outside the kernel's usual ephemeral range so
  # an interactive account can keep the CLI default.
  defaultServicePort = 61000;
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

  # Home Manager owns the account's OpenCode configuration and profile. When
  # the host selects this user for embedded Home Manager, want its activation
  # too; ordering after a missing unit is harmless, but wanting it is not.
  homeManagerUser =
    config ? home-manager
    && config.home-manager ? users
    && builtins.hasAttr cfg.user config.home-manager.users;

  # Each runtime credential names the systemd credential, the file loaded
  # into it, and the environment variable the server reads from it.
  credentials =
    lib.optional (cfg.passwordFile != null) {
      name = passwordCredentialName;
      environmentVariable = passwordEnvironmentVariable;
      file = cfg.passwordFile;
    }
    ++ lib.optional (cfg.githubTokenFile != null && !useDynamicGithubToken) {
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
        helper = !${gitCredentialHelper}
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
    ghPackage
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

  protectedPaths = [
    "/run/secrets"
    "/run/secrets.d"
    "/run/openbao-secrets"
    "/run/openbao-agent"
    "/var/lib/deploy"
    "/var/lib/openbao"
    "/var/lib/openbao-bootstrap"
    "/var/lib/ts-whois-jwt"
    "/var/log/openbao"
    "/data"
    "/var/lib/supernote"
    "/var/lib/supernote-opc"
    "/var/lib/supernote-bridge"
    "/var/lib/actual"
    "/var/lib/postgresql"
    "/var/lib/jellyfin"
    "/var/lib/decypharr"
    "/var/lib/victorialogs"
  ];
  tailscaleCidrs = [
    "100.64.0.0/10"
    "fd7a:115c:a1e0::/48"
  ];
  blockedLoopbackPorts = [
    8200
    8201
    8205
    9428
    8080
    3000
    3001
    5055
    7878
    8096
    8282
    8989
    9696
    18090
    19072
    19443
    18072
  ];
  # iptables multiport supports at most 15 ports per rule.
  blockedLoopbackPortChunks = [
    (lib.take 15 blockedLoopbackPorts)
    (lib.drop 15 blockedLoopbackPorts)
  ];
  loopbackBlockChain = "opencode-lo-block";
  blockLoopbackRules = lib.concatMapStringsSep "\n" (
    ports:
    let
      portList = lib.concatMapStringsSep "," toString ports;
    in
    ''
      ip46tables -A ${loopbackBlockChain} -o lo -p tcp -m multiport --dports ${portList} -j REJECT --reject-with tcp-reset
      ip46tables -A ${loopbackBlockChain} -o lo -p udp -m multiport --dports ${portList} -j REJECT
    ''
  ) blockedLoopbackPortChunks;

  # A Home Manager-managed account installs the wrapped `opencode` command in
  # its profile; that wrapper carries the shared agent tool PATH. Fall back to
  # the configured package when the module is used with a hand-managed user.
  serverCommand =
    if homeManagerUser then
      "/etc/profiles/per-user/${cfg.user}/bin/opencode"
    else
      lib.getExe cfg.package;

  serverStart = pkgs.writeShellScript "opencode-server-start" (
    ''
      set -euo pipefail
    ''
    + credentialPrelude
    + credentialExports
    + ''
      exec ${serverCommand} serve \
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
        State directory below `/var/lib` holding the account's home, session
        data, and workspace. It must match the account's home directory because
        Home Manager writes the OpenCode configuration below this home.
        `StateDirectory` creates the directory and the workspace on first
        start.
      '';
    };

    hostname = lib.mkOption {
      type = lib.types.str;
      default = defaultHostname;
      description = ''
        Address the HTTP server binds. Loopback addresses are the default. A
        non-loopback address such as `0.0.0.0` makes the server reachable
        wherever the host firewall permits it; for example, allow `port` via
        `networking.firewall.interfaces.tailscale0.allowedTCPPorts` while the
        LAN stays blocked unless `openFirewall` is enabled or another rule
        opens the port. A non-loopback `hostname`
        also requires `passwordFile`: without one the server generates a random
        password, prints it to the journal, and rejects unauthenticated
        requests with 401, which is not usable for a remote client.
      '';
    };

    port = lib.mkOption {
      type = lib.types.port;
      default = defaultPort;
      description = "TCP port the HTTP server listens on.";
    };

    servicePort = lib.mkOption {
      type = lib.types.port;
      default = defaultServicePort;
      description = ''
        Loopback port for the server's managed background service. The
        OpenCode CLI defaults this to 49374, which is also the default for a
        desktop or TUI client's background service. Two accounts on one host
        would collide, so the system server uses a fixed port outside the
        kernel's usual ephemeral range and leaves the CLI default for
        interactive users.
      '';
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
        for the server. When null the server generates a random password,
        prints it to the journal, and rejects unauthenticated requests with
        401; a routable `hostname` then has no usable password, so only a
        loopback hostname is permitted.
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
        Runtime file containing a GitHub token. In `credential` mode the file is
        loaded once via systemd `LoadCredential` and exported as `GH_TOKEN`. In
        `dynamic-file` mode `git` and `gh` read the file fresh on every
        invocation so OpenBao-rotated GitHub App installation tokens never
        expire mid-session.
      '';
    };

    githubTokenMode = lib.mkOption {
      type = lib.types.enum [
        "credential"
        "dynamic-file"
      ];
      default = "credential";
      description = ''
        How `githubTokenFile` is consumed: `"credential"` loads it once at start
        via `LoadCredential` into `GH_TOKEN`; `"dynamic-file"` reads the
        auto-rotated file on demand via a `git` credential helper and `gh`
        wrapper.
      '';
    };

    extraSupplementaryGroups = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Additional supplementary groups granted to the opencode-server unit (for example to read a shared dynamic GitHub token directory).";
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
      description = ''
        Open `port` in the host firewall on every interface. Not needed when
        the server is reachable only through explicit per-interface rules such
        as `networking.firewall.interfaces.tailscale0.allowedTCPPorts`; use it
        only for a listener that must also be reachable from the LAN.
      '';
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

    tailscaleServe = {
      enable = lib.mkEnableOption "exposing the OpenCode server over HTTPS on the tailnet via tailscale serve (never public Funnel)";

      httpsPort = lib.mkOption {
        type = lib.types.port;
        default = cfg.port;
        defaultText = lib.literalExpression "config.my.opencode.port";
        description = "HTTPS port exposed on the node's tailnet hostname.";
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
          message = "my.opencode.hostname must be loopback when my.opencode.passwordFile is null. Without a password the server generates a random one, prints it to the journal, and rejects unauthenticated requests with 401, so a remote client has no usable password.";
        }
        {
          assertion = !cfg.enable || cfg.servicePort != cfg.port;
          message = "my.opencode.servicePort must differ from my.opencode.port; the managed background service and the HTTP listener cannot share a port.";
        }
        {
          assertion = !cfg.enable || builtins.hasAttr cfg.user config.users.users;
          message = "my.opencode.enable requires the ${cfg.user} account. Add users/${cfg.user}/default.nix and select \"${cfg.user}\" in my.users.";
        }
        {
          assertion =
            !cfg.enable
            || !(builtins.hasAttr cfg.user config.users.users)
            || config.users.users.${cfg.user}.home == cfg.stateDir;
          message = "my.opencode.stateDir must match the home directory of ${cfg.user} so Home Manager writes the OpenCode configuration the server reads.";
        }
        {
          assertion = !cfg.enable || !cfg.tailscaleServe.enable || config.services.tailscale.enable;
          message = "my.opencode.tailscaleServe.enable requires services.tailscale.enable.";
        }
        {
          assertion = !cfg.enable || !cfg.tailscaleServe.enable || cfg.passwordFile != null;
          message = "my.opencode.tailscaleServe.enable requires my.opencode.passwordFile so remote tailnet clients have a stable password.";
        }
        {
          assertion =
            !cfg.enable || !cfg.tailscaleServe.enable || builtins.elem cfg.hostname loopbackHostnames;
          message = "my.opencode.tailscaleServe.enable requires a loopback my.opencode.hostname (such as 127.0.0.1) so tailscale serve proxies to loopback while opencode-server keeps its Tailscale IPAddressDeny sandbox.";
        }
      ];
    }

    (lib.mkIf cfg.enable {
      environment.systemPackages = lib.optional (cfg.package != null) cfg.package;

      networking.firewall = {
        allowedTCPPorts = lib.optional cfg.openFirewall cfg.port;
        extraCommands = ''
          ip46tables -D OUTPUT -m owner --uid-owner ${lib.escapeShellArg cfg.user} -j ${loopbackBlockChain} 2>/dev/null || true
          ip46tables -F ${loopbackBlockChain} 2>/dev/null || true
          ip46tables -X ${loopbackBlockChain} 2>/dev/null || true
          ip46tables -N ${loopbackBlockChain}
          ${blockLoopbackRules}
          ip46tables -I OUTPUT 1 -m owner --uid-owner ${lib.escapeShellArg cfg.user} -j ${loopbackBlockChain}
        '';
        extraStopCommands = ''
          ip46tables -D OUTPUT -m owner --uid-owner ${lib.escapeShellArg cfg.user} -j ${loopbackBlockChain} 2>/dev/null || true
          ip46tables -F ${loopbackBlockChain} 2>/dev/null || true
          ip46tables -X ${loopbackBlockChain} 2>/dev/null || true
        '';
      };

      # The account definition belongs to users/${cfg.user}/default.nix, which
      # my.users imports. The module only owns the dedicated group so the two
      # do not define the same account in two places.
      users.groups.${cfg.group} = { };

      systemd.services.opencode-server = {
        description = "OpenCode headless server";
        wantedBy = [ "multi-user.target" ];
        wants = [
          "network-online.target"
        ]
        ++ lib.optional homeManagerUser "home-manager-${cfg.user}.service";
        # Home Manager activation creates the account's config and profile.
        # The embedded Home Manager unit is a oneshot ordered before
        # multi-user.target, so the server waits for it when both are started.
        after = [
          "network-online.target"
          "home-manager-${cfg.user}.service"
        ];

        # The profile carries the Home Manager-installed `opencode` command and
        # any account-specific wrappers; useUserPackages places the bin
        # directory under this prefix. The systemd `path` option appends /bin
        # to each entry, so pass the profile root rather than its bin dir.
        path = paths ++ [
          cfg.package
          "/etc/profiles/per-user/${cfg.user}"
        ];

        environment = {
          HOME = cfg.stateDir;
          XDG_CONFIG_HOME = "${cfg.stateDir}/.config";
          XDG_DATA_HOME = "${cfg.stateDir}/.local/share";
          XDG_CACHE_HOME = "${cfg.stateDir}/.cache";
          XDG_STATE_HOME = "${cfg.stateDir}/.local/state";
          # OpenCode reads the account's global config from
          # $XDG_CONFIG_HOME/opencode; Home Manager writes it there. Setting
          # OPENCODE_CONFIG here would create a second source of truth.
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
          SupplementaryGroups = lib.mkIf (cfg.extraSupplementaryGroups != [ ]) cfg.extraSupplementaryGroups;
          WorkingDirectory = cfg.workingDirectory;
          StateDirectory = [
            stateDirectoryName
            "${stateDirectoryName}/workspace"
          ];
          StateDirectoryMode = "0700";
          LoadCredential = loadCredentials;
          EnvironmentFile = lib.optional (cfg.environmentFile != null) cfg.environmentFile;
          # The CLI owns the background service configuration. Set the port
          # through its supported interface so the password and any other
          # settings are preserved.
          ExecStartPre = [
            (pkgs.writeShellScript "opencode-service-port" ''
              set -euo pipefail
              exec ${serverCommand} service set port ${toString cfg.servicePort}
            '')
          ];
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
          InaccessiblePaths = map (path: "-${path}") protectedPaths;
          IPAddressDeny = tailscaleCidrs;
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

    # Order the server after OpenBao secret rendering when the host declares
    # runtime credential files and enables the OpenBao agent.
    (lib.mkIf
      (
        cfg.enable
        && (cfg.passwordFile != null || cfg.githubTokenFile != null || cfg.environmentFile != null)
        && (config.my.openbao.agent.enable or false)
      )
      {
        systemd.services.opencode-server = {
          after = [ "openbao-agent.service" ];
        };
      }
    )

    (lib.mkIf (cfg.enable && cfg.tailscaleServe.enable) {
      systemd.services.opencode-tailscale-serve = {
        description = "Expose OpenCode over HTTPS on the tailnet via tailscale serve";
        wantedBy = [ "multi-user.target" ];
        wants = [
          "tailscaled.service"
          "opencode-server.service"
        ];
        after = [
          "tailscaled.service"
          "tailscaled-autoconnect.service"
          "opencode-server.service"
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
            "http://${if cfg.hostname == "::1" then "[::1]" else cfg.hostname}:${toString cfg.port}"
          ];
          ExecStop = "-${lib.getExe config.services.tailscale.package} serve --https=${toString cfg.tailscaleServe.httpsPort} off";
        };
      };
    })
  ];
}
