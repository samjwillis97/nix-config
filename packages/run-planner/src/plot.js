// The orchestrator: read the form, find a start, get a graph or fall back to
// the online routers, sample hills, score, then hand three routes to the UI.
// It owns no state of its own; everything it touches belongs to another module.

import { $, status } from "./dom.js";
import { cfg, distanceLimits, saveConfig } from "./config.js";
import { getStart, setStart } from "./start.js";
import { getMap } from "./mapview.js";
import { geocode } from "./api.js";
import { candidateLocal, getGraph, setCrossWeight } from "./network.js";
import { candidate } from "./candidates.js";
import { pool, sleep } from "./net.js";
import { elevAt, fillElevations } from "./elevation.js";
import { evaluate, pickTop } from "./score.js";
import { render, reset, select, setResults } from "./ui.js";
import { resample } from "./geo.js";

const LOCAL_MAX_M = 15000;
const OUT_STEP_DEG = 15;
const OUT_COUNT = 24;
const LOOP_SPREADS = [25, 45, 65];
const LOOP_STEP_DEG = 30;
const LOOP_COUNT = 12;
const ONLINE_OUT_STEP_DEG = 22.5;
const ONLINE_OUT_COUNT = 16;
const ONLINE_LOOP_STEP_DEG = 30;
const ONLINE_LOOP_COUNT = 24;
const ONLINE_WORKERS = 2;
const SAMPLE_MIN_M = 40;
const SAMPLE_DIVISOR = 120;
const METRES_PER_KM = 1000;
const BEARING_OFFSET_DEG = 15;
const PLANNING_DELAY_MS = 20;
const ONLINE_LOOP_SPREADS = { wide: 60, narrow: 28 };

export async function plot() {
  const go = $("#go");
  const D = parseFloat($("#km").value) * METRES_PER_KM;

  if (!(D >= distanceLimits.min * METRES_PER_KM && D <= distanceLimits.max * METRES_PER_KM)) {
    status(`Enter a distance between ${distanceLimits.min} and ${distanceLimits.max} km.`, 1);
    return;
  }

  cfg.km = D / METRES_PER_KM;
  cfg.q = $("#start").value.trim();
  saveConfig();
  go.disabled = true;
  reset();

  try {
    if (!getStart() || !getStart().pinned) {
      status("Finding start…");
      setStart(await geocode(cfg.q, getMap().getCenter()), null, true);
    }

    const s = getStart();
    const cands = [];
    let g = null;

    if (D <= LOCAL_MAX_M) {
      try {
        g = await getGraph(s, D);
      } catch (e) {
        console.warn(e);
      }
    }

    if (g) {
      setCrossWeight(g, cfg.cross);
      status("Planning routes…");
      await sleep(PLANNING_DELAY_MS);

      const vs =
        cfg.shape === "out"
          ? Array.from({ length: OUT_COUNT }, (_, i) => ({ shape: "out", b: i * OUT_STEP_DEG }))
          : LOOP_SPREADS.flatMap((sp) =>
              Array.from({ length: LOOP_COUNT }, (_, i) => ({
                shape: "loop",
                b: i * LOOP_STEP_DEG + BEARING_OFFSET_DEG,
                spread: sp,
              })),
            );

      for (const v of vs) {
        const c = candidateLocal(g, s, v, D);

        if (c) {
          cands.push(c);
        }
      }
    } else {
      const variants =
        cfg.shape === "out"
          ? Array.from({ length: ONLINE_OUT_COUNT }, (_, i) => ({
              shape: "out",
              b: i * ONLINE_OUT_STEP_DEG,
            }))
          : Array.from({ length: ONLINE_LOOP_COUNT }, (_, i) => ({
              shape: "loop",
              b: (i >> 1) * ONLINE_LOOP_STEP_DEG + BEARING_OFFSET_DEG,
              spread: i % 2 ? ONLINE_LOOP_SPREADS.wide : ONLINE_LOOP_SPREADS.narrow,
            }));
      let done = 0;

      status(`Routing options online… 0/${variants.length}`);
      await pool(variants, ONLINE_WORKERS, async (v) => {
        const c = await candidate(s, v, D);

        if (c) {
          cands.push(c);
        }
        status(`Routing options online… ${++done}/${variants.length}`);
      });
    }

    if (!cands.length) {
      throw new Error("The routing service didn’t return any routes. Try again in a minute.");
    }

    status("Checking hills…");
    for (const c of cands) {
      c.samples = resample(c.coords, Math.max(SAMPLE_MIN_M, c.dist / SAMPLE_DIVISOR));
    }

    let elevOK = true;

    try {
      await fillElevations(cands.flatMap((c) => c.samples.map((o) => o.p)));
    } catch (e) {
      elevOK = false;
      console.warn("elev", e);
    }

    for (const c of cands) {
      const el = c.samples.map((o) => elevAt(o.p));

      c.elev = elevOK && el.every((v) => typeof v === "number") ? el : null;
    }

    for (const c of cands) {
      evaluate(c, cfg);
    }

    const results = pickTop(cands);

    status(`Best ${results.length} of ${cands.length} routes. Tap one to view it.`);
    setResults(results);
    render();
    select(0);
  } catch (e) {
    status(e.message || String(e), 1);
  } finally {
    go.disabled = false;
  }
}
