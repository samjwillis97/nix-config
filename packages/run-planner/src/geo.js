// Spherical geometry on the WGS84 sphere. Pure functions, no imports, no state.

export const R = 6371000;

export const rad = (d) => (d * Math.PI) / 180;

export const deg = (r) => (r * 180) / Math.PI;

// Great-circle destination from p along bearing brg for d metres.
export function dest(p, brg, d) {
  const f1 = rad(p.lat);
  const l1 = rad(p.lon);
  const t = rad(brg);
  const dl = d / R;

  const f2 = Math.asin(Math.sin(f1) * Math.cos(dl) + Math.cos(f1) * Math.sin(dl) * Math.cos(t));
  const l2 =
    l1 +
    Math.atan2(
      Math.sin(t) * Math.sin(dl) * Math.cos(f1),
      Math.cos(dl) - Math.sin(f1) * Math.sin(f2),
    );

  return { lat: deg(f2), lon: deg(l2) };
}

// Metres between two [lat, lon] pairs.
export function hav(a, b) {
  const dp = rad(b[0] - a[0]);
  const dl = rad(b[1] - a[1]);
  const h =
    Math.sin(dp / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dl / 2) ** 2;

  return 2 * R * Math.asin(Math.sqrt(h));
}

// Splits a [lat, lon] polyline into points every `step` metres, keeping the
// last vertex. Each entry carries its distance along the line.
export function resample(cs, step) {
  const out = [{ p: cs[0], d: 0 }];
  let acc = 0;
  let next = step;

  for (let i = 1; i < cs.length; i++) {
    const a = cs[i - 1];
    const b = cs[i];
    const seg = hav(a, b);

    while (acc + seg >= next) {
      const t = (next - acc) / seg;
      out.push({ p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d: next });
      next += step;
    }
    acc += seg;
  }

  out.push({ p: cs[cs.length - 1], d: acc });

  return out;
}

// Turn points for one candidate: an out-and-back is start → far point → start,
// a loop is start → two turn points `spread`° either side of bearing b.
// Lives here because both the local and the online routers need it.
export function waypoints(s, v, r) {
  if (v.shape === "out") {
    return [s, dest(s, v.b, r), s];
  }

  return [s, dest(s, v.b - v.spread, r), dest(s, v.b + v.spread, r), s];
}
