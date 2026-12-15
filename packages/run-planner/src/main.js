// Entry point. Module scripts are deferred, so the Leaflet CDN classic script
// has already run by the time this body executes: `window.L` is present even
// though this module is the last thing on the page. A missing global still gets
// its own message instead of a TypeError from initMap().

import { $, status } from "./dom.js";
import { initMap } from "./mapview.js";
import { initConfig } from "./config.js";
import { initStart } from "./start.js";
import { initResults } from "./ui.js";
import { plot } from "./plot.js";
import { drawPlate } from "../vendor/design-system/foundations/graphics.js";

const MISSING_LEAFLET =
  "The map library did not load. Open this page from a web address, not a preview or file viewer.";
const DARK_SCHEME = "(prefers-color-scheme: dark)";
const LANDSCAPE_SUBJECT = "terrain";
const LANDSCAPE_METHOD = "dots";
const LANDSCAPE_PHASE = 0;
const LANDSCAPE_GUIDES = true;

const colourScheme = window.matchMedia(DARK_SCHEME);
let plotting = false;

// Matches the root finish to the system colour scheme and redraws the
// landscape with coverage reversed on dark stock.
function applyFinish() {
  const dark = Boolean(colourScheme.matches);
  document.documentElement.dataset.finish = dark ? "dark" : "light";
  const landscape = $("#landscape");

  if (landscape) {
    landscape.innerHTML = drawPlate(
      LANDSCAPE_SUBJECT,
      LANDSCAPE_METHOD,
      LANDSCAPE_PHASE,
      LANDSCAPE_GUIDES,
      { dark },
    );
  }
}

// Brings an error message into view even when the submit came from Enter in a
// field near the top of the mobile layout.
function revealStatusError() {
  const line = $("#status");

  if (!line.classList.contains("err")) {
    return;
  }

  line.scrollIntoView({ block: "nearest" });
}

// A submit can arrive from the button or Enter in a field; one in-flight plot
// at a time keeps either from starting a second run. Missing Leaflet still
// prevents the native form navigation and explains itself in the status line.
async function onSubmit(event) {
  event.preventDefault();

  if (!window.L) {
    status(MISSING_LEAFLET, true);
    revealStatusError();
    return;
  }

  if (plotting) {
    return;
  }

  plotting = true;

  try {
    await plot();
  } catch (error) {
    status(error.message || String(error), 1);
  } finally {
    plotting = false;
  }

  revealStatusError();
}

function init() {
  // Clears the file:// notice from index.html in the case where a browser did
  // run the module anyway; the normal page starts with an empty status line.
  status("");
  $("#planner").addEventListener("submit", onSubmit);

  if (!window.L) {
    status(MISSING_LEAFLET, true);
    return;
  }

  initConfig();
  initMap();
  initStart();
  initResults();
}

colourScheme.addEventListener("change", applyFinish);
applyFinish();
init();
