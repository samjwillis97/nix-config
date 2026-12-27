import { convertMinor, formatMoney } from "./fx.ts";
import { isActiveEntry } from "./model.ts";
import type { Entry, Trip } from "./types.ts";

export interface TravelerLike {
  readonly id: string;
  readonly name: string;
}

export type SplitModeLike = "equal" | "exact" | "percent";

export interface ExpenseSplitLike {
  readonly travelerId: string;
  readonly amountMinor?: number;
  readonly percent?: number;
}

export type EntryWithExpenses = Entry & {
  actualCostMinor?: number;
  paidBy?: string;
  splitMode?: SplitModeLike;
  splitAmong?: readonly ExpenseSplitLike[];
};

export type TripWithExpenses = Omit<Trip, "entries"> & {
  travelers?: readonly TravelerLike[];
  entries: EntryWithExpenses[];
};

export interface DaySpendSummary {
  readonly dayId: string;
  readonly dayTitle: string;
  readonly estimatedMinor: number;
  readonly actualMinor: number;
  readonly varianceMinor: number;
}

export interface ExpenseRow {
  readonly entryId: string;
  readonly dayId?: string;
  readonly title: string;
  readonly kind: Entry["kind"];
  readonly estimatedMinor: number;
  readonly actualMinor?: number;
  readonly effectiveMinor: number;
  readonly rawCurrency: string;
  readonly paidBy?: string;
  readonly splitMode?: SplitModeLike;
  readonly splitCount: number;
  readonly booked: boolean;
}

export interface SpendSummary {
  readonly currency: string;
  readonly bookedMinor: number;
  readonly plannedMinor: number;
  readonly ideasMinor: number;
  readonly estimatedTotalMinor: number;
  readonly actualMinor: number;
  readonly estimatedOnActualizedMinor: number;
  readonly varianceOnActualizedMinor: number;
  readonly totalVarianceMinor: number;
  readonly actualizedCount: number;
  readonly unactualizedCostedCount: number;
  readonly missingCurrencies: readonly string[];
  readonly unconvertedCount: number;
  readonly byDay: readonly DaySpendSummary[];
  readonly expenseRows: readonly ExpenseRow[];
}

export interface TravelerBalance {
  readonly id: string;
  readonly name: string;
  readonly paidMinor: number;
  readonly owedMinor: number;
  readonly netMinor: number;
}

export interface DebtTransfer {
  readonly fromId: string;
  readonly fromName: string;
  readonly toId: string;
  readonly toName: string;
  readonly amountMinor: number;
}

export interface GroupBalances {
  readonly currency: string;
  readonly totalSharedMinor: number;
  readonly unallocatedMinor: number;
  readonly travelers: readonly TravelerBalance[];
  readonly transfers: readonly DebtTransfer[];
  readonly warnings: readonly string[];
}

