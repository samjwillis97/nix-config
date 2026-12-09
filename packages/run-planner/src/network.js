// The local street network: one Overpass download, a graph in memory, and the
// in-browser router. This module owns the graph cache (`graph`/`graphKey`) and
// the 30-day localStorage copy, so no caller ever holds a stale graph key.

import { hav, rad, waypoints } from "./geo.js";
import { sleep } from "./net.js";
import { status } from "./dom.js";

const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
const HIGHWAYS =
  "footway|path|pedestrian|cycleway|steps|track|living_street|residential|unclassified|service|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|road";

// Cost multipliers: favour paths and quiet streets, avoid busy roads and stairs.
const FAC = {
  footway: 0.85,
  path: 0.85,
  pedestrian: 0.85,
  cycleway: 0.9,
  track: 0.95,
  living_street: 0.9,
  residential: 1,
  unclassified: 1,
  road: 1,
  service: 1.15,
  tertiary: 1.1,
  tertiary_link: 1.1,
  secondary: 1.25,
  secondary_link: 1.25,
  primary: 1.45,
  primary_link: 1.45,
  steps: 3,
};
const DEFAULT_FAC = 1.2;

// Road crossings, as an extra cost in metres. Touching a busy road from a path
// or side street costs half the road's value at each end of the edge, so
// crossing a main road costs its full value; a mapped crossing adds a little.
const BUSY = {
  primary: 220,
  primary_link: 220,
  secondary: 160,
  secondary_link: 160,
  tertiary: 100,
  tertiary_link: 100,
  residential: 25,
  unclassified: 25,
  living_street: 10,
  service: 10,
  road: 25,
};

const MAPPED_CROSSING_COST = 20;
const CROSSING_THRESHOLD = 20;
const BUSY_THRESHOLD = 100;
const MIN_TOUCHED_ROAD_COST = 25;
const CROSSING_TAG = "crossing";
const ROAD_END_FRACTION = 0.5;
const RETRACE_PENALTY = 4;
const OUT_AND_BACK_FACTOR = 2;
const MAX_RADIUS = 7000;
const RADIUS_PER_METRE = 0.5;
const RADIUS_FLOOR = 250;
const GRAPH_CACHE_KEY = "runplot-net2";
const GRAPH_CACHE_MS = 30 * 864e5;
const MIN_COMPONENT_NODES = 50;
const OVERPASS_TIMEOUT_MS = 90000;
const OVERPASS_COORD_DECIMALS = 5;
const NODE_COORD_DECIMALS = 6;
const CACHE_COORD_DECIMALS = 3;
const MS_PER_SECOND = 1000;
const GRAPH_BUILD_DELAY_MS = 20;
const CANDIDATE_ITERATIONS = 6;
const CANDIDATE_RADIUS_FACTOR = 1.25;
const CANDIDATE_MIN_ROUTE_M = 50;
const CANDIDATE_RADIUS_GROW = 1.3;
const CANDIDATE_GOOD_ENOUGH_ERR = 0.03;
const CANDIDATE_RADIUS_SCALE_MAX = 1.6;
const CANDIDATE_RADIUS_SCALE_MIN = 0.6;
const CROSS_WEIGHT = { ok: 0.1, avoid: 1 };

let graph = null;
let graphKey = "";

