{
  self,
  inputs,
  lib,
  ...
}:
let
  baseLib = lib;

  nixvimLib = import ./packages/neovim/lib.nix {
    inherit (inputs) nixvim;
  };
  # base on: https://github.com/ehllie/ez-configs/blob/eb320b3a6032a30e5fa67bebbaf381e6552f9441/flake-module.nix#L169
  # scan directory and return an attribute set of nix modules, where the key is the module name and the value is the path to the module.
  readModules =
    {
      dir,
      entryPoint ? "default.nix",
    }:
    if builtins.pathExists dir && builtins.readFileType dir == "directory" then
      lib.concatMapAttrs (
        entry: type:
        let
          dirDefault = dir + "/${entry}/${entryPoint}";
        in
        if type == "regular" && lib.hasSuffix ".nix" entry then
          { ${lib.removeSuffix ".nix" entry} = dir + "/${entry}"; }
        else if builtins.pathExists dirDefault && builtins.readFileType dirDefault == "regular" then
          { ${entry} = dirDefault; }
        else
          { }
      ) (builtins.readDir dir)
    else
      { };

  userModules = readModules { dir = ./users; };

  groupModules = readModules { dir = ./groups; };

  templateModules = readModules {
    dir = ./templates;
    entryPoint = "flake.nix";
  };

  userHomeModules = readModules {
    dir = ./users;
    entryPoint = "home.nix";
  };

  darwinUserModules = readModules {
    dir = ./users;
    entryPoint = "darwin.nix";
  };

  nixosHosts = readModules { dir = ./nixos-hosts; };
  darwinHosts = readModules { dir = ./darwin-hosts; };

  nixosModules = readModules { dir = ./nixos-modules; };
  darwinModules = readModules { dir = ./darwin-modules; };
  homeModules = readModules { dir = ./home-modules; };
  mkUnstable =
    pkgs:
    import inputs.unstable {
      inherit (pkgs) system config;
    };

  unstablePackageModule =
    { pkgs, ... }:
    {
      _module.args.unstable = mkUnstable pkgs;
    };

  allNixosModules = builtins.attrValues nixosModules;
  allDarwinModules = builtins.attrValues darwinModules;
  allHomeModules = builtins.attrValues homeModules;

  # The Home Manager module must be imported unconditionally so its options
  # exist; only its configuration can depend on a NixOS option.
  homeManagerIntegrationModule =
    {
      config,
      lib,
      pkgs,
      ...
    }:
    let
      sharedHostHomeModule = {
        config.my = {
          desktop.enable = lib.mkForce config.my.desktop.enable;
          desktop.monitors = lib.mkForce config.my.desktop.monitors;
          work.enable = lib.mkForce config.my.work.enable;
          gaming.enable = lib.mkForce config.my.gaming.enable;
        };
      };
      noctaliaHomeModule =
        if pkgs.stdenv.hostPlatform.isDarwin then
          {
            options.programs.noctalia = lib.mkOption {
              type = lib.types.attrs;
              default = { };
            };
          }
        else
          inputs.noctalia.homeModules.default;
    in
    {
      config = lib.mkIf config.my.home-manager.enable {
        home-manager = {
          sharedModules = allHomeModules ++ [
            noctaliaHomeModule
            sharedHostHomeModule
            inputs.direnv-instant.homeModules.direnv-instant
          ];

          useGlobalPkgs = true;
          useUserPackages = true;

          backupFileExtension = "bak";
          overwriteBackup = true;

          extraSpecialArgs = {
            inherit inputs;
            unstable = mkUnstable pkgs;
          };
        };
      };
    };

