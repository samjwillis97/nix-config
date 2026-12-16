// Each pin samples a lit surface. Group equal diameters into one SVG path
// so a print with thousands of marks still has a small DOM.
export type Sampler = (x: number, y: number) => number | null;

export interface Wheel {
  x: number;
  y: number;
  radius: number;
  teeth: number;
  angle: number;
}

export interface RibbonColumn {
  x: number;
  y: (fraction: number) => number;
  top: number;
  bottom: number;
}

export interface MountainSurface {
  sample: Sampler;
  mask: string;
}

const tau = Math.PI * 2;
const pitch = 3.5;
const rowHeight = (pitch * Math.sqrt(3)) / 2;
const pinDrift = pitch * 0.22;
const levels = 22;
const clamp = (value: number): number => Math.max(0, Math.min(1, value));
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const radians = (degrees: number): number => (degrees * tau) / 360;
const smooth = (t: number): number => t * t * (3 - 2 * t);

// A fixed grain keeps the same print repeatable between renders and exports.
function grain(x: number, y: number): number {
  let seed = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  seed = Math.imul(seed ^ (seed >>> 13), 1274126177);
  return ((seed ^ (seed >>> 16)) >>> 0) / 4294967296;
}

export function screen(
  width: number,
  height: number,
  sample: Sampler,
  dark: boolean,
): string {
  const paths = Array(levels + 1).fill("");
  for (let row = 0; row * rowHeight < height; row++) {
    const y = row * rowHeight;
    for (let col = 0; col * pitch < width; col++) {
      const x = (col + (row % 2) / 2) * pitch;
      const shade = sample(x, y);
      if (shade === null) {
        continue;
      }
      // Light ink on a dark stock prints highlights rather than shadows.
      const coverage = clamp(
        (dark ? 1 - shade : shade) + (grain(col, row) - 0.5) * 0.07,
      );
      const level = Math.round(Math.sqrt(coverage) * levels);
      if (level < 4) {
        continue;
      }
      // Break up interference bands at reduced print sizes. Anchor the
      // registration error to the paper, not the moving subject.
      const px = x + pinDrift * (grain(col + 97, row) - 0.5);
      const py = y + pinDrift * (grain(col, row + 53) - 0.5);
      paths[level] += `M${px.toFixed(1)} ${py.toFixed(1)}h0`;
    }
  }
  return (
    '<g fill="none" stroke="var(--ink)" stroke-linecap="round">' +
    paths
      .map((path, i) => {
        const diameter = (pitch * 1.12 * i) / levels;
        return path
          ? `<path stroke-width="${diameter.toFixed(2)}" d="${path}"/>`
          : "";
      })
      .join("") +
    "</g>"
  );
}

// Trace a tooth in polar coordinates, then subtract each bore from the face.
function wheelField(
  { x, y, radius, teeth, angle }: Wheel,
  moduleSize: number,
): (px: number, py: number) => number {
  const holes = teeth / 4;
  const step = tau / teeth;
  const orientation = radians(angle);
  const ports: [number, number][] = Array.from({ length: holes }, (_, i) => {
    const a = (i * tau) / holes + orientation;
    return [radius * 0.59 * Math.cos(a), radius * 0.59 * Math.sin(a)];
  });
  const bound = radius + moduleSize + 2;
  const hub = radius * 0.34;
  return (px: number, py: number): number => {
    const dx = px - x;
    const dy = py - y;
    if (Math.abs(dx) > bound || Math.abs(dy) > bound) {
      return 0;
    }
    const r = Math.sqrt(dx * dx + dy * dy);
    if (r > bound || r < hub * 0.56) {
      return 0;
    }
    if (r < hub) {
      return 26;
    }
    if (r > radius - moduleSize * 1.25) {
      const phase = (Math.atan2(dy, dx) - orientation) / step;
      const distance = Math.abs(phase - Math.round(phase));
      const tooth = clamp((0.365 - distance) / 0.24);
      if (r > radius + moduleSize * (2.25 * tooth - 1.25)) {
        return 0;
      }
    }
    if (r < radius * 0.8) {
      for (const [cx, cy] of ports) {
        if ((dx - cx) ** 2 + (dy - cy) ** 2 < (radius * 0.17) ** 2) {
          return 0;
        }
      }
    }
    return r > radius - 27 ? 18 : 13;
  };
}

export function machinedSurface(
  wheels: readonly [Wheel, Wheel],
  moduleSize: number,
  side: number,
  dark: boolean,
): Sampler {
  const [large, small] = wheels.map((wheel) => wheelField(wheel, moduleSize));
  const depth = (x: number, y: number): number =>
    Math.max(large(x, y), small(x, y));
  const relief = 10;
  return (x: number, y: number): number | null => {
    const z = depth(x, y);
    // Project the lower edge towards the viewer, revealing the thickness
    // of the teeth and the inner walls of the holes.
    if (!z) {
      for (let step = 2; step <= relief; step += 2) {
        if (depth(x - step * 0.4, y - step)) {
          return 0.79 + (0.15 * step) / relief;
        }
      }
      if (dark) {
        return null;
      }
      // Several shadow samples soften the edge furthest from the object.
      let shadow = 0;
      for (let step = 5; step <= 25; step += 5) {
        if (depth(x + side * step, y - step) > step * 0.6) {
          shadow += 0.1;
        }
      }
      return shadow || null;
    }

    const wheel = x < wheels[0].x + wheels[0].radius ? wheels[0] : wheels[1];
    const dx = (x - wheel.x) / wheel.radius;
    const dy = (y - wheel.y) / wheel.radius;
    const glint = Math.cos(2 * Math.atan2(dy, dx) + side * 0.8);
    let tone =
      (z === 18 ? 0.39 : 0.51) - 0.17 * glint - 0.16 * (side * dx - dy);
    // Sample both sides of an edge to distinguish bevels from recesses.
    const near = depth(x + side * 3, y - 3);
    const far = depth(x - side * 3, y + 3);
    if (near < z) {
      tone -= 0.33;
    }
    if (far < z || near > z) {
      tone += 0.34;
    }
    if (depth(x + side * 8, y - 8) > z) {
      tone += 0.22;
    }
    // Retain a trace on both extremes so the rim survives on either stock.
    return Math.max(0.075, Math.min(0.94, tone));
  };
}

