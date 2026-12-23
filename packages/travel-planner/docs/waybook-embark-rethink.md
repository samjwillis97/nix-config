# Waybook Evaluation & Embark-Inspired Rethink (Waybook 2.0)

> [!NOTE]
> **Historical evaluation & design doc.** Some proposals here (Loro/CRDT sync, ProseMirror inline editor, Leaflet map assumptions, remote OAuth MCP Worker) differ from the live implementation, which uses **MapLibre GL JS + OpenFreeMap**, an **Effect UI inline living outline**, a **field-level patch log** over a blind SQLite Durable Object relay, and a **local stdio MCP server + SSE bridge** (`nix run .#waybook-mcp`). See [`../README.md`](../README.md).

Synthesis of a 16-agent DeepSeek Flash evaluation and research swarm (live browser torture test, code/model/UI/agent audits, Ink & Switch Embark/Potluck primary analysis, spatial hypertext, structured outliners, competitor teardowns, travel-planning HCI literature, temporal-spatial encoding, multiplayer/agent patterns, form-factor design, Effect UI architecture, and adversarial review), verified against `packages/travel-planner/src/` (13,620 LoC TypeScript + 6,424 LoC CSS = 20,044 LoC) and primary sources.

---

## 1. Brutal Evaluation of Current Waybook

### What works and should be kept

- **Local-first storage & data integrity (`src/store.ts`, `src/model.ts`):** Single-transaction IndexedDB CAS writes with `expectedRevision`, cross-tab `BroadcastChannel`, versioned JSON backup/import with UUID remapping, strict validation, integer `costMinor` currency handling, and offline PWA caching (`offline.mjs`, `worker.js`).
- **Pure command/preview architecture (`src/model.ts`, `src/agent.ts`):** Side-effect-free `propose(trip, batch)` with atomic revision-checked batches and `window.waybook`.
- **Map craft & offline resilience (`src/geo.ts`, `src/Map.ts`, `src/StreetMap.ts`):** Offline Natural Earth SVG atlas (`public/world.svg`) with automatic fallback after tile errors, dateline longitude unwrapping, deterministic ring pin layout with leader lines, right-click/long-press/Shift+F10 pin menu (`src/pinMenu.ts`), and keyboard pan/zoom.

### Why it still feels like a CRUD form app (5 root causes)

1. **Closed, normalized database records force premature structure (`src/types.ts`, `src/model.ts`)**
   - Trips are three rigid tables (`days[]`, `entries[]`, `places[]`) with closed enums (`Kind`: `note | visit | stay | leg | meal`) and strict unknown-key rejection.
   - No named idea buckets ("Kyoto if it rains", "Food" exist only in `travel-planner.md`, not code), no rich prose or inline place references, no fuzzy dates ("Late Oct · ~4 days"), and no IANA timezone/duration math (`zone` is unvalidated free text; `warnings()` only checks lexicographic `endTime < time` on matching dates).
   - Recording an unbooked hotel contender via `Add idea → Stay` expands a 10-row check-in/check-out/timezone/cost form.

2. **Modal property-sheet gravity and three disconnected capture paths (`src/Editor.ts` 1,736 LoC, `src/Planner.ts` 2,706 LoC, `src/Search.ts` 1,079 LoC)**
   - Every text span in the itinerary is read-only. Editing a title, time, cost, or note requires opening a modal dialog that covers the map.
   - Quick-note capture has no place lookup; `Editor.ts` `＋ New place` has no geocoder and demands manual lat/lon; map search and pin drop sit in separate flows.
   - Moving a Notebook `note` into a day leaves `kind: "note"`, hiding time/cost fields (`Editor.ts:972-973`). Clicking `Schedule` in Notebook merely opens the generic edit modal with the day unchanged (`Planner.ts:2167-2179`).