function compareIds(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function resolveAmountMinor(
  trip: TripWithExpenses,
  entry: EntryWithExpenses,
  nativeMinor: number,
): { minor: number | null; currency: string } {
  const fromCurrency = entry.costCurrency ?? trip.currency;
  if (fromCurrency === trip.currency) {
    return { minor: nativeMinor, currency: trip.currency };
  }
  const rate = entry.fxRateFixed ?? trip.fxRates?.[fromCurrency]?.rate;
  if (rate === undefined) {
    return { minor: null, currency: fromCurrency };
  }
  return {
    minor: convertMinor(nativeMinor, fromCurrency, trip.currency, rate),
    currency: fromCurrency,
  };
}

function splitEqually(totalMinor: number, travelerIds: readonly string[]): Map<string, number> {
  const uniqueIds = [...new Set(travelerIds)].sort(compareIds);
  const shares = new Map<string, number>();
  const count = uniqueIds.length;
  if (count === 0) {
    return shares;
  }
  const base = Math.floor(totalMinor / count);
  const remainder = totalMinor - base * count;
  for (let i = 0; i < count; i += 1) {
    shares.set(uniqueIds[i], base + (i < remainder ? 1 : 0));
  }
  return shares;
}

function adjustSharesToTotal(shares: Map<string, number>, targetTotal: number): void {
  const ids = [...shares.keys()].sort(compareIds);
  if (ids.length === 0) {
    return;
  }
  let current = 0;
  for (const id of ids) {
    current += shares.get(id) ?? 0;
  }
  let diff = targetTotal - current;
  let index = 0;
  let stallCount = 0;
  while (diff !== 0 && stallCount < ids.length) {
    const id = ids[index % ids.length];
    const value = shares.get(id) ?? 0;
    if (diff > 0) {
      shares.set(id, value + 1);
      diff -= 1;
      stallCount = 0;
    } else if (value > 0) {
      shares.set(id, value - 1);
      diff += 1;
      stallCount = 0;
    } else {
      stallCount += 1;
    }
    index += 1;
  }
}

export function computeSpendSummary(trip: TripWithExpenses): SpendSummary {
  let bookedMinor = 0;
  let plannedMinor = 0;
  let ideasMinor = 0;
  let actualMinor = 0;
  let estimatedOnActualizedMinor = 0;
  let actualizedCount = 0;
  let unactualizedCostedCount = 0;
  let unconvertedCount = 0;
  const missingCurrencies = new Set<string>();

  const dayById = new Map(trip.days.map((day) => [day.id, day]));
  const dayTotals = new Map<
    string,
    { dayTitle: string; estimatedMinor: number; actualMinor: number }
  >();
  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    dayTotals.set(day.id, { dayTitle: day.title, estimatedMinor: 0, actualMinor: 0 });
  }

  const tripTravelerCount = trip.travelers?.length ?? 0;
  const expenseRows: ExpenseRow[] = [];

  for (const entry of trip.entries) {
    if (entry.kind === "group" || !isActiveEntry(trip, entry)) {
      continue;
    }

    const rawEstimated = entry.costMinor ?? 0;
    const resolvedEstimated = resolveAmountMinor(trip, entry, rawEstimated);
    if (resolvedEstimated.minor === null) {
      unconvertedCount += 1;
      missingCurrencies.add(resolvedEstimated.currency);
      continue;
    }

    let convertedActual: number | undefined;
    if (entry.actualCostMinor !== undefined) {
      const resolvedActual = resolveAmountMinor(trip, entry, entry.actualCostMinor);
      if (resolvedActual.minor === null) {
        unconvertedCount += 1;
        missingCurrencies.add(resolvedActual.currency);
        continue;
      }
      convertedActual = resolvedActual.minor;
    }

    const estimated = resolvedEstimated.minor;
    if (entry.isIdea === true) {
      ideasMinor += estimated;
      continue;
    }

    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    if (entry.dayId === undefined || day === undefined || day.kind === "bucket") {
      ideasMinor += estimated;
      continue;
    }

    if (entry.booked === true) {
      bookedMinor += estimated;
    } else {
      plannedMinor += estimated;
    }

    const dayBucket = dayTotals.get(day.id);
    if (dayBucket) {
      dayBucket.estimatedMinor += estimated;
      if (convertedActual !== undefined) {
        dayBucket.actualMinor += convertedActual;
      }
    }

    if (convertedActual !== undefined) {
      actualMinor += convertedActual;
      estimatedOnActualizedMinor += estimated;
      actualizedCount += 1;
    } else if (estimated > 0) {
      unactualizedCostedCount += 1;
    }

    if (estimated > 0 || convertedActual !== undefined || entry.paidBy !== undefined) {
      const rawSplits =
        entry.splitAmong && entry.splitAmong.length > 0 ? entry.splitAmong : undefined;
      const splitCount =
        rawSplits !== undefined
          ? new Set(rawSplits.map((split) => split.travelerId)).size
          : entry.paidBy !== undefined
            ? tripTravelerCount > 0
              ? tripTravelerCount
              : 1
            : 0;

      const row: ExpenseRow = {
        entryId: entry.id,
        dayId: entry.dayId,
        title: entry.title,
        kind: entry.kind,
        estimatedMinor: estimated,
        ...(convertedActual === undefined ? {} : { actualMinor: convertedActual }),
        effectiveMinor: convertedActual ?? estimated,
        rawCurrency: entry.costCurrency ?? trip.currency,
        ...(entry.paidBy === undefined ? {} : { paidBy: entry.paidBy }),
        ...(entry.splitMode === undefined ? {} : { splitMode: entry.splitMode }),
        splitCount,
        booked: entry.booked === true,
      };
      expenseRows.push(row);
    }
  }

  const estimatedTotalMinor = bookedMinor + plannedMinor;
  const byDay: DaySpendSummary[] = [];
  for (const day of trip.days) {
    const totals = dayTotals.get(day.id);
    if (!totals) {
      continue;
    }
    byDay.push({
      dayId: day.id,
      dayTitle: totals.dayTitle,
      estimatedMinor: totals.estimatedMinor,
      actualMinor: totals.actualMinor,
      varianceMinor: totals.actualMinor - totals.estimatedMinor,
    });
  }

  return {
    currency: trip.currency,
    bookedMinor,
    plannedMinor,
    ideasMinor,
    estimatedTotalMinor,
    actualMinor,
    estimatedOnActualizedMinor,
    varianceOnActualizedMinor: actualMinor - estimatedOnActualizedMinor,
    totalVarianceMinor: actualMinor - estimatedTotalMinor,
    actualizedCount,
    unactualizedCostedCount,
    missingCurrencies: [...missingCurrencies].sort(compareIds),
    unconvertedCount,
    byDay,
    expenseRows,
  };
}

