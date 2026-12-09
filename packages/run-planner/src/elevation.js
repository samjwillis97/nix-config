// Elevation sampling against Open-Meteo. The cache is module-private: callers
// only ask for a point's height, so no other module can corrupt the cache key.

import { getJSON } from "./net.js";
import { status } from "./dom.js";

// The terrain model is ~90 m, so samples snap to ~80 m cells and are cached, to
// stay inside Open-Meteo's rate limit.
const LAT_CELL = 0.0007;
const LON_CELL = 0.0008;
const BATCH = 100;
const COORD_DECIMALS = 5;
const ELEVATION_URL = "https://api.open-meteo.com/v1/elevation";

const elevCache = new Map();

const ck = (p) => Math.round(p[0] / LAT_CELL) + ":" + Math.round(p[1] / LON_CELL);

export async function fillElevations(allPts) {
  const need = new Map();

  for (const p of allPts) {
    const k = ck(p);

    if (!elevCache.has(k) && !need.has(k)) {
      need.set(k, [Math.round(p[0] / LAT_CELL) * LAT_CELL, Math.round(p[1] / LON_CELL) * LON_CELL]);
    }
  }

  const keys = [...need.keys()];

  for (let i = 0; i < keys.length; i += BATCH) {
    const ks = keys.slice(i, i + BATCH);
    const ps = ks.map((k) => need.get(k));

    status(`Checking hills… ${Math.min(i + BATCH, keys.length)}/${keys.length} points`);

    const j = await getJSON(
      `${ELEVATION_URL}?latitude=` +
        ps.map((p) => p[0].toFixed(COORD_DECIMALS)).join(",") +
        "&longitude=" +
        ps.map((p) => p[1].toFixed(COORD_DECIMALS)).join(","),
      5,
    );

    ks.forEach((k, n) => elevCache.set(k, j.elevation[n]));
  }
}

export const elevAt = (p) => elevCache.get(ck(p));
