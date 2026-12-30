// Tests for Waybook's Amazon Location v2 Architecture A stack:
// SigV4 request signing, LocationBudgetCore SQLite daily cap & rate limits,
// Worker BFF proxy routing/security/IntendedUse enforcement, and client fallback.

import assert from "node:assert/strict";
import test from "node:test";

import { formatAmzDate, signAwsV4Request } from "../relay/sigv4.ts";
import {
  LocationBudgetCore,
  OPERATION_COST_MICRO_USD,
  budgetPolicyFromCents,
  utcDayKey,
} from "../relay/locationBudget.ts";
import {
  LocationBudget,
  classifyMapsProxyPath,
  handleLocationRequest,
  isSameOriginAllowed,
  parseAwsPlaceItem,
  parseAwsSearchTextResponse,
  rewriteStyleDescriptorUrls,
  type LocationEnv,
} from "../relay/locationProxy.ts";
import type { DurableObjectNamespaceLike, SqlLike } from "../relay/index.ts";
import {
  confirmActionsForAwsStorage,
  probeLocationStatus,
  resetLocationClientState,
  rewriteAwsMapUrlToProxy,
  searchRemotePlaces,
} from "../src/location.ts";

// Minimal in-memory SQLite fake supporting LocationBudgetCore's two tables.
class BudgetMemorySql implements SqlLike {
  readonly #daily = new Map<
    string,
    {
      spent_micro_usd: number;
      map_calls: number;
      search_calls: number;
      storage_calls: number;
    }
  >();
  readonly #windows = new Map<string, { window_start_ms: number; count: number }>();

  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> } {
    const sql = query.replace(/\s+/g, " ").trim().toLowerCase();

    if (sql.startsWith("create table")) {
      return { toArray: () => [] };
    }
    if (sql.startsWith("select spent_micro_usd")) {
      const row = this.#daily.get(String(bindings[0]));
      return { toArray: () => (row === undefined ? [] : [{ ...row }]) };
    }
    if (sql.startsWith("insert into daily_usage")) {
      this.#daily.set(String(bindings[0]), {
        spent_micro_usd: Number(bindings[1]),
        map_calls: Number(bindings[2]),
        search_calls: Number(bindings[3]),
        storage_calls: Number(bindings[4]),
      });
      return { toArray: () => [] };
    }
    if (sql.startsWith("delete from daily_usage")) {
      const cutoff = String(bindings[0]);
      for (const day of this.#daily.keys()) {
        if (day < cutoff) {
          this.#daily.delete(day);
        }
      }
      return { toArray: () => [] };
    }
    if (sql.startsWith("select window_start_ms")) {
      const row = this.#windows.get(String(bindings[0]));
      return { toArray: () => (row === undefined ? [] : [{ ...row }]) };
    }
    if (sql.startsWith("insert into rate_windows")) {
      this.#windows.set(String(bindings[0]), {
        window_start_ms: Number(bindings[1]),
        count: Number(bindings[2]),
      });
      return { toArray: () => [] };
    }
    if (sql.startsWith("delete from rate_windows")) {
      const cutoff = Number(bindings[0]);
      for (const [key, value] of this.#windows.entries()) {
        if (value.window_start_ms < cutoff) {
          this.#windows.delete(key);
        }
      }
      return { toArray: () => [] };
    }
    throw new Error(`BudgetMemorySql unsupported query: ${query}`);
  }
}

function makeBudgetNamespace(): DurableObjectNamespaceLike {
  const budget = new LocationBudget({
    storage: { sql: new BudgetMemorySql() },
  });
  return {
    idFromName: (name: string) => ({ toString: () => name }),
    get: () => ({ fetch: (request: Request) => budget.fetch(request) }),
  };
}

