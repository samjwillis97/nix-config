import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Kind, Mode, Trip } from "../src/types.ts";
import { computeDayLabels } from "../src/dayLabels.ts";
import { exampleTrip } from "../src/example.ts";
import {
  detectInlineSlashQuery,
  filterSlashCommands,
  groupDaysByCity,
  shouldUseCityDayRail,
} from "../src/outline/helpers.ts";
import {
  entryIconPrimitives,
  kindIconPrimitives,
  modeIconPrimitives,
} from "../src/outline/icons.ts";

function makeTrip(days: Day[], entries: Entry[] = []): Trip {
  return {
    id: "trip-ux",
    revision: 1,
    title: "UX test trip",
    currency: "EUR",
    days,
    entries,
    places: [],
  };
}

test("groupDaysByCity collapses consecutive identical city days", () => {
  const trip = makeTrip([
    { id: "d1", title: "Day 1 · Paris" },
    { id: "d2", title: "Day 2 · Paris" },
    { id: "d3", title: "Day 3 · Strasbourg" },
  ]);
  const groups = groupDaysByCity(trip.days, computeDayLabels(trip));
  assert.equal(shouldUseCityDayRail(groups), true);
  assert.deepEqual(
    groups.map((g) => ({
      city: g.city,
      rangeLabel: g.rangeLabel,
      dayIds: g.dayIds,
      ariaLabel: g.ariaLabel,
    })),
    [
      {
        city: "Paris",
        rangeLabel: "D1–2",
        dayIds: ["d1", "d2"],
        ariaLabel: "Jump to Paris (Days 1–2)",
      },
      {
        city: "Strasbourg",
        rangeLabel: "D3",
        dayIds: ["d3"],
        ariaLabel: "Jump to Strasbourg (Day 3)",
      },
    ],
  );
});

test("groupDaysByCity collapses Paris → Istanbul 17-day trip into 9 city pills + 2 transit pills", () => {
  const trip = exampleTrip();
  assert.equal(trip.days.length, 17);
  const groups = groupDaysByCity(trip.days, computeDayLabels(trip));
  assert.equal(shouldUseCityDayRail(groups), true);
  assert.equal(groups.length, 11);

  const cityGroups = groups.filter((g) => g.kind === "day");
  assert.equal(cityGroups.length, 9);
  assert.deepEqual(
    cityGroups.map((g) => `${g.rangeLabel} ${g.city}`),
    [
      "D1 Paris",
      "D2 Strasbourg",
      "D3–4 Munich",
      "D5–6 Vienna",
      "D7–8 Budapest",
      "D9–10 Belgrade",
      "D11 Niš",
      "D12–13 Plovdiv",
      "D14–15 Istanbul",
    ],
  );
  assert.equal(groups[0].kind, "transit");
  assert.equal(groups[groups.length - 1].kind, "transit");
});

test("groupDaysByCity falls back gracefully on distinct cities or untitled days", () => {
  const distinctTrip = makeTrip([
    { id: "d1", title: "Day 1 · Paris" },
    { id: "d2", title: "Day 2 · Lyon" },
  ]);
  assert.equal(
    shouldUseCityDayRail(groupDaysByCity(distinctTrip.days, computeDayLabels(distinctTrip))),
    false,
  );

  const untitledTrip = makeTrip([
    { id: "d1", title: "Day 1" },
    { id: "d2", title: "Day 2" },
    { id: "d3", title: "Day 3" },
  ]);
  assert.equal(
    shouldUseCityDayRail(groupDaysByCity(untitledTrip.days, computeDayLabels(untitledTrip))),
    false,
  );
});

test("groupDaysByCity never merges buckets or transit days with adjacent city days", () => {
  const trip = makeTrip([
    { id: "d1", title: "Paris" },
    { id: "b1", title: "Paris", kind: "bucket" },
    { id: "d2", title: "Paris" },
    { id: "t1", title: "Transit · Paris" },
    { id: "d3", title: "Paris" },
  ]);
  const groups = groupDaysByCity(trip.days, computeDayLabels(trip));
  assert.equal(groups.length, 5);
  assert.equal(shouldUseCityDayRail(groups), false);
});

test("detectInlineSlashQuery matches leading slash commands and skips mid-sentence URLs", () => {
  assert.deepEqual(detectInlineSlashQuery("/", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(detectInlineSlashQuery("/st", 3), { start: 0, end: 3, query: "st" });
  assert.deepEqual(detectInlineSlashQuery("  /tr", 5), { start: 2, end: 5, query: "tr" });
  assert.equal(detectInlineSlashQuery("", 0), null);
  assert.equal(detectInlineSlashQuery("hello /stay", 11), null);
  assert.equal(detectInlineSlashQuery("https://example.com/path", 24), null);
  assert.equal(detectInlineSlashQuery("//comment", 9), null);
  assert.equal(detectInlineSlashQuery("/stay hotel", 11), null);
  assert.equal(detectInlineSlashQuery("Paris/Lyon", 10), null);
});

test("filterSlashCommands returns all 7 commands on empty query and ranks matches", () => {
  const all = filterSlashCommands("");
  assert.equal(all.length, 7);
  assert.deepEqual(
    all.map((cmd) => cmd.id),
    ["visit", "stay", "meal", "transit", "options", "day", "note"],
  );

  assert.equal(filterSlashCommands("st")[0]?.id, "stay");
  assert.equal(filterSlashCommands("hotel")[0]?.id, "stay");
  assert.equal(filterSlashCommands("tr")[0]?.id, "transit");
  assert.equal(filterSlashCommands("flight")[0]?.id, "transit");
  assert.equal(filterSlashCommands("op")[0]?.id, "options");
  assert.equal(filterSlashCommands("compare")[0]?.id, "options");
  assert.equal(filterSlashCommands("coffee")[0]?.id, "meal");
  assert.equal(filterSlashCommands("sight")[0]?.id, "visit");
  assert.equal(filterSlashCommands("day")[0]?.id, "day");
  assert.equal(filterSlashCommands("memo")[0]?.id, "note");
  assert.deepEqual(filterSlashCommands("zzzz"), []);
});

test("monochrome SVG icon primitives cover every entry kind and transit mode", () => {
  const kinds: Kind[] = ["visit", "stay", "meal", "leg", "note", "group"];
  for (const kind of kinds) {
    assert.ok(kindIconPrimitives(kind).length > 0, `missing icon primitives for kind ${kind}`);
  }
  const modes: Mode[] = ["walk", "cycle", "drive", "train", "flight", "ferry", "bus", "other"];
  for (const mode of modes) {
    assert.ok(modeIconPrimitives(mode).length > 0, `missing icon primitives for mode ${mode}`);
  }
  assert.deepEqual(
    entryIconPrimitives({ kind: "leg", mode: "ferry" }),
    modeIconPrimitives("ferry"),
  );
  assert.deepEqual(entryIconPrimitives({ kind: "leg" }), kindIconPrimitives("leg"));
  assert.deepEqual(entryIconPrimitives({ kind: "stay" }), kindIconPrimitives("stay"));
});
