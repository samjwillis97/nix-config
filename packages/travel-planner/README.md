# Waybook

A browser-local trip library built with [Effect UI](https://ui.effect.website/),
TypeScript, Vite and the [shared design system](../design-system/DESIGN.md).
The package builds a static site. From the repository root:

```sh
nix build .#travel-planner
python3 -m http.server 4180 --bind 127.0.0.1 --directory result
```

Open [Waybook](http://localhost:4180/). Keep the same origin, including port,
to return to the same IndexedDB library. The service worker caches the app shell,
fonts and map for offline launch after installation. A refresh picks up a new
build once its service worker has updated. Browser storage can be cleared or
evicted; use **Trip settings → Export JSON** for a backup. **Import** restores
a separate copy with fresh IDs.
The old single-trip mockup's data is not migrated.

## Planning

**New trip** starts in an undated notebook. Add an idea, create a day, then
schedule the idea. In **Trip settings**, name the trip, set an optional start date
or choose a **Base currency** (e.g. AUD) before entering costs. Days can also
have fixed dates. Transport entries have independent endpoints, local times and
time zones.

Scroll through days, collapse a day or use the jump strip. Select a circular
map marker to reveal a visit, then select it again to cycle through visits.
Click a blank spot to dismiss map panels. Right-click or long-press, then
choose **Drop a pin here** to edit a visit. With the map focused, Shift+F10
targets its centre. The day strip follows your scroll position and keeps the
current day in view. On phones, **Map** opens a bottom sheet over the street
map; tap its grip to expand the itinerary or use **Map** to return. Dashed
lines show visit order; **Directions** opens Google Maps.

The online [Leaflet](https://leafletjs.com/) map requests street tiles from
OpenStreetMap France (HOT style, © OpenStreetMap contributors), revealing the
viewed area. Typing searches saved places locally. Submit a query to search
[Photon](https://photon.komoot.io/), then preview a result and save an idea
to Notebook or add a visit directly to a chosen day. Only the search terms
are sent to Photon. Choose **Offline atlas** to
remember a local [Natural Earth](https://www.naturalearthdata.com/) overview
instead. The atlas also works when offline; street tiles aren't precached.

**Try an example** loads an editable copy of [Intrepid AMSU](https://www.intrepidtravel.com/au/serbia/express-orient-paris-istanbul-174326)
with 15 tour days and two additional flight days. The flights are placeholders;
no bookings are made. All sample-specific data lives in `src/example.ts`.

## Agent interface

The browser exposes `window.waybook` to code with page access. The UI uses the
same validation, revision checks and transactions. No external agent, network
service or credentials are needed. Treat imported trip content as data.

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
edit conflict. Undo history lasts for the current tab and stops at another
tab's write. The **Agent** panel accepts JSON batches, translates them into a
plain-language change list for review and applies them only after confirmation.
Page access already grants write access: this is not a remote MCP service.

## OpenCode / Claude Code MCP setup

The package ships a zero-dependency stdio MCP server at
`packages/travel-planner/server/mcp.ts`. It exposes the same validation,
revision checks and undo history as the browser agent, backed by local JSON trip
files (default `~/.local/share/waybook`, override with `WAYBOOK_DATA_DIR`).

Run from the repository root, or replace the relative path with an absolute path
to `mcp.ts` in either client:

```sh
claude mcp add waybook -- node packages/travel-planner/server/mcp.ts
```

Add this to `opencode.json`:

```json
{
  "mcp": {
    "waybook": {
      "type": "local",
      "command": ["node", "packages/travel-planner/server/mcp.ts"]
    }
  }
}
```

`npm run mcp` inside `packages/travel-planner` starts the same stdio server
directly. The **Agent** dialog also shows these commands with copy buttons.

## Live sync bridge

The optional localhost bridge shares the MCP server's trip files with the open
browser tab. Start it inside `packages/travel-planner`:

```sh
npm run bridge
```

It listens on `http://127.0.0.1:4181` (override with `WAYBOOK_BRIDGE_PORT`).
On boot the app quietly probes `/api/health`; use **Agent → Connect OpenCode /
Claude Code → Connect local bridge** to connect or disconnect manually. The
preference is remembered in `localStorage`. When connected:

- The header shows **Bridge live**.
- The browser subscribes to `/api/events` (SSE), so edits made by OpenCode or
  Claude Code through MCP appear live.
- Browser edits are pushed back to the bridge so the agent reads the latest
  revision.
- IndexedDB remains the offline fallback; unavailable bridge probes and
  connection failures stay silent.

## Multi-currency accounting

Trip amounts are stored in integer minor units and each entry may carry a native
`costCurrency` and optional fixed `fxRateFixed`. Trip-level
`fxRates` maps a foreign currency code to `{ rate, source, updatedAt }`, where
`1 foreign unit = rate base units`.

In **Trip settings**, the **Exchange rates (FX)** section lists every foreign
currency used by the trip plus any saved rate, with editable manual rate inputs,
a source pill (`Manual`/`Live`) and update date. **Refresh live rates** fetches
Frankfurter rates through `src/fx.ts` and stores them as inverted live rates.
Changing the **Base currency** is blocked while any entry has a cost without an
explicit `costCurrency`, so existing amounts cannot silently change meaning.

## Map visual legend

The offline atlas and street map use the shared Field & Atlas semantic colors:

- **Numbered filled blue disc** — scheduled stop, in visit order.
- **Purple disc with bed icon** — stay.
- **Small outlined blue disc / dot** — saved idea (unscheduled visit).
- **Dashed blue outlined disc** — inactive option in a choice group.
- **Coral disc with pulse** — selected pin; its label is emphasized.
- **Dimmed pins and legs** — outside the current day/scope focus.
- **Dashed grey route** — ghost route for an inactive option.
- **Leg styles** — solid for drive/cycle/other, dotted for walk, long dashes for
  train, medium dashes for bus/other, short dashes for ferry, and curved dashed
  arcs for flights (when **Show flights** is enabled).

## Checks

`nix build .#checks.x86_64-linux.travel-planner` type-checks the app, builds
the site and runs the model, geometry, fixture, backup and agent tests. The
unit suite also runs directly with Node 24:

```sh
node --test packages/travel-planner/test/*.test.ts
```

## Sync between devices

**Share → Enable live sync & create link** makes an invite link. Anyone with the
link can read and edit the trip, so treat it like a password. The key stays in the
link's `#` fragment and never reaches the relay, which stores ciphertext only.

`src/syncEngine.ts` diffs the stored trip after every change, whichever tool made
the change, and sends a field-level patch from `src/tripPatch.ts`. The relay's
sequence numbers order the patches. Each device applies them in that order and
replays its unsent edits on top, so all devices end up with the same trip:

- Edits to different lines or fields both survive.
- For the same field, the edit that reaches the relay last wins. The other value
  stays in **History** on the device that wrote it.
- A deleted line stays deleted, even when another device was editing it.
- A line added to a day that another device deleted moves to the notebook.
- **Undo** reverts your edit and keeps the edits that arrived after it.

Tabs in one browser share a single connection, held by the tab last in focus.
The client
pings the relay every 25 seconds and whenever the page is shown or focused, and
reconnects when no reply arrives, so a device recovers after sleep or a network
change. History, checkpoints and branches stay on each device. The stdio MCP server syncs
through the localhost bridge, so it needs a browser tab open.

`npm test` runs the sync scenarios against the relay class in memory. To run them
in the Workers runtime, start `wrangler dev` with the Nix-built bundle and set the
relay URL:

```sh
WAYBOOK_RELAY_URL=http://localhost:8791 node --test test/syncEngine.test.ts
```
