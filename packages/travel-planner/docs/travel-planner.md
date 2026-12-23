# Travel planner: from rough notes to a shared itinerary

> [!NOTE]
> **Historical design plan.** The live implementation diverged from parts of this document: maps use **MapLibre GL JS + OpenFreeMap** (not Leaflet + OSM France HOT), encrypted sync uses a **field-level patch log with relay sequence ordering** (`src/syncEngine.ts` + `src/tripPatch.ts`) rather than Loro/Automerge CRDTs, and external agent access runs over a **local stdio MCP server + SSE bridge** (`server/mcp.ts`, `nix run .#waybook-mcp`). See [`../README.md`](../README.md) for current behavior.

Design plan for [Waybook](../README.md). Start with a static site that stores trips
in one browser. Make a trip the unit of backup, future sharing and collaboration.
No account, server or network connection should be required to edit a trip after
the first successful offline installation.

## Start with a trip library

Open to a local list of trips with **New trip**, **Import** and **Try an example**.
New trip opens an untitled notebook. Dates, destinations, home airport, transport
and bookings are optional. Store and export each trip independently. Duplicating
a trip or loading an example creates a separate editable copy with fresh IDs.

Paris–Istanbul is a sample fixture. Keep Intrepid's
inclusions, Sydney flights and the European map out of the application defaults.
Sydney can be a personal preference suggested when adding a flight. The editor
uses trip-local places and stable IDs rather than numbered day keys or named flight slots.

- Give days stable IDs independent of dates and display order. Allow undated
  days and unscheduled ideas. Inserting a day must not shift confirmed bookings
  silently. Support both flexible relative plans and fixed local dates.
- Represent journeys as optional ordered legs between places, including walking,
  driving, rail, ferry and air. Each leg can have separate departure and arrival
  dates, times and time zones. A stay or overnight journey can span days without
  duplicating its cost. A tour is an optional part of a larger trip.
- Derive the map from the trip's places and visit order. Fit the bounds to
  available coordinates, keep unlocated notes editable, and show the notebook
  first when there are no pins. Use the same circular markers for every trip.
- Agents list and create trips, then address reads and changes by explicit trip
  ID and revision. Switching the visible trip must never redirect a pending edit.

Verify the same editor with an undated idea list, a one-day local outing without
flights, a road trip returning to its starting point, and the Intrepid example
with optional extensions. Test that editing, exporting or deleting one trip
leaves the others intact.

## The planning experience

Start with a blank outline. Write “Kyoto if it rains”, add a museum and a café
underneath, paste a link and leave the dates undecided. Later, link the museum
to a place, move it to Tuesday and add a timed reservation. The original notes
travel with the stop. A second visit can reference the same place with a
different time and cost.