test("signAwsV4Request produces deterministic AWS4-HMAC-SHA256 headers with sorted query params", async () => {
  const fixedNow = new Date("2026-12-29T10:15:30.000Z");
  assert.deepEqual(formatAmzDate(fixedNow), {
    amzDate: "20261229T101530Z",
    dateStamp: "20261229",
  });

  const signedA = await signAwsV4Request({
    method: "GET",
    url: "https://maps.geo.ap-southeast-2.api.aws/v2/styles/Standard/descriptor?color-scheme=Dark&political-view=AUS",
    region: "ap-southeast-2",
    service: "geo-maps",
    credentials: {
      accessKeyId: "AKIAEXAMPLEKEY",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      sessionToken: "session-token-123",
    },
    now: fixedNow,
  });

  const signedB = await signAwsV4Request({
    method: "GET",
    url: "https://maps.geo.ap-southeast-2.api.aws/v2/styles/Standard/descriptor?political-view=AUS&color-scheme=Dark",
    region: "ap-southeast-2",
    service: "geo-maps",
    credentials: {
      accessKeyId: "AKIAEXAMPLEKEY",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      sessionToken: "session-token-123",
    },
    now: fixedNow,
  });

  assert.equal(signedA.headers.authorization, signedB.headers.authorization);
  assert.match(
    signedA.headers.authorization!,
    /^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLEKEY\/20261229\/ap-southeast-2\/geo-maps\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/,
  );
  assert.equal(signedA.headers["x-amz-date"], "20261229T101530Z");
  assert.equal(signedA.headers["x-amz-security-token"], "session-token-123");
});

test("LocationBudgetCore enforces daily spend cap, per-IP rate limits, and UTC day rollover", () => {
  const core = new LocationBudgetCore(new BudgetMemorySql());
  const policy = {
    ...budgetPolicyFromCents(1), // 1 cent = 10,000 micro-USD
    ipSearchMaxRequests: 2,
    ipSearchWindowMs: 60_000,
  };
  const day1 = Date.parse("2026-12-29T23:59:00.000Z");

  // Two searches from ip-a succeed (500 + 500 = 1,000 micro-USD).
  const r1 = core.consume("place_search", "1.2.3.4", day1, policy);
  const r2 = core.consume("place_search", "1.2.3.4", day1 + 1_000, policy);
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r2.spentMicroUsd, 2 * OPERATION_COST_MICRO_USD.place_search);

  // Third search from same IP within window is rate-limited.
  const r3 = core.consume("place_search", "1.2.3.4", day1 + 2_000, policy);
  assert.equal(r3.allowed, false);
  assert.equal(r3.reason, "rate_limited");
  assert.ok((r3.retryAfterSeconds ?? 0) > 0);

  // Two storage calls from another IP consume 8,000 micro-USD (total 9,000).
  assert.equal(core.consume("place_storage", "5.6.7.8", day1 + 3_000, policy).allowed, true);
  assert.equal(core.consume("place_storage", "5.6.7.8", day1 + 4_000, policy).allowed, true);

  // Next storage call would push spend to 13,000 > 10,000 micro-USD cap.
  const capped = core.consume("place_storage", "9.9.9.9", day1 + 5_000, policy);
  assert.equal(capped.allowed, false);
  assert.equal(capped.reason, "daily_budget_exceeded");

  // After UTC midnight, daily spend resets cleanly.
  const day2 = Date.parse("2026-12-30T00:00:05.000Z");
  assert.equal(utcDayKey(day2), "2026-12-30");
  const nextDay = core.consume("place_storage", "9.9.9.9", day2, policy);
  assert.equal(nextDay.allowed, true);
  assert.equal(nextDay.spentMicroUsd, OPERATION_COST_MICRO_USD.place_storage);
});

test("classifyMapsProxyPath allowlists Maps v2 descriptors, tiles, glyphs, sprites and rejects static maps or traversal", () => {
  const style = classifyMapsProxyPath(
    "/v2/styles/Standard/descriptor",
    new URLSearchParams("color-scheme=Dark&evil=1"),
  );
  assert.ok(style !== null);
  assert.equal(style.isStyleDescriptor, true);
  assert.equal(style.upstreamQuery.get("color-scheme"), "Dark");
  assert.equal(style.upstreamQuery.get("evil"), null);

  assert.equal(
    classifyMapsProxyPath(
      "/v2/styles/Standard/descriptor",
      new URLSearchParams("color-scheme=Neon"),
    ),
    null,
  );
  assert.equal(classifyMapsProxyPath("/v2/static/map", new URLSearchParams()), null);
  assert.equal(classifyMapsProxyPath("/v2/tiles/../secret", new URLSearchParams()), null);

  const tile = classifyMapsProxyPath(
    "/v2/tiles/vector.basemap/12/3768/2458",
    new URLSearchParams(),
  );
  assert.ok(tile !== null);
  assert.equal(tile.operation, "map_tile");

  const versionedSpriteJson = classifyMapsProxyPath(
    "/v2/styles/4_1_0-beta_1/Standard/Dark/Default/sprites/sprites.json",
    new URLSearchParams(),
  );
  assert.ok(versionedSpriteJson !== null);
  assert.equal(versionedSpriteJson.operation, "map_asset");
  assert.equal(versionedSpriteJson.isStyleDescriptor, false);

  const versionedSprite2x = classifyMapsProxyPath(
    "/v2/styles/4_1_0-beta_1/Standard/Light/Default/sprites/sprites@2x.png",
    new URLSearchParams(),
  );
  assert.ok(versionedSprite2x !== null);
  assert.equal(versionedSprite2x.operation, "map_asset");

  const directSprite = classifyMapsProxyPath(
    "/v2/styles/Standard/sprites/sprites.png",
    new URLSearchParams(),
  );
  assert.ok(directSprite !== null);
  assert.equal(directSprite.operation, "map_asset");

  assert.equal(
    classifyMapsProxyPath(
      "/v2/styles/4_1_0-beta_1/../Standard/sprites/sprites.json",
      new URLSearchParams(),
    ),
    null,
  );
});

