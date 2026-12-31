{
  cloudflareSettings,
  lib,
  travelPlannerSite,
  enableRelay,
  relayWorkerBundle,
  locationRegion,
  locationDailyBudgetCents,
  ...
}:
let
  # Waybook is a static PWA served by a Workers static-assets script. The same
  # script hosts the blind mailbox relay and Amazon Location v2 BFF proxy when
  # enableRelay is true.
  subdomain = "waybook";
  compatibilityDate = "2026-11-01";
  waybook = {
    scriptName = "waybook";
    hostname = "${subdomain}.${cloudflareSettings.zoneName}";
  };

  # Only WebSocket, blind-mailbox, remote MCP/OAuth, and Amazon Location proxy
  # paths invoke Worker code. Every other request stays on the free, unmetered
  # static-assets path. When enableRelayWorker is true, WAF rate limiting for
  # the public Worker routes is declared below via
  # `cloudflare_ruleset.waybook_rate_limit` for per-IP abuse protection in
  # addition to the Durable Object's per-room/per-socket caps.
  relayRoutes = [
    "/ws/*"
    "/api/relay/*"
    "/api/location/*"
    "/api/maps/*"
    "/api/places/*"
    "/mcp"
    "/mcp/*"
    "/oauth/*"
    "/.well-known/*"
  ];

  # Cloudflare Free plan WAF rate-limiting expression matching Waybook's public
  # Worker routes on waybook.williscloud.org (keeps /.well-known/* unthrottled
  # for OAuth/MCP discovery).
  rateLimitExpression =
    let
      pathClauses = [
        ''starts_with(http.request.uri.path, "/ws/")''
        ''starts_with(http.request.uri.path, "/api/relay/")''
        ''starts_with(http.request.uri.path, "/api/location/")''
        ''starts_with(http.request.uri.path, "/api/maps/")''
        ''starts_with(http.request.uri.path, "/api/places/")''
        ''http.request.uri.path eq "/mcp"''
        ''starts_with(http.request.uri.path, "/mcp/")''
        ''starts_with(http.request.uri.path, "/oauth/")''
      ];
    in
    ''(http.host eq "${waybook.hostname}" and (${lib.concatStringsSep " or " pathClauses}))'';

  # The relay source is bundled to one ESM file named index.js, so the
  # main_module name stays stable regardless of the source layout.
  relayMainModule = "index.js";

  # Static bindings always attached to the Worker; optional AWS SigV4 secrets
  # are appended dynamically below only when non-empty TF variables are passed.
  baseBindings = [
    {
      name = "ASSETS";
      type = "assets";
    }
    {
      name = "TRIP_MAILBOX";
      type = "durable_object_namespace";
      class_name = "TripMailbox";
    }
    {
      name = "LOCATION_BUDGET";
      type = "durable_object_namespace";
      class_name = "LocationBudget";
    }
    {
      name = "AWS_LOCATION_REGION";
      type = "plain_text";
      text = locationRegion;
    }
    {
      name = "LOCATION_DAILY_BUDGET_CENTS";
      type = "plain_text";
      text = toString locationDailyBudgetCents;
    }
  ];

  # A Worker module and its bindings exist only when the relay is explicitly
  # enabled and a bundle is supplied. Otherwise the script stays assets-only.
  enableRelayWorker = enableRelay && relayWorkerBundle != null;

  relayWorker =
    if enableRelayWorker then
      {
        main_module = relayMainModule;
        # Pass a path rather than inline content: OpenTofu would interpolate the
        # template literals in the bundle's JavaScript.
        content_file = "${relayWorkerBundle}";
        content_sha256 = lib.tf.ref ''filesha256("${relayWorkerBundle}")'';

        # Merge AWS SigV4 secrets only when provided via TF_VAR_* so plans work
        # cleanly before Amazon Location credentials are provisioned.
        bindings = lib.tf.ref "concat(local.waybook_base_bindings, local.waybook_aws_bindings)";

        # Preserve Wrangler-managed secrets (e.g. MCP_TOKEN_SECRET) across deploys.
        keep_bindings = [ "secret_text" ];

        # Migrates from v1 (TripMailbox) to v2 (adding LocationBudget SQLite DO).
        # The provider omits an already applied migration from later uploads.
        migrations = {
          old_tag = "v1";
          new_tag = "v2";
          new_sqlite_classes = [ "LocationBudget" ];
        };

        observability = {
          enabled = true;
          logs = {
            enabled = true;
            invocation_logs = true;
          };
          traces = {
            enabled = true;
          };
        };
      }
    else
      { };
