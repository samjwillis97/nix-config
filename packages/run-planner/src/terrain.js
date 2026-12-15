import { screen } from "../vendor/design-system/foundations/halftone.js";

const WIDTH = 520;
const HEIGHT = 204;
const SUN = { x: 439, y: 49, radius: 30 };
const TRAIL = "M80 212C138 179 259 202 249 176S175 152 239 140S337 142 350 110";
const { cos, sin, exp } = Math;

// A broken skyline, with crags at three different scales.
function skyline(x) {
  const u = x + 5 * sin(x / 37);
  const peak = (centre, spread) => exp(-(((u - centre) / spread) ** 2));
  const ridge = 98 * peak(348, 57) + 55 * peak(501, 48) + 40 * peak(251, 54);
  const rock = 9 * cos(u / 12) + 4 * sin(u / 6) + 3 * cos(u / 3.3);
  return 132 - ridge - rock;
}

// Return shadow coverage at one pin, or leave the sky unprinted.
function shade(x, y) {
  // Two overlapping folds bring the trail down into the foreground.
  const valley = y - (171 + 16 * cos(x / 63) - 0.0007 * (x - 235) ** 2);
  if (valley > 0) {
    return 0.45 + 0.34 * sin(x / 65 + valley / 33) + 0.15 * cos(x / 23 - valley / 35);
  }
  const pass = y - (132 + 24 * cos(x / 84) + 10 * sin(x / 37));
  if (pass > 0) {
    return 0.43 + 0.35 * cos(x / 53 + pass / 22) + 0.13 * sin(x / 16 + pass / 18);
  }
  const depth = y - skyline(x);
  if (depth < 0) {
    return null;
  }
  // Follow the ridges downhill, lighting the faces turned towards the sun.
  const u = x + depth * 0.34 + 4 * sin(y / 19 + x / 23);
  const facing = Math.tanh((skyline(u + 1) - skyline(u - 1)) / 3);
  return 0.44 - 0.38 * facing + 0.12 * sin(y / 12 + x / 86);
}

export function drawTerrain(dark) {
  const { x, y, radius } = SUN;
  return `<g fill="none" stroke="currentColor" opacity=".55" stroke-dasharray="7 5 1 5">
    <path d="M290 ${y}H${WIDTH}M${x} 0V130"/>
    <circle cx="${x}" cy="${y}" r="${radius + 12}"/>
  </g>
  <circle cx="${x}" cy="${y}" r="${radius}" fill="var(--sh-illustration)"/>
  ${screen(WIDTH, HEIGHT, shade, dark)}
  <path d="${TRAIL}" fill="none" stroke="var(--sh-surface-page)" stroke-width="9"/>
  <path d="${TRAIL}" fill="none" stroke="var(--sh-illustration)" stroke-width="5"/>
  <circle cx="350" cy="110" r="7" fill="var(--sh-surface-page)" stroke="var(--sh-illustration)" stroke-width="4"/>`;
}
