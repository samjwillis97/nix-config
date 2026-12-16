import { screen } from "./design-system/halftone.js";

const drawing = document.querySelector("#keycap");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const centre = 240;
const height = 500;
const ink = "var(--ink)";
const paper = "var(--sh-surface-page)";
const coral = "var(--sh-illustration)";

// Sample the print in page coordinates so the dot pitch stays constant
// across the sloped skirt, flat key surface and switch housing.
function relief(x, y) {
  const dx = x - centre;
  const side = Math.abs(dx);
  const bevel = Math.tanh(dx / 10);
  const face = 166 - side / 2;
  if (y < face) {
    const dish = Math.hypot(dx / 150, (y - 94) / 70);
    return 0.09 + 0.14 * dish ** 3 - dx / 1200;
  }
  if (y < 265) {
    const depth = (y - face) / 90;
    return 0.48 + 0.26 * bevel + 0.16 * depth - 0.14 * Math.exp(-side / 15);
  }
  if (y < 399 - side / 2) {
    return 0.18 + 0.58 * Math.exp(-Math.hypot(dx, y - 331) / 55);
  }
  return 0.56 + 0.26 * bevel;
}

// The cap lifts off the stem along the vertical construction axis.
const cap =
  "M96 95 Q98 88 110 82 L226 24 Q240 17 254 24 L370 82 Q382 88 384 95 L414 157 Q418 168 404 175 L255 250 Q240 257 225 250 L76 175 Q62 168 66 157Z";
const socket = "M110 333 L240 268 L370 333 V378 L240 443 L110 378Z";

function print() {
  const dark = scheme.matches;
  document.documentElement.dataset.finish = dark ? "dark" : "light";
  drawing.innerHTML = `
    <defs>
      <path id="cap" d="${cap}"/>
      <path id="socket" d="${socket}"/>
      <clipPath id="surfaces"><use href="#cap"/><use href="#socket"/></clipPath>
    </defs>
    <g fill="none" stroke="${ink}" stroke-width="1.2" opacity=".55" stroke-dasharray="9 5 2 5">
      <path d="M240 0V500M16 221L464 445M16 445L464 221M16 206L442 -7M38 -7L464 206"/>
      <path d="M66 157V400M414 157V400"/>
      <ellipse cx="240" cy="333" rx="204" ry="102"/>
    </g>
    <g stroke="${ink}" fill="${paper}" stroke-linejoin="round" stroke-width="2">
      <path d="M178 397v46l10 5v-46M302 397v46l-10 5v-46M225 421v43q15 14 30 0v-43" fill="${ink}"/>
      <use href="#socket"/><use href="#cap"/>
      <g clip-path="url(#surfaces)">${screen(centre * 2, height, relief, dark)}</g>
      <path fill="none" d="M96 95Q97 100 110 106L226 164Q240 171 254 164L370 106Q383 100 384 95M110 333L240 398L370 333M240 398V443"/>
      <path d="M141 333L240 284L339 333L240 382Z"/>
      <path fill="${ink}" d="M169 333L240 298L311 333L240 368Z"/>
      <g fill="${coral}">
        <path d="M186 289v40l18 9 18-9v18l18 9 18-9v-18l18 9 18-9v-40Z"/>
        <path d="M186 289l18-9 18 9 0-18 18-9 18 9v18l18-9 18 9-18 9 18 9-18 9-18-9v18l-18 9-18-9v-18l-18 9-18-9 18-9Z"/>
        <path d="M204 316v22M222 307v22M240 334v22M258 307v22M276 316v22"/>
      </g>
    </g>
    <text x="0" y="0" text-anchor="middle" transform="matrix(1 .5 -.78 .54 230 110)"
      fill="${dark ? paper : ink}" font-family="var(--sh-display)" font-weight="750" font-size="54">Esc</text>`;
}

scheme.addEventListener("change", print);
print();
