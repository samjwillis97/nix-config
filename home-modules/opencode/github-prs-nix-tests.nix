# Evaluation tests for the GitHub PR watcher wiring in
# home-modules/opencode/default.nix. These tests inspect the generated
# opencode.jsonc and the plugin store directory; they do not boot a VM or run
# the agent. The TypeScript behaviour is covered by github-prs*.test.ts.
#
# Run from the repository root with:
#   nix build --impure --no-link --print-out-paths --expr '
#     let
#       repo = builtins.getFlake "path:/absolute/path/to/this/checkout";
#       pkgs = repo.inputs.nixpkgs.legacyPackages.${builtins.currentSystem};
#     in
#     import "${repo}/home-modules/opencode/github-prs-nix-tests.nix" {
#       inherit pkgs;
#       inputs = repo.inputs;
#     }'
{
  pkgs,
  inputs,
  lib ? pkgs.lib,
}:
let
  system = pkgs.stdenv.hostPlatform.system;

  # Stub only the packages that come from flake inputs. Their contents are
  # never used here: the tests read the generated configuration, not the
  # wrapped binaries.
  testInputs = {
    llm-agents.packages.${system} = {
      agent-browser = pkgs.hello;
      plannotator = pkgs.hello;
      opencode2 = pkgs.hello;
      opencode2-desktop = pkgs.hello;
    };
  };

  # f, anubis-fetch, and waybook-mcp normally arrive through flake overlays. A
  # trivial package keeps the evaluation offline; only their store paths appear
  # in the generated plugin.
  testPkgs = pkgs.extend (
    _final: prev: {
      f = prev.hello;
      anubis-fetch = prev.hello;
      waybook-mcp = prev.hello;
    }
  );

  mkConfig =
    {
      fEnable,
      githubPrsEnable ? null,
    }:
    inputs.home-manager.lib.homeManagerConfiguration {
      pkgs = testPkgs;
      extraSpecialArgs = {
        inputs = testInputs;
      };
      modules = [
        ./default.nix
        {
          # The OpenCode module reads my.f.enable without importing the f
          # module, which would also pull in tmux and the rest of that
          # account's configuration. Declare the single option the module
          # reads instead.
          options.my.f.enable = lib.mkEnableOption "f CLI";

          config = {
            home = {
              username = "opencode";
              homeDirectory = "/var/lib/opencode";
              stateVersion = "26.05";
            };
            my.f.enable = fEnable;

            my.opencode = {
              enable = true;
              package = testPkgs.hello;
              desktop.enable = false;
            }
            // lib.optionalAttrs (githubPrsEnable != null) {
              githubPrs.enable = githubPrsEnable;
            };
          };
        }
      ];
    };

  configFile = cfg: cfg.config.xdg.configFile."opencode/opencode.jsonc".source;
in
pkgs.runCommand "opencode-github-prs-nix-tests"
  {
    nativeBuildInputs = [
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.jq
    ];

    # The disabled case omits githubPrs.enable so it exercises the default.
    disabledConfig = configFile (mkConfig {
      fEnable = false;
    });
    fOnlyConfig = configFile (mkConfig {
      fEnable = true;
    });
    githubOnlyConfig = configFile (mkConfig {
      fEnable = false;
      githubPrsEnable = true;
    });
    bothConfig = configFile (mkConfig {
      fEnable = true;
      githubPrsEnable = true;
    });

    ghPath = lib.getExe pkgs.gh;
    usersSrc = ../../users;
  }
  ''
    set -eu

    # Disabled by default: no plugin entry at all, even with f off.
    jq -e '.plugins == []' "$disabledConfig" >/dev/null

    # f alone still contributes exactly its own plugin.
    jq -e '.plugins | length == 1' "$fOnlyConfig" >/dev/null
    jq -e '.plugins[0] | contains("opencode-f-worktrees")' "$fOnlyConfig" >/dev/null

    # GitHub alone contributes exactly one GitHub plugin directory.
    jq -e '.plugins | length == 1' "$githubOnlyConfig" >/dev/null
    githubDir=$(jq -r '.plugins[0]' "$githubOnlyConfig")
    case "$githubDir" in
      *opencode-github-prs) ;;
      *)
        echo "unexpected GitHub plugin directory: $githubDir" >&2
        exit 1
        ;;
    esac
    test -d "$githubDir"

    # OpenCode rejects symlinked entry points, so every file must be real.
    for file in index.ts github-prs-runtime.ts github-prs-core.ts; do
      test -f "$githubDir/$file"
      if [ -L "$githubDir/$file" ]; then
        echo "$file must not be a symlink" >&2
        exit 1
      fi
    done

    # The entry's @gh@ placeholder must be replaced with the store path.
    if grep -q '@gh@' "$githubDir/index.ts"; then
      echo "index.ts still contains the @gh@ placeholder" >&2
      exit 1
    fi
    grep -Fq "$ghPath" "$githubDir/index.ts"

    # The service supplies GH_TOKEN at runtime. Nothing token-like is baked into
    # the plugin directory.
    if grep -rEq 'ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}' "$githubDir"; then
      echo "plugin directory contains token-like content" >&2
      exit 1
    fi

    # f and GitHub plugins coexist without replacing one another.
    jq -e '.plugins | length == 2' "$bothConfig" >/dev/null
    jq -e '[.plugins[] | select(contains("opencode-f-worktrees"))] | length == 1' "$bothConfig" >/dev/null
    jq -e '[.plugins[] | select(contains("opencode-github-prs"))] | length == 1' "$bothConfig" >/dev/null

    # Only the headless server account opts in; workstations keep the default.
    grep -Eq 'githubPrs\.enable[[:space:]]*=[[:space:]]*true' "$usersSrc/opencode/home.nix"
    for other in sam samuel.willis; do
      if grep -q 'githubPrs' "$usersSrc/$other/home.nix"; then
        echo "$other must not enable the GitHub PR watcher" >&2
        exit 1
      fi
    done

    echo "opencode GitHub PR plugin integration tests passed"
    mkdir -p "$out"
  ''