test("rewriteStyleDescriptorUrls rewrites regional AWS URLs to same-origin /api/maps/", () => {
  const raw = JSON.stringify({
    glyphs: "https://maps.geo.ap-southeast-2.api.aws/v2/glyphs/{fontstack}/{range}.pbf",
    sources: {
      omv: {
        tiles: [
          "https://maps.geo.ap-southeast-2.amazonaws.com/v2/tiles/vector.basemap/{z}/{x}/{y}",
        ],
      },
    },
  });
  const rewritten = rewriteStyleDescriptorUrls(
    raw,
    "ap-southeast-2",
    "https://waybook.williscloud.org",
  );
  assert.ok(
    rewritten.includes(
      "https://waybook.williscloud.org/api/maps/v2/glyphs/{fontstack}/{range}.pbf",
    ),
  );
  assert.ok(
    rewritten.includes(
      "https://waybook.williscloud.org/api/maps/v2/tiles/vector.basemap/{z}/{x}/{y}",
    ),
  );
  assert.equal(rewritten.includes("amazonaws.com"), false);
  assert.equal(rewritten.includes("api.aws"), false);
});

test("isSameOriginAllowed rejects cross-origin browser requests", () => {
  const url = new URL("https://waybook.williscloud.org/api/places/search");
  const crossOrigin = new Request(url, {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "sec-fetch-site": "cross-site",
    },
  });
  assert.equal(isSameOriginAllowed(crossOrigin, url), false);

  const sameOrigin = new Request(url, {
    method: "POST",
    headers: {
      origin: "https://waybook.williscloud.org",
      "sec-fetch-site": "same-origin",
    },
  });
  assert.equal(isSameOriginAllowed(sameOrigin, url), true);
});

test("parseAwsSearchTextResponse normalizes Amazon Location v2 ResultItems to lon/lat FoundPlace shape", () => {
  const items = parseAwsSearchTextResponse({
    ResultItems: [
      {
        PlaceId: "AQAAAF-sensoji",
        Title: "Senso-ji Temple",
        Position: [139.796655, 35.714765],
        Address: {
          Label: "Senso-ji Temple, 2-3-1 Asakusa, Taito, Tokyo, Japan",
        },
      },
      {
        PlaceId: "AQAAAF-bad",
        Title: "Missing coords",
      },
    ],
  });

  assert.equal(items.length, 1);
  assert.deepEqual(items[0], {
    id: "aws:AQAAAF-sensoji",
    placeId: "AQAAAF-sensoji",
    name: "Senso-ji Temple",
    address: "2-3-1 Asakusa, Taito, Tokyo, Japan",
    lat: 35.714765,
    lon: 139.796655,
    origin: "remote",
    provider: "amazon-location",
  });
  assert.equal(parseAwsPlaceItem({ PlaceId: "x", Position: [999, 0] }), null);
});

