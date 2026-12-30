// Durable Object SQLite budget and per-IP rate-limit guard for Amazon Location.
// Enforces a hard daily global spend ceiling in micro-USD plus per-client
// sliding-window rate limits so AWS API usage can never run away unchecked.

import type { SqlLike } from "./index.ts";

export type LocationOperation = "map_tile" | "map_asset" | "place_search" | "place_storage";

export interface BudgetPolicy {
  readonly dailyBudgetMicroUsd: number;
  readonly ipMapWindowMs: number;
  readonly ipMapMaxRequests: number;
  readonly ipSearchWindowMs: number;
  readonly ipSearchMaxRequests: number;
  readonly ipStorageWindowMs: number;
  readonly ipStorageMaxRequests: number;
}

export interface BudgetCheckDecision {
  readonly allowed: boolean;
  readonly reason?: "daily_budget_exceeded" | "rate_limited";
  readonly retryAfterSeconds?: number;
  readonly spentMicroUsd: number;
  readonly dailyBudgetMicroUsd: number;
}

export interface DailyBudgetSummary {
  readonly day: string;
  readonly spentMicroUsd: number;
  readonly dailyBudgetMicroUsd: number;
  readonly mapCalls: number;
  readonly searchCalls: number;
  readonly storageCalls: number;
}

// Conservative micro-USD unit cost estimates matching Amazon Location v2 list
// prices ($0.04/1k tiles, $0.50/1k SingleUse SearchText, $4.00/1k Storage).
export const OPERATION_COST_MICRO_USD: Readonly<Record<LocationOperation, number>> = {
  map_tile: 40,
  map_asset: 40,
  place_search: 500,
  place_storage: 4_000,
};

const MICRO_USD_PER_CENT = 10_000;
export const DEFAULT_DAILY_BUDGET_CENTS = 200; // $2.00 / day (~$60 / mo hard cap)
const DEFAULT_IP_MAP_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_IP_MAP_MAX_REQUESTS = 2_400;
const DEFAULT_IP_SEARCH_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_IP_SEARCH_MAX_REQUESTS = 30;
const DEFAULT_IP_STORAGE_WINDOW_MS = 60 * 60 * 1000;
const DEFAULT_IP_STORAGE_MAX_REQUESTS = 20;
const RETAINED_DAYS = 7;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MAX_CLIENT_KEY_CHARS = 128;

const CREATE_DAILY_USAGE_SQL = `CREATE TABLE IF NOT EXISTS daily_usage (
  day TEXT PRIMARY KEY,
  spent_micro_usd INTEGER NOT NULL,
  map_calls INTEGER NOT NULL,
  search_calls INTEGER NOT NULL,
  storage_calls INTEGER NOT NULL
)`;

const CREATE_RATE_WINDOWS_SQL = `CREATE TABLE IF NOT EXISTS rate_windows (
  bucket_key TEXT PRIMARY KEY,
  window_start_ms INTEGER NOT NULL,
  count INTEGER NOT NULL
)`;

const SELECT_DAILY_SQL =
  "SELECT spent_micro_usd, map_calls, search_calls, storage_calls FROM daily_usage WHERE day = ?";

const UPSERT_DAILY_SQL = `INSERT INTO daily_usage (day, spent_micro_usd, map_calls, search_calls, storage_calls)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(day) DO UPDATE SET
  spent_micro_usd = excluded.spent_micro_usd,
  map_calls = excluded.map_calls,
  search_calls = excluded.search_calls,
  storage_calls = excluded.storage_calls`;

const PRUNE_DAILY_SQL = "DELETE FROM daily_usage WHERE day < ?";

const SELECT_WINDOW_SQL = "SELECT window_start_ms, count FROM rate_windows WHERE bucket_key = ?";

const UPSERT_WINDOW_SQL = `INSERT INTO rate_windows (bucket_key, window_start_ms, count)
VALUES (?, ?, ?)
ON CONFLICT(bucket_key) DO UPDATE SET
  window_start_ms = excluded.window_start_ms,
  count = excluded.count`;

