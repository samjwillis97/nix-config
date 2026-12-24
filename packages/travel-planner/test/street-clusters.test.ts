// Tests overview city clustering, stop-range formatting, and activation thresholds.
import test from "node:test";
import assert from "node:assert/strict";
import { computeDayLabels } from "../src/dayLabels.ts";
import { exampleTrip } from "../src/example.ts";
import { buildMapProjection } from "../src/geo.ts";
import {
  CLUSTER_COLLISION_GAP,
  OVERVIEW_CLUSTER_MAX_ZOOM,
  buildOverviewCityClusters,
  formatStopRange,
  layoutOverviewClusterOffsets,
  shouldShowOverviewClusters,
} from "../src/street/clusters.ts";
import type { Trip } from "../src/types.ts";

function makeTrip(parts: Partial<Pick<Trip, "days" | "entries" | "places">> = {}): Trip {
  return {
    id: "trip-clusters",
    revision: 1,
    title: "Cluster test",
    currency: "EUR",
    days: parts.days ?? [],
    entries: parts.entries ?? [],
    places: parts.places ?? [],
  };
}

test("OVERVIEW_CLUSTER_MAX_ZOOM and shouldShowOverviewClusters enforce clutter and scope gates", () => {
  assert.equal(OVERVIEW_CLUSTER_MAX_ZOOM, 7.2);
  assert.equal(shouldShowOverviewClusters("", 5.0, 20, 6), true);
  assert.equal(shouldShowOverviewClusters("", 7.19, 6, 3), true);
  // Disabled at or above zoom threshold.
  assert.equal(shouldShowOverviewClusters("", 7.2, 20, 6), false);
  assert.equal(shouldShowOverviewClusters("", 10, 20, 6), false);
  // Disabled when focusing a day or entry scope.
  assert.equal(shouldShowOverviewClusters("day-1", 4.5, 20, 6), false);
  // Disabled when trip is too small or clustering does not reduce pin count.
  assert.equal(shouldShowOverviewClusters("", 4.5, 5, 2), false);
  assert.equal(shouldShowOverviewClusters("", 4.5, 8, 8), false);
  assert.equal(shouldShowOverviewClusters("", 4.5, 8, 0), false);
});

test("formatStopRange handles empty, single, contiguous, and disjoint stop numbers", () => {
  assert.equal(formatStopRange([]), "");
  assert.equal(formatStopRange([4]), "4");
  assert.equal(formatStopRange([3, 1, 2, 2]), "1–3");
  assert.equal(formatStopRange([1, 2, 3, 45]), "1–3, 45");
  assert.equal(formatStopRange([1, 3, 5, 6, 7]), "1, 3, 5–7");
});

