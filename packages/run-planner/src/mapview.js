// Everything Leaflet: the map, the basemap, the start pin and the route layers.
// This is the only module that touches the `L` global, and it reads `L` lazily
// inside functions so a failed CDN load surfaces as main.js's status message
// instead of a TypeError while this module is being evaluated.

import { deg, hav, rad, resample } from "./geo.js";

const MAP_CENTER = [-32.927, 151.77];
const MAP_ZOOM = 14;
export const START_ZOOM = 15;
const TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const TILE_ATTRIBUTION = "Tiles © Esri, HERE, Garmin, © OpenStreetMap contributors";
const KM_STEP_M = 1000;
const DIRECTION_FRACTION = 0.08;
const MAX_TILE_ZOOM = 19;
const FIT_PADDING_PX = [30, 30];
const FULL_TURN_DEG = 360;
const DIRECTION_ICON_SIZE = 24;
const DIRECTION_ICON_ANCHOR = [DIRECTION_ICON_SIZE / 2, DIRECTION_ICON_SIZE / 2];
const KM_LABEL_ANCHOR = [14, 9];
const KEY_ENTER = "Enter";
const KEY_SPACE = " ";
const START_MARKER = {
  radius: 9,
  weight: 3,
  fill: true,
  fillOpacity: 1,
  className: "rp-start",
  bubblingMouseEvents: false,
};
const ALT_ROUTE = {
  weight: 3,
  opacity: 0.65,
  dashArray: "4 6",
  className: "rp-alt",
  bubblingMouseEvents: false,
};
const ROUTE_CASING_LINE = {
  weight: 10,
  opacity: 0.9,
  className: "rp-route-casing",
  interactive: true,
  bubblingMouseEvents: false,
};
const ROUTE_LINE = {
  weight: 5,
  className: "rp-route",
  interactive: true,
  bubblingMouseEvents: false,
};
const ROUTE_FOCUS_ATTR = "data-route-index";
const TOOLTIP_CLASS = "sh-label";

let map = null;
let startMarker = null;
let layers = [];
let resizeObserver = null;

function prefersReducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

function bearing(from, to) {
  const lat1 = rad(from[0]);
  const lat2 = rad(to[0]);
  const dLon = rad(to[1] - from[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);

  return (deg(Math.atan2(y, x)) + FULL_TURN_DEG) % FULL_TURN_DEG;
}

// Finds the segment containing the direction sample point and returns that
// segment's own bearing, so a corner near the sample does not skew the arrow.
function directionHint(coords) {
  let total = 0;

  for (let i = 1; i < coords.length; i++) {
    total += hav(coords[i - 1], coords[i]);
  }

  if (total <= 0) {
    return null;
  }

  const target = total * DIRECTION_FRACTION;
  let covered = 0;

  for (let i = 1; i < coords.length; i++) {
    const from = coords[i - 1];
    const to = coords[i];
    const seg = hav(from, to);

    if (seg <= 0) {
      continue;
    }

    if (covered + seg >= target) {
      const t = (target - covered) / seg;
      const point = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];

      return { point, bearing: bearing(from, to) };
    }

    covered += seg;
  }

  return null;
}

// Makes a dimmed route usable without a pointer: click selects it, and the
// SVG path takes focus with Enter or Space doing the same.
function wireAltRoute(line, index, onSelect) {
  line.on("click", () => onSelect(index));

  const path = line.getElement();

  if (!path) {
    return;
  }

  path.setAttribute("tabindex", "0");
  path.setAttribute("role", "button");
  path.setAttribute("aria-label", `Select option ${index + 1}`);
  path.setAttribute(ROUTE_FOCUS_ATTR, String(index));
  path.addEventListener("keydown", (e) => {
    if (e.key === KEY_ENTER || e.key === KEY_SPACE) {
      e.preventDefault();
      onSelect(index);
    }
  });
}

