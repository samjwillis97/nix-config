{
  cloudflareHosts,
  cloudflareSettings,
  homepageSite,
  lib,
  nvimWebDemoSite,
  runPlannerSite,
  stateSettings,
  ...
}:
let
  # Each static site has one Workers script and one custom domain.
  sites = {
    homepage = {
      scriptName = "williscloud-homepage";
      hostname = cloudflareSettings.zoneName;
      directory = homepageSite;
    };
    run_planner = {
      scriptName = "run-planner";
      hostname = "run-planner.${cloudflareSettings.zoneName}";
      directory = runPlannerSite;
    };
    nvim_web_demo = {
      scriptName = "nvim-web-demo";
      hostname = "nvim.${cloudflareSettings.zoneName}";
      directory = nvimWebDemoSite;

      # The provider treats _headers as an ordinary asset. Supply isolation
      # and cache rules from the Neovim package's passthru instead.
      config = { inherit (nvimWebDemoSite) headers; };
    };
  };

  # Fixed Workers runtime compatibility date. The site is static, so this only
  # needs to move when the platform deprecates the current date.
  staticSiteCompatibilityDate = "2026-11-01";

  # The provider hashes the built directory at plan time and uploads the
  # files at apply time. Assets-only scripts need no Worker module or body.
  staticSite = _name: site: {
    account_id = cloudflareSettings.accountId;
    script_name = site.scriptName;
    compatibility_date = staticSiteCompatibilityDate;
    assets = {
      directory = "${site.directory}";
      config = {
        html_handling = "auto-trailing-slash";
        not_found_handling = "404-page";
        run_worker_first = false;
      }
      // (site.config or { });
    };
  };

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

  tunnelId = lib.tf.ref "cloudflare_zero_trust_tunnel_cloudflared.host[each.key].id";
in
{
  moved = lib.mapAttrsToList (routeName: route: {
    from = ''cloudflare_dns_record.host["${route.tunnelHost}"]'';
    to = ''cloudflare_dns_record.route["${routeName}"]'';
  }) rootRoutes;
  terraform.required_providers.cloudflare = {
    source = "cloudflare/cloudflare";
    version = "~> 5.23";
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

    cloudflare_workers_script = lib.mapAttrs staticSite sites;

    # Cloudflare creates the DNS record and certificate for a Workers custom
    # domain; a separately declared CNAME for the hostname would block this.
    cloudflare_workers_custom_domain = lib.mapAttrs (name: site: {
      account_id = cloudflareSettings.accountId;
      zone_id = cloudflareSettings.zoneId;
      inherit (site) hostname;
      service = lib.tf.ref "cloudflare_workers_script.${name}.script_name";
    }) sites;
  };

  data.cloudflare_zero_trust_tunnel_cloudflared_token.host = {
    for_each = hosts;

    account_id = cloudflareSettings.accountId;
    tunnel_id = tunnelId;
  };

  output.cloudflare_tunnel_tokens = {
    sensitive = true;
    value = lib.tf.ref "{ for name, tunnel in data.cloudflare_zero_trust_tunnel_cloudflared_token.host :
 name => tunnel.token }";
  };

}
