import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { exampleTrip } from "../src/example.ts";
import { isTransitDay } from "../src/dayLabels.ts";
import type { Day, Entry, Trip } from "../src/types.ts";

// Stub CSS imports so TravelDay.ts can be exercised directly in Node.
registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith(".css")) {
      return { format: "module", source: "", shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { defaultDayId } = await import("../src/TravelDay.ts");

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(TEST_DIR, "..");

function makeTrip(days: Day[], entries: Entry[] = []): Trip {
  return {
    id: "trip-td-test",
    revision: 0,
    title: "Test trip",
    currency: "EUR",
    days,
    entries,
    places: [],
  };
}

test("defaultDayId picks Day 1 · Paris instead of Before · Sydney → Paris on undated example trip", () => {
  const trip = exampleTrip();
  assert.equal(trip.days[0]?.title, "Before · Sydney → Paris");
  assert.equal(isTransitDay(trip, trip.days[0]!), true);
  assert.equal(trip.days[1]?.title, "Day 1 · Paris");
  assert.equal(isTransitDay(trip, trip.days[1]!), false);
  assert.equal(defaultDayId(trip, "2026-12-24"), trip.days[1]!.id);
});

test("defaultDayId picks the day matching todayIso even if it is a transit day", () => {
  const trip = makeTrip([
    { id: "before", title: "Before · Sydney → Paris", date: "2026-06-01" },
    { id: "d1", title: "Day 1 · Paris", date: "2026-06-02" },
    { id: "d2", title: "Day 2 · Lyon", date: "2026-06-03" },
  ]);
  assert.equal(defaultDayId(trip, "2026-06-01"), "before");
  assert.equal(defaultDayId(trip, "2026-06-03"), "d2");
});

test("defaultDayId skips bucket and transit days when no day matches todayIso", () => {
  const trip = makeTrip([
    { id: "ideas", title: "Ideas", kind: "bucket" },
    { id: "fly", title: "Flight to Tokyo" },
    { id: "d1", title: "Day 1 · Tokyo" },
  ]);
  assert.equal(defaultDayId(trip, "2026-06-01"), "d1");
});

test("defaultDayId falls back to first scheduled day when all scheduled days are transit", () => {
  const trip = makeTrip([
    { id: "ideas", title: "Ideas", kind: "bucket" },
    { id: "before", title: "Before · Fly out" },
    { id: "after", title: "After · Fly home" },
  ]);
  assert.equal(defaultDayId(trip, "2026-06-01"), "before");
});

test("defaultDayId returns empty string when there are no scheduled days", () => {
  assert.equal(defaultDayId(makeTrip([]), "2026-06-01"), "");
  assert.equal(
    defaultDayId(makeTrip([{ id: "ideas", title: "Ideas", kind: "bucket" }]), "2026-06-01"),
    "",
  );
});

test("index.html sets viewport-fit=cover and interactive-widget=resizes-content", () => {
  const html = readFileSync(join(PKG_ROOT, "index.html"), "utf8");
  assert.match(html, /name="viewport"[^>]*viewport-fit=cover/);
  assert.match(html, /name="viewport"[^>]*interactive-widget=resizes-content/);
});

test("travel-day.css keeps .td-shell as a locked flex column on mobile", () => {
  const css = readFileSync(join(PKG_ROOT, "src/travel-day.css"), "utf8");
  const mobileBlock = css.slice(css.indexOf("@media (max-width: 800px)"));
  assert.match(mobileBlock, /\.td-shell\s*\{[^}]*overflow:\s*hidden/);
  assert.match(mobileBlock, /\.td-scroll\s*\{[^}]*flex:\s*1\s+1\s+0/);
  assert.match(mobileBlock, /\.td-scroll\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(mobileBlock, /\.td-impromptu__input\s*\{[^}]*font-size:\s*16px/);
});

test("drawer.css enforces grabber, 16px form controls, and 44px touch targets on mobile", () => {
  const css = readFileSync(join(PKG_ROOT, "src/drawer.css"), "utf8");
  const mobileBlock = css.slice(css.indexOf("@media (max-width: 800px)"));
  assert.match(mobileBlock, /\.wb-drawer__grabber\s*\{[^}]*display:\s*block/);
  assert.match(mobileBlock, /\.wb-drawer input[\s\S]*?font-size:\s*16px/);
  assert.match(mobileBlock, /\.wb-drawer__icon-btn\s*\{[^}]*height:\s*44px/);
  assert.match(mobileBlock, /\.wb-drawer__kind\s*\{[^}]*min-height:\s*44px/);
  assert.match(mobileBlock, /\.wb-drawer__add-chip\s*\{[^}]*min-height:\s*44px/);
});
