// Tests smart date, time and duration parsing against a fixed reference date.
import test from "node:test";
import assert from "node:assert/strict";
import {
  formatDurationCompact,
  parseInlineCost,
  parseSmartInput,
  stripInlineCost,
} from "../src/smartTime.ts";

const REF_DATE = new Date("2026-12-22T10:00:00");

// Duration span detection strips prose durations without chrono creating a bogus datetime.
test("parseSmartInput strips a duration span and leaves no bogus datetime token", () => {
  const input = "Walk around @Eiffel Tower for 2 hours";
  const result = parseSmartInput(input, REF_DATE);

  assert.equal(result.cleanTitle, "Walk around @Eiffel Tower");
  assert.equal(result.durationMin, 120);
  assert.equal(result.date, undefined);
  assert.equal(result.time, undefined);
  assert.equal(result.endTime, undefined);
  assert.equal(result.tokens.length, 1);
  const token = result.tokens[0];
  assert.equal(token.kind, "duration");
  assert.equal(token.durationMin, 120);
  assert.equal(token.label, "~2h");
  assert.equal(token.raw, "for 2 hours");
  assert.equal(input.slice(token.start, token.end), "for 2 hours");
  assert.equal(token.confidence, "certain");
  assert.equal(token.dismissed, false);
});

// A time token and a duration token combine into an end time on the summary.
test("parseSmartInput combines time and duration into endTime", () => {
  const input = "Dinner at 7:30pm for 90m";
  const result = parseSmartInput(input, REF_DATE);

  assert.equal(result.cleanTitle, "Dinner");
  assert.equal(result.time, "19:30");
  assert.equal(result.durationMin, 90);
  assert.equal(result.endTime, "21:00");
  assert.equal(result.date, undefined);
  assert.deepEqual(
    result.tokens.map((token) => {
      return token.kind;
    }),
    ["time", "duration"],
  );
  assert.equal(result.tokens[0].raw, "at 7:30pm");
  assert.equal(result.tokens[0].label, "19:30");
  assert.equal(result.tokens[1].raw, "for 90m");
  assert.equal(result.tokens[1].label, "~1h 30m");
});

// Tomorrow with an explicit clock time resolves to a single datetime token.
test("parseSmartInput resolves tomorrow datetime with a relative label", () => {
  const input = "Train tomorrow 9:15am";
  const result = parseSmartInput(input, REF_DATE);

  assert.equal(result.cleanTitle, "Train");
  assert.equal(result.date, "2026-12-23");
  assert.equal(result.time, "09:15");
  assert.equal(result.endTime, undefined);
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].kind, "datetime");
  assert.equal(result.tokens[0].label, "Tomorrow 09:15");
  assert.equal(result.tokens[0].confidence, "certain");
});

// An explicit time range keeps both start and end clock times while stripping the phrase.
test("parseSmartInput parses an explicit time range", () => {
  const input = "Louvre Friday 2pm - 4pm";
  const result = parseSmartInput(input, REF_DATE);

  assert.equal(result.cleanTitle, "Louvre");
  assert.equal(result.date, "2026-12-25");
  assert.equal(result.time, "14:00");
  assert.equal(result.endTime, "16:00");
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].kind, "datetime");
  assert.equal(result.tokens[0].date, "2026-12-25");
  assert.equal(result.tokens[0].time, "14:00");
  assert.equal(result.tokens[0].endTime, "16:00");
});

// Every supported duration spelling yields integer minutes and cleans the title.
test("parseSmartInput parses supported duration formats", () => {
  const cases: ReadonlyArray<{
    input: string;
    title: string;
    minutes: number;
  }> = [
    { input: "Coffee ~1h 30m", title: "Coffee", minutes: 90 },
    { input: "Run 1.5h", title: "Run", minutes: 90 },
    { input: "Break 45 min", title: "Break", minutes: 45 },
    { input: "Meeting 2 hrs", title: "Meeting", minutes: 120 },
    { input: "Wait 30 mins", title: "Wait", minutes: 30 },
    { input: "Stretch 1h30m", title: "Stretch", minutes: 90 },
    { input: "Call for 90m", title: "Call", minutes: 90 },
    { input: "Read half an hour", title: "Read", minutes: 30 },
    { input: "Walk for 2 hours", title: "Walk", minutes: 120 },
  ];

  for (const testCase of cases) {
    const result = parseSmartInput(testCase.input, REF_DATE);
    assert.equal(result.cleanTitle, testCase.title, testCase.input);
    assert.equal(result.durationMin, testCase.minutes, testCase.input);
    assert.equal(result.tokens.length, 1, testCase.input);
    assert.equal(result.tokens[0].kind, "duration", testCase.input);
  }
});

