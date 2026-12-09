// Everything Leaflet: the map, the basemap, the start pin and the route layers.
// This is the only module that touches the `L` global, and it reads `L` lazily
// inside functions so a failed CDN load surfaces as main.js's status message
// instead of a TypeError while this module is being evaluated.

import { resample } from "./geo.js";

const MAP_CENTER = [-32.927, 151.77];
const MAP_ZOOM = 14;
export const START_ZOOM = 15;
const TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}";
const TILE_ATTRIBUTION = "Tiles © Esri, HERE, Garmin, © OpenStreetMap contributors";
const ROUTE_COLOUR = "#ff5a1f";
const ROUTE_CASING = "#fff";
const ALT_COLOUR = "#8a909b";
const DIRECTION_COLOUR = "#2f6fde";
const KM_STEP_M = 1000;
const DIRECTION_FRACTION = 0.08;
const MAX_TILE_ZOOM = 19;
const START_MARKER = { radius: 9, color: "#fff", weight: 3, fillColor: "#15171c", fillOpacity: 1 };
const ALT_ROUTE = { color: ALT_COLOUR, weight: 3, opacity: 0.5, dashArray: "4 6" };
const ROUTE_CASING_LINE = { color: ROUTE_CASING, weight: 9, opacity: 0.9 };
const ROUTE_LINE = { color: ROUTE_COLOUR, weight: 5 };
const KM_LABEL_ANCHOR = [14, 9];
const DIRECTION_MARKER = {
  radius: 6,
  color: "#fff",
  weight: 2,
  fillColor: DIRECTION_COLOUR,
  fillOpacity: 1,
};
const FIT_PADDING_PX = [30, 30];

let map = null;
let startMarker = null;
let layers = [];

export function initMap() {
  const L = window.L;

  map = L.map("map", { zoomControl: true }).setView(MAP_CENTER, MAP_ZOOM);
  L.tileLayer(TILE_URL, { maxZoom: MAX_TILE_ZOOM, attribution: TILE_ATTRIBUTION }).addTo(map);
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

  startMarker = L.circleMarker([p.lat, p.lon], START_MARKER).addTo(map).bindTooltip("Start");
}

export function panTo(p, zoom) {
  map.setView([p.lat, p.lon], zoom);
}

export function clearRoutes() {
  layers.forEach((l) => l.remove());
  layers = [];
}

// Draws every candidate dimmed except the selected one, with km badges and a
// direction hint, then fits the view to the selected route. `onSelect` is
// called with the index of a dimmed route that is clicked.
export function showRoute(results, i, onSelect) {
  const L = window.L;

  clearRoutes();
  results.forEach((c, k) => {
    if (k === i) {
      return;
    }
    layers.push(
      L.polyline(c.coords, ALT_ROUTE)
        .addTo(map)
        .on("click", () => onSelect(k)),
    );
  });

  const c = results[i];

  layers.push(L.polyline(c.coords, ROUTE_CASING_LINE).addTo(map));

  const line = L.polyline(c.coords, ROUTE_LINE).addTo(map);

  layers.push(line);

  for (const o of resample(c.coords, KM_STEP_M).slice(1, -1)) {
    layers.push(
      L.marker(o.p, {
        icon: L.divIcon({
          className: "",
          html: `<span class="km">${Math.round(o.d / KM_STEP_M)} km</span>`,
          iconSize: null,
          iconAnchor: KM_LABEL_ANCHOR,
        }),
        interactive: false,
      }).addTo(map),
    );
  }

  // direction hint at ~8% in
  const a = resample(c.coords, c.dist * DIRECTION_FRACTION)[1];

  if (a) {
    layers.push(L.circleMarker(a.p, DIRECTION_MARKER).bindTooltip("Go this way first").addTo(map));
  }

  map.fitBounds(line.getBounds(), { padding: FIT_PADDING_PX });

  if (startMarker) {
    startMarker.bringToFront();
  }
}
