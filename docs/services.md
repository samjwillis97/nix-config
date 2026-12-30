# Stateful services and access boundaries

This guide covers the service paths where a rebuild is not the same thing as a
restore: the Supernote private cloud and its event bridge, the local ingress and
Cloudflare Tunnel boundary, the stateful Actual and media modules, Tailscale,
and the container entry points used by hosts. It is deliberately selective
rather than a list of every enabled service or listener.

For the browser-controlled coding-agent runner on `teeny`, see the
[Amp runbook](amp.md). The runner is separately gated from the package-only Amp
option and shares a Nix daemon, credentials, and network with its threads.

For the self-hosted Buildkite CI agents on `teeny`, see the
[Buildkite agent runbook](buildkite.md). The agents use a SOPS-backed token and
run directly on the host with the same shared Nix daemon.

For the `teeny`-only log store and read-only probe PoC, see the
[observability runbook](observability.md). It covers VictoriaLogs, the
read-only MCP server, the `probe` broker, the automatic triage dispatcher, and
the thread dedupe policy.

The source of truth is always the effective host configuration. Reusable modules
live in [`nixos-modules/`](../nixos-modules/), and host-specific choices live in
[`nixos-hosts/`](../nixos-hosts/). A host's `default.nix` can override module
defaults, so do not copy a hostname, route, port, image tag, or container name
from an old deployment into a maintenance command.

## Find the effective configuration first

Set the flake configuration key explicitly, then inspect only the options needed
for the operation. These commands print configuration, not decrypted secret
contents:

```sh
host_name="${NIXOS_HOST:?set NIXOS_HOST to a nixosConfigurations key}"

nix eval --json ".#nixosConfigurations.${host_name}.config.my.supernote"
nix eval --json ".#nixosConfigurations.${host_name}.config.my.supernoteBridge"
nix eval --json ".#nixosConfigurations.${host_name}.config.my.supernoteReceiver"
nix eval --json ".#nixosConfigurations.${host_name}.config.my.ingress"
nix eval --json ".#nixosConfigurations.${host_name}.config.my.cloudflared"
nix eval --json ".#nixosConfigurations.${host_name}.config.virtualisation.oci-containers.backend"
nix eval --json ".#nixosConfigurations.${host_name}.config.virtualisation.oci-containers.containers"
```

Use the evaluated `dataDir`, `databaseInitScript`, `databaseUser`,
`networkName`, `httpPort`, HTTPS settings, and secret _names_ when planning a
Supernote operation. The container and systemd names come from the effective
OCI container declarations and generated units. Confirm the runtime and names
on the machine before using `systemctl` or the container CLI:

```sh
systemctl list-unit-files --type=service
```

Never print or put secret values in a Nix expression, shell history, or a
maintenance transcript. The [secrets guide](../secrets/README.md) explains
SOPS identities, runtime secret paths, rekeying, and machine bootstrap.

## Supernote private cloud

The implementation is [`nixos-modules/supernote/default.nix`](../nixos-modules/supernote/default.nix).
Enabling `my.supernote` also enables the repository's container support and
defines a private container network, MariaDB, Redis, a note-conversion
container, and the application container. The application depends on the
other three containers. Persistent bind mounts are all below `my.supernote.dataDir`;
the module creates separate areas for MariaDB, Redis, application data, and
Supernote working data (`sndata`, including recycle, conversion, log, and
certificate directories).

The host configuration must import a Supernote secret module and map
`my.supernote.secrets.mysqlRootPassword`, `mysqlPassword`, and `redisPassword`
to names declared in `config.sops.secrets`. The module asserts that all three
names exist. At activation, sops-nix renders the values into a protected
runtime environment file and changes to that template restart the Supernote
containers. This is why the values belong in SOPS rather than in Nix source or
an image environment committed to the store.

### Bootstrap is not migration

For a first deployment, `databaseInitScript` defaults to the bundled
[`supernotedb.sql`](../nixos-modules/supernote/supernotedb.sql). The host file is
mounted read-only at the fixed path
`/docker-entrypoint-initdb.d/supernotedb.sql` inside the MariaDB container. The
MariaDB image consumes that directory only while initializing an empty bound
data directory. Rebuilding the NixOS system, recreating a container, or
restarting the application does **not** cause the script to be replayed against
an already initialized database.

The checked-in SQL is a bootstrap/schema snapshot. It creates tables and seed
rows, but it also contains cleanup and schema-changing statements, including
`TRUNCATE`, `DELETE`, and `ALTER TABLE`. It is therefore not a general-purpose
migration runner and is not a backup. In particular:

- Do not remove or rename the MariaDB data directory just to force initialization.
- Do not import the bootstrap file into a live database without a verified,
  restorable backup, a maintenance window, and a deliberate review of the SQL.
- Do not assume that an application image upgrade automatically migrates the
  database. No repository-owned Supernote migration or restore automation is
  declared here; follow the application/vendor procedure for an upgrade and
  record the result.
- Treat the database, Redis state, application data, and note files as one
  recovery set unless the vendor documents a safe way to rebuild one component.

When an existing deployment is missing a schema or a deliberate repair requires
reapplying the checked-in SQL, first stop writes and make an independent backup.
Use values from the effective configuration rather than assuming the example's
runtime, names, or database name:

```sh
container_runtime="${CONTAINER_RUNTIME:?set to the configured OCI runtime}"
database_container="${SUPERNOTE_DATABASE_CONTAINER:?set to the effective MariaDB container name}"
database_name="${SUPERNOTE_DATABASE_NAME:?set to the effective database name}"
database_init_path="${SUPERNOTE_DATABASE_INIT_PATH:-/docker-entrypoint-initdb.d/supernotedb.sql}"
service_unit="${SUPERNOTE_SERVICE_UNIT:?set to the generated Supernote application service unit}"

sudo systemctl stop "$service_unit"
sudo "$container_runtime" exec "$database_container" sh -c \
  'mariadb -uroot -p"$MYSQL_ROOT_PASSWORD" "$1" < "$2"' \
  sh "$database_name" "$database_init_path"
sudo systemctl start "$service_unit"
```

The password expansion in the command occurs inside the database container,
where the module's secret environment is available; it is not read from the
host shell. The path supplied as `database_init_path` is the path _inside_ the
container. If a custom `databaseInitScript` is configured, the module still
mounts it at that in-container path. Verify service logs and application
behavior after the operation; a successful SQL command alone does not prove
that existing application data is consistent.

This preserves the existing module contract, but `-p"$MYSQL_ROOT_PASSWORD"`
expands the password in the MariaDB client process arguments inside the
container while the command runs. Perform the repair only on a trusted host;
if an approved MariaDB client credential-file mechanism is available, prefer it
over exposing a password in process listings. Never put the actual password in
the host command line or shell history.

### Data and backup boundaries

`my.supernote.dataDir` is the storage boundary to preserve across a rebuild or
host replacement. The module bind-mounts the application state below that
option and creates the working directories below; the certificate directory can
be overridden, and direct certificate/key files can be mounted instead:

The important paths (shown as text, not commands) are:

- `${data_dir}/mariadb`
- `${data_dir}/redis`
- `${data_dir}/supernote_data`
- `${data_dir}/sndata/recycle`
- `${data_dir}/sndata/convert`
- `${data_dir}/sndata/logs/app`
- `${data_dir}/sndata/logs/cloud`
- `${data_dir}/sndata/logs/web`
- `${data_dir}/sndata/cert` (the default `certificateDirectory`)

Backing up the whole data directory is less error-prone than selecting one
subdirectory. A filesystem copy of a live MariaDB directory is not automatically
a consistent database backup; use a MariaDB-consistent dump or snapshot
procedure, and coordinate it with application writes. Preserve the Redis data
and application/note bind mounts as well unless a tested vendor recovery plan
says they can be rebuilt. Preserve certificates and keys separately when they
are supplied through SOPS or another path rather than the data directory.

The repository does not schedule, upload, verify, or restore these backups.
Before deleting a data directory, changing database images, changing the
Supernote schema, or replacing a machine, confirm that a backup can be read and
that the required SOPS identities and secret files are also recoverable. A
copy of `supernotedb.sql` can recreate the baseline schema; it cannot recreate
users, note metadata, files, Redis state, credentials, or other live data.

If custom Supernote HTTPS is enabled, `https.domain` requires a certificate and
key. The module accepts either a certificate/key pair supplied as SOPS-decrypted
files or a certificate directory containing the configured certificate and key
names; setting only one of the pair is rejected. The local ingress route uses
the configured HTTP origin, so enabling the container's separate HTTPS mapping
does not by itself create a public route.

### EPUB CSS injection in the INBOX

With `my.supernote.epubCss.enable`, a timer runs
[`supernote-epub-css`](../packages/supernote-epub-css/default.nix) every
`epubCss.interval` (default `2min`) over
`${dataDir}/supernote_data/*/Supernote/INBOX/*.epub`. Each EPUB gets
`epubCss.css` (default `html, body { font-size: 16pt; }`) added as a
stylesheet referenced from every content document, with a manifest entry in
the OPF. A marker member inside the archive (`META-INF/supernote-css-auto`)
makes reruns idempotent; each write is a temporary file plus an atomic
rename, and a zip that is still being written by the sync service is simply
retried on the next run.

Rewriting an EPUB alone is not enough for the change to reach devices: the
service tracks every file's md5 and size in the `f_user_file` table, and
device synchronisation compares against those values. The tool therefore
also updates the matching row, matching the row by the content hash it read
before rewriting so duplicate file names stay unambiguous, using the
database credentials from the SOPS environment file mounted read-only into
the MariaDB container. The password is expanded by the container's shell and
never appears in a host process argument. A missing or ambiguous row is
logged as a warning in the journal and retried on later runs; rewrites that
happened while the database was unreachable are repaired the same way.

