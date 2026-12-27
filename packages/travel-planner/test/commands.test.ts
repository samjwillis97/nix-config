// Tests the pure command registry, filtered ranking and slash-query detector.
import test from "node:test";
import assert from "node:assert/strict";
import {
  WAYBOOK_COMMANDS,
  detectSlashQuery,
  filterCommands,
  type CommandGroup,
  type CommandId,
} from "../src/commands.ts";

const ALL_IDS: readonly CommandId[] = [
  "add-day",
  "add-bucket",
  "add-compare",
  "add-flight",
  "add-stay",
  "add-note",
  "paste-import",
  "focus-show-all",
  "mode-plan",
  "mode-travel",
  "open-history",
  "open-maybe",
  "try-berlin",
  "try-amsterdam",
  "save-checkpoint",
  "open-settings",
  "open-field-guide",
  "open-readiness",
  "open-budget",
  "open-share",
  "open-passport",
  "optimize-route",
  "open-agent",
  "export-ics",
  "export-gpx",
  "print-dossier",
  "export-json",
  "toggle-theme",
  "toggle-map-mode",
  "toggle-flights",
];

const SLASH_IDS: readonly CommandId[] = [
  "add-day",
  "add-bucket",
  "add-compare",
  "add-flight",
  "add-stay",
  "add-note",
  "open-maybe",
  "try-berlin",
  "try-amsterdam",
  "save-checkpoint",
];

const NO_TRIP_IDS: readonly CommandId[] = ["try-berlin", "try-amsterdam", "toggle-theme"];

const VALID_GROUPS: readonly CommandGroup[] = ["Add", "Navigate", "Explore", "Trip", "View"];

function ids(commands: ReadonlyArray<{ id: CommandId }>): CommandId[] {
  return commands.map((command) => {
    return command.id;
  });
}

// The registry exposes all commands with unique ids and complete metadata.
test("WAYBOOK_COMMANDS defines all commands with unique ids and non-empty metadata", () => {
  assert.equal(WAYBOOK_COMMANDS.length, ALL_IDS.length);
  assert.deepEqual(ids(WAYBOOK_COMMANDS), ALL_IDS);
  assert.equal(new Set(ids(WAYBOOK_COMMANDS)).size, ALL_IDS.length);

  for (const command of WAYBOOK_COMMANDS) {
    assert.ok(command.title.length > 0, `${command.id} needs a title`);
    assert.ok(command.subtitle.length > 0, `${command.id} needs a subtitle`);
    assert.ok(command.emoji.length > 0, `${command.id} needs an emoji`);
    assert.ok(command.keywords.length > 0, `${command.id} needs keywords`);
    assert.equal(VALID_GROUPS.includes(command.group), true, `${command.id} has a valid group`);
  }
});

// Slash and trip requirements match the intended creation/flow split.
test("WAYBOOK_COMMANDS marks the slash commands and trip requirements", () => {
  const slashIds = WAYBOOK_COMMANDS.filter((command) => {
    return command.slash === true;
  }).map((command) => {
    return command.id;
  });
  assert.deepEqual(slashIds, SLASH_IDS);

  const noTripIds = WAYBOOK_COMMANDS.filter((command) => {
    return !command.requiresTrip;
  }).map((command) => {
    return command.id;
  });
  assert.deepEqual(noTripIds, NO_TRIP_IDS);

  const shortcutOwners = WAYBOOK_COMMANDS.filter((command) => {
    return command.shortcut !== undefined;
  }).map((command) => {
    return command.shortcut;
  });
  assert.equal(new Set(shortcutOwners).size, shortcutOwners.length);
});

// An empty query lists every available command in registry order.
test("filterCommands returns all commands in order when query is empty", () => {
  assert.deepEqual(ids(filterCommands("", { hasTrip: true })), ALL_IDS);
  assert.deepEqual(ids(filterCommands("   ", { hasTrip: true })), ALL_IDS);
});

// Commands that require a trip are hidden when no trip is open.
test("filterCommands hides trip-only commands when hasTrip is false", () => {
  assert.deepEqual(ids(filterCommands("", { hasTrip: false })), NO_TRIP_IDS);

  const themed = filterCommands("theme", { hasTrip: false });
  assert.deepEqual(ids(themed), ["toggle-theme"]);
});

