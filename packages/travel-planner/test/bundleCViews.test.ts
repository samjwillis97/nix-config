import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  VOTER_NAME_STORAGE_KEY,
  buildQuickExpenseAction,
  buildToggledVotes,
  buildTravelerAddAction,
  buildTravelerRemoveAction,
  diffEntrySpendFields,
  formatAgentOwnerSnippets,
  formatBudgetStripMeta,
  formatByteSize,
  formatIdentityPreviewLabel,
  formatMoneyInput,
  formatRemoteHumanSyncNotice,
  formatSignedMoney,
  formatVarianceLabel,
  isReadOnlyBannerText,
  parseMoneyMinor,
  parseShareLinkWithMode,
  readVoterName,
  resolveDefaultVoterName,
  shouldDefaultMobileToToday,
  shouldShowAddMeToSplit,
  summarizeVotes,
  writeVoterName,
  type StorageLike,
} from "../src/bundleCViews.ts";
import { propose } from "../src/model.ts";
import type { Entry, Trip } from "../src/types.ts";

function makeMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

function makeTrip(overrides?: Partial<Trip>): Trip {
  return {
    id: "trip-1",
    revision: 0,
    title: "Autumn Rail Loop",
    currency: "EUR",
    travelers: [
      { id: "t-alex", name: "Alex" },
      { id: "t-sam", name: "Sam" },
    ],
    days: [
      { id: "d-1", title: "Day 1 · Paris" },
      { id: "d-ideas", title: "Ideas", kind: "bucket" },
    ],
    entries: [
      {
        id: "e-hotel",
        kind: "stay",
        title: "Hotel Marais",
        dayId: "d-1",
        costMinor: 20000,
        actualCostMinor: 22000,
        booked: true,
        paidBy: "t-alex",
        splitMode: "equal",
      },
      {
        id: "e-grp",
        kind: "group",
        title: "Dinner choice",
        dayId: "d-1",
        activeOptionId: "e-opt-1",
      },
      {
        id: "e-opt-1",
        kind: "meal",
        title: "Bistro Paul Bert",
        dayId: "d-1",
        parentId: "e-grp",
        costMinor: 9000,
        votes: { Alex: "up" },
      },
      {
        id: "e-opt-2",
        kind: "meal",
        title: "Le Servan",
        dayId: "d-1",
        parentId: "e-grp",
        costMinor: 11000,
        votes: { Alex: "up", Sam: "veto" },
      },
    ],
    places: [],
    ...overrides,
  };
}

