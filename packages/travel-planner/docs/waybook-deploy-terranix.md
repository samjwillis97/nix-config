# Deploy Waybook with Terranix

Waybook deploys as one Cloudflare Workers static-assets script at
`waybook.<zone>` (`waybook.williscloud.org` for the repository zone). The
repository wiring sets `enableRelay = true` and supplies the Nix-built relay
bundle, so the same script and domain serve the PWA, WebMCP tools and local MCP
bridge plus the $0/month blind mailbox and hibernatable SQLite Durable Object
relay for live multi-device E2E encrypted sync. Setting
`enableRelay = false` deploys the assets alone and runs no Worker code.

[`terranix/waybook.nix`](../../../terranix/waybook.nix) declares only
`cloudflare_workers_script.waybook` and
`cloudflare_workers_custom_domain.waybook`. It relies on the Cloudflare
provider and S3 backend declared by
[`terranix/cloudflare.nix`](../../../terranix/cloudflare.nix). Provider 5.30 or later
is required: earlier versions re-send the applied Durable Object migration, so
every deploy after the first fails with error 10079.

## Current wiring in flake.nix

The `cloudflare` Terranix configuration in [`flake.nix`](../../../flake.nix) already
imports the module and passes the site package, the Nix-built relay bundle and
`enableRelay = true`:

```nix
terranix.terranixConfigurations.cloudflare = {
  modules = [
    ./terranix/cloudflare.nix
    ./terranix/waybook.nix
  ];

  extraArgs = {
    inherit stateSettings;
    inherit (self) cloudflareHosts;
    nvimWebDemoSite = self.packages.aarch64-linux.nvim-web-demo-site;
    runPlannerSite = config.packages.run-planner;
    travelPlannerSite = config.packages.travel-planner;
    # Pure store path built by packages/travel-planner passthru.relayWorker.
    relayWorkerBundle = config.packages.travel-planner.relayWorker + "/index.js";
    enableRelay = true;
    cloudflareSettings = {
      accountId = "...";
      zoneId = "...";
      zoneName = "williscloud.org";
    };
  };

  workdir = ".terranix/cloudflare";
  # existing terraformWrapper stays unchanged
};
```

Module arguments:

| Argument            | Meaning                                             |
| ------------------- | --------------------------------------------------- |
| `travelPlannerSite` | Built site served as static assets                  |
| `enableRelay`       | Enable `/ws/*` and `/api/relay/*` Worker routes     |
| `relayWorkerBundle` | Path to the bundled ESM Worker; hashed at plan time |

The subdomain (`waybook`) and compatibility date are constants in the module.

With `enableRelay = false`, `run_worker_first = false` and the script has no
`main_module`, keeping every request on the free static-assets path. With
`enableRelay = true` and a non-null bundle, `waybook.nix` adds
`main_module = "index.js"`, the `ASSETS` and `TRIP_MAILBOX` Durable Object
bindings (`class_name = "TripMailbox"`), and migration
`new_tag = "v1"` creating `new_sqlite_classes = [ "TripMailbox" ]`.

## Relay bundle built by Nix

`packages/travel-planner/default.nix` exposes
`passthru.relayWorker`, a derivation that bundles `relay/worker.ts` plus
`src/syncProtocol.ts` with the package's locked `esbuild` into
`$out/index.js`. The relay uses only native Web Crypto, standard WebSocket and
Durable Object SQLite; there are no new npm dependencies and no Node-only
imports. The bundle runs esbuild with:

```sh
esbuild relay/worker.ts \
  --bundle \
  --format=esm \
  --platform=neutral \
  --target=es2022 \
  --outfile=$out/index.js
```

The resulting ESM module exports `default` (the Worker fetch handler) and
`TripMailbox` (the Durable Object class). Keep other exports out of
`relay/worker.ts`: the runtime refuses to start a Worker with named exports that
are not handlers or classes. Build and inspect it with:

```sh
nix build .#travel-planner.relayWorker
node --input-type=module -e '
  const mod = await import(process.argv[1]);
  console.log(Object.keys(mod).sort().join(","), typeof mod.default.fetch);
' "$PWD/result/index.js"
```

`flake.nix` points `relayWorkerBundle` at
`config.packages.travel-planner.relayWorker + "/index.js"` which
the provider reads through `content_file`. `content_sha256` changes with the relay
source or protocol.

## Plan safely (read-only)

`plan` reads the shared S3 state and Cloudflare API and writes nothing to
Cloudflare or the state object. It needs a Cloudflare API token (from
`CLOUDFLARE_API_TOKEN` or an active OpenBao session at
`kv/ci/cloudflare-plan/cloudflare`) and AWS credentials that can read the
state bucket. Never print either credential.

```sh
export BAO_ADDR="https://teeny.tailfba7c.ts.net"
export AWS_PROFILE=<profile-that-can-read-the-state-bucket>
export NVIM_WEB_DEMO_REPO_HISTORY=$(packages/neovim/web-demo/scripts/repo-history.sh "$(mktemp -d)/history")

nix run --impure .#cloudflare.plan -- -input=false -lock=false -no-color
```

