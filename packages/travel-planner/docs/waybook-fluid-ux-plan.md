# Waybook Fluid UX & What-If Blueprint

**Scope:** UX, interaction, history, and what-if exploration. Visual styling (palette, depth, type scale, motion polish) is deliberately deferred until interaction gates pass.

**North star:** Waybook should plan like thinking in a document (Notion) while keeping live comparative answers visible (Embark). Rows stay stable as prose is edited, every fact is editable where it is read, and speculative plans are safe because exploring never overwrites the plan you already trust.

**Five interaction laws**

1. **Hover reveals affordances; click acts.** Hover never mounts a toolbar, shifts text, or hides the row it is acting on.
2. **One property, one popover.** Editing a time never opens a form containing cost, place, and type. Only populated properties render; everything else is behind `+ Add property`.
3. **Expansion stays in document flow.** Detail opens beneath the row and pushes following content down. No slide-over, no overlay over a map or another row.
4. **History is an append-only tree; current state is a pointer.** Edits, checkpoints, branches, restores, and promotions never delete another reachable state.
5. **Speculation is explicit and reversible.** Hover previews write nothing. Booked anchors warn with exact date shifts and are never silently moved.

**Delete / replace / keep**

- **Delete:** floating row hover toolbar (`.wb-out__actions`), `Details` buttons, `DetailsDrawer`, drawer-level Save/Cancel, modal editor opened by `Details`, misleading `+ Compare` label for local option groups.
- **Replace:** single-property token popovers; in-place expanding `EntryCard`; `+ Add property`; 3-step `FlightPlanDialog`; 2-step `BookingReviewDialog`; persistent undo tree + named branches + ghost detour preview.
- **Keep:** top-bar Undo, map pin/selection behavior, inline blue `@place` mentions, natural-language time capture, Enter-to-add focus retention, drag-a-grip-to-day, Trip settings (dates/currency/party/FX), Agent proposals, export/share. Existing pure validation/action logic in `DetailsDrawer.ts` moves to a shared pure module; no field capability is lost.

---

## 1. Live User Testing Findings

### 1.1 Berlin detour test (1440×900, 15-day Paris → Istanbul, planned €3,978.27)

**What happened**

- The original plan survived only by going to Trip settings → Duplicate. The copy kept the identical title `Paris → Istanbul` and identical card metadata. The trips list then showed two indistinguishable cards with no `Copy`, banner, or toast; identifying the original required comparing totals (original verified: 15 days, €3,978.27, 115 places, €14,053.92 budget vs planned).
- `+ Compare` was misleading: it created local `OPTIONS · PICK ONE` groups, not an original-vs-detour route comparison. There was no side-by-side what-if view and no “maybe city” model.
- Inserting days was append-only: `+ Day` added after the final `After · Istanbul → Sydney` flight. Moving three new days after Munich took **35 single-step ↑ clicks**, and rapid clicks dropped moves (**5 of 11 applied**). There was no nights field, so “2 nights” had to be modeled as two day sections.
- The new route did render on the map (Berlin/Amsterdam loop plus an `Other 10h 5m` leg), but a map popup stayed open over the route.
- Budget moved from **€3,978.27 → €4,438.27 (+€460)**, but with no delta readout or breakdown. Day count rose to **18 day sections** while the header/card still said **`15-day tour`** and day titles mismatched ordinals (`09 Day 5…`).
- Editing inside Details saved correctly, but Details was hidden behind hover and sat next to an unconfirmed `×` delete. The 440px drawer covered the itinerary and required scrolling for lower scheduling fields.

**Product implication:** The biggest failure was not visual. It was uncertainty: users could not tell whether the original had been edited, could not compare alternatives, and could not trust day-count labels. We need named scenarios, exact deltas, non-destructive exploration, and consistent derived labels.

### 1.2 Details torture test (1440×900)

- The hover toolbar is **absolutely positioned over row content**. It covered facts/notes, cost, lock state, booked state, and duration while the user acted. In inbox rows with hidden horizontal overflow, the toolbar was **571px wide against 645px of content** and `Details` / `×` were pushed off-screen. **19/125 rows clipped controls** (27 clipped controls total). Hidden action bars left **873 invisible focusable controls** in the tab order.
- `Details` opened a **440px drawer with a fixed 58px footer and internal scroll (210–631px)**. A flight's `Transport` fields started ~520px down. Hotels showed `Duration`, `Time zone`, `End time`, `End zone`; train legs showed `Service / Flight #` with an example like `e.g. JL 123`; every entry showed six kind radios, placement/parent, a duplicated place search + long select, and a collapsed booking-ref area.
- On open, default blank form fields dominated:

  | Kind                   | Blank + default fields / total | Examples                                                        |
  | ---------------------- | -----------------------------: | --------------------------------------------------------------- |
  | Flight leg             |                        11 / 22 | destination, service, arrival date/time/zone, cost, rate, notes |
  | Hotel stay             |                        10 / 17 | check-out, end time/zone, cost, booking fields                  |
  | Train leg              |                        13 / 21 | service, arrival fields, cost, booking fields                   |
  | Foreign-currency visit |                         6 / 15 | cost/rate fields, notes, place search, schedule                 |

- Saving hid values: flight number, train number, hotel dates, and booking references did not appear in the row, so verification required reopening and scrolling the drawer.
- A `1380 min` flight triggered a misleading warning: “That's over 12 hours — double-check you didn't mean Cost.” Live-rate UI showed no source or timestamp.
- Opening Details hijacked the map into a world zoom; a location popover persisted after close/save. Technical open was fast (~101ms pointerdown→paint), so this was workflow friction, not latency.

**Product implication:** The problem is the mega-form model, not panel speed. Edit the token you see; show only fields that exist; expose a short advanced flow only where fields are genuinely coupled (flight time zones, pasted confirmations).

### 1.3 Notion fluidity test (1440×900)

**Worked**

- Enter-to-add kept focus in the capture box.
- Natural-language time parsing worked: `Leave at 8:30am for 2 hours` → `Leave`, `08:30 · ~2h`; `Dinner at 7pm` → `Dinner`, `19:00`; `Drive home at 4pm for 3 hours` → `Drive home`, `16:00 · ~3h`.
- Photon place results were good once searched; inline day-title rename worked; dragging a grip onto a day moved the item.

**Failed**

- There is no freeform document model. Trip title was read-only inline and needed a modal `Trip settings` form; thoughts were single-line rows; Markdown (`#`, `##`, `-`) stayed literal; there were no blocks, slash commands, or rich text.
- Typed rows are rigid. Items are fixed kinds (`Visit/Stay/Leg/Meal/Note/Group`); timed text auto-becomes a `Stop` pin, and moving a `Note` into a day converts it to `Stop`.
- Smart time parsing silently rewrote titles and editing time opened a separate `TIME / PART OF DAY / MINUTES` form.
- `@Big Sur` had no live results: user had to click `Search Photon online`, pick a result to get a pending chip, then click `Add`.
- Moving items into days exposed three ambiguous selects (`Move item to`, `Move to a day's ideas`, `Schedule loose thought`); two did the same stop move, one nested under `Day ideas`.
- Severe hover bug: action bars rendered over the same line as loose-row titles, hiding text. Clicking where the title was opened `COST (USD)` instead of rename. Inline cost/time `Cancel`/`Save` were covered by the row's own action bar (`select.wb-out__move-select` intercepted clicks), and `Escape` did not close the form. `Details` opened a large `Edit entry` side drawer.