// Duration formatting renders minutes, whole hours and mixed hour-minute values.
test("formatDurationCompact formats minutes and hours compactly", () => {
  assert.equal(formatDurationCompact(45), "45m");
  assert.equal(formatDurationCompact(60), "1h");
  assert.equal(formatDurationCompact(90), "1h 30m");
  assert.equal(formatDurationCompact(120), "2h");
});

// Bare numbers without duration units survive untouched with no tokens.
test("parseSmartInput ignores bare numbers in ordinary titles", () => {
  for (const input of ["Table for 2", "Room 101", "Day 1", "Route 66"]) {
    const result = parseSmartInput(input, REF_DATE);
    assert.equal(result.cleanTitle, input, input);
    assert.equal(result.tokens.length, 0, input);
    assert.equal(result.activeTokens.length, 0, input);
    assert.equal(result.date, undefined, input);
    assert.equal(result.time, undefined, input);
    assert.equal(result.endTime, undefined, input);
    assert.equal(result.durationMin, undefined, input);
  }
});

// Grouped digits and zero-decimal currencies parse into minor units without touching bare numbers.
test("parseInlineCost parses foreign currency amounts with currency-specific decimals", () => {
  assert.deepEqual(parseInlineCost("Ramen ¥2,000"), {
    costMinor: 2000,
    costCurrency: "JPY",
    start: 6,
    end: 12,
    raw: "¥2,000",
  });
  assert.deepEqual(parseInlineCost("Lunch €1,250.50"), {
    costMinor: 125050,
    costCurrency: "EUR",
    start: 6,
    end: 15,
    raw: "€1,250.50",
  });
  assert.equal(parseInlineCost("Tea £18.50")?.costMinor, 1850);
  assert.equal(parseInlineCost("Tea £18.50")?.costCurrency, "GBP");
  assert.equal(parseInlineCost("Taxi $45")?.costMinor, 4500);
  assert.equal(parseInlineCost("Taxi $45")?.costCurrency, "USD");
  assert.equal(parseInlineCost("Train AUD 120")?.costMinor, 12000);
  assert.equal(parseInlineCost("Train AUD 120")?.costCurrency, "AUD");
  assert.equal(parseInlineCost("Hotel HUF 12,000")?.costMinor, 12_000);
  assert.equal(parseInlineCost("Hotel HUF 12,000")?.costCurrency, "HUF");
  assert.equal(parseInlineCost("Ferry TRY 1,400")?.costMinor, 140_000);
  assert.equal(parseInlineCost("Ferry TRY 1,400")?.costCurrency, "TRY");
  assert.equal(parseInlineCost("Table for 2"), null);
  assert.equal(parseInlineCost("Room 101"), null);
});

// Dismissing a token keeps its raw text and removes its parsed field; editing re-enables it.
test("parseSmartInput honors dismissed token keys and re-enables edited spans", () => {
  const input = "Dinner at 7:30pm for 90m";
  const first = parseSmartInput(input, REF_DATE);
  const timeToken = first.tokens.find((token) => {
    return token.kind === "time";
  });
  assert.notEqual(timeToken, undefined);
  const dismissedKeys = new Set<string>([timeToken!.key]);

  const dismissed = parseSmartInput(input, REF_DATE, dismissedKeys);
  assert.equal(dismissed.tokens.length, 2);
  assert.equal(dismissed.activeTokens.length, 1);
  assert.equal(dismissed.tokens[0].dismissed, true);
  assert.equal(dismissed.cleanTitle, "Dinner at 7:30pm");
  assert.equal(dismissed.time, undefined);
  assert.equal(dismissed.endTime, undefined);
  assert.equal(dismissed.durationMin, 90);

  const edited = parseSmartInput("Dinner at 8:30pm for 90m", REF_DATE, dismissedKeys);
  assert.equal(edited.time, "20:30");
  assert.equal(edited.endTime, "22:00");
  assert.equal(edited.cleanTitle, "Dinner");
  assert.equal(edited.tokens[0].dismissed, false);
});

// Vague weekday wording is flagged ambiguous rather than silently certain.
test("parseSmartInput marks next Friday as ambiguous", () => {
  const result = parseSmartInput("next Friday", REF_DATE);
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].kind, "date");
  assert.equal(result.tokens[0].confidence, "ambiguous");
  assert.equal(result.tokens[0].date, "2027-01-01");
  assert.equal(result.tokens[0].raw, "next Friday");
});

// Midnight wrapping keeps the computed end time on the next clock day.
test("parseSmartInput wraps computed endTime across midnight", () => {
  const result = parseSmartInput("Party at 11:30pm for 90m", REF_DATE);
  assert.equal(result.cleanTitle, "Party");
  assert.equal(result.time, "23:30");
  assert.equal(result.durationMin, 90);
  assert.equal(result.endTime, "01:00");
});

