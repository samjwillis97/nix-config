{
  description = "My main nix config";

  inputs = {
    systems.url = "github:nix-systems/default";

    nixpkgs.url = "github:NixOS/nixpkgs/nixos-26.05";
    unstable.url = "github:NixOS/nixpkgs/nixos-unstable";

    flake-parts.url = "github:hercules-ci/flake-parts";
    flake-parts.inputs.nixpkgs-lib.follows = "nixpkgs";

    home-manager.url = "github:nix-community/home-manager/release-26.05";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";
    home-manager-source = {
      url = "github:nix-community/home-manager/master";
      flake = false;
    };

    noctalia = {
      url = "github:noctalia-dev/noctalia";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    noctalia-greeter = {
      url = "github:noctalia-dev/noctalia-greeter";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    nur = {
      url = "github:nix-community/NUR";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
      };
    };

    # Authenticated nix github interactions
    nix-auth = {
      url = "github:numtide/nix-auth";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
        treefmt-nix.follows = "treefmt-nix";
      };
    };

    # WSL
    nixos-wsl = {
      url = "github:nix-community/NixOS-WSL/main";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Darwin
    nix-darwin.url = "github:nix-darwin/nix-darwin/nix-darwin-26.05";
    nix-darwin.inputs.nixpkgs.follows = "nixpkgs";

    brew-api = {
      url = "github:BatteredBunny/brew-api";
      flake = false;
    };

    brew-nix = {
      url = "github:BatteredBunny/brew-nix";
      inputs = {
        brew-api.follows = "brew-api";
        nix-darwin.follows = "nix-darwin";
        nixpkgs.follows = "nixpkgs";
      };
    };

    # MICROVM
    microvm = {
      url = "github:microvm-nix/microvm.nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # PRE-COMMIT HOOKS
    git-hooks.url = "github:cachix/git-hooks.nix";
    git-hooks.inputs.nixpkgs.follows = "unstable";

    # REMOTE DEPLOYMENT
    deploy-rs.url = "github:serokell/deploy-rs";
    deploy-rs.inputs.nixpkgs.follows = "nixpkgs";

    # TERRAFORM
    terranix = {
      url = "github:terranix/terranix";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
        systems.follows = "systems";
      };
    };

    # GITHUB ACTIONS
    nix-github-actions.url = "github:nix-community/nix-github-actions";
    nix-github-actions.inputs.nixpkgs.follows = "nixpkgs";

    # THEMEING
    stylix = {
      url = "github:nix-community/stylix/release-26.05";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
        base16.follows = "base16";
        nur.follows = "nur";
        systems.follows = "systems";
      };
    };

    base16.url = "github:SenchoPens/base16.nix";

    tt-schemes.url = "github:tinted-theming/schemes";
    tt-schemes.flake = false;

    # Dev Tools
    direnv-instant = {
      url = "github:Mic92/direnv-instant";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        flake-parts.follows = "flake-parts";
      };
    };

    llm-agents = {
      url = "github:numtide/llm-agents.nix";
      inputs = {
        flake-parts.follows = "flake-parts";
        treefmt-nix.follows = "treefmt-nix";
        systems.follows = "systems";
      };
    };

    anubis-fetch = {
      url = "github:fzakaria/anubis-fetch";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        treefmt-nix.follows = "treefmt-nix";
      };
    };

    nixvim = {
      url = "github:nix-community/nixvim";
      inputs = {
        nixpkgs.follows = "unstable";
        flake-parts.follows = "flake-parts";
        systems.follows = "systems";
      };
    };

    # Code formatter
    treefmt-nix = {
      url = "github:numtide/treefmt-nix";
      inputs = {
        nixpkgs.follows = "nixpkgs";
      };
    };

    # Media Server
    nixflix = {
      url = "github:kiriwalawren/nixflix";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        treefmt-nix.follows = "treefmt-nix";
      };
    };

    # Build Python projects from their uv.lock
    pyproject-nix = {
      url = "github:pyproject-nix/pyproject.nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    uv2nix = {
      url = "github:pyproject-nix/uv2nix";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        pyproject-nix.follows = "pyproject-nix";
      };
    };
    pyproject-build-systems = {
      url = "github:pyproject-nix/build-system-pkgs";
      inputs = {
        nixpkgs.follows = "nixpkgs";
        pyproject-nix.follows = "pyproject-nix";
        uv2nix.follows = "uv2nix";
      };
    };

    # Apple Music player
    sidra = {
      url = "github:wimpysworld/sidra";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Tangled (Spindle CI runner)
    tangled.url = "git+https://tangled.org/@tangled.org/core?shallow=1";
  };

  outputs =
    inputs@{ self, flake-parts, ... }:
    flake-parts.lib.mkFlake { inherit inputs; } {
      imports = [
        inputs.home-manager.flakeModules.home-manager
        inputs.git-hooks.flakeModule
        inputs.terranix.flakeModule
        inputs.treefmt-nix.flakeModule
        ./flake-module.nix
      ];

      # Supported OS'
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      perSystem =
        {
          config,
          pkgs,
          ...
        }:
        let
          nvimPkgsFor =
            system:
            import inputs.unstable {
              inherit system;
              config.allowUnfree = true;
              overlays = [
                (_final: prev: {
                  pythonPackagesExtensions = prev.pythonPackagesExtensions ++ [
                    (_pyFinal: pyPrev: {
                      # Upstream's ~8 min integration suite (lldb/gdb attach, local
                      # networking) is environment-sensitive and fails in the Darwin
                      # build sandbox (test_lldb_command). It is only a nvim-dap-python
                      # dependency here; pythonImportsCheck still runs.
                      debugpy = pyPrev.debugpy.overridePythonAttrs { doCheck = false; };
                    })
                  ];
                })
              ];
            };
          nvimPkgs = nvimPkgsFor pkgs.stdenv.hostPlatform.system;
          # The browser demo's guest is aarch64 whatever the build host is. On
          # an x86_64 host its paths are substituted (or built by the arm CI
          # job), never built here. An aarch64 host reuses its own instance, so
          # the image's nvim is the same store path as packages.neovim-demo.
          guestSystem = "aarch64-linux";
          nvimGuestPkgs =
            if pkgs.stdenv.hostPlatform.system == guestSystem then nvimPkgs else nvimPkgsFor guestSystem;
          # The demo's root image: the guest closure of the given nvim in an
          # erofs image (see packages/neovim/web-demo/nix/rootfs.nix). nixd is
          # linked onto /usr/bin in both variants so the harnesses find it.
          mkNvimWebDemoRootfs =
            args:
            pkgs.callPackage ./packages/neovim/web-demo/nix/rootfs.nix (
              {
                guestPkgs = nvimGuestPkgs;
              }
              // args
            );
          # The Supernote plugin's native Android module needs platform 35,
          # build-tools 35.0.0 and React Native 0.79's NDK. Use a composed SDK
          # instead of the all-in-one androidsdk package, which pulls every
          # platform and system image.
          supernoteAndroidPkgs = import inputs.nixpkgs {
            system = pkgs.stdenv.hostPlatform.system;
            config = {
              allowUnfree = true;
              android_sdk.accept_license = true;
            };
          };
          supernoteAndroid = supernoteAndroidPkgs.androidenv.composeAndroidPackages {
            platformVersions = [ "35" ];
            buildToolsVersions = [ "35.0.0" ];
            includeNDK = true;
            ndkVersion = "27.1.12297006";
            includeEmulator = false;
            includeSystemImages = false;
            includeCmake = false;
          };

          # Remote state settings shared by all Terranix stacks: the aws-state
          # stack that creates the state bucket and IAM roles, plus cloudflare,
          # aws-openbao-kms, openbao, and tailscale. Every Terranix
          # configuration receives this attrset as the extraArgs argument
          # `stateSettings`.
          stateSettings =
            let
              # The bucket name is derived so the account id cannot drift from it.
              awsAccount = "010526262146";
            in
            {
              accountId = awsAccount;
              region = "ap-southeast-2";
              bucket = "${awsAccount}-nix-config-tofu-state";
              awsStateKey = "aws-state/terraform.tfstate";
              cloudflareKey = "cloudflare/terraform.tfstate";
              openbaoKmsKey = "openbao-kms/terraform.tfstate";
              openbaoKey = "openbao/terraform.tfstate";
              waybookKey = "waybook/terraform.tfstate";
              waybookLocationKey = "waybook-location/terraform.tfstate";
              tailscaleKey = "tailscale/terraform.tfstate";
              githubRepo = "samjwillis97/nix-config";

              # Self-hosted Tangled Spindle OIDC issuer on personal-desktop.
              spindleOidcUrl = "https://spindle.williscloud.org";
              # Waybook's private Tangled repository DID (swillis.tngl.sh/waybook).
              waybookRepoDid = "did:plc:n3don3neqswtqbqasika6ppn";

              # GitHub's OIDC subject embeds these two IDs since 2026, so the
              # AWS trust policies need them to match a token exactly.
              githubOwner = "samjwillis97";
              githubOwnerId = "37866085";
              githubRepoId = "1340405325";
              planEnvironment = "cloudflare-plan";
              applyEnvironment = "cloudflare-apply";
              awsPlanEnvironment = "aws-plan";
              awsApplyEnvironment = "aws-apply";
              tailscalePlanEnvironment = "tailscale-plan";
              tailscaleApplyEnvironment = "tailscale-apply";
            };

          # Shared Terranix wrapper snippet: when no ambient AWS credentials,
          # profile, or CI OIDC token file are present, mint short-lived AWS
          # STS credentials from OpenBao's `aws/sts/<stsRole>` endpoint (reusing
          # an active bao token or prompting for interactive tsidp OIDC login).
          mkOpenbaoAwsPrefix = stsRole: ''
            if [[ -z "''${AWS_ACCESS_KEY_ID:-}" && -z "''${AWS_WEB_IDENTITY_TOKEN_FILE:-}" && -z "''${AWS_PROFILE:-}" && -z "''${AWS_CONTAINER_CREDENTIALS_RELATIVE_URI:-}" ]]; then
              _bao_bin=${pkgs.lib.escapeShellArg (pkgs.lib.getExe pkgs.openbao)}
              _jq_bin=${pkgs.lib.escapeShellArg (pkgs.lib.getExe pkgs.jq)}
              _bao_addr="''${BAO_ADDR:-''${VAULT_ADDR:-https://teeny.tailfba7c.ts.net}}"
              _bao_token="''${BAO_TOKEN:-''${VAULT_TOKEN:-}}"

              if [[ -z "$_bao_token" ]]; then
                if BAO_ADDR="$_bao_addr" "$_bao_bin" token lookup >/dev/null 2>&1; then
                  _bao_token="$(BAO_ADDR="$_bao_addr" "$_bao_bin" print token)"
                elif [[ -t 0 ]]; then
                  echo "No active OpenBao token found for $_bao_addr; starting OIDC login..." >&2
                  BAO_ADDR="$_bao_addr" "$_bao_bin" login -method=oidc role=operator
                  _bao_token="$(BAO_ADDR="$_bao_addr" "$_bao_bin" print token)"
                fi
              fi

              if [[ -n "$_bao_token" ]]; then
                if _aws_json="$(BAO_ADDR="$_bao_addr" BAO_TOKEN="$_bao_token" "$_bao_bin" read -format=json ${pkgs.lib.escapeShellArg "aws/sts/${stsRole}"} 2>/dev/null)"; then
                  AWS_ACCESS_KEY_ID="$(printf '%s\n' "$_aws_json" | "$_jq_bin" -er '.data.access_key')"
                  AWS_SECRET_ACCESS_KEY="$(printf '%s\n' "$_aws_json" | "$_jq_bin" -er '.data.secret_key')"
                  AWS_SESSION_TOKEN="$(printf '%s\n' "$_aws_json" | "$_jq_bin" -er '.data.security_token')"
                  export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_SESSION_TOKEN
                  export AWS_REGION="''${AWS_REGION:-${stateSettings.region}}"
                else
                  echo "warning: could not read OpenBao aws/sts/${stsRole}; falling back to ambient AWS credentials." >&2
                fi
                unset _aws_json
              fi
              unset _bao_bin _jq_bin _bao_addr _bao_token
            fi
          '';
        in
        {
          packages = {
            f = pkgs.callPackage ./packages/f { };
            supernote-bridge = pkgs.callPackage ./packages/supernote-bridge { };
            ts-whois-jwt = pkgs.callPackage ./packages/ts-whois-jwt { };
            httpcraft = pkgs.callPackage ./packages/httpcraft { };
            mcp-victorialogs = pkgs.callPackage ./packages/mcp-victorialogs { };
            run-planner = pkgs.callPackage ./packages/run-planner {
              design-system = config.packages.design-system;
            };
            design-system = pkgs.callPackage ./packages/design-system { };
            supernote-epub-css = pkgs.callPackage ./packages/supernote-epub-css { };
            teeny-probe = pkgs.callPackage ./packages/teeny-probe { };
            triage-dispatcher = pkgs.callPackage ./packages/triage-dispatcher { };
            triage-state = pkgs.callPackage ./packages/triage-state { };
            unreal-agent = pkgs.callPackage ./packages/unreal-agent { };
            neovim = self.lib.mkNeovim {
              pkgs = nvimPkgs;
            };
            neovim-full = self.lib.mkNeovim {
              pkgs = nvimPkgs;
              modules = [ ./packages/neovim/profiles/full.nix ];
            };
            # Nix-only profile for the browser demo; see profiles/demo.nix.
            neovim-demo = self.lib.mkNeovim {
              pkgs = nvimPkgs;
              modules = [ ./packages/neovim/profiles/demo.nix ];
            };
          }
          // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
            decypharr = pkgs.callPackage ./packages/decypharr { };
            vault-plugin-secrets-github = pkgs.callPackage ./packages/vault-plugin-secrets-github { };
            # Browser demo root image with this repository's demo profile.
            # Needs the aarch64 neovim-demo closure, so an x86_64 host can
            # only build it once CI has pushed that closure to the cache.
            nvim-web-demo-rootfs = mkNvimWebDemoRootfs {
              nvim = self.lib.mkNeovim {
                pkgs = nvimGuestPkgs;
                modules = [ ./packages/neovim/profiles/demo.nix ];
              };
              additionalGuestPackages = [ nvimGuestPkgs.nixd ];
            };
            # Reference image with stock nvim: fully substitutable, so it
            # builds on any Linux host for local testing.
            nvim-web-demo-rootfs-stock = mkNvimWebDemoRootfs {
              name = "nvim-web-demo-rootfs-stock";
              nvim = nvimGuestPkgs.neovim-unwrapped;
              additionalGuestPackages = [
                nvimGuestPkgs.nixd
                nvimGuestPkgs.vimPlugins.nvim-treesitter.builtGrammars.nix
              ];
            };
            # The repository image: this repository with its full git history.
            # A flake source has no .git, so scripts/repo-history.sh extracts
            # the history from a checkout and names it in this variable, which
            # needs --impure. Pure evaluation sees an empty string and gets a
            # derivation that fails to build.
            nvim-web-demo-repo-image = pkgs.callPackage ./packages/neovim/web-demo/nix/repo.nix (
              let
                historyPath = builtins.getEnv "NVIM_WEB_DEMO_REPO_HISTORY";
              in
              pkgs.lib.optionalAttrs (historyPath != "") {
                history = builtins.path {
                  path = /. + historyPath;
                  name = "nvim-web-demo-repo-history";
                };
              }
            );
            # The static site with the real root image and the repository
            # image.
            nvim-web-demo-site = pkgs.callPackage ./packages/neovim/web-demo/nix/site.nix {
              design-system = config.packages.design-system;
              rootfs = "${config.packages.nvim-web-demo-rootfs}/nvim.erofs";
              repoImage = "${config.packages.nvim-web-demo-repo-image}/repo.erofs";
            };
            supernote-plugin = pkgs.callPackage ./packages/supernote-plugin {
              nodejs = supernoteAndroidPkgs.nodejs_22;
              jdk = supernoteAndroidPkgs.jdk21;
              gradle = supernoteAndroidPkgs.gradle_8;
              androidSdk = supernoteAndroid.androidsdk;
            };
            supernote-opc-image = pkgs.callPackage ./packages/supernote-opc-image {
              inherit (inputs) pyproject-build-systems pyproject-nix uv2nix;
            };
          };

          checks = {
            supernote-bridge = config.packages.supernote-bridge;
            ts-whois-jwt = config.packages.ts-whois-jwt;
            httpcraft = config.packages.httpcraft.tests.smoke;
            triage-dispatcher = config.packages.triage-dispatcher.tests;
            triage-state = config.packages.triage-state.tests;
            supernote-epub-css = config.packages.supernote-epub-css.tests;
            run-planner-lint = config.packages.run-planner.tests.lint;
            run-planner-unit = config.packages.run-planner.tests.unit;
            design-system = config.packages.design-system;
            jellyfin-playing = import ./.github/scripts/tests.nix { inherit pkgs; };
          }
          // pkgs.lib.optionalAttrs (pkgs.stdenv.hostPlatform.system == "x86_64-linux") {
            vault-plugin-secrets-github = config.packages.vault-plugin-secrets-github;
            amp-runner = import ./nixos-modules/amp/tests.nix { inherit pkgs; };
            media-backup = import ./nixos-modules/media-backup/tests.nix { inherit pkgs; };
            observability = import ./nixos-modules/observability/tests.nix { inherit pkgs; };
            openbao = import ./nixos-modules/openbao/tests.nix {
              inherit pkgs;
              openbaoPlugins =
                inputs.unstable.legacyPackages.${pkgs.stdenv.hostPlatform.system}.openbaoPlugins
                // {
                  secrets-github = config.packages.vault-plugin-secrets-github;
                };
            };
            tangled-spindle = import ./nixos-modules/tangled-spindle/tests.nix {
              inherit inputs pkgs;
            };
            supernote-bridge-webhook = import ./nixos-modules/supernote-bridge/tests.nix { inherit pkgs; };
            supernote-bridge-opc = import ./nixos-modules/supernote-bridge/tests-opc.nix {
              inherit pkgs;
              opcImage = config.packages.supernote-opc-image;
            };
            supernote-bridge-caldav = import ./nixos-modules/supernote-bridge/tests-caldav.nix {
              inherit pkgs;
            };
            supernote-bridge-e2e = import ./nixos-modules/supernote-bridge/tests-e2e.nix {
              inherit pkgs;
              opcImage = config.packages.supernote-opc-image;
            };
            opencode-server = import ./nixos-modules/opencode/tests.nix { inherit pkgs; };
          };

          # deploy-rs' own package is built from source against our nixpkgs pin
          # and is not on any binary cache. Nixpkgs packages the same release
          # and cache.nixos.org substitutes it, so run that binary instead.
          apps.deploy = {
            type = "app";
            program = "${pkgs.deploy-rs}/bin/deploy";
          };

          terranix.terranixConfigurations = {
            cloudflare = {
              modules = [
                ./terranix/cloudflare.nix
              ];

              extraArgs = {
                inherit stateSettings;
                inherit (self) cloudflareHosts;
                # The demo's site only exists on Linux, and the tofu jobs build it on
                # aarch64-linux runners; name that system so other systems still evaluate.
                nvimWebDemoSite = self.packages.aarch64-linux.nvim-web-demo-site;
                runPlannerSite = config.packages.run-planner;
                cloudflareSettings = {
                  accountId = "75eabfce45add00e729e977b056ea024";
                  zoneId = "4a5b0bb6db200785f5dfe66b28f971e0";
                  zoneName = "williscloud.org";
                };
              };

              workdir = ".terranix/cloudflare";

              terraformWrapper = {
                package = pkgs.opentofu;

                extraRuntimeInputs = [
                  pkgs.openbao
                ];

                # CI exports AWS OIDC + CLOUDFLARE_API_TOKEN directly. Locally,
                # mint short-lived AWS S3-state STS credentials and fetch
                # CLOUDFLARE_API_TOKEN from OpenBao.
                prefixText = ''
                  ${mkOpenbaoAwsPrefix "tofu-state"}
                  if [[ -z "''${CLOUDFLARE_API_TOKEN:-}" ]]; then
                    _bao_addr="''${BAO_ADDR:-''${VAULT_ADDR:-https://teeny.tailfba7c.ts.net}}"
                    if [[ -n "''${BAO_TOKEN:-}" || -n "''${VAULT_TOKEN:-}" ]] || BAO_ADDR="$_bao_addr" bao token lookup >/dev/null 2>&1; then
                      CLOUDFLARE_API_TOKEN="$(
                        export BAO_ADDR="$_bao_addr"
                        bao kv get -field=api-token kv/ci/cloudflare-plan/cloudflare
                      )"
                      export CLOUDFLARE_API_TOKEN
                    else
                      echo "error: set CLOUDFLARE_API_TOKEN or log into OpenBao (BAO_ADDR/BAO_TOKEN) to fetch kv/ci/cloudflare-plan/cloudflare." >&2
                      exit 1
                    fi
                    unset _bao_addr
                  fi
                '';
              };
            };

            # The aws-state stack creates the S3 state bucket and the GitHub OIDC
            # roles that CI assumes. It is applied by an operator with AWS admin
            # credentials and stores its own state at
            # aws-state/terraform.tfstate in that bucket (no CI role has access
            # to it).
            aws-state = {
              modules = [
                ./terranix/aws-state.nix
              ];

              extraArgs = {
                inherit stateSettings;
              };

              workdir = ".terranix/aws-state";

              terraformWrapper = {
                package = pkgs.opentofu;
                prefixText = mkOpenbaoAwsPrefix "operator-admin";
              };
            };

            # Dedicated AWS KMS auto-unseal key and least-privilege IAM user for
            # OpenBao on teeny. State lives in the shared S3 bucket; plan/apply
            # run via GitHub Actions (aws-plan / aws-apply) after aws-state
            # provisions the OIDC roles.
            aws-openbao-kms = {
              modules = [
                ./terranix/aws-openbao-kms.nix
              ];

              extraArgs = {
                inherit stateSettings;
              };

              workdir = ".terranix/aws-openbao-kms";

              terraformWrapper = {
                package = pkgs.opentofu;
                prefixText = mkOpenbaoAwsPrefix "operator-admin";
              };
            };

            # Declarative OpenBao mounts, JWT/OIDC auth backends, roles, and
            # policies scoped by host, shared group, agent, and CI environment.
            # State lives at openbao/terraform.tfstate in the shared S3 bucket
            # by default (no CI role has access to it).
            openbao = {
              modules = [
                ./terranix/openbao.nix
              ];

              extraArgs = {
                inherit stateSettings;
                inherit (self) openbaoHosts;
                openbaoSettings = {
                  tailnetSuffix = "tailfba7c.ts.net";
                  whoisJwtIssuer = "https://ts-whois-jwt.tailfba7c.ts.net";
                  openbaoUiUrl = "https://teeny.tailfba7c.ts.net";
                  # tsidp's realishEmail() appends the tsidp hostname to @github/@passkey logins.
                  operatorUsers = [ "samjwillis97@github.idp.tailfba7c.ts.net" ];
                  tsidpUrl = "https://idp.tailfba7c.ts.net";
                  tsidpClientId = "78ef12841547f3d29d01cddf10ad068a";
                  enableAwsSecrets = true;
                  githubApp = {
                    enable = true;
                  };
                  # Pin host and snapshot JWT roles to immutable Tailscale StableIDs (SEC-02).
                  hostNodeIds = {
                    teeny = "n21Mx8qdW311CNTRL";
                    personal-desktop = "nVy3Mt3CNTRL";
                    staging-vm = "nb2s8QkaoM11CNTRL";
                  };
                };
              };

              workdir = ".terranix/openbao";

              terraformWrapper = {
                package = pkgs.opentofu;

                # 1-command local operator workflow:
                # 1. Default BAO_ADDR/VAULT_ADDR to teeny's Tailscale URL.
                # 2. Reuse BAO_TOKEN / cached bao token, or launch interactive
                #    OIDC login via tsidp when running in a terminal.
                # 3. Auto-fetch TF_VAR_tsidp_client_secret from
                #    kv/operators/tsidp so operators never paste it manually.
                prefixText = ''
                  bao_bin=${pkgs.lib.escapeShellArg (pkgs.lib.getExe pkgs.openbao)}

                  export BAO_ADDR="''${BAO_ADDR:-https://teeny.tailfba7c.ts.net}"
                  export VAULT_ADDR="''${VAULT_ADDR:-$BAO_ADDR}"

                  if [[ -z "''${VAULT_TOKEN:-}" ]]; then
                    if [[ -n "''${BAO_TOKEN:-}" ]]; then
                      export VAULT_TOKEN="$BAO_TOKEN"
                    elif BAO_ADDR="$VAULT_ADDR" "$bao_bin" token lookup >/dev/null 2>&1; then
                      VAULT_TOKEN="$(BAO_ADDR="$VAULT_ADDR" "$bao_bin" print token)"
                      export VAULT_TOKEN
                    elif [[ -t 0 ]]; then
                      echo "No active OpenBao token found for $VAULT_ADDR; starting OIDC login..." >&2
                      BAO_ADDR="$VAULT_ADDR" "$bao_bin" login -method=oidc role=operator
                      VAULT_TOKEN="$(BAO_ADDR="$VAULT_ADDR" "$bao_bin" print token)"
                      export VAULT_TOKEN
                    fi
                  fi

                  if [[ -z "''${TF_VAR_tsidp_client_secret:-}" && -n "''${VAULT_TOKEN:-}" ]]; then
                    tsidp_client_secret="$(
                      BAO_ADDR="$VAULT_ADDR" BAO_TOKEN="$VAULT_TOKEN" \
                        "$bao_bin" kv get -field=client-secret kv/operators/tsidp 2>/dev/null || true
                    )"
                    if [[ -n "$tsidp_client_secret" ]]; then
                      export TF_VAR_tsidp_client_secret="$tsidp_client_secret"
                    else
                      echo "Hint: TF_VAR_tsidp_client_secret is unset and kv/operators/tsidp (client-secret) could not be read." >&2
                      echo "      Seed it once with: bao kv put kv/operators/tsidp client-secret=@<file>" >&2
                    fi
                    unset tsidp_client_secret
                  fi

                  ${mkOpenbaoAwsPrefix "tofu-state"}
                '';
              };
            };

            # Declarative Tailscale ACL policy (modern grants, ssh, tests),
            # MagicDNS preference, tailnet settings, and opt-in GitHub OIDC
            # federated identities. Credentials come strictly from ambient
            # TAILSCALE_OAUTH_CLIENT_ID/SECRET or TAILSCALE_API_KEY env vars.
            tailscale = {
              modules = [
                ./terranix/tailscale.nix
              ];

              extraArgs = {
                inherit stateSettings;
              };

              workdir = ".terranix/tailscale";

              terraformWrapper = {
                package = pkgs.opentofu;
                prefixText = mkOpenbaoAwsPrefix "tofu-state";
              };
            };
          };

          treefmt = {
            programs = {
              nixfmt.enable = true;
              shellcheck.enable = true;
              prettier.enable = true;
              gofmt.enable = true;

              # Oxfmt owns the run planner tree; prettier stays out of it so the
              # two formatters cannot rewrite each other. Nix files stay with
              # nixfmt, which also matches the package directory.
              oxfmt = {
                enable = true;
                includes = [
                  "packages/run-planner/**"
                ];
              };
            };

            settings.formatter = {
              oxfmt.excludes = [ "*.nix" ];
              prettier.excludes = [
                "packages/run-planner/**"
              ];
            };
          };

          pre-commit.settings.hooks = {
            treefmt.enable = true;
            deadnix.enable = true;
            statix.enable = true;
            flake-checker.enable = true;
            actionlint.enable = true;
            detect-aws-credentials.enable = true;
            detect-private-keys.enable = true;

            zizmor = {
              enable = true;
              name = "zizmor";
              entry = "${pkgs.lib.getExe pkgs.zizmor} --persona=auditor --no-ignores";
              files = "^\\.github/workflows/.*\\.(yml|yaml)$";
              pass_filenames = true;
            };
          };

          devShells = {
            default = pkgs.mkShell {
              shellHook = ''
                ${config.pre-commit.shellHook}
                echo 1>&2 "Welcome to the development shell!"
              '';

              packages =
                config.pre-commit.settings.enabledPackages
                ++ (with pkgs; [
                  # Secrets
                  openbao

                  # diff nix ouputs
                  dix

                  nixfmt-tree

                  # github action checks
                  zizmor

                  # Remote deployment
                  deploy-rs

                  # HttpCraft development
                  nodejs_22
                  python3
                ]);
            };
          }
          // pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
            supernote-plugin = pkgs.mkShell {
              shellHook = ''
                export ANDROID_HOME="${supernoteAndroid.androidsdk}/libexec/android-sdk"
                export ANDROID_SDK_ROOT="$ANDROID_HOME"
                export JAVA_HOME="${supernoteAndroidPkgs.jdk21.home}"
                export SSL_CERT_FILE="${supernoteAndroidPkgs.cacert}/etc/ssl/certs/ca-bundle.crt"
                export NODE_EXTRA_CA_CERTS="$SSL_CERT_FILE"
                export PATH="$ANDROID_HOME/platform-tools:$PATH"
                echo 1>&2 "Supernote plugin shell: run ./buildPlugin.sh from packages/supernote-plugin."
                echo 1>&2 "Output: packages/supernote-plugin/build/outputs/supernote-plugin.snplg"
              '';

              packages = [
                supernoteAndroid.androidsdk
                supernoteAndroidPkgs.jdk21
                supernoteAndroidPkgs.nodejs_22
                supernoteAndroidPkgs.gradle_8
                supernoteAndroidPkgs.jq
                supernoteAndroidPkgs.zip
                supernoteAndroidPkgs.python3
                supernoteAndroidPkgs.cacert
                supernoteAndroidPkgs.git
                supernoteAndroidPkgs.coreutils
                supernoteAndroidPkgs.findutils
                supernoteAndroidPkgs.gnused
                supernoteAndroidPkgs.gnugrep
                supernoteAndroidPkgs.gawk
                supernoteAndroidPkgs.gnutar
                supernoteAndroidPkgs.gzip
                supernoteAndroidPkgs.which
              ];
            };
          };
        };
    };
}