**Product implication:** Fluidity means the row is the document, text can gain structure in place, capture never dead-ends in a hidden workflow, and there is exactly one obvious move target.

### 1.4 Mobile 390×844 test

**Passed:** MapLibre WebGL rendering, zoom/pan, Day 1 Focus toggle/unfocus, leg popover opening, blue `@Hotel Paris Lafayette` mention opening place popover, smart time parsing (`Coffee at 9am for 45m` → `09:00`, `~45m`), Details bottom sheet closing, Travel day switching.

**Failed**

- **Map fit broke:** fit padding was 93px top + 300px bottom = 393px on a 359px-tall map, so MapLibre logged `Map cannot fit within canvas…`. The map opened on world/Africa instead of the trip; `Fit trip on map` and focus fit were no-ops; markers sat under the search bar.
- **Overlay collisions:** leg popover top was covered by the sticky search bar (`Close route leg` unclickable; Escape was needed). Place popover extended 72px beneath the bottom sheet.
- The `@mention` did not recenter the map on the selected place.
- Travel day retained the prior map camera instead of refitting to the active day.

**Product implication:** Mobile cannot be a CSS-only adaptation of desktop popovers. Fit math, safe-area collision, map recentering, and camera policy are functional requirements.

### 1.5 Cross-cutting diagnosis

| Observed symptom                                    | Root cause                                                                | Blueprint response                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Hidden/clipped action controls, invisible tab stops | Absolute hover toolbar inside row + `overflow-x: auto` + no reserved rail | Fixed rails; hover only reveals reserved controls; `⋯` opens inline card           |
| 20-field form, irrelevant blanks, scrolling         | One drawer schema for every kind                                          | Tokens + populated-only card + `+ Add property`; rare stepper flows                |
| Uncertain whether original changed                  | No scenario model; duplicate is anonymous                                 | Named branches in undo tree; Main unchanged; compare table; retained previous Main |
| Values disappear after save                         | Row facts omit flight/train/date/ref                                      | Populated properties render as row facts/tokens                                    |
| Ambiguous move/add controls                         | Multiple overlapping selects/workflows                                    | One `Move to day`; live inline place search; shared command registry               |
| Broken mobile map/popovers                          | Padding independent of canvas; overlays ignore sticky chrome              | Safe-area fit formula, collision-aware popovers, recenter rules                    |
| Stale counts/labels                                 | Derived values duplicated in labels                                       | Metrics computed from plan on every node/compare                                   |

---

## 2. Replacing the Floating Hover Toolbar

### 2.1 Interaction contract: rails, not overlays

**Hover and focus reveal affordances only. Click opens the single action surface. The row never reflows on hover.**

**Row geometry**

- Reserve a fixed **left rail** (`2rem`/32px; 44px touch target area) for drag handle and/or disclosure chevron, and a fixed **right rail** for `⋯`.
- The text/facts column begins after the left rail and ends before the right rail. Rail controls exist in layout at all times and change only `opacity`/`visibility` on hover, focus, or selection. Never use `display: none` toggles that cause reflow, and never inject new buttons into the text line.
- The row body itself can tint on hover; padding, width, height, and title x-position cannot change.
- Hover, keyboard focus, and selection expose the same controls. Touch/coarse pointers keep rails visible persistently.
- Every rail control has an accessible name, visible focus ring, and 44px minimum hit target on touch.

**State model**

| State                   | Left rail                                   | Right rail          | Row body                        |
| ----------------------- | ------------------------------------------- | ------------------- | ------------------------------- |
| Rest                    | Handle/chevron at rest opacity              | `⋯` at rest opacity | Normal                          |
| Hover or keyboard focus | Revealed (opacity only)                     | Revealed            | Optional subtle tint            |
| Selected                | Revealed + selected marker                  | Revealed            | Selection styling               |
| Expanded                | Chevron points down; `aria-expanded="true"` | Revealed            | Followed in-flow by `EntryCard` |
| Touch                   | Always visible                              | Always visible      | Tap opens same surfaces         |

**What each gesture does**

- **Click row title or press Enter on focused row:** expand/collapse the inline `EntryCard` and focus the title input for immediate rename. Clicking a token edits only that token. Clicking the bullet/emoji selects the entry on the map without expanding.
- **Drag left handle:** reorder or move; grip is the only drag target. Dragging over a day heading/row moves the entry. One unambiguous target: `Move to day…`.
- **Click right `⋯`:** opens the same inline `EntryCard` scrolled/focused to its `Actions` group (`Turn into…`, duplicate, move to day, copy link, delete, `Open flight plan` when applicable). No detached floating menu.
- **Delete:** `⋯` → inline confirmation row inside the card: `Delete this entry? [Keep] [Delete]`. Focus stays in the card; deleting does not use a modal or a bare `×` beside editing controls.
- **Keyboard:** `J/K` or arrows navigate rows and reveal rails; `Enter` toggles card; `Esc` closes topmost popover, then card, returning focus to exact trigger. `Cmd/Ctrl+K` opens the scoped command palette as an accelerator; it is never required. A visible `Commands` button opens the same registry on touch.
- **Right-click / context menu key:** parity fallback that opens the card actions; not the only path.

**Why this fixes the observed failures**

- The toolbar can no longer cover cost, notes, booking status, or `×` delete because action chrome sits outside content in reserved rails.
- No hidden horizontal scroller exists, so controls cannot be clipped and invisible focus stops disappear.
- Hover no longer competes with selection: hover only reveals rails; `⋯` is always the action entry point for the hovered/focused row.
- No action bar is present at all in tab order until the row itself is focused.

### 2.2 One inline `EntryCard`

Expanding a row inserts `<EntryCard>` immediately after it **in normal document flow**. It pushes following rows down by its height, never overlays the map or adjacent rows. Only one card is open per list at a time; opening another closes the previous one after committing valid state. Outside clicks never collapse the card; only explicit collapse, `Esc`, or opening another entry does. This removes the blur/focusout race that swallowed clicks.

**Card anatomy**

```
[⋮⋮] [emoji] [Title input........................................] [⋯]
              [Notes textarea — only when note exists; auto-grow]
              [18:00] [~1h 30m] [€32.00] [🚆 Train] [@Gare de Lyon → @Lyon]
              [Booked] [Ref ABC123]
              + Add property
              Actions: Turn into… · Duplicate · Move to day… · Delete
```

- Title is always inline-editable here. Note appears only when populated and auto-grows. Populated facts render as token buttons; empty optional fields render nothing. `+ Add property` is always the last property row.
- **Kind conversion in place:** `/` in a plain row or `Turn into…` in the card offers Visit/Stay/Leg/Meal/Note/Group. Conversion preserves row ID, position, children/backlinks, promotes existing text to title, moves indented children into the note/body, and leaves the card open with only populated properties plus `+ Add property`. `Turn back into plain text/bullet` is in the same menu. No modal, no navigation, no blank wizard.
- **`+ Add property`:** replaces its own row with a type-to-filter inline picker of applicable properties and `Create “<query>”` if needed. Selecting a property inserts exactly that one field with focus. Leaving it empty or cancelling removes the row. Clearing a populated property hides its token; Undo restores value and row. Stored definition is not deleted.
- **Kind-specific property sets** so users never see hotel fields on trains:

  | Kind         | Extra properties available through `+ Add property`                                              |
  | ------------ | ------------------------------------------------------------------------------------------------ |
  | All          | Time/window, duration, cost, linked place, note, booked, visited, idea, booking ref, parent, day |
  | Leg          | Origin, destination, mode, service/flight #, depart date/time/zone, arrive date/time/zone        |
  | Stay         | Place, check-in date/time/zone, check-out date/time/zone                                         |
  | Visit / Meal | Place, date/time/window, duration                                                                |
  | Note         | Time/window, cost, booked/visited                                                                |
  | Group        | Title only (no property menu)                                                                    |

