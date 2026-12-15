import {
  screen,
  machinedSurface,
  mountainSurface,
  ribbonSurface,
} from "./halftone.js";
import type { RibbonColumn, Wheel } from "./halftone.js";

export type Method = "dots" | "solid" | "line";
export type Light = "left" | "right" | "flat";
export type DrawPlateOptions = { light?: Light; dark?: boolean };

type Lighting = { side: -1 | 1; dark: boolean };

// Vector plates share an 800 × 450 print area. Supply ink through CSS variables.
const turn = Math.PI * 2;
const width = 800;
const height = 450;
const paper = "var(--paper)";
const ink = "var(--ink)";
const accent = "var(--sun)";
const point = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;
const polar = (radius: number, angle: number) =>
  point(radius * Math.cos(angle), radius * Math.sin(angle));
const sequence = (count: number, draw: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => draw(index)).join("");

// Vary the pin diameter rather than introducing intermediate pigment colours.
const screens = [1.05, 1.65, 2.2, 2.75];
function screenDefinitions(): string {
  return screens
    .map(
      (radius, index) => `
    <pattern id="sh-screen-${index}" width="6" height="6" patternUnits="userSpaceOnUse">
      <rect width="6" height="6" fill="${paper}"/>
      <circle cx="3" cy="3" r="${radius}" fill="${ink}"/>
    </pattern>`,
    )
    .join("");
}

function face(method: Method, tone: number): string {
  if (method === "dots") {
    return `url(#sh-screen-${tone})`;
  }
  return method === "solid" ? ink : paper;
}

// The two involute profiles share a pitch spacing and a 20° pressure angle.
const moduleSize = 14;
const driver = 24;
const follower = 16;
const pitch = (count: number) => (count * moduleSize) / 2;
const separation = pitch(driver) + pitch(follower);
function profile(count: number): string {
  const pressure = turn / 18;
  const base = pitch(count) * Math.cos(pressure);
  const root = pitch(count) - 1.25 * moduleSize;
  const tip = pitch(count) + moduleSize;
  const involute = (angle: number) => Math.tan(angle) - angle;
  const flank = (radius: number) =>
    turn / (4 * count) +
    involute(pressure) -
    involute(Math.acos(Math.min(1, base / radius)));
  const radii = [root, base, pitch(count), tip];
  return (
    "M" +
    sequence(count, (index) => {
      const centre = (turn * index) / count;
      const side = (radius: number, sign: number) =>
        polar(radius, centre + sign * flank(radius));
      const left = radii.map((radius) => side(radius, -1));
      const right = [...radii].reverse().map((radius) => side(radius, 1));
      return [...left, ...right].join(" ") + " ";
    }) +
    "Z"
  );
}
const profiles = new Map(
  [driver, follower].map((count) => [count, profile(count)]),
);

function wheel(
  count: number,
  angle: number,
  method: Method,
  guides: boolean,
): string {
  const radius = pitch(count);
  const holes = count / 4;
  const ring = radius * 0.34;
  const edge = method === "solid" ? paper : ink;
  const cutouts = sequence(
    holes,
    (i) => `<circle transform="rotate(${(360 * i) / holes})"
    cx="${radius * 0.59}" cy="0" r="${radius * 0.17}" fill="${paper}" stroke="${ink}" stroke-width="2"/>`,
  );
  return `<g transform="rotate(${angle})">
    <path d="${profiles.get(count)}" stroke="${ink}" stroke-width="2.5" fill="${face(method, 2)}"/>
    <circle r="${radius - 27}" stroke="${edge}" stroke-width="2" fill="none"/>
    ${cutouts}
    <circle r="${ring}" fill="${count === driver ? accent : ink}" stroke="${edge}" stroke-width="${count === driver ? 0 : 2}"/>
    <circle r="${ring * 0.56}" fill="${paper}"/>
    <path d="M0 ${-ring * 0.72}V${-ring}" stroke="${paper}" stroke-width="5"/>
    ${guides ? `<circle r="${radius}" fill="none" stroke="${edge}" stroke-dasharray="7 6" stroke-width="1.5"/>` : ""}
  </g>`;
}

