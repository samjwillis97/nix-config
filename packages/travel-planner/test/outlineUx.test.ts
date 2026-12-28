import test from "node:test";
import assert from "node:assert/strict";
import type { Day, Entry, Kind, Mode, Trip } from "../src/types.ts";
import { computeDayLabels } from "../src/dayLabels.ts";
import { exampleTrip } from "../src/example.ts";
import {
  groupDaysByCity,
  matchingInlineCostForEntry,
  shouldUseCityDayRail,
  stayDatesPillLabel,
  stayNightsCount,
  transitModeLabel,
} from "../src/outline/display.ts";
import { gapSummary } from "../src/outline/gaps.ts";
import { detectInlineSlashQuery, filterSlashCommands } from "../src/outline/helpers.ts";
import { resolvePickedAtOption } from "../src/outline/places.ts";
import {
  buildCaptureActions,
  buildStayEditAction,
  buildTransitEditAction,
  reconcileEntryTitleFields,
} from "../src/outline/actions.ts";
import {
  entryIconPrimitives,
  kindIconPrimitives,
  modeIconPrimitives,
} from "../src/outline/icons.ts";
import {
  computeAutoScrollDelta,
  resolvePointerDropTarget,
  sameDropTarget,
  shouldIgnorePointerDrag,
} from "../src/outline/pointerDrag.ts";
import {
  GAP_ACTION_LOCATE_PLACES,
  LivingOutlineMessage,
  emptyDraft,
  emptyModel,
  type LivingOutlineMessageValue,
  type LivingOutlineModel,
} from "../src/outline/types.ts";
import { livingOutlineUpdate } from "../src/outline/update.ts";

interface OutlineUpdateResult {
  readonly model: LivingOutlineModel;
  readonly emitted: ReadonlyArray<Record<string, unknown>>;
}

function runOutlineUpdate(
  model: LivingOutlineModel,
  props: { trip: Trip; selectedId: string; scopeId: string },
  message: LivingOutlineMessageValue,
): OutlineUpdateResult {
  const invoke = livingOutlineUpdate as unknown as (
    context: { model: LivingOutlineModel; props: typeof props },
    msg: LivingOutlineMessageValue,
  ) => OutlineUpdateResult;
  return invoke({ model, props }, message);
}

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

test("resolvePickedAtOption inserts @Place with single-space separation in capture and entry edit", () => {
  const trip: Trip = {
    ...makeTrip(
      [{ id: "d1", title: "Kyoto" }],
      [{ id: "e1", kind: "visit", title: "lunch  @nish", dayId: "d1" }],
    ),
    places: [{ id: "p1", name: "Nishiki Market", lat: 35.005, lon: 135.7649 }],
  };
  const found = {
    id: "place:p1",
    name: "Nishiki Market",
    address: "Kyoto",
    lat: 35.005,
    lon: 135.7649,
    origin: "local" as const,
  };
  const captureModel: LivingOutlineModel = {
    ...emptyModel(),
    drafts: { d1: { ...emptyDraft(), text: "lunch @nish", cursor: 11 } },
    at: {
      source: "capture:d1",
      query: "nish",
      start: 6,
      end: 11,
      activeIndex: 0,
      remote: { _tag: "Idle" },
    },
  };
  const capOut = resolvePickedAtOption(trip, captureModel, "capture:d1", found);
  assert.equal(capOut.nextModel.drafts.d1?.text, "lunch @Nishiki Market ");
  assert.equal(capOut.nextModel.drafts.d1?.cursor, 22);
  assert.equal(capOut.nextModel.drafts.d1?.placeId, "p1");
  assert.equal(capOut.focusCursor, 22);

  const editModel: LivingOutlineModel = {
    ...emptyModel(),
    editingEntry: { id: "e1", title: "lunch  @nish", note: "", cursor: 12 },
    at: {
      source: "entry:e1",
      query: "nish",
      start: 7,
      end: 12,
      activeIndex: 0,
      remote: { _tag: "Idle" },
    },
  };
  const editOut = resolvePickedAtOption(trip, editModel, "entry:e1", found);
  assert.equal(editOut.nextModel.editingEntry?.title, "lunch @Nishiki Market ");
  assert.equal(editOut.nextModel.editingEntry?.cursor, 22);
  assert.equal(editOut.actions?.[0]?.op, "entry.edit");
  if (editOut.actions?.[0]?.op === "entry.edit") {
    assert.equal(editOut.actions[0].fields.title, "lunch @Nishiki Market");
    assert.equal(editOut.actions[0].fields.placeId, "p1");
  }
});