Test the behaviour without touching the live tree by running the package
with `--dry-run`; the package's own tests run as
`supernote-epub-css.tests`.

## Supernote Open Private Cloud pilot

The pilot module is
[`nixos-modules/supernote-opc/default.nix`](../nixos-modules/supernote-opc/default.nix).
It runs the community
[Open Private Cloud for Supernote](https://github.com/allenporter/supernote)
server, a Python/asyncio and SQLite implementation of the same private cloud
protocol, as a single container. It exists for evaluation against the vendor
stack above: the two run in parallel with separate data directories and ports,
and the vendor stack stays deployed untouched as the rollback. Do not enable
both modules for the same device's sync traffic at the same time; the device
points at exactly one server (Settings → Sync → Private Cloud).

The module is opt-in through `my.supernoteOpc`. The container maps HTTP to a
loopback host port (`httpPort`, default `19081`) and, with `mcp.enable`, the
MCP server to a second loopback port (`mcpPort`, default `18081`). With
`ingress.enable` the module adds an upstream ingress route with WebSocket
proxying, because connected devices keep a live Socket.IO connection. Set
`domain` to the route's public hostname so the server writes `base_url` into
its `config.yaml`; the file itself is generated into
`${dataDir}/config/config.yaml` on every container start.

Everything the server persists lives in one bind mount at `my.supernoteOpc.dataDir`
(default `/var/lib/supernote-opc`): the SQLite database, the user files, and
`config/`. The container runs as UID 1000, and the tmpfiles rules create the
data directory with that owner. A backup is one
`sqlite3 /var/lib/supernote-opc/system/supernote.db '.backup ...'` snapshot
taken together with the user-data directory.

### Container image

[`packages/supernote-opc-image`](../packages/supernote-opc-image/default.nix)
builds the image from the release and dependencies locked in its `uv.lock`,
through `uv2nix`. Local fixes are patch files in the `patches` list.

The lock file is ours. Do not swap in upstream's `uv.lock`: upstream neither
tests nor ships it, and its `google-genai` version breaks Gemini requests.

The one current patch makes the login challenge `timestamp` an integer, as
the API spec says. Without it the "Send to Supernote" browser extension cannot
log in.

To upgrade, change both versions in `pyproject.toml`, refresh the lock file, and
compare upstream's `Dockerfile` with the image settings:

```sh
cd packages/supernote-opc-image
nix shell nixpkgs#uv nixpkgs#python313 -c uv lock --upgrade
```

Run the same command without changing versions to pick up dependency security
fixes; nothing updates this lock file automatically. A patch that no longer
applies fails the build; delete a patch once the new release includes the fix.

### Admin bootstrap

`bootstrap.enable` (default) registers the first account through the
`/api/user/register` endpoint with `adminEmail` and the password from the
SOPS secret named by `secrets.adminPassword` (declared in
[`secrets/supernote-opc/`](../secrets/supernote-opc/default.nix)). The first
user on an empty server becomes the administrator, and the server then closes
public registration. A successful registration drops
`${dataDir}/.admin-registered`, so the one-shot does not run again; delete
that marker to re-run against a fresh database. The registration is also a
no-op when the server reports that the user already exists. If
`bootstrap.enable` is false, register the first admin through the web UI on
first open instead, and manage the password outside SOPS.

### Gemini OCR and the LLM Wiki

`ai.gemini.enable` gives the server a Google Gemini API key from the SOPS
secret named by `ai.gemini.secret` (default `supernote-opc/gemini-api-key`).
The key reaches the container as `SUPERNOTE_GEMINI_API_KEY` through a second
rendered environment file, and the container restarts when the key changes.
With the key the server OCRs synced notebooks (so `get_notebook_transcript`
returns text), summarises them, and builds embeddings for semantic search. Use
a key from a project with a billing account: Gemini's free tier trains on API
data, and these are your handwritten notes.

`wiki.enable` turns on the opt-in LLM Wiki and requires `ai.gemini.enable`.
New notebook pages and tasks are compiled into a cross-linked Markdown wiki in
the background; agents read and edit it over MCP, and the Web UI **Wiki** tab
exports it as an Obsidian `.zip`. The compiler is capped by upstream's
`wiki.daily_token_budget` (200,000 tokens a day by default). Enabling the wiki
does not compile existing notebooks: start a backfill from the Wiki tab
(`#/wiki`) and check the Diagnostics panel's dry-run on a notebook before
trusting the output. Notebooks that synced before OCR was on may need to be
reprocessed from the Web UI.

`secrets/supernote-opc/default.nix` declares all of its keys
(`supernote-opc/admin-password`, `supernote-opc/gemini-api-key` and
`supernote-opc/webhook-secret`) whenever the module is imported, as the media
secrets do. Every key must exist in `secrets/supernote-opc/secrets.yaml`
(`nix develop -c sops secrets/supernote-opc/secrets.yaml`) before the host
deploys, even for features that are off, or sops-nix fails when it activates
the missing secret.

### Webhook notifications

`my.supernoteOpc.webhooks.enable` makes the server POST a signed webhook when a
notebook page has been processed. `url` is the receiver, `events` selects the
events to deliver, and `secret` names the SOPS secret used to sign them
(default `supernote-opc/webhook-secret`). The receiver is the
[Supernote bridge](#supernote-bridge), which runs on the host rather than in the
OPC container.

The container reaches the host through Podman's bridge gateway. On the default
Podman network that is normally `10.88.0.1`, so the expected URL is
`http://10.88.0.1:18090/webhook`; confirm the gateway on the host
(`podman network inspect podman`) before relying on it. A non-default network,
a custom bridge name, or a changed bridge port makes that address wrong, and
the URL must match the bridge's `firewallInterface`, `listenAddress`, and
`port`. This end-to-end path is expected to be confirmed by a later integration
test; it is not exercised by the module evaluation.

OPC signs the request with the webhook secret and the bridge verifies it with
the same value. Generate one value with `openssl rand -hex 32` and put it in
`supernote-opc/webhook-secret`; the bridge's default `webhookSecretFile` points
at that same SOPS secret. Do not configure a second, different value on either
side.

### Pilot procedure

Run these in order and stop at the first surprise; the vendor stack keeps
serving until the device is repointed:

1. Create `secrets/supernote-opc/secrets.yaml` with the
   `supernote-opc/admin-password` key (`sops` on a machine whose identity is
   in the file's creation rule).
2. Review and apply the ingress route through the Terranix Cloudflare change
   (the tunnel hostname follows the route, so the DNS record and tunnel
   ingress are part of that plan).
3. Enable the module on the host, deploy, then verify: the web UI loads over
   the ingress domain, the admin account registered, and a test notebook
   round-trips.
4. Point the device at the new server and confirm a real sync. Until that
   sync is confirmed, the device is still on the vendor stack.
5. When the pilot is accepted, stop the vendor containers on a later change
   and archive their data directory. When it is rejected, delete the pilot's
   data directory and the route, and leave the vendor stack as it was.

Seeding matters before step 4: the device only re-uploads what it holds
locally, so files that exist only in the vendor cloud (agent-pushed EPUBs,
recycle-bin items) need to be uploaded to the pilot server first, and the
device should complete a full sync on the vendor stack before being
repointed.

## Supernote bridge

The bridge module is
[`nixos-modules/supernote-bridge/default.nix`](../nixos-modules/supernote-bridge/default.nix).
It runs the Go `supernote-bridge` service from
[`packages/supernote-bridge`](../packages/supernote-bridge), which receives
Open Private Cloud's signed webhook and catches up the server's event log from
a saved cursor. For each `note.processing_completed` event in a notebook under
a watched folder it reads the page transcript through OPC's MCP tools and asks
the configured LLM to extract tasks and events one page at a time. Tasks are
written back to Supernote To-Do through OPC; events are written to a Fastmail
CalDAV calendar. A periodic job mirrors completion state between OPC tasks and
a Fastmail VTODO list in both directions. A task or event carries only the
model's own detail as its notes, never the raw handwriting, and a reminder adds
the line `From Supernote: NOTEBOOK, page N` (without the notebook name when OPC
cannot list it).

Items the model is less sure of than `minConfidence` are not written. They are
appended as one JSON object per line to `proposals.jsonl` in the state
directory (`/var/lib/supernote-bridge/proposals.jsonl`), so they can be
reviewed without writing to the device. The file is created with mode `0600`.
Each record carries the notebook path, page number and page ID, item kind,
text, quote, timing fields, chosen task group, confidence, why it was held
back, and the model's reason. There is no dry-run mode: everything at
or above the threshold is written as soon as its page is processed, and a page
is only reprocessed when its text changes. OPC re-reads the handwriting of a
notebook each time the device syncs it, and the new reading often differs
slightly, so the bridge stores the text it last processed and compares words
rather than hashes: dropped bullets, punctuation, spacing and small misreadings
are ignored, while a new word, a removed-and-replaced word, or any change to a
number, day, month, or time counts as an edit. Text that is only deleted is not
an edit, so a page you crossed something out of is not processed again. When
`llm.baseUrl` is unset, inference is disabled and the bridge logs completed
notebooks only. When `caldav.user` is null, CalDAV is disabled: tasks still go
to OPC, but events and task sync are skipped.

The webhook crosses from the OPC Podman container to the host. The server binds
`listenAddress`:`port` (default `0.0.0.0:18090`) and the module opens that TCP
port only on `firewallInterface` (default `podman0`), so the container can
reach it while the LAN and Tailscale cannot. The wildcard bind is deliberate:
Podman's bridge interface may not exist yet when the unit starts, and binding
its address directly would fail the first start. Do not replace the firewall
restriction with a LAN-wide rule. If Podman's bridge has another name, set
`firewallInterface`; `null` leaves the port closed when another rule already
permits the traffic. The `supernote-bridge-opc` VM check exercises the real
container-to-host webhook path.

The module passes OPC's MCP endpoint (`opcMcpUrl`, default
`http://127.0.0.1:18081/mcp`) and the watched OPC folders (`watchPrefixes`,
default `[ "/NOTE" ]`). Every `.note` file at any depth under a watched prefix
is processed, so timestamp-named quick notes need no configuration. Leading
slashes are optional. The old `/NOTE/Supernote Bridge.note` outbox is always
skipped, wherever a copy remains. `excludePaths` (default empty) omits exact
notebook paths or whole folders beneath a watched prefix. Other options are
`caldav.url` (default `https://caldav.fastmail.com`), `caldav.user`,
`calendarName` (default `Supernote`), `taskListName` (default
`Supernote Tasks`), `timezone` (default `Australia/Sydney`), `minConfidence`
(default `0.7`, must be in `(0, 1]`), `taskSyncInterval` (default `2m`; `0`
disables polling), `logLevel` (default `info`), and the optional
`reconcileInterval` catch-up interval.

### Device and agent API

`my.supernoteBridge.api.enable` (default) serves an authenticated JSON API on a
loopback listener (`127.0.0.1:api.port`, default `18091`). It is separate from
the webhook listener on `port`/`18090`, which stays open only on Podman's
bridge. `api.ingress.enable` adds the
`supernote-bridge` ingress route; `api.domain` supplies its public hostname
(for teeny, `supernote-bridge-teeny.williscloud.org`). The ingress route is off
by default and enabled in `nixos-hosts/teeny/default.nix`.

The device token can list and decide reviews and create or list requests. The
agent token can register and supersede reviews, read decisions, and claim or
close requests. Both tokens are read from SOPS at runtime and compared in
constant time.

Reviews move `pending` to `approved` or `changes_requested` on a device
decision. Approval is final even when the document has annotations. An agent
supersedes a pending or `changes_requested` review with a higher version: the
old review becomes `superseded`, and the new one starts `pending`.

Requests start `open`, become `claimed` by one agent, and close `done` or
`failed`. A second claim gets HTTP 409. Only the agent string used at claim time
can close the request. Page requests carry a 1-based page; notebook requests
carry no page. Wiki requests are created by the bridge for the weekly steward
and carry no device path, file, or page.

The bridge maps device paths to OPC paths: `/storage/emulated/0/Note/...` to
`/NOTE/Note/...`, `/storage/emulated/0/Document/...` to
`/DOCUMENT/Document/...`, `/storage/emulated/0/MyStyle/...` to
`/NOTE/MyStyle/...`, and `/storage/emulated/0/INBOX/...`, `EXPORT`, and
`SCREENSHOT` to their same-named OPC root folders. Other device root folders
keep their path below `/`. File IDs are resolved with OPC `list_files` when
available; an unresolved request is still recorded with an empty `file_id`.

Endpoints:

- `GET /api/v1/reviews` and `GET /api/v1/reviews/{id}` (device and agent)
- `POST /api/v1/reviews` (agent), with optional `supersedes`
- `POST /api/v1/reviews/{id}/decision` (device), body `decision` and optional `note`
- `GET /api/v1/requests` and `GET /api/v1/requests/{id}` (device and agent)
- `POST /api/v1/requests` (device), body `device_path`, `scope`, `page`, optional `instruction`; `scope` is `page`, `notebook`, or `wiki`, and a wiki request omits the device path and page
- `POST /api/v1/requests/{id}/claim`, `/done`, `/failed` (agent)

The device front end is [`packages/supernote-plugin`](../packages/supernote-plugin/README.md),
a Supernote NOTE/DOC plugin built with the official React Native SDK. It uses
the device token only and stores that token and the API URL in its private
plugin directory. Build it with `nix run .#supernote-plugin -- ./dist`; the
output is `./dist/supernote-plugin.snplg`. The plugin's README has the
on-device test checklist.

### Outbound webhooks

The bridge writes one durable outbox event in the same SQLite transaction as
each review or request change, then a dispatcher delivers it to every configured
subscriber. Event types are `request.created`, `review.created`,
`review.decided`, `request.claimed`, `request.completed`, and `request.failed`.
`review.decided` carries `approved` or `changes_requested` in `item.status`.

The body is small and contains no instruction, note, or document text:

```json
{
  "id": "evt_...",
  "type": "review.created",
  "time": "2026-12-06T12:00:00Z",
  "item": { "id": "rev_...", "kind": "review", "status": "pending" }
}
```

Each POST carries `X-Supernote-Bridge-Signature: sha256=<hex>`,
`X-Supernote-Bridge-Timestamp: <unix-seconds>`, and
`Idempotency-Key: <event id>`. The signature is HMAC-SHA256 over
`<timestamp>.<raw body>` with the subscriber secret. Delivery is at least once;
subscribers deduplicate by event ID and fetch details from
`GET /api/v1/reviews/{id}` or `GET /api/v1/requests/{id}` with the agent token.

Delivery retries with exponential backoff for about an hour, honours
`Retry-After` on 429 and 5xx, and delivers to subscribers concurrently. Failures
are logged with the subscriber name and event ID only. This fits Amp's
`amp.createWebhook` limit of 1 MB per POST, 10 burst and 10 per minute: the
event is tiny and a 429 is retried rather than dropped. Configure subscribers
under `my.supernoteBridge.webhooks.subscribers`; each entry names two SOPS
secrets (`urlSecret` and `secretSecret`) rather than putting the URL or secret
in the Nix store. The list may be empty.

### Receivers

Two receivers consume these events, and the bridge delivers to both:

- The Amp receiver is the project plugin at
  [`.amp/plugins/supernote-bridge.ts`](../.amp/plugins/supernote-bridge.ts). It
  starts an Amp orb thread for a new request, and posts a decided review into
  the thread whose URL registered the review. The plugin must run in an
  unarchived thread: archiving that thread makes its webhook URL unavailable and
  pauses queued deliveries until the thread is restored.
- The OpenCode receiver is the [`my.supernoteReceiver`](#opencode-receiver)
  service on `personal-desktop`. OpenCode v2 has no inbound webhook API, and its
  HTTP API is behind Basic Auth, so this standalone service receives the signed
  delivery and asks the OpenCode server to create or prompt a session.

Both take verification, the SQLite deduplication store, and dispatch from the
shared core at
[`packages/supernote-receiver/src/core`](../packages/supernote-receiver/src/core/index.ts).
The Amp plugin imports that core by relative path and re-exports its existing
names, so its prompts, thread URL, and `~/.local/state/amp-supernote-bridge/`
event store are unchanged. The receivers differ only in the identity they write
into the bridge, the prompt wording, and how they start an agent.

#### Subscriber event filters

`my.supernoteBridge.webhooks.subscribers.<name>.events` restricts a subscriber
to the event types it lists. Unset is the default and keeps today's behaviour:
every subscriber receives every event. An unknown type is a configuration
error. With more than one subscriber the module asserts that at most one
receives `request.created`, because two agents would otherwise start sessions
for one request. The list cannot be empty; to silence a subscriber, remove its
block instead.

Both receivers act only on `request.created` and `review.decided`; the other
types are logged. So the usual multi-receiver split is one subscriber with
`events = [ "request.created" "review.decided" ]` and the other with
`events = [ "review.decided" ]`.

### OpenCode receiver

The module is
[`nixos-modules/supernote-receiver/default.nix`](../nixos-modules/supernote-receiver/default.nix)
and the code is
[`packages/supernote-receiver/src/opencode`](../packages/supernote-receiver/src/opencode).
It runs the `supernote-opencode-receiver` binary from
[`packages/supernote-receiver`](../packages/supernote-receiver/default.nix) as a
dynamic user with a systemd `StateDirectory`; the deduplication database is
`/var/lib/supernote-receiver/webhook-events.sqlite`. It serves `POST /webhook`
and `GET /healthz` (everything else is 404), rejects a body over 1 MiB with 413,
and bounds one delivery at 30 seconds. Handled, duplicate, and rejected
deliveries return 200; a claim conflict or handler failure returns 503 so the
bridge retries. The state directory is disposable in the same way as the Amp
store: losing it loses only the duplicate record.

The receiver runs beside `opencode-server`, normally on `personal-desktop`, and
authenticates to that server as user `opencode` with the password from
`serverPasswordFile`. The bridge runs on `teeny`, so `teeny` posts across the
tailnet to `http://<personal-desktop-tailscale-name>:18093/webhook`. That needs
`listenAddress = "0.0.0.0"`; reachability comes from `my.tailscale` trusting
`tailscale0`, so keep `openFirewall` off (the default) or the LAN is exposed
too. `bridgeApiUrl` is the bridge API the receiver fetches details from, for
teeny `https://supernote-bridge-teeny.williscloud.org`.

Identity is `opencode:session:<session id>`. The receiver writes that string as
a request's `agent` and a review's `origin`, and on a decision it accepts any
origin matching `^opencode:session:(ses[A-Za-z0-9_-]{1,128})$`, so a review
registered by an interactive OpenCode session also gets its decision. Everything
else, including Amp thread URLs and `request:<id>`, is logged and ignored.
Request sessions use the deterministic ids `ses_sn_<requestID>` and messages
`msg_sn_<eventID>`, so a redelivered event resumes the same session instead of
starting a second one.

For `request.created` the receiver fetches the request and does nothing unless
it is still `open`; otherwise it creates the session, records it against the
event, and prompts with `delivery: "steer"`. For `review.decided` it fetches the
review, acts only on `approved` or `changes_requested` with an origin it owns,
and prompts with `delivery: "queue"`; a session that no longer exists is logged
and counted as handled. Prompts never contain a secret. The agent's own
`SUPERNOTE_BRIDGE_AGENT_TOKEN` and `SUPERNOTE_BRIDGE_API_URL` come from the
OpenCode server's environment, which the receiver does not set.

#### Enabling it

The receiver needs the same signing secret the bridge uses, and the bridge agent
token, readable on `personal-desktop`. The names are the defaults for a
subscriber called `opencode`:

- `supernote-bridge/webhook-opencode-url` on `teeny`: the receiver URL, entered
  as `http://<personal-desktop-tailscale-name>:18093/webhook`.
- `supernote-bridge/webhook-opencode-secret`: one value used on both hosts, as
  the bridge's signing secret and the receiver's verification secret. Generate
  it with `openssl rand -hex 32`.
- `supernote-bridge/api-agent-token`: the bridge agent token, already declared
  for the bridge; the receiver loads a copy and the OpenCode server passes the
  same value to sessions.

These snippets are follow-up host changes, not part of the module commit.
`teeny` auto-deploys `main`, and its secret module declares a configured
subscriber's two names immediately, so add the encrypted values in the same
change as `subscribers.opencode` or activation fails on a missing secret.

`secrets/supernote-bridge/secrets.yaml` is currently encrypted only to `sam`,
`sam-wsl-personal`, and `teeny`. `personal-desktop` must be able to decrypt the
signing secret and the agent token before the receiver can start. Either add
`personal-desktop` to that creation rule in `.sops.yaml` and run
`sops updatekeys secrets/supernote-bridge/secrets.yaml`, or keep a copy of the
two values in a file encrypted to `personal-desktop` and point `sopsFile` at
that file instead. Adding the host to the shared rule also gives it every other
value in the file, including the LLM API key and the CalDAV password; choose the
separate file when that is too broad.

On `teeny`, give OpenCode new requests and leave Amp the decisions:

```nix
my.supernoteBridge.webhooks.subscribers = {
  amp = {
    urlSecret = "supernote-bridge/webhook-amp-url";
    secretSecret = "supernote-bridge/webhook-amp-secret";
    events = [ "review.decided" ];
  };
  opencode = {
    urlSecret = "supernote-bridge/webhook-opencode-url";
    secretSecret = "supernote-bridge/webhook-opencode-secret";
    events = [ "request.created" "review.decided" ];
  };
};
```

On `personal-desktop`, declare the two runtime files and enable the receiver.
The relative path in `sopsFile` assumes a host file under `nixos-hosts/`:

```nix
{ config, ... }:
{
  sops.secrets."supernote-bridge/webhook-opencode-secret" = {
    sopsFile = ../../secrets/supernote-bridge/secrets.yaml;
    restartUnits = [ "supernote-receiver.service" ];
  };
  sops.secrets."supernote-bridge/api-agent-token" = {
    sopsFile = ../../secrets/supernote-bridge/secrets.yaml;
    restartUnits = [ "supernote-receiver.service" ];
  };

  my.supernoteReceiver = {
    enable = true;
    bridgeApiUrl = "https://supernote-bridge-teeny.williscloud.org";
    listenAddress = "0.0.0.0";
    sessionDirectory = "/var/lib/opencode/workspace";
    webhookSecretFile = config.sops.secrets."supernote-bridge/webhook-opencode-secret".path;
    agentTokenFile = config.sops.secrets."supernote-bridge/api-agent-token".path;
    serverPasswordFile = config.sops.secrets."opencode-server-password".path;
    # model = "claude-agent/opus#medium";
  };
}
```

`sessionDirectory` is required and absolute; it is the working directory the
session starts in, so use one the OpenCode account owns. `model` is optional and
uses the `provider/model` or `provider/model#variant` form; unset means the
OpenCode server's default model. Do not name `anthropic/claude-opus-5-5` here:
the OpenCode server on `personal-desktop` does not have that model.

The OpenCode server also needs the bridge environment for the agent itself. Add
both lines to the `opencode-env` SOPS value on `personal-desktop` (it is a
`KEY=value` file); updating it restarts the server:

```dotenv
SUPERNOTE_BRIDGE_API_URL=https://supernote-bridge-teeny.williscloud.org
SUPERNOTE_BRIDGE_AGENT_TOKEN=<the supernote-bridge/api-agent-token value>
```

This puts the agent token in every OpenCode session's environment, which is how
those sessions register reviews and claim requests. Rotate it in both places:
the SOPS `api-agent-token` value and `opencode-env`.

Deploy `personal-desktop` first so the listener exists, then `teeny` so the
subscriber starts delivering. Verify the listener and then a real request:

```sh
curl -fsS http://127.0.0.1:18093/healthz
systemctl status supernote-receiver.service
journalctl -u supernote-receiver.service -f
```

The journal names the event, request, and session ids. It never logs the signing
secret or the agent token. A request created while the receiver is down is
retried by the bridge for about an hour. After that the request stays `open`; an
agent can still claim it from a normal session, and a wiki request is superseded
by the next weekly run. Re-delivery is safe because the session and message ids
are derived from the event.

#### Switching and rollback

Switching providers is moving `request.created` between the two `events` lists;
both keep `review.decided`. To roll back to Amp, give `amp` the two-element list
and `opencode` only `review.decided`, or remove the `opencode` subscriber block
as well (its secret values can stay). Keep the receiver enabled while an
OpenCode session still owns an open review or a claimed request; disabling it
stops decisions reaching that session.

The filter is applied when the bridge writes its outbox, so an event already
queued for the previous subscriber is still delivered once. The claim API is the
final guard: a late `request.created` can start a second agent, but only one can
claim the request and the other stops. Removing a subscriber fails its queued
deliveries immediately with `subscriber is no longer configured` instead of
retrying them.

There is no migration between providers:

- A review keeps the `origin` it was registered with. The decision event goes to
  both subscribers, but only the receiver that owns the origin acts; the other
  logs and ignores it. A review registered in an Amp thread is still decided
  there after the switch, and vice versa.
- A request already `claimed` stays with the agent that claimed it. That agent
  must close it with the same `agent` string; switching `request.created` only
  affects requests that are still `open`.
- An OpenCode session started before a rollback keeps running; stop it from the
  OpenCode server rather than relying on the webhook change.

### Weekly wiki steward

`my.supernoteBridge.wikiSteward.enable` (default) installs
`supernote-bridge-wiki.timer`, which runs every Sunday at 19:00 in
`my.supernoteBridge.timezone` (default `Australia/Sydney`). The timer has
`Persistent=true`, so a run missed while the host was off happens after the next
boot. Its oneshot service runs `supernote-bridge wiki`:

```sh
sudo systemctl status supernote-bridge-wiki.timer
sudo systemctl start supernote-bridge-wiki.service   # run one pass now
```

The command creates one request with `scope: "wiki"` in the same state database
and leaves it for the normal webhook dispatcher, so the subscriber that receives
`request.created` gets the same signed event as for a device request. If a wiki
request is already `open` or `claimed` and less than six days old, it creates
nothing and prints the existing request. A request older than six days is marked
`failed` with `superseded by the next weekly wiki run` and replaced, so an agent
thread that died mid-run cannot block later weeks. The timer is only installed
when at least one webhook subscriber exists; a request with no subscriber would
have no agent to deliver it.

The service reuses the bridge's environment, credentials, and state directory.
Like the task-sync one-shot units it stops the running bridge while it owns the
state database and dynamic user, then `OnSuccess=`/`OnFailure=` start the bridge
again so queued deliveries are sent. The admin command `supernote-bridge wiki`
accepts no flags and needs the same environment and at least one subscriber.

The request prompt tells the agent to follow the `wiki-steward` skill
([`home-modules/skills/wiki-steward/SKILL.md`](../home-modules/skills/wiki-steward/SKILL.md)),
loaded with the harness's skill tool where it has one. The skill fixes the wiki
in place through OPC's MCP wiki tools: it verifies that each cited note supports
the page citing it, creates missing topic or project pages when the `DAILY`
notebook was misfiled, and clears lint issues. It never edits `locked` or
`protected_prose` pages, never invents a claim without a cited note, never
deletes or merges pages, and never creates Supernote tasks because the compiler
reads tasks as wiki sources. A routine pass reports only a short result on the
closed request; a review EPUB is uploaded to `/INBOX/Agent` only when the user
must decide something.

### Fastmail setup

CalDAV requires a Fastmail plan that includes calendars. In Fastmail, create an
app password limited to **Mail, Contacts & Calendars**; do not use the account
password. Fastmail does not expose CalDAV tasks in its web interface, so the
task list is normally viewed in Apple Reminders (add Fastmail as a CalDAV
account), Thunderbird, or another CalDAV client. The bridge creates the
`calendarName` and `taskListName` collections when they do not exist.

### Bridge secrets and setup

The bridge uses six SOPS values. All of them must exist in their secrets file
before a host that imports the secret module deploys, whether or not the
matching feature is on (use a placeholder for one you are not using yet). Add
them with `nix develop -c sops`; do not
create or commit a plaintext YAML file:

- `supernote-opc/webhook-secret` in `secrets/supernote-opc/secrets.yaml`,
  shared with OPC. Generate it once with `openssl rand -hex 32` and use the
  same value in `my.supernoteOpc.webhooks.secret` (the default name).
- `supernote-bridge/opc-api-key` in `secrets/supernote-bridge/secrets.yaml`.
  Create the key in the OPC web UI under Settings, Access & API Keys; the
  bridge uses it for the event log and the task/file tools.
- `supernote-bridge/caldav-password` in the same file. Use the Fastmail app
  password. The bridge loads it only when `my.supernoteBridge.caldav.user` is
  set.
- `supernote-bridge/llm-api-key` in the same file. Use the key for the chosen
  model provider. The bridge loads it only when `my.supernoteBridge.llm.baseUrl`
  is set.
- `supernote-bridge/api-device-token` in the same file. A bearer token stored
  only on the Supernote device; it can list and decide reviews and create/list
  requests.
- `supernote-bridge/api-agent-token` in the same file. A bearer token given to
  agents and webhook consumers; it can do the agent side of both loops.

Webhook subscribers add two more SOPS values per subscriber, named by their
`urlSecret` and `secretSecret` options. For a subscriber named `amp`, the
defaults are `supernote-bridge/webhook-amp-url` and
`supernote-bridge/webhook-amp-secret`; the URL is secret because it acts as a
password. The secret module declares these names for every configured
subscriber, so only the encrypted values need adding. An `opencode` subscriber
adds `supernote-bridge/webhook-opencode-url` and
`supernote-bridge/webhook-opencode-secret`. The receiver on `personal-desktop`
needs copies of the signing secret and `supernote-bridge/api-agent-token` that
host can decrypt; see [Enabling it](#enabling-it).

```sh
nix develop -c sops secrets/supernote-opc/secrets.yaml
nix develop -c sops secrets/supernote-bridge/secrets.yaml
```

The new group's creation rule in `.sops.yaml` encrypts to the same recipients
as `secrets/supernote-opc` (`sam`, `sam-wsl-personal`, and `teeny`). The
`supernote-opc/webhook-secret` declaration belongs to the OPC secret module;
the bridge's default `webhookSecretFile` points at that generated path and the
module asserts it is declared. The bridge's own keys are declared by
[`secrets/supernote-bridge/default.nix`](../secrets/supernote-bridge/default.nix),
which declares all five unconditionally.

Import the bridge's secret module in the host, then enable both sides. The OPC
webhook options are described in
[the pilot section](#webhook-notifications). An example host block:

```nix
{ secretModules, ... }:
{
  imports = [ secretModules.supernote-bridge ];

  my.supernoteOpc.webhooks = {
    enable = true;
    url = "http://10.88.0.1:18090/webhook";
  };

  my.supernoteBridge = {
    enable = true;
    watchPrefixes = [ "/NOTE" ];
    # excludePaths = [ "/NOTE/Archive" ];
    api = {
      ingress.enable = true;
      domain = "supernote-bridge-teeny.williscloud.org";
    };
    webhooks.subscribers.amp = {
      # SOPS values, not Nix strings:
      urlSecret = "supernote-bridge/webhook-amp-url";
      secretSecret = "supernote-bridge/webhook-amp-secret";
    };
    caldav.user = "you@fastmail.com";
    calendarName = "Supernote";
    taskListName = "Supernote Tasks";
    timezone = "Australia/Sydney";
    minConfidence = 0.7;
    taskSyncInterval = "2m";
    llm = {
      # Example only: any OpenAI-compatible endpoint works.
      baseUrl = "https://openrouter.ai/api/v1";
      model = "anthropic/claude-sonnet-4";
      structuredOutput = "json_object";
    };
  };
}
```

Both the `caldav` and `llm` blocks are optional. `caldav.user` requires the
CalDAV app password secret; `llm.baseUrl` requires `llm.model`. OpenRouter is an
example, not a requirement. Provider URLs, model names, dates, and paths are
ordinary configuration; API keys are loaded as systemd credentials from the
SOPS runtime files and do not enter the Nix store.

### Initialising and checking

The service does not create Fastmail collections until it starts, and a typo in
the account or app password otherwise shows up as a failed unit. Run the
`init` and `doctor` subcommands first. They read the same environment as the
unit, including `%d` credential paths, so run them as a transient systemd unit
with the unit's environment and credentials copied from the SOPS runtime files.
Run this while the service is running, so any credential path that
`systemctl show` has already expanded still exists:

```sh
bridge=$(nix build --no-link --print-out-paths .#supernote-bridge)/bin/supernote-bridge

sudo systemd-run --wait --pipe --collect \
  --property=Environment="$(systemctl show supernote-bridge.service -p Environment --value)" \
  --property=LoadCredential=opc-api-key:/run/secrets/supernote-bridge/opc-api-key \
  --property=LoadCredential=webhook-secret:/run/secrets/supernote-opc/webhook-secret \
  --property=LoadCredential=caldav-password:/run/secrets/supernote-bridge/caldav-password \
  "$bridge" init
```

`init` ensures both collections exist and prints their names and hrefs.
`doctor` runs live checks against OPC MCP, CalDAV discovery, the event calendar,
the task list, and the LLM. Each step prints one `PASS name: detail` or
`FAIL name: detail` line and the command exits non-zero if any step fails. Use
the same `systemd-run` invocation with `doctor` instead of `init`, adding
`--property=LoadCredential=llm-api-key:/run/secrets/supernote-bridge/llm-api-key`
when the LLM is configured. Include only credentials the host actually loads; a
missing `LoadCredential` source makes the transient unit fail before the
command runs. A feature that is not configured reports `FAIL`, so `doctor` is a
full-setup check rather than a partial one.

The calendar check creates a `VEVENT` with a random UID, reads it back with a
CalDAV `REPORT`, updates it with `If-Match`, and deletes it. The task-list check
does the same with a `VTODO`. Every test object's title starts with
`supernote-bridge doctor`, and cleanup runs even when a later step fails.

### Going live

The bridge writes from its first run. Run `init` and `doctor` first, with a
high `minConfidence` if you want to be cautious, and watch
`/var/lib/supernote-bridge/proposals.jsonl` for items that were held back.
Raise or lower `minConfidence`, narrow `watchPrefixes`, add `excludePaths`, or
change the provider as needed. Setting the removed `SUPERNOTE_BRIDGE_DRY_RUN`
variable makes the service refuse to start.

The first run fast-forwards the OPC event log, but that only skips old
_events_. The first time a watched notebook is processed, every page in it
counts as changed, because no page has a stored hash yet, so the whole notebook
would go to the model. To avoid turning old notes into tasks and events, run
the baseline after deploying and before editing any notebook.

`baseline` enumerates every `.note` notebook at any depth under the watched
folders (minus `excludePaths` and the old outbox) and records the current text
of every existing page as already handled. It makes no model call and writes
nothing to OPC or Fastmail. Pages that already have a stored hash are left
alone. The module runs it with `--keep-last 0`, so every pre-existing page is
marked; a later edit to any page is processed normally.

The module ships it as a one-shot unit, `supernote-bridge-baseline.service`,
that shares the bridge's environment, credentials, and state directory.
Starting it stops the running bridge first, so start the bridge again when it
finishes:

```sh
sudo systemctl start supernote-bridge-baseline.service
journalctl -u supernote-bridge-baseline.service --no-pager -o cat -n 20
sudo systemctl start supernote-bridge.service
```

The journal shows one line per notebook with its full OPC path and how many
pages it marked. Run this after deploying the bridge, and again after adding a
notebook folder if its existing pages should not be processed. Running the
binary yourself accepts the same `--keep-last N`; `0` marks every page and the
default `1` leaves the newest page for the next change.

### Approving a large deletion batch

A poll pass deletes at most five VTODOs. The limit guards against an incomplete
OPC listing looking like the owner deleted many tasks. When more than five
mapped VTODOs are pending deletion, the pass logs an error naming the count and
the limit, reports `skipped_deletions` in its result, and skips only those
deletions: completions, title and due updates, and new VTODOs still sync. The
skipped mappings stay in the state database, so their missing OPC tasks are not
recreated or otherwise touched. The condition repeats each pass until an
operator approves the batch or the OPC tasks reappear, and normal deletion
resumes once the pending count is at most five.

Inspect the pending batch with the one-shot unit, which shares the bridge's
environment, credentials, and state directory. It conflicts with the bridge
service, so starting it stops the bridge while it runs:

```sh
sudo systemctl start supernote-bridge-tasksync-dry-run.service
journalctl -u supernote-bridge-tasksync-dry-run.service --no-pager -o cat -n 30
```

The output is `pending VTODO deletions: N (automatic limit 5)` followed by the
OPC task IDs. It prints no page text and writes nothing. If N is zero, start
the bridge again. Otherwise approve exactly that many deletions with the
templated unit, replacing `12` with the count from the dry run:

```sh
sudo systemctl start supernote-bridge-tasksync@12.service
journalctl -u supernote-bridge-tasksync@12.service --no-pager -o cat -n 30
sudo systemctl start supernote-bridge.service
```

The command runs one pass with the deletion limit raised to exactly the
instance number and deletes the pending VTODOs. If more than that number are
pending when it runs, it refuses before writing anything, so rerun the dry-run
unit and approve the current count. The unit stops the bridge for the pass and
does not restart it. Running the binary yourself accepts the same flags:
`supernote-bridge tasksync --dry-run` and
`supernote-bridge tasksync --confirm-deletions N`, with the same environment
and credentials as the service. Stop the bridge first if the state database
must not be open by two processes.

### Checking the bridge

```sh
systemctl status supernote-bridge.service
journalctl -u supernote-bridge.service -f
```

A healthy unit starts after `supernote-opc.service`; the relationship is a soft
`Wants`/`After`, so a failed OPC unit does not stop the bridge from starting.
The startup log names the enabled features and the Fastmail collections, and
the journal shows webhooks, catch-up pages, inference actions, and task-sync
counts. The webhook URL in `my.supernoteOpc.webhooks.url` must be the Podman
gateway address, normally `10.88.0.1`, on the bridge's port; confirm the gateway
on the host before relying on it (`podman network inspect podman`). The
firewall rule opens the port only on `firewallInterface`. If no webhook
arrives, check the OPC webhook configuration and the container-to-host route
before changing the bridge.

The service keeps its cursor, page hashes, extracted items, OPC/CalDAV mappings,
and `proposals.jsonl` in `/var/lib/supernote-bridge`, a systemd
`StateDirectory`. The directory is mode `0700`, owned by the service's dynamic
user, and is not backed up. Deleting
it makes the next start catch up from the beginning of OPC's retained event log
and loses the deduplication mappings, so tasks and events can be created again.
Do not delete it to "reset" the bridge without expecting duplicates.

### Why an item was or was not written

Each page the model reads logs one `page extracted` line with the date it resolved relative dates from and
how many items it returned or had rejected. Each item then logs one
`extracted item handled` line with its kind, `confidence`, `outcome`
(`synced`, `proposed`, `duplicate`, `unchanged` or `skipped`) and the `when` it resolved
to. A held-back item adds `why`, such as the confidence being below the
threshold. These lines never contain page text. Successful tasks and events
are logged as `synced`, so a page that produced nothing now says
`items=0`.

The `held_back` field in `proposals.jsonl` repeats why the item was not
written, and `model_reason` carries the model's own one-sentence explanation.
The proposal is appended once for the same item and content, so reprocessing a
page does not duplicate it.

Relative dates such as "tomorrow" or "Thursday" resolve from the day the
bridge reads the page, not from the date OPC infers for the page. That inferred
date is when the page was started, and a page is often written over several
days. A line that was already written keeps its task or event unchanged when
the page is read again later, so a "tomorrow" written on Saturday is not moved
to Monday when you add another line on Sunday.

To see exactly what the model received and replied, set
`my.supernoteBridge.logLevel = "debug"` for a while. It also logs the page text,
the raw model reply and each item's quote, so turn it back to `"info"` after
diagnosing.

### Known limitations

- The task sync mirrors completion state only. A title edited in Reminders or
  another CalDAV client is overwritten from OPC on the next sync; due dates,
  details, and links are not edited from the CalDAV side either.
- Reminders or tasks created by hand in the Fastmail task list have no OPC
  mapping and are ignored.
- Fastmail cannot push CalDAV changes, so the task list is polled every
  `taskSyncInterval`. A completion made in Reminders can take that long to
  reach OPC, and vice versa.
- Fastmail has no web interface for CalDAV tasks; use a CalDAV client to view
  the `taskListName` list.

## Ingress and Cloudflare Tunnel boundaries

The local ingress module is [`nixos-modules/ingress.nix`](../nixos-modules/ingress.nix).
When at least one `my.ingress.routes` entry exists, Nginx listens on the loopback
addresses and the configured `my.ingress.listenPort`. Every route must define
exactly one of `upstream` or `root`:

- An `upstream` route proxies to a local HTTP origin. Its `websockets` flag
  controls the standard WebSocket upgrade handling.
- A `root` route serves static files.
- A route's default subdomain is derived from its route name and the host name;
  set `subdomain` explicitly when that is not appropriate.

`my.ingress.listenPort` controls the Nginx side only. The current Terranix
Cloudflare renderer uses its own fixed loopback origin and the flake does not
pass `listenPort` through to it, so changing the NixOS listener alone can
disconnect the Tunnel. Treat a non-default listener as a paired NixOS/Terranix
change and inspect both generated configurations before applying it.

The Supernote module adds an upstream route to its configured HTTP origin and
adds the vendor-specific Nginx settings: a large request-body limit, buffering,
long timeouts, forwarded headers, and a dedicated `/socket.io/` upgrade
location. Automatic synchronization may expose another fixed container mapping,
but the module does not add that mapping as a second Cloudflare route. Keep the
route behavior in the module source rather than copying listener values into
runbooks.

Actual and Jellyfin routes opt into WebSocket proxying in their respective
modules. Jellyfin's `openFirewall` option is independent of its ingress option:
opening a firewall listener is not the same as adding a local Nginx route or a
Cloudflare DNS/Tunnel route.

[`nixos-modules/cloudflared.nix`](../nixos-modules/cloudflared.nix) runs the
Tunnel connector as a systemd service. Its token is loaded as a credential from
the configured SOPS path, and the connector starts after network-online and
Nginx. Enabling `my.cloudflared.connector` without `my.cloudflared.enable` is a
configuration error. A tunnel token grants access to the remotely managed
Tunnel; keep it secret and rotate it through the secrets workflow.

The flake derives the Cloudflare host map from NixOS configurations that enable
Cloudflared and their local ingress routes. The
[`Terranix Cloudflare module`](../terranix/cloudflare.nix) renders the public
hostname and DNS/Tunnel resources, then sends Tunnel traffic to the host's
loopback Nginx listener with the route's internal host header. The resulting
boundary is:

```text
Cloudflare edge/DNS -> Cloudflare Tunnel connector -> loopback Nginx -> local upstream
```

The Tunnel does not publish every container mapping, bypass Nginx, or make a
service reachable on the LAN or Tailscale interface. A route can be valid in
NixOS while its public DNS/Tunnel resources are absent or stale until the
Terranix/OpenTofu configuration is applied. Conversely, applying Cloudflare
resources does not create a local service. Use the
[`Terranix operations guide`](../terranix/README.md) for the generated
configuration shell, credential handling, and `tofu plan`/`tofu apply` workflow;
do not put Cloudflare credentials in Nix source.

### Static sites on Cloudflare

The run planner is the first site deployed as a Cloudflare Workers static-assets
site rather than through the NixOS Nginx ingress. The package
`packages/run-planner` installs only the served files, and the flake passes its
store path to the Cloudflare Terranix configuration as `runPlannerSite`. The
`cloudflare_workers_script.run_planner` resource uploads that directory as
assets and `cloudflare_workers_custom_domain.run_planner` attaches the public
hostname; Cloudflare creates the DNS record itself, so no
`cloudflare_dns_record` resource exists for the site and a hand-made CNAME for
the same name would block the custom domain. Because the upload is a store-path
directory, rebuild and apply the Terranix configuration after changing the site.
See the [Terranix operations guide](../terranix/README.md) for the apply
workflow and the current resource definitions.

The Neovim browser demo is the second Workers static-assets site:
`cloudflare_workers_script.nvim_web_demo` uploads
`packages.<system>.nvim-web-demo-site` (passed to the Terranix configuration
as `nvimWebDemoSite`) and `cloudflare_workers_custom_domain.nvim_web_demo`
attaches `nvim.williscloud.org` -- the single `nvimWebDemo.hostname`
constant in [`terranix/cloudflare.nix`](../terranix/cloudflare.nix). Like the
run planner it is assets-only with `run_worker_first = false`, so no Worker
code runs and requests stay on the free, unmetered static-assets path. The
demo's two disk images exceed the 25 MiB per-file asset limit and Workers
answers Range requests with `200` and the full body rather than `206`, so
the site ships the images split into content-addressed chunk files and the
page's browser service worker synthesises the `206` responses unkernel
requires; see the [web demo README](../packages/neovim/web-demo/README.md).

The demo ships the git history of the commit being deployed. A flake source
carries no `.git`, so the tofu jobs extract the history from their own
checkout with `packages/neovim/web-demo/scripts/repo-history.sh` and evaluate
with `--impure`; nothing is pinned or committed. The deployed `git log` ends
at the last `main` commit that ran `tofu-apply`: a merge outside that
workflow's path filter appears with the next apply, or with a manual
dispatch. The tofu plan/apply jobs run on the arm runner so the root image's
aarch64 closure builds natively instead of racing the image job's cachix push.

## Actual and media state

The Actual wrapper is [`nixos-modules/actual.nix`](../nixos-modules/actual.nix).
`my.actual.enable` enables the NixOS `services.actual` service and selects its
package from the `unstable` input; it binds the service to loopback.
`my.actual.ingress.enable` only adds a local Nginx upstream with WebSocket
support. The wrapper does not define a backup, migration, export, or restore
job. Discover the effective `services.actual` state path and any service-specific
database behavior from the evaluated configuration and the upstream NixOS
module before taking a backup or changing the package.

The media wrapper is [`nixos-modules/media/default.nix`](../nixos-modules/media/default.nix),
with Jellyfin settings in [`media/jellyfin.nix`](../nixos-modules/media/jellyfin.nix).
Enabling the media module enables the external `nixflix` stack and its Postgres
component; it does not add a repository backup job by itself. The opt-in
`my.media.backup` module described below adds one. Jellyfin API/admin
credentials, optional user password files, and Xtream provider credentials are
passed as secret files. A user entry follows the host's configured
`jellyfin/users/<user>/password` naming convention; the literal user name is a
host choice, not a documentation constant.

`my.media.jellyfin.holdDeploysWhileStreaming` opts the host into the CI playback
guard: the GitHub Actions deploy job asks the running Jellyfin for active
sessions and skips the host while one is playing, because a switch restarts
Jellyfin and a nixpkgs bump restarts the whole media stack. The probe runs over
SSH through the deploy account with curl from the system profile; dispatching
the workflow with `force` overrides it. The guard covers CI only.

### Request stack

[`media/arr.nix`](../nixos-modules/media/arr.nix) enables Radarr, Sonarr,
Prowlarr, and Seerr through `my.media.arr`. Radarr and Sonarr create the
`Movies` and `Shows` Jellyfin libraries automatically, and Prowlarr is wired to
both arrs. The module binds the services to loopback;
`my.media.arr.ingress.enable` exposes Seerr, and
`my.media.arr.ingress.exposeAdmin` also exposes the Radarr, Sonarr, and
Prowlarr UIs. Seerr uses the `unstable` package because the pinned
nixpkgs Seerr is older than the 3.5.0 minimum enforced by `nixflix`.

The Radarr, Sonarr, Prowlarr, and Seerr API keys are secret files. Radarr,
Sonarr, and Prowlarr also share `arr/admin-password` for their web interfaces;
`nixflix` requires a password whenever a UI username is set.

### Decypharr and Newshosting

[`media/decypharr.nix`](../nixos-modules/media/decypharr.nix) enables
`my.media.decypharr`, which runs the packaged
[`decypharr`](../packages/decypharr/default.nix) and registers it with
`nixflix.downloadarr` as a SABnzbd-compatible download client. Decypharr streams
NZBs from the configured NNTP provider and exposes them through a FUSE mount at
`/mnt/decypharr`. Radarr and Sonarr import the per-release **symlinks** that
Decypharr creates under `${nixflix.downloadsDir}/usenet/<category>` into
`${nixflix.mediaDir}/{movies,tv}`; Jellyfin scans those paths normally. No media
is copied to the host.

The module sets `programs.fuse.userAllowOther = true`; without it,
`fusermount3` refuses Decypharr's `allow_other` mount and the service would run
without storage. The mount presents files as `root:media` with group read
access, which matches the `jellyfin`, `radarr`, and `sonarr` service groups.

`my.media.decypharr.usenet` configures the Newshosting NNTP account
(`news.newshosting.com`, TLS, `backbone = "omicron"`). Newshosting's connection
limit depends on the plan; `maxConnections` defaults to 20 and should be raised
only up to what the plan allows. Credentials are read from
`newshosting/username` and `newshosting/password` in SOPS.

Decypharr streams articles directly and does not download PAR2 recovery
blocks, so a missing article fails the whole release with
`NNTP ARTICLE_NOT_FOUND (code 430)`. There is no repair step, so a missing
article still fails the release. If failures become common, add a block account
on a different backbone; the module currently supports one provider.

`my.media.decypharr.repair` runs Decypharr's health sweep against the arr
libraries. The default is weekly, one worker, `per_entry`, with a 06:00 stop
time, and `autoRepair = true`: a file whose usenet articles are missing or whose
content no longer verifies is deleted through the arr and searched again. Set
`my.media.decypharr.repair.autoRepair = false` to make the sweep detect-only.
Repair probes use NNTP connections from the same pool as streaming, so keep
`workers` low.

The Decypharr API token and the Newshosting credentials are read from SOPS at
service start and written to `/var/lib/decypharr/config.json` and `auth.json`;
they are not placed in the Nix store. Decypharr's web interface stays on
loopback unless `my.media.decypharr.ingress.enable` is set.

`my.media.decypharr` replaces the former TorBox integration. The `torbox/*`
secrets are no longer declared, and Decypharr no longer registers a
qBittorrent-compatible download client; only the SABnzbd client remains.

### Media state backups

The operational restore procedure, including replacement-host key handling and
manual recovery, is in the
[media restore playbook](media-restore-playbook.md).

[`media-backup/default.nix`](../nixos-modules/media-backup/default.nix) adds the
opt-in `my.media.backup` module. It writes a restic snapshot to a repository
such as Backblaze B2 and keeps the small, irreplaceable part of the media stack:

- PostgreSQL dumps of `radarr`, `sonarr`, `prowlarr`, and `seerr`.
- Consistent SQLite `.backup` copies of Jellyfin's `data/*.db` databases,
  plus its config, metadata, and plugins.
- Decypharr's `db/` and `usenet/` state, copied while Decypharr is stopped for
  the duration of the small copy.
- Seerr's `settings.json`, the Radarr/Sonarr/Prowlarr config directories, the
  `/data/media` and `/data/downloads` symlink trees, and the host SOPS key.

Jellyfin logs, *arr logs, `MediaCover`, local *arr `Backups`, and Decypharr's
read cache are excluded. The restic cache lives at `/var/cache/restic-media`.

The module uses the dedicated `secrets/media-backup` SOPS group, which is
encrypted to `sam` and `teeny` only; `staging-vm` does not receive the B2
credentials. The group declares:

- `b2/account-id`
- `b2/application-key`
- `restic/password`

The checked-in [`secrets/media-backup/secrets.yaml`](../secrets/media-backup/secrets.yaml)
contains encrypted placeholders. Replace them with
`sops secrets/media-backup/secrets.yaml` before deploying.
[`nixos-hosts/teeny/default.nix`](../nixos-hosts/teeny/default.nix) already
imports `secretModules.media-backup` and enables the backup; its `repository`
value names the B2 bucket. The host block has this shape:

```nix
my.media.backup = {
  enable = true;
  repository = "b2:<bucket>:<path>";
  b2AccountIdFile = config.sops.secrets."b2/account-id".path;
  b2AccountKeyFile = config.sops.secrets."b2/application-key".path;
  passwordFile = config.sops.secrets."restic/password".path;
};
```

The B2 bucket must already exist. Use an application key restricted to that
bucket. The nightly `media-backup.timer` uses `*-*-* 03:30:00` plus a randomized
delay and keeps 7 daily, 4 weekly, and 6 monthly snapshots by default; the
`retention` and `schedule` options override those values. The repository is
initialized on the first run.

To restore on a replacement host:

1. Deploy the same configuration with the media backup options enabled.
2. Restore the host age identity from the snapshot, or rekey the SOPS files for
   the new host. The restore unit restores `/var/lib/sops-nix/key.txt` before it
   reinstalls the secrets, but a host that cannot decrypt the repository
   secrets still needs a valid recovery identity.
3. Run `sudo systemctl start media-backup-restore.service`. It stops the media
   services, restores the latest snapshot, installs the staged Jellyfin
   databases and Decypharr state with the service ownership, recreates the four
   PostgreSQL databases from the dumps, reinstalls the SOPS secrets, and starts
   the services.
4. Reboot to let `nixflix` reconcile any setup units that ran before the
   restore.
5. Check `systemctl status media-backup.service`, `restic snapshots`, the
   Jellyfin library, and the request stack.

The restore unit overwrites existing media state. Run it on a fresh host or
after taking a current backup. The repository contains the host SOPS identity
and the media databases, so protect the bucket and keep the restic password in
an offline recovery location; storing it only in SOPS on the same host makes a
complete wipe unrecoverable. The backup is not a media archive: the symlinks
still point at upstream articles, so the library can be restored but the bytes
depend on the provider's retention. The `media-backup` flake check exercises a
source/backup/shutdown/restore cycle with separate source and restore VM nodes
against a local restic REST server, so it needs no B2 credentials.

To rehearse the real B2 restore on a Linux machine with Nix and KVM:

1. Create a credential directory. For the default drill, add
   `b2-account-id`, `b2-application-key`, and `restic-password`, all mode
   `0600`; the values are the same ones in
   `secrets/media-backup/secrets.yaml`. For `--websites` or `--keep`, add a
   `sops-age-key` instead: an age identity that is a recipient of both
   `secrets/media` and `secrets/media-backup`. The `sam` editor/recovery
   identity is the usual choice. For example, on the machine that already has
   that identity:

   ```bash
   install -d -m 0700 ~/.config/media-restore-drill
   install -m 0600 "${SOPS_AGE_KEY_FILE:-$HOME/.config/sops/age/keys.txt}" \
     ~/.config/media-restore-drill/sops-age-key
   ```

2. Run `./nixos-modules/media-backup/restore-drill.sh`. It defaults to
   `$HOME/.config/media-restore-drill`; set `RESTORE_DRILL_SECRETS` to use
   another directory.

The script builds a temporary 8 GiB RAM / 20 GiB disk NixOS VM, restores the
latest B2 snapshot, checks Jellyfin's database integrity and ownership, the
\*arr PostgreSQL tables, Seerr settings, Decypharr state, the SOPS key, and the
media symlinks, then deletes the VM and its disk. It needs about 20 GiB free in
`/var/tmp`; set `RESTORE_DRILL_TMPDIR` to use another directory. It downloads
about 1.5 GiB from B2, so the bucket's download cap must allow it. The default repository is
`b2:swillis-media-backups:teeny`; set `RESTORE_DRILL_REPOSITORY` to use another
one. Run the test driver through the script rather than `nix build`-ing the
test directly: the Nix build sandbox cannot see the host credential directory.

Add `--websites` to boot the real Jellyfin, Radarr, Sonarr, Prowlarr, Seerr,
and Decypharr services in the VM and wait for their HTTP endpoints. Add
`--keep` (which implies `--websites`) to leave the VM running after the checks,
forward the web ports, and wait at a guest shell. The script prints the URLs and
removes the VM when you press `Ctrl-D`; `--keep` requires an interactive
terminal. The full stack reads the host-provided `sops-age-key`, decrypts
both `secrets/media` and `secrets/media-backup`, and uses the SOPS backup
credentials for the restore. That key must be a recipient of both groups; the
`sam` and `teeny` identities are. Supplying the key at boot is deliberate:
nixflix starts setup units that read `/run/secrets/...` before the restore
service runs, so relying only on the snapshot's key leaves those units failing
with missing Jellyfin API-key files.

The full stack exercises SOPS activation and the media users as well as the
file checks. The default drill still uses the three direct B2/restic files. The
media bytes are still symlinks; the library and request UIs can be validated,
but playback depends on the provider retaining the release.

When the browser is not on the machine running the script, forward the ports
over SSH. The forwarded host ports are:

- Jellyfin: `18096`
- Radarr: `17878`
- Sonarr: `18989`
- Prowlarr: `19696`
- Seerr: `15055`
- Decypharr: `18282`

```bash
ssh -N \
  -L 18096:127.0.0.1:18096 \
  -L 17878:127.0.0.1:17878 \
  -L 18989:127.0.0.1:18989 \
  -L 19696:127.0.0.1:19696 \
  -L 15055:127.0.0.1:15055 \
  -L 18282:127.0.0.1:18282 \
  personal-desktop
```

Open `http://127.0.0.1:<port>` locally. The VM has a two-hour global timeout;
`Ctrl-D` ends the drill earlier and deletes the VM and its restored state.

## Tailscale trust and exit-node limits

The Tailscale module is [`nixos-modules/tailscale.nix`](../nixos-modules/tailscale.nix).
It loads the auth key from the configured secret path, enables `tailscaled`,
trusts the `tailscale0` interface in the host firewall, allows the Tailscale
UDP listener, and uses loose reverse-path checking. This is host firewall
plumbing, not a blanket publication rule:

- Services that bind only to loopback (including the shared Nginx ingress and
  the Actual origin) are not automatically reachable at the host's Tailscale
  address.
- `openFirewall` or a Tailscale interface trust does not replace an explicit
  service listener, an ingress route, or Tailscale ACL policy.
- The auth key is a bootstrap credential. Keep it in SOPS, use the narrowest
  scope and lifetime supported by the Tailscale control plane, and do not put it
  in the flake or a shell command line.

### OpenCode headless server

The OpenCode server on `personal-desktop` binds `0.0.0.0:4096`, so it is
reachable from the tailnet at the host's Tailscale address (or MagicDNS name)
on port 4096. Reachability comes from the firewall, not from the listener:
`my.tailscale` trusts `tailscale0`, so the tailnet can reach the port, while
`my.opencode.openFirewall` stays off and no other interface's allowed ports
include 4096, so the LAN cannot reach it. Adding a rule that opens 4096 on
another interface would expose the server there too.

The server still requires HTTP basic auth: user `opencode`, password from the
`opencode-server-password` SOPS secret. The password is not optional for a
wildcard bind; `my.opencode` rejects a non-loopback `hostname` without
`passwordFile`. The server has no TLS of its own, so keep it on the tailnet
rather than publishing it through the ingress or Cloudflare Tunnel.

The HTTP listener and the server's managed background service use separate
ports. `my.opencode.port` (4096) is the HTTP API; `my.opencode.servicePort`
(default 61000) is the loopback port the CLI's background service binds. The
CLI defaults the background service to 49374, which is also a desktop or TUI
client's default, so the system server takes a fixed port outside the kernel's
usual ephemeral range and leaves 49374 for interactive accounts.

To use OpenCode Desktop as another account, launch it as that account and add
the server by address (`http://<host>:4096`) with the `opencode-server-password`
value from `sudo cat /run/secrets/opencode-server-password`. The server runs as
`opencode` with `ProtectHome`, so its projects are limited to
`/var/lib/opencode/workspace` and any `my.opencode.extraReadWritePaths`;
`/home` is not visible to it.

The Supernote OpenCode receiver calls this API on the same host, so it reuses
the same `opencode` user and password file. It only asks the server to create or
prompt a session; device and network clients still use the API as before. See
[OpenCode receiver](#opencode-receiver).

#### GitHub PR watcher

`my.opencode.githubPrs.enable` adds the `sam.github-prs` plugin, built from
[`github-prs.ts.in`](../home-modules/opencode/github-prs.ts.in),
[`github-prs-runtime.ts`](../home-modules/opencode/github-prs-runtime.ts), and
[`github-prs-core.ts`](../home-modules/opencode/github-prs-core.ts). The module
copies all three into one store directory as real files because OpenCode
refuses to load a symlinked entry point. The option defaults to false and only
the headless server account in
[`users/opencode/home.nix`](../users/opencode/home.nix) enables it; the
workstation accounts keep the default.

The plugin registers `github_prs_create_pr`, `github_prs_watch_pr`,
`github_prs_unwatch_pr`, and `github_prs_watch_status`. `create_pr` runs
`gh pr create` in the session's working directory and then watches the URL it
prints; the agent must commit and push first. `watch_pr` accepts an existing
GitHub pull request URL. Every watch is bound to the session and working
directory that created it and is persisted in OpenCode's plugin storage, so a
server restart resumes watches for that location instead of adopting another
worktree's watch.

Each active watch starts `gh event listen --follow --resource <PR URL>` for
review, state-change, and check-suite events. Listener events are wakeups only:
the plugin debounces them and reconciles through `gh pr view`, then compares
the result with the persisted baseline. It also polls every 60 seconds even
while the listener is healthy. The first snapshot after a watch starts is a
silent baseline, so existing reviews and checks do not replay. A new review or
a settled-check transition produces one message; head changes alone do not.
Closed or merged pull requests stop the watch. If the listener exits, the
plugin restarts it with exponential backoff from 1 second to 60 seconds, and
replaces a healthy listener after 23 hours before GitHub's 24-hour subscription
expiry. An unavailable session is retried without ever binding the watch to a
different session.

`notify` mode only annotates the session: the agent receives a synthetic
message and no model turn starts. `follow-through` queues prompts for
actionable reviews and failing checks so the agent can fix them within the
original task. The server account instructions tell the agent to use `notify`
by default and reserve `follow-through` for an explicit request to shepherd
the PR until it is green or merged.

`gh event listen` is not a delivery guarantee. It sees only events the
authenticated token may read; events emitted while the listener is reconnecting
or during a network outage can be missed, and GitHub can change or remove the
command. The 60-second `gh pr view` poll reconciles missed wakeups. The plugin
advances its baseline only after session admission and uses deterministic
OpenCode message IDs, so retrying after a crash cannot duplicate an admitted
message. A permanent GitHub, storage, or session outage still prevents
delivery; this is not an audit log.

The tools run with the server's `GH_TOKEN`, staged from the
`opencode-github-token` secret, so their reach is the scope of that token.
Review bodies are reduced to counts and states before reaching a prompt; the
plugin does not copy untrusted review text into a model turn. `follow-through`
autonomy is therefore bounded to the original task, and nothing
token-related is written to the Nix store.

`my.tailscale.exitNode.enable` currently adds IPv6 forwarding sysctl state only.
It does not advertise an exit node, configure IPv4 forwarding/NAT, approve a
route in the control plane, or change ACLs. Completing those control-plane and
networking steps is an operator responsibility; do not describe this option as
an already-working exit-node deployment.

## AdGuard Home DNS ad blocker

The wrapper is [`nixos-modules/adguardhome.nix`](../nixos-modules/adguardhome.nix),
enabled on `teeny` through `my.adguardhome`. It runs the NixOS
`services.adguardhome` service with a fully declarative configuration:
`mutableSettings` is off, so the settings in the module are re-applied on every
start and changes made in the web UI do not persist. Edit the module to change
upstream resolvers or blocklists. Query-log and statistics data live in
`/var/lib/private/AdGuardHome` and are not backed up by this repository.

- **DNS listeners.** DNS binds only to the addresses in
  `my.adguardhome.listenAddresses`, never a wildcard: Podman's DNS
  (aardvark-dns, used by the Supernote network) binds port 53 on the container
  bridge addresses and a wildcard listener would collide with it. The LAN
  address on `teeny` must therefore stay reserved in the router's DHCP
  settings, or the listener fails to bind.
- **Firewall.** `openFirewall` opens TCP/UDP 53 to the LAN. The web UI
  (`webPort`, default 3001) is **not** opened and has no login; it is reachable
  only over trusted interfaces such as `tailscale0`.
- **Using it.** Set the router's DHCP-advertised DNS server to the LAN address,
  or use the Tailscale address as a custom nameserver in the Tailscale admin
  console. `teeny` itself keeps its own upstream `networking.nameservers`, so
  it does not depend on the blocker to resolve.

## Container and VM entry points

The generic container module is [`nixos-modules/virtualisation/default.nix`](../nixos-modules/virtualisation/default.nix).
`my.virtualisation.containers.backend` accepts `podman` or `docker`; the default
is a module value, not a reason to hard-code a runtime in an operations script.
The module sets the matching NixOS OCI backend and, for Podman, enables Docker
compatibility and DNS on the default network. Supernote enables container
support itself; hosts that run other OCI services must enable it explicitly.

Use the effective backend when inspecting or restarting a container. Generated
OCI declarations become systemd units, so prefer those units for lifecycle
operations and use the matching runtime only for deliberate maintenance. Do
not delete anonymous volumes or bind-mounted data as a substitute for a
restore.

For a host that imports the NixOS `qemu-vm` module, build the generated VM
launcher without naming a particular machine in the command:

```sh
host_name="${NIXOS_HOST:?set NIXOS_HOST to a qemu-vm nixosConfigurations key}"
nix build --no-link ".#nixosConfigurations.${host_name}.config.system.build.vm"
```

The resulting launcher is useful for testing a new service configuration or a
restore copy without touching the persistent host. A VM disk is not a backup:
its machine identity, SOPS system key, and service data disappear with the disk
unless they are stored and backed up separately. See the
[secrets guide](../secrets/README.md) before cloning or replacing a secret-enabled
VM.

## Source map

- [Supernote module](../nixos-modules/supernote/default.nix) and [bundled SQL](../nixos-modules/supernote/supernotedb.sql)
- [Supernote bridge module](../nixos-modules/supernote-bridge/default.nix) and [bridge secrets](../secrets/supernote-bridge/default.nix)
- [Local ingress](../nixos-modules/ingress.nix) and [Cloudflared connector](../nixos-modules/cloudflared.nix)
- [Actual wrapper](../nixos-modules/actual.nix)
- [Media wrapper](../nixos-modules/media/default.nix) and [Jellyfin wrapper](../nixos-modules/media/jellyfin.nix)
- [Tailscale](../nixos-modules/tailscale.nix) and [container backend](../nixos-modules/virtualisation/default.nix)
- [Host-specific service settings](../nixos-hosts/)
- [SOPS runtime and recovery procedures](../secrets/README.md)
- [Terranix/OpenTofu operations](../terranix/README.md)
