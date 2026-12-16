import { screen } from "./design-system/halftone.js";

const drawing = document.querySelector("#keycap");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const { width, height } = drawing.viewBox.baseVal;
const centre = width / 2;
const ink = "var(--ink)";
const paper = "var(--sh-surface-page)";
const coral = "var(--sh-illustration)";
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const restingLight = { x: -1, y: 0 };
const frameInterval = 1000 / 30;
let light = restingLight;

// Orthographic projection at 45°: each horizontal millimetre moves
// (±10, 4) on the page. The vertical scale follows from the same tilt.
const rise = 4;
const run = 10;
const vertical = Math.sqrt(2 * (run ** 2 - rise ** 2));
const capHeight = 13;
const skirt = 241;
const crown = skirt - capHeight * vertical;
const deck = 392;
const flange = 446;
const separation = 44;

// The 13 mm crown flares to an 18 mm skirt. Bow the front edge of
// the legend surface to show the shallow cylindrical scoop.
const cap = `M110 ${crown} q2 -7 16 -13 l100 -40 q14 -5 28 0 l100 40 q14 6 16 13
  L420 233 Q423 242 408 246 L254 308 Q240 313 226 308 L72 246 Q57 242 60 233Z`;
const rim = `M110 ${crown} q2 7 16 13 q54 31 100 40 q14 3 28 0 l100 -40 q14 -6 16 -13`;

// Trace the moulded shell, including the plate lip and lower housing.
const housing = `M145 392 L240 354 L335 392 L382 426 L389 440
  L398 444 V455 L380 462 L373 511 L240 564 L107 511 L100 462
  L82 455 V444 L91 440 L98 426Z`;

// Keep a single screen across the mouldings. The rounded corner catches
// a narrow highlight between the lit face and the shaded return.
function relief(x, y) {
  const dx = x - centre;
  const side = Math.abs(dx);
  const slope = (side * rise) / run;

  // Skip dots outside the two mouldings before sampling the curved faces.
  if (
    side > 182 ||
    y < 14 + slope ||
    (y > skirt + 74 - slope && y < deck + separation - 40 + slope) ||
    y > 566 + separation - slope
  ) {
    return null;
  }
  const bevel = Math.tanh(dx / 10);
  const edge = crown + 54 - slope;
  if (y < edge) {
    const dish = Math.hypot(dx / 130, (y - crown) / 54);
    return 0.08 + 0.18 * dish ** 3 + (light.x * dx) / 950 + 0.1 * light.y;
  }
  if (y < skirt + 72) {
    const depth = (y - edge) / (skirt + 72 - slope - edge);
    return (
      0.46 -
      0.24 * light.x * bevel +
      0.22 * depth ** 2 -
      0.25 * Math.exp(-side / 12) -
      0.2 * light.y * (depth - 0.3)
    );
  }
  y -= separation;
  if (y < deck + 38 - slope) {
    return (
      0.38 + 0.45 * Math.exp(-Math.hypot(dx, y - deck) / 45) + 0.1 * light.y
    );
  }
  if (y < flange + 63 - slope) {
    return (
      0.56 - 0.21 * light.x * bevel + (y + slope - deck) / 600 - 0.08 * light.y
    );
  }
  return 0.6 - 0.13 * light.x * bevel - 0.12 * light.y;
}

// Extrude the MX cross in millimetres. Only faces pointing towards
// the viewer are visible; alternate the two inks at each inside corner.
function stem(shadow) {
  const arm = 2.05;
  const neck = 0.63;
  const base = deck - vertical;
  const lift = 3.8 * vertical;
  const cross = [
    [-neck, -arm],
    [neck, -arm],
    [neck, -neck],
    [arm, -neck],
    [arm, neck],
    [neck, neck],
    [neck, arm],
    [-neck, arm],
    [-neck, neck],
    [-arm, neck],
    [-arm, -neck],
    [-neck, -neck],
  ];
  const points = cross.map(([x, y]) => [
    centre + run * (x - y),
    base + rise * (x + y),
  ]);
  const walls = points.map(([x, y], i) => {
    const [end, bottom] = points[(i + 1) % points.length];
    if (end >= x) {
      return "";
    }
    const face = `M${x} ${y}L${end} ${bottom}v${-lift}L${x} ${y - lift}Z`;
    return `<path d="${face}"/><path d="${face}" fill="${shadow}" opacity="var(--${bottom > y ? "right" : "left"})"/>`;
  });
  return `${walls.join("")}<polygon points="${points.join(" ")}" transform="translate(0 ${-lift})"/>`;
}

