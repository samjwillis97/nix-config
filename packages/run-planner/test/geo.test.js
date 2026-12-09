// Tests for the spherical helpers in src/geo.js. Expected values are derived
// from the original inline-script formulas: a degree of arc is R*pi/180, a
// destination is the forward geodesic formula, and resample walks each segment
// in fixed metre steps, keeping the final vertex.

import test from "node:test";
import assert from "node:assert/strict";

import { R, deg, dest, hav, rad, resample } from "../src/geo.js";

const DEGREE_M = (R * Math.PI) / 180;
const TOLERANCE_M = 1e-6;

// One degree of arc is R*pi/180 metres; the identity pair is zero.
test("hav measures a degree of arc on the equator", () => {
  assert.ok(Math.abs(hav([0, 0], [0, 1]) - DEGREE_M) < TOLERANCE_M);
  assert.ok(Math.abs(hav([0, 1], [0, 0]) - DEGREE_M) < TOLERANCE_M);
  assert.equal(hav([12.5, 34.5], [12.5, 34.5]), 0);
});

// A thousandth of a degree of latitude is the grid step the network tests use.
test("hav on a small latitude step matches the arc formula", () => {
  const step = hav([0, 0], [0.001, 0]);

  assert.ok(Math.abs(step - DEGREE_M / 1000) < TOLERANCE_M);
});

// rad and deg are exact inverses.
test("rad and deg round-trip", () => {
  assert.ok(Math.abs(deg(rad(123.456)) - 123.456) < 1e-12);
  assert.equal(rad(180), Math.PI);
});

// Due north from the equator by 1 km lands at 1000/R radians of latitude.
test("dest due north moves only latitude", () => {
  const p = dest({ lat: 0, lon: 0 }, 0, 1000);

  assert.ok(Math.abs(p.lat - deg(1000 / R)) < 1e-12);
  assert.ok(Math.abs(p.lon) < 1e-12);
});

// Due east from the equator by 1 km lands at 1000/R radians of longitude.
test("dest due east moves only longitude on the equator", () => {
  const p = dest({ lat: 0, lon: 0 }, 90, 1000);

  assert.ok(Math.abs(p.lon - deg(1000 / R)) < 1e-12);
  assert.ok(Math.abs(p.lat) < 1e-12);
});

// dest and hav agree: the destination is exactly the asked distance away.
test("hav of a dest point is the distance asked for", () => {
  const p = dest({ lat: -32.927, lon: 151.77 }, 37, 1234);

  assert.ok(Math.abs(hav([-32.927, 151.77], [p.lat, p.lon]) - 1234) < 1e-6);
});

// A straight 0.001-degree segment is 111.19 m; 50 m steps give points at 50 m
// and 100 m, then the final vertex carries the full segment length.
test("resample emits fixed steps and keeps the final vertex", () => {
  const line = [
    [0, 0],
    [0, 0.001],
  ];
  const total = hav(line[0], line[1]);
  const out = resample(line, 50);

  assert.equal(out.length, 4);
  assert.deepEqual(
    out.map((o) => o.d),
    [0, 50, 100, total],
  );
  assert.deepEqual(out[0].p, [0, 0]);
  assert.deepEqual(out[3].p, [0, 0.001]);
  assert.ok(Math.abs(out[1].p[1] - 0.001 * (50 / total)) < 1e-12);
});

// A step longer than the segment leaves only the two vertices.
test("resample keeps only endpoints when the step exceeds the segment", () => {
  const line = [
    [0, 0],
    [0, 0.001],
  ];
  const out = resample(line, 1000);

  assert.equal(out.length, 2);
  assert.equal(out[0].d, 0);
  assert.ok(Math.abs(out[1].d - hav(line[0], line[1])) < TOLERANCE_M);
});