test("buildOverviewCityClusters produces clean city clusters across exampleTrip Paris to Istanbul", () => {
  const trip = exampleTrip();
  const projection = buildMapProjection(trip, { scopeId: "", showFlights: false });
  const dayLabels = computeDayLabels(trip);
  const clusters = buildOverviewCityClusters(trip, projection.pins, dayLabels);

  assert.equal(shouldShowOverviewClusters("", 5, projection.pins.length, clusters.length), true);
  assert.ok(
    clusters.length >= 10 && clusters.length <= 14,
    `unexpected cluster count: ${clusters.length}`,
  );

  const byCity = new Map(clusters.map((cluster) => [cluster.city, cluster]));
  const expectedCities = [
    "Paris",
    "Strasbourg",
    "Munich",
    "Salzburg",
    "Vienna",
    "Budapest",
    "Novi Sad",
    "Belgrade",
    "Niš",
    "Sofia",
    "Plovdiv",
    "Istanbul",
  ];
  for (const city of expectedCities) {
    assert.ok(
      byCity.has(city),
      `expected cluster for ${city}, got: ${clusters.map((c) => c.label).join(", ")}`,
    );
  }

  // Adjacent days in the same city merge cleanly into single clusters with contiguous stop ranges.
  assert.equal(byCity.get("Paris")?.label, "Paris · 1–3");
  assert.equal(byCity.get("Strasbourg")?.label, "Strasbourg · 4–6");
  assert.equal(byCity.get("Munich")?.label, "Munich · 7–10");
  assert.equal(byCity.get("Salzburg")?.label, "Salzburg · 11–13");
  assert.equal(byCity.get("Vienna")?.label, "Vienna · 14–17");
  assert.equal(byCity.get("Budapest")?.label, "Budapest · 18–22");
  assert.equal(byCity.get("Novi Sad")?.label, "Novi Sad · 23–25");
  assert.equal(byCity.get("Belgrade")?.label, "Belgrade · 26–29");
  assert.equal(byCity.get("Niš")?.label, "Niš · 30–33");
  assert.equal(byCity.get("Sofia")?.label, "Sofia · 34–36");
  assert.equal(byCity.get("Plovdiv")?.label, "Plovdiv · 37–40");
  assert.equal(byCity.get("Istanbul")?.label, "Istanbul · 41–48");

  // Stays and ideas attach to their city clusters, and bounds always enclose cluster center.
  assert.ok((byCity.get("Paris")?.stayCount ?? 0) >= 1);
  assert.ok((byCity.get("Paris")?.ideaCount ?? 0) >= 1);
  assert.ok((byCity.get("Vienna")?.stayCount ?? 0) >= 1);
  assert.ok((byCity.get("Istanbul")?.stayCount ?? 0) >= 1);
  for (const cluster of clusters) {
    const [[minLon, minLat], [maxLon, maxLat]] = cluster.bounds;
    assert.ok(minLon <= cluster.lon && cluster.lon <= maxLon, `${cluster.city} lon out of bounds`);
    assert.ok(minLat <= cluster.lat && cluster.lat <= maxLat, `${cluster.city} lat out of bounds`);
    assert.ok(cluster.primaryEntryId !== "");
    assert.ok(cluster.entryIds.includes(cluster.primaryEntryId));
  }
});

test("buildOverviewCityClusters formats single-stop and stay/idea-only clusters cleanly", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Strasbourg" },
      { id: "d2", title: "Day 2 · Lyon" },
    ],
    places: [
      { id: "p1", name: "Cathedral", lat: 48.5819, lon: 7.751 },
      { id: "p2", name: "Hotel Lyon", lat: 45.764, lon: 4.8357 },
      { id: "p3", name: "Bouchon", lat: 45.765, lon: 4.836 },
    ],
    entries: [
      { id: "e1", kind: "visit", title: "Cathedral", dayId: "d1", placeId: "p1" },
      { id: "e2", kind: "stay", title: "Hotel Lyon", dayId: "d2", placeId: "p2" },
      { id: "e3", kind: "meal", title: "Bouchon", dayId: "d2", placeId: "p3", isIdea: true },
    ],
  });
  const projection = buildMapProjection(trip, { scopeId: "" });
  const clusters = buildOverviewCityClusters(trip, projection.pins, computeDayLabels(trip));
  assert.equal(clusters.length, 2);

  const strasbourg = clusters.find((c) => c.city === "Strasbourg");
  assert.equal(strasbourg?.label, "Strasbourg · 1");
  assert.equal(strasbourg?.stopRange, "1");
  assert.equal(strasbourg?.stopCount, 1);

  const lyon = clusters.find((c) => c.city === "Lyon");
  assert.equal(lyon?.label, "Lyon");
  assert.equal(lyon?.stopRange, "");
  assert.equal(lyon?.stopCount, 0);
  assert.equal(lyon?.stayCount, 1);
  assert.equal(lyon?.ideaCount, 1);
});

test("buildOverviewCityClusters separates cities >35 km apart and keeps antimeridian bounds tight", () => {
  const trip = makeTrip({
    days: [{ id: "d1", title: "Day 1 · Pacific" }],
    places: [
      { id: "p1", name: "Taveuni East", lat: -16.8, lon: 179.95 },
      { id: "p2", name: "Rabi Island", lat: -16.82, lon: -179.98 },
      { id: "p3", name: "Suva", lat: -18.14, lon: 178.44 },
    ],
    entries: [
      { id: "e1", kind: "visit", title: "Taveuni East", dayId: "d1", placeId: "p1" },
      { id: "e2", kind: "visit", title: "Rabi Island", dayId: "d1", placeId: "p2" },
      { id: "e3", kind: "visit", title: "Suva", dayId: "d1", placeId: "p3" },
    ],
  });
  const projection = buildMapProjection(trip, { scopeId: "" });
  const clusters = buildOverviewCityClusters(trip, projection.pins, computeDayLabels(trip));
  assert.equal(clusters.length, 2);
  const datelineCluster = clusters.find((c) => c.stopCount === 2)!;
  const [[minLon], [maxLon]] = datelineCluster.bounds;
  assert.ok(
    maxLon - minLon < 1,
    `expected tight antimeridian cluster span, got ${maxLon - minLon}`,
  );
});