const PRUNE_WINDOWS_SQL = "DELETE FROM rate_windows WHERE window_start_ms < ?";

// Builds the default budget policy from a daily cap in US cents.
export function budgetPolicyFromCents(
  dailyBudgetCents: number = DEFAULT_DAILY_BUDGET_CENTS,
): BudgetPolicy {
  const safeCents =
    Number.isFinite(dailyBudgetCents) && dailyBudgetCents >= 0
      ? Math.floor(dailyBudgetCents)
      : DEFAULT_DAILY_BUDGET_CENTS;
  return {
    dailyBudgetMicroUsd: safeCents * MICRO_USD_PER_CENT,
    ipMapWindowMs: DEFAULT_IP_MAP_WINDOW_MS,
    ipMapMaxRequests: DEFAULT_IP_MAP_MAX_REQUESTS,
    ipSearchWindowMs: DEFAULT_IP_SEARCH_WINDOW_MS,
    ipSearchMaxRequests: DEFAULT_IP_SEARCH_MAX_REQUESTS,
    ipStorageWindowMs: DEFAULT_IP_STORAGE_WINDOW_MS,
    ipStorageMaxRequests: DEFAULT_IP_STORAGE_MAX_REQUESTS,
  };
}

// Formats a UTC millisecond timestamp as YYYY-MM-DD.
export function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

// Reads a numeric column defensively from a SQLite row.
function rowInt(row: Record<string, unknown>, column: string): number {
  const value = row[column];
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }
  return 0;
}

// Maps an operation to its per-client rate-limit bucket name and thresholds.
function rateLimitFor(
  operation: LocationOperation,
  policy: BudgetPolicy,
): { readonly group: string; readonly windowMs: number; readonly max: number } {
  switch (operation) {
    case "map_tile":
    case "map_asset":
      return {
        group: "map",
        windowMs: policy.ipMapWindowMs,
        max: policy.ipMapMaxRequests,
      };
    case "place_search":
      return {
        group: "search",
        windowMs: policy.ipSearchWindowMs,
        max: policy.ipSearchMaxRequests,
      };
    case "place_storage":
      return {
        group: "storage",
        windowMs: policy.ipStorageWindowMs,
        max: policy.ipStorageMaxRequests,
      };
  }
}

// Seconds remaining until the next UTC midnight reset.
function secondsUntilUtcMidnight(nowMs: number): number {
  const nextMidnight = (Math.floor(nowMs / MS_PER_DAY) + 1) * MS_PER_DAY;
  return Math.max(1, Math.ceil((nextMidnight - nowMs) / 1000));
}

// Sanitizes a caller identifier (IP or session key) for SQLite keying.
function normalizeClientKey(clientKey: string): string {
  const trimmed = clientKey.trim();
  if (trimmed === "") {
    return "anonymous";
  }
  return trimmed.slice(0, MAX_CLIENT_KEY_CHARS);
}

// Pure SQLite-backed budget and rate-limit engine for Amazon Location requests.
export class LocationBudgetCore {
  readonly #sql: SqlLike;

  constructor(sql: SqlLike) {
    this.#sql = sql;
    this.#sql.exec(CREATE_DAILY_USAGE_SQL);
    this.#sql.exec(CREATE_RATE_WINDOWS_SQL);
  }

