{
  cloudflareHosts,
  cloudflareSettings,
  lib,
  nvimWebDemoSite,
  runPlannerSite,
  stateSettings,
  ...
}:
let
  # The run route planner is a static site served by a Workers static-assets
  # script rather than by a tunnel. The script name also forms the service
  # that the custom domain routes to.
  runPlanner = {
    scriptName = "run-planner";
    hostname = "run-planner.${cloudflareSettings.zoneName}";
  };

  # Fixed Workers runtime compatibility date. The site is static, so this only
  # needs to move when the platform deprecates the current date.
  runPlannerCompatibilityDate = "2026-11-01";

  # The Neovim browser demo, like the run planner, is a static site served by
  # a Workers static-assets script rather than by a tunnel. The hostname is
  # this single constant: the script name forms the service the custom
  # domain routes to, and nothing else in the configuration names the host.
  # The site's disk images are split into content-addressed chunks and a
  # browser service worker synthesises the Range responses unkernel needs
  # from them (Workers static assets answer Range with 200), so no Worker
  # code ever runs: `run_worker_first = false` below keeps every request on
  # the free, unmetered static-assets path.
  nvimWebDemo = {
    scriptName = "nvim-web-demo";
    hostname = "nvim.${cloudflareSettings.zoneName}";
  };

  # Same platform-deprecation cadence as the run planner's date above.
  nvimWebDemoCompatibilityDate = "2026-11-01";

  hosts = lib.mapAttrs (
    _hostName: host:
    let
      routes = lib.mapAttrs (
        _routeName: route:
        route
        // {
          hostname = "${route.subdomain}.${cloudflareSettings.zoneName}";
        }
      ) host.routes;
    in
    {
      inherit routes;

      ingress =
        lib.mapAttrsToList (_routeName: route: {
          inherit (route) hostname;
          service = "http://127.0.0.1:8080";

          origin_request = {
            http_host_header = route.internalHost;
          };
        }) routes
        ++ [
          {
            service = "http_status:404";
          }
        ];
    }
  ) cloudflareHosts;

  dnsRoutes = lib.concatMapAttrs (
    hostName: host:
    lib.mapAttrs' (
      routeName: route:
      lib.nameValuePair "${hostName}/${routeName}" (
        route
        // {
          tunnelHost = hostName;
        }
      )
    ) host.routes
  ) hosts;
  rootRoutes = lib.filterAttrs (_routeName: route: route.subdomain == route.tunnelHost) dnsRoutes;
