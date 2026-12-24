// Tests living-line display runs and edit reconciliation for inline mentions and smart tokens.
import test from "node:test";
import assert from "node:assert/strict";
import type { Entry, Place } from "../src/types.ts";
import {
  buildLiveHighlightRuns,
  buildLivingLineDisplay,
  initialEditableLineText,
  reconcileLivingLineEdit,
} from "../src/livingLine.ts";
import { parseInlineCost } from "../src/smartTime.ts";

const REF_DATE = new Date("2026-12-22T10:00:00");

const VOLLPENSION: Place = { id: "p-vollpension", name: "Vollpension" };
const SACHER: Place = { id: "p-sacher", name: "Sacher" };
const BAR_24H: Place = { id: "p-bar-24h", name: "Bar 24h" };
const LOUVRE: Place = { id: "p-louvre", name: "Louvre" };
const PLACES: Place[] = [VOLLPENSION, SACHER, BAR_24H, LOUVRE];

function entryWith(title: string, overrides?: Partial<Entry>): Entry {
  return { id: "e-1", kind: "visit", title, ...overrides };
}

// Editing a row with a linked non-inline place keeps the @Place visible in the editor.
test("initialEditableLineText appends a synthetic @Place and inlinePlaceShown unlinks when removed", () => {
  const entry = entryWith("Hotel Paris Lafayette", { placeId: LOUVRE.id });
  assert.equal(initialEditableLineText(entry, PLACES), "Hotel Paris Lafayette @Louvre");

  const alreadyInline = entryWith("Coffee @Vollpension", {
    placeId: VOLLPENSION.id,
  });
  assert.equal(initialEditableLineText(alreadyInline, PLACES), "Coffee @Vollpension");

  const unlinked = reconcileLivingLineEdit(entry, "Hotel Paris Lafayette", PLACES, {
    referenceDate: REF_DATE,
    inlinePlaceShown: true,
  });
  assert.equal(unlinked.changed, true);
  assert.equal(unlinked.fields.placeId, undefined);
  assert.equal("placeId" in unlinked.fields, true);
});

// Live highlight runs return inline mentions and smart tokens for an editable draft string.
test("buildLiveHighlightRuns splits plain, mention, and smart spans without overlaps", () => {
  const runs = buildLiveHighlightRuns("Coffee @Vollpension at 10am for 45m", PLACES, REF_DATE);
  assert.equal(
    runs.some((run) => run.kind === "mention" && run.label === "Vollpension"),
    true,
  );
  assert.equal(
    runs.some((run) => run.kind === "smart" && run.text.includes("10am")),
    true,
  );
  assert.equal(
    runs.some((run) => run.kind === "smart" && run.text.includes("45m")),
    true,
  );
  assert.deepEqual(buildLiveHighlightRuns("", PLACES, REF_DATE), []);
});

// An inline mention keeps the full sentence and suppresses the synthetic place duplicate.
test("buildLivingLineDisplay keeps Coffee @Vollpension intact with an inline mention", () => {
  const entry = entryWith("Coffee @Vollpension", { placeId: VOLLPENSION.id });
  const display = buildLivingLineDisplay(entry, PLACES, REF_DATE);

  assert.deepEqual(display.runs, [
    { kind: "text", text: "Coffee " },
    {
      kind: "mention",
      placeId: VOLLPENSION.id,
      label: "Vollpension",
      start: 7,
      end: 19,
    },
  ]);
  assert.equal(display.hasInlineMention, true);
  assert.equal(display.syntheticPlace, null);
  assert.equal(display.hasInlineTime, false);
  assert.equal(display.hasInlineDuration, false);
  assert.equal(display.hasInlineDate, false);
});

// Time and duration tokens render inline beside the mention and flag both structured fields.
test("buildLivingLineDisplay emits mention and smart runs for at 10am for 45m", () => {
  const title = "Coffee @Vollpension at 10am for 45m";
  const entry = entryWith(title, { placeId: VOLLPENSION.id });
  const display = buildLivingLineDisplay(entry, PLACES, REF_DATE);

  assert.deepEqual(
    display.runs.map((run) => {
      return run.kind;
    }),
    ["text", "mention", "text", "smart", "text", "smart"],
  );
  assert.equal(display.runs[1].kind === "mention" && display.runs[1].placeId, VOLLPENSION.id);
  assert.equal(display.runs[3].kind === "smart" && display.runs[3].text, "at 10am");
  assert.equal(display.runs[5].kind === "smart" && display.runs[5].text, "for 45m");

  let rebuilt = "";
  for (const run of display.runs) {
    if (run.kind === "text") {
      rebuilt += run.text;
    } else if (run.kind === "mention") {
      rebuilt += title.slice(run.start, run.end);
    } else {
      rebuilt += run.text;
    }
  }
  assert.equal(rebuilt, title);
  assert.equal(display.hasInlineMention, true);
  assert.equal(display.hasInlineTime, true);
  assert.equal(display.hasInlineDuration, true);
  assert.equal(display.hasInlineDate, false);
  assert.equal(display.syntheticPlace, null);
});

