import test from "node:test";
import assert from "node:assert/strict";
import {
  computeBalances,
  computeSpendSummary,
  formatSettleUpText,
  simplifyDebts,
  type TripWithExpenses,
} from "../src/expenses.ts";

function makeTrip(overrides: Partial<TripWithExpenses> = {}): TripWithExpenses {
  return {
    id: "trip-1",
    revision: 1,
    title: "Euro & Japan Loop",
    currency: "EUR",
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
    ],
    entries: [],
    places: [],
    ...overrides,
  };
}

test("zero expenses returns zeroed spend summary, empty balances, and settled text", () => {
  const trip = makeTrip({
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
    ],
  });

  const spend = computeSpendSummary(trip);
  assert.equal(spend.currency, "EUR");
  assert.equal(spend.bookedMinor, 0);
  assert.equal(spend.plannedMinor, 0);
  assert.equal(spend.ideasMinor, 0);
  assert.equal(spend.estimatedTotalMinor, 0);
  assert.equal(spend.actualMinor, 0);
  assert.equal(spend.estimatedOnActualizedMinor, 0);
  assert.equal(spend.varianceOnActualizedMinor, 0);
  assert.equal(spend.totalVarianceMinor, 0);
  assert.equal(spend.actualizedCount, 0);
  assert.equal(spend.unactualizedCostedCount, 0);
  assert.deepEqual(spend.missingCurrencies, []);
  assert.equal(spend.unconvertedCount, 0);
  assert.deepEqual(spend.byDay, [
    { dayId: "d1", dayTitle: "Day 1", estimatedMinor: 0, actualMinor: 0, varianceMinor: 0 },
    { dayId: "d2", dayTitle: "Day 2", estimatedMinor: 0, actualMinor: 0, varianceMinor: 0 },
  ]);
  assert.deepEqual(spend.expenseRows, []);

  const balances = computeBalances(trip);
  assert.equal(balances.totalSharedMinor, 0);
  assert.equal(balances.unallocatedMinor, 0);
  assert.deepEqual(balances.transfers, []);
  assert.deepEqual(balances.warnings, []);
  assert.deepEqual(balances.travelers, [
    { id: "alex", name: "Alex", paidMinor: 0, owedMinor: 0, netMinor: 0 },
    { id: "sam", name: "Sam", paidMinor: 0, owedMinor: 0, netMinor: 0 },
  ]);

  assert.equal(
    formatSettleUpText(trip, balances),
    "Euro & Japan Loop — Settle Up\nTotal shared: €0.00\n\nEveryone is settled up.",
  );
});

