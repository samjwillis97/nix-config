// The start point: the only module that owns it, plus the three ways it is set
// (typed address, geolocation, map tap). The pin itself lives in mapview.

import { $, status } from "./dom.js";
import { getMap, panTo, showStart, START_ZOOM } from "./mapview.js";

const GEOLOCATION_TIMEOUT_MS = 10000;
const LOCATION_DECIMALS = 5;

let start = null;

export function getStart() {
  return start;
}

export function setStart(p, label, pan) {
  start = p;

  if (label != null) {
    $("#start").value = label;
  }
  showStart(p);

  if (pan) {
    panTo(p, START_ZOOM);
  }
}

export function initStart() {
  getMap().on("click", (e) => {
    setStart(
      { lat: e.latlng.lat, lon: e.latlng.lng },
      `${e.latlng.lat.toFixed(LOCATION_DECIMALS)}, ${e.latlng.lng.toFixed(LOCATION_DECIMALS)}`,
    );
    start.pinned = true;
  });

  $("#start").addEventListener("input", () => {
    start = null;
  });

  $("#loc").addEventListener("click", () => {
    if (!navigator.geolocation) {
      status("Location not available in this browser.", 1);
      return;
    }

    status("Finding you…");
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setStart(
          { lat: p.coords.latitude, lon: p.coords.longitude, pinned: true },
          "My location",
          true,
        );
        status("");
      },
      () => status("Could not get your location.", 1),
      { enableHighAccuracy: true, timeout: GEOLOCATION_TIMEOUT_MS },
    );
  });
}
