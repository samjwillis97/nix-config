// Candidate generation against the online routers, plus the two per-route
// measures (repeat coverage and elevation profile) that scoring reads.

import { rad, resample, waypoints } from "./geo.js";
import { sleep } from "./net.js";
import { route } from "./api.js";

const RADIUS_FACTOR = 1.3;
const MAX_OVERSHOOT = 2.5;
const GOOD_ENOUGH_ERR = 0.04;
const RETRY_DELAY_MS = 500;
const CELL_LAT = 0.00018;
const CELL_LON = 0.00021;
const CELL_RESAMPLE_M = 10;
const PROFILE_STEP_M = 150;
const PROFILE_MIN_GAIN_M = 1;
const PROFILE_SMOOTH_RADIUS = 1;
const PERCENT = 100;
const MAX_ITERATIONS = 4;
const NO_SEGMENT_SHRINK = 0.8;
const OVERSHOOT_SHRINK = 0.75;
const RADIUS_SCALE_MAX = 1.8;
const RADIUS_SCALE_MIN = 0.55;

// Shrinks or grows the turn radius until the router returns roughly the asked
// distance. A "no path near turn point" pulls the radius in; anything else
// waits and tries again at the same radius.
export async function candidate(s, v, D) {
  const perim = v.shape === "out" ? 2 : 2 + 2 * Math.sin(rad(v.spread));
  let r = D / (perim * RADIUS_FACTOR);
  let best = null;

  for (let it = 0; it < MAX_ITERATIONS; it++) {
    let rt;

    try {
      rt = await route(waypoints(s, v, r));
    } catch (e) {
      if (e.noSeg) {
        r *= NO_SEGMENT_SHRINK;
        continue;
      }
      await sleep(RETRY_DELAY_MS);
      continue;
    }

    if (rt.dist > MAX_OVERSHOOT * D) {
      r *= OVERSHOOT_SHRINK;
      continue;
    }

    rt.err = Math.abs(rt.dist - D) / D;

    if (!best || rt.err < best.err) {
      best = rt;
    }
    if (rt.err < GOOD_ENOUGH_ERR) {
      break;
    }
    r *= Math.min(RADIUS_SCALE_MAX, Math.max(RADIUS_SCALE_MIN, D / rt.dist));
  }

  if (best) {
    best.bearing = v.b;
  }

  return best;
}

// ~20 m grid cells along the route; consecutive repeats collapse, so
// "retraced" is the share of cells entered more than once.
export function cells(cs) {
  const s = resample(cs, CELL_RESAMPLE_M);
  const keys = [];

  for (const o of s) {
    const k = Math.round(o.p[0] / CELL_LAT) + ":" + Math.round(o.p[1] / CELL_LON);

    if (keys[keys.length - 1] !== k) {
      keys.push(k);
    }
  }

  return { keys, set: new Set(keys) };
}

// Smoothed gain/loss plus the steepest 150 m window. `d` is the distance of
// each sample along the route.
export function profile(el, d) {
  const sm = el.map((_, i) => {
    const w = el.slice(Math.max(0, i - PROFILE_SMOOTH_RADIUS), i + PROFILE_SMOOTH_RADIUS + 1);

    return w.reduce((a, b) => a + b, 0) / w.length;
  });
  let gain = 0;
  let loss = 0;
  let ref = sm[0];

  for (const e of sm) {
    if (e - ref >= PROFILE_MIN_GAIN_M) {
      gain += e - ref;
      ref = e;
    } else if (ref - e >= PROFILE_MIN_GAIN_M) {
      loss += ref - e;
      ref = e;
    }
  }

  let mg = 0;
  let j = 0;

  for (let i = 0; i < sm.length; i++) {
    while (j < sm.length && d[j] - d[i] < PROFILE_STEP_M) {
      j++;
    }
    if (j < sm.length) {
      mg = Math.max(mg, (Math.abs(sm[j] - sm[i]) / (d[j] - d[i])) * PERCENT);
    }
  }

  return { gain, loss, maxGrade: mg, min: Math.min(...sm), max: Math.max(...sm), sm };
}