async function overpass(s, radius) {
  const q = `[out:json][timeout:40];way(around:${radius},${s.lat.toFixed(OVERPASS_COORD_DECIMALS)},${s.lon.toFixed(OVERPASS_COORD_DECIMALS)})[highway~"^(${HIGHWAYS})$"][access!~"^(private|no)$"][foot!~"^(no|private)$"][service!~"^(parking_aisle|driveway)$"];out body;>;out skel qt;`;
  const t0 = Date.now();
  const tick = setInterval(
    () =>
      status(
        `Downloading nearby streets and paths… ${Math.round((Date.now() - t0) / MS_PER_SECOND)} s (first time near a start can take up to a minute)`,
      ),
    MS_PER_SECOND,
  );

  try {
    for (const u of OVERPASS) {
      try {
        const r = await fetch(u, {
          method: "POST",
          body: "data=" + encodeURIComponent(q),
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          signal: AbortSignal.timeout(OVERPASS_TIMEOUT_MS),
        });

        if (!r.ok) {
          console.warn("overpass", u, r.status);
          continue;
        }

        const t = await r.text();

        if (t[0] !== "{") {
          console.warn("overpass", u, "not json");
          continue;
        }

        const j = JSON.parse(t);

        if (j.elements && j.elements.length) {
          return j;
        }
      } catch (e) {
        console.warn("overpass", u, e);
      }
    }
  } finally {
    clearInterval(tick);
  }

  throw new Error("Could not download the street network.");
}

// Flattens the Overpass response into parallel arrays. Node order in the arrays
// is the node index the graph uses.
export function parseOverpass(j) {
  const idx = new Map();
  const lat = [];
  const lon = [];
  const eA = [];
  const eB = [];
  const eF = [];
  const eX = [];

  for (const e of j.elements) {
    if (e.type === "node") {
      idx.set(e.id, lat.length);
      lat.push(+e.lat.toFixed(NODE_COORD_DECIMALS));
      lon.push(+e.lon.toFixed(NODE_COORD_DECIMALS));
    }
  }

  // node -> busiest road value through it
  const roadAt = new Map();

  for (const e of j.elements) {
    if (e.type !== "way") {
      continue;
    }

    const b = BUSY[e.tags && e.tags.highway];

    if (b) {
      for (const n of e.nodes) {
        if ((roadAt.get(n) || 0) < b) {
          roadAt.set(n, b);
        }
      }
    }
  }

  for (const e of j.elements) {
    if (e.type !== "way") {
      continue;
    }

    const t = e.tags || {};
    const hw = t.highway;
    const f = FAC[hw] || DEFAULT_FAC;
    const ns = e.nodes;
    const own = BUSY[hw] || 0;
    const isX =
      t.footway === CROSSING_TAG || t.cycleway === CROSSING_TAG || t.path === CROSSING_TAG;

    for (let k = 1; k < ns.length; k++) {
      const a = idx.get(ns[k - 1]);
      const b = idx.get(ns[k]);

      if (a == null || b == null || a === b) {
        continue;
      }

      let x = isX ? MAPPED_CROSSING_COST : 0;

      for (const n of [ns[k - 1], ns[k]]) {
        const r = roadAt.get(n) || 0;

        if (r > own && r >= MIN_TOUCHED_ROAD_COST) {
          x += r * ROAD_END_FRACTION;
        }
      }

      eA.push(a);
      eB.push(b);
      eF.push(f);
      eX.push(Math.round(x));
    }
  }

  return { lat, lon, eA, eB, eF, eX };
}

export function buildGraph({ lat, lon, eA, eB, eF, eX }) {
  const adj = lat.map(() => []);
  const eL = new Float64Array(eA.length);

  for (let id = 0; id < eA.length; id++) {
    const a = eA[id];
    const b = eB[id];

    eL[id] = hav([lat[a], lon[a]], [lat[b], lon[b]]);
    adj[a].push(id);
    adj[b].push(id);
  }

  // Largest connected component only: a route that jumps a river is worse than
  // no route.
  const comp = new Int32Array(lat.length).fill(-1);
  let best = -1;
  let bestN = 0;
  let c = 0;

  for (let i = 0; i < lat.length; i++) {
    if (comp[i] >= 0 || !adj[i].length) {
      continue;
    }

    let n = 0;
    const st = [i];

    comp[i] = c;

    while (st.length) {
      const u = st.pop();

      n++;

      for (const id of adj[u]) {
        const v = eA[id] === u ? eB[id] : eA[id];

        if (comp[v] < 0) {
          comp[v] = c;
          st.push(v);
        }
      }
    }

    if (n > bestN) {
      bestN = n;
      best = c;
    }
    c++;
  }

  const main = [];

  for (let i = 0; i < lat.length; i++) {
    if (comp[i] === best) {
      main.push(i);
    }
  }

  if (main.length < MIN_COMPONENT_NODES) {
    throw new Error("Not enough mapped streets or paths here.");
  }

  return { lat, lon, adj, eA, eB, eL, eF, eX, main, xw: CROSS_WEIGHT.avoid };
}

