import { screen } from "./design-system/halftone.js";

const plate = document.querySelector(".sh-intro svg");
const scheme = matchMedia("(prefers-color-scheme: dark)");
const { width, height } = plate.viewBox.baseVal;
const horizon = 346;

// Each bank is a spherical cap: centre, radius and distance towards the viewer.
const banks = [
  [165, 322, 85, 0],
  [265, 264, 109, 8],
  [415, 236, 148, 0],
  [560, 276, 100, 6],
  [651, 332, 67, 0],
  [378, 327, 104, 94],
  [497, 335, 77, 84],
  [241, 355, 68, 80],
  [310, 195, 66, 50],
  [482, 190, 85, 45],
  [561, 295, 69, 71],
  [317, 307, 56, 112],
  [439, 335, 50, 135],
  [207, 293, 47, 58],
];

// Shade the nearest visible point with light from the upper right.
function cloud(x, y) {
  if (y > horizon) {
    return null;
  }
  let front = -Infinity;
  let shade = null;
  for (const [cx, cy, radius, offset] of banks) {
    const dx = x - cx;
    const dy = y - cy;
    const depth = radius ** 2 - dx ** 2 - dy ** 2;
    if (depth < 0) {
      continue;
    }
    const z = Math.sqrt(depth);
    // Soften the joins between neighbouring lobes without blurring the dots.
    const blend = Math.max(0, Math.min(1, 0.5 + (z + offset - front) / 60));
    front = Math.max(front, z + offset);
    const light = (0.52 * dx - 0.76 * dy + 0.39 * z) / radius;
    const tone = 0.86 - 0.79 * Math.max(0, light) + 0.12 * (y / horizon) ** 4;
    shade = shade === null ? tone : shade + blend * (tone - shade);
  }
  return shade;
}

function print() {
  const dark = scheme.matches;
  document.documentElement.dataset.finish = dark ? "dark" : "light";
  plate.innerHTML = `
    <g fill="none" stroke="var(--ink)" stroke-width="1.5" opacity=".55" stroke-dasharray="10 6 2 6">
      <path d="M415 32V410M80 231V390M718 231V390M40 88H750"/>
      <path d="M114 346A301 301 0 0 1 716 346"/>
    </g>
    <circle cx="596" cy="138" r="87" fill="var(--sh-illustration)"/>
    <clipPath id="sky"><rect width="${width}" height="${horizon}"/></clipPath>
    <g clip-path="url(#sky)" fill="var(--sh-surface-page)">
      ${banks.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}"/>`).join("")}
    </g>
    <g fill="none" stroke="var(--ink)" stroke-width="2">
      <path d="M24 346H776M100 368H283M335 368H630M249 390H440"/>
      <path d="M65 88H95M80 73V103M703 88H733M718 73V103"/>
    </g>
    ${screen(width, height, cloud, dark)}`;
  plate.removeAttribute("hidden");
}

scheme.addEventListener("change", print);
print();