// Token keys encode kind, normalized raw text and occurrence so prepending text never un-dismisses a token.
test("parseSmartInput builds resilient keys and exact spans", () => {
  const input = "Dinner at 7:30pm for 90m";
  const result = parseSmartInput(input, REF_DATE);

  assert.equal(result.tokens[0].key, "time:at 7:30pm:0");
  assert.equal(result.tokens[1].key, "duration:for 90m:0");
  for (const token of result.tokens) {
    assert.equal(token.id, token.key);
    assert.equal(input.slice(token.start, token.end), token.raw);
  }
  assert.ok(result.tokens[0].start < result.tokens[1].start);

  const dup = parseSmartInput("2pm coffee and 2pm tea", REF_DATE);
  assert.deepEqual(
    dup.tokens.map((t) => t.key),
    ["time:2pm:0", "time:2pm:1"],
  );
});

// Accented and non-ASCII words must never be split by partial month/day matches.
test("parseSmartInput ignores partial matches inside accented Unicode words", () => {
  for (const input of [
    "Marché des Enfants Rouges lunch",
    "Café de Flore",
    "Sankt Stephen",
    "Déjeuner au Marché",
  ]) {
    const result = parseSmartInput(input, REF_DATE);
    assert.equal(result.tokens.length, 0, input);
    assert.equal(result.cleanTitle, input, input);
  }
});

// Prepending text before a dismissed token keeps that token dismissed.
test("parseSmartInput keeps dismissed tokens dismissed after prepending text", () => {
  const initial = parseSmartInput("2pm lunch 45m", REF_DATE);
  const timeToken = initial.tokens.find((token) => token.kind === "time");
  assert.notEqual(timeToken, undefined);
  const dismissedKeys = new Set<string>([timeToken!.key]);

  const prepended = parseSmartInput("Big 2pm lunch 45m", REF_DATE, dismissedKeys);
  const afterTime = prepended.tokens.find((token) => token.kind === "time");
  assert.notEqual(afterTime, undefined);
  assert.equal(afterTime!.dismissed, true);
  assert.equal(prepended.time, undefined);
  assert.equal(prepended.durationMin, 45);
});

// Leading on/at prepositions are absorbed so the cleaned title has no dangling words.
test("parseSmartInput strips leading prepositions with date phrases", () => {
  const result = parseSmartInput("Museum on Friday", REF_DATE);
  assert.equal(result.cleanTitle, "Museum");
  assert.equal(result.date, "2026-12-25");
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].raw, "on Friday");
});

// Stripping an inline cost token removes redundant currency text without mangling titles.
test("stripInlineCost cleanly removes parsed currency spans and preserves surrounding words", () => {
  const cases: ReadonlyArray<[string, string]> = [
    ["Lunch at Nishiki $25", "Lunch at Nishiki"],
    ["Dinner - €12.50", "Dinner"],
    ["Ramen ¥2,000 at 7pm", "Ramen at 7pm"],
    ["Coffee, £4.50", "Coffee"],
    ["$25", ""],
    ["20:00 Clamato €45*2", "20:00 Clamato"],
  ];
  for (const [input, expected] of cases) {
    const cost = parseInlineCost(input);
    assert.notEqual(cost, null, input);
    assert.equal(stripInlineCost(input, cost!), expected, input);
  }
});

// Inline arithmetic expressions evaluate safely with standard operator precedence and no eval.
test("parseInlineCost evaluates inline arithmetic expressions accurately", () => {
  assert.deepEqual(parseInlineCost("20:00 Clamato €45*2"), {
    costMinor: 9000,
    costCurrency: "EUR",
    start: 14,
    end: 19,
    raw: "€45*2",
  });
  assert.equal(parseInlineCost("Drinks $18+12")?.costMinor, 3000);
  assert.equal(parseInlineCost("Drinks $18+12")?.costCurrency, "USD");
  assert.equal(parseInlineCost("Cab €90/3")?.costMinor, 3000);
  assert.equal(parseInlineCost("Tickets €12.50*2+5")?.costMinor, 3000);
  assert.equal(parseInlineCost("Hotel €100-15.50")?.costMinor, 8450);
  assert.equal(parseInlineCost("Ramen ¥1,200×3")?.costMinor, 3600);
  assert.equal(parseInlineCost("Shared €10/3")?.costMinor, 333);
  assert.equal(parseInlineCost("Museum AUD 40-10")?.costMinor, 3000);
  assert.equal(parseInlineCost("Dinner €15 - 19:30")?.costMinor, 1500);
  assert.equal(parseInlineCost("Bad €45/0"), null);
  assert.equal(parseInlineCost("Negative €5-10"), null);
});