function gears(
  method: Method,
  phase: number,
  guides: boolean,
  lighting: Lighting | null,
): string {
  const centreX = 286;
  const centreY = height / 2;
  const drivenAngle = 180 / follower - (phase * driver) / follower;
  let print = "";
  let pair;
  if (lighting) {
    const wheels: [Wheel, Wheel] = [
      {
        x: centreX,
        y: centreY,
        radius: pitch(driver),
        teeth: driver,
        angle: phase,
      },
      {
        x: centreX + separation,
        y: centreY,
        radius: pitch(follower),
        teeth: follower,
        angle: drivenAngle,
      },
    ];
    print = screen(
      width,
      height,
      machinedSurface(wheels, moduleSize, lighting.side, lighting.dark),
      lighting.dark,
    );
    const hub = pitch(driver) * 0.34;
    pair = `<g transform="rotate(${phase})">
      <circle r="${hub * 0.78}" fill="none" stroke="${accent}" stroke-width="${hub * 0.44}"/>
      <path d="M0 ${-hub * 0.72}V${-hub}" stroke="${paper}" stroke-width="5"/>
    </g>`;
    if (guides) {
      pair += `<g fill="none" stroke="${ink}" stroke-width="1.25" stroke-dasharray="7 6">
        <circle r="${pitch(driver)}"/><circle cx="${separation}" r="${pitch(follower)}"/></g>`;
    }
  } else {
    pair = `${wheel(driver, phase, method, guides)}
      <g transform="translate(${separation} 0)">${wheel(follower, drivenAngle, method, guides)}</g>`;
  }
  return `${print}<g transform="translate(${centreX} ${centreY})">${pair}
    ${
      guides
        ? `<g fill="none" stroke="${ink}" stroke-width="1.5">
      <path d="M-240 0H460M0-208V208M280-156V156" stroke-dasharray="14 5 2 5"/>
      <path d="M-122-122l-50-50h-72M363 83l60 60h52"/>
    </g>
    <g font-family="Inconsolata,monospace" font-size="24" fill="${ink}">
      <text x="-244" y="-184">24 T</text><text x="425" y="172">16 T</text>
    </g>`
        : ""
    }
  </g>`;
}

// Stack ridges back to front. Each closed silhouette masks the marks behind it.
function terrain(
  method: Method,
  phase: number,
  guides: boolean,
  lighting: Lighting | null,
): string {
  const angle = (turn * phase) / 360;
  const sunX = lighting
    ? width / 2 + lighting.side * 185
    : 560 + 115 * Math.sin(angle);
  const sunY = lighting ? 88 : 130 - 40 * Math.cos(angle);
  const axes = guides
    ? `<path d="M0 ${sunY}H800M${sunX} 0V450" fill="none" stroke="${ink}" stroke-width="1.5" stroke-dasharray="12 6 2 6"/>`
    : "";
  const sun = `<circle cx="${sunX}" cy="${sunY}" r="62" fill="${accent}"/>`;
  if (lighting) {
    const { sample, mask } = mountainSurface(
      width,
      height,
      angle,
      lighting.side,
      lighting.dark,
    );
    return `${sun}${mask}${screen(width, height, sample, lighting.dark)}${axes}`;
  }
  const ridgeCount = 4;
  const samples = 161;
  const ridges = sequence(ridgeCount, (layer) => {
    const offset = layer * 1.65 + angle;
    const ridge = sequence(samples, (i) => {
      const x = (i * width) / (samples - 1);
      const slope = (x / width) * turn;
      const elevation =
        190 +
        layer * 55 +
        42 * Math.sin(slope * 1.3 + offset) +
        24 * Math.cos(slope * 2.5 - offset) +
        9 * Math.sin(slope * 7 + layer) +
        4 * Math.cos(slope * 19 + offset) +
        2 * Math.sin(slope * 41);
      return point(x, elevation) + " ";
    });
    const fill = face(method, layer);
    const stroke = method === "solid" ? paper : ink;
    const contours =
      method === "line"
        ? sequence(
            9,
            (i) =>
              `<use href="#sh-ridge-${layer}" y="${(i + 1) * 7}" stroke-width="1.25"/>`,
          )
        : "";
    return `<path d="M${ridge}V${height}H0Z" fill="${fill}"/>
      <g fill="none" stroke="${stroke}" stroke-width="3">
        <path id="sh-ridge-${layer}" d="M${ridge}"/>${contours}
      </g>`;
  });
  return `${sun}${ridges}${axes}`;
}