in
{
  moved = lib.mapAttrsToList (routeName: route: {
    from = ''cloudflare_dns_record.host["${route.tunnelHost}"]'';
    to = ''cloudflare_dns_record.route["${routeName}"]'';
  }) rootRoutes;
  terraform.required_providers.cloudflare = {
    source = "cloudflare/cloudflare";
    # 5.30 stops re-sending applied Durable Object migrations, which made every
    # Waybook deploy after the first fail with error 10079.
    version = "~> 5.30";
  };

  # CI and operators share this remote state. The credentials come from the
  # ambient AWS environment (environment variables or profiles), never from
  # this configuration, and the bucket plus its IAM roles are created by the
  # aws-state configuration. `use_lockfile` uses the native S3 lock object
  # instead of DynamoDB, so no lock table is configured here.
  terraform.backend.s3 = {
    inherit (stateSettings) bucket region;
    key = stateSettings.cloudflareKey;
    encrypt = true;
    use_lockfile = true;
  };

  resource = {
    cloudflare_zero_trust_tunnel_cloudflared.host = {
      for_each = hosts;

      account_id = cloudflareSettings.accountId;
      name = lib.tf.ref "each.key";
      config_src = "cloudflare";
    };

    cloudflare_zero_trust_tunnel_cloudflared_config.host = {
      for_each = hosts;

      account_id = cloudflareSettings.accountId;
      tunnel_id = lib.tf.ref "cloudflare_zero_trust_tunnel_cloudflared.host[each.key].id";
      source = "cloudflare";

      config.ingress = lib.tf.ref "each.value.ingress";
    };

    cloudflare_dns_record.route = {
      for_each = dnsRoutes;

      zone_id = cloudflareSettings.zoneId;
      name = lib.tf.ref "each.value.hostname";
      type = "CNAME";

      content = lib.tf.ref ''
        format(
          "%s.cfargotunnel.com",
          cloudflare_zero_trust_tunnel_cloudflared.host[each.value.tunnelHost].id
        )'';

      proxied = true;
      ttl = 1;
    };

    # Workers static-assets script for the run route planner. The provider
    # uploads the asset files during apply; assets-only scripts are accepted
    # without main_module or body.
    cloudflare_workers_script.run_planner = {
      account_id = cloudflareSettings.accountId;
      script_name = runPlanner.scriptName;

      assets = {
        # OpenTofu hashes this directory's manifest at plan time, so a changed
        # site package is planned as an update even if the path is unchanged.
        directory = "${runPlannerSite}";

        config = {
          html_handling = "auto-trailing-slash";
          not_found_handling = "404-page";
          run_worker_first = false;
        };
      };

      compatibility_date = runPlannerCompatibilityDate;
    };

    # Cloudflare creates the DNS record and certificate for a Workers custom
    # domain; a separately declared CNAME for the hostname would block this.
    cloudflare_workers_custom_domain.run_planner = {
      account_id = cloudflareSettings.accountId;
      zone_id = cloudflareSettings.zoneId;
      inherit (runPlanner) hostname;
      service = lib.tf.ref "cloudflare_workers_script.run_planner.script_name";
    };

    # Workers static-assets script for the Neovim web demo. Assets-only like
    # the run planner: the provider uploads the chunked site directory
    # during apply, and `run_worker_first = false` means matching requests
    # are served from assets without invoking a Worker.
    cloudflare_workers_script.nvim_web_demo = {
      account_id = cloudflareSettings.accountId;
      script_name = nvimWebDemo.scriptName;

      assets = {
        # OpenTofu hashes this directory's manifest at plan time, so a
        # changed site package (new image chunks are content-addressed
        # files) is planned as an update even if the path is unchanged.
        directory = "${nvimWebDemoSite}";

        config = {
          html_handling = "auto-trailing-slash";
          not_found_handling = "404-page";
          run_worker_first = false;

          # Cross-origin isolation and cache policy. The provider uploads a
          # `_headers` file in the directory as an ordinary asset and only
          # applies this string, so the site keeps the rules in
          # nix/headers.txt and exposes them as passthru.
          inherit (nvimWebDemoSite) headers;
        };
      };

      compatibility_date = nvimWebDemoCompatibilityDate;
    };

    # Cloudflare creates the DNS record and certificate for a Workers custom
    # domain; a separately declared CNAME for the hostname would block this.
    cloudflare_workers_custom_domain.nvim_web_demo = {
      account_id = cloudflareSettings.accountId;
      zone_id = cloudflareSettings.zoneId;
      inherit (nvimWebDemo) hostname;
      service = lib.tf.ref "cloudflare_workers_script.nvim_web_demo.script_name";
    };

    # Zone TLS / HTTPS baseline (provider v5 replaced
    # cloudflare_zone_settings_override with granular cloudflare_zone_setting
    # resources). If an existing setting conflicts on first apply, import it
    # with `<zone_id>/<setting_id>`.
    cloudflare_zone_setting = {
      ssl = {
        zone_id = cloudflareSettings.zoneId;
        setting_id = "ssl";
        value = "strict";
      };

      always_use_https = {
        zone_id = cloudflareSettings.zoneId;
        setting_id = "always_use_https";
        value = "on";
      };

      min_tls_version = {
        zone_id = cloudflareSettings.zoneId;
        setting_id = "min_tls_version";
        value = "1.2";
      };

      automatic_https_rewrites = {
        zone_id = cloudflareSettings.zoneId;
        setting_id = "automatic_https_rewrites";
        value = "on";
      };
    };
  };
}
