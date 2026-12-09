// Turns a routed candidate into a scored one and picks the three the page
// shows. All weights live here; the terrain and shape knobs are read from cfg
// by the caller and passed in, so this module owns no app state.

import { cells, profile } from "./candidates.js";

const RESULT_COUNT = 3;
const OVERLAP_LIMIT = 0.75;
const ERROR_WEIGHT = 10;
const FLAT_GAIN_WEIGHT = 5;
const FLAT_GRADE_WEIGHT = 8;
const HILLY_GAIN_CAP = 40;
const HILLY_GAIN_WEIGHT = 8;
const RETRACE_WEIGHT = 3;
const BUSY_CROSS_WEIGHT = 0.35;
const CROSS_WEIGHT = 0.05;
const METRES_PER_KM = 1000;

// Adds cells, retrace share, profile and score to one candidate.
export function evaluate(c, cfg) {
  const cl = cells(c.coords);

  c.cells = cl.set;
  c.retrace = 1 - cl.set.size / cl.keys.length;
  c.prof = c.elev
    ? profile(
        c.elev,
        c.samples.map((o) => o.d),
      )
    : null;

  const gpk = c.prof ? c.prof.gain / (c.dist / METRES_PER_KM) : 0;
  let sc = c.err * ERROR_WEIGHT;

  if (cfg.terrain === "flat") {
    sc += gpk / FLAT_GAIN_WEIGHT + (c.prof ? c.prof.maxGrade / FLAT_GRADE_WEIGHT : 0);
  }
  if (cfg.terrain === "hilly") {
    sc -= Math.min(gpk, HILLY_GAIN_CAP) / HILLY_GAIN_WEIGHT;
  }
  if (cfg.shape === "loop") {
    sc += c.retrace * RETRACE_WEIGHT;
  }
  if (c.cross && cfg.cross === "avoid") {
    sc += c.cross.busy * BUSY_CROSS_WEIGHT + c.cross.n * CROSS_WEIGHT;
  }

  c.score = sc;

  return c;
}

// Best first, skipping a route that mostly retraces one already kept.
export function pickTop(cands) {
  cands.sort((a, b) => a.score - b.score);

  const results = [];

  for (const c of cands) {
    if (results.length === RESULT_COUNT) {
      break;
    }

    const overlaps = results.some((r) => {
      let n = 0;

      for (const k of c.cells) {
        if (r.cells.has(k)) {
          n++;
        }
      }

      return n / c.cells.size > OVERLAP_LIMIT;
    });

    if (overlaps) {
      continue;
    }
    results.push(c);
  }

  return results;
}