### 2.3 Single-property token popovers

Every editable fact is a real `<button>` named with its value (`Edit time, 18:00`, `Edit cost, €32.00`, `Edit transport mode, Train`). Triggering opens a compact anchored non-modal dialog below the token (flip above if needed; shift within viewport), with `aria-haspopup="dialog"`, `aria-expanded`, and label from the property name. Focus moves to the first field; Tab stays within; outside `pointerdown` + Escape handle dismissal. Never close on generic `focusout`.

| Token / property             | Popover contents                                                                                                                                                                                             | Commit rule                                                                                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| Time / part of day           | One tolerant time input (`8:35 AM`, `2pm`, `14:00`) + normalized preview, or exclusive window chips Morning/Afternoon/Evening/Late. **No minutes field.**                                                    | Enter/blur commits valid time or window; choosing a window clears exact time and vice versa; blank clears token                  |
| Duration                     | Tolerant input (`90`, `1h30`, `1.5h`) + presets `30m/1h/1h30/2h` + live `~1h 30m` preview                                                                                                                    | Positive whole minutes 1–1440; ≥720 shows non-blocking 12-hour warning; blank hides                                              |
| Date                         | Tolerant input (`2026-12-24`, `24 Dec`, `tomorrow`) + preview, optional `Same as day`, `Clear`                                                                                                               | Valid ISO commit; blank hides                                                                                                    |
| Time zone                    | IANA combobox with current value and hint `Try Europe/Paris or Asia/Tokyo`                                                                                                                                   | Valid zone commit; blank hides                                                                                                   |
| Cost                         | Amount + currency in one row, formatted live preview, collapsed `Rate` disclosure only when foreign currency: source/timestamp, optional fixed rate, `Use live` / `Lock live rate`, nightly hint for stays   | Commit computes `costMinor`, currency, FX; missing rate shows exact inline message; clearing hides                               |
| Mode                         | 8-item radio grid (Walk, Cycle, Train, Drive, Flight, Ferry, Bus, Other + Unspecified)                                                                                                                       | Selection commits and closes; choosing Flight reveals `Flight plan` action in card, never auto-opens dialog                      |
| Place / Origin / Destination | One search popover: current place, saved-in-trip results, live local + debounced Photon results grouped `Saved in trip` / `Near …`, pasted map URL row, `Enter manually` disclosure, `Show on map`, `Unlink` | Selection writes place + entry link in one batch; manual fields hidden until disclosure; unlink does not delete saved trip place |
| Service / Flight #           | Single mono text input                                                                                                                                                                                       | Commit valid text; blank hides                                                                                                   |
| Booking ref / source         | Single text input; if URL show `Open`; link to `Paste confirmation…` only when available                                                                                                                     | Commit valid text; blank hides                                                                                                   |
| Booked / Visited / Idea      | Direct toggle buttons in row/card (`aria-pressed`)                                                                                                                                                           | Immediate commit + Undo                                                                                                          |
| Kind                         | 6-kind radio picker or `/` menu                                                                                                                                                                              | Immediate conversion preserving ID; inline notice + Undo if inapplicable fields cleared                                          |
| Day placement / parent       | Compact day picker / eligible-parent picker                                                                                                                                                                  | Commit `move`; parent invalidation shows `Parent cleared: nested entries stay in the same day`                                   |
| Note                         | Inline auto-grow textarea in card, not a popover                                                                                                                                                             | Commit on blur / `Ctrl+Enter`; `Esc` reverts                                                                                     |
| Delete                       | Inline confirm row in card                                                                                                                                                                                   | Commit delete; focus returns to neighbor                                                                                         |

**Shared validation and semantics**

- Extract pure functions from `DetailsDrawer.ts` into `src/entryDraft.ts`: `draftFromTripEntry`, `buildEntryActions`, `resolvePlaceDraft`, `resolveDraftCost`, `fxPreviewText`, `stayNightlyHint`, `parseTimeText`, `parseTimeField`, `parseDuration`, `parsePositiveRate`, `isValidIsoDate`, `eligibleParents`, `formatCoords`, plus existing error keys.
- Every commit builds a temporary draft, runs `buildEntryActions`, and emits one `Message.Commit({ actions })` batch. Existing cross-field checks (parent/day, FX, duplicate place, flight timing) stay in one place.
- **Do not close before the prop reflects persistence.** Keep popover/card open with draft and `aria-busy` while saving. On error, keep work and show inline `role="alert"`. On success, commit closes; Undo is adjacent/available from top bar. Text fields commit on Enter or valid outside pointerdown; invalid outside pointerdown keeps popover open and focuses the field. Escape reverts.
- No native date/time spinbuttons; tolerant text inputs avoid `08:35 AM`, month `1`, and spinbutton traps.
- Smart parsing never silently rewrites a title. Show parsed chips in a live preview; if accepting parsing removes wording, the original phrase remains recoverable by Undo and the title is not silently truncated. All parsing controls have explicit preview/cancel/apply states.

### 2.4 Mobile/touch row model

- Rails are always visible with ≥44px targets. Tapping chevron/`⋯` opens the inline card; long-press opens actions.
- Token popover is constrained to viewport width (8px margins), flips above if sticky header or keyboard reduces space, and scrolls internally only when necessary. It never extends under a bottom sheet; close button is always reachable.
- **Map fit math:** compute usable map rect after subtracting actual search/header and sheet heights; cap padding so `usableHeight >= 160px`. If the full trip cannot fit, fit to current focus/day with simplified padding. On `@place` selection, recenter map on the place. Travel day changes refit camera to active day; Fit trip always runs after layout settles.
- Mobile `Details` bottom sheet is removed with the drawer; the inline card replaces it. A rare full-height dialog is used only for `FlightPlanDialog`.

### 2.5 Command layer (accelerator, not prerequisite)

One shared command registry powers `/` (caret-scoped in prose), `Cmd/Ctrl+K` (trip-wide), and a visible `Commands` button on touch. `/` triggers only at block start or after whitespace; `Esc` leaves literal `/`. `Cmd+K` groups `Here` (context), `Go to` (days/stops/ideas), `Recent`, then fuzzy search over verbs and destinations. Every row shows the shortcut/alias; selecting an action that needs an argument prompts inline. Commands name their landing target (`Add to Paris · Tue 12`) and every mutation gets Undo. No auto-create on unmatched Enter.

**Root vocabulary (15 verbs):** `Add stop…`, `Add idea`, `Add day`, `Add idea bucket…`, `Find place…`, `Compare options`, `Move to day…`, `Try a maybe city…`, `Focus day…`, `Switch to Travel day` / `Switch to Plan`, `Save checkpoint…`, `Open undo tree`, `Currency/FX rates…`, `Export/Share…`, `Agent…`. Follow-up arguments do not become new root commands. `Compare options` creates exclusive option groups; **`Compare branches…`** is reserved for the what-if comparison surface. The existing `+ Compare` label must be renamed `Add option group`.

---

## 3. Replacing the Hated Details Slide-Over Panel

### 3.1 Verdict and three-layer replacement

**Delete `DetailsDrawer` as an editing surface.** Do not shrink it or replace it with a side peek. Replace it with:

1. **Inline token popovers** for every single-property edit (Section 2.3).
2. **In-place `EntryCard`** showing only populated fields + `+ Add property` (Section 2.2).
3. **Two rare progressive dialogs:** `FlightPlanDialog` for cross-timezone flight timing; `BookingReviewDialog` for pasted/multi-field confirmations. Both are centered, stepper-driven, and never default editors.

Trip settings stays for trip-level fields only (dates, currency, party, FX defaults). Trip title and day titles become inline-editable in the outline/header.

### 3.2 Layer 1: token popovers replace individual drawer fields

The token map in Section 2.3 covers every single-field drawer capability:

- Time, part of day, duration, date, zone → dedicated popovers.
- Cost, currency, FX fixed/live rate → one cost popover with optional rate disclosure, live preview, source/timestamp, and lock state.
- Place/origin/destination → one live search popover with saved/Photon results, map URL, manual coords disclosure, show-on-map, unlink.
- Kind/mode/service/ref/source/status/notes/parent/day → direct token controls or card fields.
- All validations and action diffs reuse `entryDraft.ts`; error keys and `Action` semantics are unchanged.

This eliminates the "open one field and get 20" problem: a hotel stop shows time, duration, cost, place, booking ref; a flight shows mode, route, service number; no irrelevant `End zone` or `Service / Flight #` appears on a hotel.

### 3.3 Layer 2: populated-only expansion

- Default card shows title, non-empty note, populated fact tokens, and `+ Add property`. Empty optional properties are **absent**, not placeholder rows (`Status —`, `No date` do not exist).
- `0`, `false`, and unchecked states are values and remain visible/editable where set; "empty" means null/blank/no selection.
- Adding a property reveals one row; committing empty removes it. Clearing a populated property removes its token; Undo restores it.
- No footer Save/Cancel. Fields save individually; multi-field moves (e.g., converting kind) are one batch.
- Changing kind/day never inserts another field under the user's cursor; the edit surface is either a focused chip in the card or an anchored popover.

### 3.4 Layer 3: the only heavy flows

#### A. `FlightPlanDialog` — cross-timezone flight timing

**Entry points only:** `Flight plan` button in an expanded leg card when mode is Flight; `+ Add property` → “Flight times & zones” on a leg; Travel day flight stop overflow. Never auto-opens on mode change, never for single-field edits.

**Presentation:** centered `<dialog role="dialog" aria-modal="true">`, ~600px max width, dimmed background, persistent step indicator, live summary chips of completed steps, mobile full-height with sticky Back/Next/Save. Not a side drawer.

| Step                           | Fields                                                                                                                                                          | Behavior                                                                                                                                                                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Departure                   | Origin, destination, departure date, local departure time, departure zone (auto-derived from origin place when known, editable IANA), service/flight # optional | Live summary: `Departs Wed 24 Dec 18:00 CET (Europe/Paris)`. `Next: Arrival →`; secondary `I don't know arrival times yet` saves departure-only plan                                                                                                              |
| 2. Arrival                     | Arrival date (auto-suggested from known duration or `+1 day`), local arrival time, arrival zone (auto-derived from destination)                                 | Live computed result: `Arrives Thu 25 Dec 07:05 IST (+1) · 6h 05m`. Reject arrival not after departure in UTC; warn >24h; completed departure appears as editable summary chip back to step 1. Primary `Next: Booking →`; secondary `Save flight` without booking |
| 3. Booking & notes (skippable) | Cost + currency + optional FX disclosure, booking ref/source, Booked, notes                                                                                     | Summary of entered values; `Save flight`, `Back`, `Skip`                                                                                                                                                                                                          |

- Flight-number lookup/autofill is optional later; if added, prefill airline/schedule/zones with a visible `Check this` state and flag missing time zones. Never fake lookup.
- Save builds one `buildEntryActions` batch and emits `Message.Commit`; success closes dialog and returns focus to `Flight plan`. Undo reverts the whole flight edit as one batch. Dirty cancel shows inline `Discard changes? [Keep editing] [Discard]` inside the dialog, never `window.confirm`.

#### B. `BookingReviewDialog` — pasted/multi-field confirmation

**Use only** when a user explicitly invokes `Paste confirmation…` from card actions/`+ Add property`, or `Review booking` when a stay/leg already holds several booking fields that came from a pasted block. Single booking-reference edits stay in the text popover. Do not fake extraction: if extraction is unavailable, step 1 accepts pasted text and step 2 simply shows manual property rows; only claim extraction when a real parser exists.

1. **Paste:** textarea + `Extract details` or `Enter manually`.
2. **Review:** extracted candidates render as normal minimal-property rows grouped Place / When / Cost / Confirmation, each editable/acceptable, with confidence warnings for uncertain values. Empty candidates are absent. Cost reuses the cost popover component. Save emits one `entry.add` or `entry.edit` batch.

### 3.5 State, message, and file replacement

**Remove from `App.ts`:** `DetailsDrawer` import/render, `drawerOpen`, `dialog === "editor"`, `.is-drawer-open`, editor-only `s.entry`/`s.draftTrip`, `Message.Edit`, editor `Message.Save`/`Message.Close`, `DetailsDrawerEvents.Save/Close`.

**Remove from `LivingOutline.ts` and `TravelDay.ts`:** every `Details` button (`ClickedInspect` / `ClickedInspectEntry`), the assumption that Details opens a drawer, and all `.wb-out__actions` hover toolbar markup. Replace with the fixed rails, token buttons, and `EntryCard` expansion.

**Create shared modules/components:**

- `src/entryDraft.ts`: pure draft/validation/action functions extracted from `DetailsDrawer.ts`; keep existing error keys and action builders.
- `EntryCard` and `EntryTokenPopover`: shared render/components used by both `LivingOutline.ts` and `TravelDay.ts`, keyed by entry ID. Token popover state is a tagged union: `Time`, `Duration`, `Cost`, `Mode`, `Kind`, `Place` (with `slot`), `Date`, `Zone`, `Source`, `Number`, `Placement`; existing `Day` popover stays.
- `FlightPlanDialog` with `FlightPlanDraft`; `BookingReviewDialog` with `BookingReviewDraft`.

**Messages:**

- Keep `Message.Commit({ actions })` as the single persistence event for every inline/token save; it applies against current trip revision, updates budget/map, and marks saved.
- Add `Message.CancelCompose` / `Message.Composed({ id })` for inline new-entry cards opened from map `Add`/`Locate`. Move existing map pin/`place.add` logic into that compose path. The first valid title commit writes place (if needed) + entry add as one batch; cancel before first commit discards the draft without persisting a dropped pin.
- Map `Add`/`Locate` sets a `pendingEntry` in app state; `LivingOutline`/`TravelDay` renders the inline New Entry card in target scope (switch to the target day or Inbox and scroll it into view). No editor dialog is mounted.

### 3.6 Accessibility and mobile acceptance

- Token triggers are buttons with value-bearing accessible names; pickers use radio/combobox semantics; combobox uses `aria-activedescendant`; cards are disclosed sections (`aria-expanded` on trigger).
- Focus order: popover opens → first control; Tab trapped in topmost popover only; Esc closes popover → card → dialog, returning focus to the exact trigger/row. Delete returns focus to a neighbor. No hidden focusables.
- Status previews (`≈ $52.80`, `Arrives 07:05 +1`, `~1h 30m`) use `role="status"`; errors use `role="alert"`; `aria-busy` while saving; reduced-motion disables expansion animation.
- 390px: tokens wrap, cards are full-width, popovers fit viewport with 8px margins, FlightPlan steps use sticky footer, and no surface extends under sticky header or bottom sheet.