test("buildCaptureActions and reconcileEntryTitleFields strip redundant inline cost tokens", () => {
  const trip = makeTrip(
    [{ id: "d1", title: "Day 1" }],
    [{ id: "e1", kind: "meal", title: "Ramen", dayId: "d1" }],
  );
  const actions = buildCaptureActions(trip, "d1", {
    ...emptyDraft(),
    text: "Lunch at Nishiki $25",
    cursor: 20,
  });
  assert.notEqual(actions, null);
  assert.equal(actions?.[0]?.op, "entry.add");
  if (actions?.[0]?.op === "entry.add") {
    assert.equal(actions[0].entry.title, "Lunch at Nishiki");
    assert.equal(actions[0].entry.costMinor, 2500);
    assert.equal(actions[0].entry.costCurrency, "USD");
  }

  const editResult = reconcileEntryTitleFields(
    trip,
    trip.entries[0],
    "Ramen €12",
    new Date("2026-12-22T10:00:00"),
  );
  assert.equal(editResult.changed, true);
  // Stripping "€12" returns "Ramen", which matches the existing title so no redundant title edit is emitted.
  assert.equal("title" in editResult.fields, false);
  assert.equal(editResult.fields.costMinor, 1200);
  assert.equal(editResult.fields.costCurrency, "EUR");

  const editRenameAndCost = reconcileEntryTitleFields(
    trip,
    trip.entries[0],
    "Ramen with Sam €12",
    new Date("2026-12-22T10:00:00"),
  );
  assert.equal(editRenameAndCost.changed, true);
  assert.equal(editRenameAndCost.fields.title, "Ramen with Sam");
  assert.equal(editRenameAndCost.fields.costMinor, 1200);
  assert.equal(editRenameAndCost.fields.costCurrency, "EUR");

  const legacyTrip = makeTrip(
    [{ id: "d1", title: "Day 1" }],
    [
      {
        id: "e-legacy",
        kind: "meal",
        title: "Ramen ¥2,000",
        costMinor: 2000,
        costCurrency: "JPY",
        dayId: "d1",
      },
    ],
  );
  assert.equal(matchingInlineCostForEntry(legacyTrip, legacyTrip.entries[0])?.raw, "¥2,000");
});

test("resolvePointerDropTarget prioritizes rows, groups, ideas, days, and loose thoughts", () => {
  const candidates = [
    { zone: "loose" as const, targetId: "loose", top: 0, bottom: 400 },
    { zone: "day" as const, targetId: "d1", top: 50, bottom: 300 },
    { zone: "dayIdeas" as const, targetId: "d1", top: 220, bottom: 290 },
    { zone: "group" as const, targetId: "g1", top: 130, bottom: 210 },
    { zone: "row" as const, targetId: "e1", top: 60, bottom: 100 },
    { zone: "row" as const, targetId: "e2", top: 100, bottom: 140 },
  ];

  assert.deepEqual(resolvePointerDropTarget(70, candidates), {
    zone: "row",
    targetId: "e1",
    position: "before",
  });
  assert.deepEqual(resolvePointerDropTarget(90, candidates), {
    zone: "row",
    targetId: "e1",
    position: "after",
  });
  assert.deepEqual(resolvePointerDropTarget(180, candidates), {
    zone: "group",
    targetId: "g1",
    position: "on",
  });
  assert.deepEqual(resolvePointerDropTarget(250, candidates), {
    zone: "dayIdeas",
    targetId: "d1",
    position: "on",
  });
  assert.deepEqual(resolvePointerDropTarget(295, candidates), {
    zone: "day",
    targetId: "d1",
    position: "on",
  });
  assert.deepEqual(resolvePointerDropTarget(350, candidates), {
    zone: "loose",
    targetId: "loose",
    position: "on",
  });
  assert.equal(resolvePointerDropTarget(500, candidates), null);
  assert.equal(
    sameDropTarget(
      { zone: "row", targetId: "e1", position: "before" },
      { zone: "row", targetId: "e1", position: "before" },
    ),
    true,
  );
  assert.equal(
    sameDropTarget(
      { zone: "row", targetId: "e1", position: "before" },
      { zone: "row", targetId: "e1", position: "after" },
    ),
    false,
  );
});

