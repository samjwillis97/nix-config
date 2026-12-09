// Tests for the pure street-network logic in src/network.js: the Overpass
// flattening, graph build, Dijkstra, crossing count and local routing. The
// fixture is a synthetic 8x8 grid of residential ways on the equator, so every
// grid edge is exactly 0.001 degrees long and shortest paths are countable by
// hand.

import test from "node:test";
import assert from "node:assert/strict";

import { hav } from "../src/geo.js";
import {
  buildGraph,
  countCross,
  dijkstra,
  localRoute,
  nearest,
  parseOverpass,
} from "../src/network.js";

const GRID_ROWS = 8;
const GRID_COLS = 8;
const GRID_STEP_DEG = 0.001;
const GRID_NODES = GRID_ROWS * GRID_COLS;
const GRID_HORIZONTAL_EDGES = GRID_ROWS * (GRID_COLS - 1);
const GRID_VERTICAL_EDGES = GRID_COLS * (GRID_ROWS - 1);
const GRID_EDGES = GRID_HORIZONTAL_EDGES + GRID_VERTICAL_EDGES;
const GRID_STEP_M = hav([0, 0], [GRID_STEP_DEG, 0]);
const RESIDENTIAL_FAC = 1;
const BUSY_ROAD_X = 110;
const MAPPED_CROSSING_X = 20;

// Node ids are row-major from 1, matching the way references below.
function nodeId(row, col) {
  return row * GRID_COLS + col + 1;
}

// Builds a rows x cols grid of nodes on the equator plus one horizontal way per
// row and one vertical way per column.
function makeGrid(rows = GRID_ROWS, cols = GRID_COLS) {
  const elements = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      elements.push({
        type: "node",
        id: r * cols + c + 1,
        lat: r * GRID_STEP_DEG,
        lon: c * GRID_STEP_DEG,
      });
    }
  }

  for (let r = 0; r < rows; r++) {
    const nodes = [];

    for (let c = 0; c < cols; c++) {
      nodes.push(r * cols + c + 1);
    }
    elements.push({ type: "way", id: 1000 + r, nodes, tags: { highway: "residential" } });
  }

  for (let c = 0; c < cols; c++) {
    const nodes = [];

    for (let r = 0; r < rows; r++) {
      nodes.push(r * cols + c + 1);
    }
    elements.push({ type: "way", id: 2000 + c, nodes, tags: { highway: "residential" } });
  }

  return { elements };
}

// The parsed grid has one node per lattice point and one edge per lattice link.
test("parseOverpass flattens nodes and edges of a grid", () => {
  const raw = parseOverpass(makeGrid());

  assert.equal(raw.lat.length, GRID_NODES);
  assert.equal(raw.lon.length, GRID_NODES);
  assert.equal(raw.eA.length, GRID_EDGES);
  assert.equal(raw.eB.length, GRID_EDGES);
  assert.equal(raw.lat[nodeId(3, 4) - 1], 3 * GRID_STEP_DEG);
  assert.equal(raw.lon[nodeId(3, 4) - 1], 4 * GRID_STEP_DEG);
  assert.ok(raw.eF.every((f) => f === RESIDENTIAL_FAC));
  assert.ok(raw.eX.every((x) => x === 0));
});

// Ways that reference an unknown node or repeat one node contribute no edges.
test("parseOverpass skips missing nodes and self edges", () => {
  const json = makeGrid(2, 2);

  json.elements.push({ type: "way", id: 3000, nodes: [1, 999], tags: { highway: "residential" } });
  json.elements.push({ type: "way", id: 3001, nodes: [2, 2], tags: { highway: "residential" } });

  const raw = parseOverpass(json);

  assert.equal(raw.eA.length, 4);
});

// A footway edge that touches a primary road node pays half the road's value
// at that end, and a mapped crossing adds its own fixed cost.
test("parseOverpass prices road crossings from the busiest road at each node", () => {
  const json = {
    elements: [
      { type: "node", id: 1, lat: 0, lon: 0 },
      { type: "node", id: 2, lat: 0.001, lon: 0 },
      { type: "node", id: 3, lat: -0.001, lon: 0 },
      { type: "node", id: 5, lat: -0.002, lon: 0 },
      { type: "node", id: 6, lat: -0.003, lon: 0 },
      { type: "way", id: 10, nodes: [1, 2], tags: { highway: "primary" } },
      { type: "way", id: 11, nodes: [3, 1], tags: { highway: "footway" } },
      { type: "way", id: 12, nodes: [5, 6], tags: { highway: "footway", footway: "crossing" } },
    ],
  };
  const raw = parseOverpass(json);

  assert.equal(raw.eX[0], 0);
  assert.equal(raw.eX[1], BUSY_ROAD_X);
  assert.equal(raw.eX[2], MAPPED_CROSSING_X);
});

// All 64 grid nodes are in one component and every edge length matches hav.
test("buildGraph connects the grid and measures each edge", () => {
  const g = buildGraph(parseOverpass(makeGrid()));

  assert.equal(g.adj.length, GRID_NODES);
  assert.equal(g.main.length, GRID_NODES);
  assert.equal(g.xw, 1);

  for (let id = 0; id < GRID_EDGES; id++) {
    const a = g.eA[id];
    const b = g.eB[id];
    const expected = hav([g.lat[a], g.lon[a]], [g.lat[b], g.lon[b]]);

    assert.ok(Math.abs(g.eL[id] - expected) < 1e-9);
  }
});