  // Checks both per-client rate limit and global daily spend cap, recording
  // usage atomically when allowed.
  consume(
    operation: LocationOperation,
    clientKey: string,
    nowMs: number,
    policy: BudgetPolicy = budgetPolicyFromCents(),
  ): BudgetCheckDecision {
    const day = utcDayKey(nowMs);
    const current = this.#readDay(day);
    const cost = OPERATION_COST_MICRO_USD[operation];

    if (current.spentMicroUsd + cost > policy.dailyBudgetMicroUsd) {
      return {
        allowed: false,
        reason: "daily_budget_exceeded",
        retryAfterSeconds: secondsUntilUtcMidnight(nowMs),
        spentMicroUsd: current.spentMicroUsd,
        dailyBudgetMicroUsd: policy.dailyBudgetMicroUsd,
      };
    }

    const limit = rateLimitFor(operation, policy);
    const bucketKey = `${limit.group}:${normalizeClientKey(clientKey)}`;
    const windowState = this.#readWindow(bucketKey);

    let windowStartMs = nowMs;
    let count = 0;
    if (windowState !== null && nowMs - windowState.windowStartMs < limit.windowMs) {
      windowStartMs = windowState.windowStartMs;
      count = windowState.count;
    }

    if (count >= limit.max) {
      const remainingMs = Math.max(1000, windowStartMs + limit.windowMs - nowMs);
      return {
        allowed: false,
        reason: "rate_limited",
        retryAfterSeconds: Math.ceil(remainingMs / 1000),
        spentMicroUsd: current.spentMicroUsd,
        dailyBudgetMicroUsd: policy.dailyBudgetMicroUsd,
      };
    }

    const nextSpent = current.spentMicroUsd + cost;
    const nextMapCalls =
      current.mapCalls + (operation === "map_tile" || operation === "map_asset" ? 1 : 0);
    const nextSearchCalls = current.searchCalls + (operation === "place_search" ? 1 : 0);
    const nextStorageCalls = current.storageCalls + (operation === "place_storage" ? 1 : 0);

    this.#sql.exec(
      UPSERT_DAILY_SQL,
      day,
      nextSpent,
      nextMapCalls,
      nextSearchCalls,
      nextStorageCalls,
    );
    this.#sql.exec(UPSERT_WINDOW_SQL, bucketKey, windowStartMs, count + 1);

    // Opportunistically prune stale rows once a window rolls over or a new day starts.
    if (count === 0) {
      const cutoffDay = utcDayKey(nowMs - RETAINED_DAYS * MS_PER_DAY);
      const maxWindow = Math.max(
        policy.ipMapWindowMs,
        policy.ipSearchWindowMs,
        policy.ipStorageWindowMs,
      );
      this.#sql.exec(PRUNE_DAILY_SQL, cutoffDay);
      this.#sql.exec(PRUNE_WINDOWS_SQL, nowMs - maxWindow);
    }

    return {
      allowed: true,
      spentMicroUsd: nextSpent,
      dailyBudgetMicroUsd: policy.dailyBudgetMicroUsd,
    };
  }

  // Returns today's cumulative counters for operational status inspection.
  summary(nowMs: number, policy: BudgetPolicy = budgetPolicyFromCents()): DailyBudgetSummary {
    const day = utcDayKey(nowMs);
    const current = this.#readDay(day);
    return {
      day,
      spentMicroUsd: current.spentMicroUsd,
      dailyBudgetMicroUsd: policy.dailyBudgetMicroUsd,
      mapCalls: current.mapCalls,
      searchCalls: current.searchCalls,
      storageCalls: current.storageCalls,
    };
  }

  #readDay(day: string): {
    readonly spentMicroUsd: number;
    readonly mapCalls: number;
    readonly searchCalls: number;
    readonly storageCalls: number;
  } {
    const rows = this.#sql.exec(SELECT_DAILY_SQL, day).toArray();
    const row = rows[0];
    if (row === undefined) {
      return {
        spentMicroUsd: 0,
        mapCalls: 0,
        searchCalls: 0,
        storageCalls: 0,
      };
    }
    return {
      spentMicroUsd: rowInt(row, "spent_micro_usd"),
      mapCalls: rowInt(row, "map_calls"),
      searchCalls: rowInt(row, "search_calls"),
      storageCalls: rowInt(row, "storage_calls"),
    };
  }

  #readWindow(
    bucketKey: string,
  ): { readonly windowStartMs: number; readonly count: number } | null {
    const rows = this.#sql.exec(SELECT_WINDOW_SQL, bucketKey).toArray();
    const row = rows[0];
    if (row === undefined) {
      return null;
    }
    return {
      windowStartMs: rowInt(row, "window_start_ms"),
      count: rowInt(row, "count"),
    };
  }
}
