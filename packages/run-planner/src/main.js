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

const MISSING_LEAFLET =
  "The map library did not load. Open this page from a web address, not a preview or file viewer.";

function init() {
  // Clears the file:// notice from index.html in the case where a browser did
  // run the module anyway; the normal page starts with an empty status line.
  status("");
  initConfig();
  initMap();
  initStart();
  initResults();

  $("#go").addEventListener("click", plot);
  $("#start").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      plot();
    }
  });
  $("#km").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      plot();
    }
  });
}

if (!window.L) {
  status(MISSING_LEAFLET);
} else {
  init();
}