test("layoutOverviewClusterOffsets separates colliding corridor pills deterministically within safe bounds", () => {
  assert.deepEqual(layoutOverviewClusterOffsets([], { width: 800, height: 600 }), []);

  // Simulate dense Central Europe / Balkans corridor pills at 1440x900 desktop map pane (~720x840).
  const items = [
    { id: "strasbourg", x: 250, y: 260, width: 108, height: 22 },
    { id: "munich", x: 295, y: 270, width: 92, height: 22 },
    { id: "salzburg", x: 315, y: 275, width: 102, height: 22 },
    { id: "vienna", x: 345, y: 268, width: 92, height: 22 },
    { id: "novi-sad", x: 405, y: 315, width: 102, height: 22 },
    { id: "belgrade", x: 418, y: 325, width: 104, height: 22 },
    { id: "nis", x: 445, y: 355, width: 78, height: 22 },
    { id: "sofia", x: 468, y: 372, width: 88, height: 22 },
    { id: "plovdiv", x: 488, y: 382, width: 94, height: 22 },
  ];
  const viewport = { width: 720, height: 840 };
  const offsets = layoutOverviewClusterOffsets(items, viewport);
  assert.deepEqual(layoutOverviewClusterOffsets(items, viewport), offsets);
  assert.equal(offsets.length, items.length);

  // First pill keeps exact anchor position when inside safe bounds.
  assert.equal(offsets[0]?.dx, 0);
  assert.equal(offsets[0]?.dy, 0);

  const rects = items.map((item, idx) => {
    const off = offsets[idx]!;
    return {
      id: item.id,
      left: item.x + off.dx - item.width / 2,
      right: item.x + off.dx + item.width / 2,
      top: item.y + off.dy - item.height / 2,
      bottom: item.y + off.dy + item.height / 2,
    };
  });
  for (let i = 0; i < rects.length; i += 1) {
    const a = rects[i]!;
    assert.ok(
      a.left >= 16 - 0.5 && a.right <= viewport.width - 64 + 0.5,
      `${a.id} x out of safe bounds`,
    );
    assert.ok(
      a.top >= 76 - 0.5 && a.bottom <= viewport.height - 68 + 0.5,
      `${a.id} y out of safe bounds`,
    );
    for (let j = i + 1; j < rects.length; j += 1) {
      const b = rects[j]!;
      const overlapW =
        Math.min(a.right + CLUSTER_COLLISION_GAP, b.right) -
        Math.max(a.left - CLUSTER_COLLISION_GAP, b.left);
      const overlapH =
        Math.min(a.bottom + CLUSTER_COLLISION_GAP, b.bottom) -
        Math.max(a.top - CLUSTER_COLLISION_GAP, b.top);
      assert.ok(
        overlapW <= 0 || overlapH <= 0,
        `${a.id} and ${b.id} overlap (${overlapW}x${overlapH})`,
      );
    }
  }
});

test("layoutOverviewClusterOffsets clamps edge pills inside viewport safe margins", () => {
  const viewport = {
    width: 360,
    height: 300,
    padding: { top: 76, right: 64, bottom: 68, left: 16 },
  };
  const offsets = layoutOverviewClusterOffsets(
    [
      { id: "left-top", x: 10, y: 20, width: 80, height: 22 },
      { id: "right-bottom", x: 355, y: 290, width: 90, height: 22 },
    ],
    viewport,
  );
  const aLeft = 10 + offsets[0]!.dx - 40;
  const aTop = 20 + offsets[0]!.dy - 11;
  assert.ok(aLeft >= 15.5, `left edge ${aLeft}`);
  assert.ok(aTop >= 75.5, `top edge ${aTop}`);

  const bRight = 355 + offsets[1]!.dx + 45;
  const bBottom = 290 + offsets[1]!.dy + 11;
  assert.ok(bRight <= 360 - 63.5, `right edge ${bRight}`);
  assert.ok(bBottom <= 300 - 67.5, `bottom edge ${bBottom}`);
});