**Acceptance tests (must pass before styling):**

1. No `.wb-drawer`, no `Details` button, no drawer Save/Cancel footer, and no editor dialog opens for a single-token edit.
2. No `.wb-out__actions`; zero clipped rail controls; zero invisible focusable controls. Hover/focus changes no text x-position, width, or height.
3. Row with 3 populated fields and 10 empty schema fields renders 3 property rows + `+ Add property`.
4. Adding a property inserts its editor in place; cancelling/leaving empty removes it; clearing a populated property removes its row; Undo restores it.
5. Every former drawer edit/validation case is reachable via token/card/rare dialog with the same resulting `Action` batch.
6. `FlightPlanDialog` saves a cross-timezone flight in 3 steps and is always one undoable batch.
7. At 390×844, fit trip works, popovers are not covered by sticky chrome, mention recenters map, and Travel day refits.

---

## 4. The What-If System: Persistent Undo Tree + Named Checkpoints + Ghost Detour Preview

### 4.1 Product model: four distinct layers

1. **Committed plan state (`PlanState`)** — the current stored trip content: days, stops, nights, modes, costs, booking anchors. One branch is active.
2. **History graph (`UndoGraph`)** — append-only tree of immutable semantic states, named checkpoints, branch refs, restores, and promotions. `headId` is the current state pointer. Nothing reachable is deleted.
3. **Scenario branches (`BranchRef`)** — named editable plans (`Main`, `With Berlin & Amsterdam`) pointing at graph nodes. Exploring a variation creates or edits a branch; `Main` remains untouched unless explicitly promoted.
4. **Ephemeral detour preview (`PreviewDetour`)** — a pure derived object from the current plan + candidate city + insertion slot + nights. Hover/selection computes it in memory; it writes nothing and creates no node until `Add to plan` or `Open as scenario`.

**Invariants**

- History is append-only. Restore/fork/promote never overwrite or remove another branch. Undo/redo/branch switching are navigation; new edits append children.
- Only semantic action batches create nodes: a token commit, drag, route edit, kind conversion, or dialog save is one node. Typing within one title/note is coalesced until commit/blur.
- Snapshots + diffs are storage details behind `materializeNode`; UI and compare read metrics without replaying the tree.
- Booked anchors are part of plan state. A branch never mutates another branch's booking record.

### 4.2 Exact data model on top of `store.ts` / `agent.ts`

Today `store.ts` has IndexedDB `waybook` v2 with `trips` and `undo`; `HistoryRecord` is `{ head: number; stack: Trip[] }`, and `agent.ts` keeps a linear `Map<string, HistoryRecord>`, pushes the previous trip, caps at `HISTORY_LIMIT = 30`, and pops on undo. Replace that record with a versioned graph in the existing `undo` store (no new object store required), with atomic trip+graph writes.

```ts
type NodeId = string; // crypto.randomUUID()
type BranchId = string;
type PlanState = Omit<Trip, "revision">; // revision is transport concurrency metadata, not history content

type JsonPatchOp =
  | { op: "add" | "replace"; path: string; value: unknown }
  | { op: "remove"; path: string };

type PlanMetrics = {
  days: number;
  nights: number;
  stops: number;
  distanceKm: number; // 0.1 km precision
  travelMinutes: number;
  costMinor: number; // trip currency minor units
  bookedConflicts: number;
};

type HistoryNode = {
  id: NodeId;
  parents: NodeId[]; // [] root; [parent] normal tree edge; >1 reserved for future merge
  kind: "root" | "edit" | "checkpoint" | "branch" | "restore" | "promote";
  createdAt: number;
  label?: string; // checkpoint/branch/restore name
  snapshotId?: string; // full snapshot at root, checkpoint, branch node, every 20 edges
  diff?: JsonPatchOp[]; // parent -> node over PlanState when no snapshot
  restoredFromNodeId?: NodeId; // old head for undo/semantics on restore/promote
  metrics: PlanMetrics;
};

type BranchRef = {
  id: BranchId;
  name: string; // "Main", "With Berlin & Amsterdam", "Before Berlin"
  tipNodeId: NodeId;
  color: string;
  createdAt: number;
  updatedAt: number;
};

type UndoGraph = {
  schemaVersion: 2;
  tripId: string;
  headId: NodeId;
  activeBranchId: BranchId;
  mainBranchId: BranchId;
  nodes: Record<NodeId, HistoryNode>;
  snapshots: Record<string, PlanState>;
  branches: Record<BranchId, BranchRef>;
};
```

**Booked anchor data (part of plan state on entries):**

```ts
type BookedAnchor = {
  id: string;
  entryId: string;
  kind: "hotel" | "flight" | "train" | "other";
  localDate: string; // ISO local check-in/departure date
  localEndDate?: string; // hotel check-out / arrival where relevant
  reference?: string;
  pinned: boolean; // default true for an explicitly booked item with a confirmation
};
```

**Materialization and snapshot policy**

- `materializeNode(graph, nodeId): PlanState` returns the snapshot if present; otherwise walks `parents[0]` upward to the nearest ancestor with `snapshotId`, then applies diffs top-down.
- Store a snapshot at root, every named checkpoint, every branch start node, and every 20 edges since the last snapshot. This bounds replay to at most 20 small diffs while avoiding a full-trip snapshot per keystroke.
- Checkout stamps `revision = currentTrip.revision + 1` and writes the materialized state to `trips`; `PlanState` content is immutable in the graph. `revision` never appears in diffs or snapshots.
- `PlanMetrics` is computed by pure `computePlanMetrics(plan)` at node creation; if trip currency/FX revision changes, mark cached metrics stale and recompute before compare. `bookedConflicts` comes from the same anchor validator as the UI badges.
- An in-memory LRU of materialized nodes is disposable; IndexedDB is the source of truth.

**Atomic persistence (`store.ts`)**

- Add `commitGraph(nextTrip, expectedRevision, nextGraph)` using one `db.transaction([TRIP_STORE_NAME, UNDO_STORE_NAME], "readwrite")`: validate expected revision, write trip, write graph. Add `checkoutGraphNode(tripId, nodeId, expectedRevision, graphPatch)` with the same transaction; read graph inside the transaction for validation, not from a stale cache. Checkpoint naming writes only the graph (state/trip revision unchanged) in its own transaction.
- Replace split `Put` + `PutHistory` and stop swallowing history errors (`agent.ts`). If graph write fails, trip write fails and the UI keeps the draft.
- **Legacy migration:** on first read, recognize `{ head: number, stack: Trip[] }`, reconstruct snapshots in chronological stack order plus the current trip from `trips` (stamping revisions as needed), create root/edit chain and branch `Main`, compute metrics, and write the v2 graph atomically. Keep a backup copy of the legacy record until migration succeeds. Snapshots and diffs make the legacy stack fully recoverable.

**Agent operations (`agent.ts`)**

