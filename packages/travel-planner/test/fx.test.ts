import test from "node:test";
import assert from "node:assert/strict";
import {
  COMMON_CURRENCIES,
  convertMinor,
  currencyDigits,
  fetchLiveFxRates,
  formatMoney,
} from "../src/fx.ts";

function jsonFetch(
  payload: unknown,
  options: { ok?: boolean; status?: number } = {},
): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const status = options.status ?? (options.ok === false ? 500 : 200);
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

// COMMON_CURRENCIES exposes the supported currency picker codes in stable order.
test("COMMON_CURRENCIES lists the expected currencies", () => {
  assert.deepEqual(COMMON_CURRENCIES, [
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
  ]);
  assert.equal(new Set(COMMON_CURRENCIES).size, COMMON_CURRENCIES.length);
});

// currencyDigits reads Intl metadata for zero, two and three digit currencies and falls back safely.
test("currencyDigits returns ISO decimal digits with safe malformed fallback", () => {
  assert.equal(currencyDigits("JPY"), 0);
  assert.equal(currencyDigits("KRW"), 0);
  assert.equal(currencyDigits("AUD"), 2);
  assert.equal(currencyDigits("USD"), 2);
  assert.equal(currencyDigits("EUR"), 2);
  assert.equal(currencyDigits("KWD"), 3);
  assert.equal(currencyDigits("BHD"), 3);
  assert.equal(currencyDigits("usd"), 2);
  assert.equal(currencyDigits("ZZZZ"), 2);
  assert.equal(currencyDigits(""), 2);
  assert.equal(currencyDigits("123"), 2);
});

// formatMoney formats minor units for any ISO currency and rejects invalid minor amounts.
test("formatMoney formats currencies and rejects negative or fractional minor units", () => {
  assert.equal(formatMoney(1234, "USD"), "$12.34");
  assert.equal(formatMoney(1234, "AUD"), "A$12.34");
  assert.equal(formatMoney(1234, "EUR"), "€12.34");
  assert.equal(formatMoney(1234, "JPY"), "¥1,234");
  assert.match(formatMoney(5001, "KWD"), /5\.001/);
  assert.equal(formatMoney(0, "USD"), "$0.00");
  assert.equal(formatMoney(1234, "ZZZZ"), "12.34 ZZZZ");

  assert.throws(() => formatMoney(-1, "USD"), /non-negative/i);
  assert.throws(() => formatMoney(1.5, "USD"), /integer/i);
  assert.throws(() => formatMoney(Number.NaN, "USD"), /integer/i);
});

// convertMinor respects differing minor-unit digits and rounds to the nearest safe integer.
test("convertMinor converts between zero, two and three digit currencies", () => {
  assert.equal(convertMinor(1000, "JPY", "AUD", 0.01), 1000);
  assert.equal(convertMinor(1000, "AUD", "JPY", 100), 1000);
  assert.equal(convertMinor(1500, "JPY", "AUD", 0.02), 3000);
  assert.equal(convertMinor(5000, "KWD", "AUD", 5), 2500);
  assert.equal(convertMinor(1000, "AUD", "KWD", 0.2), 2000);
  assert.equal(convertMinor(1000, "USD", "EUR", 0.9), 900);
  assert.equal(convertMinor(101, "JPY", "AUD", 0.0123), 124);
  assert.equal(convertMinor(333, "JPY", "AUD", 0.0123), 410);
  assert.equal(convertMinor(0, "JPY", "AUD", 123.45), 0);
});

// convertMinor rejects unusable rates, fractional minor amounts and unsafe results.
test("convertMinor rejects invalid inputs and unsafe overflow", () => {
  for (const badRate of [
    0,
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    -Infinity,
  ]) {
    assert.throws(
      () => convertMinor(1000, "AUD", "USD", badRate),
      /positive finite/i,
    );
  }
  assert.throws(() => convertMinor(1.5, "AUD", "USD", 1), /integer/i);
  assert.throws(
    () => convertMinor(Number.MAX_SAFE_INTEGER, "AUD", "USD", 1000000),
    /safe integer/i,
  );
});

