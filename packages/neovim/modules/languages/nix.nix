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

    # Start nixd in the background shortly after startup, before any .nix
    # buffer is open, so the first one attaches to an initialized server.
    # Off by default: every session then pays nixd's startup, wanted or not.
    # The browser demo turns it on because nixd takes seconds to start on
    # the guest's emulated CPU.
    startEarly = lib.mkOption {
      type = lib.types.bool;
      default = false;
      description = "Start nixd in the background after startup, before a .nix file opens";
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

      (lib.mkIf (config.my.languages.nix.lsp && config.my.languages.nix.startEarly) {
        # Once the first screen has had time to paint, start the configured
        # nixd client without attaching a buffer. The root is the one
        # vim.lsp.enable's FileType handler computes for a file at the root
        # of the working directory, so that handler reuses this client (same
        # name and root) instead of starting a second nixd. Nothing starts
        # when the working directory is not inside a project, when nixd is
        # not configured (yet), or when a client already runs.
        extraConfigLua = ''
          do
            local NIXD_EARLY_START_DELAY_MS = 1500
            local NIXD_CLIENT_NAME = "nixd"

            local function start_nixd_early()
              if #vim.lsp.get_clients({ name = NIXD_CLIENT_NAME }) > 0 then
                return
              end

              local resolved = vim.lsp.config[NIXD_CLIENT_NAME]
              if resolved == nil or resolved.root_markers == nil then
                return
              end

              local root = vim.fs.root(vim.fn.getcwd(), resolved.root_markers)
              if root == nil then
                return
              end

              local client_config = vim.deepcopy(resolved)
              client_config.name = NIXD_CLIENT_NAME
              client_config.root_dir = root
              vim.lsp.start(client_config, { attach = false })
            end

            vim.api.nvim_create_autocmd("VimEnter", {
              once = true,
              callback = function()
                vim.defer_fn(start_nixd_early, NIXD_EARLY_START_DELAY_MS)
              end,
            })
          end
        '';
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
