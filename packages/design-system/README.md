# Design System

A framework-independent design system for websites and applications.
The package source, manual and agent guidance live together here.

## Use from Nix

From the root of `nix-config`, build the kit or serve the manual:

```sh
nix build '.#design-system^out'
manual="$(nix build '.#design-system^manual' --no-link --print-out-paths)"
python3 -m http.server 8000 --bind 127.0.0.1 --directory "$manual"
```

The default `out` output is the unpacked starter kit. `foundations/` and
`components/` are at its root, as are `starter.html`, `reference.html`,
`DESIGN.md` and `.opencode/skills/design-system/SKILL.md`. `manual` is an
independently servable site with the workshop, comparisons and generated
ZIP. Neither output requires Python or Node at runtime.

In this repository, use `pkgs.design-system` in a module with our shared
overlay, or `config.packages.design-system` inside `perSystem`. For
another flake, add the input and use its package for the build system:

```nix
inputs.nix-config.url = "github:samjwillis97/nix-config";
```

```nix
# In a perSystem function with inputs, system and pkgs in scope:
let
  designSystem = inputs.nix-config.packages.${system}.design-system;
in
pkgs.runCommand "site" { } ''
  mkdir -p "$out/vendor/design-system"
  cp -R ${designSystem}/{foundations,components} "$out/vendor/design-system/"
  cp ${./index.html} "$out/index.html"
''
```

For a smaller input graph, set `inputs.nix-config.flake = false` and use
`pkgs.callPackage "${inputs.nix-config}/packages/design-system" { }`
instead. Pin the input with the consuming project's `flake.lock`.

In the consuming `index.html`, load the base stylesheet, then any optional
components. Keep the two directories adjacent so font and module URLs resolve.

```html
<link rel="stylesheet" href="./vendor/design-system/foundations/base.css" />
<link
  rel="stylesheet"
  href="./vendor/design-system/components/plate-studio.css"
/>
<script
  type="module"
  src="./vendor/design-system/components/plate-studio.js"
></script>
<sh-plate-studio></sh-plate-studio>
```

The install check verifies relative assets and compares every installed file
with the manual's ZIP. Run it via `nix build .#checks.x86_64-linux.design-system`
on x86-64 Linux, substituting your own system elsewhere.

## Work on the manual

From `packages/design-system`, generate the download and serve the sources:

```sh
python3 build-kit.py
python3 -m http.server 8000 --bind 127.0.0.1
```

Visit <http://127.0.0.1:8000/>. The manual and its embedded specimens need
the same origin. Opening a `file://` URL directly can block the frame adapter.
No build step or external font service is needed.

## Type & colour workshop

Plotter + Coral is the default. Try `?study=toolroom`, `?study=plotter&finish=dark`, `?study=field` or
`?study=baseline`. Each preset sets the type roles, scale and material.
**Fine tuning** lets you change them independently. Choose **Data only**
to reserve monospace for figures, dates and identifiers. The technical
comparison always shows the actual monospace candidates.

1. Open **Compare faces**, pick Headings, Prose, Interface or Mono, and select
   a sample to apply its face. Adjust title weight, reading size and leading.
2. Compare the same selection on Homepage, Article and Tracker. Switch finish
   and use **Show unmodified prototype** to bypass the study in the preview.
3. **Copy study link** preserves the settings. **Reset to Plotter** restores
   Plotter + Coral. **Undo** recovers your last custom mix after a preset
   change or reset, until you reload.
   **Export CSS** saves an optional override; load it after `foundations/base.css`.
   Keep `foundations/fonts/` beside `foundations/typography.css`.
   Set `data-finish="dark"` on the consuming page's root for the dark colours.

## Geometry study

Open `?icon=print&optical=16&gap=8#geometry` to compare the original and
industrial families. Selecting a key in either set updates both drawings.
The URL stores the icon, optical size and key gap. Serve the sprites from
the same origin, e.g. `<svg width="24" height="24" aria-hidden="true"><use href="foundations/industrial.svg#measure-24"/></svg>`.
Industrial is the approved family. Match the symbol suffix to the rendered
size (`16`, `24` or `32`).
Give the containing button an accessible name. The geometry tokens are experimental.

## Controls study

Open `#controls` to compare **Flat** and **Raised** controls independently
of **Flush** and **Inset** displays. For example, try `?relief=flat&bed=inset#controls`.
Change the tooth count, rotation, part name and guides, then export a
120 × 60 mm SVG. The drawing is illustrative, not a manufacturing profile.
Reset restores the label settings and preserves the selected relief.

Load `foundations/base.css` to include the control recipes and their tokens.
Use `.sh-button` (optionally `.sh-primary`), `.sh-text` and `.sh-range`
on native elements. See `index.html` for the `.sh-segments` radio fieldset
and `.sh-switch` checkbox markup. Set `data-relief="flat"` on a parent
for the flat treatment. Add `.sh-inset` directly to a preview or `<output>`
to recess it. The label maker in `controls.js` is demo code.

## Graphics study

Open `?subject=terrain&method=dots&phase=0#graphics`. Construction lines
are on by default. Use `guides=off` for a print without them.
Compare `gears`, `terrain` and `wave` with `line`, `dots` or `solid`.
The slider sets the driver angle or phase in degrees. The URL records
the settings, and Export SVG saves an 800 × 450 vector print with the
current finish and highlight resolved into colours. In dot mode, compare
`light=left` or `light=right` with the original uniform screen (`light=flat`).