export function initMap() {
  const L = window.L;
  const reduce = prefersReducedMotion();

  if (resizeObserver) {
    resizeObserver.disconnect();
  }

  map = L.map("map", {
    zoomControl: true,
    zoomAnimation: !reduce,
    fadeAnimation: !reduce,
    markerZoomAnimation: !reduce,
    inertia: !reduce,
  }).setView(MAP_CENTER, MAP_ZOOM, { animate: false });
  L.tileLayer(TILE_URL, { maxZoom: MAX_TILE_ZOOM, attribution: TILE_ATTRIBUTION }).addTo(map);

  const ResizeObserverCtor = window.ResizeObserver;

  if (ResizeObserverCtor) {
    const container = map.getContainer();

    resizeObserver = new ResizeObserverCtor(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObserver.observe(container);
  }
}

export function getMap() {
  return map;
}

// Replaces the start pin. The pin is not a route layer, so clearRoutes leaves
// it alone.
export function showStart(p) {
  const L = window.L;

  if (startMarker) {
    startMarker.remove();
  }

  startMarker = L.circleMarker([p.lat, p.lon], START_MARKER)
    .addTo(map)
    .bindTooltip("Start", { className: TOOLTIP_CLASS });
}

export function panTo(p, zoom) {
  map.setView([p.lat, p.lon], zoom, { animate: !prefersReducedMotion() });
}

export function clearRoutes() {
  layers.forEach((l) => l.remove());
  layers = [];
}

// Draws every candidate dimmed except the selected one, with km badges and a
// direction arrow, then fits the view to the selected route. `onSelect` is
// called with the index of a dimmed route that is clicked or activated from the
// keyboard.
export function showRoute(results, i, onSelect) {
  const L = window.L;
  const restoreFocus = document.activeElement?.hasAttribute(ROUTE_FOCUS_ATTR);

  clearRoutes();
  results.forEach((c, k) => {
    if (k === i) {
      return;
    }
    const alt = L.polyline(c.coords, ALT_ROUTE).addTo(map);

    wireAltRoute(alt, k, onSelect);
    layers.push(alt);
  });

  const c = results[i];
  const casing = L.polyline(c.coords, ROUTE_CASING_LINE)
    .addTo(map)
    .on("click", L.DomEvent.stopPropagation);

  layers.push(casing);

  const line = L.polyline(c.coords, ROUTE_LINE).addTo(map).on("click", L.DomEvent.stopPropagation);
  const selectedPath = line.getElement();

  if (selectedPath) {
    selectedPath.setAttribute("tabindex", "-1");
    selectedPath.setAttribute("role", "img");
    selectedPath.setAttribute("aria-label", `Option ${i + 1} selected`);
    selectedPath.setAttribute(ROUTE_FOCUS_ATTR, String(i));
  }

  layers.push(line);

  for (const o of resample(c.coords, KM_STEP_M).slice(1, -1)) {
    layers.push(
      L.marker(o.p, {
        icon: L.divIcon({
          className: "rp-km-icon",
          html: `<span class="km">${Math.round(o.d / KM_STEP_M)} km</span>`,
          iconSize: null,
          iconAnchor: KM_LABEL_ANCHOR,
        }),
        interactive: false,
        keyboard: false,
      }).addTo(map),
    );
  }

  // Direction arrow at ~8% in.
  const hint = directionHint(c.coords);

  if (hint) {
    const arrow = `<span class="rp-arrow" style="--rp-angle:${Math.round(hint.bearing)}deg" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="M12 2 22 21l-10-5-10 5z"/></svg></span>`;

    layers.push(
      L.marker(hint.point, {
        icon: L.divIcon({
          className: "rp-direction-icon",
          html: arrow,
          iconSize: [DIRECTION_ICON_SIZE, DIRECTION_ICON_SIZE],
          iconAnchor: DIRECTION_ICON_ANCHOR,
        }),
        keyboard: false,
      })
        .addTo(map)
        .bindTooltip("Go this way first", { className: TOOLTIP_CLASS }),
    );
  }

  map.fitBounds(line.getBounds(), {
    padding: FIT_PADDING_PX,
    animate: !prefersReducedMotion(),
  });

  if (restoreFocus) {
    selectedPath?.focus({ preventScroll: true });
  }

  if (startMarker) {
    startMarker.bringToFront();
  }
}
