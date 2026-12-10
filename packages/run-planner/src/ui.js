// The results panel. This module owns `results` and `sel`; the map layers for
// the selected route are drawn by mapview, so the only thing shared with the
// rest of the app is `setResults`/`render`/`select`.

import { $, esc } from "./dom.js";
import { cfg } from "./config.js";
import { downloadGpx, gmapsUrl } from "./gpx.js";
import { clearRoutes, showRoute } from "./mapview.js";

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const SVG_WIDTH = 300;
const SVG_HEIGHT = 54;
const SVG_FILL = 44;
const SPARK_MIN_SPAN = 10;
const SPARK_OPACITY = ".15";
const SPARK_STROKE_WIDTH = 2;
const SVG_DECIMALS = 1;
const KM_DECIMALS = 2;
const GRADE_DECIMALS = 1;
const PERCENT = 100;
const METRES_PER_KM = 1000;
const COMPASS_STEP_DEG = 45;
const COMPASS_POINTS = 8;

let results = [];
let sel = 0;

export function setResults(list) {
  results = list;
}

export function getResults() {
  return results;
}

// Clears the panel and any drawn route, before a new plot fills them in.
export function reset() {
  $("#results").innerHTML = "";
  results = [];
  sel = 0;
  clearRoutes();
}

const compass = (b) =>
  COMPASS[Math.round((((b % 360) + 360) % 360) / COMPASS_STEP_DEG) % COMPASS_POINTS];

function spark(c) {
  if (!c.prof) {
    return '<div class="hint">No elevation data.</div>';
  }

  const { sm, min, max } = c.prof;
  const span = Math.max(SPARK_MIN_SPAN, max - min);
  const n = sm.length;
  const pts = sm
    .map(
      (e, i) =>
        `${((i / (n - 1)) * SVG_WIDTH).toFixed(SVG_DECIMALS)},${(SVG_HEIGHT - ((e - min) / span) * SVG_FILL).toFixed(SVG_DECIMALS)}`,
    )
    .join(" ");

  return `<svg viewBox="0 0 ${SVG_WIDTH} ${SVG_HEIGHT}" preserveAspectRatio="none" aria-label="Elevation profile"><polygon points="0,${SVG_HEIGHT} ${pts} ${SVG_WIDTH},${SVG_HEIGHT}" fill="var(--run)" opacity="${SPARK_OPACITY}"/><polyline points="${pts}" fill="none" stroke="var(--run)" stroke-width="${SPARK_STROKE_WIDTH}" vector-effect="non-scaling-stroke"/></svg>`;
}

export function render() {
  $("#results").innerHTML = results
    .map(
      (c, i) => `
  <div class="card${i === sel ? " on" : ""}" data-i="${i}">
    <h3><span>Option ${i + 1} · heads ${compass(c.bearing)}</span><span>${(c.dist / METRES_PER_KM).toFixed(KM_DECIMALS)} km</span></h3>
    <div class="stats"><span>Climb <b>${c.prof ? Math.round(c.prof.gain) + " m" : "–"}</b></span><span>Steepest <b>${c.prof ? c.prof.maxGrade.toFixed(GRADE_DECIMALS) + "%" : "–"}</b></span>${c.cross ? `<span>Busy-road crossings <b>${c.cross.busy}</b></span><span>All crossings <b>${c.cross.n}</b></span>` : ""}${cfg.shape === "loop" ? `<span>Retraced <b>${Math.round(c.retrace * PERCENT)}%</b></span>` : ""}</div>
    ${spark(c)}
    <div class="acts"><button class="btn" data-gpx="${i}">Download GPX</button><a class="btn" href="${esc(gmapsUrl(c))}" target="_blank" rel="noopener">Open in Google Maps</a></div>
  </div>`,
    )
    .join("");
}

// Highlights one route in the panel and on the map. Called by a card click, by
// a dimmed route click, and once after every plot.
export function select(i) {
  sel = i;
  document.querySelectorAll(".card").forEach((c, k) => c.classList.toggle("on", k === i));
  showRoute(results, i, select);
}

// One delegated listener on the panel, registered once, so re-rendering the
// cards cannot leak handlers.
export function initResults() {
  $("#results").addEventListener("click", (e) => {
    const g = e.target.closest("[data-gpx]");

    if (g) {
      downloadGpx(results[+g.dataset.gpx]);
      return;
    }

    const c = e.target.closest(".card");

    if (c && !e.target.closest("a")) {
      select(+c.dataset.i);
    }
  });
}
