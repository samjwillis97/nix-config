import test from "node:test";
import assert from "node:assert/strict";

import { createTrip, duplicateTrip, propose, validateTrip } from "../src/model.ts";
import {
  getEntryClosedDayWarning,
  parseClosedWeekdaysFromHoursNote,
  runPreFlightRealityCheck,
} from "../src/realityCheck.ts";
import type { Action, Trip } from "../src/types.ts";

function run(trip: Trip, actions: Action[]): Trip {
  return propose(trip, { tripId: trip.id, revision: trip.revision, actions });
}

test("parseClosedWeekdaysFromHoursNote handles common closure and open-range notes", () => {
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Closed Mondays"), [1]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("closed on Sundays"), [0]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Closed Mon & Tue"), [1, 2]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Closed Mon, Tue and Sun"), [0, 1, 2]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Closed Mon–Wed"), [1, 2, 3]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Tue–Sun 09:00–18:00"), [1]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Tue–Sun 09:00–18:00; closed Mondays"), [1]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Mon–Fri 09:00–17:00"), [0, 6]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Mon–Fri 09:00–17:00, Sat 10:00–14:00"), [0]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Daily 08:00–22:00"), []);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Open daily except Mondays"), [1]);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Open 24/7"), []);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Check website for seasonal hours"), []);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote("Closed first Monday of the month"), []);
  assert.deepEqual(parseClosedWeekdaysFromHoursNote(""), []);
});

test("runPreFlightRealityCheck catches closed days, deadlines, and verification freshness", () => {
  // 2026-06-15 is a Monday; 2026-06-16 is a Tuesday.
  let trip = createTrip("Paris");
  trip = run(trip, [
    { op: "trip.edit", fields: { startDate: "2026-06-15" } },
    { op: "day.add", day: { id: "d-mon", title: "Day 1", date: "2026-06-15" } },
    { op: "day.add", day: { id: "d-tue", title: "Day 2", date: "2026-06-16" } },
    {
      op: "place.add",
      place: {
        id: "p-louvre",
        name: "Louvre Museum",
        hoursNote: "Tue–Sun 09:00–18:00; closed Mondays",
        officialUrl: "https://www.louvre.fr/en",
        verifiedAt: "2026-05-20",
        closedDays: [1],
      },
    },
    {
      op: "place.add",
      place: {
        id: "p-cafe",
        name: "Corner Bistro",
        hoursNote: "Daily 08:00–22:00",
      },
    },
    {
      op: "place.add",
      place: {
        id: "p-stale",
        name: "Old Library",
        hoursNote: "Closed Sundays",
        verifiedAt: "2025-12-01",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-louvre-mon",
        kind: "visit",
        title: "Louvre visit",
        dayId: "d-mon",
        placeId: "p-louvre",
        booked: false,
        bookBy: "2026-05-25",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-louvre-tue",
        kind: "visit",
        title: "Louvre return",
        dayId: "d-tue",
        placeId: "p-louvre",
        booked: true,
        bookBy: "2026-05-25",
        cancelBy: "2026-06-10",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-cafe",
        kind: "meal",
        title: "Bistro lunch",
        dayId: "d-tue",
        placeId: "p-cafe",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-stale",
        kind: "visit",
        title: "Library reading room",
        dayId: "d-tue",
        placeId: "p-stale",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-hotel",
        kind: "stay",
        title: "Boutique hotel",
        dayId: "d-mon",
        booked: true,
        cancelBy: "2026-05-20",
      },
    },
  ]);

  const result = runPreFlightRealityCheck(trip, { todayIso: "2026-06-01", staleDays: 90 });

  assert.deepEqual(result.summary, {
    closedDays: 1,
    deadlines: 3,
    unverified: 1,
    stale: 1,
    verified: 2,
  });

  const byId = new Map(result.issues.map((issue) => [issue.id, issue]));
  const closed = byId.get("closed-day:e-louvre-mon");
  assert.ok(closed);
  assert.equal(closed.severity, "error");
  assert.equal(closed.placeId, "p-louvre");
  assert.equal(closed.dayId, "d-mon");
  assert.match(closed.detail, /Louvre Museum is closed on Mondays \(scheduled Mon 2026-06-15/);

  assert.equal(byId.get("closed-day:e-louvre-tue"), undefined);
  assert.equal(byId.get("deadline-overdue:bookBy:e-louvre-mon")?.severity, "error");
  assert.equal(byId.get("deadline-overdue:bookBy:e-louvre-tue"), undefined);
  assert.equal(byId.get("deadline-urgent:bookBy:e-louvre-mon")?.severity, undefined);
  assert.equal(byId.get("deadline-urgent:cancelBy:e-louvre-tue")?.severity, "warn");
  assert.equal(byId.get("deadline-overdue:cancelBy:e-hotel")?.severity, "error");
  assert.equal(byId.get("unverified-venue:e-cafe")?.severity, "info");
  assert.equal(byId.get("stale-verification:e-stale")?.severity, "info");

  // Errors are ordered before warnings, which are ordered before info.
  const ranks = result.issues.map((issue) =>
    issue.severity === "error" ? 0 : issue.severity === "warn" ? 1 : 2,
  );
  assert.deepEqual(
    ranks,
    [...ranks].sort((a, b) => a - b),
  );

  // Inline helper matches the full audit.
  const monEntry = trip.entries.find((entry) => entry.id === "e-louvre-mon")!;
  const tueEntry = trip.entries.find((entry) => entry.id === "e-louvre-tue")!;
  assert.match(getEntryClosedDayWarning(trip, monEntry) ?? "", /closed on Mondays/);
  assert.equal(getEntryClosedDayWarning(trip, tueEntry), null);
});

test("runPreFlightRealityCheck skips ideas, bucket days, and inactive choice options", () => {
  let trip = createTrip("Choices");
  trip = run(trip, [
    { op: "day.add", day: { id: "d-mon", title: "Monday", date: "2026-06-15" } },
    { op: "day.add", day: { id: "d-bucket", title: "Backlog", kind: "bucket" } },
    {
      op: "place.add",
      place: {
        id: "p-closed",
        name: "Closed Gallery",
        hoursNote: "Closed Mondays",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-idea",
        kind: "visit",
        title: "Idea visit",
        dayId: "d-mon",
        placeId: "p-closed",
        isIdea: true,
        bookBy: "2026-05-01",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-bucket",
        kind: "visit",
        title: "Bucket visit",
        dayId: "d-bucket",
        placeId: "p-closed",
        bookBy: "2026-05-01",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "g-1",
        kind: "group",
        title: "Morning option",
        dayId: "d-mon",
        activeOptionId: "e-active",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-inactive",
        kind: "visit",
        title: "Inactive museum",
        dayId: "d-mon",
        parentId: "g-1",
        placeId: "p-closed",
        bookBy: "2026-05-01",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-active",
        kind: "note",
        title: "Active walk",
        dayId: "d-mon",
        parentId: "g-1",
      },
    },
  ]);

  const result = runPreFlightRealityCheck(trip, { todayIso: "2026-06-01" });
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.summary, {
    closedDays: 0,
    deadlines: 0,
    unverified: 0,
    stale: 0,
    verified: 0,
  });

  const inactive = trip.entries.find((entry) => entry.id === "e-inactive")!;
  assert.equal(getEntryClosedDayWarning(trip, inactive), null);
});