test("multi-currency spend summary converts AUD, EUR, and zero-decimal JPY and tracks apples-to-apples variance", () => {
  const trip = makeTrip({
    currency: "EUR",
    fxRates: {
      AUD: { rate: 0.6, source: "manual", updatedAt: "2026-12-26" },
      JPY: { rate: 0.006, source: "manual", updatedAt: "2026-12-26" },
    },
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
    ],
    days: [
      { id: "d1", title: "Day 1" },
      { id: "d2", title: "Day 2" },
      { id: "bucket", title: "Someday", kind: "bucket" },
    ],
    entries: [
      {
        id: "e1",
        dayId: "d1",
        kind: "stay",
        title: "Hotel EUR",
        booked: true,
        costMinor: 10000,
        actualCostMinor: 11250,
        paidBy: "alex",
      },
      {
        id: "e2",
        dayId: "d1",
        kind: "leg",
        title: "Airport train AUD",
        booked: false,
        costMinor: 5000, // A$50.00 * 0.6 = €30.00
        costCurrency: "AUD",
      },
      {
        id: "e3",
        dayId: "d2",
        kind: "meal",
        title: "Ramen JPY",
        booked: false,
        costMinor: 2000, // ¥2000 * 0.006 = €12.00
        actualCostMinor: 2500, // ¥2500 * 0.006 = €15.00
        costCurrency: "JPY",
        paidBy: "sam",
      },
      {
        id: "e4",
        dayId: "d2",
        kind: "visit",
        title: "Fixed FX museum",
        booked: true,
        costMinor: 1000, // ¥1000 * 0.007 = €7.00 (overrides dynamic 0.006)
        actualCostMinor: 0, // turned out free!
        costCurrency: "JPY",
        fxRateFixed: 0.007,
      },
      {
        id: "e-idea",
        dayId: "d1",
        kind: "visit",
        title: "Optional tour",
        isIdea: true,
        costMinor: 4000,
        actualCostMinor: 4000,
        paidBy: "alex",
      },
      {
        id: "e-bucket",
        dayId: "bucket",
        kind: "visit",
        title: "Bucket item",
        costMinor: 2500,
      },
      {
        id: "e-notebook",
        kind: "note",
        title: "Notebook budget idea",
        costMinor: 1500,
      },
      {
        id: "e-missing",
        dayId: "d2",
        kind: "meal",
        title: "Street food THB",
        costMinor: 30000,
        costCurrency: "THB",
      },
    ],
  });

  const spend = computeSpendSummary(trip);
  assert.equal(spend.bookedMinor, 10700); // 10000 + 700
  assert.equal(spend.plannedMinor, 4200); // 3000 + 1200
  assert.equal(spend.ideasMinor, 8000); // 4000 + 2500 + 1500
  assert.equal(spend.estimatedTotalMinor, 14900);
  assert.equal(spend.actualMinor, 12750); // 11250 + 1500 + 0
  assert.equal(spend.estimatedOnActualizedMinor, 11900); // 10000 + 1200 + 700
  assert.equal(spend.varianceOnActualizedMinor, 850); // +€8.50 on actualized items
  assert.equal(spend.totalVarianceMinor, -2150); // 12750 - 14900
  assert.equal(spend.actualizedCount, 3);
  assert.equal(spend.unactualizedCostedCount, 1);
  assert.deepEqual(spend.missingCurrencies, ["THB"]);
  assert.equal(spend.unconvertedCount, 1);

  assert.deepEqual(spend.byDay, [
    {
      dayId: "d1",
      dayTitle: "Day 1",
      estimatedMinor: 13000,
      actualMinor: 11250,
      varianceMinor: -1750,
    },
    {
      dayId: "d2",
      dayTitle: "Day 2",
      estimatedMinor: 1900,
      actualMinor: 1500,
      varianceMinor: -400,
    },
  ]);

  const hotelRow = spend.expenseRows.find((row) => row.entryId === "e1");
  assert.deepEqual(hotelRow, {
    entryId: "e1",
    dayId: "d1",
    title: "Hotel EUR",
    kind: "stay",
    estimatedMinor: 10000,
    actualMinor: 11250,
    effectiveMinor: 11250,
    rawCurrency: "EUR",
    paidBy: "alex",
    splitCount: 2,
    booked: true,
  });

  const freeMuseumRow = spend.expenseRows.find((row) => row.entryId === "e4");
  assert.equal(freeMuseumRow?.actualMinor, 0);
  assert.equal(freeMuseumRow?.effectiveMinor, 0);
  assert.equal(freeMuseumRow?.rawCurrency, "JPY");
});

test("equal split distributes indivisible remainder deterministically with zero cents lost", () => {
  const trip = makeTrip({
    travelers: [
      { id: "sam", name: "Sam" },
      { id: "alex", name: "Alex" },
      { id: "jordan", name: "Jordan" },
    ],
    entries: [
      {
        id: "e1",
        dayId: "d1",
        kind: "meal",
        title: "Gelato",
        costMinor: 1000, // €10.00 / 3 = 334, 333, 333
        paidBy: "sam",
        splitMode: "equal",
      },
    ],
  });

  const balances = computeBalances(trip);
  assert.equal(balances.totalSharedMinor, 1000);
  assert.equal(balances.unallocatedMinor, 0);

  const byId = new Map(balances.travelers.map((t) => [t.id, t]));
  assert.equal(byId.get("alex")?.owedMinor, 334);
  assert.equal(byId.get("jordan")?.owedMinor, 333);
  assert.equal(byId.get("sam")?.owedMinor, 333);
  assert.equal(byId.get("sam")?.paidMinor, 1000);
  assert.equal(byId.get("sam")?.netMinor, 667);

  const totalOwed = balances.travelers.reduce((sum, t) => sum + t.owedMinor, 0);
  const totalNet = balances.travelers.reduce((sum, t) => sum + t.netMinor, 0);
  assert.equal(totalOwed, 1000);
  assert.equal(totalNet, 0);

  assert.deepEqual(balances.transfers, [
    { fromId: "alex", fromName: "Alex", toId: "sam", toName: "Sam", amountMinor: 334 },
    { fromId: "jordan", fromName: "Jordan", toId: "sam", toName: "Sam", amountMinor: 333 },
  ]);
});