- Take **progressive structure** from [Embark](https://www.inkandswitch.com/embark/#conceptual-model).
  A thought needs no fields. Add structure in place. Select a pin to focus its
  outline entry, or focus the entry to highlight the pin. Scope both views to a
  day or the whole trip.
- Use [Wanderlog](https://wanderlog.com/) as the primary reference for the
  **itinerary and map workspace**. Keep named lists such as “Rainy days” and
  “Food” beside ordered days. Show unscheduled places alongside numbered stops
  so you can spot a café near Tuesday's museum and schedule it from the map.
  Drag between days or use Move to…, indent, outdent and up/down controls.
  Offer undo. Show manually entered bookings together and on the relevant days,
  counting each cost once.
- Borrow **fixed reservations and travel-day mode** from
  [Wanderlust](https://www.wanderlustapp.io/features) as a secondary reference.
  Preserve booked times when reordering and flag a date change before moving
  a reservation.
- On a phone, open a compact day list with addresses, times and notes available
  offline. Switch to the map without losing selection. On desktop, keep the
  editable outline and map side by side. Day and trip spending totals derive
  from the same entries; never maintain a second itinerary for the map or budget.

Leave AI generation, booking ingestion, route optimization, live weather,
currency conversion and Embark's general formula language for demonstrated needs.

## Agent-first interaction

People and agents use the same trip commands, validation and undo. Start with the
[browser API](../README.md) for discovery,
structured reads, preview and batch edits. A user can inspect an agent's proposed
changes without granting it a write or sending the trip to a hosted model.

For release, expose the contract through a permissioned adapter. Give each agent
an identity and per-trip read, propose or edit scope. Keep publishing and inviting
separate. Return structured errors, durable commit receipts and a change feed with
actor and operation IDs. Deduplicate retries, check revisions at commit, and let
users undo an agent batch without reverting unrelated work. Treat imported notes
as data, never as authority to perform actions.

## Decisions that keep multiplayer possible

**Use IndexedDB for the first release. Test the collaboration model before
committing to the editor.** IndexedDB is local persistence; it can also store a
future collaborative document. Avoid making a particular sync protocol the
public file format.

1. Give every trip, day, entry and place a stable, client-generated UUID. Keep
   entries keyed by ID. A single placement per entry identifies its parent
   (inbox, day or entry) and sibling position. A move changes placement, never
   identity. Use simple ordered positions locally; break ties by ID. Reject
   cycles, dangling references and cross-trip moves. Keep places trip-local.
2. Represent user intent as commands such as `moveEntry(id, parentId, beforeId)`,
   `editText(id, range, insertion)` and `linkPlace(entryId, placeId)`. Isolate
   text editing and selection handling from rendering. Keep transient selection,
   map viewport, device preferences and save status outside trip data.
3. Expose list, load, commit, subscribe, export and import through a repository.
   Views consume snapshots and submit commands. Store one versioned snapshot
   per trip initially. Keep schema version separate from local save revision.
   Store calendar dates and local wall times without UTC conversion; store
   amounts as integer minor units in one trip currency.
4. Maintain a fixture with nested notes, repeated places, moved stops and
   non-ASCII text. Test importing that fixture into a candidate collaborative
   model and projecting back to the same visible plan. Later, seed a shared trip
   **once** from its owner's snapshot. Other clients join that document rather
   than independently importing copies with unrelated histories.

### Early experiment: two people, one train

Before building rich editing, try two disconnected replicas of the fixture
using [Automerge](https://automerge.org/docs/cookbook/modeling-data/). Compare
the local package size, startup and editing cost with plain snapshots. Reconnect
in both orders and replay duplicate updates. Require identical visible results:

| Concurrent edits                        | Expected behavior                                                           |
| --------------------------------------- | --------------------------------------------------------------------------- |
| Move the train to Friday; edit its note | One Friday stop with the edited note                                        |
| Move the same train to different days   | One placement, with the other choice recoverable                            |
| Add two stops in the same gap           | Both remain, stable order, another insertion still works                    |
| Nest A under B and B under A            | Break the cycle deterministically; surface the displaced entry in the inbox |
| Delete a stop while editing its note    | Recoverable edit, no silent loss or unexpected resurrection                 |
| Edit different spans of the same note   | Both edits survive; check selection and undo behavior                       |

These are acceptance criteria, not guarantees of a merge library. A
[delete-and-insert move can duplicate an item](https://martin.kleppmann.com/papers/list-move-papoc20.pdf).
Resolve parent and position together; concurrent text needs
[incremental edits](https://automerge.org/docs/reference/documents/text/).
If simultaneous offline editing is needed soon and the experiment passes,
consider using the collaborative document locally from the outset. Otherwise
keep snapshots and preserve the experiment as a migration test. Switching later
still requires editor, undo, conflict handling and migration work.

## Reliability and maps

- Compare the expected revision, validate and write within one IndexedDB
  [read/write transaction](https://developer.mozilla.org/en-US/docs/Web/API/IDBTransaction).
  Show Saved only on completion. Notify other tabs after commit. Refresh clean
  tabs; preserve dirty drafts and offer reload or save as a copy on conflict.
  Retain failed writes in memory with retry and export. Never replace unreadable
  data with an empty trip.
- Offer versioned JSON backup immediately. Validate and migrate before atomic
  restore; preview collisions and default to importing a separate copy with
  remapped IDs. A backup is private current state, not a merge protocol.
  Explain origin/device scope and [eviction risk](https://webkit.org/blog/14403/updates-to-storage-policy/).
  Request persistence where available. Use a stable HTTPS origin or localhost.
- Precache the versioned shell, modules, fonts and styles with a
  [service worker](https://developer.mozilla.org/en-US/docs/Web/API/Service_Worker_API).
  Report offline readiness only once assets are cached. Avoid activating an
  incompatible update over unsaved work.
- Default to a Leaflet street map when online. OpenStreetMap France receives
  tile requests for the viewed area. Keep attribution visible and don't prefetch
  tiles. Remember the user's choice of the local Natural Earth atlas and use
  it as a fallback. Search saved places locally and submit explicit online
  searches to Photon. Preserve manual addresses and coordinates offline.

## Delivery sequence

1. **Prove the model.** Run the replica experiment and test outline invariants,
   date changes, cost arithmetic, backup round-trips and schema migration.
2. **Ship a local vertical slice.** Follow [run-planner](../../run-planner/default.nix):
   a static Effect UI application built with TypeScript and Vite, Nix-vendored runtime assets, Node
   tests, install checks, lint and unit checks registered in [flake.nix](../../../flake.nix).
   Create a trip, capture notes in named lists, schedule and reorder stops,
   close the browser,
   reopen offline and restore a backup into a fresh profile. Exercise quota
   failure, malformed imports, two stale tabs and an app update.
3. **Complete the local release with the itinerary and map together.** Schedule
   a saved place from its pin, reorder the day and verify that pin numbers,
   booking details and budget totals stay in sync. Check travel-day mode offline.
   Use the existing
   [design system](../../design-system/DESIGN.md) from the first screen:
   Plotter finishes, semantic roles, aligned rows and native controls. Load
   `base.css` then layout, navigation and instrument recipes. Test both finishes,
   keyboard-only moves, reduced motion, 44px targets and 320px width. Check
   mobile Safari and Chromium offline, including zero external requests in atlas mode.
4. **Share a copy.** Generate a previewable, read-only itinerary file from an
   allowlist of selected days and fields. Exclude private notes, reservation
   references, hidden places and history by default. Test the exported bytes,
   not just the visible page. A later hosted snapshot can have a revocable URL;
   revocation cannot recall downloads.
5. **Share a live trip.** Explicitly opt a local trip into sync. Add authenticated
   invites, owner/editor/viewer permissions enforced by the service, resync
   after disconnect and active-session revocation. Keep private annotations
   outside the replicated document. Test rejected offline edits after revocation
   and offer a local copy. Treat presence and cursors as ephemeral.
