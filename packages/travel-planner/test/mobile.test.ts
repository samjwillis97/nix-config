// Unit tests for mobile Field Notebook helpers: defaultMobileTab, buildMobileMapCards,
// resolveMobileSyncTone, and buildQuickCapturePreview.
import test from "node:test";
import assert from "node:assert/strict";
import { computeDayLabels } from "../src/dayLabels.ts";
import { exampleTrip } from "../src/example.ts";
import { buildMapProjection, type ProjectedPin } from "../src/geo.ts";
import { propose } from "../src/model.ts";
import { buildOverviewCityClusters } from "../src/street/clusters.ts";
import { resolveMobileSyncTone } from "../src/mobile/MobileChrome.ts";
import { buildQuickCapturePreview } from "../src/mobile/QuickCaptureSheet.ts";
import { buildMobileMapCards, defaultMobileTab } from "../src/mobile/types.ts";
import type { Trip } from "../src/types.ts";

function makeTrip(parts: Partial<Trip> = {}): Trip {
  return {
    id: parts.id ?? "trip-mobile-test",
    revision: parts.revision ?? 1,
    title: parts.title ?? "Mobile test trip",
    currency: parts.currency ?? "EUR",
    ...(parts.startDate !== undefined ? { startDate: parts.startDate } : {}),
    days: parts.days ?? [],
    entries: parts.entries ?? [],
    places: parts.places ?? [],
  };
}

function makePin(overrides: Partial<ProjectedPin> = {}): ProjectedPin {
  return {
    id: overrides.id ?? "pin-1",
    entryId: overrides.entryId ?? "entry-1",
    placeId: overrides.placeId ?? "place-1",
    label: overrides.label ?? "Louvre",
    title: overrides.title ?? "Louvre Museum",
    dayId: overrides.dayId,
    role: overrides.role ?? "stop",
    number: overrides.number,
    inScope: overrides.inScope ?? true,
    lat: overrides.lat ?? 48.8606,
    lon: overrides.lon ?? 2.3376,
    x: overrides.x ?? 500,
    y: overrides.y ?? 250,
    visitIds: overrides.visitIds ?? [overrides.entryId ?? "entry-1"],
    color: overrides.color,
  };
}

test("defaultMobileTab returns today for matching date or spanning range, otherwise plan", () => {
  // Exact explicit day date match.
  const exact = makeTrip({
    days: [
      { id: "d1", title: "Day 1", date: "2026-06-10" },
      { id: "d2", title: "Day 2", date: "2026-06-11" },
    ],
  });
  assert.equal(defaultMobileTab(exact, "2026-06-10"), "today");
  assert.equal(defaultMobileTab(exact, "2026-06-09"), "plan");
  assert.equal(defaultMobileTab(exact, "2026-06-12"), "plan");

  // Multi-day trip range spanning today even when the middle day has no explicit date.
  const spanning = makeTrip({
    days: [
      { id: "d1", title: "Day 1", date: "2026-06-10" },
      { id: "d2", title: "Day 2" },
      { id: "d3", title: "Day 3", date: "2026-06-14" },
    ],
  });
  assert.equal(defaultMobileTab(spanning, "2026-06-12"), "today");
  assert.equal(defaultMobileTab(spanning, "2026-06-15"), "plan");

  // Derived dates from trip.startDate.
  const derived = makeTrip({
    startDate: "2026-07-01",
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
      { id: "d3", title: "Day 3" },
    ],
  });
  assert.equal(defaultMobileTab(derived, "2026-07-02"), "today");
  assert.equal(defaultMobileTab(derived, "2026-07-05"), "plan");

  // Undated trip defaults to plan.
  const undated = makeTrip({
    days: [{ id: "d1", title: "Day 1" }],
  });
  assert.equal(defaultMobileTab(undated, "2026-06-10"), "plan");

  // Empty trip or invalid todayIso defaults to plan.
  assert.equal(defaultMobileTab(makeTrip(), "2026-06-10"), "plan");
  assert.equal(defaultMobileTab(exact, ""), "plan");

  // Bucket days with today's date do not trigger Today mode.
  const bucketOnly = makeTrip({
    days: [{ id: "b1", title: "Ideas", kind: "bucket", date: "2026-06-10" }],
  });
  assert.equal(defaultMobileTab(bucketOnly, "2026-06-10"), "plan");
});

test("buildMobileMapCards returns city cluster cards in overview mode", () => {
  const trip = exampleTrip();
  const projection = buildMapProjection(trip, { scopeId: "", showFlights: false });
  const dayLabels = computeDayLabels(trip);
  const clusters = buildOverviewCityClusters(trip, projection.pins, dayLabels);

  const cards = buildMobileMapCards(trip, "", clusters, projection.pins);
  assert.equal(cards.length, clusters.length);
  assert.ok(cards.every((card) => card.kind === "cluster"));

  const paris = cards.find((card) => card.title.startsWith("Paris"));
  assert.ok(paris !== undefined);
  assert.equal(paris.title, "Paris · 1–3");
  assert.equal(paris.badge, "1–3");
  assert.ok(paris.subtitle.includes("3 stops"));
  assert.ok(paris.clusterId !== undefined);
  assert.ok(paris.dayId !== undefined);
  assert.ok(paris.entryId !== undefined);
});