// Slash mode narrows results to slash-enabled creation and flow commands.
test("filterCommands restricts to slash commands under slashOnly", () => {
  assert.deepEqual(ids(filterCommands("", { hasTrip: true, slashOnly: true })), SLASH_IDS);
  assert.deepEqual(ids(filterCommands("", { hasTrip: false, slashOnly: true })), [
    "try-berlin",
    "try-amsterdam",
  ]);

  const day = filterCommands("day", { hasTrip: true, slashOnly: true });
  assert.equal(day[0]?.id, "add-day");
  assert.equal(
    day.some((command) => {
      return command.slash !== true;
    }),
    false,
  );
});

// The flights toggle disappears unless the trip is known to contain flights.
test("filterCommands honors hasFlights when deciding to show the flights toggle", () => {
  const withFlights = filterCommands("flights", {
    hasTrip: true,
    hasFlights: true,
  });
  assert.equal(withFlights[0]?.id, "toggle-flights");

  const withoutFlights = filterCommands("", {
    hasTrip: true,
    hasFlights: false,
  });
  assert.equal(
    withoutFlights.some((command) => {
      return command.id === "toggle-flights";
    }),
    false,
  );
  assert.equal(withoutFlights.length, ALL_IDS.length - 1);

  const unspecified = filterCommands("", { hasTrip: true });
  assert.equal(
    unspecified.some((command) => {
      return command.id === "toggle-flights";
    }),
    true,
  );
});

// Matching ignores case and ranks title hits above keyword and subtitle hits.
test("filterCommands scores title matches above weaker fields case-insensitively", () => {
  assert.equal(filterCommands("DAY", { hasTrip: true })[0]?.id, "add-day");
  assert.equal(filterCommands("theme", { hasTrip: true })[0]?.id, "toggle-theme");
  assert.equal(filterCommands("berlin", { hasTrip: true })[0]?.id, "try-berlin");
  assert.equal(filterCommands("flights", { hasTrip: true })[0]?.id, "toggle-flights");
  assert.equal(filterCommands("history", { hasTrip: true })[0]?.id, "open-history");
  assert.equal(filterCommands("flight", { hasTrip: true })[0]?.id, "add-flight");
  assert.equal(filterCommands("mode", { hasTrip: true })[0]?.id, "mode-plan");
});

// Multi-word queries require every token to match somewhere on the command.
test("filterCommands intersects tokens across fields", () => {
  assert.equal(filterCommands("add flight", { hasTrip: true })[0]?.id, "add-flight");
  assert.equal(filterCommands("berlin detour", { hasTrip: true })[0]?.id, "try-berlin");
  assert.deepEqual(ids(filterCommands("berlin", { hasTrip: true })), ["try-berlin"]);
  assert.equal(filterCommands("base currency", { hasTrip: true })[0]?.id, "open-settings");
  assert.equal(filterCommands("whole trip", { hasTrip: true })[0]?.id, "focus-show-all");
  assert.deepEqual(filterCommands("berlin flight", { hasTrip: true }), []);
});

// Keywords, groups and subtitles all contribute to search results.
test("filterCommands matches keywords, groups and subtitles", () => {
  assert.equal(filterCommands("currency", { hasTrip: true })[0]?.id, "open-settings");
  assert.equal(filterCommands("appearance", { hasTrip: true })[0]?.id, "toggle-theme");
  assert.equal(filterCommands("compare", { hasTrip: true })[0]?.id, "add-compare");
  assert.equal(filterCommands("paste", { hasTrip: true })[0]?.id, "paste-import");
  assert.equal(filterCommands("maps", { hasTrip: true })[0]?.id, "paste-import");

  const exploreIds = ids(filterCommands("explore", { hasTrip: true }));
  assert.deepEqual(exploreIds, ["open-maybe", "try-berlin", "try-amsterdam"]);

  const viewIds = ids(filterCommands("view", { hasTrip: true }));
  for (const expected of ["toggle-theme", "toggle-map-mode", "toggle-flights"]) {
    assert.equal(
      viewIds.includes(expected as CommandId),
      true,
      `view query should include ${expected}`,
    );
  }
});

