args@{
  lib,
  stateSettings,
  ...
}:
let
  tailscaleSettings = args.tailscaleSettings or { };

  # Defaults match the repo's audited host/service/port matrix and GitHub
  # Actions environment names. Override any field via
  # extraArgs.tailscaleSettings in flake.nix.
  settings = {
    # "-" targets the default tailnet associated with the provider credentials.
    tailnet = "-";

    # Confirmed Tailscale login for the operator (used by group:admin and
    # policy tests; Tailscale's `tests` block requires concrete logins or tags,
    # never `group:*` or `autogroup:*`).
    adminUsers = [ "samjwillis97@github" ];

    # Local OS accounts allowed via Tailscale SSH for group:admin. Never use
    # autogroup:nonroot on tagged servers because it grants access to every
    # non-root system user on the node. Add "root" only if break-glass SSH as
    # root is explicitly desired.
    adminSshUsers = [ "sam" ];

    # Safe migration default: false refuses to overwrite an existing non-default
    # policy file until it is imported with `tofu import tailscale_acl.main acl`.
    # Set true only for a brand-new tailnet or deliberate one-shot adoption.
    overwriteExistingAcl = false;
    resetAclOnDestroy = false;

    # Global tailnet settings (tailscale_tailnet_settings). Governance
    # defaults are locked down below; leave remaining attributes null to
    # preserve the current Tailscale admin console values.
    aclsExternallyManaged = true;
    aclsExternalLink = "https://github.com/${stateSettings.githubRepo}/blob/main/terranix/tailscale.nix";
    devicesApprovalOn = true;
    devicesAutoUpdatesOn = true;
    devicesKeyDurationDays = null;
    httpsEnabled = true;
    networkFlowLoggingOn = null;
    postureIdentityCollectionOn = null;
    # Supersedes deprecated regional_routing_on; valid values include
    # "active-passive-failover", "regional-routing",
    # "regional-routing-failover", "magicroute".
    routeSelection = null;
    usersApprovalOn = null;
    usersRoleAllowedToJoinExternalTailnet = "none";

    # Global MagicDNS preference (tailscale_dns_preferences). Intentionally
    # does NOT manage tailscale_dns_configuration so custom nameservers
    # (e.g. AdGuard Home on teeny at 100.121.18.32) remain untouched.
    magicDns = true;

    # Allow tag:workstation and tag:staging to query AdGuard Home DNS (tcp/udp
    # 53) on tag:server. Set false if tailnet clients do not use teeny for DNS.
    enableServerAdGuardDnsFromPeers = true;

    # Grant tag:ci-deploy SSH access to tag:deploy-target in addition to
    # tag:server so personal-desktop (githubActions.enable = true, auto = false)
    # remains deployable without opening SSH to wsl-personal or staging-vm.
    enableDeployTargetTag = true;

    # Optional exit-node auto-approvers. Currently empty because no host enables
    # my.tailscale.exitNode.enable (nixos-modules/tailscale.nix sets
    # services.tailscale.useRoutingFeatures = "server" when enabled).
    exitNodeAutoApprovers = [ ];

    # Optional declarative Tailscale OIDC Federated Identities for GitHub
    # Actions (tailscale_federated_identity). Disabled by default until the
    # operator's OpenTofu credential has trust-credential write scope.
    enableFederatedIdentities = false;
    deployEnvironment = "production";
    tailscalePlanEnvironment = "tailscale-plan";
    tailscaleApplyEnvironment = "tailscale-apply";
    homeAssistantRepo = "samjwillis97/home-assistant";
    homeAssistantRepoId = "957019664";
    homeAssistantDeployEnvironment = "production";
  }
  // tailscaleSettings;

  primaryAdmin = builtins.head settings.adminUsers;

  # GitHub Actions OIDC issuer and subject format verified in
  # terranix/aws-state.nix (embeds numeric owner and repository IDs).
  githubOidcUrl = "https://token.actions.githubusercontent.com";
  repoName = lib.removePrefix "${stateSettings.githubOwner}/" stateSettings.githubRepo;
  homeAssistantRepoName = lib.removePrefix "${stateSettings.githubOwner}/" settings.homeAssistantRepo;
  githubSubject =
    env:
    "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${env}";
  homeAssistantGithubSubject =
    env:
    "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${homeAssistantRepoName}@${settings.homeAssistantRepoId}:environment:${env}";

  deployTargets = [ "tag:server" ] ++ lib.optional settings.enableDeployTargetTag "tag:deploy-target";

  # Local OS accounts permitted for human operators (group:admin) and
  # workstations (tag:workstation): interactive login users plus `deploy` for
  # manual `deploy-rs` (`ssh_user = "deploy"`). Never use autogroup:nonroot.
  operatorSshUsers = settings.adminSshUsers ++ [ "deploy" ];

  # Operator, media, and SSH ports on teeny (tag:server) reachable from both
  # group:admin (untagged operator devices) and tag:workstation
  # (personal-desktop / wsl-personal). AdGuard Home Web UI (3001), legacy
  # Supernote (18072/19072/19443), and supernote-bridge webhook (18090, Podman
  # gateway 10.88.0.1 only) are intentionally excluded.
  serverOperatorPorts = [
    "tcp:22"
    "tcp:443"
    "tcp:5055"
    "tcp:7878"
    "tcp:8096"
    "tcp:8282"
    "tcp:8989"
    "tcp:9696"
  ];

  # Declarative tailnet policy file (JSON — valid HuJSON). Uses modern `grants`
  # instead of legacy `acls`, with NO blanket `autogroup:member -> *:*` rule.
  #
  # All NixOS hosts default to `my.tailscale.trustedInterface = false`, so host
  # firewalls enforce defense-in-depth behind these ACLs and only expose
  # explicitly allowed ports on `tailscale0` (for example,
  # `personal-desktop:4096` for `opencode-server`). `teeny:18090`
  # (`supernote-bridge` webhook) stays on `podman0` only, AdGuard Home UI (3001)
  # is bound to 127.0.0.1 on teeny and omitted below, and removed legacy
  # Supernote ports (18072/19072/19443) remain denied.
  tailnetPolicy = {
    groups = {
      "group:admin" = settings.adminUsers;
    };

    tagOwners = {
      # Core servers (teeny). If OpenBao runs on teeny via `tailscale serve`
      # rather than its own tsnet node, tag teeny with BOTH tag:server and
      # tag:openbao so CI runners granted tag:openbao:443 never reach other
      # ports on teeny.
      "tag:server" = [ "group:admin" ];
      # Secondary tag for non-server hosts eligible for CI deploys
      # (personal-desktop only; NOT wsl-personal or staging-vm).
      "tag:deploy-target" = [ "group:admin" ];
      # User workstations (personal-desktop, wsl-personal).
      "tag:workstation" = [ "group:admin" ];
      # Isolated staging / test VMs (staging-vm).
      "tag:staging" = [ "group:admin" ];
      # Home Assistant OS on Raspberry Pi (inbound tcp:22 for Advanced SSH add-on,
      # tcp:8123 for HA UI/API, and tcp:9583/9584 for ha-mcp add-on/integration;
      # zero outbound grants, no Tailscale SSH).
      "tag:homeassistant" = [ "group:admin" ];
      # OpenBao API/UI endpoint (dedicated tsnet node, or secondary tag on teeny).
      "tag:openbao" = [ "group:admin" ];
      # ts-whois-jwt tsnet attestation endpoint on teeny.
      "tag:openbao-whois" = [ "group:admin" ];
      # tsidp human OIDC provider tsnet node on teeny.
      "tag:idp" = [ "group:admin" ];
      # Ephemeral GitHub Actions CI runner identities (tag:ci-build is for
      # build jobs such as nvim-web-demo; tag:ci-ha-deploy deploys home-assistant).
      "tag:ci-deploy" = [ "group:admin" ];
      "tag:ci-ha-deploy" = [ "group:admin" ];
      "tag:ci-tofu" = [ "group:admin" ];
      "tag:ci-build" = [ "group:admin" ];
      "tag:ci-tailscale" = [ "group:admin" ];
    };

    grants = [
      # Human admins -> teeny (tag:server) services and DNS.
      # AdGuard Home Web UI (3001) is bound to 127.0.0.1 on teeny and
      # intentionally omitted here (along with removed legacy Supernote ports
      # 18072/19072/19443, and tcp:18090 for the supernote-bridge webhook, which
      # accepts Podman gateway 10.88.0.1 only).
      {
        src = [ "group:admin" ];
        dst = [ "tag:server" ];
        ip = serverOperatorPorts ++ [
          "tcp:53"
          "udp:53"
        ];
      }

      # Workstations (personal-desktop, wsl-personal) -> teeny (tag:server)
      # operator, media, and SSH ports. Tailscale SSH accepts `sam` and `deploy`
      # (see ssh rules below) so `ssh sam@teeny` and manual `deploy-rs` keep
      # working when `tailscaled --ssh` intercepts port 22 on `tailscale0`. Agent
      # services (amp, opencode) on personal-desktop remain isolated from the
      # tailnet at the kernel cgroup level via IPAddressDeny.
      {
        src = [ "tag:workstation" ];
        dst = [ "tag:server" ];
        ip = serverOperatorPorts;
      }

      # Human admins -> OpenBao UI/API, ts-whois-jwt, and tsidp OIDC over HTTPS.
      {
        src = [ "group:admin" ];
        dst = [
          "tag:openbao"
          "tag:openbao-whois"
          "tag:idp"
        ];
        ip = [ "tcp:443" ];
      }

      # Human admins -> tsidp Admin UI capability (DCR stays disabled).
      {
        src = [ "group:admin" ];
        dst = [ "tag:idp" ];
        app = {
          "tailscale.com/cap/tsidp" = [
            {
              allow_admin_ui = true;
              allow_dcr = false;
            }
          ];
        };
      }

      # Human admins -> workstations (SSH, opencode-server, Steam Remote Play).
      {
        src = [ "group:admin" ];
        dst = [ "tag:workstation" ];
        ip = [
          "tcp:22"
          "tcp:4096"
          "tcp:27015"
          "tcp:27036"
          "tcp:27037"
          "udp:10400-10401"
          "udp:27015"
          "udp:27031-27036"
        ];
      }

      # Human admins and workstations -> staging VMs (SSH only).
      # Workstations are permitted Tailscale SSH as operator user(s) and `deploy` below.
      {
        src = [
          "group:admin"
          "tag:workstation"
        ];
        dst = [ "tag:staging" ];
        ip = [ "tcp:22" ];
      }

      # Human admins and workstations -> Home Assistant UI/API (tcp:8123),
      # Advanced SSH add-on (tcp:22; key-based OpenSSH, not Tailscale SSH),
      # and ha-mcp server on the Pi (tcp:9583 add-on / tcp:9584 integration).
      # Exit node and subnet router features are unused; autoApprovers stays empty.
      {
        src = [
          "group:admin"
          "tag:workstation"
        ];
        dst = [ "tag:homeassistant" ];
        ip = [
          "tcp:22"
          "tcp:8123"
          "tcp:9583"
          "tcp:9584"
        ];
      }
    ]
    ++ lib.optional settings.enableServerAdGuardDnsFromPeers {
      # Workstations and staging -> AdGuard Home DNS on teeny.
      # tag:staging gets no other access to tag:server.
      src = [
        "tag:workstation"
        "tag:staging"
      ];
      dst = [ "tag:server" ];
      ip = [
        "tcp:53"
        "udp:53"
      ];
    }
    ++ [
      # Managed hosts -> OpenBao and ts-whois-jwt HTTPS ONLY.
      {
        src = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        dst = [
          "tag:openbao"
          "tag:openbao-whois"
        ];
        ip = [ "tcp:443" ];
      }

      # OpenBao server (on tag:server or dedicated tag:openbao) and
      # workstations (browser `bao login -method=oidc`) -> tsidp OIDC.
      {
        src = [
          "tag:server"
          "tag:openbao"
          "tag:workstation"
        ];
        dst = [ "tag:idp" ];
        ip = [ "tcp:443" ];
      }

      # CI deploy runner -> OpenBao HTTPS ONLY (for CI secrets).
      {
        src = [ "tag:ci-deploy" ];
        dst = [ "tag:openbao" ];
        ip = [ "tcp:443" ];
      }

      # CI deploy runner -> SSH (port 22) to deployable hosts ONLY.
      {
        src = [ "tag:ci-deploy" ];
        dst = deployTargets;
        ip = [ "tcp:22" ];
      }

      # Home Assistant CI deploy runner (samjwillis97/home-assistant) ->
      # OpenBao HTTPS ONLY (for HA secrets and deploy key) + HAOS SSH/API ONLY.
      {
        src = [ "tag:ci-ha-deploy" ];
        dst = [ "tag:openbao" ];
        ip = [ "tcp:443" ];
      }
      {
        src = [ "tag:ci-ha-deploy" ];
        dst = [ "tag:homeassistant" ];
        ip = [
          "tcp:22"
          "tcp:8123"
        ];
      }

      # CI OpenTofu and build runners -> OpenBao HTTPS ONLY.
      # Zero SSH and zero access to host services or ts-whois-jwt.
      {
        src = [
          "tag:ci-tofu"
          "tag:ci-build"
        ];
        dst = [ "tag:openbao" ];
        ip = [ "tcp:443" ];
      }

      # NOTE: tag:ci-tailscale and tag:homeassistant intentionally have ZERO
      # outbound data-plane grants.
    ];

    # Tailscale SSH rules. Network-layer tcp:22 must also be permitted in grants
    # above for any session to connect.
    ssh = [
      # Human operators: require interactive re-authentication check every 12h.
      # Permits `deploy` in addition to `adminSshUsers` for manual `deploy-rs`.
      # Change action to "accept" only if you intentionally waive check mode.
      {
        action = "check";
        checkPeriod = "12h";
        src = [ "group:admin" ];
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        users = operatorSshUsers;
      }

      # Ephemeral CI deploy runners: passwordless Tailscale SSH as the `deploy`
      # user only (replaces static DEPLOY_SSH_KEY). Tags cannot use "check".
      {
        action = "accept";
        src = [ "tag:ci-deploy" ];
        dst = deployTargets;
        users = [ "deploy" ];
      }

      # Workstations (personal-desktop, wsl-personal): allow Tailscale SSH as
      # operator user(s) and `deploy` to servers and staging VMs so
      # `ssh sam@teeny` and manual `deploy-rs` (`deploy .#teeny`,
      # `deploy .#staging-vm`) keep working once `tailscaled --ssh` intercepts
      # port 22 on `tailscale0`. Tags cannot use "check".
      {
        action = "accept";
        src = [ "tag:workstation" ];
        dst = [
          "tag:server"
          "tag:staging"
        ];
        users = operatorSshUsers;
      }
    ];

    # Automated assertions evaluated by the Tailscale API during `tofu plan`
    # and `tofu apply`. Every TCP test sets proto = "tcp" explicitly because
    # omitting proto passes if EITHER tcp OR udp is permitted.
    tests = [
      # Admin positive + negative checks.
      {
        src = primaryAdmin;
        proto = "tcp";
        accept = [
          "tag:server:22"
          "tag:server:53"
          "tag:server:443"
          "tag:server:5055"
          "tag:server:8096"
          "tag:openbao:443"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:workstation:22"
          "tag:workstation:4096"
          "tag:staging:22"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
          "tag:homeassistant:9583"
          "tag:homeassistant:9584"
        ];
        deny = [
          "tag:server:3001"
          "tag:server:18072"
          "tag:server:19072"
          "tag:server:19443"
          "tag:server:18090"
          "tag:server:8200"
          "tag:server:8205"
          "tag:server:9428"
          "tag:staging:8096"
          "tag:homeassistant:443"
        ];
      }

      # Server (teeny) -> OpenBao, ts-whois-jwt, and tsidp.
      {
        src = "tag:server";
        proto = "tcp";
        accept = [
          "tag:openbao:443"
          "tag:openbao-whois:443"
          "tag:idp:443"
        ];
        deny = [
          "tag:staging:22"
          "tag:workstation:22"
          "tag:workstation:4096"
        ];
      }

      # Workstation -> teeny operator/media/SSH, staging SSH, and identity/OIDC.
      # Admin UIs, legacy Supernote, and webhook port remain denied.
      {
        src = "tag:workstation";
        proto = "tcp";
        accept = [
          "tag:server:22"
          "tag:server:443"
          "tag:server:5055"
          "tag:server:7878"
          "tag:server:8096"
          "tag:server:8282"
          "tag:server:8989"
          "tag:server:9696"
          "tag:staging:22"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
          "tag:homeassistant:9583"
          "tag:homeassistant:9584"
          "tag:openbao:443"
          "tag:openbao-whois:443"
          "tag:idp:443"
        ]
        ++ lib.optional settings.enableServerAdGuardDnsFromPeers "tag:server:53";
        deny = [
          "tag:server:3001"
          "tag:server:18072"
          "tag:server:19072"
          "tag:server:19443"
          "tag:server:18090"
          "tag:homeassistant:443"
        ]
        ++ lib.optional (!settings.enableServerAdGuardDnsFromPeers) "tag:server:53";
      }

      # Staging -> identity endpoints only (no lateral movement to teeny/desktop).
      {
        src = "tag:staging";
        proto = "tcp";
        accept = [
          "tag:openbao:443"
          "tag:openbao-whois:443"
        ]
        ++ lib.optional settings.enableServerAdGuardDnsFromPeers "tag:server:53";
        deny = [
          "tag:server:22"
          "tag:server:3001"
          "tag:server:5432"
          "tag:server:7878"
          "tag:server:8989"
          "tag:server:9696"
          "tag:server:18090"
          "tag:workstation:4096"
          "tag:idp:443"
          "tag:homeassistant:8123"
        ]
        ++ lib.optional (!settings.enableServerAdGuardDnsFromPeers) "tag:server:53";
      }

      # Home Assistant (Raspberry Pi HAOS) -> ZERO outbound tailnet access.
      {
        src = "tag:homeassistant";
        proto = "tcp";
        deny = [
          "tag:server:22"
          "tag:server:53"
          "tag:server:443"
          "tag:server:8096"
          "tag:openbao:443"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:workstation:22"
          "tag:workstation:4096"
          "tag:staging:22"
        ];
      }

      # DNS UDP check when peer DNS is enabled.
      {
        src = "tag:staging";
        proto = "udp";
        accept = lib.optional settings.enableServerAdGuardDnsFromPeers "tag:server:53";
        deny = lib.optional (!settings.enableServerAdGuardDnsFromPeers) "tag:server:53" ++ [
          "tag:server:1900"
        ];
      }

      # CI deploy runner -> OpenBao:443 + SSH on deployable targets ONLY.
      {
        src = "tag:ci-deploy";
        proto = "tcp";
        accept = [
          "tag:openbao:443"
          "tag:server:22"
        ]
        ++ lib.optional settings.enableDeployTargetTag "tag:deploy-target:22";
        deny = [
          "tag:staging:22"
          "tag:workstation:22"
          "tag:workstation:4096"
          "tag:server:3001"
          "tag:server:7878"
          "tag:server:8096"
          "tag:server:18090"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
        ];
      }

      # Home Assistant CI deploy runner -> OpenBao:443 + HAOS:22/8123 ONLY.
      {
        src = "tag:ci-ha-deploy";
        proto = "tcp";
        accept = [
          "tag:openbao:443"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
        ];
        deny = [
          "tag:server:22"
          "tag:server:8096"
          "tag:staging:22"
          "tag:workstation:22"
          "tag:workstation:4096"
          "tag:deploy-target:22"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:homeassistant:443"
          "tag:homeassistant:9583"
          "tag:homeassistant:9584"
        ];
      }

      # CI OpenTofu runner -> OpenBao:443 ONLY (no SSH, no host services).
      {
        src = "tag:ci-tofu";
        proto = "tcp";
        accept = [ "tag:openbao:443" ];
        deny = [
          "tag:server:22"
          "tag:server:8096"
          "tag:staging:22"
          "tag:workstation:22"
          "tag:deploy-target:22"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
        ];
      }

      # CI build runner -> OpenBao:443 ONLY (no SSH, no host services).
      {
        src = "tag:ci-build";
        proto = "tcp";
        accept = [ "tag:openbao:443" ];
        deny = [
          "tag:server:22"
          "tag:workstation:4096"
          "tag:staging:22"
          "tag:deploy-target:22"
          "tag:openbao-whois:443"
          "tag:idp:443"
          "tag:homeassistant:22"
          "tag:homeassistant:8123"
        ];
      }

      # CI Tailscale control-plane identity -> ZERO data-plane access.
      {
        src = "tag:ci-tailscale";
        proto = "tcp";
        deny = [
          "tag:server:22"
          "tag:openbao:443"
          "tag:openbao-whois:443"
          "tag:staging:22"
          "tag:workstation:22"
          "tag:homeassistant:8123"
        ];
      }
    ];

    # Tailscale SSH policy assertions.
    sshTests = [
      {
        src = primaryAdmin;
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        check = operatorSshUsers;
        deny = [ "root" ];
      }
      {
        src = "tag:ci-deploy";
        dst = deployTargets;
        accept = [ "deploy" ];
        deny = [
          "root"
          "sam"
        ];
      }
      {
        src = "tag:ci-ha-deploy";
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
          "tag:homeassistant"
        ];
        deny = [
          "deploy"
          "sam"
          "root"
        ];
      }
      {
        src = "tag:ci-tofu";
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        deny = [
          "deploy"
          "sam"
          "root"
        ];
      }
      {
        src = "tag:ci-build";
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        deny = [
          "deploy"
          "sam"
          "root"
        ];
      }
      {
        src = "tag:workstation";
        dst = [
          "tag:server"
          "tag:staging"
        ];
        accept = operatorSshUsers;
        deny = [ "root" ];
      }
      {
        src = "tag:staging";
        dst = [
          "tag:server"
          "tag:workstation"
        ];
        deny = [
          "deploy"
          "sam"
          "root"
        ];
      }
      {
        src = "tag:homeassistant";
        dst = [
          "tag:server"
          "tag:workstation"
          "tag:staging"
        ];
        deny = [
          "deploy"
          "sam"
          "root"
        ];
      }
      {
        src = primaryAdmin;
        dst = [ "tag:homeassistant" ];
        deny = operatorSshUsers ++ [ "root" ];
      }
    ];
  }
  // lib.optionalAttrs (settings.exitNodeAutoApprovers != [ ]) {
    autoApprovers = {
      exitNode = settings.exitNodeAutoApprovers;
    };
  };

  tailnetSettingsAttrs =
    lib.optionalAttrs (settings.aclsExternallyManaged != null) {
      acls_externally_managed_on = settings.aclsExternallyManaged;
    }
    // lib.optionalAttrs (settings.aclsExternalLink != null) {
      acls_external_link = settings.aclsExternalLink;
    }
    // lib.optionalAttrs (settings.devicesApprovalOn != null) {
      devices_approval_on = settings.devicesApprovalOn;
    }
    // lib.optionalAttrs (settings.devicesAutoUpdatesOn != null) {
      devices_auto_updates_on = settings.devicesAutoUpdatesOn;
    }
    // lib.optionalAttrs (settings.devicesKeyDurationDays != null) {
      devices_key_duration_days = settings.devicesKeyDurationDays;
    }
    // lib.optionalAttrs (settings.httpsEnabled != null) {
      https_enabled = settings.httpsEnabled;
    }
    // lib.optionalAttrs (settings.networkFlowLoggingOn != null) {
      network_flow_logging_on = settings.networkFlowLoggingOn;
    }
    // lib.optionalAttrs (settings.postureIdentityCollectionOn != null) {
      posture_identity_collection_on = settings.postureIdentityCollectionOn;
    }
    // lib.optionalAttrs (settings.routeSelection != null) {
      route_selection = settings.routeSelection;
    }
    // lib.optionalAttrs (settings.usersApprovalOn != null) {
      users_approval_on = settings.usersApprovalOn;
    }
    // lib.optionalAttrs (settings.usersRoleAllowedToJoinExternalTailnet != null) {
      users_role_allowed_to_join_external_tailnet = settings.usersRoleAllowedToJoinExternalTailnet;
    };