// Nearest graph node to p, using a cos(lat) correction on longitude.
export function nearest(g, p) {
  const kx = Math.cos(rad(p.lat));
  let bi = -1;
  let bd = Infinity;

  for (const i of g.main) {
    const dy = g.lat[i] - p.lat;
    const dx = (g.lon[i] - p.lon) * kx;
    const d = dx * dx + dy * dy;

    if (d < bd) {
      bd = d;
      bi = i;
    }
  }

  return bi;
}

export function dijkstra(g, src, dst, pen) {
  const n = g.lat.length;
  const dist = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const h = [[0, src]];

  dist[src] = 0;

  const push = (x) => {
    h.push(x);

    let i = h.length - 1;

    while (i > 0) {
      const p = (i - 1) >> 1;

      if (h[p][0] <= h[i][0]) {
        break;
      }
      [h[p], h[i]] = [h[i], h[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = h[0];
    const last = h.pop();

    if (h.length) {
      h[0] = last;

      let i = 0;

      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;

        if (l < h.length && h[l][0] < h[m][0]) {
          m = l;
        }
        if (r < h.length && h[r][0] < h[m][0]) {
          m = r;
        }
        if (m === i) {
          break;
        }
        [h[m], h[i]] = [h[i], h[m]];
        i = m;
      }
    }

    return top;
  };

  while (h.length) {
    const [d, u] = pop();

    if (d > dist[u]) {
      continue;
    }
    if (u === dst) {
      break;
    }

    for (const id of g.adj[u]) {
      const v = g.eA[id] === u ? g.eB[id] : g.eA[id];
      const nd = d + (g.eL[id] * g.eF[id] + g.eX[id] * g.xw) * (pen.get(id) || 1);

      if (nd < dist[v]) {
        dist[v] = nd;
        prev[v] = id;
        push([nd, v]);
      }
    }
  }

  if (!isFinite(dist[dst])) {
    return null;
  }

  const nodes = [dst];
  const edges = [];
  let u = dst;

  while (u !== src) {
    const id = prev[u];

    edges.push(id);
    u = g.eA[id] === u ? g.eB[id] : g.eA[id];
    nodes.push(u);
  }

  return { nodes: nodes.reverse(), edges: edges.reverse() };
}

export function countCross(g, edges) {
  let n = 0;
  let busy = 0;
  let run = 0;
  let peak = 0;

  for (const id of edges) {
    const x = g.eX[id];

    if (x >= CROSSING_THRESHOLD) {
      run = 1;
      peak = Math.max(peak, x);
    } else if (run) {
      n++;

      if (peak >= BUSY_THRESHOLD) {
        busy++;
      }
      run = 0;
      peak = 0;
    }
  }

  if (run) {
    n++;

    if (peak >= BUSY_THRESHOLD) {
      busy++;
    }
  }

  return { n, busy };
}

export function localRoute(g, pts, out) {
  const ids = pts.map((p) => nearest(g, p));
  const pen = new Map();
  let nodes = [];
  let edges = [];
  let len = 0;

  if (out) {
    const r = dijkstra(g, ids[0], ids[1], pen);

    if (!r || ids[0] === ids[1]) {
      return null;
    }

    for (const id of r.edges) {
      len += g.eL[id];
    }

    const c = r.nodes.map((i) => [g.lat[i], g.lon[i]]);
    const x = countCross(g, r.edges);

    return {
      dist: OUT_AND_BACK_FACTOR * len,
      coords: c.concat(c.slice(0, -1).reverse()),
      cross: { n: OUT_AND_BACK_FACTOR * x.n, busy: OUT_AND_BACK_FACTOR * x.busy },
    };
  }

  // Each leg makes already-used streets 4x as costly, so the way home differs
  // from the way out.
  for (let k = 1; k < ids.length; k++) {
    if (ids[k] === ids[k - 1]) {
      continue;
    }

    const r = dijkstra(g, ids[k - 1], ids[k], pen);

    if (!r) {
      return null;
    }

    for (const id of r.edges) {
      len += g.eL[id];
      pen.set(id, RETRACE_PENALTY);
    }
    edges = edges.concat(r.edges);
    nodes = nodes.length ? nodes.concat(r.nodes.slice(1)) : r.nodes;
  }

  return nodes.length < 2
    ? null
    : { dist: len, coords: nodes.map((i) => [g.lat[i], g.lon[i]]), cross: countCross(g, edges) };
}

// Grows the turn radius until the local route is close to the requested
// distance; the street network rarely matches the ideal circle first time.
export function candidateLocal(g, s, v, D) {
  const perim = v.shape === "out" ? 2 : 2 + 2 * Math.sin(rad(v.spread));
  let r = D / (perim * CANDIDATE_RADIUS_FACTOR);
  let best = null;

  for (let it = 0; it < CANDIDATE_ITERATIONS; it++) {
    const rt = localRoute(g, waypoints(s, v, r), v.shape === "out");

    if (!rt || rt.dist < CANDIDATE_MIN_ROUTE_M) {
      r *= CANDIDATE_RADIUS_GROW;
      continue;
    }

    rt.err = Math.abs(rt.dist - D) / D;

    if (!best || rt.err < best.err) {
      best = rt;
    }
    if (rt.err < CANDIDATE_GOOD_ENOUGH_ERR) {
      break;
    }
    r *= Math.min(CANDIDATE_RADIUS_SCALE_MAX, Math.max(CANDIDATE_RADIUS_SCALE_MIN, D / rt.dist));
  }

  if (best) {
    best.bearing = v.b;
  }

  return best;
}

// The street network is cached in this browser for 30 days per start point, so
// repeat plots skip the download.
export async function getGraph(s, D) {
  const radius = Math.min(MAX_RADIUS, Math.round(D * RADIUS_PER_METRE + RADIUS_FLOOR));
  const key = s.lat.toFixed(CACHE_COORD_DECIMALS) + "," + s.lon.toFixed(CACHE_COORD_DECIMALS);

  if (graph && graphKey === key && graph.radius >= radius) {
    return graph;
  }

  let raw = null;

  try {
    const o = JSON.parse(localStorage.getItem(GRAPH_CACHE_KEY) || "null");

    if (o && o.key === key && o.eX && o.radius >= radius && Date.now() - o.t < GRAPH_CACHE_MS) {
      raw = o;
    }
  } catch {
    // A corrupt cache is simply ignored and refetched.
  }

  if (!raw) {
    raw = parseOverpass(await overpass(s, radius));
    raw.key = key;
    raw.radius = radius;
    raw.t = Date.now();

    try {
      localStorage.setItem(GRAPH_CACHE_KEY, JSON.stringify(raw));
    } catch (e) {
      console.warn("cache", e);
    }
  }

  status("Building street graph…");
  await sleep(GRAPH_BUILD_DELAY_MS);
  graph = buildGraph(raw);
  graph.radius = raw.radius;
  graphKey = key;

  return graph;
}

// The graph is cached between plots, so the crossing weight has to be reset on
// every plot rather than set once at build time.
export function setCrossWeight(g, mode) {
  g.xw = CROSS_WEIGHT[mode] ?? CROSS_WEIGHT.avoid;
}