3. **Sequence, alternatives, and budget are conflated (`src/geo.ts`, `src/Planner.ts`, `src/StreetMap.ts`)**
   - `geo.ts:343-358` pushes unscheduled Notebook ideas into numbered `stopSources` (and draws a route polyline through them when `days.length === 0`).
   - `StreetMap.ts:184-201` (`groupMapStops`) merges any two stops within 180 m even across different days, scrambling multi-day city itineraries.
   - `Planner.ts:1661-1668` sums `costMinor` across every entry—mutually exclusive unbooked hotel contenders (`$420` + `$380`) inflate `TOTAL` to `$800.00`.

4. **Passive, whole-trip map with weak document choreography (`src/App.ts`, `src/StreetMap.ts`)**
   - Document-map sync is a single scalar `selectedId`. You cannot hoist/scope the map to one day or bucket, compare two options side by side, or visually separate stays, transit modes, alternatives, and unscheduled ideas (everything shares one dashed line).
   - `makeDataKey()` includes stop titles, so editing a typo tears down and rebuilds every Leaflet layer.
   - Mobile (`<=800px`) toggles between full itinerary (map hidden) and a fixed 50dvh split sheet (`style.css:915-956`), with no peek detent and no live mini-map context while browsing the outline.

5. **Developer-console agent UX & desktop-copy Travel Day (`src/App.ts`, `src/changes.ts`, `src/Planner.ts`)**
   - `Agent` opens a raw JSON `<textarea>` pinned to one exact revision; `changes.ts` hides old→new values, omits same-day reparenting, drops warnings, and forces all-or-nothing apply. Undo (`agent.ts:202-256`) is in-memory per tab and wipes on reload.
   - `Travel day` is the desktop planning outline with checkboxes—not an offline, one-thumb, high-glare station execution view.

---

## 2. What Embark & Potluck Teach Us (and What to Reject)

### Adopt

- **Living document as context hub (Embark):** Preserves _why_ choices were made (hedges, tradeoffs, links, notes) right next to structured facts—eliminating the need to keep Google Docs open beside a planner.
- **Constructive ambiguity & progressive structure (Shipman & Marshall; Embark):** Let thoughts start as plain text and promote to places, times, costs, or days in place without forms.
- **Subtree-scoped projections (Embark + Workflowy/Bike):** Map, Feasibility, Budget, and Travel Day are pure derived views over any focused subtree—never a second editable copy of the trip.
- **Non-destructive computed marginalia (Potluck):** Travel times, slack, and cost totals appear as calm live annotations beside prose, never overwriting human text.
- **Glue without lock-in (real-world Docs + Maps + Sheets benchmark):** Fast offline access, zero paywalls, open export, and provenance-stamped facts beat bloated travel apps.

### Reject

- **User-authored formula syntax & regex searches:** Embark's `/` formulas suffer from concrete-argument staleness (Appendix I) and CLI discoverability; Potluck's regex/JS searches alienate non-programmers. Use built-in, zero-syntax travel recognizers and scope-bound live projections instead.
- **Implicit, ambiguous semantics:** Never guess whether a list is a sequence or competing options. Explicitly model: (1) committed sequence vs. exclusive alternatives, (2) scheduled vs. unscheduled, (3) fuzzy vs. fixed time, and (4) booked vs. estimated spend.
- **Pure infinite canvases & auto-generated AI plans:** Infinite canvases fail on time, mobile, and >100 items. GroupTravelBench (2026) shows frontier LLMs score <12% plan validity on multi-person trips with conflicts.

---

## 3. Proposed Form Factor: Waybook 2.0

**Living Trip Outline + Scoped Cartographic Lens** — a prose-first outliner where inline mentions, exclusive option groups, and live marginalia drive a layered, scope-aware map.

### Unified Document Tree (`TripDoc`, `schemaVersion: 2`)

Replace `days[] / entries[] / places[]` with a normalized block forest (`rootIds`, `blocks: Record<Id, Block>`, `proposals: Proposal[]`):

