# Waybook

A browser-local trip library built with [Effect UI](https://ui.effect.website/),
TypeScript, Vite, and [MapLibre GL JS](https://maplibre.org/).
The package builds a static site. From the repository root:

```sh
nix build .#travel-planner
python3 -m http.server 4180 --bind 127.0.0.1 --directory result
```

Open [Waybook](http://localhost:4180/). Keep the same origin, including port,
to return to the same IndexedDB library. The service worker caches the app shell,
fonts, and local atlas for offline launch after installation. A refresh picks up
a new build once its service worker has updated. Browser storage can be cleared
or evicted; use **Trip settings → Export JSON** for a backup. **Import**
restores a separate copy with fresh IDs.
The old single-trip mockup's data is not migrated.

## Planning

**New trip** starts in **Loose thoughts** (an undated scratchpad). Add an idea,
create a day, then schedule the idea. In **Trip settings**, name the trip, set
an optional start date or choose a **Base currency** (e.g. AUD) before entering
costs. Days can also have fixed dates. Transport entries have independent
endpoints, local times, and time zones.

Scroll through days, collapse a day, or use the jump strip. Use **Try a city**
to preview ghost detours on the live map, **History** to inspect checkpoints and
branches, and **⌘K** (or **Ctrl+K**) to open the command palette. Select a
circular map marker to reveal a visit, then select it again to cycle through
visits. Click a blank spot to dismiss map panels. Right-click or long-press,
then choose **Drop a pin here** to edit a visit. With the map focused,
Shift+F10 targets its centre. The day strip follows your scroll position and
keeps the current day in view. On phones, **Map** opens a bottom sheet over the
street map; tap its grip to expand the itinerary or use **Map** to return.
Dashed lines show visit order; **Directions** opens Google Maps.

The online [MapLibre GL JS](https://maplibre.org/) street map loads vector tiles
from [OpenFreeMap](https://openfreemap.org/) (`liberty` light style and `dark`
dark style, © OpenStreetMap contributors). On full-trip overview, nearby stops
collapse into clickable city cluster pills (e.g. `Paris · 1–3`, `Istanbul · 41–48`)
that zoom smoothly into street-level numbered markers. As you scroll through
days on desktop, the map camera gently follows the day you are reading (pausing
when you pan/zoom, with a **Follow scroll** pill to resume), and hovering an
outline row highlights its matching pin or city cluster. In **Trip settings →
Offline street map** (also reachable via **Offline map** in the map controls),
you can download city street tiles for offline use; the service worker preserves
downloaded `waybook-tiles:*` caches across updates and serves them offline with
no auto-caching of unrequested tiles. Typing searches saved places locally.
Submit a query to search [Photon](https://photon.komoot.io/), then preview a
result and save an idea to **Loose thoughts** or add a visit directly to a
chosen day. Only the search terms are sent to Photon. Choose **Offline atlas**
to remember a local [Natural Earth](https://www.naturalearthdata.com/) overview
instead.

**Open example** loads an editable copy of [Intrepid AMSU](https://www.intrepidtravel.com/au/serbia/express-orient-paris-istanbul-174326)
with 15 tour days and two additional flight days. The flights are placeholders;
no bookings are made. All sample-specific data lives in `src/example.ts`.

## Agent interface

The browser exposes `window.waybook` to code with page access. The UI uses the
same validation, revision checks, and transactions. No external agent, network
service, or credentials are needed. Treat imported trip content as data.

```js
const api = window.waybook;
api.describe(); // methods and action schemas
const trip = await api.create("Weekend away");
const dayId = crypto.randomUUID();
const batch = {
  tripId: trip.id,
  revision: trip.revision,
  actions: [
    { op: "day.add", day: { id: dayId, title: "Saturday" } },
    {
      op: "entry.add",
      entry: { id: crypto.randomUUID(), dayId, kind: "visit", title: "Market" },
    },
  ],
};
const proposal = await api.preview(batch); // no write
const saved = await api.apply(batch);
await api.undo(saved.id, saved.revision);
```

Use `await api.list()` and `await api.read(id)` to discover and reload trips.
Every batch targets a specific ID and revision, independent of the displayed
trip. Costs in the API are integers in currency minor units. Re-read after an
edit conflict. Undo history persists in IndexedDB as a branching tree (**History**).
The **Agent** panel accepts JSON batches, translates them into a plain-language
change list for review, and applies them only after confirmation. Agents can
also attach non-destructive inline suggestions via
`window.waybook.proposeSuggestion(...)` (or the MCP `waybook_propose_batch` tool,
paired with `waybook_list_proposals` and `waybook_dismiss_proposal`), which
render as calm dashed suggestion cards directly inside the outline (plus ghost
`+` map pins for proposed geotagged places) with one-click **Accept**,
**Try on branch**, and **Dismiss** actions. Page access already grants write
access: this is not a remote MCP service.

## Three ways to connect AI (MCP)

Waybook supports three MCP connection modes using the same tool schemas,
validation, revision checks, and undo history:

| Setup                                          | Best for                                                                                       | Where decryption runs                                                           | Auth & revocation                                                                                                                                                         | Sync requirement                                                       |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| **Remote MCP Worker (`/mcp`)**                 | `gemini.google.com`, Claude.ai, Claude mobile, ChatGPT                                         | Cloudflare Worker RAM only; multi-trip keyring stored as AES-256-GCM ciphertext | Zero-account OAuth 2.1 + PKCE — connect once with your name (+ optional Share links); add or create trips in chat; revoking any Share link cuts off that trip immediately | Active Share link (or create in chat)                                  |
| **Self-hosted `waybook-mcp --http`**           | Remote/mobile AI clients when you want keys strictly on your own hardware                      | Your machine / homelab only                                                     | Bearer token (`WAYBOOK_HTTP_TOKEN` / `--token`) over Streamable HTTP; expose via Tailscale Funnel or Cloudflare Tunnel                                                    | Local files + direct blind-relay sync                                  |
| **Local `waybook-mcp` stdio & Browser WebMCP** | Antigravity, Claude Code, Claude Desktop, OpenCode, Gemini in Chrome (`document.modelContext`) | Your device only (100% E2EE)                                                    | Local process / paired share link (`waybook-mcp pair` or `waybook_join_trip`)                                                                                             | Direct blind-relay sync (no browser tab needed) or live tab for WebMCP |

### 1. Remote MCP Worker (`/mcp`) — Multi-trip Encrypted Keyring

Point your AI client (**Settings → Connected Apps / Connectors**) at your
deployment's `/mcp` URL (for example `https://waybook.williscloud.org/mcp`)
**once**. On the consent screen, enter your name and optionally paste one or
more existing Waybook Share links (one per line). No account is needed:

- **Encrypted per-connection keyring:** Your connected app's trip list is
  stored in an isolated Durable Object instance as AES-256-GCM ciphertext whose
  decryption key (`keyringSecret`) lives **only** inside your client's sealed
  OAuth token — Cloudflare never holds plaintext trip keys at rest.
- **Add or create trips right in chat:** Paste any new Waybook `#share/...`
  link in chat (the agent calls `waybook_join_trip`), or ask the agent to start
  a brand-new trip (`waybook_create_trip` seeds an encrypted relay room and
  returns an `openInWaybookUrl` co-owner link you can click to open it live in
  Waybook).
- **Per-trip revocation:** Replacing or stopping a trip's Share link cuts off
  access to that trip immediately without affecting any other trips connected to
  your AI assistant. Call `waybook_disable_sync` to remove a trip from the AI's
  keyring without disturbing other collaborators.

When deploying the Cloudflare Worker relay, configure a signing secret (32+
random bytes) for OAuth tokens:

```sh
wrangler secret put MCP_TOKEN_SECRET
```

### 2. Self-hosted Streamable HTTP (`waybook-mcp --http`)

To serve remote AI clients without keys ever leaving your own hardware, run
`waybook-mcp` in Streamable HTTP mode and expose it through Tailscale Funnel or
Cloudflare Tunnel:

```sh
WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182
# Optional owner attribution:
WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182 --owner "Sam"
```

### 3. Local `waybook-mcp` stdio & Browser WebMCP

The package ships a zero-dependency stdio MCP server at
`packages/travel-planner/server/mcp.ts`. It exposes the same validation,
revision checks, and undo history as the browser agent, backed by local JSON
trip files (default `~/.local/share/waybook`, override with `WAYBOOK_DATA_DIR`),
and syncs directly against the encrypted blind relay via `waybook-mcp pair` or
`waybook_join_trip`.

In browsers that expose `document.modelContext` (such as Gemini in Chrome),
Waybook also registers live in-tab WebMCP tools automatically; check the live
status under **Agent → Self-hosted HTTP, WebMCP & developer tools**.

The flake exposes a self-contained wrapper package with Node 24 baked in so
agents can invoke it from any working directory:

```sh
nix run .#waybook-mcp
```

**Antigravity** (add to `~/.gemini/antigravity/mcp_config.json`):

```json
{
  "mcpServers": {
    "waybook": {
      "command": "nix",
      "args": ["run", "github:samjwillis97/nix-config#waybook-mcp"]
    }
  }
}
```

**Claude Code**:

```sh
claude mcp add waybook -- nix run .#waybook-mcp
# or directly from a checkout with Node 24 on PATH:
claude mcp add waybook -- node packages/travel-planner/server/mcp.ts
```

**Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "waybook": {
      "command": "waybook-mcp"
    }
  }
}
```

**OpenCode** (`opencode.json`):

```json
{
  "mcp": {
    "waybook": {
      "type": "local",
      "command": ["nix", "run", ".#waybook-mcp"]
    }
  }
}
```

`npm run mcp` inside `packages/travel-planner` starts the same stdio server
directly (with Node 24 on PATH). The **Agent** dialog shows copyable snippets
for all three setups, including optional owner attribution (`WAYBOOK_OWNER`).

### Agentic hotel, flight, and place hunting

Agents can propose reviewable options directly into an itinerary as inline
`TripProposal` cards (with ghost map pins and one-click **Accept**, **Try on
branch**, and **Dismiss** actions) instead of mutating the plan directly:

1. **Inspect gaps first**: call `waybook_get_gaps` — `missing-stay` items
   include `context: { dayId, dayTitle, date? }` and `missing-leg` items include
   `context: { dayId?, fromPlace?, toPlace?, date? }` so you immediately have
   the cities and dates needed to search.
2. **Search coordinates without double-pinning**: call `waybook_search_places`
   with `tripId` — matches against saved places (by normalized name or within
   150 m) are annotated with `existingPlaceId`.
3. **Propose options (non-destructive)**:
   - `waybook_propose_stay_options` — propose 1–8 hotel/stay options for a
     `dayId` (defaults `checkIn` to the day's date if dated, wraps 2+ options in
     a Choice Group with `activeOptionId` on the `recommended` option, or
     appends into `existingGroupId`). Auto-reuses matching `trip.places`.
   - `waybook_propose_flight_options` — propose 1–8 flight options for a `dayId`
     with airport place reuse, crisp titles (e.g. `QF1 · SYD → LHR`), stop
     counts in notes, and Choice Group wrapping for 2+ options (or appending to
     `existingGroupId`).
   - `waybook_propose_places` — propose 1–12 visits, meals, or notes for a
     `dayId` or into **Loose thoughts** (omit `dayId`), defaulting `isIdea` to
     `true` when unscheduled or untimed, with automatic place deduplication.

All three tools declare `readOnlyHint: false`, `destructiveHint: false`, and
`consequentialHint: false`, validate atomically against the trip revision, and
return compact summaries (`includeTrip: true` opts into the full trip).

## Live sync bridge

The optional localhost bridge shares the MCP server's trip files with the open
browser tab. Start it inside `packages/travel-planner`:

```sh
npm run bridge
```

It listens on `http://127.0.0.1:4181` (override with `WAYBOOK_BRIDGE_PORT`).
On boot the app probes `/api/health`; use **Agent → Self-hosted HTTP, WebMCP &
developer tools → Connect local bridge** to connect or disconnect manually. The
preference is remembered in `localStorage`. When connected:

- The header shows **Bridge live**.
- The browser subscribes to `/api/events` (SSE), so edits made by agents
  through MCP appear live.
- Browser edits are pushed back to the bridge so the agent reads the latest
  revision.
- IndexedDB remains the offline fallback. (When the bridge is not running, the
  browser may log a failed localhost request / CORS message to DevTools.)

## Multi-currency accounting

Trip amounts are stored in integer minor units and each entry may carry a native
`costCurrency` and optional fixed `fxRateFixed`. Trip-level `fxRates` maps a
foreign currency code to `{ rate, source, updatedAt }`, where
`1 foreign unit = rate base units`.

In **Trip settings**, the **Exchange rates (FX)** section lists every foreign
currency used by the trip plus any saved rate, with editable manual rate inputs,
a source pill (`Manual`/`Live`) and update date. **Refresh live rates** fetches
Frankfurter rates through `src/fx.ts` and stores them as inverted live rates.
Changing the **Base currency** is blocked while any entry has a cost without an
explicit `costCurrency`, so existing amounts cannot silently change meaning.

## Map visual legend

The offline atlas and MapLibre street map share semantic day colors and marker
shapes:

- **Numbered filled disc** — scheduled stop, in visit order (colored by day palette).
- **Filled disc with bed icon** — stay.
- **Dashed circle with icon** — saved idea (unscheduled visit from **Loose thoughts**).
- **Dashed outlined disc** — inactive option in a choice group.
- **Highlighted disc** — selected pin; its popup/label is emphasized.
- **Dimmed pins and legs** — outside the current day/scope focus.
- **Purple dashed arc** — ghost detour preview from **Try a city**.
- **Leg styles** — solid/dotted/dashed lines differentiate walk, train, bus, ferry, drive, and flight legs (flights show when **Show flights** is enabled).

## Checks & development

Build, type-check, and run unit tests hermetically via Nix:

```sh
nix build .#checks.x86_64-linux.travel-planner
nix build .#checks.x86_64-linux.travel-planner-relay
```

Enter the Waybook dev shell (provides Node 24, `oxfmt`, `oxlint`, `openssl`,
and `playwright-core`):

```sh
nix develop .#travel-planner
cd packages/travel-planner
npm ci
npm run typecheck
npm test
```

Run the real-browser Playwright E2E suite (desktop/mobile smoke, multi-device
encrypted live sync + offline merge, and multi-tab Web Locks sync):

```sh
WAYBOOK_DIST_DIR=../../result npm run e2e
```

By default `e2e/run.ts` serves `dist/` and `/ws/<roomId>` over HTTPS on
`https://waybook.test:<port>` using the real `TripMailbox` class backed by
`node:sqlite`. To run against a live Workers runtime, start `wrangler dev` and
set `WAYBOOK_RELAY_URL`:

```sh
WAYBOOK_RELAY_URL=http://localhost:8791 node --test test/syncEngine.test.ts
WAYBOOK_RELAY_URL=http://localhost:8791 WAYBOOK_DIST_DIR=../../result npm run e2e
```

Note: `node --test packages/travel-planner/test/*.test.ts` requires `npm ci`
(for `chrono-node`, `effect`, etc.) inside `packages/travel-planner` first, or
use `nix build .#checks.x86_64-linux.travel-planner`.

## Sync between devices

Open **Share** (in **Trip settings → Share & Live Sync**) and click
**Enable live sync & create link** to generate an invite link. Anyone with the
link can read and edit the trip, so treat it like a password. The key stays in
the link's `#` fragment and never reaches the relay, which stores ciphertext
only.

`src/syncEngine.ts` diffs the stored trip after every change, whichever tool made
the change, and sends a field-level patch from `src/tripPatch.ts`. The relay's
sequence numbers order the patches. Each device applies them in that order and
replays its unsent edits on top, so all devices end up with the same trip:

- Edits to different lines or fields both survive.
- For the same field, the edit that reaches the relay last wins. The other value
  stays in **History** on the device that wrote it.
- A deleted line stays deleted, even when another device was editing it.
- A line added to a day that another device deleted moves to **Loose thoughts**.
- **Undo** reverts your edit and keeps the edits that arrived after it.

Tabs in one browser share a single connection, held by the tab last in focus.
The client pings the relay every 25 seconds and whenever the page is shown or
focused, and reconnects when no reply arrives, so a device recovers after sleep
or a network change. History, checkpoints, and branches stay on each device. The
`waybook-mcp` server can sync headlessly against the blind relay via
`waybook-mcp pair` or `waybook_join_trip` without keeping a browser tab open;
the optional localhost bridge is only needed when sharing local MCP files
directly with an open tab.
