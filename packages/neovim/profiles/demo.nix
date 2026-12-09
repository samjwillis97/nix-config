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
    languages = {
      lsp = true;
      formatter = true;
      nix.enable = true;
    };

    # Editor UI, matching profiles/full.nix so the demo looks like the daily
    # editor: icons, indent guides, blink completion, snacks picker and
    # explorer, mini statusline and ufo folding.
    icons.enable = true;
    theme.indents.enable = true;
    completions.engine = "blink-cmp";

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