- **`note`:** Freeform prose or bullet; zero required fields.
- **`bucket`:** Named unordered list (`"Kyoto if it rains"`, `"Food"`, `"Packing"`). Located items render as hollow, unnumbered pins—never routed.
- **`day`:** Temporal container supporting three visually distinct certainty states (Potter et al., VIS 2025: transparency outperforms dashing for temporal uncertainty):
  - _Elastic / undated_ (`Kyoto · 3 nights · dates open`): translucent/soft-edged.
  - _Soft window_ (`Tue · afternoon · ~90 min`): soft translucent bar.
  - _Fixed anchor_ (`09:30–11:00 Europe/Paris · Booked`): solid bar with IANA timezone + derived UTC instant for accurate cross-dateline flight ordering and transfer checks.
- **`option-group`:** Exclusive alternatives (competing hotels, rain-swap sidecars) with `activeChildId`. Enforces the **single-count invariant**: only the active option enters routes, slack math, and committed totals (`Booked` / `Planned`). Unselected options render as ghost pins and delta chips (`+$40 · 12 min closer`).
- **`stop` & `place`:** Moving a located `note` into a `day` promotes it in place with inline time/cost/booking facets while preserving prose and child notes. `place` is canonical and referenced via inline `@mention` (`refId` + `fallbackLabel` for CRDT dangling-ref resilience). Stays span nights without duplicating cost; legs link two `@place` mentions with mode and separate departure/arrival IANA zones.
- **`decision` (multiplayer-ready):** Question + alternatives + attributed `must | prefer | avoid | reject` stances so vetoes are visible rather than hidden by majority polls.

### Desktop & Mobile Interaction Model

- **Zero-modal 90% flow (Desktop):**
  - Keyboard-native outline (`Enter`, `Tab`/`Shift+Tab`, `Alt+↑/↓`, `Cmd/Ctrl+.` hoist into any subtree, `Cmd/Ctrl+K` jump).
  - Typing `@place` or pasting a Google/OSM/Apple Maps URL opens a caret-anchored local+Photon combobox and drops a pin in one frame.
  - Built-in gentle recognizers (Potluck without regex): typing `2pm`, `~90m`, `€22`, or `if rain` offers a quiet one-click chip (`Set 14:00?`, `Add €22?`, `Make rain option?`). Ignoring leaves plain prose untouched.
  - Clicking any inline time/cost/mode/booking chip opens a compact anchored popover. A non-blocking **Details Drawer** (keeping the map visible) handles heavy flight/stay/confirmation records.
- **Document–Map Choreography:**
  - Two-track state: `MapScope` (which subtree is spotlighted) + `CameraIntent` (`User` lock on manual pan/zoom; `ScopeFit` only on explicit Fit; `Reveal` pans minimally only if a selected pin is off-screen). Focusing or hoisting Day 2 dims out-of-scope pins to 0.22 opacity **without moving the camera**.
  - Layered visual grammar: numbered solid stops (committed day order), mode-styled legs (walk/rail/drive/flight), unnumbered home-anchor stays, hollow unscheduled ideas, ghost alternatives, and a transient **Staged Tray** for collecting 2–4 pins while browsing the map and dropping them at `lastDocCursor`.
  - Calm Tufte-style marginalia on day headers (`6h10 out · 1h40 transit · 2h10 slack · €85 est`) and inline transfer warnings (`short by 12 min` or `transfer unverified` offline).
- **Mobile & Dedicated Travel Day Mode:**
  - Planning view adds a persistent **64px live mini-map ribbon** above the outline expanding into a 3-detent sheet (stop peek / half list / full outline) with 44px tap alternatives for every drag gesture.
  - **Travel Day** becomes a dedicated offline-first chronological **Today** projection: pinned "Now / Up Next" card, local time + timezone badge, 1-tap copy address and confirmation code, 1-tap Google/Apple Maps deep-link, zero drag/edit chrome, and a single bottom `+ Add impromptu stop` button writing back to today's day block.

### Human-Native Agent Collaboration

Replace the raw JSON `<textarea>` modal (move raw batch inspection to a developer toggle) with **Proposal Overlays**:

- Agents submit `Proposal { id, baseRevision, author, rationale, hunks[] }` anchored to block IDs.
- Pending changes render **in place** in the outline and on the map (inline `10:00 → 14:00` diff chips, pulsing ghost pins, collapsed research branches carrying `source` and `retrievedAt`).
- Users accept, reject, or tweak **per hunk**; non-conflicting hunks auto-rebase across newer revisions.
- Expand `window.waybook` with `resolve`, `searchPlaces`, `queryScope`, `subscribe`, `propose` (store-minted UUIDs), and persisted per-actor undo.

### Technical Architecture

- **Editor × Effect UI:** Effect UI (`4.2.1`) controls only standard form elements and prescribes `Mount.makeStream` for rich editors (`effect` AI docs `90_ui/07_browser/10_mounts.ts`). Avoid building custom `contenteditable` in Effect UI vdom.
  - _Slices 1–2:_ Controlled single-block inline editors + caret-anchored `@` combobox + atomic inline chips (fast delivery, minimal IME/bundle risk).
  - _Slice 3:_ Constrained **ProseMirror** kernel mounted via `Mount.makeStream` (`doc -> block+`, `text | mention_atom`), synced to canonical `TripDoc` JSON without per-keystroke global Effect UI re-renders.
- **Maps:** Introduce a pure memoized **`MapProjection`** in Slice 1 (fixing `geo.ts` unscheduled numbering, cross-day 180 m merging, and Leaflet full-layer teardown). Upgrade the online layer to **MapLibre GL JS** (`Mount.makeStream`, vector tiles + clickable basemap POIs + optional PMTiles packs) in Slice 3 while keeping `JourneyMap` SVG atlas permanently as the zero-network/no-WebGL fallback.
- **Persistence → CRDT:** Deterministic v1→v2 migration preserving UUIDs, persisted undo ring buffer in IndexedDB, and CRDT-ready block structure (`children[]`, `refId + fallbackLabel`) so Automerge can be swapped in behind the repository boundary later without UI rewrites.

---

## 4. Phased Build Plan (3 Vertical Slices)

1. **Slice 1 — Kill the CRUD Form & Fix Core Semantics**
   - `TripDoc` v2 + v1 migration (`bucket`, `option-group`, fuzzy window, IANA `zone` + UTC instants, single-count `Booked`/`Planned` budget, persisted undo).
   - Inline-editable blocks and chips, caret-anchored `@` local+Photon combobox, Maps URL paste, auto-promotion on move to day, and thin non-blocking Details Drawer replacing the 1,736-line modal monolith.
   - Pure `MapProjection` with `MapScope` dimming (zero camera jumps), fixed unscheduled pin/route semantics, fixed cross-day grouping, and in-place Leaflet layer diffing.
   - _Gate:_ Blank trip → 1 dated day + 2 stops + 1 timed item + 1 competing hotel option (single-counted) in <60 s with zero modals and zero camera jumps.
2. **Slice 2 — One-Thumb Travel Day, Marginalia & In-Place Agent Proposals**
   - Dedicated offline 320px/44px chronological Travel Day projection + 64px mobile mini-map ribbon + 3-detent map sheet.
   - Day-header feasibility marginalia + soft/hard temporal uncertainty styling.
   - Persisted `Proposal` overlays with per-hunk in-place accept/reject, ghost pins, collapsed cited research branches, and `window.waybook` v2 verbs.
   - _Gate:_ Offline 320px touch run (<100 ms p95, zero network in atlas mode); human accepts one agent hunk and rejects another in place without touching JSON.
3. **Slice 3 — Tactile Outliner Kernel & Vector Cartography**
   - Constrained ProseMirror kernel via `Mount.makeStream` (Safari/CJK IME verified + built-in Potluck recognizers).
   - MapLibre GL JS online upgrade behind `MapProjection` + Staged Map Tray + clickable basemap POIs.
   - Allowlist read-only share export + 6-case Automerge concurrency test matrix (`travel-planner.md`).