in
{
  locals = {
    waybook_base_bindings = baseBindings;
    waybook_aws_bindings = lib.tf.ref ''var.waybook_aws_access_key_id != "" && var.waybook_aws_secret_access_key != "" ? [{ name = "AWS_ACCESS_KEY_ID", type = "secret_text", text = var.waybook_aws_access_key_id }, { name = "AWS_SECRET_ACCESS_KEY", type = "secret_text", text = var.waybook_aws_secret_access_key }] : []'';
  };

  variable = {
    waybook_aws_access_key_id = {
      type = "string";
      sensitive = true;
      default = "";
      description = "AWS IAM access key ID for Waybook's Amazon Location v2 Worker proxy.";
    };

    waybook_aws_secret_access_key = {
      type = "string";
      sensitive = true;
      default = "";
      description = "AWS IAM secret access key for Waybook's Amazon Location v2 Worker proxy.";
    };
  };

  resource = {
    # Workers static-assets script for Waybook. With enableRelay = false the
    # script has no Worker module and every request is served from assets,
    # matching the run-planner and nvim-web-demo deployments; with
    # enableRelay = true the same script hosts the blind mailbox and Location proxy.
    cloudflare_workers_script.waybook = relayWorker // {
      account_id = cloudflareSettings.accountId;
      script_name = waybook.scriptName;
      compatibility_date = compatibilityDate;

      assets = {
        # OpenTofu hashes this directory's manifest at plan time, so a changed
        # site package is planned as an update even if the path is unchanged.
        directory = "${travelPlannerSite}";

        config = {
          html_handling = "auto-trailing-slash";
          not_found_handling = "404-page";
          run_worker_first = if enableRelay then relayRoutes else false;
        };
      };
    };

    # Cloudflare creates the DNS record and certificate for a Workers custom
    # domain; a separately declared CNAME for the hostname would block this.
    cloudflare_workers_custom_domain.waybook = {
      account_id = cloudflareSettings.accountId;
      zone_id = cloudflareSettings.zoneId;
      inherit (waybook) hostname;
      service = lib.tf.ref "cloudflare_workers_script.waybook.script_name";
    };
  }
  // lib.optionalAttrs enableRelayWorker {
    # Zone-level WAF HTTP rate limiting rule for Waybook's public Worker routes.
    # Cloudflare Free plan constraints: 1 rule max, period = 10,
    # mitigation_timeout = 10, characteristics limited to cf.colo.id + ip.src,
    # and requests_to_origin omitted (excluding cached assets is Enterprise-only).
    cloudflare_ruleset.waybook_rate_limit = {
      zone_id = cloudflareSettings.zoneId;
      name = "default";
      description = "Zone HTTP rate limiting ruleset (Waybook Worker routes)";
      kind = "zone";
      phase = "http_ratelimit";

      rules = [
        {
          ref = "waybook_worker_routes_rate_limit";
          description = "Rate limit Waybook public Worker routes per IP";
          expression = rateLimitExpression;
          action = "block";
          enabled = true;

          ratelimit = {
            characteristics = [
              "cf.colo.id"
              "ip.src"
            ];
            period = 10;
            requests_per_period = 60;
            mitigation_timeout = 10;
          };
        }
      ];
    };
  };
}
