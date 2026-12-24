// Tests overview city clustering, stop-range formatting, and activation thresholds.
import test from "node:test";
import assert from "node:assert/strict";
import { computeDayLabels } from "../src/dayLabels.ts";
import { exampleTrip } from "../src/example.ts";
import { buildMapProjection } from "../src/geo.ts";
import {
  OVERVIEW_CLUSTER_MAX_ZOOM,
  buildOverviewCityClusters,
  formatStopRange,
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
