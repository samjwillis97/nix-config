{ config, pkgs, ... }:
{
  # Nix-only demo profile: enough to read and navigate this repository, with
  # none of the other language toolchains. The browser VM that runs this
  # profile has no compiler, no Python and no node, so every interpreter
  # toggle stays off.
  withPython3 = false;
  withRuby = false;
  withPerl = false;
  withNodeJs = false;

  # gitMinimal still provides the binary that gitsigns, diffview and the
  # pickers shell out to. waylandSupport is off because the browser guest has
  # no Wayland session to talk to.
  dependencies.git.package = pkgs.gitMinimal;
  waylandSupport = false;

  # Every visitor's nvim starts cold in a wasm VM, where parsing Lua source
  # is a large share of startup and there is no persistent vim.loader cache.
  # Shipping bytecode for the init file, the plugins and nvim's own runtime
  # cut the guest's README-first startup from ~2.6 s to ~1.8 s when
  # prototyped on the real image.
  performance.byteCompileLua = {
    enable = true;
    plugins = true;
    nvimRuntime = true;
  };

  my = {
    # gitsigns and diffview: the demo ships the repository's full history.
    git.enable = true;
    code-diff.enable = true;

    # Keep the grammar set to the file types the repository actually uses;
    # the full grammar bundle is a large share of the closure.
    treesitter = {
      showContext = true;
      grammars = with config.plugins.treesitter.package.builtGrammars; [
        nix
        lua
        bash
        json
        yaml
        toml
        markdown
        markdown_inline
        diff
        gitcommit
        git_rebase
        vim
        vimdoc
        regex
      ];
    };

    # Only the Nix language module: nixd for LSP and nixfmt for formatting.
    # nixd evaluates the nixpkgs tree the guest's third disk carries at
    # /mnt/pkgs/source, so pkgs. completion and hover work in the browser;
    # a site built without that disk leaves nixd diagnostics-only.
    languages = {
      lsp = true;
      formatter = true;
      nix = {
        enable = true;
        nixpkgsExpr = "import /mnt/pkgs/source { }";
        # nixd needs ~2-3 s to start in the guest; starting it in the
        # background after the README paints makes the first .nix file
        # attach in about half a second instead.
        startEarly = true;
      };
      # The browser VM runs on an emulated CPU: nixfmt takes 1-2.5 s on
      # flake.nix, and its first run also has to download it. The 200 ms
      # default left those saves unformatted.
      formatOnSaveTimeoutMs = 5000;
    };

    # Editor UI, matching profiles/full.nix so the demo looks like the daily
    # editor: icons, indent guides, blink completion, snacks picker and
    # explorer, mini statusline and ufo folding.
    icons.enable = true;
    theme.indents.enable = true;
    completions = {
      engine = "blink-cmp";
      # Let nixd be slow on that CPU. A reply after blink.cmp's 2000 ms
      # default is dropped as soon as the visitor types another character.
      lspTimeoutMs = 10000;
    };

    picker = {
      enable = true;
      engine = "snacks";
    };

    explorer = {
      engine = "snacks";
      windowBorders = true;
    };

    statusline.engine = "mini";

    folding.engine = "ufo";
  };
}