describe("bundleCViews pure helpers", () => {
  it("reads, writes, and resolves default voter name safely", () => {
    const storage = makeMemoryStorage();
    const trip = makeTrip();
    assert.equal(readVoterName(storage), "");
    assert.equal(resolveDefaultVoterName(trip, readVoterName(storage)), "Alex");

    writeVoterName("  Sam  ", storage);
    assert.equal(storage.getItem(VOTER_NAME_STORAGE_KEY), "Sam");
    assert.equal(readVoterName(storage), "Sam");
    assert.equal(resolveDefaultVoterName(trip, readVoterName(storage)), "Sam");
  });

  it("summarizes and toggles votes without overwriting other voters", () => {
    const existing: Entry["votes"] = { Alex: "up", Sam: "veto" };
    const summary = summarizeVotes(existing);
    assert.equal(summary.upCount, 1);
    assert.equal(summary.vetoCount, 1);
    assert.equal(summary.upTooltip, "+1: Alex");
    assert.equal(summary.vetoTooltip, "Veto: Sam");

    // Switching Sam from veto -> up keeps Alex untouched.
    const switched = buildToggledVotes(existing, "Sam", "up");
    assert.deepEqual(switched, { Alex: "up", Sam: "up" });

    // Toggling Alex's existing "up" removes only Alex.
    const removed = buildToggledVotes(switched, "Alex", "up");
    assert.deepEqual(removed, { Sam: "up" });
  });

  it("parses and formats money across 2-digit and 0-digit currencies", () => {
    assert.equal(formatMoneyInput(1250, "EUR"), "12.50");
    assert.equal(formatMoneyInput(0, "EUR"), "0.00");
    assert.equal(formatMoneyInput(1500, "JPY"), "1500");
    assert.equal(formatMoneyInput(undefined, "EUR"), "");

    assert.deepEqual(parseMoneyMinor("42,50", "EUR"), { value: 4250 });
    assert.deepEqual(parseMoneyMinor("0", "EUR"), { value: 0 });
    assert.deepEqual(parseMoneyMinor("1800", "JPY"), { value: 1800 });
    assert.deepEqual(parseMoneyMinor("", "EUR"), { value: undefined });
    assert.ok(parseMoneyMinor("-5", "EUR").error !== undefined);
    assert.ok(parseMoneyMinor("abc", "EUR").error !== undefined);
  });

  it("formats signed amounts, variance labels, and budget strip metadata", () => {
    assert.equal(formatSignedMoney(4250, "EUR"), "+€42.50");
    assert.equal(formatSignedMoney(-1500, "EUR"), "-€15.00");
    assert.equal(formatSignedMoney(0, "EUR"), "€0.00");

    assert.equal(formatVarianceLabel(4200, "EUR"), "+€42.00 over");
    assert.equal(formatVarianceLabel(-1500, "EUR"), "-€15.00 under");
    assert.equal(formatVarianceLabel(0, "EUR"), "On budget");

    const meta = formatBudgetStripMeta(makeTrip());
    assert.equal(meta.showActual, true);
    assert.equal(meta.actualLabel, "Actual €220.00");
    assert.equal(meta.showSettleUp, true);
    assert.equal(meta.settleUpLabel, "· 1 settle-up");

    const emptyMeta = formatBudgetStripMeta(makeTrip({ entries: [], travelers: [] }));
    assert.equal(emptyMeta.showActual, false);
    assert.equal(emptyMeta.showSettleUp, false);
  });

  it("builds valid Quick Expense entry.add action applied cleanly by model", () => {
    const trip = makeTrip();
    const missingTitle = buildQuickExpenseAction(trip, {
      title: " ",
      amount: "12.50",
      currency: "EUR",
      paidBy: "t-sam",
      splitEqually: true,
    });
    assert.ok(missingTitle.error !== undefined);

    const built = buildQuickExpenseAction(trip, {
      title: "Metro pass",
      amount: "24.50",
      currency: "EUR",
      paidBy: "t-sam",
      splitEqually: true,
    });
    assert.equal(built.error, undefined);
    assert.ok(built.action !== undefined);
    const updated = propose(trip, {
      tripId: trip.id,
      revision: trip.revision,
      actions: [built.action],
    });
    const added = updated.entries.find((e) => e.title === "Metro pass");
    assert.ok(added !== undefined);
    assert.equal(added.kind, "note");
    assert.equal(added.actualCostMinor, 2450);
    assert.equal(added.paidBy, "t-sam");
    assert.equal(added.splitMode, "equal");
    assert.equal(added.dayId, "d-1");
  });

  it("builds valid traveler add and remove actions", () => {
    const trip = makeTrip();
    const add = buildTravelerAddAction(trip, "Jordan");
    assert.ok(add.action !== undefined);
    const afterAdd = propose(trip, {
      tripId: trip.id,
      revision: trip.revision,
      actions: [add.action],
    });
    assert.equal(afterAdd.travelers?.length, 3);
    assert.equal(afterAdd.travelers?.[2]?.name, "Jordan");

    const remove = buildTravelerRemoveAction(afterAdd, "t-sam");
    const afterRemove = propose(afterAdd, {
      tripId: afterAdd.id,
      revision: afterAdd.revision,
      actions: [remove],
    });
    assert.deepEqual(
      afterRemove.travelers?.map((t) => t.name),
      ["Alex", "Jordan"],
    );
  });

  it("computes minimal spend field diffs including clearing and preserving zero", () => {
    const existing = makeTrip().entries[0];
    const unchanged = diffEntrySpendFields(existing, {
      actualCostMinor: 22000,
      paidBy: "t-alex",
      splitMode: "equal",
      splitAmong: undefined,
    });
    assert.equal(unchanged.changed, false);

    const zeroed = diffEntrySpendFields(existing, {
      actualCostMinor: 0,
      paidBy: "t-alex",
      splitMode: "equal",
      splitAmong: undefined,
    });
    assert.equal(zeroed.changed, true);
    assert.equal(zeroed.fields.actualCostMinor, 0);

    const cleared = diffEntrySpendFields(existing, {
      actualCostMinor: undefined,
      paidBy: undefined,
      splitMode: undefined,
      splitAmong: undefined,
    });
    assert.equal(cleared.changed, true);
    assert.equal(cleared.fields.actualCostMinor, null);
    assert.equal(cleared.fields.paidBy, "");
  });

  it("parses #share/<tripId>/<key> with optional ?mode=view and formats metadata", () => {
    assert.deepEqual(parseShareLinkWithMode("#share/trip-1/abc123"), {
      tripId: "trip-1",
      key: "abc123",
      readOnly: false,
    });
    assert.deepEqual(parseShareLinkWithMode("#share/trip-1/abc123?mode=view"), {
      tripId: "trip-1",
      key: "abc123",
      readOnly: true,
    });
    assert.deepEqual(parseShareLinkWithMode("#share/trip%201/key_2?mode=view&foo=1"), {
      tripId: "trip 1",
      key: "key_2",
      readOnly: true,
    });
    const validOwnerToken = "owner_token_0123456789ABCDEF";
    assert.deepEqual(parseShareLinkWithMode(`#share/trip-1/abc123?owner=${validOwnerToken}`), {
      tripId: "trip-1",
      key: "abc123",
      readOnly: false,
      ownerToken: validOwnerToken,
    });
    assert.deepEqual(
      parseShareLinkWithMode(`#share/trip-1/abc123?owner=${validOwnerToken}&mode=view`),
      {
        tripId: "trip-1",
        key: "abc123",
        readOnly: true,
      },
    );
    assert.equal(parseShareLinkWithMode("#share/trip-1/abc123?owner=bad"), null);
    assert.equal(parseShareLinkWithMode("#/trip/123"), null);
    assert.equal(parseShareLinkWithMode("#share/only-one"), null);

    assert.equal(
      isReadOnlyBannerText("snapshot"),
      "Viewing read-only snapshot · Save a copy to edit",
    );
    assert.equal(
      isReadOnlyBannerText("share"),
      "Viewing read-only shared trip · Save a copy to edit",
    );
    assert.equal(formatByteSize(512), "512 B");
    assert.equal(formatByteSize(2048), "2.0 KB");
  });

  it("formats identity preview, remote sync notices, split check, and owner MCP snippets", () => {
    assert.equal(formatIdentityPreviewLabel({ personName: "Sam", deviceName: "Mac" }), "Sam · Mac");
    assert.equal(formatIdentityPreviewLabel({ personName: "", deviceName: "iPhone" }), "iPhone");
    assert.equal(formatIdentityPreviewLabel({ personName: "", deviceName: "" }), "This device");

    assert.equal(
      formatRemoteHumanSyncNotice("Sam · iPhone", "Synced change from peer"),
      "Updated by Sam · iPhone",
    );
    assert.equal(
      formatRemoteHumanSyncNotice("   ", "Synced change from peer"),
      "Synced change from peer",
    );
    assert.equal(
      formatRemoteHumanSyncNotice(undefined, "Synced change from peer"),
      "Synced change from peer",
    );

    const trip = makeTrip();
    assert.equal(shouldShowAddMeToSplit(trip, ""), true);
    assert.equal(shouldShowAddMeToSplit(trip, "Jordan"), true);
    assert.equal(shouldShowAddMeToSplit(trip, "sam"), false);
    assert.equal(shouldShowAddMeToSplit(makeTrip({ travelers: [] }), "Jordan"), false);

    const bare = formatAgentOwnerSnippets("", "packages/travel-planner/server/mcp.ts");
    assert.equal(bare.hint, "");
    assert.equal(bare.remoteMcpUrl, "https://waybook.williscloud.org/mcp");
    assert.equal(bare.pairCommand, "waybook-mcp pair");
    assert.equal(
      bare.claudeCommand,
      "claude mcp add waybook -- node packages/travel-planner/server/mcp.ts",
    );
    assert.equal(
      bare.httpServerCommand,
      'WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182',
    );
    const parsedBareDesktop = JSON.parse(bare.claudeDesktopJson) as {
      mcpServers: { waybook: { command: string; env?: Record<string, string> } };
    };
    assert.deepEqual(parsedBareDesktop.mcpServers.waybook, { command: "waybook-mcp" });

    const customOrigin = formatAgentOwnerSnippets(
      "",
      "packages/travel-planner/server/mcp.ts",
      "https://trips.example.com///",
    );
    assert.equal(customOrigin.remoteMcpUrl, "https://trips.example.com/mcp");
    const httpOrigin = formatAgentOwnerSnippets(
      "",
      "packages/travel-planner/server/mcp.ts",
      "http://127.0.0.1:4180/",
    );
    assert.equal(httpOrigin.remoteMcpUrl, "http://127.0.0.1:4180/mcp");
    const invalidOrigin = formatAgentOwnerSnippets(
      "",
      "packages/travel-planner/server/mcp.ts",
      "file:///tmp",
    );
    assert.equal(invalidOrigin.remoteMcpUrl, "https://waybook.williscloud.org/mcp");

    const named = formatAgentOwnerSnippets("  Sam  ", "packages/travel-planner/server/mcp.ts");
    assert.equal(named.ownerName, "Sam");
    assert.equal(named.hint, "Agents sign edits as Sam's <agent>");
    assert.equal(named.pairCommand, 'WAYBOOK_OWNER="Sam" waybook-mcp pair');
    assert.equal(
      named.claudeCommand,
      'claude mcp add waybook -- node packages/travel-planner/server/mcp.ts --owner "Sam"',
    );
    assert.equal(named.stdioCommand, 'node packages/travel-planner/server/mcp.ts --owner "Sam"');
    assert.equal(
      named.httpServerCommand,
      'WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182 --owner "Sam"',
    );
    const parsedNamedDesktop = JSON.parse(named.claudeDesktopJson) as {
      mcpServers: { waybook: { command: string; env?: Record<string, string> } };
    };
    assert.deepEqual(parsedNamedDesktop.mcpServers.waybook, {
      command: "waybook-mcp",
      env: { WAYBOOK_OWNER: "Sam" },
    });
    const parsedOpenCode = JSON.parse(named.opencodeJson) as {
      mcp: { waybook: { command: string[] } };
    };
    assert.deepEqual(parsedOpenCode.mcp.waybook.command, [
      "node",
      "packages/travel-planner/server/mcp.ts",
      "--owner",
      "Sam",
    ]);

    const possessiveS = formatAgentOwnerSnippets("Chris", "packages/travel-planner/server/mcp.ts");
    assert.equal(possessiveS.hint, "Agents sign edits as Chris' <agent>");
  });

  it("defaults mobile tab to Today only when todayIso falls within dated trip span", () => {
    const datedTrip = makeTrip({
      startDate: "2026-08-10",
      days: [
        { id: "d1", title: "Day 1", date: "2026-08-10" },
        { id: "d2", title: "Day 2", date: "2026-08-11" },
        { id: "d3", title: "Day 3", date: "2026-08-12" },
        { id: "ideas", title: "Ideas", kind: "bucket" },
      ],
    });
    assert.equal(shouldDefaultMobileToToday(datedTrip, "2026-08-09"), false);
    assert.equal(shouldDefaultMobileToToday(datedTrip, "2026-08-10"), true);
    assert.equal(shouldDefaultMobileToToday(datedTrip, "2026-08-11"), true);
    assert.equal(shouldDefaultMobileToToday(datedTrip, "2026-08-12"), true);
    assert.equal(shouldDefaultMobileToToday(datedTrip, "2026-08-13"), false);

    const undatedTrip = makeTrip({
      days: [{ id: "d1", title: "Day 1" }],
    });
    assert.equal(shouldDefaultMobileToToday(undatedTrip, "2026-08-10"), false);
  });
});
