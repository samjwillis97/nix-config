# Design System review · 14 December 2026

**Implementation integrity: pass.** The distinctive part of Plotter is the
relationship between a drawing and a useful operation. Preserve the common
ink, lettering and key geometry across reading and working surfaces. Reserve
the deep housing for things that actually respond. The contact sheet,
the byte table and the SVG download refer to the same verified files.

## Impeccable technical assessment

These are review judgments after the corrections, not automated scores.

| Dimension                |        /4 | Evidence and limits                                                                                                                    |
| ------------------------ | --------: | -------------------------------------------------------------------------------------------------------------------------------------- |
| Accessibility            |         3 | Landmarks and heading levels corrected. Keyboard checks passed; screen reader speech still needs listening tests.                      |
| Performance              |         3 | Deferred the specimen iframe, pending sheet and two studio drawings. No physical-device frame budget measurements.                     |
| Theming                  |         3 | Both Plotter finishes tested. Field notes found a nested dark palette override, now fixed. Forced colours need a separate visual pass. |
| Responsive               |         3 | No document overflow at 320 or 1366 px. Narrow layouts were emulated, not tested with a finger.                                        |
| Implementation integrity |         3 | Shared styles and renderers; the live specimen still needs an adapter for historical markup.                                           |
| **Total**                | **15/20** | **Good**                                                                                                                               |

## Decision review

| Chapters                            | Keep                                                                                           | Change made or boundary                                                                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00–01 Philosophy, type & colour     | Real samples in each face and stock, with one detail adjustable at a time.                     | Distinguish the manual landmark from the embedded page. Use 16 px selects and 44 px hit areas. Keep swatches small inside large clickable labels.                                      |
| 02–03 Geometry, controls            | Dedicated optical drawings, raised keys and independent inset displays.                        | Match header, preview and register controls to the key standard. Hover changes the surface rather than underlining the study name.                                                     |
| 04–05 Graphics, motion              | Keep construction lines, directional shading and subject-specific motion.                      | Arrow-key browsing selects a still frame. Explicit Play starts movement. The elapsed counter is visual; the slider provides the accessible time and the status reports playback state. |
| 06–07 Layout, navigation            | Quiet reading pages, scoped task lists, direct links for small tools.                          | Fix standalone heading levels, widen filters, provide a skip link and identify the active chapter in the browser title. Direct links keep chapter navigation visible.                  |
| 08–09 Feedback, data                | Count decoded files, keep verified work after failure, show an exact value alongside each bar. | Place the build controls before the sheet. At 390 × 844 the button ended at y=928 before and y=599 after. Move focus to results when the launch key disappears.                        |
| 10–11 Forms, surfaces               | Apply edits to the next run. Inspect in a native dialog and confirm removal separately.        | Keep form errors next to the fields and the recovery action next to the fault. Test dialogs open, not just their launch buttons.                                                       |
| 12–13 Voice, responsive             | Use literal action names; reflow by component width.                                           | Name the first action before describing downloads. Keep the type specimen's drawing controls together on narrow stock.                                                                 |
| 14–15 Accessibility, implementation | Live measurements and an extractable instrument.                                               | Inherit custom dark ink inside the studio. Five colour pairs are not a page-level accessibility verdict.                                                                               |

## Evidence and open checks

- Applied Impeccable's audit, critique and polish guidance alongside the
  Design System skill, Make Interfaces Feel Better, Emil's interaction and motion
  standards, and mobile-native guidance. This is a web manual, not an Expo
  project. No claim that every installed skill was run.
- Chromium with axe-core 4.12.1: 16 chapter defaults, the experiments index,
  standalone site, workbench and studio × 320 and 1366 px × both finishes.
  No reported violations or horizontal document overflow across 80 checks.
  The embedded specimen includes an overlapping SVG text sample that axe
  could not automatically assess. The matrix does not cover every state.
- Separately exercised the skip link, mobile chapter disclosure, forward
  focus, reduced-motion endpoints, explicit playback, damaged-file recovery
  to 9/9, populated data table, inspector and clear confirmation. Rechecked
  Feedback after rearranging the controls at 320, 390 and 1366 px.
- `.opencode/skills/impeccable/scripts/impeccable detect --json --changed`
  reports five historical comparison findings: gradient text and stripes
  in `experiments/design-system-lab.html`; Arial, stripes and grouped finish
  padding in `experiments/design-system.html`. Keep the original controls
  available for comparison; do not copy these into the foundations.
- **P2 — physical input and speech.** Check iOS Safari select zoom, touch
  dragging versus page scrolling, VoiceOver chapter changes, playback
  announcements and dialog return. Test Windows forced colours on selected
  segments and focus rings. Emulated viewport checks do not prove these.
- **P3 — rendering cost.** Profile the first terrain draw and repeated
  scrubbing on a slower device before adding motion or more live previews.
