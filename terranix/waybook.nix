{
  cloudflareSettings,
  lib,
  travelPlannerSite,
  enableRelay,
  relayWorkerBundle,
  ...
}:
let
  # Waybook is a static PWA served by a Workers static-assets script. The same
  # script hosts the optional blind mailbox Worker when enableRelay is true.
  # The script name also forms the service that the custom domain routes to.
  subdomain = "waybook";
  compatibilityDate = "2026-11-01";
  waybook = {
    scriptName = "waybook";
    hostname = "${subdomain}.${cloudflareSettings.zoneName}";
  };

  # Only WebSocket and blind-mailbox API paths invoke Worker code. Every other
  # request stays on the free, unmetered static-assets path. When enableRelay is
  # true, configure Cloudflare WAF rate-limiting rules on /ws/* for per-IP abuse
  # protection in addition to the Durable Object's per-room/per-socket caps.
  relayRoutes = [
    "/ws/*"
    "/api/relay/*"
    "/mcp"
    "/mcp/*"
    "/oauth/*"
    "/.well-known/*"
  ];

  # The relay source is bundled to one ESM file named index.js, so the
  # main_module name stays stable regardless of the source layout.
  relayMainModule = "index.js";

  # Bindings exposed to the relay Worker: the static-assets fetcher and the
  # per-room SQLite Durable Object namespace.
  assetsBinding = {
    name = "ASSETS";
    type = "assets";
  };

  tripMailbox = {
    bindingName = "TRIP_MAILBOX";
    className = "TripMailbox";
    migrationTag = "v1";
  };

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

        bindings = [
          assetsBinding
          {
            name = tripMailbox.bindingName;
            type = "durable_object_namespace";
            class_name = tripMailbox.className;
          }
        ];

        # Preserve Wrangler-managed secrets (e.g. MCP_TOKEN_SECRET) across deploys.
        keep_bindings = [ "secret_text" ];

        # Creates the Durable Object class on the first deploy. The provider
        # omits an already applied migration from later uploads.
        migrations = {
          new_tag = tripMailbox.migrationTag;
          new_sqlite_classes = [ tripMailbox.className ];
        };
      }
    else
      { };
in
{
  resource = {
    # Workers static-assets script for Waybook. With enableRelay = false the
    # script has no Worker module and every request is served from assets,
    # matching the run-planner and nvim-web-demo deployments; with
    # enableRelay = true the same script also hosts the blind mailbox.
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
  };
}
