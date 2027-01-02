args@{
  lib,
  stateSettings,
  ...
}:
let
  openbaoSettings = args.openbaoSettings or { };
  openbaoHosts = args.openbaoHosts or { };

  # Defaults match the repo's Tailscale WhoIs JWT issuer, OpenBao server on
  # teeny, and GitHub Actions environment names in flake.nix / deploy.yml.
  # Override any field via extraArgs.openbaoSettings in flake.nix.
  settings = {
    # Loopback JWKS endpoint exposed by ts-whois-jwt on teeny (no /token route
    # is served on loopback; only /.well-known/jwks.json,
    # /.well-known/openid-configuration, and /healthz).
    whoisJwtJwksUrl = "http://127.0.0.1:8205/.well-known/jwks.json";
    # Optional OIDC discovery URL. Only used when whoisJwtJwksUrl is set to
    # null; the Vault provider forbids setting both simultaneously.
    whoisJwtDiscoveryUrl = null;
    # Signing algorithms accepted from ts-whois-jwt. ts-whois-jwt signs ES256
    # (ECDSA P-256); OpenBao defaults to RS256 if unspecified.
    whoisJwtSupportedAlgs = [ "ES256" ];
    # Expected `iss` claim in JWTs minted by ts-whois-jwt. Set this to
    # "https://ts-whois-jwt.<tailnet>.ts.net" to match ts-whois-jwt's default
    # auto-derived tsnet issuer, or pass -issuer=http://127.0.0.1:8205 to
    # ts-whois-jwt.
    whoisJwtIssuer = "http://127.0.0.1:8205";
    # Optional default role for auth/jwt. Null fails closed unless a client
    # explicitly requests its role.
    whoisJwtDefaultRole = null;

    # Expected `aud` claim across Tailscale and GitHub Actions JWT roles.
    jwtAudience = "openbao";

    # Tailscale MagicDNS tailnet suffix (without leading or trailing dot).
    # Override via extraArgs.openbaoSettings.tailnetSuffix to the real tailnet
    # suffix before applying (e.g. "tail12345.ts.net").
    tailnetSuffix = "example.ts.net";
    # Optional extra hosts that do not enable my.openbao.agent in NixOS. Each
    # entry matches the shape emitted by flake.nix's auto-discovered
    # openbaoHosts: `{ tag = "tag:..."; sharedGroups = [ ... ]; }`.
    extraHosts = { };
    # Optional map of hostName -> Tailscale StableID (tailscale_node_id) to pin
    # host JWT roles against node renames/re-registrations.
    hostNodeIds = { };

    # Host running the OpenBao server (granted the snapshot-only JWT role for
    # automated Raft backups).
    openbaoServerHost = "teeny";

    # Optional Tailscale Identity Provider (tsidp) OIDC URL for human login.
    # When null, auth/oidc and var.tsidp_client_secret are omitted so the stack
    # can be applied before tsidp is configured.
    tsidpUrl = null;
    tsidpClientId = "openbao";
    tsidpUserClaim = "email";
    # Allowed email/subject values for the operator OIDC role. Must be non-empty
    # when tsidpUrl is set (enforced by assertion below, SEC-05).
    operatorUsers = [ ];
    # Optional HTTPS URL where OpenBao's UI is exposed over Tailscale (e.g.
    # "https://openbao.<tailnet>.ts.net") to allow UI OIDC callbacks alongside
    # the CLI localhost:8250 callback. Trailing slashes are stripped.
    openbaoUiUrl = null;

    # Audit log path (used only when enableApiAudit = true).
    # OpenBao 2.5/2.6 disables API-driven audit creation by default
    # (unsafe_allow_api_audit_creation = false), so configure `audit "file"`
    # declaratively in my.openbao.server's HCL config instead of via OpenTofu.
    auditLogPath = "/var/log/openbao/audit.log";
    enableApiAudit = false;

    # Store state in the shared S3 bucket at openbao/terraform.tfstate by
    # default. NONE of the CI roles (NixConfigTofu*, NixConfigAwsTofu*) have
    # access to this key, so this stack remains operator-applied. Set
    # useRemoteState = false only if you explicitly need local state.
    useRemoteState = true;
    stateKey = stateSettings.openbaoKey;

    # GitHub Actions environment names matching .github/workflows/*.yml.
    deployEnvironment = "production";

    # External repository (samjwillis97/home-assistant) Option B deploy role.
    homeAssistantRepo = "samjwillis97/home-assistant";
    homeAssistantRepoId = "957019664";
    homeAssistantDeployEnvironment = "production";
    homeAssistantSshUser = "root";
    homeAssistantSshSignerPath = "ssh-client-signer";
    homeAssistantSshRoleName = "homeassistant-deploy";

    # Dynamic AWS STS secrets engine (openbao-plugin-secrets-aws).
    # Requires the `aws` secret plugin to be registered on the OpenBao server
    # via my.openbao.server.plugins. Broker root credentials are configured
    # out-of-band via `bao write aws/config/root` and immediately rotated with
    # `bao write -f aws/config/rotate-root` so no AWS secret key ever lands in
    # OpenTofu state.
    enableAwsSecrets = false;
    awsMountPath = "aws";
    awsOperatorStateRoleArn = "arn:aws:iam::${stateSettings.accountId}:role/OpenBaoOperatorState";
    awsOperatorAdminRoleArn = "arn:aws:iam::${stateSettings.accountId}:role/OpenBaoOperatorAdmin";
    awsDefaultStsTtl = 900;
    awsMaxStsTtl = 3600;

    # OpenBao github secrets engine (vault-plugin-secrets-github) for
    # minting short-lived, lease-backed GitHub App installation tokens without
    # distributing the App private key to hosts or agents.
    githubApp = {
      enable = false;
      mountPath = "github";
      # Map of permissionSetName -> { installation_id / org_name, repositories?, repository_ids?, permissions? }.
      permissionSets = { };
    };

    # Dedicated tsnet node identities for AI agents. Empty by default so agents
    # never share a host's Tailscale WhoIs identity (SEC-01). The three agent
    # HCL policies remain declared below for dedicated agent identities or
    # wrapped tokens. Example entry once an agent runs its own tsnet node:
    #   amp-teeny = {
    #     nodeName = "amp-teeny.<tailnet>.ts.net";
    #     tag = "tag:agent-amp";
    #     # nodeId = "nXXXXXXXX"; # optional StableID pin
    #   };
    agentIdentities = { };
  }
  // openbaoSettings;

  tailnetSuffix = lib.removeSuffix "." settings.tailnetSuffix;

  # GitHub's OIDC subject embeds owner and repository IDs:
  # repo:<owner>@<ownerId>/<repoName>@<repoId>:environment:<name>.
  # Mirrors the verified format in terranix/aws-state.nix.
  githubOidcUrl = "https://token.actions.githubusercontent.com";
  repoName = lib.removePrefix "${stateSettings.githubOwner}/" stateSettings.githubRepo;
  homeAssistantRepoName = lib.removePrefix "${stateSettings.githubOwner}/" settings.homeAssistantRepo;
  githubSubject =
    env:
    "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${repoName}@${stateSettings.githubRepoId}:environment:${env}";
  homeAssistantGithubSubject =
    env:
    "repo:${stateSettings.githubOwner}@${stateSettings.githubOwnerId}/${homeAssistantRepoName}@${settings.homeAssistantRepoId}:environment:${env}";

  # KV v2 mount and clean path layout by host, shared group, agent, and CI
  # environment:
  #   kv/data/hosts/<host>/*
  #   kv/data/shared/<group>/*
  #   kv/data/agents/<agent>/*
  #   kv/data/ci/<environment>/*
  kvMount = "kv";

  allHosts = openbaoHosts // settings.extraHosts;
  hosts = lib.mapAttrs (_name: host: host.sharedGroups or [ ]) allHosts;
  hostGithubTokenPaths = lib.mapAttrs (_name: host: host.githubTokenPaths or [ ]) allHosts;
  hostTags = lib.mapAttrs (_name: host: host.tag or null) allHosts;
  hostUsers = lib.mapAttrs (_name: host: host.user or null) allHosts;

  githubAppSettings = {
    enable = false;
    mountPath = "github";
    permissionSets = { };
  }
  // (settings.githubApp or { });

  githubPermissionSetEndpoints = lib.optionalAttrs githubAppSettings.enable (
    lib.mapAttrs' (
      name: ps:
      lib.nameValuePair "github_permissionset_${lib.replaceStrings [ "-" ] [ "_" ] name}" {
        path = "${githubAppSettings.mountPath}/permissionset/${name}";
        ignore_absent_fields = true;
        data_json = builtins.toJSON ps;
        depends_on = [ "vault_mount.github" ];
      }
    ) githubAppSettings.permissionSets
  );

  agents = [
    "amp-teeny"
    "amp-personal-desktop"
    "opencode-personal-desktop"
  ];

  # TTLs (seconds)
  hostTokenTtl = 3600;
  hostTokenMaxTtl = 86400;
  agentTokenTtl = 900;
  agentTokenMaxTtl = 3600;
  ciPlanApplyTtl = 300;
  ciPlanApplyMaxTtl = 900;
  ciDeployTtl = 600;
  ciDeployMaxTtl = 1800;
  operatorTokenTtl = 3600;
  operatorTokenMaxTtl = 28800;

  spindleMount = "spindle";
  spindleHosts = [ "personal-desktop" ];

  mkHostPolicy =
    hostName: sharedGroups:
    lib.concatStringsSep "\n" (
      [
        ''
          path "${kvMount}/data/hosts/${hostName}/*" {
            capabilities = ["read"]
          }

          path "${kvMount}/metadata/hosts/${hostName}/*" {
            capabilities = ["list", "read"]
          }
        ''
      ]
      ++ map (group: ''
        path "${kvMount}/data/shared/${group}/*" {
          capabilities = ["read"]
        }

        path "${kvMount}/metadata/shared/${group}/*" {
          capabilities = ["list", "read"]
        }
      '') sharedGroups
      ++ map (tokenPath: ''
        path "${tokenPath}" {
          capabilities = ["read"]
        }
      '') (hostGithubTokenPaths.${hostName} or [ ])
      ++ lib.optional (builtins.elem hostName spindleHosts) ''
        # Self-hosted Tangled Spindle secrets backend (spindle/secrets/policy.hcl).
        path "${spindleMount}/*" {
          capabilities = ["create", "read", "update", "delete", "list"]
        }

        path "${spindleMount}/data/*" {
          capabilities = ["create", "read", "update", "delete"]
        }

        path "${spindleMount}/metadata/*" {
          capabilities = ["list", "read", "delete"]
        }

        path "sys/mounts" {
          capabilities = ["read"]
        }

        path "auth/token/lookup-self" {
          capabilities = ["read"]
        }
      ''
    );

  mkAgentPolicy = agentName: ''
    path "${kvMount}/data/agents/${agentName}/*" {
      capabilities = ["read"]
    }

    path "${kvMount}/metadata/agents/${agentName}/*" {
      capabilities = ["list", "read"]
    }
  '';

  mkCiPolicy = envName: ''
    path "${kvMount}/data/ci/${envName}/*" {
      capabilities = ["read"]
    }

    path "${kvMount}/metadata/ci/${envName}/*" {
      capabilities = ["list", "read"]
    }
  '';

  hostPolicies = lib.mapAttrs' (
    hostName: sharedGroups:
    lib.nameValuePair "host_${lib.replaceStrings [ "-" ] [ "_" ] hostName}" {
      name = "host-${hostName}";
      policy = mkHostPolicy hostName sharedGroups;
    }
  ) hosts;

  agentPolicies = lib.listToAttrs (
    map (
      agentName:
      lib.nameValuePair "agent_${lib.replaceStrings [ "-" ] [ "_" ] agentName}" {
        name = "agent-${agentName}";
        policy = mkAgentPolicy agentName;
      }
    ) agents
  );

  ciEnvironments = {
    ci = {
      roleName = "ci";
      policyName = "ci-build";
      ttl = ciPlanApplyTtl;
      maxTtl = ciPlanApplyMaxTtl;
      pinMainWorkflow = null;
    };
    cloudflare_plan = {
      roleName = stateSettings.planEnvironment;
      policyName = "ci-cloudflare-plan";
      ttl = ciPlanApplyTtl;
      maxTtl = ciPlanApplyMaxTtl;
      pinMainWorkflow = null;
    };
    cloudflare_apply = {
      roleName = stateSettings.applyEnvironment;
      policyName = "ci-cloudflare-apply";
      ttl = ciPlanApplyTtl;
      maxTtl = ciPlanApplyMaxTtl;
      pinMainWorkflow = ".github/workflows/tofu-apply.yml";
    };
    production = {
      roleName = settings.deployEnvironment;
      policyName = "ci-deploy";
      ttl = ciDeployTtl;
      maxTtl = ciDeployMaxTtl;
      pinMainWorkflow = ".github/workflows/deploy.yml";
    };
  };

  ciPolicies =
    lib.mapAttrs' (
      attrName: cfg:
      lib.nameValuePair "ci_${attrName}" {
        name = cfg.policyName;
        policy = mkCiPolicy cfg.roleName;
      }
    ) ciEnvironments
    // {
      ci_home_assistant = {
        name = "ci-home-assistant";
        policy = ''
          path "${kvMount}/data/hosts/homeassistant/*" {
            capabilities = ["read"]
          }

          path "${kvMount}/metadata/hosts/homeassistant/*" {
            capabilities = ["list", "read"]
          }

          path "${settings.homeAssistantSshSignerPath}/sign/${settings.homeAssistantSshRoleName}" {
            capabilities = ["create", "update"]
          }
        '';
      };
    };

  hostRoles = lib.mapAttrs' (
    hostName: _sharedGroups:
    let
      tag = hostTags.${hostName};
      user = hostUsers.${hostName};
    in
    assert lib.assertMsg (
      tag != null || user != null
    ) "OpenBao host ${hostName} must define at least one of tag or user for auth/jwt binding.";
    lib.nameValuePair "tailscale_host_${lib.replaceStrings [ "-" ] [ "_" ] hostName}" {
      backend = lib.tf.ref "vault_jwt_auth_backend.tailscale.path";
      role_name = hostName;
      role_type = "jwt";
      user_claim = "sub";
      bound_audiences = [ settings.jwtAudience ];
      bound_claims_type = "string";
      bound_claims = {
        tailscale_node_name = "${hostName}.${tailnetSuffix}";
      }
      // lib.optionalAttrs (tag != null) {
        tailscale_tags = tag;
      }
      // lib.optionalAttrs (user != null) {
        tailscale_user = user;
      }
      // lib.optionalAttrs (settings.hostNodeIds ? ${hostName}) {
        tailscale_node_id = settings.hostNodeIds.${hostName};
      };
      token_policies = [ "host-${hostName}" ];
      token_ttl = hostTokenTtl;
      token_max_ttl = hostTokenMaxTtl;
    }
  ) hosts;

  agentRoles = lib.mapAttrs' (
    agentName: identity:
    assert lib.assertMsg (builtins.elem agentName agents)
      "openbaoSettings.agentIdentities.${agentName} does not match a known agent (${lib.concatStringsSep ", " agents})";
    lib.nameValuePair "tailscale_agent_${lib.replaceStrings [ "-" ] [ "_" ] agentName}" {
      backend = lib.tf.ref "vault_jwt_auth_backend.tailscale.path";
      role_name = agentName;
      role_type = "jwt";
      user_claim = "sub";
      bound_audiences = [ settings.jwtAudience ];
      bound_claims_type = "string";
      bound_claims = {
        tailscale_node_name = identity.nodeName;
        tailscale_tags = identity.tag;
      }
      // lib.optionalAttrs (identity ? nodeId && identity.nodeId != null) {
        tailscale_node_id = identity.nodeId;
      };
      # Agents receive only their dedicated policy and never inherit host-*
      # policies.
      token_policies = [ "agent-${agentName}" ];
      token_ttl = agentTokenTtl;
      token_max_ttl = agentTokenMaxTtl;
    }
  ) settings.agentIdentities;

  githubRoles =
    lib.mapAttrs' (
      attrName: cfg:
      lib.nameValuePair "github_${attrName}" (
        {
          backend = lib.tf.ref "vault_jwt_auth_backend.github.path";
          role_name = cfg.roleName;
          role_type = "jwt";
          user_claim = "sub";
          bound_audiences = [ settings.jwtAudience ];
          bound_subject = githubSubject cfg.roleName;
          token_policies = [ cfg.policyName ];
          token_ttl = cfg.ttl;
          token_max_ttl = cfg.maxTtl;
          token_explicit_max_ttl = cfg.maxTtl;
        }
        // lib.optionalAttrs (cfg.pinMainWorkflow != null) {
          bound_claims_type = "string";
          bound_claims = {
            ref = "refs/heads/main";
            job_workflow_ref = "${stateSettings.githubRepo}/${cfg.pinMainWorkflow}@refs/heads/main";
          };
        }
      )
    ) ciEnvironments
    // {
      github_home_assistant = {
        backend = lib.tf.ref "vault_jwt_auth_backend.github.path";
        role_name = "home-assistant";
        role_type = "jwt";
        user_claim = "sub";
        bound_audiences = [ settings.jwtAudience ];
        bound_subject = homeAssistantGithubSubject settings.homeAssistantDeployEnvironment;
        bound_claims_type = "string";
        bound_claims = {
          ref = "refs/heads/main";
          job_workflow_ref = "${settings.homeAssistantRepo}/.github/workflows/deploy.yml@refs/heads/main";
        };
        token_policies = [ "ci-home-assistant" ];
        token_ttl = ciDeployTtl;
        token_max_ttl = ciDeployMaxTtl;
        token_explicit_max_ttl = ciDeployMaxTtl;
      };
    };
