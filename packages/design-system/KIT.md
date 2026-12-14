# Design System starter kit

Serve this directory over HTTP. For example:

```sh
python3 -m http.server 8000 --bind 127.0.0.1
```

Open `http://localhost:8000/starter.html`. The example uses ES modules,
local fonts and native controls. No package manager or third-party requests.
The full-page reference site is at `reference.html#navigation/site`.
Try `reference.html#navigation/app` for the sample workbench. Change the
copy in `site-content.js` and the in-memory task examples in `register-data.js`.

## Embed a drawing instrument

Keep `foundations/` and `components/` together. In your HTML:

```html
<link rel="stylesheet" href="foundations/base.css" />
<link rel="stylesheet" href="components/plate-studio.css" />
<script type="module" src="components/plate-studio.js"></script>
<sh-plate-studio></sh-plate-studio>
```

Set `data-finish="dark"` on `<html>` to switch finishes. Set
`data-relief="flat"` on a parent for flat keys. Each instance owns its
drawing choice and construction lines. The SVG export includes the active
colours. Put the component outside another form to keep the controls separate.

## Build a consistent screen

Start with `foundations/base.css`. Read the foundation contract in `DESIGN.md`.
`foundations/catalog.js` exports `topics`: each entry is `[suffix, use, example?]`.
Prefix a suffix with `--sh-`. Examples are text samples for type and contrast
partners for colour and state. Get current values with `getComputedStyle`
on the themed element. Do not hard-code the values in a second theme.

```css
.settings {
  container-type: inline-size;
  background: var(--sh-surface-page);
  color: var(--sh-text-primary);
  font: var(--sh-type-body);
}
.settings fieldset {
  display: grid;
  gap: var(--sh-space-control);
  margin-block: var(--sh-space-group);
  padding: 0;
  border: 0;
}
```

```html
<form class="settings">
  <h1 class="sh-title">Export settings</h1>
  <fieldset>
    <legend class="sh-heading">Drawing</legend>
    <label class="sh-switch">
      <input type="checkbox" name="guides" role="switch" checked />
      <span>Construction lines</span>
    </label>
  </fieldset>
  <button class="sh-button sh-primary" type="submit">Apply settings</button>
</form>
```

Connect submit to your app. Try `data-density="compact"` on a register
and `data-finish="dark"` on the root. Density, finish and relief are
independent. For a custom theme, place `.sh-theme` on the element where
you change the underlying inks or font families.

## Build your own

- `DESIGN.md` records the design choices. The manual and comparison studies
  referenced there live in the original repository.
- `foundations/base.css` imports the minimal CSS stack. Optional files:
  `layout.css`, `navigation.css`, `compositions.css`, `instruments.css`.
  Use `.sh-page` around a layout and `data-direction="quiet"` or `"panel"`.
- The Industrial sprite contains dedicated drawings. For example:
  `<svg width="16" height="16" aria-hidden="true"><use href="foundations/industrial.svg#export-16"/></svg>`.
  Label the enclosing button.
- `drawPlate('terrain','dots',0,true,{light:'right',dark:false})` returns
  trusted SVG markup for an 800 × 450 viewBox. The arguments are subject,
  method, degrees, construction guides and lighting options. Supply
  `--ink`, `--paper`, `--sun`. Use separate SVG documents when embedding
  multiple flat screens or terrain line drawings that contain IDs.
- `foundations/motion/` exports the Index, Tide and Orbit examples.
  Insert a study's `markup`, then call `setup(element,{dark,guides})`.
  Pass the returned function progress in [0,1]. Respect reduced motion.
- `.opencode/skills/design-system/SKILL.md` contains the agent guidance.
  Copy the hidden folder as well as `DESIGN.md` into the project.
- Fonts are Latin WOFF2 subsets from Fontsource. Keep the matching
  licence files in `foundations/fonts/` when redistributing them.