// A place name containing duration-like digits keeps its whole mention span intact.
test("buildLivingLineDisplay lets mentions win over overlapping smart tokens", () => {
  const entry = entryWith("Coffee @Bar 24h", { placeId: BAR_24H.id });
  const display = buildLivingLineDisplay(entry, PLACES, REF_DATE);

  assert.deepEqual(display.runs, [
    { kind: "text", text: "Coffee " },
    {
      kind: "mention",
      placeId: BAR_24H.id,
      label: "Bar 24h",
      start: 7,
      end: 15,
    },
  ]);
  assert.equal(display.hasInlineDuration, false);
  assert.equal(display.hasInlineTime, false);
  assert.equal(display.syntheticPlace, null);
});

// A linked place absent from the title still produces a synthetic place badge.
test("buildLivingLineDisplay reports synthetic place for a manually linked entry", () => {
  const entry = entryWith("Coffee nearby", { placeId: LOUVRE.id });
  const display = buildLivingLineDisplay(entry, PLACES, REF_DATE);

  assert.deepEqual(display.runs, [{ kind: "text", text: "Coffee nearby" }]);
  assert.equal(display.hasInlineMention, false);
  assert.deepEqual(display.syntheticPlace, LOUVRE);
});

// Editing to a new mention switches place, fills time/duration and preserves the exact title.
test("reconcileLivingLineEdit switches place and loads time and duration from text", () => {
  const entry = entryWith("Coffee @Vollpension", { placeId: VOLLPENSION.id });
  const nextTitle = "Coffee @Sacher at 15:00 for 1h";
  const result = reconcileLivingLineEdit(entry, nextTitle, PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.title, nextTitle);
  assert.equal(result.fields.placeId, SACHER.id);
  assert.equal(result.fields.date, undefined);
  assert.equal(result.fields.time, "15:00");
  assert.equal(result.fields.endTime, "16:00");
  assert.equal(result.fields.durationMin, 60);
  assert.equal(result.parsed.time, "15:00");
  assert.equal(result.parsed.durationMin, 60);
});

// Removing a prior inline mention clears the place link instead of keeping a stale place.
test("reconcileLivingLineEdit clears placeId when the inline mention is deleted", () => {
  const entry = entryWith("Coffee @Vollpension", { placeId: VOLLPENSION.id });
  const result = reconcileLivingLineEdit(entry, "Coffee", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.title, "Coffee");
  assert.equal(result.fields.placeId, undefined);
});

// A manually linked place survives title edits that never used an inline mention.
test("reconcileLivingLineEdit preserves a manual placeId when editing plain text", () => {
  const entry = entryWith("Coffee with Sam", { placeId: LOUVRE.id });
  const result = reconcileLivingLineEdit(entry, "Tea with Sam", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.title, "Tea with Sam");
  assert.equal(result.fields.placeId, undefined);
  assert.equal("placeId" in result.fields, false);
});

// Deleting an inline time phrase clears the structured time and computed end time.
test("reconcileLivingLineEdit clears time fields when inline time text is deleted", () => {
  const entry = entryWith("Coffee @Vollpension at 10am for 45m", {
    placeId: VOLLPENSION.id,
    time: "10:00",
    endTime: "10:45",
    durationMin: 45,
  });
  const result = reconcileLivingLineEdit(entry, "Coffee @Vollpension", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.title, "Coffee @Vollpension");
  assert.equal(result.fields.placeId, undefined);
  assert.equal("placeId" in result.fields, false);
  assert.equal(result.fields.time, undefined);
  assert.equal(result.fields.endTime, undefined);
  assert.equal(result.fields.durationMin, undefined);
  assert.equal(result.parsed.time, undefined);
  assert.equal(result.parsed.durationMin, undefined);
});

// Manual time stays intact when the edited title contains no smart tokens at all.
test("reconcileLivingLineEdit preserves manually set time without inline tokens", () => {
  const entry = entryWith("Call Alex", { time: "09:30", durationMin: 20 });
  const result = reconcileLivingLineEdit(entry, "Call Alex tomorrow", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.title, "Call Alex tomorrow");
  assert.equal(result.fields.time, undefined);
  assert.equal(result.fields.durationMin, undefined);
  assert.equal(result.fields.date, "2026-12-23");
});

// Identical text with no mismatched fields reports no changes.
test("reconcileLivingLineEdit reports unchanged for identical plain titles", () => {
  const entry = entryWith("Coffee");
  const result = reconcileLivingLineEdit(entry, "Coffee", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, false);
  assert.deepEqual(result.fields, {});
});