test("exact split converts FX, adjusts tiny rounding drift, and warns on unallocated remainder", () => {
  const trip = makeTrip({
    currency: "EUR",
    fxRates: {
      JPY: { rate: 0.006123, source: "manual", updatedAt: "2026-12-26" },
    },
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
    ],
    entries: [
      {
        id: "e-fx",
        dayId: "d1",
        kind: "meal",
        title: "Sushi",
        costMinor: 1000, // 1000 * 0.006123 * 100 = 612.3 -> 612
        costCurrency: "JPY",
        paidBy: "alex",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "alex", amountMinor: 333 }, // 204
          { travelerId: "sam", amountMinor: 667 }, // 408
        ],
      },
      {
        id: "e-drift",
        dayId: "d1",
        kind: "meal",
        title: "Izakaya",
        costMinor: 1001, // 613
        costCurrency: "JPY",
        paidBy: "alex",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "alex", amountMinor: 500 }, // 306
          { travelerId: "sam", amountMinor: 501 }, // 307 (sum 613)
        ],
      },
      {
        id: "e-drift-real",
        dayId: "d1",
        kind: "meal",
        title: "Matcha",
        costMinor: 999, // 999 * 0.6123 = 611.68 -> 612
        costCurrency: "JPY",
        paidBy: "sam",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "alex", amountMinor: 333 }, // 203.89 -> 204
          { travelerId: "sam", amountMinor: 333 }, // 204
          { travelerId: "jordan", amountMinor: 333 }, // 204 (here sum=612)
        ],
      },
      {
        id: "e-unalloc",
        dayId: "d2",
        kind: "stay",
        title: "Ryokan",
        costMinor: 10000,
        paidBy: "alex",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "alex", amountMinor: 4000 },
          { travelerId: "sam", amountMinor: 4000 },
        ],
      },
    ],
  });

  const balances = computeBalances(trip);
  assert.equal(balances.unallocatedMinor, 2000);
  assert.equal(balances.warnings.length, 1);
  assert.match(balances.warnings[0], /Ryokan.*unallocated by €20\.00/);
  // Unknown traveler "jordan" referenced in splitAmong is preserved with fallback name = ID.
  const jordan = balances.travelers.find((t) => t.id === "jordan");
  assert.equal(jordan?.name, "jordan");
  assert.equal(jordan?.owedMinor, 204);
});

test("exact split absorbs rounding drift <= participant count without warning", () => {
  const trip = makeTrip({
    currency: "EUR",
    travelers: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
      { id: "c", name: "C" },
    ],
    entries: [
      {
        id: "e1",
        dayId: "d1",
        kind: "meal",
        title: "Coffee",
        costMinor: 100,
        paidBy: "a",
        splitMode: "exact",
        splitAmong: [
          { travelerId: "a", amountMinor: 33 },
          { travelerId: "b", amountMinor: 33 },
          { travelerId: "c", amountMinor: 33 },
        ],
      },
    ],
  });

  const balances = computeBalances(trip);
  assert.equal(balances.warnings.length, 0);
  assert.equal(balances.unallocatedMinor, 0);
  assert.equal(
    balances.travelers.reduce((sum, t) => sum + t.owedMinor, 0),
    100,
  );
  assert.equal(balances.travelers[0].owedMinor, 34);
  assert.equal(balances.travelers[1].owedMinor, 33);
  assert.equal(balances.travelers[2].owedMinor, 33);
});

test("percent split normalizes shares and preserves exact total minor units", () => {
  const trip = makeTrip({
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
      { id: "jordan", name: "Jordan" },
    ],
    entries: [
      {
        id: "e1",
        dayId: "d1",
        kind: "stay",
        title: "Airbnb",
        costMinor: 10001,
        paidBy: "alex",
        splitMode: "percent",
        splitAmong: [
          { travelerId: "alex", percent: 50 },
          { travelerId: "sam", percent: 30 },
          { travelerId: "jordan", percent: 20 },
        ],
      },
      {
        id: "e2",
        dayId: "d2",
        kind: "meal",
        title: "Tapas",
        costMinor: 9000,
        paidBy: "sam",
        splitMode: "percent",
        splitAmong: [
          { travelerId: "alex", percent: 1 },
          { travelerId: "sam", percent: 2 },
        ],
      },
    ],
  });

  const balances = computeBalances(trip);
  assert.equal(balances.unallocatedMinor, 0);
  assert.equal(balances.totalSharedMinor, 19001);
  assert.equal(balances.warnings.length, 1);
  assert.match(balances.warnings[0], /Tapas.*3%.*normalized to 100%/);

  const byId = new Map(balances.travelers.map((t) => [t.id, t]));
  // Airbnb: 5001, 3000, 2000 (sum 10001); Tapas: 3000, 6000 (sum 9000)
  assert.equal(byId.get("alex")?.owedMinor, 8001);
  assert.equal(byId.get("sam")?.owedMinor, 9000);
  assert.equal(byId.get("jordan")?.owedMinor, 2000);
  assert.equal(
    balances.travelers.reduce((sum, t) => sum + t.netMinor, 0),
    0,
  );
});