`foundations/graphics.js` exports `drawPlate(subject, method, phase, guides, options)`.
Pass `{light:'right', dark:true}` for a light-ink halftone on dark stock.
Keep `foundations/halftone.js` beside the renderer. It samples the lit
geometry and groups dots of the same diameter into SVG paths.
The function returns the contents of an SVG with `viewBox="0 0 800 450"`.
Supply `--paper`, `--ink` and `--sun` from the colour foundation. Use one
inline plate per document or embed exported SVGs as images to isolate IDs.

## Motion study

Open `?art=terrain&speed=0.25#motion` to inspect Orbit. Choose `gears` for
Index or `wave` for Tide. Pause, reverse, or scrub with the arrow keys.
Reduced motion replaces playback with Start / End and manual scrubbing.
The manual and `experiments/motion/` share the drawings in `foundations/motion/`.
Each study provides markup, duration in milliseconds and a `setup` function
that returns a renderer accepting a position from 0 to 1.
Load `foundations/motion.css` before `foundations/controls.css` to share
the timing tokens.

The 22 skill folders from [Emil Kowalski’s skills](https://github.com/emilkowalski/skills/tree/8660acef2380863cd8a6f40febd208e4f396d0d2/skills)
are installed under `.opencode/skills` alongside Impeccable and Make
Interfaces Feel Better. Each includes the upstream MIT licence.

## Layout study

Open `?composition=home#layout`, `?composition=article#layout` or
`?composition=app#layout`. Set `grid=on` to see the column guides and
`pageWidth=390` to test a narrow container on desktop. The preview caps
the requested width at the available space. The register uses temporary
sample data; reloading the page resets edits.

Home and Article default to Quiet engineering (`direction=quiet`); App
defaults to Instrument panel (`direction=panel`). `direction=manual` is
available for comparison. Each page remembers its own choice until reload.
Add `artwork=off` to evaluate typography and layout alone. The direction
styles live in `experiments/compositions.css`.

`foundations/layout.css` uses a `.sh-page` container with `.sh-index`,
`.sh-reading` or `.sh-register` inside. The 720 px breakpoint follows
the container, so the same rules apply inside a split pane.

## Navigation study

Start at `#navigation/site` for Projects, Writing and Résumé. Try
`#navigation/site/writing/mountain` for a field note or
`#navigation/app/sandman/active/01` for a task in a filtered project.
`?phone=on#navigation/app` limits the preview to 390 px. Switching
contexts recalls the last route in each until reload.

The fragment stores the navigation path so browser history and direct
links work on the static server. Task changes are temporary. `register-data.js`
provides the same starting rows for Layout and Navigation.
`reference.html#navigation/site` and `reference.html#navigation/app`
open the same examples without the surrounding manual. Edit `site-content.js`
to change the project index, article or résumé in both places.

## Proof workshop

See [the review](REVIEW.md) for the chapter-by-chapter rationale, accessibility
and viewport checks, and remaining physical-device tests.

Chapters 08–11 share one in-memory export run. Open `?trial=fault#feedback`
to see a rejected SVG and retry, or `?trial=step#feedback` to pause after
each file. The renderer checks the actual decoded image size before adding
the blob to the sheet. Open a proof to download it. Use the chapter links
within the same tab to keep files and settings; reload starts a fresh run.

- `#data` compares uncompressed SVG byte counts and exports CSV.
- `#forms` sets the filename prefix, 16:9 dimensions, methods and guides
  for the next run. Preferred only uses the approved three treatments.
- `#surfaces` provides file inspection, contextual help and clear confirmation.
- `#content` compares generic messages with actionable alternatives.
- `?studio=320#responsive` embeds the component in a narrow container.
- `#accessibility` measures five text pairs against the current palette
  and exposes keyboard focus and the system motion preference.

## Starter kit

Open `#implementation` for the snippet or `starter.html` for an independent
example. Run `python3 build-kit.py` after changing the foundations, component,
`DESIGN.md`, `KIT.md` or project skill. The resulting `design-system-kit.zip`
includes local fonts and licences. `KIT.md` becomes the kit's README.
The skill is at `.opencode/skills/design-system/SKILL.md`.

## Using the foundations

Open `#foundations` from the header. Choose colour, type, spacing, surfaces,
states, motion or layout. Filter by use or token name and select a name to
copy `var(--sh-…)`. For example, `?density=compact&finish=dark#foundations/spacing`
opens the dense spacing reference. `DESIGN.md` is the decision table,
`foundations/catalog.js` is the register, and CSS owns the actual values.

```css
@import url("foundations/base.css");

body {
  font: var(--sh-type-body);
  color: var(--sh-text-primary);
  background: var(--sh-surface-page);
}
.tools {
  display: flex;
  gap: var(--sh-space-control);
  flex-wrap: wrap;
}
```

Run `python3 build-kit.py` then `python3 tests/foundations.py` with
`agent-browser` on PATH. The test serves both the working manual and a
freshly extracted archive on loopback.

`DESIGN.md` records the design direction. `experiments/` holds the original
standalone studies. `specimen.css` adapts the live preview without modifying
those sources. The mock tracker keeps edits in memory only.

## Fonts

Latin WOFF2 subsets from Fontsource, with family-specific licences under
`foundations/fonts/`. Versions: `@fontsource-variable/newsreader`,
`geist`, `geist-mono` and `ibm-plex-sans` 5.3.1; `source-serif-4` and
`fraunces` 5.3.2; `@fontsource/ibm-plex-mono` 5.3.2. Barlow Semi Condensed
uses `@fontsource/barlow-semi-condensed` 5.3.1. Archivo, Literata, Public Sans,
Spline Sans Mono, Martian Mono and Inconsolata use `@fontsource-variable`
5.3.1. Georgia, Arial and
Courier New are local comparison faces and depend on system availability.