function print() {
  const dark = scheme.matches;
  const shadow = dark ? paper : ink;
  const highlight = dark ? ink : paper;
  document.documentElement.dataset.finish = dark ? "dark" : "light";
  drawing.innerHTML = `
    <defs>
      <path id="cap" d="${cap}"/>
      <path id="housing" d="${housing}"/>
      <clipPath id="surfaces"><use href="#cap"/><use href="#housing" y="${separation}"/></clipPath>
      <g id="rib">
        <path d="M145 392L98 426L127 438L163 399Z" fill="${shadow}"/>
        <path d="M98 426L116 433L145 392L109 418Z"/>
        <path d="M126 473L134 523L145 527L139 478Z"/>
        <path d="M215 509L217 555L227 559L225 512Z"/>
      </g>
    </defs>
    <g fill="none" stroke="${ink}" stroke-width="1.2" opacity=".55" stroke-dasharray="9 5 2 5">
      <path d="M240 0V640M10 149L380 1M100 1L470 149"/>
      <path d="M60 233V490M420 233V490M10 221L470 405M10 405L470 221"/>
      <g transform="translate(0 ${separation})">
        <path d="M10 354L470 538M10 538L470 354"/>
        <ellipse cx="240" cy="446" rx="204" ry="81.6"/>
      </g>
    </g>
    <g stroke="${ink}" fill="${paper}" stroke-linejoin="round" stroke-width="2">
      <g transform="translate(0 ${separation})">
        <path d="M151 507v39l7 9 6-3v-39M316 513v39l6 3 7-9v-39"/>
        <path d="M223 542v31q17 13 34 0v-31" fill="${shadow}"/>
        <use href="#housing"/>
      </g>
      <use href="#cap"/>
      <g id="dots" clip-path="url(#surfaces)"></g>
      <path fill="none" d="${rim}"/>
    </g>
    <g transform="translate(0 ${separation})" stroke="${ink}" fill="${paper}" stroke-linejoin="round" stroke-width="2">
      <path fill="none" stroke="${highlight}" d="M99 427L240 483L381 427M240 430V483M240 518V561"/>
      <use href="#rib"/><use href="#rib" transform="translate(480 0) scale(-1 1)"/>
      <path fill="${shadow}" d="M168 401L150 445L181 458L185 451L206 460L203 467L226 476L219 422Z"/>
      <path d="M168 401L174 438L213 454L219 422Z" fill="${highlight}" opacity=".32"/>
      <path d="M287 499V538L341 516V477Z" fill="${shadow}"/>
      <path d="M296 495V524L332 510V481Z"/>
      <path d="M82 444L240 507L398 444V455L240 518L82 455Z" fill="${shadow}"/>
      <path d="M144 477L154 510L165 515L169 502L191 511L195 527L206 531L210 503Z"/>
      <path d="M145 392L240 430L335 392M91 440L240 500L389 440" fill="none"/>
      <path d="M164 392L240 362L316 392L240 422Z" fill="${shadow}"/>
      <g fill="${coral}" stroke="${shadow}" stroke-width="1.6">
        <path d="M176 393L185 379H295L304 393L240 419Z"/>
        <path d="M185 379L240 357L295 379L240 401Z"/>
        ${stem(shadow)}
      </g>
    </g>
    <text text-anchor="middle" transform="matrix(1 .4 -1 .4 225 ${crown + 10})"
      fill="${shadow}" font-family="var(--sh-display)" font-weight="750" font-size="52">Esc</text>`;
  shade();
}

// Reprint the dot field only. Keep the outlines and type registered.
function shade() {
  drawing.style.setProperty("--left", 0.23 + 0.15 * light.x);
  drawing.style.setProperty("--right", 0.23 - 0.15 * light.x);
  drawing.querySelector("#dots").innerHTML = screen(
    width,
    height,
    relief,
    scheme.matches,
  );
}

// Coalesce pointer events and stop drawing as soon as the pointer stops.
const landing = document.querySelector("#landing");
let frame;
let lastPrint = 0;
function update(time) {
  if (time - lastPrint < frameInterval) {
    frame = requestAnimationFrame(update);
    return;
  }
  frame = null;
  if (!landing.hidden) {
    lastPrint = time;
    shade();
  }
}

function aim(direction) {
  if (direction.x === light.x && direction.y === light.y) {
    return;
  }
  light = direction;
  frame ??= requestAnimationFrame(update);
}

function reset() {
  aim(restingLight);
}

landing.addEventListener("pointermove", (event) => {
  if (event.pointerType === "touch" || reducedMotion.matches) {
    return;
  }
  const box = drawing.getBoundingClientRect();
  const limit = (value) => Math.max(-1, Math.min(1, value));
  aim({
    x: limit(((event.clientX - box.left) / box.width) * 2 - 1),
    y: limit(((event.clientY - box.top) / box.height) * 2 - 1),
  });
});
landing.addEventListener("pointerleave", reset);
window.addEventListener("blur", reset);
reducedMotion.addEventListener("change", reset);
scheme.addEventListener("change", print);
print();
