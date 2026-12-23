# Waybook: keeping your place while planning

**Recommendation:** Prototype a single planning loop: compare places, save an
idea, put it on a day, then keep exploring the same neighbourhood. Keep the
desktop split view and circular pins. Test the loop before changing the visual
design or adding an optimizer.

This is a review of the implementation, desktop and phone screenshots, product
documentation and published research. No Waybook users were observed. The
priorities below are hypotheses, not usability findings.

## Where the current flow breaks

Imagine looking for somewhere to eat near the Louvre on a Paris–Istanbul trip.

| Intention                           | Current behaviour                                                                    | Proposed behaviour                                                                                                                           |
| ----------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Compare three cafés                 | Selecting one replaces the results with a preview. Adding clears the query.          | Keep the list, its scroll position and the original map view. Back returns to the same candidate.                                            |
| Keep one possibility                | **Add to trip** opens a full visit editor. Without a day it goes to Notebook.        | **Save idea** immediately adds it to Notebook. Show **Saved to Notebook · Undo · Edit**.                                                     |
| Put a café after the Louvre         | The user must choose a destination in the editor or move the saved idea later.       | **Add to Paris · Tue 12** when a day is explicitly targeted, or **Choose day…** otherwise. Offer **After Louvre** if that stop was targeted. |
| Check whether the order makes sense | A changed stop sequence can trigger a fit to the entire trip, losing the Paris view. | Update the line and numbers in place. Only change the camera to follow an explicit navigation request.                                       |
| Check a nearby option on a phone    | The map replaces the itinerary, hiding the list being compared.                      | Test a compact day or results sheet over the map. Keep a full-height reading mode.                                                           |