test("handleLocationRequest reports disabled cleanly without AWS credentials and fails closed without budget DO", async () => {
  const statusReq = new Request("https://waybook.williscloud.org/api/location/status");
  const statusRes = await handleLocationRequest(statusReq, {});
  assert.ok(statusRes !== null);
  assert.equal(statusRes.status, 200);
  assert.deepEqual(await statusRes.json(), {
    enabled: false,
    provider: "fallback",
  });

  const noBudgetEnv: LocationEnv = {
    AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "SECRET",
  };
  const searchRes = await handleLocationRequest(
    new Request("https://waybook.williscloud.org/api/places/search", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "Sydney Opera House" }),
    }),
    noBudgetEnv,
  );
  assert.ok(searchRes !== null);
  assert.equal(searchRes.status, 503);
});

test("handleLocationRequest hardcodes SingleUse on /api/places/search and Storage on /api/places/save", async () => {
  const seenCalls: Array<{
    url: string;
    method: string;
    body?: string;
    auth?: string;
  }> = [];
  const env: LocationEnv = {
    LOCATION_BUDGET: makeBudgetNamespace(),
    AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    AWS_LOCATION_REGION: "ap-southeast-2",
    LOCATION_DAILY_BUDGET_CENTS: "200",
  };

  const fakeFetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenCalls.push({
      url: input,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
      auth: headers.authorization,
    });
    if (input.includes("/v2/search-text")) {
      return new Response(
        JSON.stringify({
          ResultItems: [
            {
              PlaceId: "place-opera-house",
              Title: "Sydney Opera House",
              Position: [151.2153, -33.8568],
              Address: {
                Label: "Sydney Opera House, Bennelong Point, Sydney NSW",
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response(
      JSON.stringify({
        PlaceId: "place-opera-house",
        Title: "Sydney Opera House",
        Position: [151.2153, -33.8568],
        Address: { Label: "Bennelong Point, Sydney NSW 2000, Australia" },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const searchRes = await handleLocationRequest(
    new Request("https://waybook.williscloud.org/api/places/search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.10",
      },
      // Client attempts to sneak IntendedUse: Storage into search; Worker must override.
      body: JSON.stringify({
        query: "Sydney Opera House",
        IntendedUse: "Storage",
        bias: { lat: -33.86, lon: 151.21 },
      }),
    }),
    env,
    fakeFetch,
  );
  assert.ok(searchRes !== null);
  assert.equal(searchRes.status, 200);
  const searchJson = (await searchRes.json()) as {
    results: Array<{ id: string; name: string }>;
  };
  assert.equal(searchJson.results[0]?.id, "aws:place-opera-house");
  assert.equal(seenCalls[0]?.method, "POST");
  assert.ok(seenCalls[0]?.auth?.startsWith("AWS4-HMAC-SHA256 "));
  assert.deepEqual(JSON.parse(seenCalls[0]!.body!), {
    QueryText: "Sydney Opera House",
    MaxResults: 6,
    IntendedUse: "SingleUse",
    BiasPosition: [151.21, -33.86],
  });

  const saveRes = await handleLocationRequest(
    new Request("https://waybook.williscloud.org/api/places/save", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "203.0.113.10",
      },
      body: JSON.stringify({ placeId: "place-opera-house" }),
    }),
    env,
    fakeFetch,
  );
  assert.ok(saveRes !== null);
  assert.equal(saveRes.status, 200);
  assert.equal(
    seenCalls[1]?.url,
    "https://places.geo.ap-southeast-2.api.aws/v2/place/place-opera-house?intended-use=Storage",
  );
  assert.equal(seenCalls[1]?.method, "GET");
});

test("client searchRemotePlaces falls back to Photon on 503 and confirms AWS places on save", async () => {
  resetLocationClientState();

  assert.equal(
    rewriteAwsMapUrlToProxy(
      "https://maps.geo.ap-southeast-2.api.aws/v2/tiles/vector.basemap/1/2/3",
    ),
    "/api/maps/v2/tiles/vector.basemap/1/2/3",
  );
  assert.equal(
    rewriteAwsMapUrlToProxy("https://tiles.openfreemap.org/styles/liberty"),
    "https://tiles.openfreemap.org/styles/liberty",
  );

  // Probe returns disabled on 404.
  const disabledStatus = await probeLocationStatus(
    async () => new Response("Not Found", { status: 404 }),
  );
  assert.equal(disabledStatus.enabled, false);

  // Fallback to Photon when /api/places/search returns 503.
  const fallbackResults = await searchRemotePlaces(
    "Louvre",
    undefined,
    undefined,
    async () => new Response("{}", { status: 503 }),
    async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [2.3376, 48.8606] },
            properties: {
              osm_type: "W",
              osm_id: 127,
              name: "Louvre Museum",
              city: "Paris",
            },
          },
        ],
      }),
    }),
  );
  assert.equal(fallbackResults[0]?.id, "photon:W/127");

  // Proxy search remembers AWS placeId and confirmActionsForAwsStorage upgrades it once.
  const awsResults = await searchRemotePlaces(
    "Sydney Opera House",
    undefined,
    undefined,
    async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              id: "aws:place-opera-house",
              name: "Sydney Opera House",
              address: "Bennelong Point",
              lat: -33.8568,
              lon: 151.2153,
              origin: "remote",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
  );
  assert.equal(awsResults[0]?.id, "aws:place-opera-house");

  let saveCalls = 0;
  const saveFetch = async (_url: string, init?: RequestInit): Promise<Response> => {
    saveCalls += 1;
    assert.deepEqual(JSON.parse(String(init?.body)), {
      placeId: "place-opera-house",
    });
    return new Response(
      JSON.stringify({
        place: {
          id: "aws:place-opera-house",
          name: "Sydney Opera House",
          address: "Bennelong Point, Sydney NSW 2000",
          lat: -33.8568,
          lon: 151.2153,
          origin: "remote",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  const actions = [
    {
      op: "place.add" as const,
      place: {
        id: "local-uuid-1",
        name: "Sydney Opera House",
        lat: -33.8568,
        lon: 151.2153,
      },
    },
  ];
  const confirmed1 = await confirmActionsForAwsStorage(actions, saveFetch);
  assert.equal(saveCalls, 1);
  assert.equal(
    confirmed1[0]?.op === "place.add" ? confirmed1[0].place.address : undefined,
    "Bennelong Point, Sydney NSW 2000",
  );

  // Saving the same placeId again does not re-bill GetPlace Storage.
  await confirmActionsForAwsStorage(actions, saveFetch);
  assert.equal(saveCalls, 1);
});

test("handleLocationRequest forwards ETag/If-None-Match and returns private Cache-Control with 304 support", async () => {
  const env: LocationEnv = {
    LOCATION_BUDGET: makeBudgetNamespace(),
    AWS_ACCESS_KEY_ID: "AKIAEXAMPLE",
    AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    AWS_LOCATION_REGION: "ap-southeast-2",
    LOCATION_DAILY_BUDGET_CENTS: "200",
  };

  let seenIfNoneMatch: string | undefined;
  const fakeFetch = async (_input: string, init?: RequestInit): Promise<Response> => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seenIfNoneMatch = headers["if-none-match"];
    if (seenIfNoneMatch === '"tile-v1"') {
      return new Response(null, {
        status: 304,
        headers: {
          etag: '"tile-v1"',
          "cache-control": "public, max-age=43200",
        },
      });
    }
    return new Response("pbf-bytes", {
      status: 200,
      headers: {
        "content-type": "application/vnd.mapbox-vector-tile",
        etag: '"tile-v1"',
        "cache-control": "public, max-age=43200",
      },
    });
  };

  const first = await handleLocationRequest(
    new Request("https://waybook.williscloud.org/api/maps/v2/tiles/vector.basemap/14/8299/5638", {
      method: "GET",
      headers: { "cf-connecting-ip": "203.0.113.11" },
    }),
    env,
    fakeFetch,
  );
  assert.ok(first !== null);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("etag"), '"tile-v1"');
  // Must stay private (browser-only) while preserving AWS's upstream max-age.
  assert.equal(first.headers.get("cache-control"), "private, max-age=43200, no-transform");

  const revalidated = await handleLocationRequest(
    new Request("https://waybook.williscloud.org/api/maps/v2/tiles/vector.basemap/14/8299/5638", {
      method: "GET",
      headers: {
        "cf-connecting-ip": "203.0.113.11",
        "if-none-match": '"tile-v1"',
      },
    }),
    env,
    fakeFetch,
  );
  assert.ok(revalidated !== null);
  assert.equal(seenIfNoneMatch, '"tile-v1"');
  assert.equal(revalidated.status, 304);
  assert.equal(revalidated.headers.get("etag"), '"tile-v1"');
  assert.equal(revalidated.headers.get("cache-control"), "private, max-age=43200, no-transform");
});