test("simplifyDebts produces minimal transfers and exact conservation for 3, 4, and 5 travelers", () => {
  const cases = [
    [
      { id: "a", name: "A", netMinor: 1000 },
      { id: "b", name: "B", netMinor: -600 },
      { id: "c", name: "C", netMinor: -400 },
    ],
    [
      { id: "a", name: "A", netMinor: 3500 },
      { id: "b", name: "B", netMinor: 1500 },
      { id: "c", name: "C", netMinor: -2000 },
      { id: "d", name: "D", netMinor: -3000 },
    ],
    [
      { id: "a", name: "A", netMinor: 5000 },
      { id: "b", name: "B", netMinor: 2500 },
      { id: "c", name: "C", netMinor: -1000 },
      { id: "d", name: "D", netMinor: -2500 },
      { id: "e", name: "E", netMinor: -4000 },
    ],
  ];

  for (const nets of cases) {
    const transfers = simplifyDebts(nets);
    assert.ok(transfers.length <= nets.length - 1);

    const positiveSum = nets.filter((n) => n.netMinor > 0).reduce((sum, n) => sum + n.netMinor, 0);
    const transferSum = transfers.reduce((sum, t) => sum + t.amountMinor, 0);
    assert.equal(transferSum, positiveSum);

    // Verify every single traveler ends at exactly 0 after applying transfers.
    const settled = new Map(nets.map((n) => [n.id, n.netMinor]));
    for (const transfer of transfers) {
      assert.ok(transfer.amountMinor > 0);
      settled.set(transfer.fromId, (settled.get(transfer.fromId) ?? 0) + transfer.amountMinor);
      settled.set(transfer.toId, (settled.get(transfer.toId) ?? 0) - transfer.amountMinor);
    }
    for (const balance of settled.values()) {
      assert.equal(balance, 0);
    }
  }

  // Exact greedy check on the 5-person case:
  // e(-4000)->a(5000): 4000; d(-2500)->b(2500): 2500; c(-1000)->a(1000): 1000 => 3 transfers!
  const fiveTransfers = simplifyDebts(cases[2]);
  assert.deepEqual(fiveTransfers, [
    { fromId: "e", fromName: "E", toId: "a", toName: "A", amountMinor: 4000 },
    { fromId: "d", fromName: "D", toId: "b", toName: "B", amountMinor: 2500 },
    { fromId: "c", fromName: "C", toId: "a", toName: "A", amountMinor: 1000 },
  ]);
});

test("inactive Choice Group options and group headers are excluded from spend and balances", () => {
  const trip = makeTrip({
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
    ],
    entries: [
      {
        id: "g1",
        dayId: "d1",
        kind: "group",
        title: "Hotel choice",
        costMinor: 99999,
        paidBy: "alex",
        activeOptionId: "opt-b",
      },
      {
        id: "opt-a",
        dayId: "d1",
        parentId: "g1",
        kind: "stay",
        title: "Expensive option A",
        booked: true,
        costMinor: 50000,
        actualCostMinor: 52000,
        paidBy: "alex",
      },
      {
        id: "opt-b",
        dayId: "d1",
        parentId: "g1",
        kind: "stay",
        title: "Chosen option B",
        booked: true,
        costMinor: 20000,
        actualCostMinor: 18500,
        paidBy: "sam",
      },
    ],
  });

  const spend = computeSpendSummary(trip);
  assert.equal(spend.bookedMinor, 20000);
  assert.equal(spend.estimatedTotalMinor, 20000);
  assert.equal(spend.actualMinor, 18500);
  assert.equal(spend.varianceOnActualizedMinor, -1500);
  assert.deepEqual(
    spend.expenseRows.map((row) => row.entryId),
    ["opt-b"],
  );

  const balances = computeBalances(trip);
  assert.equal(balances.totalSharedMinor, 18500);
  assert.deepEqual(balances.transfers, [
    { fromId: "alex", fromName: "Alex", toId: "sam", toName: "Sam", amountMinor: 9250 },
  ]);
});

test("formatSettleUpText produces clean copy-ready message text", () => {
  const trip = makeTrip({
    title: "Kyoto Spring",
    currency: "EUR",
    travelers: [
      { id: "alex", name: "Alex" },
      { id: "sam", name: "Sam" },
    ],
    entries: [
      {
        id: "e1",
        dayId: "d1",
        kind: "stay",
        title: "Hotel",
        costMinor: 8500,
        paidBy: "sam",
      },
    ],
  });

  const balances = computeBalances(trip);
  assert.equal(
    formatSettleUpText(trip, balances),
    "Kyoto Spring — Settle Up\nTotal shared: €85.00\n\n- Alex pays Sam €42.50",
  );
});