type WaveColumn = RibbonColumn & { start: number };

// A phase-shifted family of sine curves folds into a printable ribbon.
function wave(
  method: Method,
  phase: number,
  guides: boolean,
  lighting: Lighting | null,
): string {
  const angle = (phase * turn) / 360;
  const samples = lighting ? width + 1 : 161;
  const baseline = height / 2;
  const sweep = 2.4;
  const columns: WaveColumn[] = Array.from({ length: samples }, (_, i) => {
    const t = i / (samples - 1);
    const x = 44 + t * (width - 88);
    const amplitude = 154 * Math.sin(Math.PI * t) + 24;
    const start = turn * 1.7 * t + angle;
    const y = (fraction: number) =>
      baseline + amplitude * Math.sin(start + fraction * sweep);
    return { x, y, start, top: 0, bottom: 0 };
  });
  const curve = (fraction: number) =>
    columns.map(({ x, y }) => point(x, y(fraction))).join(" ");
  const traces = 29;
  let band;
  if (method === "line") {
    band = sequence(
      traces,
      (i) =>
        `<path d="M${curve(i / (traces - 1))}" fill="none" stroke="${ink}" stroke-width="2"/>`,
    );
  } else {
    // Include the turning point inside each column where the ribbon folds back.
    const top: string[] = [];
    const bottom: string[] = [];
    for (const column of columns) {
      const { x, y, start } = column;
      const extrema = [y(0), y(1)];
      const peak = turn / 4 + Math.ceil((start - turn / 4) / Math.PI) * Math.PI;
      if (peak < start + sweep) {
        extrema.push(y((peak - start) / sweep));
      }
      column.top = Math.min(...extrema);
      column.bottom = Math.max(...extrema);
      top.push(point(x, column.top));
      bottom.push(point(x, column.bottom));
    }
    const silhouette = top.concat(bottom.reverse()).join(" ");
    band = `<path d="M${silhouette}Z" fill="${face(method, 3)}" stroke="${ink}" stroke-width="2"/>
      <path d="M${curve(0)}M${curve(1)}" fill="none" stroke="${paper}" stroke-width="3"/>`;
    if (lighting) {
      band =
        `<path d="M${silhouette}Z" fill="${paper}"/>` +
        screen(
          width,
          height,
          ribbonSurface(columns, lighting.side),
          lighting.dark,
        );
    }
  }
  return `${guides ? `<path d="M22 225H778M400 24V426" stroke="${ink}" stroke-width="1.5" stroke-dasharray="12 6 2 6"/>` : ""}
    ${band}<path d="M${curve(0.5)}" fill="none" stroke="${accent}" stroke-width="5"/>`;
}

const renderers = { gears, terrain, wave };
export type Subject = keyof typeof renderers;
export function drawPlate(
  subject: Subject,
  method: Method,
  phase: number,
  guides: boolean,
  { light = "right", dark = false }: DrawPlateOptions = {},
): string {
  const lighting: Lighting | null =
    method === "dots" && light !== "flat"
      ? { side: light === "left" ? -1 : 1, dark }
      : null;
  const definitions =
    method === "dots" && !lighting ? `<defs>${screenDefinitions()}</defs>` : "";
  return `${definitions}<rect width="${width}" height="${height}" fill="${paper}"/>
    ${renderers[subject](method, phase, guides, lighting)}`;
}