export function simplifyDebts(
  balances: readonly Pick<TravelerBalance, "id" | "name" | "netMinor">[],
): DebtTransfer[] {
  const debtors = balances
    .filter((entry) => entry.netMinor < 0)
    .map((entry) => ({ id: entry.id, name: entry.name, remaining: -entry.netMinor }));
  const creditors = balances
    .filter((entry) => entry.netMinor > 0)
    .map((entry) => ({ id: entry.id, name: entry.name, remaining: entry.netMinor }));

  const transfers: DebtTransfer[] = [];
  while (debtors.length > 0 && creditors.length > 0) {
    debtors.sort((a, b) => b.remaining - a.remaining || compareIds(a.id, b.id));
    creditors.sort((a, b) => b.remaining - a.remaining || compareIds(a.id, b.id));

    const debtor = debtors[0];
    const creditor = creditors[0];
    const amount = Math.min(debtor.remaining, creditor.remaining);
    if (amount <= 0) {
      break;
    }

    transfers.push({
      fromId: debtor.id,
      fromName: debtor.name,
      toId: creditor.id,
      toName: creditor.name,
      amountMinor: amount,
    });

    debtor.remaining -= amount;
    creditor.remaining -= amount;
    if (debtor.remaining === 0) {
      debtors.shift();
    }
    if (creditor.remaining === 0) {
      creditors.shift();
    }
  }

  return transfers;
}

