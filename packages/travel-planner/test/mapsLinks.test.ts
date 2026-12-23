// Tests pure maps-link helpers: distance, travel estimates, formatting, Google/Apple links and mode labels.
import test from "node:test";
import assert from "node:assert/strict";
import type { Mode } from "../src/types.ts";
import {
  AREA_PALETTE,
  DAY_PALETTE,
  appleLegUrl,
  applePlaceUrl,
  distanceKm,
  entryEmoji,
  estimateLegMinutes,
  formatDistance,
  formatDurationMin,
  googleLegUrl,
  googlePlaceUrl,
  legColor,
  legDash,
  modeEmoji,
  modeLabel,
} from "../src/mapsLinks.ts";

function approx(actual: number, expected: number, epsilon = 1e-3): void {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `expected ${actual} to be within ${epsilon} of ${expected}`,
  );
}

// Haversine distance matches known city pairs, wraps the dateline, and treats a point as zero distance.
test("distanceKm computes great-circle kilometers across cities and the dateline", () => {
  approx(
    distanceKm({ lat: 48.8566, lon: 2.3522 }, { lat: 45.764, lon: 4.8357 }),
    392.3,
    1,
  );
  approx(
    distanceKm({ lat: 51.5074, lon: -0.1278 }, { lat: 40.7128, lon: -74.006 }),
    5570,
    10,
  );
  approx(distanceKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 }), 222.4, 1);
  approx(
    distanceKm({ lat: 0, lon: 179 }, { lat: 0, lon: -179 }),
    distanceKm({ lat: 0, lon: 179 }, { lat: 0, lon: 181 }),
    1e-9,
  );
  assert.equal(distanceKm({ lat: 10, lon: 10 }, { lat: 10, lon: 10 }), 0);
});

// Speed table maps each mode to its expected travel time and flight adds a boarding buffer.
test("estimateLegMinutes applies per-mode speeds and a flight buffer", () => {
  assert.equal(estimateLegMinutes(5, "walk"), 60);
  assert.equal(estimateLegMinutes(15, "cycle"), 60);
  assert.equal(estimateLegMinutes(45, "bus"), 60);
  assert.equal(estimateLegMinutes(60, "drive"), 60);
  assert.equal(estimateLegMinutes(30, "ferry"), 60);
  assert.equal(estimateLegMinutes(90, "train"), 60);
  assert.equal(estimateLegMinutes(750, "flight"), 120);
  assert.equal(estimateLegMinutes(50, "other"), 60);
  assert.equal(estimateLegMinutes(-10, "walk"), 0);
  assert.equal(estimateLegMinutes(0, "flight"), 60);
  approx(estimateLegMinutes(398, "train"), 265.33, 0.05);
  assert.equal(estimateLegMinutes(Number.NaN, "drive"), 0);
});

// Distance formatting switches from meters to one-decimal kilometers to whole kilometers.
test("formatDistance formats meters and kilometers compactly", () => {
  assert.equal(formatDistance(0), "0 m");
  assert.equal(formatDistance(-1), "0 m");
  assert.equal(formatDistance(0.45), "450 m");
  assert.equal(formatDistance(0.999), "999 m");
  assert.equal(formatDistance(1), "1 km");
  assert.equal(formatDistance(3.2), "3.2 km");
  assert.equal(formatDistance(3.24), "3.2 km");
  assert.equal(formatDistance(12.36), "12.4 km");
  assert.equal(formatDistance(100), "100 km");
  assert.equal(formatDistance(312.4), "312 km");
});

// Duration formatting rounds to minutes and omits zero remainder in hour strings.
test("formatDurationMin formats minutes and hours compactly", () => {
  assert.equal(formatDurationMin(0), "0 min");
  assert.equal(formatDurationMin(-5), "0 min");
  assert.equal(formatDurationMin(25), "25 min");
  assert.equal(formatDurationMin(59.6), "1h");
  assert.equal(formatDurationMin(80), "1h 20m");
  assert.equal(formatDurationMin(120), "2h");
  assert.equal(formatDurationMin(265.33), "4h 25m");
});

// Place links pin coordinates and safely encode optional labels for both map providers.
test("googlePlaceUrl and applePlaceUrl encode coordinates and labels", () => {
  assert.equal(
    googlePlaceUrl(48.8566, 2.3522),
    "https://www.google.com/maps/search/?api=1&query=48.8566%2C2.3522",
  );
  assert.equal(
    googlePlaceUrl(48.8566, 2.3522, "Louvre Museum"),
    "https://www.google.com/maps/search/?api=1&query=Louvre%20Museum%2048.8566%2C2.3522",
  );
  assert.equal(
    googlePlaceUrl(10, 190),
    "https://www.google.com/maps/search/?api=1&query=10%2C190",
  );

  assert.equal(
    applePlaceUrl(48.8566, 2.3522),
    "https://maps.apple.com/?ll=48.8566,2.3522",
  );
  assert.equal(
    applePlaceUrl(48.8566, 2.3522, "Café & Bar"),
    "https://maps.apple.com/?ll=48.8566,2.3522&q=Caf%C3%A9%20%26%20Bar",
  );
});

