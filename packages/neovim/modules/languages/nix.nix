{
  pkgs,
  config,
  lib,
  ...
}:
{
  options.my.languages.nix = {
    enable = lib.mkOption {
      type = lib.types.bool;
      default = config.my.languages.all;
      description = "Enable nix language support";
    };

    lsp = lib.mkOption {
      type = lib.types.bool;
      default = config.my.languages.lsp;
      description = "Enable nix language server protocol support";
    };

    dap = lib.mkOption {
      type = lib.types.bool;
      default = config.my.languages.dap;
      description = "Enable nix debug adapter protocol support";
    };

    formatter = lib.mkOption {
      type = lib.types.bool;
      default = config.my.languages.formatter;
      description = "Enable nix code formatter support";
    };

    # The expression nixd evaluates as its nixpkgs. Null (the default)
    # leaves nixd with no evaluation target: diagnostics only, as before.
    # The browser demo sets it to the nixpkgs tree its guest disk carries
    # at /mnt/pkgs/source.
    nixpkgsExpr = lib.mkOption {
      type = lib.types.nullOr lib.types.str;
      default = null;
      description = "nixd nixpkgs evaluation expression";
    };
  };

  config = lib.mkIf config.my.languages.nix.enable (
    lib.mkMerge [
      (lib.mkIf config.my.languages.nix.lsp {
        plugins.lsp.servers = {
          nixd = {
            enable = true;

            # Only present when a nixpkgs expression was configured, so the
            # default (diagnostics-only) generated config is unchanged.
            # nixvim wraps server settings for nixd as { nixd = <settings> },
            # so this generates settings.nixd.nixpkgs.expr in the lua config.
            settings = lib.mkIf (config.my.languages.nix.nixpkgsExpr != null) {
              nixpkgs = {
                expr = config.my.languages.nix.nixpkgsExpr;
              };
            };
          };
        };
      })

      (lib.mkIf config.my.languages.nix.formatter {
        plugins.conform-nvim.settings = {
          formatters_by_ft.nix = [ "nixfmt" ];

          formatters = {
            nixfmt = {
              command = lib.getExe pkgs.nixfmt;
            };
          };
        };
      })
    ]
  );
}