`-lock=false` keeps the plan from writing a lock object. Review the diff: the
first deploy adds `cloudflare_workers_script.waybook` and
`cloudflare_workers_custom_domain.waybook`; subsequent relay updates change the
same script with the new bundle hash, `ASSETS` and `TRIP_MAILBOX` bindings and
the `new_tag = "v1"` migration while leaving the custom domain attached.
Confirm no pre-existing DNS record exists for `waybook.williscloud.org`,
because Cloudflare creates the custom-domain record itself. Do not run `apply`
or `destroy` from a review step; apply is a separate reviewed action, as
described in the [Terranix guide](../../../terranix/README.md).

## Enable live multi-device sync on waybook.williscloud.org

1. Build the pure relay bundle and confirm it exports `default` and
   `TripMailbox`:

   ```sh
   nix build .#travel-planner.relayWorker
   test -s result/index.js
   ```

2. Run the read-only plan above and review that
   `cloudflare_workers_script.waybook` includes `main_module = "index.js"`,
   `run_worker_first = [ "/ws/*", "/api/relay/*" ]`, the `ASSETS` and
   `TRIP_MAILBOX` bindings and migration `new_tag = "v1"`, and that
   `cloudflare_workers_custom_domain.waybook` targets
   `waybook.williscloud.org`.

3. Apply through the reviewed deployment path: merge to `main`. The merge applies
   immediately unless the `cloudflare-apply` GitHub environment has a required
   reviewer, so check that setting first. The break-glass command is:

   ```sh
   nix run --impure .#cloudflare.init -- -input=false
   nix run --impure .#cloudflare.apply -- -input=false -auto-approve -no-color
   ```

4. Verify the Worker health endpoint and the synced site:

   ```sh
   curl -fsS https://waybook.williscloud.org/api/relay/health
   # {"ok":true,"mode":"blind-mailbox","protocol":1}
   ```

5. Open `https://waybook.williscloud.org`, create or open a trip, choose
   **Share → Enable live sync & create link**, and open the
   `#share/<tripId>/<key>` link on a second device. Both devices should connect over `wss://waybook.williscloud.org/ws/<roomId>`
   and exchange encrypted edits through the blind mailbox; the key stays
   in the URL fragment and never reaches Cloudflare.

If the plan shows any change to existing tunnel or DNS resources, stop and
investigate before applying; those resources are independent of Waybook.

## Cloudflare free-tier cost summary

| Component                  | Free allowance (2026)                                                              | Waybook cost                               |
| -------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------ |
| Static asset requests      | Free and unmetered                                                                 | $0/month; assets-only mode uses no Worker  |
| Worker invocations         | 100,000 requests/day, reset 00:00 UTC; only `/ws/*` and `/api/relay/*` invoke code | Typical couple edits ~200–2,000 req/day    |
| Durable Objects (SQLite)   | 100,000 req/day, 13,000 GB-s/day, 5M row reads/day, 100k row writes/day, 5 GB      | Hibernated sockets add no duration charges |
| Custom domain, DNS and TLS | Included with Workers                                                              | $0/month                                   |

Hibernatable WebSockets keep idle Durable Objects off the duration meter:
runtime ping/pong does not wake the object, outgoing WS messages are not
billed, and incoming messages are billed at 20:1 (100 incoming = 5 requests).
A 1,000-edits/day couple stays under roughly 2% of the daily request budget,
so static PWA plus blind mailbox remains $0/month. Exceeding the free quotas
requires Workers Paid ($5/month minimum plus usage); no TURN, WebRTC or Nostr
bill exists in this deployment.

## E2E security notes

- The document key stays in the URL fragment (`#share/<tripId>/<key>`). Browsers
  never include the fragment in the HTTP request line, so Cloudflare, the
  Worker and the Durable Object never receive the key or plaintext trip data.
  Clients read `location.hash` locally and strip or store the fragment on the
  device as appropriate.
- Every edit and snapshot is encrypted in the browser with AES-256-GCM
  via Web Crypto (unique 12-byte nonce, AAD binding room, device and epoch).
  The Durable Object stores only `(seq, ciphertext, created_at)` and minimal
  metadata; Cloudflare sees room metadata, ciphertext sizes, timing and IPs,
  not itinerary contents.
- A lost key means ciphertext is unrecoverable; support key backup/export and
  device enrollment before sharing. A leaked invite link is a bearer
  capability: rotate the key and room ID, then re-encrypt; old ciphertext once
  exposed remains decryptable with the old key.
- Keep the local stdio MCP server and localhost bridge local. WebMCP runs
  in-tab with no backend or OAuth. Never log plaintext, keys or decrypted
  updates in the Worker or Durable Object.
- Local IndexedDB and JSON export remain the fallback if the Cloudflare
  account or relay is unavailable; the blind mailbox is a single-operator
  dependency, not a five-nines promise.