| Operation                               | Graph / storage behavior                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hydrate**                             | Load graph from IDB; on revision gap, rehydrate from IDB instead of discarding the stack. `canUndo/canRedo` derive from graph + head; refresh after hydrate/commit.                                                                                                                                                                             |
| **Commit edit (`apply`)**               | Propose against current stored trip; create node `{ parents: [headId], kind: "edit" }` with normalized diff and metrics; snapshot if threshold reached. If active branch tip === old head, advance tip to new node; else create an auto-named branch at old head and make the edit a new branch tip. Set `headId`, write trip+graph atomically. |
| **Save checkpoint (`checkpointNode`)**  | Label the current head (or a chosen previewed node) with a name up to 80 chars, set `kind: "checkpoint"`, force a snapshot. Does not change plan state or revision. Checkpoints are pinned and never pruned. Renaming only changes label.                                                                                                       |
| **Fork branch (`forkBranch`)**          | Create `BranchRef` at target node; if target differs from head, checkout target into `trips` with fresh revision and set `headId`/`activeBranchId`. No state node is duplicated or deleted.                                                                                                                                                     |
| **Open as scenario (`openAsScenario`)** | Given base head `H` and a `PreviewDetour`, apply preview actions on a cloned plan to create a new branch node `parents: [H]`, `kind: "branch"`, snapshot it, create branch ref with user/auto name, make it active, write trip+graph atomically. `Main` and its tip stay unchanged at `H`.                                                      |
| **Restore node `T`**                    | If `headId === T`, no-op. Otherwise append `R { parents: [T], kind: "restore", diff: [], metrics: T.metrics, restoredFromNodeId: oldHead }`; create/activate a branch ref at `R`; preserve old branch/tip; write `T` state + fresh revision + graph atomically. Undo restore navigates back to `restoredFromNodeId`.                            |
| **Promote / Keep this plan**            | Append a zero-diff `promote` node on the selected branch tip; record previous main tip as a branch named `Before <branch name>` (or keep existing name), retarget `main` to the promote node, make `main` active, write trip+graph. Old Main remains reachable as a named branch.                                                               |
| **Undo / Redo**                         | Navigate the graph: undo returns to parent/pre-operation state (for restore, `restoredFromNodeId`); redo picks the most recent child or branch tip. Checkout writes fresh revision; no node is popped.                                                                                                                                          |
| **Preview node**                        | `previewNode(tripId, nodeId)` materializes and returns a read-only state in memory; **no `store.put`, no revision bump, no head change, no announcement.** UI renders it in a distinct preview banner with edit/commit disabled.                                                                                                                |
| **Delete trip / Duplicate / Import**    | New trip gets a new root graph and `Main` branch. Explicit trip delete removes graph and trip in one transaction. Auto-history LRU removal is removed.                                                                                                                                                                                          |

**Retention:** remove `HISTORY_LIMIT = 30` pop semantics. Never prune checkpoints, branch tips, branch roots, or current path. Coalesce typing into one node; compact via snapshots/diffs; call `navigator.storage.persist()`; if quota pressure occurs, ask to export/archive rather than silently dropping history.

**Compare / diff helpers**

- `lca(a, b)` walks parent chains; `comparePlans(a, b)` reads both nodes' `metrics` for instant numbers and materializes only the two endpoints for outline/map/conflict diffs.
- Outline diff is grouped by day/section and shows only divergent content after the LCA. Map diff dims shared geometry, colors A-only vs B-only, and can overlay both as ghost arcs. Conflicts are listed per branch and click-through to the affected booking.

### 4.3 Ghost Detour Preview

**State and computation**

```ts
type PreviewDetour = {
  previewId: string; // ephemeral; never persisted as a plan node
  baseNodeId: NodeId;
  baseRevision: number;
  candidate: { placeId: string; name: string; coords: [number, number] };
  slotIndex: number; // ranked insertion slot
  nights: number;
  baseSegment: { fromStopId: string; toStopId: string };
  ghostLegs: Leg[]; // candidate inserted into the route
  delta: {
    distanceKm: number;
    travelMinutes: number;
    costMinor: number;
    days: number;
    nights: number;
  };
  conflicts: AnchorConflict[];
  alternatives: Array<{
    slotIndex: number;
    afterStopId: string;
    beforeStopId: string;
    label: string; // "Between Strasbourg & Munich"
    delta: { distanceKm: number; travelMinutes: number; costMinor: number };
    conflicts: AnchorConflict[];
  }>;
};
```

- `previewDetour(plan, candidate, slotIndex, nights)` is pure over a cached pairwise travel matrix for candidate × route stops. For each slot between `S_i` and `S_{i+1}`: `detour = travel(S_i → C) + travel(C → S_{i+1}) − travel(S_i → S_{i+1})`, computed for distance, time, and cost. Rank ascending by weighted distance then time, with cost and booked-conflict penalties. Prefetch top 3 slots when a Maybe city is shown; debounce hover ~100ms; if routing takes >300ms show skeleton deltas and update in place without blocking the ghost. Cache invalidation follows plan route/revision.
- Suggest nights from arrival/departure times and pace; always show as a suggestion with alternatives (`+1 night: tight`, `+2 nights: suggested`, `+3 nights: relaxed`) and a one-line reason. `+2 nights` means two day sections/nights, never modeled as two duplicate days.
- No route call, store write, or graph node on hover. Esc/dismiss destroys the preview object with zero cleanup writes.

**Booked-anchor conflict detection**

```ts
type AnchorConflict = {
  anchorId: string;
  entryId: string;
  bookingLabel: string; // "Hotel Munich"
  kind: "date_shift" | "time_conflict";
  fromDate: string; // "2026-03-14"
  toDate: string; // "2026-03-16"
  pinned: boolean;
};
```

- Any insertion, deletion, or extra night that changes the local calendar date of a stop containing an anchor emits a conflict. Dates are exact in copy: `Shifts Hotel Munich check-in Fri Mar 14 → Sun Mar 16 (+2 days)`.
- **Preview card:** immediate warning chip with `See impact`; map anchor shows a lock icon; changed date block gets amber stripes/ghost arc. No vague "may affect bookings."
- **Commit to Main (`Add to plan`):** pinned anchors block by default. Show an inline resolution panel, not a dead-end error: (1) `Cancel`, (2) `Open as scenario` (safe default when conflict exists), (3) `Adjust nights before Munich` with an auto-suggested reduction/move, (4) `Keep Munich dates; shift later stops` listing every affected booking, (5) `Mark booking flexible` (explicit toggle). Never auto-rebook, auto-cancel, or silently re-date.
- **Open as scenario / branch edit:** allowed while conflict exists because Main is untouched; the branch carries the conflict badge and compare row. `Keep this plan` / promotion is blocked until each pinned conflict is resolved or explicitly marked flexible. Flexible conflicts may commit with an amber warning and Undo, and still appear in compare. Saving a checkpoint does not resolve or hide conflicts.
- Anchors are rendered as locked rows in the itinerary (`🔒 Booked · check-in Mar 14`) so conflicts are predictable before hover.

**Map and readout UX**

- Hover (desktop) or tap/select (touch) a Maybe city chip, map pin, or `Try Berlin` opens preview without mutating.
- Dim the replaced base segment to ~40% and label it current; draw the ghost detour as a dashed accent arc (`Strasbourg ⇢ Berlin ⇢ Munich`) with pin label `Berlin (preview)`. Far-off candidates anchor at the best adjacent stops, not the whole trip line.
- Floating delta card near the arc plus persistent header mini-bar while preview is pinned:
  - `+420 km · +4.5h train · suggest +2 nights · +€180`
  - `vs Main: Paris → Istanbul · Total 2,140 km / 11.5h / €1,660`
  - `⚠ Shifts Hotel Munich check-in Mar 14 → Mar 16 · See impact`
  - `Between Strasbourg & Munich — best of 3 slots`
