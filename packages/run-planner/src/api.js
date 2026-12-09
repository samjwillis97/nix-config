// Geocoding and the online routing fallback. Everything here is stateless; the
// map centre needed to bias Photon is passed in, so this module never imports
// the Leaflet view.

import { getJSON } from "./net.js";

const OSRM = "https://routing.openstreetmap.de/routed-foot/route/v1/driving/";
const PHOTON = "https://photon.komoot.io/api/";
const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const VALHALLA = "https://valhalla1.openstreetmap.de/route";

const GEOCODE_LIMIT = 1;
const COORD_DECIMALS = 6;
const NO_SEGMENT_RADIUS_M = 200;
const UNLIMITED_RADIUS = "unlimited";
const HTTP_BAD_REQUEST = "400";
const METRES_PER_KM = 1000;

// polyline6 encoding: a 63-offset, 5-bit, variable-length signed integer per
// coordinate, scaled by 1e6.
const POLY6_OFFSET = 63;
const POLY6_CHUNK_MASK = 31;
const POLY6_CHUNK_BITS = 5;
const POLY6_CONTINUATION = 32;
const POLY6_SCALE = 1e6;

// Valhalla's through-point snap radius for the two turn points of a loop.
const VALHALLA_SEARCH_CUTOFF_M = 200;
const VALHALLA_LOCATION_BREAK = "break";
const VALHALLA_LOCATION_THROUGH = "through";

// Turn points may only snap to a path within 200 m, so a point in water or
// bushland fails instead of jumping across a harbour.
export const noSeg = () => Object.assign(new Error("no path near turn point"), { noSeg: true });

export async function geocode(q, center) {
  try {
    const j = await getJSON(
      `${PHOTON}?limit=${GEOCODE_LIMIT}&lat=${center.lat}&lon=${center.lng}&q=` +
        encodeURIComponent(q),
    );

    if (j.features && j.features.length) {
      const [x, y] = j.features[0].geometry.coordinates;
      return { lat: y, lon: x };
    }
  } catch (e) {
    console.warn("photon", e);
  }

  const j = await getJSON(
    `${NOMINATIM}?format=json&limit=${GEOCODE_LIMIT}&q=` + encodeURIComponent(q),
  );

  if (!j.length) {
    throw new Error("Could not find that address. Try adding the suburb, or tap the map.");
  }

  return { lat: +j[0].lat, lon: +j[0].lon };
}

export async function routeOSRM(pts) {
  const rads = pts
    .map((_, i) =>
      i === 0 || i === pts.length - 1 ? UNLIMITED_RADIUS : String(NO_SEGMENT_RADIUS_M),
    )
    .join(";");
  let j;

  try {
    j = await getJSON(
      OSRM +
        pts
          .map((p) => p.lon.toFixed(COORD_DECIMALS) + "," + p.lat.toFixed(COORD_DECIMALS))
          .join(";") +
        "?overview=full&geometries=geojson&radiuses=" +
        rads,
    );
  } catch (e) {
    if (e.message.startsWith(HTTP_BAD_REQUEST)) {
      throw noSeg();
    }
    throw e;
  }

  if (j.code === "NoSegment") {
    throw noSeg();
  }
  if (j.code !== "Ok") {
    throw new Error(j.message || j.code);
  }

  const r = j.routes[0];

  return { dist: r.distance, coords: r.geometry.coordinates.map(([x, y]) => [y, x]) };
}

// Decodes Valhalla's polyline6 shape.
export function poly6(str) {
  let i = 0;
  let lat = 0;
  let lon = 0;
  const out = [];

  while (i < str.length) {
    for (const k of [0, 1]) {
      let sh = 0;
      let res = 0;
      let b;

      do {
        b = str.charCodeAt(i++) - POLY6_OFFSET;
        res |= (b & POLY6_CHUNK_MASK) << sh;
        sh += POLY6_CHUNK_BITS;
      } while (b >= POLY6_CONTINUATION);

      const d = res & 1 ? ~(res >> 1) : res >> 1;

      if (k === 0) {
        lat += d;
      } else {
        lon += d;
      }
    }
    out.push([lat / POLY6_SCALE, lon / POLY6_SCALE]);
  }

  return out;
}

export async function routeValhalla(pts) {
  const body = {
    locations: pts.map((p, i) => ({
      lat: p.lat,
      lon: p.lon,
      type: i === 0 || i === pts.length - 1 ? VALHALLA_LOCATION_BREAK : VALHALLA_LOCATION_THROUGH,
      ...(i && i < pts.length - 1 ? { search_cutoff: VALHALLA_SEARCH_CUTOFF_M } : {}),
    })),
    costing: "pedestrian",
    units: "kilometers",
  };
  const j = await getJSON(`${VALHALLA}?json=` + encodeURIComponent(JSON.stringify(body)));
  const t = j.trip;
  let coords = [];

  for (const l of t.legs) {
    coords = coords.concat(poly6(l.shape));
  }

  return { dist: t.summary.length * METRES_PER_KM, coords };
}

// OSRM first, Valhalla second. A "no path near turn point" from OSRM is final:
// the next candidate radius is a better answer than a different router.
export async function route(pts) {
  try {
    return await routeOSRM(pts);
  } catch (e) {
    if (e.noSeg) {
      throw e;
    }
    console.warn("osrm", e);

    try {
      return await routeValhalla(pts);
    } catch (v) {
      if (v.message.startsWith(HTTP_BAD_REQUEST)) {
        throw noSeg();
      }
      throw v;
    }
  }
}
