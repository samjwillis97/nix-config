import type { FxRate } from "./types.ts";

const DEFAULT_CURRENCY_DIGITS = 2;
const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
const FRANKFURTER_ENDPOINT = "https://api.frankfurter.dev/v1/latest";
const DECIMAL_PATTERN = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const DECIMAL_COMMA = ",";
const DECIMAL_DOT = ".";

// Parse user-entered decimal text, accepting a European comma when no decimal dot is present.
export function parseDecimalInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return null;
  }

  const normalized =
    trimmed.includes(DECIMAL_COMMA) && !trimmed.includes(DECIMAL_DOT)
      ? trimmed.replace(DECIMAL_COMMA, DECIMAL_DOT)
      : trimmed;
  if (!DECIMAL_PATTERN.test(normalized)) {
    return null;
  }

  const value = Number(normalized);
  if (!Number.isFinite(value)) {
    return null;
  }
  return value;
}

export const COMMON_CURRENCIES: readonly string[] = [
  "AUD",
  "EUR",
  "USD",
  "GBP",
  "JPY",
  "NZD",
  "CAD",
  "CHF",
  "SGD",
  "HKD",
  "KRW",
  "THB",
  "VND",
  "TRY",
  "RSD",
  "BGN",
  "HUF",
  "CZK",
  "MXN",
];

// Return the ISO 4217 decimal digit count, falling back for malformed codes.
export function currencyDigits(currency: string): number {
  if (typeof currency !== "string" || !CURRENCY_CODE_PATTERN.test(currency)) {
    return DEFAULT_CURRENCY_DIGITS;
  }
  try {
    const resolved = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).resolvedOptions();
    return resolved.maximumFractionDigits ?? DEFAULT_CURRENCY_DIGITS;
  } catch {
    return DEFAULT_CURRENCY_DIGITS;
  }
}

// Format minor units in any ISO currency without assuming a two-digit minor unit.
export function formatMoney(minor: number, currency: string): string {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw new Error("Cost must be a non-negative integer in minor units");
  }
  const digits = currencyDigits(currency);
  try {
    const formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    });
    return formatter.format(minor / 10 ** digits);
  } catch {
    return `${(minor / 10 ** digits).toFixed(digits)} ${currency}`;
  }
}

// Convert minor units between currencies where 1 fromCurrency unit = rate toCurrency units.
export function convertMinor(
  amountMinor: number,
  fromCurrency: string,
  toCurrency: string,
  rate: number,
): number {
  if (!Number.isSafeInteger(amountMinor)) {
    throw new Error("Amount must be an integer in minor units");
  }
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0) {
    throw new Error("FX rate must be a positive finite number");
  }
  const fromDigits = currencyDigits(fromCurrency);
  const toDigits = currencyDigits(toCurrency);
  const converted = amountMinor * rate * 10 ** (toDigits - fromDigits);
  if (!Number.isFinite(converted)) {
    throw new Error("Converted amount is not finite");
  }
  const rounded = Math.round(converted);
  if (!Number.isSafeInteger(rounded)) {
    throw new Error("Converted amount exceeds the safe integer range");
  }
  if (rounded === 0) {
    return 0;
  }
  return rounded;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertCurrencyCode(value: unknown, label: string): string {
  if (typeof value !== "string" || !CURRENCY_CODE_PATTERN.test(value)) {
    throw new Error(
      `Invalid ${label} "${String(value)}": expected a three-letter uppercase currency code`,
    );
  }
  return value;
}

// Fetch live rates from Frankfurter and invert them so 1 foreign unit = rate base units.
export async function fetchLiveFxRates(
  baseCurrency: string,
  targets?: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, FxRate>> {
  const base = assertCurrencyCode(baseCurrency, "base currency");

  let targetSet: Set<string> | undefined;
  if (targets !== undefined) {
    targetSet = new Set<string>();
    for (const target of targets) {
      targetSet.add(assertCurrencyCode(target, "target currency"));
    }
  }

  const url = `${FRANKFURTER_ENDPOINT}?from=${encodeURIComponent(base)}`;

  let response: Response;
  try {
    response = await fetchImpl(url);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to fetch live FX rates: ${detail}`);
  }
  if (!response.ok) {
    throw new Error(`Failed to fetch live FX rates: HTTP ${response.status}`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error("Failed to fetch live FX rates: invalid JSON response");
  }
  if (!isPlainRecord(payload)) {
    throw new Error("Failed to fetch live FX rates: response is not an object");
  }
  const rawRates = payload.rates;
  if (!isPlainRecord(rawRates)) {
    throw new Error(
      "Failed to fetch live FX rates: response is missing a rates map",
    );
  }
  const updatedAt =
    typeof payload.date === "string" && payload.date.length > 0
      ? payload.date
      : new Date().toISOString();

  const result: Record<string, FxRate> = {};
  for (const [code, rawRate] of Object.entries(rawRates)) {
    if (targetSet !== undefined && !targetSet.has(code)) {
      continue;
    }
    if (code === base) {
      continue;
    }
    if (!CURRENCY_CODE_PATTERN.test(code)) {
      throw new Error(`Invalid live FX rate currency code "${code}"`);
    }
    if (
      typeof rawRate !== "number" ||
      !Number.isFinite(rawRate) ||
      rawRate <= 0
    ) {
      throw new Error(
        `Invalid live FX rate for "${code}" from ${base}: expected a positive finite number`,
      );
    }
    const invertedRate = 1 / rawRate;
    if (!Number.isFinite(invertedRate) || invertedRate <= 0) {
      throw new Error(
        `Invalid live FX rate for "${code}" from ${base}: inverted rate is not usable`,
      );
    }
    result[code] = {
      rate: invertedRate,
      source: "live",
      updatedAt,
    };
  }
  return result;
}
