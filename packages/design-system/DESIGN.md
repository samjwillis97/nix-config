# Design System — design decisions

Build a compact instrument with the typography of a technical publication.
Aim for precise controls, readable prose and playful engineering graphics.

## Established

- Use Plotter's two drafting finishes. Reserve coral for the illustration
  and instrument indicator. Convey state with text, position or shape as
  well as colour.
- Put the dot grid on the work surface. Use a shallow enclosure, fine rules
  and aligned rows inside. Use raised edges for controls and inset edges for
  displays. Do not wrap every item in its own panel.
- Use the dot relief and the 24:16 gear pair as signature graphics. Keep the
  longer transition on the illustration, away from routine data entry.
  Respect reduced motion and provide keyboard equivalents for dragging.
- Use technical labels for real measurements, dates and figure references.
  Avoid invented serial numbers, fake status text and decorative telemetry.

## Typography

Use the approved roles in `foundations/typography.css`. Establish hierarchy
with size, weight and spacing rather than italics.

| Role            | Typeface      | Setting                                         |
| --------------- | ------------- | ----------------------------------------------- |
| Headings        | Archivo       | Upright, title weight 750, tracking −0.035em    |
| Prose           | IBM Plex Sans | 18px, unitless line height 1.55 (27.9px)        |
| Interface       | IBM Plex Sans | Actions and task names                          |
| Labels and data | Inconsolata   | Both roles, including metadata and measurements |

## Foundation contract for application work

Load `foundations/base.css` before optional layout, navigation and instrument styles.

1. **Primitives** (`colours.css`, `typography.css`, `geometry.css`, `motion.css`)
   define raw inks, faces, the 4 px scale and timing. Change these when
   authoring a theme. Do not choose a literal hex, shadow or font per page.
2. **Roles** (`roles.css`) name the job. Use `var(--sh-text-secondary)`,
   not `var(--sh-muted)` or a hard-coded grey, for a caption. Set
   `data-finish="dark"` or `"light"` on the root or a local preview.
   Apply `.sh-theme` at the boundary of custom primitive overrides so CSS
   re-evaluates aliases there. Override a semantic role directly to change
   only its consumers.
3. **Recipes** (`controls.css`, `layout.css`, `navigation.css`,
   `instruments.css`) combine roles with native semantics. Prefer the
   existing class. When adding a recipe, choose roles by purpose and check
   both finishes. Keep one-off dimensions for optical artwork or real data.

#### Pick the text role before choosing the element

Heading levels express document nesting, independently of styling. Apply
the class below or use `font:var(--sh-type-ROLE)` with the matching tracking.

| Class            | Default                   | Use                                      |
| ---------------- | ------------------------- | ---------------------------------------- |
| `.sh-display`    | Archivo 750, 34–68 / 1.06 | Site or article opening                  |
| `.sh-title`      | Archivo 750, 32–44 / 1.1  | Application page, task or settings title |
| `.sh-heading`    | Archivo 750, 24 / 1.15    | Section within a page                    |
| `.sh-subheading` | Plex 600, 20 / 1.3        | Local group, dialog title                |
| `.sh-prose`      | Plex 400, 18 / 1.55       | Reading, around 60ch                     |
| `.sh-body`       | Plex 400, 16 / 1.5        | Instructions, task and file names        |
| `.sh-control`    | Plex 500, 16 / 1.25       | Actions and editable values              |
| `.sh-caption`    | Plex 400, 14 / 1.4        | Supplemental hints                       |
| `.sh-label`      | Inconsolata 400, 14 / 1.4 | Short uppercase technical labels         |
| `.sh-data`       | Inconsolata 400, 16 / 1.4 | Measurements and aligned numbers         |

Choose by hierarchy, not tag: a top-level section uses `.sh-heading`,
even when its title is a legend. A group _within_ that section uses
`.sh-subheading`. Use `.sh-control` for editable values and choices such as
“SVG”, `.sh-data` for read-only values such as “800 × 450 px”.

#### Spacing and density

Default to regular. Set `data-density="compact"` on high-volume registers
or toolbars only when fitting more rows improves scanning. Keep general
settings, reading, and dialogs regular. Nest `data-density="regular"` to
restore those defaults. Never shrink a target below 44 × 44 px to fit.

| Role suffix     | Regular / compact (px) | Relationship                 |
| --------------- | ---------------------- | ---------------------------- |
| `space-inline`  | 8 / 4                  | Icon to label, value to unit |
| `space-control` | 12 / 8                 | Sibling keys or fields       |
| `space-group`   | 24 / 16                | Related control groups       |
| `space-section` | 48 / 32                | Independent regions          |
| `inset-panel`   | 24 / 16                | Housing, overlay padding     |
| `inset-key`     | 16 / 12                | Horizontal key padding       |
| `inset-row`     | 8 / 4                  | Vertical data row padding    |

Use a `.sh-page` inline-size container. Use `--sh-gutter` (16–48 px),
`--sh-width-site` (980 px) or `--sh-width-app` (1200 px). Place a label
on three of twelve tracks and the work on nine. At ≤720 px, stack each
on four of four. Move a project rail above the work at ≤760 px. These are
container breakpoints, not device detection. Keep one reading column.

#### Surface and state decisions

- Start on `--sh-surface-page` with `--sh-text-primary`. Use secondary
  text on page or panel only. Prefer space, then a 1 px `border-subtle`
  rule for rows. Use `border-default` for fields and a 2 px
  `border-strong` rule for table heads. Never use a subtle line alone to
  identify an interactive boundary.
