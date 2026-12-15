# Design System

A framework-independent design system for websites and applications.

## Use from Nix

Build with `nix build .#design-system`. The output contains `foundations/`,
`components/`, `package.json`, `DESIGN.md` and
`.opencode/skills/design-system/SKILL.md`. The build compiles the TypeScript
sources in place with `tsc --declaration --module NodeNext`, so both
directories ship ESM `.js` modules with matching `.d.ts` declarations, and
`package.json` sets `"type": "module"`.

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
  cp -R ${designSystem}/{foundations,components,package.json} \
    "$out/vendor/design-system/"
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

Set `data-finish="dark"` on the root for dark mode. For control styles alone,
load just `foundations/base.css`.

## Use modules from TypeScript

Vendor `foundations/`, `components/` and `package.json` side by side. The
modules were compiled with NodeNext, so imports are relative and carry `.js`
extensions even though the declarations are `.d.ts`; `plate-studio.js` itself
imports `../foundations/graphics.js`.

```ts
import { drawPlate } from "./vendor/design-system/foundations/graphics.js";
import { screen } from "./vendor/design-system/foundations/halftone.js";
```

`screen` shades a custom subject from a sampler. The sampler returns coverage
from 0 (bare stock) to 1 (full ink), or `null` to omit the pin; pass `dark`
to invert coverage so prints read as highlights on dark stock. `screen` draws
no construction guides, so add your own in the same 800 × 450 viewBox.
`drawPlate` covers the fixed gears, terrain and wave subjects and draws
their guides when asked.

```ts
// Ink and paper come from the kit's palette variables.
const palette =
  "--paper:var(--sh-paper);--ink:var(--sh-ink);--sun:var(--sh-sun)";

const ridge = (x: number, y: number): number | null => {
  const edge = 1 - Math.abs(y - 225) / 225;
  return x / 800 < edge ? 0.2 + 0.7 * (1 - x / 800) : null;
};

const guides = `<path d="M22 225H778M400 24V426" fill="none"
  stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="12 6 2 6"/>`;

const custom = `<svg viewBox="0 0 800 450" style="${palette}">
  <rect width="800" height="450" fill="var(--paper)"/>
  ${screen(800, 450, ridge, false)}
  ${guides}
</svg>`;

const plate = `<svg viewBox="0 0 800 450" style="${palette}">
  ${drawPlate("gears", "dots", 0, true, { light: "left" })}
</svg>`;
```

See [DESIGN.md](DESIGN.md) for usage rules.