Code evidence: [search and preview](../packages/travel-planner/src/Search.ts#L255),
[draft creation](../packages/travel-planner/src/main.ts#L355),
[ordered geometry key](../packages/travel-planner/src/StreetMap.ts#L806),
[refit decision](../packages/travel-planner/src/StreetMap.ts#L1118),
[mobile panes](../packages/travel-planner/src/style.css#L392).
The app already supports undo, moving entries, nested notes and linked selection.
Make these capabilities easier to use in context before adding more controls.

## What the research changes

- **Preserve the reasons behind the plan.** [Embark's field observations](https://www.inkandswitch.com/embark/#documents-capture-thought-process-and-context)
  describe how early prototypes lost the thinking people kept in notes.
  Its [outline experiments](https://www.inkandswitch.com/embark/#outlines-balance-flexibility-and-structure)
  also show why a list can mean alternatives rather than a sequence. Keep
  “if it rains” beside the idea. Don't draw a route through three competing cafés,
  even in a trip with no days.
- **Show where an action will land.** [Wanderlog's guide flow](https://help.wanderlog.com/hc/en-us/articles/5159511810843-Add-a-place-from-a-guide-to-trip-plan)
  documents adding to the most recently edited list or day. Borrow the shortcut,
  but name the destination on the action. Scrolling past a day shouldn't change
  where the next save goes.
- **Let people get back to the comparison.** [Google Maps search](https://support.google.com/maps/answer/4610185?hl=en)
  provides a way back to results. In Waybook, preserve results across a save
  too. A second café should take one selection, not a repeat query.
- **Give the list and map distinct jobs.** [Goh et al.](https://doi.org/10.1002/asi.23566)
  found faster performance with lists than maps in mobile location search.
  That task differs from itinerary planning. Use the list for comparing names,
  times and notes; use the map for proximity, detours and geographic context.
- **Make travel feasibility visible before automating it.** [Wanderlust](https://www.wanderlustapp.io/features#f-itinerary)
  advertises travel times, locked reservations and a reviewable reorder.
  This is a product claim, not evidence of better outcomes. Waybook's lines
  show order only. Label them accordingly. Show actual transfer times only
  when a reliable route and transport mode are available.

## Prototype contract

**Desktop.** Keep the itinerary visible while comparing map results. Distinguish
a temporary preview, a saved idea and a scheduled visit. Preview creates no
trip data. Scheduling a saved idea moves the entry with its notes; a deliberate
repeat visit creates a new entry at the same place. Keep detailed editing
available for flights, stays, bookings and costs.

**Camera.** Fit once on open. Offer **Whole trip**, **This day** and **Fit**.
Changing scope deliberately reframes the map; scrolling, saving, undoing,
reordering or receiving an agent edit does not. Selecting an offscreen stop
pans just enough to reveal it. Back from a preview restores the prior view.
Show a selected pin's visits when several share one location. Distinguish
cluster counts from visit order. Keep unscheduled ideas visible as separate,
unnumbered pins. A note without a location remains a first-class entry.

**Phone.** Start in the itinerary. Opening Map keeps the current day and
selection. Prototype three sheet positions: a selected-stop summary, a
half-height list, and a full outline. Keep the selected pin above the sheet.
Back restores the prior list and scroll position. Include tap controls for
each position and for moving visits; don't require dragging. See
[Apple's sheet guidance](https://developer.apple.com/design/human-interface-guidelines/sheets)
and [WCAG dragging alternatives](https://www.w3.org/WAI/WCAG22/Understanding/dragging-movements.html).

**Offline.** Keep saved-place search available in the atlas. Currently
[the street-map condition](../packages/travel-planner/src/App.ts#L306)
hides search altogether. Only remote lookup needs connectivity. Keep query,
camera and current day local to the viewing session, separate from shared trip edits.

## How to decide what to build

Compare the current app with two small prototypes. **A** preserves results,
camera and scroll only. **B** exposes immediate save and a named day destination
only. Vary the order and use equivalent neighbourhoods to reduce learning effects.

1. **Compare:** Find three cafés near a museum, save two, schedule one and
   reverse the order of two visits. Count repeated searches, corrective pans,
   wrong-day saves and time to resume comparing. Ask where the unscheduled café went.
2. **Plan without dates:** Offline, save a place already in the trip and a
   text-only rain plan. Create a day and move one idea onto it. Check whether
   people can predict which pins will be connected and find their notes again.
3. **Travel:** On a narrow phone, find two visits at the same hotel, check the
   next departure and return to the same itinerary row. Compare the sheet with
   today's pane switch. Record wrong selections, obscured controls and time.
   Repeat with keyboard-only controls.

If A reduces recovery actions without increasing errors, prioritize continuity.
If B improves destination accuracy more, start with the save controls. If
neither helps, observe how people distinguish places, visits and alternatives
before changing the layout. Keep the simpler mobile switch if the sheet makes
selection slower or less accurate.

## Hands-on browser review

Six isolated DeepSeek Flash browser sessions tested the built site at desktop
and phone sizes: right-click and dismissal, first-time planning, the example
itinerary, map/search flow, mobile, and general interaction. Findings were
reproduced against the running UI and screenshots.

The prototype now includes these fixes from that review:

- Blank left-click dismisses map panels; right-click opens a real map menu
  without dragging. Offline atlas markers accept right-click too.
- Search results deduplicate saved and Photon copies, close after quick-saving,
  and move an existing unscheduled Notebook idea into the chosen day.
- Escape closes a selected street-map popup.
- Mobile map pins shrink at narrow widths to reduce overlapping tap targets;
  the map search field clears the itinerary switch.
- Service-worker updates activate immediately instead of waiting for every
  tab to close.

The follow-up redesign replaces the mobile pane switch with a bottom map sheet
that expands back to the itinerary, shrinks mobile pins and increases map
control targets, tracks the active day while the itinerary scrolls and reveals
its chip in the jump strip, pans popups wholly inside the visible street map,
and turns the agent dialog into a plain-language change review. More mobile
usability testing is still needed before claiming these fixes are pleasant.