in
{
  terraform = {
    required_providers.tailscale = {
      source = "tailscale/tailscale";
      version = "~> 0.30";
    };

    # State lives in the shared S3 bucket created by aws-state (SSE-AES256,
    # private, versioned, native .tflock locking).
    #
    # TODO (follow-up PR to terranix/aws-state.nix): before wiring GitHub
    # Actions workflows for this stack, add dedicated IAM roles
    # (e.g. NixConfigTailscaleTofuPlan / NixConfigTailscaleTofuApply) scoped to
    # `tailscale/terraform.tfstate` and `tailscale/terraform.tfstate.tflock`
    # with GitHub OIDC environments `tailscale-plan` and `tailscale-apply`.
    backend.s3 = {
      inherit (stateSettings) bucket region;
      key = stateSettings.tailscaleKey;
      encrypt = true;
      use_lockfile = true;
    };
  };

  # Credentials come strictly from the runtime environment — never hardcode
  # secrets here. Supported ambient variables:
  #   - TAILSCALE_OAUTH_CLIENT_ID + TAILSCALE_OAUTH_CLIENT_SECRET (recommended)
  #   - TAILSCALE_API_KEY (bootstrap / break-glass)
  provider.tailscale = lib.optionalAttrs (settings.tailnet != null) {
    inherit (settings) tailnet;
  };

  resource = {
    tailscale_acl.main = {
      acl = builtins.toJSON tailnetPolicy;
      overwrite_existing_content = settings.overwriteExistingAcl;
      reset_acl_on_destroy = settings.resetAclOnDestroy;
    };

    tailscale_dns_preferences.main = {
      magic_dns = settings.magicDns;
    };

    tailscale_tailnet_settings.main = tailnetSettingsAttrs;
  }
  // lib.optionalAttrs settings.enableFederatedIdentities {
    # Optional declarative Workload Identity Federation (OIDC) credentials for
    # GitHub Actions, eliminating static TAILSCALE_AUTHKEY and OAuth secrets.
    # Tailscale automatically generates a secure `audience` when omitted; read
    # the outputs below into the matching GitHub Environment variables.
    tailscale_federated_identity = {
      github_deploy = {
        description = "GitHub Actions deploy.yml (${settings.deployEnvironment}) ephemeral runner";
        issuer = githubOidcUrl;
        subject = githubSubject settings.deployEnvironment;
        scopes = [ "auth_keys" ];
        tags = [ "tag:ci-deploy" ];
      };

      github_home_assistant_deploy = {
        description = "GitHub Actions home-assistant deploy.yml (${settings.homeAssistantDeployEnvironment}) ephemeral runner";
        issuer = githubOidcUrl;
        subject = homeAssistantGithubSubject settings.homeAssistantDeployEnvironment;
        scopes = [ "auth_keys" ];
        tags = [ "tag:ci-ha-deploy" ];
      };

      github_tailscale_plan = {
        description = "GitHub Actions Tailscale OpenTofu plan (${settings.tailscalePlanEnvironment})";
        issuer = githubOidcUrl;
        subject = githubSubject settings.tailscalePlanEnvironment;
        scopes = [
          "policy_file:read"
          "dns:read"
          "devices:core:read"
          "devices:posture_attributes:read"
          "feature_settings:read"
        ];
      };

      github_tailscale_apply = {
        description = "GitHub Actions Tailscale OpenTofu apply (${settings.tailscaleApplyEnvironment})";
        issuer = githubOidcUrl;
        subject = githubSubject settings.tailscaleApplyEnvironment;
        scopes = [
          "policy_file"
          "dns"
          "feature_settings"
          "devices:core:read"
          "devices:posture_attributes:read"
        ];
      };
    };
  };

  output = {
    tailscale_admin_users = {
      value = settings.adminUsers;
    };

    tailscale_deploy_targets = {
      value = deployTargets;
    };

    tailscale_magic_dns = {
      value = settings.magicDns;
    };

    tailscale_federated_identities_enabled = {
      value = settings.enableFederatedIdentities;
    };
  }
  // lib.optionalAttrs settings.enableFederatedIdentities {
    github_deploy_client_id = {
      value = lib.tf.ref "tailscale_federated_identity.github_deploy.id";
    };

    github_deploy_audience = {
      value = lib.tf.ref "tailscale_federated_identity.github_deploy.audience";
    };

    github_home_assistant_deploy_client_id = {
      value = lib.tf.ref "tailscale_federated_identity.github_home_assistant_deploy.id";
    };

    github_home_assistant_deploy_audience = {
      value = lib.tf.ref "tailscale_federated_identity.github_home_assistant_deploy.audience";
    };

    github_tailscale_plan_client_id = {
      value = lib.tf.ref "tailscale_federated_identity.github_tailscale_plan.id";
    };

    github_tailscale_plan_audience = {
      value = lib.tf.ref "tailscale_federated_identity.github_tailscale_plan.audience";
    };

    github_tailscale_apply_client_id = {
      value = lib.tf.ref "tailscale_federated_identity.github_tailscale_apply.id";
    };

    github_tailscale_apply_audience = {
      value = lib.tf.ref "tailscale_federated_identity.github_tailscale_apply.audience";
    };
  };
}
