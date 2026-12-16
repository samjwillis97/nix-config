// The results register owns `results` and `sel`; mapview draws its route layers.

import { $, esc } from "./dom.js";
import { cfg } from "./config.js";
import { downloadGpx, gmapsUrl } from "./gpx.js";
import { clearRoutes, showRoute } from "./mapview.js";

const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const SVG = { width: 300, height: 54, inset: 44, minSpan: 10, stroke: 2 };
const ONE_DECIMAL = 1;
const KM_DECIMALS = 2;
const PERCENT = 100;
const METRES_PER_KM = 1000;
const FULL_TURN = 360;
const COMPASS_STEP = FULL_TURN / COMPASS.length;
const SHAPE_LOOP = "loop";
const ROUTE_INPUT_NAME = "route-choice";
const ROUTE_INPUT_PREFIX = "route-choice-";
const FOCUS_SELECTORS = ["[data-gpx]", "a.route-action"];

let results = [];
let sel = 0;

export function setResults(list) {
  results = list;
}

export function getResults() {
  return results;
}

// Clears the register and any drawn route, before a new plot fills them in.
export function reset() {
  $("#results").innerHTML = "";
  results = [];
  sel = 0;
  clearRoutes();
}

const compass = (b) =>
  COMPASS[Math.round((((b % FULL_TURN) + FULL_TURN) % FULL_TURN) / COMPASS_STEP) % COMPASS.length];

function spark(c) {
  if (!c.prof) {
    return '<p class="route-nodata sh-caption">No elevation data.</p>';
  }
  const { sm, min, max } = c.prof;
  const span = Math.max(SVG.minSpan, max - min);
  const pts = sm
    .map(
      (e, i) =>
        `${((i / (sm.length - 1)) * SVG.width).toFixed(ONE_DECIMAL)},${(SVG.height - ((e - min) / span) * SVG.inset).toFixed(ONE_DECIMAL)}`,
    )
    .join(" ");
  return `<svg class="route-spark" viewBox="0 0 ${SVG.width} ${SVG.height}" preserveAspectRatio="none" role="img" aria-label="Elevation profile"><polygon class="route-spark-fill" points="0,${SVG.height} ${pts} ${SVG.width},${SVG.height}"/><polyline class="route-spark-line" points="${pts}" stroke-width="${SVG.stroke}" vector-effect="non-scaling-stroke"/></svg>`;
}

const metric = (label, value) =>
  `<div class="route-metric"><dt class="sh-label">${label}</dt><dd class="sh-data">${value}</dd></div>`;

// Full measurements and actions for the selected route; rows hold no controls.
function detailHtml(c, i) {
  const metrics = [
    metric("Climb", c.prof ? `${Math.round(c.prof.gain)} m` : "–"),
    metric("Steepest", c.prof ? `${c.prof.maxGrade.toFixed(ONE_DECIMAL)}%` : "–"),
    c.cross ? metric("Busy-road crossings", c.cross.busy) + metric("All crossings", c.cross.n) : "",
    cfg.shape === SHAPE_LOOP ? metric("Retraced", `${Math.round(c.retrace * PERCENT)}%`) : "",
  ].join("");
  return `<article class="route-detail" data-route-detail data-route-index="${i}" aria-label="Option ${i + 1} details">
    <h3 class="route-detail-title sh-label">Option ${i + 1} · heads ${compass(c.bearing)}</h3>
    ${spark(c)}
    <dl class="route-metrics">${metrics}</dl>
    <div class="route-actions"><button type="button" class="sh-button route-action" data-gpx="${i}">Download GPX</button><a class="sh-button route-action" href="${esc(gmapsUrl(c))}" target="_blank" rel="noopener">Open in Google Maps</a></div>
  </article>`;
}

export function render() {
  const root = $("#results");
  if (!results.length) {
    root.innerHTML = "";
    return;
  }
  sel = Math.min(sel, results.length - 1);
  const choices = results
    .map(
      (c, i) => `<label class="route-choice" for="${ROUTE_INPUT_PREFIX}${i}">
      <input type="radio" id="${ROUTE_INPUT_PREFIX}${i}" name="${ROUTE_INPUT_NAME}" value="${i}"${i === sel ? " checked" : ""}>
      <span class="route-copy"><span class="route-title sh-body">Option ${i + 1}</span><span class="route-sub sh-label">heads ${compass(c.bearing)}</span></span>
      <span class="route-dist sh-data">${(c.dist / METRES_PER_KM).toFixed(KM_DECIMALS)} km</span>
    </label>`,
    )
    .join("");
  root.innerHTML = `<section class="route-register sh-inset" aria-labelledby="results-heading">
    <h2 id="results-heading" class="route-register-head sh-label">Route comparison</h2>
    <fieldset class="route-choices"><legend class="route-legend sh-label">Choose a route to show on the map</legend>${choices}</fieldset>
    ${detailHtml(results[sel], sel)}
  </section>`;
  // Reveal the status line and register after a plot; route changes never scroll.
  const status = $("#status");
  const target = status?.textContent.trim() ? status : root;
  target?.scrollIntoView?.({ block: "start" });
}

const detailFocusSelector = (root, active) =>
  active?.matches &&
  root.contains(active) &&
  active.closest("[data-route-detail]") &&
  FOCUS_SELECTORS.find((selector) => active.matches(selector));

// Highlights one route in the register and on the map without scrolling.
export function select(i) {
  if (!results[i]) {
    return;
  }
  sel = i;
  const root = $("#results");
  const restoreFocus = detailFocusSelector(root, document.activeElement);
  const detail = root.querySelector("[data-route-detail]");
  root.querySelectorAll(`input[name="${ROUTE_INPUT_NAME}"]`).forEach((input) => {
    input.checked = Number(input.value) === i;
  });
  // Render the detail only when the selected route actually changes.
  if (detail && detail.dataset.routeIndex !== String(i)) {
    detail.outerHTML = detailHtml(results[i], i);
    if (restoreFocus) {
      root.querySelector(restoreFocus)?.focus({ preventScroll: true });
    }
  }
  showRoute(results, i, select);
}

// One delegated listener on the register, registered once per page load.
export function initResults() {
  const root = $("#results");
  root.addEventListener("change", (e) => {
    const input = e.target.closest(`input[name="${ROUTE_INPUT_NAME}"]`);
    if (input?.checked) {
      select(Number(input.value));
    }
  });
  root.addEventListener("click", (e) => {
    const button = e.target.closest("[data-gpx]");
    const c = button && results[Number(button.dataset.gpx)];
    if (c) {
      downloadGpx(c);
    }
  });
}