in
assert lib.assertMsg (
  settings.tsidpUrl == null || settings.operatorUsers != [ ]
) "openbaoSettings.operatorUsers must be non-empty when tsidpUrl is set";
{
  terraform = {
    required_providers.vault = {
      source = "hashicorp/vault";
      # 4.x is broadly verified against OpenBao 2.x API endpoints.
      version = "~> 4.6";
    };
  }
  // lib.optionalAttrs settings.useRemoteState {
    backend.s3 = {
      inherit (stateSettings) bucket region;
      key = settings.stateKey;
      encrypt = true;
      use_lockfile = true;
    };
  };

  # Connection target and credentials are supplied strictly at runtime via
  # VAULT_ADDR and VAULT_TOKEN (if using BAO_ADDR / BAO_TOKEN, export matching
  # VAULT_* variables in the shell or Terranix wrapper). Never hardcode them.
  provider.vault = { };

  variable = lib.optionalAttrs (settings.tsidpUrl != null) {
    tsidp_client_secret = {
      type = "string";
      sensitive = true;
      description = "OIDC client secret for tsidp (supply via TF_VAR_tsidp_client_secret).";
    };
  };

  resource = {
    vault_mount = {
      kv = {
        path = kvMount;
        type = "kv";
        description = "Key-value v2 secrets store scoped by host, shared group, agent, and CI environment";
        options = {
          version = "2";
        };
      };

      spindle = {
        path = spindleMount;
        type = "kv";
        description = "Key-value v2 store for self-hosted Tangled Spindle repository secrets";
        options = {
          version = "2";
        };
      };

      ssh_client_signer = {
        path = settings.homeAssistantSshSignerPath;
        type = "ssh";
        description = "SSH CA signing short-lived client certificates for HAOS deploys";
      };
    }
    // lib.optionalAttrs settings.enableAwsSecrets {
      aws = {
        path = settings.awsMountPath;
        type = "aws";
        description = "Dynamic AWS STS credentials brokered via openbao-plugin-secrets-aws";
        default_lease_ttl_seconds = settings.awsDefaultStsTtl;
        max_lease_ttl_seconds = settings.awsMaxStsTtl;
      };
    }
    // lib.optionalAttrs githubAppSettings.enable {
      github = {
        path = githubAppSettings.mountPath;
        type = "github";
        description = "GitHub App secrets engine minting short-lived, lease-backed installation tokens";
      };
    };

    vault_aws_secret_backend_role = lib.optionalAttrs settings.enableAwsSecrets {
      tofu_state = {
        backend = lib.tf.ref "vault_mount.aws.path";
        name = "tofu-state";
        credential_type = "assumed_role";
        role_arns = [ settings.awsOperatorStateRoleArn ];
        default_sts_ttl = settings.awsDefaultStsTtl;
        max_sts_ttl = settings.awsMaxStsTtl;
      };

      operator_admin = {
        backend = lib.tf.ref "vault_mount.aws.path";
        name = "operator-admin";
        credential_type = "assumed_role";
        role_arns = [ settings.awsOperatorAdminRoleArn ];
        default_sts_ttl = settings.awsDefaultStsTtl;
        max_sts_ttl = settings.awsMaxStsTtl;
      };
    };
  }
  // lib.optionalAttrs (githubPermissionSetEndpoints != { }) {
    vault_generic_endpoint = githubPermissionSetEndpoints;
  }
  // {

    vault_ssh_secret_backend_ca.homeassistant = {
      backend = lib.tf.ref "vault_mount.ssh_client_signer.path";
      generate_signing_key = true;
      key_type = "ed25519";
    };

    vault_ssh_secret_backend_role.homeassistant_deploy = {
      name = settings.homeAssistantSshRoleName;
      backend = lib.tf.ref "vault_mount.ssh_client_signer.path";
      key_type = "ca";
      allow_user_certificates = true;
      allow_host_certificates = false;
      allowed_users = settings.homeAssistantSshUser;
      default_user = settings.homeAssistantSshUser;
      ttl = "5m";
      max_ttl = "10m";
      allowed_extensions = "";
      default_extensions = { };
    };

    vault_jwt_auth_backend = {
      # JWT auth backend trusting the local ts-whois-jwt issuer on teeny.
      tailscale = {
        path = "jwt";
        type = "jwt";
        description = "Tailscale WhoIs JWT authentication for nix-config hosts and agents";
        bound_issuer = settings.whoisJwtIssuer;
        jwt_supported_algs = settings.whoisJwtSupportedAlgs;
      }
      // (
        if settings.whoisJwtJwksUrl != null then
          { jwks_url = settings.whoisJwtJwksUrl; }
        else
          { oidc_discovery_url = settings.whoisJwtDiscoveryUrl; }
      )
      // lib.optionalAttrs (settings.whoisJwtDefaultRole != null) {
        default_role = settings.whoisJwtDefaultRole;
      };

      # JWT auth backend trusting GitHub Actions OIDC tokens.
      github = {
        path = "jwt-github";
        type = "jwt";
        description = "GitHub Actions OIDC authentication pinned to repository and environment IDs";
        oidc_discovery_url = githubOidcUrl;
        bound_issuer = githubOidcUrl;
      };
    }
    // lib.optionalAttrs (settings.tsidpUrl != null) {
      tsidp = {
        path = "oidc";
        type = "oidc";
        description = "Tailscale tsidp OIDC login for human operators";
        oidc_discovery_url = settings.tsidpUrl;
        oidc_client_id = settings.tsidpClientId;
        oidc_client_secret = lib.tf.ref "var.tsidp_client_secret";
        default_role = "operator";
      };
    };

    vault_policy =
      hostPolicies
      // agentPolicies
      // ciPolicies
      // {
        openbao_snapshot = {
          name = "openbao-snapshot";
          policy = ''
            # Strictly read-only Raft snapshot export for automated backups; zero KV access.
            path "sys/storage/raft/snapshot" {
              capabilities = ["read"]
            }
          '';
        };

        operator_admin = {
          name = "operator-admin";
          policy = ''
            # Day-to-day human operator administration without carrying a root token.
            path "${kvMount}/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }

            path "${settings.homeAssistantSshSignerPath}/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }

            path "${spindleMount}/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }
            ${lib.optionalString settings.enableAwsSecrets ''

              path "${settings.awsMountPath}/*" {
                capabilities = ["create", "read", "update", "delete", "list"]
              }
            ''}
            ${lib.optionalString githubAppSettings.enable ''

              path "${githubAppSettings.mountPath}/*" {
                capabilities = ["create", "read", "update", "delete", "list"]
              }
            ''}

            path "sys/policies/acl/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }

            path "sys/auth" {
              capabilities = ["read"]
            }

            path "sys/auth/*" {
              capabilities = ["create", "read", "update", "delete", "list", "sudo"]
            }

            path "auth/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }

            path "sys/mounts" {
              capabilities = ["read"]
            }

            path "sys/mounts/*" {
              capabilities = ["create", "read", "update", "delete", "list"]
            }

            path "sys/plugins/catalog" {
              capabilities = ["read", "list"]
            }

            path "sys/plugins/catalog/*" {
              capabilities = ["read", "list", "sudo"]
            }

            path "sys/plugins/reload/backend" {
              capabilities = ["update", "sudo"]
            }

            path "sys/audit" {
              capabilities = ["read"]
            }

            path "sys/health" {
              capabilities = ["read"]
            }

            path "sys/seal-status" {
              capabilities = ["read"]
            }
          '';
        };
      };

    vault_jwt_auth_backend_role =
      hostRoles
      // agentRoles
      // githubRoles
      // lib.optionalAttrs (hosts ? ${settings.openbaoServerHost}) {
        tailscale_openbao_snapshot = {
          backend = lib.tf.ref "vault_jwt_auth_backend.tailscale.path";
          role_name = "openbao-snapshot";
          role_type = "jwt";
          user_claim = "sub";
          bound_audiences = [ settings.jwtAudience ];
          bound_claims_type = "string";
          bound_claims = {
            tailscale_node_name = "${settings.openbaoServerHost}.${tailnetSuffix}";
            tailscale_tags = hostTags.${settings.openbaoServerHost};
          }
          // lib.optionalAttrs (settings.hostNodeIds ? ${settings.openbaoServerHost}) {
            tailscale_node_id = settings.hostNodeIds.${settings.openbaoServerHost};
          };
          token_policies = [ "openbao-snapshot" ];
          token_ttl = 300;
          token_max_ttl = 600;
          token_explicit_max_ttl = 600;
        };
      }
      // lib.optionalAttrs (settings.tsidpUrl != null) {
        tsidp_operator = {
          backend = lib.tf.ref "vault_jwt_auth_backend.tsidp.path";
          role_name = "operator";
          role_type = "oidc";
          user_claim = settings.tsidpUserClaim;
          oidc_scopes = [
            "openid"
            "profile"
            "email"
          ];
          allowed_redirect_uris = [
            "http://localhost:8250/oidc/callback"
          ]
          ++ lib.optional (
            settings.openbaoUiUrl != null
          ) "${lib.removeSuffix "/" settings.openbaoUiUrl}/ui/vault/auth/oidc/oidc/callback";
          token_policies = [ "operator-admin" ];
          token_ttl = operatorTokenTtl;
          token_max_ttl = operatorTokenMaxTtl;
          bound_claims_type = "string";
          bound_claims = {
            "${settings.tsidpUserClaim}" = lib.concatStringsSep "," settings.operatorUsers;
          };
        };
      };
  }
  // lib.optionalAttrs settings.enableApiAudit {
    vault_audit.file = {
      type = "file";
      description = "File audit device (requires unsafe_allow_api_audit_creation = true on OpenBao 2.5+)";
      options = {
        file_path = settings.auditLogPath;
      };
    };
  };

  output = {
    kv_mount_path = {
      value = lib.tf.ref "vault_mount.kv.path";
    };

    tailscale_jwt_path = {
      value = lib.tf.ref "vault_jwt_auth_backend.tailscale.path";
    };

    github_jwt_path = {
      value = lib.tf.ref "vault_jwt_auth_backend.github.path";
    };

    host_roles = {
      value = builtins.attrNames hosts;
    };

    agent_roles = {
      value = builtins.attrNames settings.agentIdentities;
    };

    ci_roles = {
      value = lib.mapAttrsToList (_name: cfg: cfg.roleName) ciEnvironments ++ [ "home-assistant" ];
    };

    tsidp_enabled = {
      value = settings.tsidpUrl != null;
    };

    remote_state_enabled = {
      value = settings.useRemoteState;
    };

    homeassistant_ssh_ca_public_key = {
      value = lib.tf.ref "vault_ssh_secret_backend_ca.homeassistant.public_key";
    };

    aws_secrets_enabled = {
      value = settings.enableAwsSecrets;
    };
  }
  // lib.optionalAttrs settings.enableAwsSecrets {
    aws_mount_path = {
      value = lib.tf.ref "vault_mount.aws.path";
    };
  };
}