// Typos with skipped letters still find commands through ordered subsequences.
test("filterCommands supports ordered fuzzy subsequence matches", () => {
  assert.equal(filterCommands("thm", { hasTrip: true })[0]?.id, "toggle-theme");
  assert.equal(filterCommands("brln", { hasTrip: true })[0]?.id, "try-berlin");
  assert.equal(filterCommands("cmp", { hasTrip: true })[0]?.id, "add-compare");
  assert.deepEqual(filterCommands("zzzz", { hasTrip: true }), []);
});

// Hyphenated queries behave like space-separated tokens.
test("filterCommands treats hyphens and underscores as token separators", () => {
  assert.equal(filterCommands("add-day", { hasTrip: true })[0]?.id, "add-day");
  assert.equal(filterCommands("open_agent", { hasTrip: true })[0]?.id, "open-agent");
});

// Leading slash at the start of text yields an empty query.
test("detectSlashQuery matches a leading slash with empty and partial queries", () => {
  assert.deepEqual(detectSlashQuery("/", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(detectSlashQuery("/add", 4), {
    start: 0,
    end: 4,
    query: "add",
  });
  assert.deepEqual(detectSlashQuery("/Add", 2), {
    start: 0,
    end: 2,
    query: "A",
  });
  assert.deepEqual(detectSlashQuery("/stay", 3), {
    start: 0,
    end: 3,
    query: "st",
  });
});

// A slash after whitespace opens the menu even inside longer prose.
test("detectSlashQuery matches slash after whitespace and stops at the cursor", () => {
  assert.deepEqual(detectSlashQuery("Plan /fl", 8), {
    start: 5,
    end: 8,
    query: "fl",
  });
  assert.deepEqual(detectSlashQuery("Check /stay tonight", 11), {
    start: 6,
    end: 11,
    query: "stay",
  });
  assert.deepEqual(detectSlashQuery("Check /", 7), {
    start: 6,
    end: 7,
    query: "",
  });
  assert.deepEqual(detectSlashQuery("Line one\n/add", 13), {
    start: 9,
    end: 13,
    query: "add",
  });
});

// URLs never trigger the slash menu at any cursor position.
test("detectSlashQuery ignores URLs", () => {
  const url = "https://example.com/path";
  assert.equal(detectSlashQuery(url, url.length), null);
  assert.equal(detectSlashQuery("https://", 8), null);
  assert.equal(detectSlashQuery("Visit https://example.com now", 20), null);
  assert.equal(detectSlashQuery("//example.com", 13), null);

  assert.deepEqual(detectSlashQuery("Visit https://example.com /be", 29), {
    start: 26,
    end: 29,
    query: "be",
  });
});

// Fractions and slashes inside words are ordinary text, not commands.
test("detectSlashQuery ignores fractions and mid-token slashes", () => {
  assert.equal(detectSlashQuery("1/2", 2), null);
  assert.equal(detectSlashQuery("Mix 1/2 cup", 7), null);
  assert.equal(detectSlashQuery("Use 3/4 of it", 7), null);
  assert.equal(detectSlashQuery("and/or", 4), null);
  assert.equal(detectSlashQuery("(1/2)", 3), null);
});

// No slash token ends at the cursor, or the cursor is outside the text.
test("detectSlashQuery returns null when no slash token touches the cursor", () => {
  assert.equal(detectSlashQuery("", 0), null);
  assert.equal(detectSlashQuery("/add", 0), null);
  assert.equal(detectSlashQuery("/add", -3), null);
  assert.equal(detectSlashQuery("/add ", 5), null);
  assert.equal(detectSlashQuery("plain words", 5), null);
  assert.equal(detectSlashQuery("/add", Number.NaN), null);
});

// Cursor positions past the end clamp to the text length.
test("detectSlashQuery clamps an oversized cursor to the text length", () => {
  assert.deepEqual(detectSlashQuery("/add", 99), {
    start: 0,
    end: 4,
    query: "add",
  });
});
