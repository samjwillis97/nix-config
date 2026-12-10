// GPX download and the Google Maps hand-off. Both are pure functions of a
// candidate plus cfg, so they own no state and import no UI.

import { esc } from "./dom.js";
import { resample } from "./geo.js";
import { cfg } from "./config.js";

const GMAPS_WAYPOINTS = 8;
const GMAPS_SPACING_DIVISOR = 9;
const REVOKE_DELAY_MS = 1000;
const METRES_PER_KM = 1000;
const NAME_KM_DECIMALS = 1;
const COORD_DECIMALS = 6;
const GMAPS_COORD_DECIMALS = 5;

export function gmapsUrl(c) {
  const s = resample(c.coords, c.dist / GMAPS_SPACING_DIVISOR)
    .slice(1, -1)
    .slice(0, GMAPS_WAYPOINTS)
    .map((o) => o.p[0].toFixed(GMAPS_COORD_DECIMALS) + "," + o.p[1].toFixed(GMAPS_COORD_DECIMALS));
  const o = c.coords[0].map((v) => v.toFixed(GMAPS_COORD_DECIMALS)).join(",");

  return `https://www.google.com/maps/dir/?api=1&travelmode=walking&origin=${o}&destination=${o}&waypoints=${encodeURIComponent(s.join("|"))}`;
}

export function downloadGpx(c) {
  const name = `Run ${(c.dist / METRES_PER_KM).toFixed(NAME_KM_DECIMALS)}km ${cfg.terrain} ${cfg.shape}`;
  const pts = c.coords
    .map(
      (p) => `<trkpt lat="${p[0].toFixed(COORD_DECIMALS)}" lon="${p[1].toFixed(COORD_DECIMALS)}"/>`,
    )
    .join("\n");
  const x = `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Run Plotter" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${esc(name)}</name></metadata><trk><name>${esc(name)}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>`;
  const a = document.createElement("a");

  a.href = URL.createObjectURL(new Blob([x], { type: "application/gpx+xml" }));
  a.download = name.replace(/\s+/g, "-") + ".gpx";
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, REVOKE_DELAY_MS);
}
