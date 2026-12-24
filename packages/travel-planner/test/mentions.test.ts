// Tests the pure inline @Place mention tokenizer, display fallback and reconciliation.
import test from "node:test";
import assert from "node:assert/strict";
import type { Entry, Place } from "../src/types.ts";
import {
  activeAtMention,
  displayRunsForEntry,
  insertMentionText,
  reconcilePlaceIdFromText,
  tokenizeMentions,
} from "../src/mentions.ts";

const PARIS: Place = { id: "p-paris", name: "Paris" };
const PARIS_OPERA: Place = { id: "p-opera", name: "Paris Opera" };
const LOUVRE: Place = { id: "p-louvre", name: "Louvre" };
const PLACES: Place[] = [PARIS, PARIS_OPERA, LOUVRE];

function entryWithPlace(title: string, placeId?: string): Entry {
  return { id: "e-1", kind: "visit", title, placeId };
}

// Tokenizer resolves mentions with exact offsets and preserves every original slice.
test("tokenizeMentions splits text and mentions with exact offsets", () => {
  const text = "Walk around @Paris then @Louvre!";
  const runs = tokenizeMentions(text, PLACES);
  assert.deepEqual(runs, [
    { kind: "text", text: "Walk around " },
    { kind: "mention", placeId: "p-paris", label: "Paris", start: 12, end: 18 },
    { kind: "text", text: " then " },
    {
      kind: "mention",
      placeId: "p-louvre",
      label: "Louvre",
      start: 24,
      end: 31,
    },
    { kind: "text", text: "!" },
  ]);
  let rebuilt = "";
  for (const run of runs) {
    if (run.kind === "text") {
      rebuilt += run.text;
    } else {
      rebuilt += `@${text.slice(run.start + 1, run.end)}`;
    }
  }
  assert.equal(rebuilt, text);
});

// Longest matching place name wins when several prefixes share a start.
test("tokenizeMentions prefers the longest place name and keeps original casing", () => {
  const runs = tokenizeMentions("See @paris opera tonight", PLACES);
  assert.deepEqual(runs, [
    { kind: "text", text: "See " },
    {
      kind: "mention",
      placeId: "p-opera",
      label: "paris opera",
      start: 4,
      end: 16,
    },
    { kind: "text", text: " tonight" },
  ]);
});

// An @ inside an email is preceded by a word character and stays literal text.
test("tokenizeMentions ignores @ preceded by a word character such as emails", () => {
  const text = "Email foo@bar.com or @Paris";
  const runs = tokenizeMentions(text, [PARIS, { id: "p-bar", name: "bar.com" }]);
  assert.deepEqual(runs, [
    { kind: "text", text: "Email foo@bar.com or " },
    { kind: "mention", placeId: "p-paris", label: "Paris", start: 21, end: 27 },
  ]);
});

// Unknown mentions and names that run into a word character stay literal.
test("tokenizeMentions leaves unmatched @ tokens as literal text", () => {
  assert.deepEqual(tokenizeMentions("Meet @Bob at @Parisian", PLACES), [
    { kind: "text", text: "Meet @Bob at @Parisian" },
  ]);
  assert.deepEqual(tokenizeMentions("", PLACES), []);
});

// Punctuation after a place name forms a clean boundary; trailing word chars do not.
test("tokenizeMentions accepts punctuation and end-of-string boundaries", () => {
  const runs = tokenizeMentions("@Paris,@Louvre;@Paris.", PLACES);
  assert.deepEqual(
    runs.filter((run) => {
      return run.kind === "mention";
    }),
    [
      { kind: "mention", placeId: "p-paris", label: "Paris", start: 0, end: 6 },
      {
        kind: "mention",
        placeId: "p-louvre",
        label: "Louvre",
        start: 7,
        end: 14,
      },
      {
        kind: "mention",
        placeId: "p-paris",
        label: "Paris",
        start: 15,
        end: 21,
      },
    ],
  );
  assert.deepEqual(tokenizeMentions("@Paris", PLACES), [
    { kind: "mention", placeId: "p-paris", label: "Paris", start: 0, end: 6 },
  ]);
});

// Display appends a synthetic place badge only when the linked place is not inline.
test("displayRunsForEntry returns a synthetic place when title lacks the linked mention", () => {
  const result = displayRunsForEntry(entryWithPlace("Lunch nearby", "p-louvre"), PLACES);
  assert.deepEqual(result.runs, [{ kind: "text", text: "Lunch nearby" }]);
  assert.deepEqual(result.syntheticPlace, LOUVRE);
});

// Inline mention matching the linked place suppresses the synthetic duplicate.
test("displayRunsForEntry avoids duplicate @Place when the title already has it", () => {
  const result = displayRunsForEntry(entryWithPlace("Walk around @Paris", "p-paris"), PLACES);
  assert.equal(result.syntheticPlace, null);
  assert.equal(
    result.runs.some((run) => {
      return run.kind === "mention" && run.placeId === "p-paris";
    }),
    true,
  );
});