function noise(x: number, z: number): number {
  const i = Math.floor(x);
  const j = Math.floor(z);
  const fx = smooth(x - i);
  const fz = smooth(z - j);
  return mix(
    mix(grain(i, j), grain(i + 1, j), fx),
    mix(grain(i, j + 1), grain(i + 1, j + 1), fx),
    fz,
  );
}

// Project a height field back to front. A nearer slope overwrites the distant
// slope at each visible pin; a running horizon tracks shadows across each row.
export function mountainSurface(
  width: number,
  height: number,
  angle: number,
  side: -1 | 1,
  dark: boolean,
): MountainSurface {
  if (side !== -1 && side !== 1) {
    throw new RangeError("Mountain side must be -1 or 1");
  }
  const columns = Math.ceil(width / (pitch / 2));
  const rows = Math.ceil(height / rowHeight);
  const tones = new Float32Array(columns * rows).fill(-1);
  const previous = new Float32Array(columns).fill(-1);
  const previousTone = new Float32Array(columns);
  const shift = 1.4 * Math.sin(angle);
  const depthSamples = 155;
  const elevations = new Float32Array(columns);
  for (let z = 0; z <= depthSamples; z++) {
    const distance = z / depthSamples;
    const baseline = 216 + distance * 365;
    const v = z / 30 + Math.cos(angle);
    const start = side > 0 ? columns - 1 : 0;
    let horizon = -Infinity;
    let last = 0;
    for (let i = start; i >= 0 && i < columns; i -= side) {
      const u = (i / columns) * 5 + shift;
      const warp = noise(u * 1.8, v * 1.8) * 0.27;
      const ridge = (scale: number, offset: number): number =>
        1 - Math.abs(2 * noise((u + warp) * scale + offset, v * scale) - 1);
      // Broader ridges separate the near, middle and distant planes. Keep
      // small gullies subordinate to the larger silhouette.
      const range = Math.cos(
        distance * 6 * Math.PI + 1.3 * Math.sin(u * 1.5) + 0.5,
      );
      const elevation =
        84 * ridge(1, 7) +
        32 * ridge(2.4, 3) +
        13 * ridge(5, 2) +
        6 * ridge(12, 9) +
        3 * ridge(26, 1) +
        42 * range +
        30 * Math.cos(u * 1.6 - distance * 9) -
        32;
      const slope = (last - elevation) / (pitch / 2);
      const facing = (elevations[i] - elevation) / 2.4;
      const diffuse = clamp(
        (0.8 - slope * 0.85 - facing * 0.3) /
          Math.sqrt(1 + slope * slope + facing * facing),
      );
      const shadow = clamp((horizon - elevation) / 12);
      const tone = clamp(
        0.9 - 0.82 * diffuse * (1 - shadow) - 0.1 * clamp(elevation / 140),
      );
      const haze = 0.22 + 0.78 * smooth(clamp(distance * 1.24));
      const shade = dark ? 1 - (1 - tone) * haze : tone * haze;
      const y = Math.floor((baseline - elevation) / rowHeight);
      const from = previous[i] < 0 ? y : Math.min(y, previous[i]);
      for (let row = Math.max(0, from); row <= y && row < rows; row++) {
        const t = (row - from + 1) / (y - from + 1);
        tones[row * columns + i] = mix(previousTone[i], shade, t);
      }
      previous[i] = y;
      previousTone[i] = shade;
      elevations[i] = elevation;
      horizon = Math.max(horizon - 1.8, elevation);
      last = elevation;
    }
  }
  const sample: Sampler = (x: number, y: number): number | null => {
    const tone =
      tones[Math.round(y / rowHeight) * columns + Math.round((x * 2) / pitch)];
    return tone < 0 ? null : tone;
  };
  // Knock the sun out behind the skyline without filling the air between pins.
  const skyline = Array.from({ length: columns }, (_, i) => {
    let row = 0;
    while (row < rows && tones[row * columns + i] < 0) {
      row++;
    }
    return `${(i * pitch) / 2} ${(row * rowHeight).toFixed(1)}`;
  });
  const mask = `<path fill="var(--paper)" d="M${skyline.join(" ")}V${height}H0Z"/>`;
  return { sample, mask };
}

// Use the normal across the curved band to form a narrow reflected highlight.
export function ribbonSurface(
  columns: readonly RibbonColumn[],
  side: number,
): Sampler {
  const start = columns[0].x;
  const step = columns[1].x - start;
  return (x: number, y: number): number | null => {
    const index = Math.round((x - start) / step);
    const column = columns[index];
    if (!column || y < column.top || y > column.bottom) {
      return null;
    }
    const t = (y - column.top) / (column.bottom - column.top);
    const tilt =
      (columns[Math.min(columns.length - 1, index + 1)].top - column.top) /
      step;
    const highlight = 0.36 + side * 0.2 * Math.tanh(tilt);
    const reflection = Math.exp(-(((t - highlight) * 5) ** 2));
    const fold =
      y < Math.min(column.y(0), column.y(1)) ||
      y > Math.max(column.y(0), column.y(1));
    return clamp(0.35 + 0.5 * t - 0.48 * reflection + (fold ? 0.23 : 0));
  };
}
