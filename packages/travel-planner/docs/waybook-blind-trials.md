# Waybook 2.0 — Blind-Trial Synthesis

**Author:** Lead UX Researcher & Staff Engineer synthesis
**Inputs:** 8 blind human trials (`agent-handoff-trial`, `existing-tour-customize`, `family-day-out`, `kyoto-messy`, `london-couple-disagree`, `rainy-saturday-melbourne`, `roadtrip-bluemountains`, `solo-backpacker-japan`) + 6 research tracks + spot-check of `LivingOutline.ts`, `TravelDay.ts`, `store.ts`, `main.ts`, `DetailsDrawer.ts`, `photon.ts`
**Date:** 2026-12-22

---

## 0. Executive framing

Waybook 2.0 is not failing at trip editing breadth; it is failing at three trusts:

1. **Will my work still be there?** (persistence/profile trust, no URL route, no recovery)
2. **Can I actually get from A to B in space and time?** (global geocoder, one-endpoint directions, no travel times/pacing)
3. **Does the UI mean what it says and do what I clicked?** (Options/Compare semantics, blur/pointer click races, contradictory totals, cramped mobile)

All six research tracks corroborate the observed clusters. Several are **confirmed in source**; persistence is a **mixed root cause** and is treated honestly in §2.

Trial count legend: “n/8” counts distinct blind sessions whose audit records the failure, not raw event count.

---

## 1. Top 10 Verified Problems Ranked by Human Impact

Ranking weighs: (a) outcome damage (lost work blocks task), (b) how many blind humans hit it, (c) whether it defeats the user's core goal, (d) severity of silent wrong-state.

### #1 — Trip edits disappear; tab resets to `about:blank`; reopening shows only the example trip

**Hit:** 6/8 (`roadtrip-bluemountains`, `rainy-saturday-melbourne`, `london-couple-disagree`, `existing-tour-customize`, `family-day-out` ×2 rebuilds, `agent-handoff-trial`). Family built the trip 3 times; London twice.
**Exact failure:** mid-task URL becomes `about:blank` (`Invalid response: EOF while parsing a value...`, `Unknown ref: e302`, `[agent-browser] launched browser`). Reopening `Your trips` shows only `EXAMPLE TRIP / Paris → Istanbul` (`Open example`); user's trip is absent. App simultaneously advertises `On device`, `Private to this browser`, `IndexedDB local · Offline ready`, with no last-saved timestamp, no dirty draft, no export cue.
**Code check / root cause:** **Primary cause is environment/browser-profile loss, not an app DB-wipe path.** `store.ts` has no clear-all/delete-all; each mutation is a `readwrite` transaction with optimistic revision check; `remove` only deletes by explicit ID. A fresh empty profile produces exactly “only Open example” because the example is a template button (`App.ts` `Open example`), not a seeded IDB record. However app code **amplifies** the loss:

- `openStore()` requires IndexedDB + BroadcastChannel and rejects rather than fallback, but never calls `navigator.storage.persist()`/`persisted()`.
- Active trip ID is not in the URL/history; reload always returns to the landing/picker.
- No lifecycle flush on `visibilitychange`/`pagehide`, no draft journal, no restore prompt.
- `main.ts` registers a service worker in PROD and reloads on `controllerchange` when no dialog/drawer is open — reload lands on picker, not active trip (cannot create `about:blank`, but exacerbates “trip vanished”).
- Persistence research confirms IndexedDB is best-effort/evictable and private-mode data dies at session end; labels overclaim offline durability.
  **Research:** `research-persistence-trust-mobile.md` — [MDN storage quotas/eviction](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria), [web.dev persistent storage](https://web.dev/articles/persistent-storage), [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/), [Chrome Page Lifecycle](https://developer.chrome.com/docs/web-platform/page-lifecycle-api), [History API](https://developer.mozilla.org/en-US/docs/Web/API/History_API/Working_with_the_History_API).
  **Evidence quality:** root cause of browser reset is likely harness/browser daemon under parallel load (roadtrip persisted after persistent profile; `Unknown ref`/EOF are automation/CDP errors). App-trust failure is fully real and reproducible regardless.

---

### #2 — Directions and routing are not A→B; no between-stop routes, distances, drive/walk/transit times, or pace

**Hit:** 5/8 core (`roadtrip-bluemountains`, `kyoto-messy`, `solo-backpacker-japan`, `family-day-out`, `london-couple-disagree` partial; `existing-tour-customize` hand-typed 8 train durations).
**Exact failure:**

- Map shows straight dashed lines with no roads, distance, or travel time. `Fit trip on map` has no route action. Roadtrip user hand-typed `Leg` notes and invented `~1 h 45 min`; Kyoto user typed bus/subway plans manually.
- Travel-day `Directions` opens `https://www.google.com/maps/dir/?api=1&destination=-33.7140402,150.3116007` (no `origin`) → Google used `Your location` near Newcastle → `Driving 3h 9m` to Katoomba. Apple Maps `?destination=...` left `From` empty.
- Train/stay duration fields blank until manual entry; `+ time` popover ambiguous between departure, part-of-day, minutes.
- No pacing: Plan shows stop durations but no end time/day total/slack/overlap; `family-day-out` zoo ended 12:30, lunch 12:45 with 10–12 min walk and six people, no warning. Travel day reveals `~150m`, `~90m`, `~75m` (fragmented formatter).
  **Code check / root cause (confirmed):** `TravelDay.ts` constants `GOOGLE_MAPS_DIR_BASE = ".../dir/?api=1&destination="`, `APPLE_MAPS_DIR_BASE = "https://maps.apple.com/?daddr="`; `mapsDirectionsUrl(baseUrl, place)` only appends one place coordinate/name. `resolvePlaces` picks `targetPlace = entry.kind === "leg" ? (toPlace ?? place) : place`; `directionsUrl(targetPlace)` emits **destination only** in both Up Next and stop cards. No route/leg graph, no travel-time lookup, no pacing computation in model. Durations are independent per-entry fields; `TravelDay` sorts by time but never compares end+travel to next start.
  **Research:** `research-routing-pace-transit.md` — [Google Maps URL origin/destination/travelmode](https://developers.google.com/maps/documentation/urls/get-started), [Apple unified map URLs](https://developer.apple.com/documentation/mapkit/unified-map-urls), [OSRM API](https://project-osrm.org/docs/v5.24.0/api/), [Valhalla](https://valhalla.github.io/valhalla/api/), [ORS restrictions](https://giscience.github.io/openrouteservice/hosted-api-restrictions), [FOSSGIS terms](https://fossgis.de/arbeitsgruppen/osm-server/nutzungsbedingungen/), [Buehler planning fallacy](https://bear.warrington.ufl.edu/brenner/mar7588/Papers/buehler-et-al-1994.pdf), [UIST space-time choice](https://www.dgp.toronto.edu/~karan/papers/space-time-choice-uist21.pdf), [FHWA reliability buffer](https://rosap.ntl.bts.gov/view/dot/42317/dot_42317_DS1.pdf).

---

### #3 — Place search is global/name-only, misses trip geography, gives noisy results, and is slow/gated

**Hit:** 7/8 (`existing-tour-customize`, `agent-handoff-trial`, `rainy-saturday-melbourne`, `family-day-out`, `solo-backpacker-japan`, `roadtrip-bluemountains`, `kyoto-messy` slowness; London ambiguous Heathrow).
**Exact failure:**

- `café` → Belgrade kafana + Brazil `Cafelândia`/`Cafezal do Sul` in Paris trip.
- `Belém` top 3 Brazil, one pre-selected; `hotel Lisbon` first hit Japan.
- `Osaka` top hit Virginia, USA; `Kyoto` top hit `Kyoto North-South Free Passage`.
- `cocktail bar Melbourne` → Tennessee/Ontario/Bali/Spain/Miami; `Regent's Park playground` → Melbourne/Berkeley/Madison; `Broad Walk Cafe Regent's Park` → nothing; `Pizza Express Marylebone London` → KFC Charing Cross only.
- Branch results lack business names (`Market Lane Coffee Melbourne` = five raw addresses).
- Typing alone shows nothing; requires explicit `Search Photon online` / Enter click; Kyoto hangs 6–7 s with no progress/loading skeleton.
  **Code check / root cause (confirmed):** `photon.ts` `buildPhotonUrl(query)` sets only `q` and `limit=6`. No `lat`, `lon`, `zoom`, `location_bias_scale`, `bbox`, `countrycode`, or category/layer filter. Comments confirm Photon is used only after explicit submit, never typeahead. Result ranking in `photon.ts` is lexical local/remote name/address scoring; no distance/proximity ranking. Photon is a geocoder, not category search; public demo is not a typeahead SLA.
  **Research:** `research-geocoding-bias.md` — [Photon API v1](https://github.com/komoot/photon/blob/master/docs/api-v1.md), [Photon demo terms](https://photon.komoot.io/), [Photon categories](https://github.com/komoot/photon/blob/master/docs/categories.md), [Nominatim policy](https://operations.osmfoundation.org/policies/nominatim/), [Nominatim search](https://nominatim.org/release-docs/latest/api/Search/), [Pelias search](https://github.com/pelias/documentation/blob/master/search.md), [Google Places Autocomplete](https://developers.google.com/maps/documentation/places/web-service/place-autocomplete), [Mapbox Search Box](https://docs.mapbox.com/api/search/search-box/), [NNG search suggestions](https://www.nngroup.com/articles/site-search-suggestions/), [W3C combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/), [NNG response limits](https://www.nngroup.com/articles/response-times-3-important-limits/), [Baymard autocomplete](https://baymard.com/blog/autocomplete-design).

---

### #4 — Inline `@place` mention flow is a silent dead end and its copy implies saved-places-only

**Hit:** 6/8 (`roadtrip-bluemountains`, `family-day-out`, `solo-backpacker-japan`, `agent-handoff-trial`, `kyoto-messy` discoverability, `rainy-saturday-melbourne` similar hidden search; `london` forms ambiguity).
**Exact failure:** Typing `@Tokyo`/`@Sydney`/`@Alfama`/`@London Zoo` shows `No saved places match ...` + `Search Photon online`. Clicking it makes listbox vanish, inserts nothing, shows no spinner/error/result; text stays in thought box; user gives up on `@`. Kyoto prompt `Type a place name to filter saved places.` led user to enter six businesses as plain unlinked notes. Solo `Save idea` left stale `@Tokyo` in input; agent trial repeated stale input risking duplicate.
**Code check / root cause (confirmed):** `LivingOutline.ts`:

- `renderCaptureRow` wraps input+menu in `.wb-out__capture-wrap` with `.on("focusout", ({ within }) => within ? undefined : ClosedAtMenu({source}))`; focus leaves input toward menu/button → `at: null`; click `RequestedPhotonSearch` returns early when `at === null || at.source !== source` → **silent no-op** and menu already unmounted.
- `renderAtMenu` status copy literally says `Type a place name to filter saved places.` and `No saved places match “…”`; `Search Photon online` is the only remote path.
- `RequestedPhotonSearch` only fires on click; no typeahead/debounce; loading state exists but is destroyed if menu closes.
- Capture row clearing on successful save happens for `SubmittedCapture`, but `Save idea`/Inbox flow retains draft `@...` because clearing is not applied to the idea path (solo/agent stale input).
  **Research:** `research-inline-editor-blur.md` (blur/focusout race, [MDN blur](https://developer.mozilla.org/en-US/docs/Web/API/Element/blur_event), [W3C combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/)) + `research-geocoding-bias.md` (live typeahead, explicit status, no saved-only implication).

---

### #5 — Inline edits and first clicks are swallowed; existing day/option-group titles are effectively uneditable

**Hit:** 7/8 (`kyoto-messy`, `london-couple-disagree`, `solo-backpacker-japan`, `rainy-saturday-melbourne`, `family-day-out`, `roadtrip-bluemountains`, `agent-handoff-trial`; `existing-tour-customize` dense repeated controls).
**Exact failure:**

- Day titles: new `Day 3` briefly shows input then becomes plain button; click/double-click `Day 1`/`Day 2`/`Day 3` does nothing (only scrolls); `not_editable: Element (<button>) cannot be typed into`; all days stay default. Solo had to delete/recreate sections.
- `Compare options` group title button does nothing; no input appears; stays generic (`kyoto`, `london`, `roadtrip`).
- First `Add to Day 1`, `+ Idea bucket`, `+ Compare options` clicks swallowed; preview stayed `0 stops`, second click added (`family`, `agent`, etc.).
- Overlay `<button.wb-out__ghost-btn>` intercepts day-title click (`rainy`).
- Two bare `×` on stop with only hover/aria labels; `Delete?` read as button/prompt confusion; delete group promotes children to stray notes (`london`, `solo`, `family`).
  **Code check / root cause (confirmed in code structure):**
- `LivingOutline.ts` uses a manual pointer/blur state machine: root `.on("pointerdown", PressedPointer()).on("pointerup", ReleasedPointer()).on("click", FlushedDeferredCommits())`; day input `.on("blur", BlurredDayTitle())`; section `.on("focusout", LeftDayHead())`; entry group input `.on("blur", BlurredEntryEdit())` and `.on("focusout", LeftEntryRow())`.
- When a click starts, `pointerdown` sets `pointerDown=true` and triggers re-render; blur only stages `pendingDayCommit`/`pendingEntryCommit`; click handlers like `StartedEditDayTitle`/`StartedEditEntry` then call `modelAfterPendingFlush`, while the root `click` handler also flushes deferred commits. This create a brittle ordering between pointerdown re-render, blur staging, focus command, and click flushing; edits can be committed/cleared before the new edit state sticks. Title buttons are not stable inputs; existing titles expose no persistent affordance; group edit shares `editingEntry` so a pending entry flush can replace it.
- `ConfirmDeleteDay` inline `Delete?` renders prompt text beside `Cancel`/`Delete`; group deletion promotes children (model semantics), contrary to user expectation.
  **Research:** `research-inline-editor-blur.md` — [MDN blur](https://developer.mozilla.org/en-US/docs/Web/API/Element/blur_event), [focusout](https://developer.mozilla.org/en-US/docs/Web/API/Element/focusout_event), [W3C combobox](https://www.w3.org/WAI/ARIA/apg/patterns/combobox/), [NNG progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/), [WAI button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/button/), [NNG icon usability](https://www.nngroup.com/articles/icon-usability/), [NNG confirmation](https://www.nngroup.com/articles/confirmation-dialog/).

---

### #6 — “Options” / “Compare options” mislabels scope, creates misplaced/destructive groups, and inflates stop counts

**Hit:** 7/8 (`kyoto`, `london`, `solo`, `rainy`, `roadtrip`, `family` via day/settings confusion, `existing-tour-customize` dense controls; `agent-handoff` note counted as stop).
**Exact failure:**

- Day row `+ Options` inserts `🔀 OPTIONS / Compare options` inside Day 1; users expected day settings/optional settings (`kyoto`, `london`, `rainy`). Page footer `+ Compare options` also inserts into Day 1 / section, hiding scope.
- `Compare options` not actionable: radio item `Selected option:` cannot be promoted to a stop or attached as fallback (`rainy`); deleting group turns children into stray notes (`london`, `solo`).
- Empty group inflates stop count to 7 (`roadtrip`); compare option counted in Travel day `0 of 3 done` (`solo`); note counted as stop (`agent-handoff` 2→3 stops; `london` 2 notes vs 8 items).
- Group title locked as button (`london`, `solo`, `kyoto`).
  **Code check / root cause (confirmed):** `LivingOutline.ts` `DEFAULT_GROUP_TITLE = "Compare options"`; section button label `+ Options` title `"Add option group"` calls `ClickedAddGroup({dayId})`; footer `+ Compare options` calls same handler with `footerDayTarget` (first day), creating a `kind: group` nested in a day. `dayMarginalia` uses `daySummary(...).stopCount`; model counts active entries including notes/groups/options as stops depending kind. Model deletion semantics promote children rather than delete subtree.
  **Research:** `research-mental-model-copy.md` — [NNG mental models](https://www.nngroup.com/articles/mental-models/), [NNG information scent](https://www.nngroup.com/articles/information-scent/), [Norman signifiers](https://jnd.org/signifiers-not-affordances/), [NNG progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/), [NNG radio buttons](https://www.nngroup.com/articles/checkboxes-vs-radio-buttons/), [NNG system status](https://www.nngroup.com/articles/visibility-system-status/), [NNG heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/), [Baymard price transparency #3108](https://baymard.com/guidelines/3108-price-transparency-of-configuration-options).

---

### #7 — Totals, budget, dates, and counts contradict what is visible

**Hit:** 6/8 (`kyoto`, `london`, `existing-tour-customize`, `solo`, `rainy`, `agent-handoff`; `family` mixed units).
**Exact failure:**

- Kyoto: `Hotel Gran Ms Kyoto -$3,600.00` shown before any cost; after `$540` showed `-$3,060.00` with no label that only selected option counts. `Ideas $718.00` included hotel/daily budget notes; `Planned $0.00`; no all-in total. No nightly-rate field for stays; user wrote `$1,200/night × 3 nights` in notes.
- London: header `2 notes` vs shortlist `8 items`; `4 DAYS · 4 DAYS` duplicate; amber warning triangle no tooltip/label; `Out of date`? no.
- Existing tour: `Booked €0.00` despite two booked items with no cost.
- Solo: `0 DAYS / 1 DAY / 4 DAYS` counts sections, not nights, despite `ABOUT 2 WEEKS`; stale `@Tokyo`; `Bucket · Ideas` makes day picker numbering off by one.
- Trip summary stops/notes/options/totals disagree with map pins and rows (`agent`, `roadtrip`, `rainy`).
  **Code check / root cause (confirmed):** `DetailsDrawer.ts` renders single flat `cost` field; no nights/rate model in `types.ts`/wire format. `LivingOutline.ts` cost delta computed against active option (`costDeltaForOption`) without explanatory label; `dayMarginalia` concatenates stopCount/`~duration`/booked+planned but omits booked count when zero cost; `RESEARCH` shows `Booked €0.00` from `formatCost` of zero. App-level totals separate bucket/ideas vs planned; `DAYS` derived from days array not nights. `photon`/model sort etc.
  **Research:** `research-mental-model-copy.md` (system status, price transparency, radio semantics), `research-routing-pace-transit.md` (unified duration formatter, day header end time/total, explicit slack), `research-persistence-trust-mobile.md` (status visibility), [Baymard #3108](https://baymard.com/guidelines/3108-price-transparency-of-configuration-options), [NNG visibility of system status](https://www.nngroup.com/articles/visibility-system-status/), [NNG heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/).

---

### #8 — Mobile layout breaks; map pins/popups hide under sheets and cannot be dismissed

**Hit:** 3 mobile sessions directly (`rainy-saturday-melbourne` 390×844, `solo-backpacker-japan`, `family-day-out` map popup), plus popup overlap in `existing-tour-customize` desktop drawer/popup.
**Exact failure:**

- 390 px day header wraps title one word per line (`Rainy / Saturday / · / flexible / indoor / loop`), squeezed beside `01 Undated Focus Date + Options ↑ ↓ ×`; bucket title same. Header consumes ~1/3 of 844px; scrollIntoView clips under sticky header.
- Overlapping pill `2–3 nights? Dates TBD` over `Date`/`+ Options`; Compare row clipped; quick jump clips `04 Osa…`.
- Pin 1 (NGV) hidden below bottom sheet/off-screen until `Fit trip on map` or search; popup pinned/clipped with **no close control**; persists into Plan + Travel day (`family`).
- Map tiles blank ~1.5–2 s after fit with no loading indicator.
  **Code check / root cause (confirmed structure):** `LivingOutline` section head is a single dense flex row with title + marginalia + Focus/Date/+Options/↑/↓/× and no mobile overflow collapse; CSS (outline.css) no `scroll-padding-top`/mobile breakpoint compression; StreetMap fit uses standard `map.fitBounds` with fixed padding, not aware of bottom sheet/header; popup close not wired on view transition; `fit` handlers call fitBounds with no tile loading state. `rainy` overlay `.wb-out__ghost-btn` intercepts title clicks.
  **Research:** `research-persistence-trust-mobile.md` — [MDN scroll-padding-top](https://developer.mozilla.org/en-US/docs/Web/CSS/scroll-padding-top), [WCAG 1.4.10 reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html), [WCAG 2.5.8 target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html), [Apple HIG accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility), [Material bottom sheets](https://m3.material.io/components/bottom-sheets/overview), [Google Maps fitBounds](https://developers.google.com/maps/documentation/javascript/reference/map#Map.fitBounds), [Material toolbars](https://m3.material.io/components/toolbars/overview).

---

### #9 — Date/time inputs reject natural input, drop zero minutes, and drawer reflow mislands costs as durations

**Hit:** 4/8 (`kyoto`, `london`, `family`, `rainy`; `existing-tour-customize` ambiguous `+ time`; `roadtrip` undated day confusion).
**Exact failure:**

- Kyoto: click `Stay` inserts `CHECK-IN & STAY` above `Cost`; entering `3600` landed in `Duration (min)` as form shifted, silently saved as `~60h`; cost stayed `$1,200.00`; no warning/validation; noticed only on reopen. Also invalid negatives/absurd duration accepted.
- London: month `1` → `malformed_value ... expected YYYY-MM-DD`; Time `08:35 AM` → expected `HH:MM or HH:MM:SS`.
- Family: Hours=10 + AM with default Minutes `0` saved no time; retyping `0, 0` produced `10:00`; spinbuttons render AM/PM as `0/1/2`; typing `14` became `14:45`; direct fill rejected.
- Rainy: date modal Month/Day/Year spinbuttons all `0`, duplicate `Show date picker` label; user skipped to fuzzy timeframe.
- `+ time` popover mixes `TIME`, `PART OF DAY`, `MINUTES` without clear departure vs duration distinction.
  **Code check / root cause (confirmed):** `DetailsDrawer.ts` uses native `<input type="date">` and `<input type="time">` via `textInput(... {type:"date"/"time"})`, with strict `isValidIsoDate` (`YYYY-MM-DD`) and `TIME_RE` 24h validation and error `"Use 24-hour HH:MM format."`; no tolerant parser. `parseDuration` only accepts positive integer; no upper sanity bound or cross-field check against cost; drawer renders schedule section above cost and inserts stay span fields dynamically, causing vertical reflow. Zero-minutes drop is a separate time-popover composition bug (needs targeted test) but strict time handling is confirmed.
  **Research:** `research-inline-editor-blur.md` — [MDN input time](https://developer.mozilla.org/en-US/docs/Web/HTML/Element/input/time), [NNG date input](https://www.nngroup.com/articles/date-input/), [WCAG 3.3.4](https://www.w3.org/WAI/WCAG22/Understanding/error-prevention-legal-financial-data.html), [W3C input formats](https://www.w3.org/WAI/WCAG2/supplemental/patterns/o4p08-input-formats), [GOV.UK date input](https://design-system.service.gov.uk/components/date-input/).

---

### #10 — No readable share/print artifact; Agent is raw JSON; import silently duplicates; collaboration absent

**Hit:** 3/8 core (`london-couple-disagree`, `agent-handoff-trial`, `existing-tour-customize` duplicate entry points; `kyoto` handoff notes) + all users impacted by opaque backup.
**Exact failure:**

- London: only green `On device`; no Share/Invite/Collaborate; couple trip only on one device.
- Agent: `Review agent proposal` exposes `Proposal JSON`, `window.waybook`, "Nothing is sent to a remote model", no assistant/schema explanation; Preview promises "Add note ... to Notebook" but result lands under `INBOX / Loose thoughts / 1 item`; no Notebook exists; drizzle of raw JSON scares/confuses.
- Export: only `Export JSON`; dialog unchanged after click; `Lisbon.json` appears in Downloads with no in-app confirmation. Import jumps into copy with `Undo` disabled; Saved trips shows two identical `Lisbon / 3 days · 3 places` cards with no provenance/timestamp.
- Reload lands on picker with duplicate `Saved trips` card + `Open example` for same template (`existing-tour-customize`).
- No PDF/Markdown/printable/read-only snapshot for partner.
  **Code check / root cause (confirmed structure):** `main.ts` Export creates Blob download with no UI state/close; `importTrip` always `duplicateTrip(decoded)` and new ID, no hash/conflict check, no provenance field; Agent modal in `App.ts` renders `Proposal JSON` textarea and `describeChanges` text but no typed card mapping for destination; `changes.ts`/model has no Notebook concept; no snapshot renderer; `On device` static UI implies privacy but not sharing.
  **Research:** `research-collaboration-sharing.md` — [Ink & Switch local-first](https://www.inkandswitch.com/essay/local-first/), [Google Docs download/print](https://support.google.com/docs/answer/49114?hl=en), [Wanderlog print trip](https://help.wanderlog.com/hc/en-us/articles/5154920823451-Print-your-trip), [NNG heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/), [Microsoft HAX G16A](https://www.microsoft.com/en-us/haxtoolkit/pattern/g16-a-feedforward-convey-the-consequences-of-user-actions-before-the-user-takes-action/), [HAX G16B](https://www.microsoft.com/en-us/haxtoolkit/pattern/g16-b-feedback-convey-the-consequences-of-user-actions-after-the-user-takes-action/), [HAX G9](https://www.microsoft.com/en-us/haxtoolkit/guideline/support-efficient-correction/), [Google Docs suggestions](https://support.google.com/docs/answer/6033474?hl=en).

---

## 2. Data Loss Investigation Note (brutally honest)

**Observed:** 6 of 8 audits (prompt says 5/8 parallel sessions; audits record 6 affected sessions) hit `about:blank` resets mid-session. Symptoms:

- `about:blank` URL, `Invalid response: EOF while parsing a value...`
- `Unknown ref: e302`, `[agent-browser] launched browser`
- Reopen shows only `Your trips` with `EXAMPLE TRIP / Paris → Istanbul` / `Open example`.
- Crashes correlate with unrelated actions: `Fit trip on map`, Agent `Preview`, Photon/search, `+ Idea bucket`, clicking map popup.
- Roadtrip persisted once switched to a persistent browser profile; existing-tour actual reload persisted edits but landed on picker with duplicate template entries; normal navigation persisted in roadtrip.

**What the code actually does:**

- `store.ts`: one IndexedDB DB `waybook` v2, stores `trips` and `undo`; every save is a transaction checking `current.revision === expectedRevision`; **there is no `clear()` or DB-delete path**; `remove` is explicit single trip only. `openStore()` fails loudly if IDB/BroadcastChannel unavailable; it does not fall back to memory. Therefore an app bug cannot wipe the whole DB as a side effect of `Fit trip on map` or `Preview` unless the browser process itself is killed/replaced with a new profile.
- `main.ts`: `Preview` calls `api.preview(batch())` which is pure validation/apply on a clone; `Fit trip on map` lives in `StreetMap.ts` and increments only a `fit` counter fed to Leaflet `fitBounds`; neither calls store delete or reload. Service worker `controllerchange` reload only occurs in PROD when no dialog/drawer open; a reload can return to the landing/picker (because active trip is not in URL), which looks like loss if the user cannot identify the right card, but it cannot produce `about:blank` or delete IDB records.
- Demo evidence of fresh profile: reopening showing `Open example` means records list is empty (the Paris→Istanbul card is a static template button, not an auto-seeded IDB trip). A fresh browser profile under parallel automation would produce exactly that.
- App-side real failures: no `navigator.storage.persist()` check; no URL route/`lastTripId`; no pagehide/visibility flush or draft journal; no save confirmation timestamp; `On device`/`Offline ready` overclaim guarantees. IndexedDB is best-effort and private/temporary profiles are cleared. Service worker update reload loses current screen context.

**Verdict:** **Both, but weighting is clear.**

1. **Primary trigger (~80–90%): harness/headless browser daemon/profile resets under parallel load**, evidenced by `about:blank`, CDP-era `Unknown ref` / `launched browser` / EOF parsing errors, fresh-profile empty trip list, and persistence succeeding with a persistent profile. Do **not** record this as proven IndexedDB data corruption or an app wipe bug without a deterministic repro with a persistent profile.
2. **Real app bug (~10–20% amplifier): persistence trust and recovery absent.** Reload/picker ambiguity, no URL state, no dirty draft restore, no persist()/quota/private-mode honesty, `Offline ready` copy. In users' eyes this is indistinguishable from deletion, and trust is destroyed regardless of root trigger.

**What would settle it:** re-run affected flows (`Fit`, `Preview`, search) sequentially in one persistent profile, capture `navigator.storage.persisted()` + IDB record counts before/after, and inspect browser daemon logs. Until then, fix app trust/recovery and add instrumentation; don't chase a phantom DB-wipe bug.

---

## 3. What Actually Delighted Humans (do NOT break)

1. **Zero-friction start / no login** — `New trip` opens editor immediately; autosave visible (`solo`); 3 days in 3 clicks without wizard (`agent`); flexible dates/fuzzy timeframe fit undecided plans (`kyoto`, `solo`).
2. **Two-pane map + document feel** — polished, immediate, numbered stop markers; map preview with coordinates and explicit `Add to Day 1` (`roadtrip`, `agent`, `solo`).
3. **Inline capture and `Save idea`** — plain text becomes note instantly with `+ time` / `+ cost`; Photon save idea brings real coordinates/address; flexible bucket `Shortlist — still deciding` (`kyoto`, `london`, `solo`).
4. **Travel Day view** — `UP NEXT` card, `Mark done` + instant `Undo`, `Directions`/`Copy`, `Later on this day`, progress counts, clean `Leg` chips and durations (`rainy`, `roadtrip`, `family`, `solo`, `agent`).
5. **Immediate recalculation** — saving duration updates row `~1h 50m`, day header `5 stops · ~3h 20m`, map stop numbering instantly (`existing-tour`).
6. **Booked vs planned distinction and option cost deltas** — `Mark booked`→`Booked`; `Booked $684.00 · Planned $0.00`; comparison deltas made cheapest obvious once understood (`london`, `kyoto`).
7. **Agent preview/Undo/export-import roundtrip** — preview + Apply + one Undo reverted cleanly; JSON backup round-tripped data (`agent`).
8. **Provider switching & currency** — EUR switch easy; export/import roundtrip (`agent`); bookmarks/provenance `Photon` labels (`roadtrip`).
9. **Immediate visible errors?** (NNG) — no; but inline delete confirm, `No days yet` disabled picker taught day-first step (`family`).
10. **Reload persistence when profile persisted** — confirmed edits persisted across real reload (`existing-tour`).

Protect these interaction contracts in any refactor: no mandatory onboarding wizard before editor, keep map/list side-by-side on desktop, keep `Mark done` + `Undo` one tap, keep recalculation instant, keep flexible date fields, keep preview/Undo for bulk changes.

---

## 4. Prioritized Fix Blueprint — Next 3 Waves

Each fix includes research support and falsifiable acceptance tests (AT). “Falsifiable” = automated or scripted human check with observable pass/fail.

### Wave 1 (Quick wins, ~1–2 weeks): Stop lying, stop swallowing clicks, restore trust

#### W1.1 Persistence trust + restore + honest status (Persistence)

- **Changes:** call `navigator.storage.persist()` on first save; show `Saved 2s ago · On device` from IDB commit; popover shows `Storage: IndexedDB · persistent: yes/no`; if denied/private/unsupported → `This browser only — export a backup`. Write active trip route `/trip/:id` via History API + `lastTripId`; on load reopen trip with `Back to trips`. Debounced draft journal + flush on `visibilitychange→hidden`/`pagehide`; dirty flag; on unclean start offer `Restore unsaved changes from HH:MM`; keep 5–10 snapshots. Catch IDB errors. Fix SW `controllerchange` reload to never fire mid-editing; preserve current route. Deduplicate picker: saved card `Your trip · edited HH:MM`, template labeled `Example (unedited)` and no duplicate row.
- **Research:** `research-persistence-trust-mobile.md` (MDN quotas, web.dev persistent storage, Chrome Page Lifecycle, History API).
- **AT:**
  - AT1: In private/denied-persist context, UI shows `This browser only — export a backup`; in persistent context shows `Saved ... · On device` and `persistent: yes`.
  - AT2: Reload `/trip/:id` with saved trip restores same trip, same scroll/selected scope; `Back to trips` works; no duplicate `Saved trips`/`Open example` rows.
  - AT3: Kill tab (no `beforeunload`) after a mutation; reopen with same profile (including simulated crash via CDP `Page.crash` or force-kill) shows `Restore unsaved changes` and recovering yields exact trip state. Test with persistent profile sequentially; pass/fail counts IDB records before/after.
  - AT4: Run `Fit trip on map`, Agent Preview, Photon search, `+ Idea bucket` 20× sequentially; IDB trip record count unchanged except explicit test edits, 0 `about:blank` navigations.

#### W1.2 Outside-dismiss popup + live anchored typeahead + explicit search states (Geocoding + inline blur)

- **Changes:** Never close popup on generic `focusout`; close only on Escape, outside `pointerdown` (`!root.contains(target)`), or successful action; keep focus in input via `aria-activedescendant`; guard popup controls with `pointerdown.preventDefault()` and preserve keyboard activation. Remove `Search Photon online` / Enter gate; debounce 200–250 ms from 2 chars; cancel stale requests; show saved results immediately; show `Searching nearby…` after ~300 ms; explicit empty/error/retry; never imply saved-places requirement; unify `@` inline and map search.
- **Anchor every Photon query:** send `lat`,`lon`,`zoom`,`location_bias_scale` from priority map viewport → focused day/hotel/stop → trip destination geocode; add destination `countrycode`; `bbox` only explicit restriction. Show scope (`Near Day 1 · Melbourne`) and row name/locality/country/distance/type chip (4–8 visible); blend saved/local + remote.
- **Backend/provider:** stop relying on public Photon demo for typeahead; self-host Photon (or commercial proxy) with cache. Add optional commercial POI/category adapter later for `cocktail bar` queries.
- **Research:** `research-geocoding-bias.md` (Photon lat/lon/zoom/bias API, Photon demo terms, Nominatim policy, Pelias focus/boundary, Google/Mapbox typed search, NNG search suggestions/response limits, W3C combobox); `research-inline-editor-blur.md` (blur vs pointerdown).
- **AT:**
  - AT5: In Paris trip, typing `café` returns top-3 within 500 ms all within 5 km of Paris/day anchor; typing `Osaka` in Japan trip top-1 is Osaka, Japan; `Belém` in Lisbon trip top-3 all Portugal/Lisbon area; zero saved-places-only copy.
  - AT6: In `@Tokyo`, clicking `Search Photon online` (or just waiting) shows `Searching nearby…` then results; listbox never vanishes; click result adds place; input clears or retains stable token with explicit remove; Escape closes only popup.
  - AT7: Run existing blind query corpus (`café`, `Belém`, `hotel Lisbon`, `Regent's Park playground`, `cocktail bar Melbourne`, `Alfama`, `Sydney`, `Echo Point`, `Broad Walk Cafe Regent's Park`) with trip anchors; top-1/top-3 accuracy thresholds (e.g. ≥80% top-3 in correct city) as regression suite; failing queries tracked.
  - AT8: Clicking `@London Zoo` search never produces silent no-op; when offline/error shows explicit message + retry; saved-place-only prompt is gone.

#### W1.3 Kill blur/pointer click-swallow; explicit rename; safer delete (Inline editor)

- **Changes:** Replace `pointerDown` + deferred blur state machine with one inline-editor primitive: stable IDs, outside `pointerdown`/Escape/cancel/commit only; focus stays one owner; don't re-render interactive target on pointerdown unless keyed/preserved; remove pointerdown-driven flush race. Add visible pencil/`Rename day`/`Rename group` affordance (or always-editable styled input with explicit Save/Cancel); Enter commits, Esc cancels, focus returns to title. Separate `Unlink place` vs `Delete stop` labels; deletion shows specific `Undo` toast (not inline `Delete?`), group deletion warns/names where children go or deletes subtree.
- **Research:** `research-inline-editor-blur.md` (MDN blur/focusout, W3C combobox, WAI button, NNG progressive disclosure, icon usability, confirmation).
- **AT:**
  - AT9: Playwright: click Rename on `Day 1`, type `Kyoto Day 1`, press Enter → title updates; reload persists; click again works 10/10; double-click/button click never scrolls only; existing day and compare group both renameable.
  - AT10: Click `Add to Day 1`, `+ Idea bucket`, `+ Compare options`, `Search Photon online` once each → first click executes exactly once (state changes, no duplicate); run 20× no swallow.
  - AT11: Delete stop/group shows specific undo toast; delete group asks `Delete "Compare options" and 2 options?` with `Delete group`/`Keep group`; cancelling changes nothing; Undo restores exact subtree; children never silently become notes.
  - AT12: Every stop action has visible text or aria-label; `Unlink` vs `Delete` distinct; confirm dialog consequences named.

#### W1.4 Copy/status truth (Mental model)

- **Changes:** `+ Options` → `Add alternate inside Day 1` (or `Add day alternative`) with hint `Adds a group inside Day 1; not counted as a stop`; footer `Compare alternatives (whole trip)` scope explicit; `Booked €0.00` → `2 booked · no cost entered`; deltas → `Selected option: +$540 (saves $3,600 vs current)`; `DAYS` → `5 days · 4 nights` (or `5 day sections` when undated); counts → `9 stops · 2 notes · 1 option group`; unify `INBOX`/`Loose thoughts`/`Ideas` as `Ideas (not yet planned)`; `Offline atlas` → `Map style (offline tiles only)`; add warning triangle tooltip/label; reconcile leg/note/group counting everywhere (Plan, Travel day, map pins, picker numbering off-by-one fix).
- **Research:** `research-mental-model-copy.md` (mental models, information scent, Norman signifiers, progressive disclosure, radio buttons, system status, price transparency, empty states); `research-collaboration-sharing.md` (feedback after action).
- **AT:**
  - AT13: Snapshot audit: no label `Options` without scope noun; `+ Compare options` inserts only in explicitly named scope; hint refers to Day 1.
  - AT14: Build trip with 5 places + 2 notes + 1 option group → all surfaces (Plan marginalia, Travel day progress, picker, map) agree `5 stops · 2 notes · 1 option group`; stop count equals map pins; picker numbering matches document.
  - AT15: Zero-cost booked items show `2 booked · no cost entered`; option delta before selection labelled `if selected: +$...`; budget shows `Booked · Planned · Ideas · Unpriced items` plus all-in row; stay supports nightly rate × nights (see Wave 2).

#### W1.5 Directions links A→B + quick route entry points (Routing)

- **Changes:** Build consecutive-stop URLs with both endpoints: Google `https://www.google.com/maps/dir/?api=1&origin={lat,lon}&destination={lat,lon}&travelmode=walking`; Apple `/directions?source={lat,lon}&destination={lat,lon}&mode=walking&dirflg=w` with legacy `?saddr=&daddr=&dirflg=w` fallback. Add `Route` action to Plan cards and map popups (not only Travel day); default travel mode from entry mode/leg. Add blank leg rows between consecutive stops.
- **Research:** `research-routing-pace-transit.md` (Google URLs, Apple unified URLs, OSRM/Valhalla/ORS restrictions, planning fallacy, UIST, FHWA).
- **AT:**
  - AT16: For any two consecutive stops A,B, generated Google URL includes `origin=A` and `destination=B` (`travelmode` when set); Apple URL includes `source=` or `saddr=` + `destination=`/`daddr=`; automated URL assertion for 20 pairs.
  - AT17: Clicking Directions from stop 2 opens route from stop 1, not `Your location`; both Google and Apple URLs tested with no origin omitted.
  - AT18: Every travel-day and Plan card/stop popup exposes a Route action; no need to hunt in Details/Travel day.

---

### Wave 2 (Structural, 2–4 weeks): Make space-time planning and editing real

#### W2.1 Stable drawer with validation + overnight/rate support; tolerant date/time (Inline + mental model)

- **Changes:** Reserve/reorder drawer sections deterministically so `Stay` inserts fields **below** Cost/Duration without moving focused controls; sticky Save validates negatives, max sane duration, and warns `Duration 60h looks like a cost — check Cost/Duration`; accept multi-day stays with nights field and nightly rate (`rate × nights`), show computed total. Replace native split spinboxes with tolerant text fields + optional picker: accept `08:35`, `8:35 AM`, `14:00`, month names/leading zeros; parse, canonicalise, inline error with example; confirm ambiguous DD/MM; fix zero-minutes (10 + `0` minutes saves `10:00`) and AM/PM spinbutton rendering.
- **Research:** `research-inline-editor-blur.md` (NNG date input, WCAG 3.3.4, MDN input time, W3C input formats, GOV.UK date input); `research-mental-model-copy.md` (radio semantics, price transparency).
- **AT:**
  - AT19: Kyoto flow: open Stay, click Stay, type `3600` without touching anything else → value lands in Cost `$3,600`, Duration blank; form unchanged position; invalid `-5` blocked; `6000` min warns `looks like a cost`.
  - AT20: Date/time inputs accept `8:35 AM`, `08:35`, `14:00`, month `1`/`Jan`/`January` (per labelled format) with no `malformed_value`; `10:00` with default minutes `0` persists `10:00`; typed `14` does not silently become `14:45` (either 14:00 or explicit error/confirmation).
  - AT21: Stay with `$300/night × 3 nights` displays and totals `$900` across plan/day/budget; editing nights updates total; no manual note needed.

#### W2.2 Mobile reflow + map/sheet geometry (Persistence/mobile)

- **Changes:** At ≤480 px collapse header controls into one `⋯` overflow sheet (keep Date visible); full-width 2-line title; buttons ≥44×44 px (48dp); distinct Unlink/Delete; sticky header ~56 px with `scroll-padding-top` = header height; `100dvh` + safe-area; fix overlapping date pill; quick-jump horizontal scroll with visible truncation; use M3 bottom-sheet detents/scrim; `fitBounds` padding = header + sheet height; keep selected pin unobscured; close popups on view change; clear stale map/search state; use tile loading indicator.
- **Research:** `research-persistence-trust-mobile.md` (WCAG reflow/target size, Apple HIG, Material sheets/toolbars, MDN scroll-padding, Map.fitBounds).
- **AT:**
  - AT22: 390×844 Playwright screenshots for rainy/solo/family fixtures: no title wrap >2 lines, no overlap bounding boxes (`Date`, `+ Options`, pill, Compare row), no horizontal document scroll, header height ≤15% viewport, tap targets ≥44 px measured.
  - AT23: `fitBounds` with bottom sheet open: all pins including pin 1 visible within safe map viewport; popup has close button; changing day/mode closes stale popup; scrollIntoView target not clipped under sticky header.
  - AT24: `Fit trip on map` shows loading indicator until tiles loaded; no blank beige canvas >500 ms unacknowledged.

#### W2.3 Routing geometry + travel-time adapter + pacing engine (Routing)

- **Changes:** Self-host Valhalla (road/walk/transit with GTFS) or OSRM road-only + mode badge + OSM attribution; debounce on edit/reorder; fetch geometry + per-leg time; cache per trip; matrix for road/walk; sequential routes for GTFS transit; explicit manual fallback. Compute `slack = next.start − (prev.end + travel + buffer)` with editable buffer (e.g. 20% or mode floor); badge `Tight: 15m gap, 12m walk + 5m buffer → −2m`; offer `shift +15m / trim / remove`; show day span/active time/finish time. Unified duration formatter (`2h 30m`, never `~150m`); show `10:00–12:30` and day header `8h 30m planned · ends 18:30`; mark manual `~`.
- **Research:** `research-routing-pace-transit.md` (OSRM/Valhalla/BRouter/ORS, FOSSGIS terms, UIST space-time, FHWA buffer, CHI uncertainty); `research-mental-model-copy.md` (system status).
- **AT:**
  - AT25: Fixture roadtrip with 3 stops produces real road geometry (not straight line), per-leg distance/time with mode badge + attribution; cached on reload; manual override works.
  - AT26: Family fixture (zoo 10:00–12:30, lunch 12:45, 12-min walk, 6 people): Plan shows day span/end time total and flags `Tight / overlap` with visible slack calculation; adding 30-min buffer or shifting resolves badge.
  - AT27: Stop cards and Plan show `10:00–12:30` end times; `~150m` absent, replaced by `2h 30m`; scheduled vs elapsed labelled.

#### W2.4 Separate Plan / Shortlist / Alternatives + human-readable share snapshot + conflict-aware import (Mental model + collaboration)

- **Changes:** Separate committed Plan, undecided Shortlist (`Ideas`), and Alternatives candidate set with explicit `Set as plan` / `Use as fallback`; count only in-plan items; ledger `Booked €X · Estimated €Y · Unpriced items (N) · Ideas €Z`; make `Note` schedulable or explicitly `Unscheduled`; empty states include status + primary action (`Add Day 1`, `Search places`); destination prompt/onboarding checklist (dismissible): `Name trip → dates/flexible → add Day 1 → search/save idea`.
- **Sharing:** Header `Share / print trip` → self-contained read-only HTML with days, times, booked badges, still-deciding options, totals; `Print / Save as PDF`, `Copy Markdown`; label `Snapshot · not live`; redact booking refs by default. Rename `Export JSON` → `Backup (.json)`; after download show `Downloaded Lisbon.json · 2.3 KB` with Undo/close. Import: show `Matches existing Lisbon (3 days, 3 places)` with `Open existing`, `Import as copy`, `Replace`; exact-hash default to Open existing; copies get `Lisbon (imported · 22 Dec)` provenance and Undo. Humanize Agent: cards `Add note “…” → Inbox / Loose thoughts` with before/after + `Proposed by local agent`; collapse JSON under Technical details; Apply shows `Applied N changes · Undo`.
- **Research:** `research-mental-model-copy.md`; `research-collaboration-sharing.md` (Ink & Switch local-first, Google Docs/Wanderlog print, HAX G16A/G16B/G9, Google Docs suggestions).
- **AT:**
  - AT28: Shortlist/options never count as Plan stops; `Selected — not booked` labelled; changing option updates totals with explicit `if selected` preview.
  - AT29: Export snapshot opens offline as readable HTML/PDF/Markdown with days/times/decisions/totals and `Snapshot · not live`; booking refs absent by default; print preview no clipped text at 390 px.
  - AT30: Import exact duplicate shows conflict modal with three choices; choosing Open existing does not create copy; Import as copy shows `(imported · date)` and Undo restores list; no silent jump with disabled Undo.
  - AT31: Agent modal renders at least the note/entry action card and destination matching actual resulting UI location (`Inbox / Loose thoughts`), JSON collapsed default, Apply + Undo round-trip clean.

---

### Wave 3 (Future, quarter+): Compounding quality & collaboration

1. **Category/POI search adapter + ranking evaluation** — commercial POI provider for business/category (`cocktail bar`, restaurants) with attribution/session tokens; regression corpus of trial cities; measure top-1/top-3 accuracy. Research: geocoding-bias.
2. **One shared inline-editor & date/time model** — accessible primitive + tolerant parser + deterministic validation across titles, buckets, comparisons, quick-add, drawer; cross-browser tests. Research: inline-editor-blur.
3. **Offline route snapshots + uncertainty bands** — cache computed legs, show ranges (`10–12 min`), buffer settings visible/editable; no hard failures. Research: routing-pace-transit.
4. **Truly local-first collaboration** — CRDT sync/invites/comments/suggestions/offline merge or clearly `Private to this device`; File System Access autosave backups with Blob fallback. Research: collaboration-sharing + persistence.
5. **Telemetry & human re-test** — first-click swallow rate, search top-1 accuracy, save status/restore success, page crash correlation with browser daemon logs; re-run 8 blind trials after Wave 1/2 to falsify fixes.

---

## 5. Coverage matrix (trial × problem)

| Problem                            | agent | existing | family | kyoto   | london | rainy | roadtrip | solo  |
| ---------------------------------- | ----- | -------- | ------ | ------- | ------ | ----- | -------- | ----- |
| #1 Data loss/reset                 | P0    | P0       | P0×2   | -       | P0×2   | P0    | P0       | -     |
| #2 Routing/directions/pace         | -     | partial  | P1     | P0      | P1     | -     | P0       | P0    |
| #3 Search global/slow/no typeahead | P1    | P1       | P1     | P2      | P2     | P1    | P1       | P0    |
| #4 `@place` dead end/stale         | P1/P2 | -        | P1     | P1      | -      | -     | P1       | P1/P2 |
| #5 Click swallow/unrenameable      | P2    | P2       | P1     | P1      | P1     | P1    | P1/P2    | P1    |
| #6 Options/Compare scope/count     | P1    | -        | P1     | P2      | P1     | P1    | P2       | P2    |
| #7 Totals/counts/dates lie         | P1    | P2       | P1/P2  | P1      | P1     | P2    | P2       | P2    |
| #8 Mobile/map/popup layout         | -     | P1       | P1     | -       | -      | P1    | P2       | P1    |
| #9 Date/time/drawer reflow         | -     | P1       | P1     | P1      | P1     | P2    | -        | -     |
| #10 Share/Agent/import/dup         | P1    | P1       | -      | partial | P1     | -     | -        | -     |

---

## 6. Changes NOT supported / open uncertainties

- Exact cause of the `about:blank`/profile reset is unproven until persistent-profile sequential repro + browser daemon logs; treat as harness-triggered with app recovery gaps, not proven IDB corruption.
- Zero-minutes dropped in time popover needs a targeted code trace (not yet located in detail); date/time strictness and drawer reflow are confirmed.
- Map tile blank delay may be network/tile cache in headless environment; still add loading state and test with throttled network.
- Group child promotion on delete may be intended model semantics; needs product decision. Treat current silent promotion + stray note as bug until labelled/confirmed.

---

## 7. Immediate “do next 5” if engineering capacity is constrained

1. Fix popup blur/pointerdown (`ClosedAtMenu`/focusout) + remove Enter/online gate; ship explicit search status. (Unblocks `@place` and search trust.)
2. Fix day/group rename + click-swallow pointer/blur race; add Undo delete. (Unblocks every planning session.)
3. Ship A→B directions URLs (both endpoints) in Plan/Travel day and map popups. (One-line-ish high-leverage routing win.)
4. Honest persistence status + `persist()` + active URL/restore + stop SW reload losing context. (Restores trust.)
5. Copy/status truth pass: Options labels + counts + Booked €0.00 + deltas + nightly rate field. (Low risk, broad impact.)