test("buildMobileMapCards returns route-ordered stop cards when day-scoped or unclustered", () => {
  const trip = makeTrip({
    days: [
      { id: "d1", title: "Day 1 · Paris" },
      { id: "d2", title: "Day 2 · Lyon" },
    ],
  });
  const pins: ProjectedPin[] = [
    makePin({
      id: "idea-1",
      entryId: "e-idea",
      title: "Bookshop",
      label: "Shakespeare & Co",
      dayId: "d1",
      role: "idea",
      inScope: true,
    }),
    makePin({
      id: "stop-2",
      entryId: "e-2",
      title: "Dinner",
      label: "Bouillon Chartier",
      dayId: "d1",
      role: "stop",
      number: 2,
      inScope: true,
    }),
    makePin({
      id: "stay-1",
      entryId: "e-stay",
      title: "Hotel",
      label: "Hotel Fabric",
      dayId: "d1",
      role: "stay",
      inScope: true,
    }),
    makePin({
      id: "stop-1",
      entryId: "e-1",
      title: "Louvre",
      label: "Louvre Museum",
      dayId: "d1",
      role: "stop",
      number: 1,
      inScope: true,
    }),
    makePin({
      id: "other-day",
      entryId: "e-lyon",
      title: "Basilica",
      label: "Lyon",
      dayId: "d2",
      role: "stop",
      number: 3,
      inScope: false,
    }),
    makePin({
      id: "inactive",
      entryId: "e-alt",
      title: "Alt hotel",
      label: "Alt hotel",
      dayId: "d1",
      role: "option-inactive",
      inScope: true,
    }),
  ];

  const scoped = buildMobileMapCards(trip, "d1", [], pins);
  assert.deepEqual(
    scoped.map((card) => card.id),
    ["stop-1", "stop-2", "stay-1", "idea-1"],
  );
  assert.equal(scoped[0]?.badge, "1");
  assert.equal(scoped[1]?.badge, "2");
  assert.equal(scoped[2]?.badge, "Stay");
  assert.equal(scoped[3]?.badge, "Idea");
  assert.ok(scoped.every((card) => card.kind === "stop"));
  assert.ok(scoped[0]?.subtitle.includes("Day 1 · Paris"));

  // Empty trip returns no cards.
  assert.deepEqual(buildMobileMapCards(makeTrip(), "", [], []), []);
});

test("resolveMobileSyncTone enforces silent-confidence sync dot states", () => {
  assert.equal(resolveMobileSyncTone(false, "synced", 0, 3), "hidden");
  assert.equal(resolveMobileSyncTone(true, "local", 0, 0), "hidden");
  assert.equal(resolveMobileSyncTone(true, "synced", 0, 1), "hidden");
  assert.equal(resolveMobileSyncTone(true, "synced", 0, 2), "synced");
  assert.equal(resolveMobileSyncTone(true, "synced", 1, 1), "synced");
  assert.equal(resolveMobileSyncTone(true, "connecting", 0, 1), "syncing");
  assert.equal(resolveMobileSyncTone(true, "offline", 2, 1), "offline");
  assert.equal(resolveMobileSyncTone(true, "error", 0, 1), "error");
});

test("buildQuickCapturePreview parses natural text and emits valid actions", () => {
  const trip = makeTrip({
    currency: "EUR",
    days: [{ id: "d1", title: "Day 1 · Paris" }],
    places: [
      {
        id: "p-bouillon",
        name: "Bouillon Chartier",
        address: "7 Rue du Faubourg Montmartre",
        lat: 48.8719,
        lon: 2.3431,
      },
    ],
  });

  let nextId = 1;
  const preview = buildQuickCapturePreview(
    trip,
    {
      text: "19:30 Dinner @Bouillon Chartier €32 90m",
      dayId: "d1",
      kindOverride: "",
      isIdea: false,
    },
    { refDate: new Date("2026-06-10T10:00:00Z"), makeId: () => `id-${nextId++}` },
  );

  assert.equal(preview.kind, "meal");
  assert.equal(preview.time, "19:30");
  assert.equal(preview.durationMin, 90);
  assert.equal(preview.costMinor, 3200);
  assert.equal(preview.costCurrency, "EUR");
  assert.equal(preview.place?.id, "p-bouillon");
  assert.ok(preview.badges.some((b) => b.label === "19:30"));
  assert.ok(preview.badges.some((b) => b.label === "Bouillon Chartier"));
  assert.ok(preview.badges.some((b) => b.tone === "cost"));

  const updated = propose(trip, {
    tripId: trip.id,
    revision: trip.revision,
    actions: preview.actions,
  });
  assert.equal(updated.entries.length, 1);
  assert.equal(updated.entries[0]?.placeId, "p-bouillon");
  assert.equal(updated.entries[0]?.dayId, "d1");

  // Stay override and idea flag.
  const stayIdea = buildQuickCapturePreview(
    trip,
    {
      text: "Hotel Fabric",
      dayId: "d1",
      kindOverride: "stay",
      isIdea: true,
    },
    { makeId: () => `id-${nextId++}` },
  );
  assert.equal(stayIdea.kind, "stay");
  assert.equal(stayIdea.isIdea, true);
  assert.ok(stayIdea.badges.some((b) => b.label === "Stay"));
  assert.ok(stayIdea.badges.some((b) => b.label === "Idea"));
});