in
{
  config.flake = rec {
    inherit nixosModules darwinModules homeModules;
    lib = nixvimLib;

    templates = builtins.mapAttrs (name: module: {
      description = "Template module for ${name}";
      path = dirOf module;
    }) templateModules;

    nixvimModules = {
      default = ./packages/neovim/module.nix;
      full = {
        imports = [
          ./packages/neovim/module.nix
          ./packages/neovim/profiles/full.nix
        ];
      };
      demo = {
        imports = [
          ./packages/neovim/module.nix
          ./packages/neovim/profiles/demo.nix
        ];
      };
    };

    nixosConfigurations = builtins.mapAttrs (
      name: hostModule:
      inputs.nixpkgs.lib.nixosSystem {
        specialArgs = {
          inherit
            self
            inputs
            userHomeModules
            userModules
            groupModules
            ;
        };

        modules = allNixosModules ++ [
          unstablePackageModule
          inputs.noctalia-greeter.nixosModules.default
          inputs.home-manager.nixosModules.home-manager
          inputs.nixflix.nixosModules.default
          inputs.stylix.nixosModules.stylix
          inputs.base16.nixosModule
          inputs.tangled.nixosModules.spindle
          homeManagerIntegrationModule
          hostModule
          {
            imports = [
              ./overlays
            ];
            networking.hostName = name;
          }
        ];
      }
    ) nixosHosts;

    darwinConfigurations = builtins.mapAttrs (
      _name: hostModule:
      inputs.nix-darwin.lib.darwinSystem {
        specialArgs = {
          inherit
            self
            inputs
            userHomeModules
            darwinUserModules
            ;
        };

        modules = allDarwinModules ++ [
          unstablePackageModule
          inputs.home-manager.darwinModules.home-manager
          inputs.brew-nix.darwinModules.default
          inputs.stylix.darwinModules.stylix
          inputs.base16.nixosModule
          homeManagerIntegrationModule
          hostModule
          {
            imports = [
              ./overlays
            ];
          }
        ];
      }
    ) darwinHosts;

    cloudflareHosts = builtins.mapAttrs (_name: host: {
      routes = baseLib.mapAttrs (name: route: {
        inherit (route) subdomain;
        internalHost = name;
      }) host.config.my.ingress.routes;
    }) (baseLib.filterAttrs (_name: host: host.config.my.cloudflared.enable) nixosConfigurations);

    openbaoHosts =
      let
        extractSharedGroups =
          secrets:
          baseLib.sort builtins.lessThan (
            baseLib.unique (
              baseLib.concatMap (
                secret:
                let
                  parts = baseLib.splitString "/" (baseLib.removePrefix "/" secret.secretPath);
                in
                if
                  builtins.length parts >= 2 && builtins.head parts == "shared" && builtins.elemAt parts 1 != ""
                then
                  [ (builtins.elemAt parts 1) ]
                else
                  [ ]
              ) (builtins.attrValues secrets)
            )
          );

        extractGithubTokenPaths =
          githubTokens:
          baseLib.sort builtins.lessThan (
            baseLib.unique (
              map (
                tok:
                let
                  mountPath = baseLib.removePrefix "/" (baseLib.removeSuffix "/" tok.mount);
                in
                "${mountPath}/token/${tok.permissionSet}"
              ) (builtins.attrValues githubTokens)
            )
          );

        nixosOpenbaoHosts = builtins.mapAttrs (
          name: host:
          let
            cfg = host.config.my.openbao.agent;
          in
          assert baseLib.assertMsg (cfg.tailscaleTag != null)
            "Host ${name} enables my.openbao.agent but does not set my.openbao.agent.tailscaleTag (or my.tailscale.tags).";
          {
            tag = cfg.tailscaleTag;
            user = null;
            sharedGroups = extractSharedGroups cfg.secrets;
            githubTokenPaths = extractGithubTokenPaths cfg.githubTokens;
          }
        ) (baseLib.filterAttrs (_name: host: host.config.my.openbao.agent.enable) nixosConfigurations);

        darwinOpenbaoHosts = baseLib.mapAttrs' (
          name: host:
          let
            cfg = host.config.my.openbao.agent;
          in
          assert baseLib.assertMsg (cfg.tailscaleHostName != null && cfg.tailscaleHostName != "")
            "Darwin host ${name} enables my.openbao.agent but does not set my.openbao.agent.tailscaleHostName.";
          assert baseLib.assertMsg (
            cfg.tailscaleTag != null || cfg.tailscaleUser != null
          ) "Darwin host ${name} enables my.openbao.agent but sets neither tailscaleTag nor tailscaleUser.";
          baseLib.nameValuePair cfg.tailscaleHostName {
            tag = cfg.tailscaleTag;
            user = cfg.tailscaleUser;
            sharedGroups = extractSharedGroups cfg.secrets;
            githubTokenPaths = [ ];
          }
        ) (baseLib.filterAttrs (_name: host: host.config.my.openbao.agent.enable) darwinConfigurations);

        overlappingHosts = builtins.filter (name: nixosOpenbaoHosts ? ${name}) (
          builtins.attrNames darwinOpenbaoHosts
        );
      in
      assert baseLib.assertMsg (overlappingHosts == [ ])
        "Duplicate OpenBao host name(s) across NixOS and Darwin configurations: ${builtins.concatStringsSep ", " overlappingHosts}";
      nixosOpenbaoHosts // darwinOpenbaoHosts;

    deploy.nodes = builtins.mapAttrs (
      name: host:
      let
        system = host.config.nixpkgs.hostPlatform.system;

        # deploy-rs' activation scripts embed the deploy-rs binary from its own
        # overlay. That build is specific to our nixpkgs pin, so it is never on
        # a binary cache and every deploy compiles it from source. Nixpkgs
        # packages the same release and cache.nixos.org substitutes it, so swap
        # that cached binary into the overlay used to build the activation.
        deployRsPkgs =
          let
            pkgs = inputs.nixpkgs.legacyPackages.${system};
            cachedDeployRs = pkgs.deploy-rs;
            deployRsOverlay = inputs.deploy-rs.overlays.default;
          in
          pkgs.extend (
            final: prev:
            let
              deployRs = deployRsOverlay final prev;
            in
            deployRs
            // {
              deploy-rs = deployRs.deploy-rs // {
                deploy-rs = cachedDeployRs;
              };
            }
          );
      in
      {
        hostname = name;

        # A switch on teeny restarts Jellyfin, which can spend several minutes
        # initialising before its API responds, and the jellyfin-* oneshots
        # block activation until it does. The default 240s timeout aborts
        # mid-activation and leaves a rollback holding the switch lock, which
        # then fails the next deploy.
        #
        # A nixpkgs bump restarts the whole stack: Jellyfin's cold start has
        # taken over 10 minutes under that load, then jellyfin-plugins restarts
        # it for the new plugin store path (about 6 more), and its config units
        # and Seerr follow. 900s ran out during the first of those.
        activationTimeout = 2400;

        profiles.system = {
          sshUser = "deploy";
          user = "root";

          remoteBuild = host.config.my.deploy-rs.remoteBuild;

          path = deployRsPkgs.deploy-rs.lib.activate.nixos host;
        };
      }
    ) (baseLib.filterAttrs (_name: host: host.config.my.deploy-rs.enable) nixosConfigurations);

    githubActions =
      let
        deployConfigurations = baseLib.filterAttrs (
          _name: host: host.config.my.deploy-rs.githubActions.enable
        ) nixosConfigurations;
        deployChecks = builtins.foldl' (
          checks: name:
          let
            host = deployConfigurations.${name};
            system = host.config.nixpkgs.hostPlatform.system;
          in
          checks
          // {
            ${system} = (checks.${system} or { }) // {
              ${name} = deploy.nodes.${name}.profiles.system.path;
            };
          }
        ) { } (builtins.attrNames deployConfigurations);

        # mkGithubMatrix picks the runner label for each system, so keep its
        # entries and add the per-host flags the workflow selects on.
        deployMatrix =
          let
            base = inputs.nix-github-actions.lib.mkGithubMatrix {
              checks = deployChecks;
              attrPrefix = "githubActions.deploy.checks";
            };
          in
          base
          // {
            matrix.include = map (
              entry:
              let
                host = deployConfigurations.${entry.name};
                jellyfin = host.config.my.media.jellyfin;
              in
              entry
              // {
                auto = host.config.my.deploy-rs.githubActions.auto;
                remoteBuild = host.config.my.deploy-rs.remoteBuild;
                # The deploy job reads this before it activates anything: an
                # empty guard leaves the host alone, while a Jellyfin guard
                # points the playback probe at the port and root-only API key
                # on the target. See the media module.
                #
                # This is a single descriptor because Jellyfin is the only gate
                # today. A second gate should turn `guard` into a list of
                # `{ kind; ... }` descriptors and have the workflow dispatch on
                # `kind`, rather than growing another attribute that the job
                # reads by name.
                guard = baseLib.optionalAttrs jellyfin.holdDeploysWhileStreaming {
                  jellyfin = {
                    port = jellyfin.httpPort;
                    apiKeyFile = toString jellyfin.apiKeyFile;
                  };
                };
              }
            ) base.matrix.include;
          };
        homeConfigurations = self.homeConfigurations or { };
        dixChecks =
          let
            entries =
              (baseLib.mapAttrsToList (name: host: {
                system = host.config.nixpkgs.hostPlatform.system;
                name = "nixosConfiguration-${name}";
                drv = host.config.system.build.toplevel;
              }) (baseLib.filterAttrs (_name: host: host.config.my.dix.enable) nixosConfigurations))
              ++ (baseLib.mapAttrsToList
                (name: host: {
                  system = host.pkgs.stdenv.hostPlatform.system;
                  name = "homeConfiguration-${name}";
                  drv = host.activationPackage;
                })
                (
                  baseLib.filterAttrs (
                    _name: host: baseLib.attrByPath [ "config" "my" "dix" "enable" ] false host
                  ) homeConfigurations
                )
              )
              ++ (baseLib.mapAttrsToList (name: host: {
                system = host.config.nixpkgs.hostPlatform.system;
                name = "darwinConfiguration-${name}";
                drv = host.system;
              }) (baseLib.filterAttrs (_name: host: host.config.my.dix.enable) darwinConfigurations));
          in
          builtins.foldl' (
            checks: check:
            checks
            // {
              ${check.system} = (checks.${check.system} or { }) // {
                ${check.name} = check.drv;
              };
            }
          ) { } entries;
      in
      (inputs.nix-github-actions.lib.mkGithubMatrix {
        checks = baseLib.getAttrs [
          "x86_64-linux"
        ] self.checks;
      })
      // {
        deploy = deployMatrix;
        dix = inputs.nix-github-actions.lib.mkGithubMatrix {
          checks = dixChecks;
          attrPrefix = "githubActions.dix.checks";
        };
      };
  };
}