- Readout always leads with **delta vs base**; absolute totals secondary. Show replaced vs new leg on hover (`Previously: 6h 10m direct · Now: 10h 40m via Berlin`). Mode toggle in card (`train / flight / any`) shows chosen modes explicitly. Delta card is `aria-live="polite"`; ranked slot list is a keyboard listbox; map ghost has a text equivalent.
- Actions: `Add to plan` (primary, one undoable commit), `Open as scenario` (creates branch with preview applied), `Try another spot ⌄`/cycle slots, nights control. `Esc` cancels; no discard confirmation for a pure preview. On touch, first tap pins preview; bottom sheet holds delta, slot carousel, and thumb-reachable `Add to plan` / `Open as scenario`.
- **Maybe cities** live in an unscheduled sidebar tray (`Berlin`, `Amsterdam`) off-route: no route, cost, or day totals until inserted. This replaces the old `OPTIONS`/`+ Compare` ambiguity. A maybe city has `Try…` and `Open as scenario`; a loose idea remains a plain text/idea note.

### 4.4 History, checkpoint, and branch UI

- **Trip header branch chip:** `Main: Paris → Istanbul ▾`. Dropdown lists branches with `days · km · cost · conflict badge`; `New scenario…`, `Compare branches…`, `Save checkpoint…`, `Open undo tree`. Active branch name is always visible alongside its base (`With Berlin & Amsterdam · based on Main`), so the user always knows which plan they edit.
- **Undo tree panel:** docked history/timeline (bottom sheet on mobile) showing a compact mini-tree + chronological list, not a full Git railroad diagram. Current head is solid; previewed node is outlined; branches collapse to colored stubs with names. Named checkpoints are pinned milestones; runs of auto edits collapse (`12 edits · Dec 20`) and expand on click. Hovering/clicking/scrubbing previews the node live on map and outline with a distinct banner: `Previewing · Before Berlin test · Dec 20, 14:03 · Sam` and explicit `Preview / Current` distinction.
- **Diff toggle `D`:** outline shows added/removed/replaced entries grouped by day; map additions glow, deletions become translucent ghosts, shared items stay normal.
- **Keyboard in tree:** Up/Down parent/child; Left/Right sibling branch; `D` diff; `C` checkpoint; `B` fork; `X` compare; `Enter` restore selected; `Esc` exit preview. Arrow keys never mutate state.
- **Actions from previewed node:** Name checkpoint; Fork branch here; Restore this version. Restore copy explicitly says: “Your current version stays on its branch. Nothing is deleted.” Confirmation toast: `Restored “Before Berlin test” on a new branch. Previous branch: Main (preserved).` with `Compare`.
- **Remember/Go back:** `Go back` to Main is one click and leaves the branch intact. `Discard branch` is a separate explicit action with Undo, never the default exit.
- **Branch sprawl:** show up to 3 compare columns with an overflow menu; prompt optional naming/archive after ~5 branches; never auto-delete.

### 4.5 Compare branches

**Metrics table (read from node metrics for instant open):**

| Metric           | Main: Paris → Istanbul |                  With Berlin & Amsterdam |         Δ |
| ---------------- | ---------------------: | ---------------------------------------: | --------: |
| Days             |                     15 |                                       17 |        +2 |
| Nights           |                     14 |                                       16 |        +2 |
| Distance         |             1,720.0 km |                               2,380.0 km | +660.0 km |
| Travel time      |                 9h 30m |                                  17h 30m |   +8h 00m |
| Est. cost        |              €3,978.27 |                                €4,438.27 |  +€460.00 |
| Booked conflicts |                      0 | 1: Hotel Munich check-in Mar 14 → Mar 16 |        +1 |

(Values illustrative where test data differed; actual compare must use live plan metrics and trip currency.)

- Highlight changed cells only; conflict cells are clickable to the affected booking. Compare is read-only; choosing a column header makes that branch active for editing. `Show map diff` overlays ghost routes and anchor-shift highlights. Provide `Restore`/`Keep` from compare through explicit actions, never by clicking the column.
- **Before/after fork semantics:** `Keep this plan` on the branch promotes it to Main; previous Main is not deleted—it becomes a named branch (`Before Berlin & Amsterdam` / `Before Berlin test`) with a toast + Undo. `Go back` switches to Main and leaves the branch available.

### 4.6 Exact Berlin + Amsterdam end-to-end flow

1. **Main** is `Paris → Strasbourg → Munich → … → Istanbul`, with `Hotel Munich` (check-in Mar 14, pinned) as a booked anchor. `Berlin` and `Amsterdam` sit in the Maybe tray, off-route.
2. Hover **Berlin**: pure ghost arc `Strasbourg ⇢ Berlin ⇢ Munich`; delta card `+420 km · +4.5h train · suggest +2 nights · +€180`; warning `⚠ Shifts Hotel Munich check-in Mar 14 → Mar 16`. No DB write.
3. Click pins preview. Ranked slots show `Between Strasbourg & Munich` (best), then `Between Munich & Vienna`, then `Between Paris & Strasbourg`; arrow keys cycle, nights control updates nightly delta.
4. Click **Open as scenario**: branch `With Berlin` is created with Berlin applied; Main remains at its original node, untouched. Because Main is unchanged, the pinned-anchor conflict is allowed to live on the branch and is visible in its branch chip and compare. If instead clicking `Add to plan` on Main, the pinned-anchor resolution panel appears; the safe default is `Open as scenario`.
5. In `With Berlin`, preview **Amsterdam**; choose its best slot and `+1`/`+2` nights; commit into the active branch (one undoable node); rename branch `With Berlin & Amsterdam`. The branch has full editing capability, not a restricted compare mode. A named checkpoint `Before Berlin test` can pin Main at any time.
6. Open `Compare branches…`: Main vs `With Berlin & Amsterdam` shows day/night/distance/time/cost deltas and `⚠ 1 booked conflict: Hotel Munich check-in Mar 14 → Mar 16`; `Show map diff` overlays ghost routes. Click conflict to jump to Hotel Munich; resolve via `Adjust nights before Munich`, `Keep Munich dates; shift later stops`, or explicit `Mark booking flexible`. Resolve before promotion.
7. Choose `Keep this plan`: Main becomes the branch state; previous Main is saved as branch `Before Berlin & Amsterdam`; toast with `Undo`. Or choose `Go back`: Main is active again in one click and the branch remains available. Reload restores head, branch tips, checkpoints, and conflict badges from IndexedDB.
8. **No path loses work:** preview hover wrote nothing; scenario fork preserved Main; restore/promote appended states; undo/redo navigates without popping; branches and checkpoints are never silently deleted.

### 4.7 What-if acceptance tests and instrumentation

**Acceptance**

- Hovering/cycling slots/nights/Esc for Berlin changes `trips`, `undo`, head, and revision by zero writes. Reload after cancel is byte-for-byte unchanged.
- `Open as scenario` leaves Main's state, tip, and checkpoints unchanged; new branch head has Berlin applied; compare reads both metrics; reload preserves both.
- Restoring an older checkpoint creates a new reachable state on a branch; old head/branch remains; Undo restore returns to old head; no node count decreases.
- Editing after switching to an old node creates a sibling branch rather than overwriting descendants.
- `Keep this plan` preserves previous Main as a named branch and is undoable; `Go back` leaves branch edits intact; `Discard branch` is explicit and undoable.
- Pinned Munich check-in produces exact conflict dates in ghost preview, branch badge, compare, and commit block. Flexible anchor commits with warning; no automatic booking date changes anywhere.
- Legacy `{head, stack}` migrates without losing any stored snapshot; atomic commit failure leaves trip and graph at same point.
- Compare numbers match plan metrics for days, nights, distance, travel time, cost, and conflicts; 390px touch flow can preview, open scenario, compare, and go back without hover.