// A four-node grid is below the minimum component size, so building it fails
// with the message the page shows.
test("buildGraph rejects a network that is too small", () => {
  assert.throws(
    () => buildGraph(parseOverpass(makeGrid(2, 2))),
    /Not enough mapped streets or paths here/,
  );
});

// The far corner is 14 grid edges away, whichever Manhattan path Dijkstra picks.
test("dijkstra finds the shortest corner-to-corner path", () => {
  const g = buildGraph(parseOverpass(makeGrid()));
  const src = nodeId(0, 0) - 1;
  const dst = nodeId(GRID_ROWS - 1, GRID_COLS - 1) - 1;
  const route = dijkstra(g, src, dst, new Map());
  const length = route.edges.reduce((sum, id) => sum + g.eL[id], 0);
  const hops = GRID_ROWS - 1 + (GRID_COLS - 1);

  assert.equal(route.nodes[0], src);
  assert.equal(route.nodes[route.nodes.length - 1], dst);
  assert.equal(route.nodes.length, hops + 1);
  assert.ok(Math.abs(length - hops * GRID_STEP_M) < 1e-4);
});

// Routing a node to itself returns the single node and no edges.
test("dijkstra returns a zero-length path for the same node", () => {
  const g = buildGraph(parseOverpass(makeGrid()));
  const route = dijkstra(g, 0, 0, new Map());

  assert.deepEqual(route.nodes, [0]);
  assert.deepEqual(route.edges, []);
});

// A disconnected graph has no path, so dijkstra reports null.
test("dijkstra returns null when the destination is unreachable", () => {
  const g = {
    lat: [0, 0],
    adj: [[], []],
    eA: [],
    eB: [],
    eL: new Float64Array(0),
    eF: [],
    eX: [],
    main: [],
  };

  assert.equal(dijkstra(g, 0, 1, new Map()), null);
});

// Consecutive costly edges form one crossing; a zero-cost edge splits runs, and
// only a run peaking at 100 or more counts as busy.
test("countCross groups runs of costly edges", () => {
  const g = { eX: [0, 25, 25, 0, 120, 0] };

  assert.deepEqual(countCross(g, [0, 1, 2, 3, 4, 5]), { n: 2, busy: 1 });
});

// A crossing that ends the edge list is still counted.
test("countCross counts a run at the end of the route", () => {
  assert.deepEqual(countCross({ eX: [0, 25, 25] }, [0, 1, 2]), { n: 1, busy: 0 });
});

// The busiest edge in a run decides whether the crossing is busy.
test("countCross marks a run busy by its peak", () => {
  assert.deepEqual(countCross({ eX: [20, 100, 0] }, [0, 1, 2]), { n: 1, busy: 1 });
  assert.deepEqual(countCross({ eX: [] }, []), { n: 0, busy: 0 });
});

// An out-and-back is twice the one-way length, and the coordinate list mirrors
// the way home without repeating the far turn point.
test("localRoute out-and-back doubles the one-way distance", () => {
  const g = buildGraph(parseOverpass(makeGrid()));
  const route = localRoute(
    g,
    [
      { lat: 0, lon: 0 },
      { lat: 0, lon: GRID_STEP_DEG * (GRID_COLS - 1) },
    ],
    true,
  );
  const oneWay = (GRID_COLS - 1) * GRID_STEP_M;

  assert.ok(Math.abs(route.dist - 2 * oneWay) < 1e-4);
  assert.equal(route.coords.length, 2 * GRID_COLS - 1);
  assert.deepEqual(route.coords[0], [0, 0]);
  assert.deepEqual(route.coords[route.coords.length - 1], [0, 0]);
  assert.deepEqual(route.cross, { n: 0, busy: 0 });
});

// An out-and-back whose endpoints snap to the same node has no route.
test("localRoute out-and-back fails when both ends snap together", () => {
  const g = buildGraph(parseOverpass(makeGrid()));

  assert.equal(
    localRoute(
      g,
      [
        { lat: 0, lon: 0 },
        { lat: 0, lon: 0 },
      ],
      true,
    ),
    null,
  );
});

// A three-waypoint loop leaves the start and comes back to it, so the route is
// a closed ring of edges.
test("localRoute loop closes back on the start", () => {
  const g = buildGraph(parseOverpass(makeGrid()));
  const route = localRoute(
    g,
    [
      { lat: 0, lon: 0 },
      { lat: 0, lon: GRID_STEP_DEG * (GRID_COLS - 1) },
      { lat: GRID_STEP_DEG * (GRID_ROWS - 1), lon: GRID_STEP_DEG * (GRID_COLS - 1) },
      { lat: 0, lon: 0 },
    ],
    false,
  );

  assert.ok(route.dist > 0);
  assert.deepEqual(route.coords[0], [0, 0]);
  assert.deepEqual(route.coords[route.coords.length - 1], [0, 0]);
  assert.deepEqual(route.cross, { n: 0, busy: 0 });
});

// nearest returns the lattice node for an exact point and the closest node for
// a point between nodes.
test("nearest picks the closest graph node", () => {
  const g = buildGraph(parseOverpass(makeGrid()));

  assert.equal(nearest(g, { lat: 0, lon: 0.002 }), nodeId(0, 2) - 1);
  assert.equal(nearest(g, { lat: 0.0001, lon: 0.0001 }), nodeId(0, 0) - 1);
});
