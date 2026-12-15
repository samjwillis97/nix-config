---
name: design-system
description: Build or review a website, reading surface, application or instrument in Sam’s design language. Use when Sam’s design system is requested or the host project uses its Plotter foundations.
---

# Design System

Read `DESIGN.md` in the kit root before designing. Inspect the host project's
existing components, routes and tokens first. Use the host framework; the
reference component in `components/plate-studio.js` uses native web APIs.

## Pick the layout by task

- For a homepage, start with the person's introduction and a useful link
  index. Use Quiet engineering. Small tools link to source (↗); a project
  page (→) needs additional material such as a diagram or a working demo.
- For an article, use Quiet engineering: one reading column around 60ch,
  figures allowed to extend into the margins, short captions below them.
- For a working application, use Instrument panel: stable project navigation
  and raised controls beside one inset working surface. Stack in narrow
  containers. Keep filter and selection state when returning from a detail.

## Build from the kit

Use the **Foundation contract** in `DESIGN.md` as the decision table.
Look up the role in `foundations/roles.css`. Don't resample a screenshot or invent a local
palette. `base.css` loads the primitives, roles and control recipes together.

- Choose `.sh-title` for app titles, `.sh-heading` for top-level sections,
  `.sh-subheading` for a group inside a section, `.sh-body` for instructions and row
  names, `.sh-data` for measurements. `.sh-display` is for editorial openings.
- Use `--sh-space-inline`, `--sh-space-control`, `--sh-space-group`,
  `--sh-space-section` in increasing order. Use `--sh-inset-panel`,
  `--sh-inset-key` and `--sh-inset-row` for padding. Default regular;
  `data-density="compact"` is for dense registers, not the entire app.
- Start flush on `--sh-surface-page`. Use `.sh-panel` for one housing,
  `.sh-inset` for one work surface. Separate rows with
  `border-bottom:var(--sh-rule-width) solid var(--sh-border-subtle)`.
  Use `--sh-border-default` on fields, `--sh-border-strong` for divisions.
- Use `<button class="sh-button sh-primary">` for the main action. Save
  persists; Apply updates this view or run. Use `--sh-action` as background
  with `--sh-text-on-action` as foreground. Use `--sh-surface-selected`
  behind `--sh-text-selected`. `--sh-success`, `--sh-warning`, `--sh-error`
  always accompany a message. Never convey errors with coral alone.
- Use native disabled/checked states. Never delay a keyboard action.
  Respect `--sh-press`, `--sh-switch`, `--sh-enter`, `--sh-exit`,
  `--sh-move` and reduced motion. Use `--sh-emphasis-width` from
  `geometry.css` for the focus ring and `--sh-focus-offset` for clearance.
- Check new work in both finishes at regular and compact density. When
  adapting a theme, set `.sh-theme` on the scope of primitive overrides.
  When adding a reusable role, update the usage rules and tests.

1. Load `foundations/base.css` or map its CSS variables into the existing
   token layer. Keep the fonts directory relative to `typography.css`.
   Use the default Plotter finish or `data-finish="dark"` on the root.
2. Use Archivo 750 for headings, IBM Plex Sans for actions and reading,
   Inconsolata for real measurements and labels. Use the 4 px unit, 44 px
   keys, 3 px radii and the optical sizes in `foundations/industrial.svg`.
3. Start with native links, buttons, fieldsets, inputs and dialogs.
   Use `.sh-button`, `.sh-primary`, `.sh-segments`, `.sh-switch`,
   `.sh-text`, `.sh-range` and `.sh-inset`. `foundations/instruments.css` contains optional
   status, chart, error, popover and dialog styles.
4. Keep blue or cyan for actions, coral for the focal detail or lamp.
   Give state a text or shape cue too. No decorative telemetry. Count
   completed work, retain valid input and put recovery at the fault.
5. If a drawing earns space, import `drawPlate` from
   `foundations/graphics.js` and `screen` from `foundations/halftone.js`.
   The kit ships compiled ESM with `.d.ts`; import the vendored `.js`
   files relatively. Use an 800 × 450 viewBox and set `--paper`, `--ink`,
   `--sun` from `--sh-paper`, `--sh-ink`, `--sh-sun`. Use `drawPlate` for
   gears, terrain and wave with its own optional guides; use `dots` for
   gears and terrain and `line` for the wave. For another subject, give
   `screen` a sampler returning 0–1 coverage or `null` per pin and draw
   your own construction guides, lighter than the subject. Use the
   subject's actual motion:
   a detent, moving sun or pulse, never a generic reveal. Offer a static
   state for reduced motion.

## Verify before handing off

Exercise the main journey and error recovery with keyboard and pointer.
Check both finishes, a 320 px container, desktop, long content, focus
return, reduced motion and contrast. Inspect the rendered output.
Distinguish what was tested from what still requires a person or device.
Do not promote an experimental choice to an approved rule without Sam's
decision.