// fetchLiveFxRates requests Frankfurter for the base currency and inverts returned rates.
test("fetchLiveFxRates fetches and inverts rates with source and date", async () => {
  const { fetchImpl, calls } = jsonFetch({
    amount: 1,
    base: "AUD",
    date: "2026-12-22",
    rates: { USD: 0.5, EUR: 2 },
  });
  const rates = await fetchLiveFxRates("AUD", undefined, fetchImpl);
  assert.deepEqual(calls, ["https://api.frankfurter.dev/v1/latest?from=AUD"]);
  assert.deepEqual(rates, {
    USD: { rate: 2, source: "live", updatedAt: "2026-12-22" },
    EUR: { rate: 0.5, source: "live", updatedAt: "2026-12-22" },
  });
});

// fetchLiveFxRates filters by targets, omits the base currency and falls back for a missing date.
test("fetchLiveFxRates filters targets and skips the base currency", async () => {
  const { fetchImpl } = jsonFetch({
    base: "USD",
    rates: { EUR: 0.8, JPY: 150, AUD: 1.5, USD: 1 },
  });
  const rates = await fetchLiveFxRates("USD", ["JPY", "VND", "USD"], fetchImpl);
  assert.deepEqual(Object.keys(rates), ["JPY"]);
  assert.equal(rates.JPY.rate, 1 / 150);
  assert.equal(rates.JPY.source, "live");
  assert.equal(typeof rates.JPY.updatedAt, "string");
  assert.ok(rates.JPY.updatedAt.length > 0);

  const empty = await fetchLiveFxRates("USD", [], fetchImpl);
  assert.deepEqual(empty, {});
});

// fetchLiveFxRates validates currency codes before issuing a request.
test("fetchLiveFxRates rejects invalid base and target currency codes", async () => {
  const { fetchImpl, calls } = jsonFetch({ rates: {} });
  for (const badBase of ["usd", "US", "USDD", ""]) {
    await assert.rejects(
      fetchLiveFxRates(badBase, undefined, fetchImpl),
      /base currency/i,
    );
  }
  await assert.rejects(
    fetchLiveFxRates("AUD", ["usd"], fetchImpl),
    /target currency/i,
  );
  await assert.rejects(
    fetchLiveFxRates("AUD", ["US"], fetchImpl),
    /target currency/i,
  );
  assert.deepEqual(calls, []);
});

// fetchLiveFxRates converts transport, HTTP, payload and rate failures into clear errors.
test("fetchLiveFxRates reports HTTP, network, payload and bad rate errors", async () => {
  const serverError = jsonFetch({ error: "down" }, { ok: false, status: 503 });
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, serverError.fetchImpl),
    /Failed to fetch live FX rates: HTTP 503/,
  );

  const networkFailure = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, networkFailure),
    /Failed to fetch live FX rates: network down/,
  );

  const invalidJson = (async () =>
    new Response("{not json", { status: 200 })) as typeof fetch;
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, invalidJson),
    /invalid JSON/i,
  );

  const nonObject = jsonFetch("nope");
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, nonObject.fetchImpl),
    /not an object/i,
  );

  const missingRates = jsonFetch({ base: "AUD", date: "2026-12-22" });
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, missingRates.fetchImpl),
    /missing a rates map/i,
  );

  for (const badRate of [0, -1, "0.5"]) {
    const badPayload = jsonFetch({
      date: "2026-12-22",
      rates: { USD: badRate },
    });
    await assert.rejects(
      fetchLiveFxRates("AUD", undefined, badPayload.fetchImpl),
      /Invalid live FX rate for "USD"/,
    );
  }

  const infiniteRate = (async () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ date: "2026-12-22", rates: { USD: Infinity } }),
    }) as Response) as typeof fetch;
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, infiniteRate),
    /Invalid live FX rate for "USD"/,
  );

  const lowercaseCode = jsonFetch({
    date: "2026-12-22",
    rates: { usd: 0.5 },
  });
  await assert.rejects(
    fetchLiveFxRates("AUD", undefined, lowercaseCode.fetchImpl),
    /Invalid live FX rate currency code/,
  );
});