// Missing linked place or missing placeId yields no synthetic badge.
test("displayRunsForEntry returns null synthetic place without a resolvable link", () => {
  assert.equal(displayRunsForEntry(entryWithPlace("Plain note"), PLACES).syntheticPlace, null);
  assert.equal(
    displayRunsForEntry(entryWithPlace("Plain note", "p-unknown"), PLACES).syntheticPlace,
    null,
  );
});

// Reconciliation keeps the previous place while it remains, otherwise picks the first mention.
test("reconcilePlaceIdFromText tracks edits, additions and deletions", () => {
  assert.equal(reconcilePlaceIdFromText("Walk @Louvre and @Paris", PLACES, "p-paris"), "p-paris");
  assert.equal(reconcilePlaceIdFromText("Walk @Louvre only", PLACES, "p-paris"), "p-louvre");
  assert.equal(reconcilePlaceIdFromText("Walk @Louvre", PLACES, undefined), "p-louvre");
  assert.equal(
    reconcilePlaceIdFromText("Walk nowhere, email a@b.com", PLACES, "p-paris"),
    undefined,
  );
});

// Mention insertion always yields exact single-space separation before and after.
test("insertMentionText normalizes leading and trailing spaces around @Place", () => {
  assert.deepEqual(insertMentionText("lunch @Nish", { start: 6, end: 11 }, "Nishiki Market"), {
    text: "lunch @Nishiki Market ",
    cursor: 22,
  });
  assert.deepEqual(insertMentionText("lunch  @Nish", { start: 7, end: 12 }, "Nishiki Market"), {
    text: "lunch @Nishiki Market ",
    cursor: 22,
  });
  assert.deepEqual(insertMentionText("lunch@Nish", { start: 5, end: 10 }, "Nishiki Market"), {
    text: "lunch @Nishiki Market ",
    cursor: 22,
  });
  assert.deepEqual(insertMentionText("@Nish", { start: 0, end: 5 }, "Nishiki Market"), {
    text: "@Nishiki Market ",
    cursor: 16,
  });
  assert.deepEqual(
    insertMentionText("lunch @Nish  at 1pm", { start: 6, end: 11 }, "Nishiki Market"),
    {
      text: "lunch @Nishiki Market at 1pm",
      cursor: 22,
    },
  );
  assert.deepEqual(
    insertMentionText("lunch @Nish, for 1h", { start: 6, end: 11 }, "Nishiki Market"),
    {
      text: "lunch @Nishiki Market, for 1h",
      cursor: 21,
    },
  );
});

// Once a place mention is picked or resolved and followed by whitespace, trailing tokens must not reopen @ autocomplete.
test("activeAtMention suppresses resolved @ mentions followed by trailing text while reopening new @ tokens", () => {
  const pickedText = "2pm lunch @Louvre Museum ";
  assert.equal(
    activeAtMention(pickedText, pickedText.length, { pickedName: "Louvre Museum" }),
    null,
  );

  const withTrailing = "2pm lunch @Louvre Museum 45m €25";
  assert.equal(
    activeAtMention(withTrailing, withTrailing.length, { pickedName: "Louvre Museum" }),
    null,
  );

  // Also suppresses for already-known resolved places followed by non-extending tokens.
  assert.equal(
    activeAtMention(withTrailing, withTrailing.length, {
      resolvedNames: ["Louvre Museum", "Paris"],
    }),
    null,
  );

  // Keeps menu open while typing a longer known place name when not yet picked.
  assert.deepEqual(
    activeAtMention("See @Paris ", 11, { resolvedNames: ["Paris", "Paris Opera"] }),
    { start: 4, end: 11, query: "Paris" },
  );
  // Picking Paris explicitly keeps the menu closed even when Paris Opera exists.
  assert.equal(
    activeAtMention("See @Paris ", 11, {
      pickedName: "Paris",
      resolvedNames: ["Paris", "Paris Opera"],
    }),
    null,
  );
  // Trailing non-matching text closes even when a longer name shares the shorter prefix.
  assert.equal(
    activeAtMention("See @Paris 45m", 14, { resolvedNames: ["Paris", "Paris Opera"] }),
    null,
  );

  // Typing a new @ mention later in the same line still opens the autocomplete menu.
  const secondMention = "2pm lunch @Louvre Museum 45m €25 @Eif";
  assert.deepEqual(
    activeAtMention(secondMention, secondMention.length, {
      pickedName: "Louvre Museum",
      resolvedNames: ["Louvre Museum", "Eiffel Tower"],
    }),
    { start: 33, end: 37, query: "Eif" },
  );
});