export function computeBalances(trip: TripWithExpenses): GroupBalances {
  const warnings: string[] = [];
  const travelerNames = new Map<string, string>();
  const travelerOrder: string[] = [];
  const declaredTravelerIds: string[] = [];

  const ensureTraveler = (id: string, name = id): void => {
    if (!travelerNames.has(id)) {
      travelerNames.set(id, name);
      travelerOrder.push(id);
    }
  };

  for (const traveler of trip.travelers ?? []) {
    if (!travelerNames.has(traveler.id)) {
      declaredTravelerIds.push(traveler.id);
    }
    ensureTraveler(traveler.id, traveler.name);
  }

  const paidByTraveler = new Map<string, number>();
  const owedByTraveler = new Map<string, number>();
  let totalSharedMinor = 0;
  let totalOwedMinor = 0;

  for (const entry of trip.entries) {
    if (
      entry.kind === "group" ||
      entry.isIdea === true ||
      entry.paidBy === undefined ||
      !isActiveEntry(trip, entry)
    ) {
      continue;
    }

    const rawEffective = entry.actualCostMinor ?? entry.costMinor;
    if (rawEffective === undefined || rawEffective <= 0) {
      continue;
    }

    const resolved = resolveAmountMinor(trip, entry, rawEffective);
    if (resolved.minor === null) {
      warnings.push(
        `Cannot convert "${entry.title}" from ${resolved.currency} to ${trip.currency}: missing FX rate.`,
      );
      continue;
    }
    const effectiveMinor = resolved.minor;
    if (effectiveMinor <= 0) {
      continue;
    }

    ensureTraveler(entry.paidBy);
    paidByTraveler.set(entry.paidBy, (paidByTraveler.get(entry.paidBy) ?? 0) + effectiveMinor);
    totalSharedMinor += effectiveMinor;

    const rawSplits =
      entry.splitAmong && entry.splitAmong.length > 0 ? entry.splitAmong : undefined;

    let shares: Map<string, number>;
    if (!rawSplits) {
      const participants = declaredTravelerIds.length > 0 ? declaredTravelerIds : [entry.paidBy];
      shares = splitEqually(effectiveMinor, participants);
    } else {
      const mode: SplitModeLike = entry.splitMode ?? "equal";
      for (const split of rawSplits) {
        ensureTraveler(split.travelerId);
      }

      if (mode === "exact") {
        shares = new Map<string, number>();
        let sumExact = 0;
        for (const split of rawSplits) {
          if (split.amountMinor === undefined) {
            warnings.push(
              `Exact split on "${entry.title}" is missing amountMinor for "${travelerNames.get(split.travelerId) ?? split.travelerId}".`,
            );
            continue;
          }
          const convertedSplit = resolveAmountMinor(trip, entry, split.amountMinor);
          if (convertedSplit.minor === null) {
            warnings.push(
              `Cannot convert exact split on "${entry.title}" from ${convertedSplit.currency} to ${trip.currency}: missing FX rate.`,
            );
            continue;
          }
          shares.set(split.travelerId, (shares.get(split.travelerId) ?? 0) + convertedSplit.minor);
          sumExact += convertedSplit.minor;
        }
        const diff = effectiveMinor - sumExact;
        if (diff !== 0) {
          if (Math.abs(diff) <= rawSplits.length && shares.size > 0) {
            adjustSharesToTotal(shares, effectiveMinor);
          } else {
            const label = diff > 0 ? "unallocated" : "over-allocated";
            warnings.push(
              `Exact split on "${entry.title}" sums to ${formatMoney(sumExact, trip.currency)} but total is ${formatMoney(effectiveMinor, trip.currency)} (${label} by ${formatMoney(Math.abs(diff), trip.currency)}).`,
            );
          }
        }
      } else if (mode === "percent") {
        const pctByTraveler = new Map<string, number>();
        let totalPct = 0;
        for (const split of rawSplits) {
          const pct =
            typeof split.percent === "number" && Number.isFinite(split.percent) && split.percent > 0
              ? split.percent
              : 0;
          pctByTraveler.set(split.travelerId, (pctByTraveler.get(split.travelerId) ?? 0) + pct);
          totalPct += pct;
        }
        if (totalPct <= 0) {
          warnings.push(
            `Percent split on "${entry.title}" sums to 0%; falling back to an equal split.`,
          );
          shares = splitEqually(
            effectiveMinor,
            rawSplits.map((split) => split.travelerId),
          );
        } else {
          if (Math.abs(totalPct - 100) > 1e-6) {
            warnings.push(
              `Percent split on "${entry.title}" sums to ${Number(totalPct.toFixed(2))}%; normalized to 100%.`,
            );
          }
          shares = new Map<string, number>();
          const sortedIds = [...pctByTraveler.keys()].sort(compareIds);
          for (const id of sortedIds) {
            const pct = pctByTraveler.get(id) ?? 0;
            shares.set(id, Math.round(effectiveMinor * (pct / totalPct)));
          }
          adjustSharesToTotal(shares, effectiveMinor);
        }
      } else {
        shares = splitEqually(
          effectiveMinor,
          rawSplits.map((split) => split.travelerId),
        );
      }
    }

    for (const [travelerId, amount] of shares) {
      ensureTraveler(travelerId);
      owedByTraveler.set(travelerId, (owedByTraveler.get(travelerId) ?? 0) + amount);
      totalOwedMinor += amount;
    }
  }

  const travelers: TravelerBalance[] = travelerOrder.map((id) => {
    const paidMinor = paidByTraveler.get(id) ?? 0;
    const owedMinor = owedByTraveler.get(id) ?? 0;
    return {
      id,
      name: travelerNames.get(id) ?? id,
      paidMinor,
      owedMinor,
      netMinor: paidMinor - owedMinor,
    };
  });

  return {
    currency: trip.currency,
    totalSharedMinor,
    unallocatedMinor: totalSharedMinor - totalOwedMinor,
    travelers,
    transfers: simplifyDebts(travelers),
    warnings,
  };
}

export function formatSettleUpText(trip: Pick<Trip, "title">, balances: GroupBalances): string {
  const lines = [
    `${trip.title} — Settle Up`,
    `Total shared: ${formatMoney(balances.totalSharedMinor, balances.currency)}`,
    "",
  ];

  if (balances.transfers.length === 0) {
    lines.push("Everyone is settled up.");
  } else {
    for (const transfer of balances.transfers) {
      lines.push(
        `- ${transfer.fromName} pays ${transfer.toName} ${formatMoney(transfer.amountMinor, balances.currency)}`,
      );
    }
  }

  if (balances.warnings.length > 0) {
    lines.push("");
    for (const warning of balances.warnings) {
      lines.push(`Note: ${warning}`);
    }
  }

  return lines.join("\n");
}