test("shouldIgnorePointerDrag skips touch pointers so vertical scrolling is never hijacked", () => {
  assert.equal(shouldIgnorePointerDrag({ pointerType: "touch" }), true);
  assert.equal(shouldIgnorePointerDrag({ pointerType: "mouse" }), false);
  assert.equal(shouldIgnorePointerDrag({ pointerType: "pen" }), false);
  assert.equal(shouldIgnorePointerDrag({}), false);
});

test("computeAutoScrollDelta scrolls smoothly near container edges and stays idle in middle", () => {
  assert.equal(computeAutoScrollDelta(250, 0, 500), 0);
  assert.ok(computeAutoScrollDelta(10, 0, 500) < 0);
  assert.ok(computeAutoScrollDelta(490, 0, 500) > 0);
  assert.ok(
    Math.abs(computeAutoScrollDelta(2, 0, 500)) >= Math.abs(computeAutoScrollDelta(40, 0, 500)),
  );
});

test("stayDatesPillLabel and transitModeLabel format inline popover pills cleanly", () => {
  assert.equal(stayNightsCount("2026-10-12", "2026-10-15"), 3);
  assert.equal(stayNightsCount("2026-10-15", "2026-10-12"), -3);
  assert.match(stayDatesPillLabel({ date: "2026-10-12", endDate: "2026-10-15" }), /3 nights/);
  assert.match(stayDatesPillLabel({ date: "2026-10-12", endDate: "2026-10-13" }), /1 night$/);
  assert.match(stayDatesPillLabel({ date: "2026-10-12" }), /^Check-in /);
  assert.match(stayDatesPillLabel({ endDate: "2026-10-15" }), /^Check-out /);
  assert.equal(stayDatesPillLabel({}), "Set dates");
  assert.equal(transitModeLabel("flight"), "Flight");
  assert.equal(transitModeLabel("train"), "Train");
  assert.equal(transitModeLabel(undefined), "Transit");
});

test("Stay and Transit inline popovers validate and build entry.edit actions", () => {
  const trip = makeTrip(
    [{ id: "d1", title: "Day 1" }],
    [
      { id: "s1", kind: "stay", title: "Hotel Kyoto", dayId: "d1", date: "2026-10-12" },
      { id: "l1", kind: "leg", title: "Shinkansen to Kyoto", dayId: "d1", mode: "train" },
    ],
  );

  // Stay: reject check-out before check-in, then build clean edit action.
  const stayBad = buildStayEditAction(trip, {
    entryId: "s1",
    date: "2026-10-12",
    endDate: "2026-10-10",
    booked: true,
  });
  assert.equal(stayBad.action, null);
  assert.ok(stayBad.error !== undefined && stayBad.error !== "");

  const stayOk = buildStayEditAction(trip, {
    entryId: "s1",
    date: "2026-10-12",
    endDate: "2026-10-15",
    booked: true,
  });
  assert.equal(stayOk.error, undefined);
  assert.deepEqual(stayOk.action, {
    op: "entry.edit",
    id: "s1",
    fields: { date: "2026-10-12", endDate: "2026-10-15", booked: true },
  });

  // Transit: reject malformed clock time, then build clean edit action.
  const trBad = buildTransitEditAction(trip, {
    entryId: "l1",
    mode: "flight",
    time: "25:99",
    endTime: "11:40",
    number: "NH 212",
    booked: true,
  });
  assert.equal(trBad.action, null);
  assert.ok(trBad.error !== undefined && trBad.error !== "");

  const trOk = buildTransitEditAction(trip, {
    entryId: "l1",
    mode: "flight",
    time: "09:15",
    endTime: "11:40",
    number: " NH 212 ",
    booked: true,
  });
  assert.equal(trOk.error, undefined);
  assert.deepEqual(trOk.action, {
    op: "entry.edit",
    id: "l1",
    fields: {
      mode: "flight",
      time: "09:15",
      endTime: "11:40",
      number: "NH 212",
      booked: true,
    },
  });
});