**Instrumentation**

- Time from `Try` to decision; previews → `Add to plan` vs `Open as scenario` vs cancel; hover-preview latency p50/p95; branch creation, keep, go-back, discard, undo-after-keep; anchor-conflict encounters and resolution choices; checkpoint use; tree preview reuse. Target: zero hover writes, compare <100ms from metrics, zero lost branches in reload/restore tests.

---

## 5. UX-First Build Sequence (3 Tight Waves; Styling Explicitly Last)

### Wave 1 — Kill the drawer and hover toolbar; make rows fluid and safe

**Goal:** a user can edit any row without a floating toolbar, slide-over, or blank-field form, and mobile map/popovers behave predictably.

**Build**

1. Extract `entryDraft.ts` pure helpers/validators/action builders from `DetailsDrawer.ts` (keep error keys/action semantics unchanged).
2. Replace row DOM/CSS hover toolbar with fixed left/right rails, persistent on touch, `EntryCard` inline expansion, single-open accordion, keyboard/focus parity. Remove `.wb-out__actions` and all `Details` buttons. Rename `+ Compare` to `Add option group`.
3. Build shared `EntryTokenPopover` + token buttons across `LivingOutline` and `TravelDay`: time/window, duration, date, zone, cost/FX, mode, kind, place/origin/destination (live search + debounce), service/ref/source, status toggles, day/parent; inline note/title; delete confirmation; `Turn into…` / `/` in-place conversion; populated-only card + `+ Add property`.
4. Delete `DetailsDrawer` render/state/messages from `App.ts`; replace map `Add`/`Locate` with inline New Entry card + `CancelCompose`/`Composed`.
5. Add `FlightPlanDialog` (3-step progressive, cross-timezone) and keep booking-ref single-field edits in popovers; reserve `BookingReviewDialog` for later unless paste path is already required. Trip title inline-editable.
6. Fix functional mobile geometry: usable-rect map fit with padding cap, safe-area popover collision/flip, mention recenter, Travel day refit, Escape/keyboard close; ensure no surface extends under sticky header/sheet.
7. Fix capture fundamentals from Notion test: live inline `@place` search, smart-parse preview without silent title rewrite, one `Move to day…` target, drag-to-day works through grip, Enter-to-add keeps focus, day titles inline rename. Remove stale hard-coded `15-day tour` style labels by deriving counts from plan.

**Gate (no styling work yet):** all drawer fields remain reachable; zero `.wb-drawer` / `.wb-out__actions` / clipped controls / invisible focusables; keyboard-only edit passes; 390×844 map fit + popover collision tests pass; all token/card cross-field validations match legacy action batches.

### Wave 2 — Persistent Undo Tree, branches, checkpoints, and Ghost Detour Preview

**Goal:** trying Berlin and Amsterdam is visibly safe, comparable, and never overwrites Main or loses history.

**Build**

1. `store.ts`: add v2 graph schema, atomic trip+graph commit/checkout, legacy `{head, stack}` migration, graph validation, snapshot cadence/diff materialization, cost metric computation, anchor serialization.
2. `agent.ts`: replace linear history cache/`HISTORY_LIMIT` with graph operations (`commitEdit`, `checkpointNode`, `forkBranch`, `openAsScenario`, `restoreNode`, `promote`, `undo`/`redo` navigation, `previewNode`, `listHistory`, `compareNodes`); rehydrate on revision gaps; never swallow persistence errors; no destructive pruning.
3. UI: trip header branch chip + switcher, `Save checkpoint…`, Undo Tree panel with live read-only preview/diff, restore/fork/branch compare table + map diff; non-destructive restore/promote toasts with Undo.
4. Maybe tray + `PreviewDetour` pure computation with ranked insertion slots, suggested nights, ghost map arcs/dimmed base segment, delta card/header mini-bar, slot/nights cycling, `Add to plan` vs `Open as scenario`, touch bottom-sheet adaptation.
5. Booked anchors: lock badges in itinerary, exact `AnchorConflict` generation, pinned/flexible behavior, commit resolution panel, compare conflict rows, promotion block until resolved.
6. Wire command verbs `Try a maybe city…`, `Compare branches…`, `Save checkpoint…`, `Open undo tree` into the shared registry (visible buttons remain primary).

**Gate:** hover preview zero writes; scenario flow preserves Main; compare totals/deltas exact; pinned anchor block/resolve paths work; reload/IDB migration/restore/undo preserve every branch and checkpoint; 390px touch flow passes; Berlin + Amsterdam end-to-end script passes.

### Wave 3 — Fluid authoring, command layer, rare imports, and mobile/accessibility finish; styling last

**Goal:** make the whole trip feel as fluid as the row model, with discoverable accelerators and no hidden dead ends.

**Build**

1. Shared command registry for `/` (caret-scoped), `Cmd/Ctrl+K` (Here/Go to/Recent + fuzzy verbs), and touch `Commands` button; implement the 15 root verbs with aliases, scoped arguments, named destinations, visible shortcuts, and Undo on every mutation. Keep menus/icons secondary; test first-run discoverability.
2. Finish natural-language capture: parse preview, non-destructive title handling, inline `@place` live results, inline day-title editing, one move target; ensure `/` never triggers in URLs/words and Esc leaves literal slash.
3. Add `BookingReviewDialog` only with real extraction/review behavior; add flight-number lookup only if real lookup exists with missing-zone flags (never fake).
4. Mobile/keyboard/a11y sweep: `aria-activedescendant`, focus return, 44px targets, bottom-sheet vs popover collisions, reduced motion, screen-reader text equivalents for ghost map/compare deltas.
5. Instrumentation rollout and bug-fix pass against UX metrics (preview latency/writes, compare open time, command success, wrong-day saves, branch loss = 0).
6. **Visual styling last:** only after Waves 1–3 interaction acceptance and usability tests pass, apply palette, typography, surface/shadows, density, motion polish, and icon finish. Styling must not change row geometry, popover placement rules, or focus order without re-running the acceptance suite.

**Final release gate:** no feature in this blueprint requires hovering to discover; no edit requires the Details drawer; no what-if experiment can erase another plan; all branch/checkpoint/restore states survive reload; 1440×900 and 390×844 live-test scripts pass with zero critical or major UX defects.

---

## Appendix A — Source Reports Synthesized

`ut-berlin-detour`, `ut-details-torture`, `ut-notion-fluid`, `ut-mobile-390`, `notion-craft-linear`, `details-panel-alternatives`, `undo-tree-history`, `whatif-detour-ux`, `command-palette-keyboard`, `code-audit-details-hover`.

## Appendix B — Non-negotiable Guardrails

- Do not add a hover toolbar under another name, and do not render placeholder rows such as `Status —`, `Assignee —`, `No date`.
- Do not require opening object/trip settings to discover empty properties; `+ Add property` is always present.
- Do not put kind conversion, single-field edit, flight-plan, or booking review in a modal wizard or side drawer.
- Do not add a `Save` footer to inline popovers/cards; commit minimally and keep drafts on error.
- Do not silently move booked anchors, auto-rebook, auto-cancel, or re-date.
- Do not use destructive undo/redo, LRU branch eviction, opaque save dialogs, or hidden history. Preview and restore are read-only until explicit commit; branch/checkpoint loss is a P0 bug.