// Leg links include provider-specific travel modes for walk, drive and transit journeys.
test("googleLegUrl maps modes to travelmode and coordinates", () => {
  const from = { lat: 48.8566, lon: 2.3522 };
  const to = { lat: 45.764, lon: 4.8357 };
  const base =
    "https://www.google.com/maps/dir/?api=1&origin=48.8566,2.3522&destination=45.764,4.8357";
  assert.equal(googleLegUrl(from, to, "walk"), `${base}&travelmode=walking`);
  assert.equal(googleLegUrl(from, to, "cycle"), `${base}&travelmode=bicycling`);
  assert.equal(googleLegUrl(from, to, "drive"), `${base}&travelmode=driving`);
  assert.equal(googleLegUrl(from, to, "bus"), `${base}&travelmode=transit`);
  assert.equal(googleLegUrl(from, to, "train"), `${base}&travelmode=transit`);
  assert.equal(googleLegUrl(from, to, "ferry"), `${base}&travelmode=transit`);
  assert.equal(googleLegUrl(from, to, "flight"), base);
  assert.equal(googleLegUrl(from, to, "other"), base);
});

// Apple directions links map walking to w, driving to d, and transit modes to r.
test("appleLegUrl maps modes to dirflg and coordinates", () => {
  const from = { lat: 48.8566, lon: 2.3522 };
  const to = { lat: 45.764, lon: 4.8357 };
  const base =
    "https://maps.apple.com/?saddr=48.8566,2.3522&daddr=45.764,4.8357";
  assert.equal(appleLegUrl(from, to, "walk"), `${base}&dirflg=w`);
  assert.equal(appleLegUrl(from, to, "drive"), `${base}&dirflg=d`);
  assert.equal(appleLegUrl(from, to, "bus"), `${base}&dirflg=r`);
  assert.equal(appleLegUrl(from, to, "train"), `${base}&dirflg=r`);
  assert.equal(appleLegUrl(from, to, "ferry"), `${base}&dirflg=r`);
  assert.equal(appleLegUrl(from, to, "flight"), base);
  assert.equal(appleLegUrl(from, to, "other"), base);
  // Apple Maps URL scheme has no cycling dirflg, so cycle keeps the plain route.
  assert.equal(appleLegUrl(from, to, "cycle"), base);
});

// Every mode exposes a stable emoji and human label for leg popovers.
test("modeEmoji and modeLabel cover every travel mode", () => {
  const expected: Array<[Mode, string, string]> = [
    ["walk", "🚶", "Walk"],
    ["cycle", "🚲", "Cycle"],
    ["drive", "🚗", "Drive"],
    ["train", "🚆", "Train"],
    ["flight", "✈️", "Flight"],
    ["ferry", "⛴️", "Ferry"],
    ["bus", "🚌", "Bus"],
    ["other", "🧭", "Other"],
  ];
  for (const [mode, emoji, label] of expected) {
    assert.equal(modeEmoji(mode), emoji);
    assert.equal(modeLabel(mode), label);
  }
});

// Shared cartographic styles give every travel mode a distinct color and dash pattern.
test("legColor and legDash cover every travel mode", () => {
  const expected: Array<[Mode, string, string | undefined]> = [
    ["walk", "#1f7a5c", "2 6"],
    ["cycle", "#0f766e", "6 5"],
    ["drive", "#334155", undefined],
    ["train", "#2456a6", "10 4 2 4"],
    ["bus", "#b45309", "8 5"],
    ["ferry", "#0369a1", "12 7"],
    ["flight", "#6d4996", "4 7"],
    ["other", "#52525b", "6 6"],
  ];
  for (const [mode, color, dash] of expected) {
    assert.equal(legColor(mode), color);
    assert.equal(legDash(mode), dash);
  }
  assert.equal(legDash("drive"), undefined);
});

// Area and day palettes each provide eight distinct hues for map coloring.
test("AREA_PALETTE and DAY_PALETTE each hold eight unique hues", () => {
  assert.equal(AREA_PALETTE.length, 8);
  assert.equal(DAY_PALETTE.length, 8);
  assert.equal(new Set(AREA_PALETTE).size, 8);
  assert.equal(new Set(DAY_PALETTE).size, 8);
  assert.deepEqual(AREA_PALETTE, [
    "#0d9488",
    "#d97706",
    "#e11d48",
    "#4f46e5",
    "#15803d",
    "#7c3aed",
    "#0284c7",
    "#c2410c",
  ]);
});

// Entry kinds map to pin glyphs while legs borrow their transport mode's emoji.
test("entryEmoji maps kinds and delegates legs to modeEmoji", () => {
  assert.equal(entryEmoji("visit"), "📍");
  assert.equal(entryEmoji("meal"), "🍽️");
  assert.equal(entryEmoji("stay"), "🏨");
  assert.equal(entryEmoji("note"), "📝");
  assert.equal(entryEmoji("group"), "🔀");
  assert.equal(entryEmoji("leg", "cycle"), "🚲");
  assert.equal(entryEmoji("leg", "walk"), "🚶");
  assert.equal(entryEmoji("leg"), "🧭");
  assert.equal(entryEmoji("unknown"), "📍");
});