- `.sh-panel` groups several tools. Give only a freestanding instrument
  `--sh-shadow-panel`. One `.sh-inset` holds a shared workspace, not one
  recess per item. Keep simple data tables flush. Use 6 px outer corners,
  3 px keys and fields, square rows. Don't repeat the housing inside itself.
- `.sh-popover` is local help. `.sh-dialog` on a native dialog is for a
  focused decision. Both use `surface-overlay` and `shadow-overlay`; only
  a modal gets `scrim`. Close before opening another. Restore focus.
- Primary: `<button class="sh-button sh-primary">` (both classes on one
  element). Say **Save** when writing persistent changes, **Apply** when
  updating the current view or next run. Use a specific verb like **Export**
  when the action produces a file.

  | State    | CSS `background`        | CSS `color`           |
  | -------- | ----------------------- | --------------------- |
  | Primary  | `--sh-action`           | `--sh-text-on-action` |
  | Selected | `--sh-surface-selected` | `--sh-text-selected`  |
  | Disabled | `--sh-surface-disabled` | `--sh-text-disabled`  |

  Use `aria-current` for a destination, a checked input for a choice, and
  a checkbox for multi-row selection. Disabled keys have no lift. Prefer
  native disabled; `aria-disabled` requires code to prevent activation.

- Use `success` for confirmed completion, `warning` for recoverable
  interruption, `error` when progress is blocked. Pair with plain text;
  use a dashed `--sh-error` field border, `aria-invalid="true"` and
  `aria-describedby` pointing to a local correction. Keep `illustration`
  out of status text. Use `outline:var(--sh-emphasis-width) solid var(--sh-focus)`
  with `outline-offset:var(--sh-focus-offset)` outside selection and error
  borders. Geometry primitives live in `foundations/geometry.css`.
- Default to no animation. Pointer press: 1 px, `press` 100 ms. Switch:
  `switch` 160 ms. Occasional disclosure: `enter` 180 ms / `exit` 120 ms
  using `ease-out`. Persistent position change: `move` 240 ms with
  `ease-move`. Direct keyboard navigation is immediate. Reduced motion
  zeroes these times; also omit spatial effects and retain state cues.

#### Reference decisions for new applications

A **settings page** uses `.sh-title`, `.sh-heading`, `.sh-body`, regular
spacing, flush sections and one primary Save key. Keep field labels beside
their fields. Do not give each setting its own enclosure.

A **file manager** uses the same title, body and keys. Use one housing and
one display, compact rows with subtle separators, names in `.sh-body` and
sizes in `.sh-data`. A selected row uses the selected pair plus a check
or other persistent marker. A failed operation uses the error role and
names the file. Keep destructive confirmation in a regular-density dialog.

## Geometry and iconography

Use `foundations/industrial.svg` as the approved icon family. Industrial
uses clipped corners, registration marks and folded plate profiles. The
16, 24 and 32px drawings use 1.5, 2 and 2.5px strokes respectively. The
small printer drops the indicator to preserve clearance. Judge each symbol
on the key before inspecting the enlarged construction drawing.

Industrial uses 45° cuts, flat ends and square shoulders. Match the bends
in Redraw and Centre. Keep the plus, printer indicator and stacked plates
visibly separate at native size. Layers has three plates at every size.
Use solid arrowheads for dimensions and
a single stem with an open arrowhead for Export. Use Centre as the reference
for balancing simple internal marks with chamfered outer shapes.

## Controls and display depth

Choose control relief and display depth independently in either finish.
Use **Raised** by default for physical keys and **Flat** for quieter controls
in dense interfaces. On hover, tint the key face and sharpen its edge.
Reserve downward travel for a press.

Use **Inset** for a preview or readout that should feel recessed into the
instrument. A shadow under the top lip and a light lower edge define the
recess. Keep displays **Flush** when they should sit on the page plane.

## Graphics and illustration

Use directional dot-matrix shading for mechanical parts and terrain.
Vary pin size with the light falling on each surface. Let recessed holes
cast shadows and distant ridges fade into the stock. Reverse the ink
coverage on dark backgrounds so highlights stay bright.

Use linework for the wave ribbon. The changing distance between curves
describes its folds; keep the coral centre trace visible.

Keep construction lines visible by default. Use fine dashed lines to show
gear centres and pitch circles, locate the sun or mark the wave’s axes.
Give the guides less visual weight than the subject.

## Layout and composition

Use **Quiet engineering** for the homepage and articles. Group content
with space and fine rules. On the homepage, give project links and résumé
entries the same left edge. In articles, keep one reading column around
60ch and let illustrations extend into the margins.

Use **Instrument panel** for applications. Depth separates the controls
from the work: raised keys on the housing, a recessed surface for the
register. Keep the controls beside the workspace on wide screens and above
it on narrow screens. Give the whole register one recess, not one per row.

## Project navigation

Use a hybrid index. Link small utilities straight to GitHub (↗). Give a
project its own page (→) when a diagram, example or design decision adds
something beyond the one-line description. Include a return to the index
and a clearly labelled source link on every project page.

## Illustration motion

Choose movement from the subject, not the printing method. Two dot-matrix
drawings can have completely different rhythms:

- **Mechanisms / Index:** advance in discrete steps and settle into position.
  Couple the wheels by tooth count. Keep the pitch circles fixed.
- **Terrain / Orbit:** hold the landscape still. Move the sun slowly and let
  the shadows change with the direction of the light.
- **Wave / Tide:** send a pulse along the ribbon. Let the outer lines follow
  the centre trace while the reference axes stay still.

For a new illustration, identify what moves, what drives it and what stays
fixed. If the subject has no meaningful movement, leave the drawing still.