test("ClickedToggleGroup toggles collapsedGroupIds and ClickedOpenOptionCapture auto-expands", () => {
  const trip = makeTrip(
    [{ id: "d1", title: "Day 1" }],
    [
      { id: "g1", kind: "group", title: "Hotel options", dayId: "d1" },
      { id: "g2", kind: "group", title: "Train options", dayId: "d1" },
    ],
  );
  const props = { trip, selectedId: "", scopeId: "" };

  const collapsed = runOutlineUpdate(
    emptyModel(),
    props,
    LivingOutlineMessage.ClickedToggleGroup({ groupId: "g1" }),
  );
  assert.deepEqual(collapsed.model.collapsedGroupIds, ["g1"]);

  const expanded = runOutlineUpdate(
    collapsed.model,
    props,
    LivingOutlineMessage.ClickedToggleGroup({ groupId: "g1" }),
  );
  assert.deepEqual(expanded.model.collapsedGroupIds, []);

  // Re-collapse both, then open option capture on g1 — only g1 auto-expands.
  const bothCollapsed = runOutlineUpdate(
    collapsed.model,
    props,
    LivingOutlineMessage.ClickedToggleGroup({ groupId: "g2" }),
  );
  assert.deepEqual(bothCollapsed.model.collapsedGroupIds, ["g1", "g2"]);

  const opened = runOutlineUpdate(
    bothCollapsed.model,
    props,
    LivingOutlineMessage.ClickedOpenOptionCapture({ groupId: "g1" }),
  );
  assert.deepEqual(opened.model.collapsedGroupIds, ["g2"]);
  assert.equal(opened.model.openOptionGroupId, "g1");

  // Deleting g2 removes its stale id from collapsedGroupIds.
  const afterDelete = runOutlineUpdate(
    bothCollapsed.model,
    {
      ...props,
      trip: makeTrip(trip.days, [trip.entries[0]]),
    },
    LivingOutlineMessage.ClearedStaleRefs(),
  );
  assert.deepEqual(afterDelete.model.collapsedGroupIds, ["g1"]);
});

test("ClickedGapQuickAction locate-places emits LocateDayPlaces for that day", () => {
  const trip = makeTrip([{ id: "d1", title: "Day 1 · London" }]);
  const result = runOutlineUpdate(
    emptyModel(),
    { trip, selectedId: "", scopeId: "" },
    LivingOutlineMessage.ClickedGapQuickAction({
      dayId: "d1",
      action: GAP_ACTION_LOCATE_PLACES,
      entryId: "",
    }),
  );
  assert.deepEqual(result.emitted, [{ _tag: "LocateDayPlaces", dayId: "d1" }]);
});

test("gapSummary formats unlocated-place calmly alongside unbooked items and gaps", () => {
  assert.equal(
    gapSummary([
      {
        kind: "unlocated-place",
        dayId: "d1",
        entryId: "",
        entryIds: [],
        message: "3 places not on map",
        hint: "A, B +1",
        action: GAP_ACTION_LOCATE_PLACES,
      },
    ]),
    "3 not on map",
  );
  assert.equal(
    gapSummary([
      {
        kind: "unlocated-place",
        dayId: "d1",
        entryId: "",
        entryIds: [],
        message: "Premier Inn not on map",
        hint: "",
        action: GAP_ACTION_LOCATE_PLACES,
      },
    ]),
    "Premier Inn not on map",
  );
  assert.equal(
    gapSummary([
      {
        kind: "unbooked-stay",
        dayId: "d1",
        entryId: "s1",
        entryIds: ["s1"],
        message: "Stay not booked yet",
        hint: "",
        action: "mark-booked",
      },
      {
        kind: "unlocated-place",
        dayId: "d1",
        entryId: "",
        entryIds: [],
        message: "3 places not on map",
        hint: "",
        action: GAP_ACTION_LOCATE_PLACES,
      },
    ]),
    "1 unbooked · 3 not on map · Stay not booked yet",
  );
  assert.equal(
    gapSummary([
      {
        kind: "missing-stay",
        dayId: "d1",
        entryId: "",
        entryIds: [],
        message: "No accommodation planned",
        hint: "",
        action: "add-stay",
      },
      {
        kind: "unbooked-leg",
        dayId: "d1",
        entryId: "l1",
        entryIds: ["l1"],
        message: "Train not booked yet",
        hint: "",
        action: "mark-booked",
      },
      {
        kind: "unlocated-place",
        dayId: "d1",
        entryId: "",
        entryIds: [],
        message: "2 places not on map",
        hint: "",
        action: GAP_ACTION_LOCATE_PLACES,
      },
    ]),
    "1 gap · 1 unbooked · 2 not on map · No accommodation planned",
  );
});
