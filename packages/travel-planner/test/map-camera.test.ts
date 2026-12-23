// Tests map camera refit policy: fit on open, first location, and flight visibility only.
import test from "node:test";
import assert from "node:assert/strict";
import { shouldFitMapCamera } from "../src/geo.ts";

// Initial open always fits; later data edits preserve the camera unless the map becomes located.
test("map camera fits on open and on first located stop after an empty map", () => {
  assert.equal(
    shouldFitMapCamera(null, { hasLocations: false, flights: false }),
    true,
  );
  assert.equal(
    shouldFitMapCamera(null, { hasLocations: true, flights: false }),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: false, flights: false },
      { hasLocations: true, flights: false },
    ),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: false, flights: false },
      { hasLocations: false, flights: false },
    ),
    false,
  );
});

// Adding, removing, reordering, or moving locations must not refit an already located map.
test("map camera ignores stop and geometry changes after the map has locations", () => {
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: false },
      { hasLocations: true, flights: false },
    ),
    false,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: false },
      { hasLocations: false, flights: false },
    ),
    false,
  );
});

// Toggling flight visibility is an explicit reframe request.
test("map camera fits whenever flight visibility changes", () => {
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: false },
      { hasLocations: true, flights: true },
    ),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: true, flights: true },
      { hasLocations: true, flights: false },
    ),
    true,
  );
  assert.equal(
    shouldFitMapCamera(
      { hasLocations: false, flights: false },
      { hasLocations: false, flights: true },
    ),
    true,
  );
});