test("model validates and manages provenance, deadlines, proposal sources, and checklists", () => {
  let trip = createTrip("Validated");
  trip = run(trip, [
    { op: "day.add", day: { id: "d-1", title: "Day 1", date: "2026-06-15" } },
    {
      op: "place.add",
      place: {
        id: "p-1",
        name: "Museum",
        hoursNote: "Closed Mondays",
        officialUrl: "https://example.org",
        verifiedAt: "2026-06-01",
        closedDays: [1, 1, 0],
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "e-1",
        kind: "visit",
        title: "Museum ticket",
        dayId: "d-1",
        placeId: "p-1",
        bookBy: "2026-06-05",
        cancelBy: "2026-06-12",
      },
    },
    {
      op: "proposal.add",
      proposal: {
        id: "prop-1",
        authorLabel: "Planner",
        title: "Add dinner",
        createdAt: "2026-06-01T10:00:00.000Z",
        verifiedAt: "2026-06-01",
        sources: [{ label: "Official site", url: "https://example.org/hours" }],
        actions: [
          {
            op: "entry.add",
            entry: { id: "e-2", kind: "meal", title: "Dinner", dayId: "d-1" },
          },
        ],
      },
    },
    {
      op: "checklist.add",
      item: {
        id: "chk-1",
        text: "Buy museum pass",
        category: "booking",
        done: false,
        dueDate: "2026-06-05",
        entryId: "e-1",
        url: "https://example.org/tickets",
        quantity: 2,
        note: "Timed entry",
      },
    },
  ]);

  // closedDays is normalized to sorted unique indices.
  assert.deepEqual(trip.places[0].closedDays, [0, 1]);

  // Edit checklist and clear optional fields; delete entry clears dangling entryId.
  trip = run(trip, [
    { op: "checklist.edit", id: "chk-1", fields: { done: true, quantity: 3 } },
    { op: "place.edit", id: "p-1", fields: { closedDays: [], verifiedAt: "2026-06-02" } },
    { op: "entry.edit", id: "e-1", fields: { bookBy: undefined } },
  ]);
  assert.equal(trip.checklist?.[0].done, true);
  assert.equal(trip.checklist?.[0].quantity, 3);
  assert.equal(trip.places[0].closedDays, undefined);
  assert.equal(trip.places[0].verifiedAt, "2026-06-02");
  assert.equal(trip.entries[0].bookBy, undefined);
  assert.equal(trip.entries[0].cancelBy, "2026-06-12");

  // duplicateTrip clones checklist with remapped entryId and preserves provenance.
  const copy = duplicateTrip(trip);
  assert.equal(copy.checklist?.length, 1);
  assert.notEqual(copy.checklist?.[0].id, "chk-1");
  assert.equal(copy.checklist?.[0].entryId, copy.entries[0].id);
  assert.equal(copy.places[0].officialUrl, "https://example.org");
  assert.equal(copy.entries[0].cancelBy, "2026-06-12");

  // Deleting the referenced entry clears checklist entryId cleanly.
  trip = run(trip, [{ op: "entry.delete", id: "e-1" }]);
  assert.equal(trip.checklist?.[0].entryId, undefined);
  trip = run(trip, [{ op: "checklist.delete", id: "chk-1" }]);
  assert.equal(trip.checklist, undefined);

  // Validation rejects invalid weekdays, invalid dates, and bad checklist quantities.
  assert.throws(() =>
    validateTrip({
      ...createTrip("Bad"),
      places: [{ id: "p-bad", name: "Bad", closedDays: [7] }],
    }),
  );
  assert.throws(() =>
    validateTrip({
      ...createTrip("Bad"),
      places: [{ id: "p-bad", name: "Bad", verifiedAt: "2026-02-30" }],
    }),
  );
  assert.throws(() =>
    validateTrip({
      ...createTrip("Bad"),
      entries: [{ id: "e-bad", kind: "visit", title: "Bad", bookBy: "not-a-date" }],
    }),
  );
  assert.throws(() =>
    validateTrip({
      ...createTrip("Bad"),
      checklist: [{ id: "c-bad", text: "Socks", category: "packing", done: false, quantity: 0 }],
    }),
  );
});
