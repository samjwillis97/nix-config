{
  config,
  lib,
  ...
}:
let
  listen = [
    {
      addr = "127.0.0.1";
      port = config.my.ingress.listenPort;
    }
    {
      addr = "[::1]";
      port = config.my.ingress.listenPort;
    }
  ];

  # Renders `add_header` directives for one header set.
  #
  # nginx inherits `add_header` from an enclosing block only when the nested
  # block declares no `add_header` of its own. A location that sets a header
  # therefore drops every header declared above it, so each block below emits
  # the route's complete set instead of relying on inheritance.
  addHeaders =
    headers:
    lib.concatStrings (
      lib.mapAttrsToList (name: value: ''add_header ${name} "${value}" always;'' + "\n") headers
    );
in
{
  options.my.ingress = {
    listenPort = lib.mkOption {
      type = lib.types.int;
      default = 8080;
      description = "Port on which nginx listens for incoming requests";
    };

    routes = lib.mkOption {
      default = { };

      type = lib.types.attrsOf (
        lib.types.submodule (
          { name, ... }:
          {
            options = {
              subdomain = lib.mkOption {
                type = lib.types.str;
                default = "${name}-${config.networking.hostName}";
                description = "Subdomain relative to the Cloudflare zone";
              };

              upstream = lib.mkOption {
                type = lib.types.nullOr lib.types.str;
                default = null;
                description = "Local HTTP origin proxied by nginx";
                example = "http://127.0.0.1:3000";
              };

              root = lib.mkOption {
                type = lib.types.nullOr lib.types.path;
                default = null;
                description = "Directory containing static files served by nginx";
              };

              websockets = lib.mkOption {
                type = lib.types.bool;
                default = false;
                description = "Whether to proxy WebSocket upgrades";
              };

              headers = lib.mkOption {
                type = lib.types.attrsOf lib.types.str;
                default = { };
                description = ''
                  Response headers sent with every response of this route, as
                  `add_header <name> "<value>" always`. Values are nginx
                  configuration strings, so nginx variables such as `$scheme`
                  are expanded.
                '';
                example = {
                  Cross-Origin-Opener-Policy = "same-origin";
                  Cache-Control = "no-store";
                };
              };

              staticLocations = lib.mkOption {
                type = lib.types.attrsOf (
                  lib.types.submodule {
                    options.headers = lib.mkOption {
                      type = lib.types.attrsOf lib.types.str;
                      default = { };
                      description = ''
                        Response headers for this location. The location set is
                        merged over the route's `headers`, so a location can
                        override a route header by naming it again (for
                        example, a longer-lived `Cache-Control` for content
                        under that prefix).
                      '';
                    };
                  }
                );
                default = { };
                description = ''
                  Additional nginx locations for a `root` route, keyed by the
                  location prefix nginx matches (for example "/img/"). Each
                  location serves the route's root and only changes headers,
                  which is enough to give a directory of content-hashed files a
                  different caching policy from the entry points.
                '';
                example = lib.literalExpression ''
                  {
                    "/img/" = {
                      headers.Cache-Control = "public, max-age=31536000, immutable";
                    };
                  }
                '';
              };
            };
          }
        )
      );
    };
  };

  config = lib.mkIf (config.my.ingress.routes != { }) {
    assertions = [
      {
        assertion = lib.all (route: (route.upstream == null) != (route.root == null)) (
          lib.attrValues config.my.ingress.routes
        );
        message = "Each ingress route must define exactly one of upstream or root";
      }
      {
        assertion = lib.all (route: route.staticLocations == { } || route.root != null) (
          lib.attrValues config.my.ingress.routes
        );
        message = "my.ingress.routes.<name>.staticLocations only applies to root routes; an upstream route proxies every path to its origin";
      }
    ];

    services.nginx = {
      enable = true;

      virtualHosts = lib.mapAttrs (
        _name: route:
        {
          inherit listen;

          # Covers responses that no location block handles, such as the 404 an
          # unmatched path produces.
          extraConfig = addHeaders route.headers;
        }
        // lib.optionalAttrs (route.upstream != null) {
          locations."/" = {
            proxyPass = route.upstream;
            proxyWebsockets = route.websockets;
            recommendedProxySettings = true;

            # The proxied location declares its own headers, so it repeats the
            # route set rather than inheriting it.
            extraConfig = addHeaders route.headers;
          };
        }
        // lib.optionalAttrs (route.root != null) {
          inherit (route) root;

          locations = lib.mapAttrs (_path: location: {
            extraConfig = addHeaders (route.headers // location.headers);
          }) route.staticLocations;
        }
      ) config.my.ingress.routes;
    };
  };
}
