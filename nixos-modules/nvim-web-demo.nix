{
  config,
  lib,
  pkgs,
  self,
  ...
}:
let
  cfg = config.my.nvimWebDemo;

  # Images under img/ are content-hashed by the site derivation, so their URL
  # changes whenever their bytes do and can be cached forever.
  immutableCacheControl = "public, max-age=31536000, immutable";

  # Entry points keep their names across deploys, so a client must revalidate.
  revalidateCacheControl = "no-cache";

  # unkernel needs a cross-origin isolated page: SharedArrayBuffer for the fast
  # keyboard transport and for guest memory when cpus > 1. COEP
  # `require-corp` also demands that every subresource is opt-in, so the
  # same-origin CORP header is part of the same policy.
  isolationHeaders = {
    Cross-Origin-Opener-Policy = "same-origin";
    Cross-Origin-Embedder-Policy = "require-corp";
    Cross-Origin-Resource-Policy = "same-origin";
  };
in
{
  options.my.nvimWebDemo = {
    enable = lib.mkEnableOption "the Neovim-in-the-browser web demo";

    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.nvim-web-demo-site;
      defaultText = lib.literalExpression "self.packages.<system>.nvim-web-demo-site";
      description = ''
        Static site tree served by the route: `index.html`, `main.js`, the
        vendored modules under `vendor/`, content-hashed disk images under
        `img/` and a `site.json` naming them. Build it with
        `packages/neovim/web-demo/site.nix`.
      '';
    };

    ingress = {
      enable = lib.mkEnableOption "a public ingress route for the Neovim web demo";

      subdomain = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          Public subdomain below the Cloudflare zone. The default leaves the
          ingress default in place, which is the route name plus the host name
          (`nvim-web-demo-<host>`).
        '';
        example = "nvim.williscloud.org";
      };
    };
  };

  config = lib.mkIf (cfg.enable && cfg.ingress.enable) {
    my.ingress.routes.nvim-web-demo = {
      root = cfg.package;
      headers = isolationHeaders;

      # nginx prefers the longest matching prefix, so img/ overrides the
      # revalidating policy on the entry points.
      staticLocations = {
        "/" = {
          headers.Cache-Control = revalidateCacheControl;
        };

        "/img/" = {
          headers.Cache-Control = immutableCacheControl;
        };

        # The vendor directory is addressed through a content hash of the npm
        # dependency set (see site.nix), so it is immutable too.
        "/vendor/" = {
          headers.Cache-Control = immutableCacheControl;
        };
      };
    }
    // lib.optionalAttrs (cfg.ingress.subdomain != null) {
      inherit (cfg.ingress) subdomain;
    };
  };
}