// Inline foreign-currency text loads native minor units and currency on edit.
test("reconcileLivingLineEdit loads inline costMinor and costCurrency from typed text", () => {
  const entry = entryWith("Ramen", { kind: "meal" });
  const result = reconcileLivingLineEdit(entry, "Ramen ¥2,000", PLACES, {
    referenceDate: REF_DATE,
  });

  assert.equal(result.changed, true);
  assert.equal(result.fields.costMinor, 2000);
  assert.equal(result.fields.costCurrency, "JPY");
  assert.equal(parseInlineCost("Ramen ¥2,000")?.costMinor, 2000);
  assert.equal(parseInlineCost("Lunch €1,250.50")?.costMinor, 125050);
  assert.equal(parseInlineCost("Table for 2"), null);
});

// Removing the inline cost clears it, while manual costs survive text without a cost token.
test("reconcileLivingLineEdit clears inline cost and preserves manual cost", () => {
  const priced = entryWith("Ramen ¥2,000", {
    costMinor: 2000,
    costCurrency: "JPY",
  });
  const cleared = reconcileLivingLineEdit(priced, "Ramen", PLACES, {
    referenceDate: REF_DATE,
  });
  assert.equal(cleared.fields.costMinor, undefined);
  assert.equal(cleared.fields.costCurrency, undefined);

  const manual = entryWith("Coffee", { costMinor: 500, costCurrency: "EUR" });
  const preserved = reconcileLivingLineEdit(manual, "Coffee with Sam", PLACES, {
    referenceDate: REF_DATE,
  });
  assert.equal("costMinor" in preserved.fields, false);
  assert.equal("costCurrency" in preserved.fields, false);
});

// Dismissed smart tokens disappear from the live backdrop and from committed rows when matchEntryFields is set.
test("buildLiveHighlightRuns and buildLivingLineDisplay hide dismissed smart tokens", () => {
  const liveRuns = buildLiveHighlightRuns("2pm lunch 45m", PLACES, REF_DATE, ["time:2pm:0"]);
  assert.equal(
    liveRuns.some((run) => run.kind === "smart" && run.text === "2pm"),
    false,
  );
  assert.equal(
    liveRuns.some((run) => run.kind === "smart" && run.text === "45m"),
    true,
  );

  const committed = entryWith("2pm lunch 45m", { durationMin: 45 });
  const display = buildLivingLineDisplay(committed, PLACES, REF_DATE, {
    matchEntryFields: true,
  });
  assert.equal(
    display.runs.some((run) => run.kind === "smart" && run.text === "2pm"),
    false,
  );
  assert.equal(
    display.runs.some((run) => run.kind === "smart" && run.text === "45m"),
    true,
  );
  assert.equal(display.hasInlineTime, false);
  assert.equal(display.hasInlineDuration, true);
});

// Live capture backdrop highlights inline currency costs alongside time, @place, and duration tokens.
test("buildLiveHighlightRuns emits cost runs for inline currency tokens without affecting display runs", () => {
  const text = "2pm lunch @Louvre 45m €25";
  const runs = buildLiveHighlightRuns(text, PLACES, REF_DATE);
  assert.deepEqual(
    runs.map((run) => run.kind),
    ["smart", "text", "mention", "text", "smart", "text", "cost"],
  );
  const costRun = runs[runs.length - 1];
  assert.equal(costRun.kind, "cost");
  if (costRun.kind === "cost") {
    assert.equal(costRun.text, "€25");
    assert.equal(costRun.cost.costMinor, 2500);
    assert.equal(costRun.cost.costCurrency, "EUR");
  }

  for (const sample of ["coffee $12", "ramen ¥1800"]) {
    const sampleRuns = buildLiveHighlightRuns(sample, PLACES, REF_DATE);
    assert.equal(
      sampleRuns.some((run) => run.kind === "cost"),
      true,
    );
  }

  // Mentions win if a place name contains a currency amount.
  const placesWithCurrency = [...PLACES, { id: "p-five", name: "Cafe $5" }];
  const overlapRuns = buildLiveHighlightRuns("Stop at @Cafe $5", placesWithCurrency, REF_DATE);
  assert.deepEqual(
    overlapRuns.map((run) => run.kind),
    ["text", "mention"],
  );

  // Committed display runs fold cost spans back into text so row cost rendering stays unchanged.
  const display = buildLivingLineDisplay(entryWith(text, { placeId: LOUVRE.id }), PLACES, REF_DATE);
  assert.equal(
    display.runs.some((run) => run.kind === "cost"),
    false,
  );
  assert.equal(
    display.runs.some((run) => run.kind === "text" && run.text.includes("€25")),
    true,
  );
});
