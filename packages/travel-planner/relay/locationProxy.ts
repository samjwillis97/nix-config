// Cloudflare Worker BFF proxy for Amazon Location Service v2 (Geo Maps + Geo Places).
// Keeps all AWS credentials server-side via SigV4, enforces same-origin checks,
// per-IP rate limits, and a hard daily spend cap through the LocationBudget DO,
// and hardcodes IntendedUse ("SingleUse" on search, "Storage" on save).

import {
  DEFAULT_DAILY_BUDGET_CENTS,
  LocationBudgetCore,
  budgetPolicyFromCents,
  type BudgetCheckDecision,
  type LocationOperation,
} from "./locationBudget.ts";
import { signAwsV4Request, type AwsCredentials } from "./sigv4.ts";
import type { DurableObjectNamespaceLike, SqlLike } from "./index.ts";

const LOCATION_STATUS_PATH = "/api/location/status";
const MAPS_PROXY_PREFIX = "/api/maps/";
const PLACES_SEARCH_PATH = "/api/places/search";
const PLACES_SAVE_PATH = "/api/places/save";

const DEFAULT_AWS_REGION = "ap-southeast-2";
const BUDGET_DO_NAME = "global-location-budget";
const BUDGET_CHECK_URL = "https://location-budget.internal/consume";
const BUDGET_SUMMARY_URL = "https://location-budget.internal/summary";

const GEO_MAPS_SERVICE = "geo-maps";
const GEO_PLACES_SERVICE = "geo-places";

const MAX_QUERY_CHARS = 200;
const MAX_PLACE_ID_CHARS = 512;
const MAX_SEARCH_RESULTS = 6;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;

const HTTP_OK = 200;
const HTTP_NOT_MODIFIED = 304;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_METHOD_NOT_ALLOWED = 405;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;

const ALLOWED_STYLES = new Set(["Standard", "Monochrome"]);
const ALLOWED_COLOR_SCHEMES = new Set(["Light", "Dark"]);
const ALLOWED_STYLE_QUERY_KEYS = new Set([
  "color-scheme",
  "political-view",
  "terrain",
  "contour-density",
  "traffic",
  "travel-modes",
]);
const ALLOWED_REGION_PATTERN = /^[a-z]{2}-[a-z]+-\d$/;
// Strict path allowlist for Maps v2 data-plane operations (never Static Maps).
const STYLE_DESCRIPTOR_PATH = /^\/v2\/styles\/([A-Za-z0-9-]+)\/descriptor$/;
const TILE_PATH = /^\/v2\/tiles\/[A-Za-z0-9._/-]+$/;
const GLYPH_PATH = /^\/v2\/glyphs\/[^?#]+$/;
// Matches both direct and versioned AWS Maps v2 sprite paths
// (e.g. /v2/styles/4_1_0-beta_1/Standard/Dark/Default/sprites/sprites@2x.png).
const SPRITE_PATH = /^\/v2\/styles\/(?:[A-Za-z0-9._-]+\/){1,5}sprites\/[A-Za-z0-9._@-]+$/;
const SAFE_PATH_SEGMENT = /^[A-Za-z0-9._~:@!$&'()*+,;=%/-]+$/;

export interface LocationEnv {
  readonly LOCATION_BUDGET?: DurableObjectNamespaceLike;
  readonly AWS_ACCESS_KEY_ID?: string;
  readonly AWS_SECRET_ACCESS_KEY?: string;
  readonly AWS_SESSION_TOKEN?: string;
  readonly AWS_LOCATION_REGION?: string;
  readonly LOCATION_DAILY_BUDGET_CENTS?: string;
}

export interface NormalizedAwsPlace {
  readonly id: string;
  readonly placeId: string;
  readonly name: string;
  readonly address: string;
  readonly lat: number;
  readonly lon: number;
  readonly origin: "remote";
  readonly provider: "amazon-location";
}

export type LocationFetch = (
  input: string,
  init?: RequestInit & { cf?: { cacheTtl?: number } },
) => Promise<Response>;

interface BudgetDurableObjectState {
  readonly storage: { readonly sql: SqlLike };
}

// Durable Object hosting the global LocationBudgetCore SQLite tables.
export class LocationBudget {
  readonly #core: LocationBudgetCore;

  constructor(ctx: BudgetDurableObjectState) {
    this.#core = new LocationBudgetCore(ctx.storage.sql);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/summary" && request.method === "GET") {
      const cents = parseBudgetCents(url.searchParams.get("cents") ?? undefined);
      return json(this.#core.summary(Date.now(), budgetPolicyFromCents(cents)));
    }

    if (url.pathname !== "/consume" || request.method !== "POST") {
      return json({ error: "Not found" }, HTTP_NOT_FOUND);
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid JSON" }, HTTP_BAD_REQUEST);
    }

    if (!isRecord(body)) {
      return json({ error: "Invalid payload" }, HTTP_BAD_REQUEST);
    }

    const operation = body.operation;
    if (
      operation !== "map_tile" &&
      operation !== "map_asset" &&
      operation !== "place_search" &&
      operation !== "place_storage"
    ) {
      return json({ error: "Invalid operation" }, HTTP_BAD_REQUEST);
    }

    const clientKey = typeof body.clientKey === "string" ? body.clientKey : "anonymous";
    const dailyBudgetCents =
      typeof body.dailyBudgetCents === "number"
        ? body.dailyBudgetCents
        : DEFAULT_DAILY_BUDGET_CENTS;

    const decision = this.#core.consume(
      operation,
      clientKey,
      Date.now(),
      budgetPolicyFromCents(dailyBudgetCents),
    );
    return json(decision, HTTP_OK);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function json(payload: unknown, status = HTTP_OK, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function logEvent(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown>,
): void {
  const payload = JSON.stringify({
    level,
    component: "waybook-location-proxy",
    event,
    ...fields,
  });
  if (level === "error") {
    console.error(payload);
  } else if (level === "warn") {
    console.warn(payload);
  } else {
    console.log(payload);
  }
}

function parseBudgetCents(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") {
    return DEFAULT_DAILY_BUDGET_CENTS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_DAILY_BUDGET_CENTS;
  }
  return Math.floor(parsed);
}

function resolveAwsRegion(env: LocationEnv): string {
  const candidate = env.AWS_LOCATION_REGION?.trim() ?? "";
  if (ALLOWED_REGION_PATTERN.test(candidate)) {
    return candidate;
  }
  return DEFAULT_AWS_REGION;
}

function resolveAwsCredentials(env: LocationEnv): AwsCredentials | null {
  const accessKeyId = env.AWS_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY?.trim() ?? "";
  if (accessKeyId === "" || secretAccessKey === "") {
    return null;
  }
  const sessionToken = env.AWS_SESSION_TOKEN?.trim();
  return sessionToken !== undefined && sessionToken !== ""
    ? { accessKeyId, secretAccessKey, sessionToken }
    : { accessKeyId, secretAccessKey };
}

// Rejects cross-origin browser requests while permitting same-origin fetches.
export function isSameOriginAllowed(request: Request, url: URL): boolean {
  const fetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (
    fetchSite !== undefined &&
    fetchSite !== "" &&
    fetchSite !== "same-origin" &&
    fetchSite !== "none"
  ) {
    return false;
  }

  const origin = request.headers.get("origin");
  if (origin !== null && origin !== "" && origin !== url.origin) {
    return false;
  }

  const referer = request.headers.get("referer");
  if (referer !== null && referer !== "") {
    try {
      if (new URL(referer).origin !== url.origin) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

function clientIdentifier(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp !== undefined && cfIp !== "") {
    return cfIp;
  }
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded !== undefined && forwarded !== "") {
    return forwarded;
  }
  return "anonymous";
}

// Validates and classifies a requested Maps v2 sub-path.
export function classifyMapsProxyPath(
  subPath: string,
  searchParams: URLSearchParams,
): {
  readonly upstreamPath: string;
  readonly upstreamQuery: URLSearchParams;
  readonly operation: LocationOperation;
  readonly isStyleDescriptor: boolean;
} | null {
  if (
    !subPath.startsWith("/v2/") ||
    subPath.includes("..") ||
    subPath.includes("\\") ||
    !SAFE_PATH_SEGMENT.test(subPath)
  ) {
    return null;
  }

  const styleMatch = STYLE_DESCRIPTOR_PATH.exec(subPath);
  if (styleMatch !== null) {
    const styleName = styleMatch[1]!;
    if (!ALLOWED_STYLES.has(styleName)) {
      return null;
    }
    const cleanQuery = new URLSearchParams();
    for (const [key, value] of searchParams.entries()) {
      if (!ALLOWED_STYLE_QUERY_KEYS.has(key)) {
        continue;
      }
      if (key === "color-scheme" && !ALLOWED_COLOR_SCHEMES.has(value)) {
        return null;
      }
      cleanQuery.set(key, value);
    }
    return {
      upstreamPath: subPath,
      upstreamQuery: cleanQuery,
      operation: "map_asset",
      isStyleDescriptor: true,
    };
  }

  if (TILE_PATH.test(subPath)) {
    return {
      upstreamPath: subPath,
      upstreamQuery: new URLSearchParams(),
      operation: "map_tile",
      isStyleDescriptor: false,
    };
  }

  if (GLYPH_PATH.test(subPath) || SPRITE_PATH.test(subPath)) {
    return {
      upstreamPath: subPath,
      upstreamQuery: new URLSearchParams(),
      operation: "map_asset",
      isStyleDescriptor: false,
    };
  }

  return null;
}

// Rewrites AWS Geo Maps URLs inside a GetStyleDescriptor JSON payload so
// MapLibre fetches tiles, glyphs, and sprites through the same-origin proxy.
export function rewriteStyleDescriptorUrls(
  styleJson: string,
  region: string,
  proxyBaseOrigin: string,
): string {
  const base = `${proxyBaseOrigin.replace(/\/$/, "")}${MAPS_PROXY_PREFIX}`;
  const escapedRegion = region.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(
    `https://maps\\.geo\\.${escapedRegion}\\.(?:api\\.aws|amazonaws\\.com)/`,
    "g",
  );
  return styleJson.replace(pattern, base);
}

// Parses one Amazon Location v2 SearchText ResultItem or GetPlace payload.
export function parseAwsPlaceItem(item: unknown): NormalizedAwsPlace | null {
  if (!isRecord(item)) {
    return null;
  }
  const placeId = typeof item.PlaceId === "string" ? item.PlaceId.trim() : "";
  const title = typeof item.Title === "string" ? item.Title.trim() : "";
  const position = item.Position;
  if (
    placeId === "" ||
    !Array.isArray(position) ||
    position.length < 2 ||
    typeof position[0] !== "number" ||
    typeof position[1] !== "number" ||
    !Number.isFinite(position[0]) ||
    !Number.isFinite(position[1])
  ) {
    return null;
  }
  const lon = position[0];
  const lat = position[1];
  if (lat < MIN_LAT || lat > MAX_LAT || lon < MIN_LON || lon > MAX_LON) {
    return null;
  }

  const addressObj = isRecord(item.Address) ? item.Address : null;
  const label =
    addressObj !== null && typeof addressObj.Label === "string" ? addressObj.Label.trim() : "";
  const name = title || label;
  if (name === "") {
    return null;
  }

  // Avoid repeating the exact name at the start of the address line.
  let address = label;
  if (address.toLowerCase() === name.toLowerCase()) {
    address = "";
  } else if (address.toLowerCase().startsWith(`${name.toLowerCase()}, `)) {
    address = address.slice(name.length + 2).trim();
  }

  return {
    id: `aws:${placeId}`,
    placeId,
    name,
    address,
    lat,
    lon,
    origin: "remote",
    provider: "amazon-location",
  };
}

// Parses an Amazon Location v2 SearchText response body into Waybook places.
export function parseAwsSearchTextResponse(payload: unknown): NormalizedAwsPlace[] {
  if (!isRecord(payload) || !Array.isArray(payload.ResultItems)) {
    return [];
  }
  const results: NormalizedAwsPlace[] = [];
  const seen = new Set<string>();
  for (const raw of payload.ResultItems) {
    if (results.length >= MAX_SEARCH_RESULTS) {
      break;
    }
    const parsed = parseAwsPlaceItem(raw);
    if (parsed === null || seen.has(parsed.id)) {
      continue;
    }
    seen.add(parsed.id);
    results.push(parsed);
  }
  return results;
}

// Checks budget and per-IP rate limits against the LocationBudget Durable Object.
// Fails closed if the binding is missing or errors so spend can never run unchecked.
async function checkLocationBudget(
  env: LocationEnv,
  operation: LocationOperation,
  clientKey: string,
): Promise<BudgetCheckDecision | null> {
  if (env.LOCATION_BUDGET === undefined) {
    return null;
  }
  try {
    const stub = env.LOCATION_BUDGET.get(env.LOCATION_BUDGET.idFromName(BUDGET_DO_NAME));
    const response = await stub.fetch(
      new Request(BUDGET_CHECK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operation,
          clientKey,
          dailyBudgetCents: parseBudgetCents(env.LOCATION_DAILY_BUDGET_CENTS),
        }),
      }),
    );
    if (!response.ok) {
      return null;
    }
    const parsed = (await response.json()) as BudgetCheckDecision;
    return typeof parsed.allowed === "boolean" ? parsed : null;
  } catch (error) {
    logEvent("error", "budget_check_failed", {
      operation,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

async function readBudgetExhausted(env: LocationEnv): Promise<boolean> {
  if (env.LOCATION_BUDGET === undefined) {
    return true;
  }
  try {
    const cents = parseBudgetCents(env.LOCATION_DAILY_BUDGET_CENTS);
    const stub = env.LOCATION_BUDGET.get(env.LOCATION_BUDGET.idFromName(BUDGET_DO_NAME));
    const response = await stub.fetch(
      new Request(`${BUDGET_SUMMARY_URL}?cents=${cents}`, { method: "GET" }),
    );
    if (!response.ok) {
      return true;
    }
    const summary = (await response.json()) as {
      spentMicroUsd?: number;
      dailyBudgetMicroUsd?: number;
    };
    return (
      typeof summary.spentMicroUsd !== "number" ||
      typeof summary.dailyBudgetMicroUsd !== "number" ||
      summary.spentMicroUsd >= summary.dailyBudgetMicroUsd
    );
  } catch {
    return true;
  }
}

function budgetDeniedResponse(decision: BudgetCheckDecision | null): Response {
  if (decision === null) {
    return json(
      {
        code: "BUDGET_UNAVAILABLE",
        message: "Location budget guard unavailable",
      },
      HTTP_SERVICE_UNAVAILABLE,
    );
  }
  const retryAfter = String(decision.retryAfterSeconds ?? 60);
  if (decision.reason === "rate_limited") {
    return json(
      { code: "RATE_LIMITED", message: "Location request rate limit exceeded" },
      HTTP_TOO_MANY_REQUESTS,
      { "retry-after": retryAfter },
    );
  }
  return json(
    {
      code: "DAILY_BUDGET_EXCEEDED",
      message: "Daily Amazon Location budget reached; falling back",
    },
    HTTP_SERVICE_UNAVAILABLE,
    { "retry-after": retryAfter },
  );
}

// Computes a browser-only Cache-Control header respecting upstream AWS max-age
// while never allowing shared/CDN edge caching of AWS map data.
function browserMapCacheControl(
  upstreamCacheControl: string | null,
  operation: LocationOperation,
  isStyleDescriptor: boolean,
): string {
  const isStaticAsset = operation === "map_asset" && !isStyleDescriptor;
  const fallbackMaxAge = isStaticAsset ? 86_400 : 3_600;
  const capMaxAge = isStaticAsset ? 604_800 : 86_400;
  let maxAge = fallbackMaxAge;
  if (upstreamCacheControl !== null) {
    const match = /max-age=(\d+)/i.exec(upstreamCacheControl);
    if (match !== null) {
      const parsed = Number.parseInt(match[1] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        maxAge = Math.min(capMaxAge, parsed);
      }
    }
  }
  return isStaticAsset
    ? `private, max-age=${maxAge}, immutable, no-transform`
    : `private, max-age=${maxAge}, no-transform`;
}

// Handles /api/location/status, /api/maps/*, /api/places/search, and /api/places/save.
export async function handleLocationRequest(
  request: Request,
  env: LocationEnv,
  fetchImpl: LocationFetch = (input, init) => fetch(input, init),
): Promise<Response | null> {
  const url = new URL(request.url);
  const { pathname } = url;

  const isStatus = pathname === LOCATION_STATUS_PATH;
  const isMaps = pathname.startsWith(MAPS_PROXY_PREFIX);
  const isSearch = pathname === PLACES_SEARCH_PATH;
  const isSave = pathname === PLACES_SAVE_PATH;

  if (!isStatus && !isMaps && !isSearch && !isSave) {
    return null;
  }

  if (!isSameOriginAllowed(request, url)) {
    logEvent("warn", "cross_origin_rejected", {
      pathname,
      origin: request.headers.get("origin"),
    });
    return json(
      { code: "FORBIDDEN", message: "Cross-origin requests are not allowed" },
      HTTP_FORBIDDEN,
    );
  }

  const credentials = resolveAwsCredentials(env);
  const region = resolveAwsRegion(env);

  if (isStatus) {
    if (request.method !== "GET") {
      return json(
        { code: "METHOD_NOT_ALLOWED", message: "Status requires GET" },
        HTTP_METHOD_NOT_ALLOWED,
      );
    }
    const configured = credentials !== null && env.LOCATION_BUDGET !== undefined;
    const exhausted = configured ? await readBudgetExhausted(env) : true;
    const enabled = configured && !exhausted;
    return json({
      enabled,
      provider: enabled ? "amazon-location" : "fallback",
      ...(enabled ? { region } : {}),
    });
  }

  if (credentials === null) {
    return json(
      {
        code: "LOCATION_DISABLED",
        message: "Amazon Location credentials are not configured",
      },
      HTTP_SERVICE_UNAVAILABLE,
    );
  }

  const clientKey = clientIdentifier(request);

  if (isMaps) {
    if (request.method !== "GET") {
      return json(
        { code: "METHOD_NOT_ALLOWED", message: "Maps proxy requires GET" },
        HTTP_METHOD_NOT_ALLOWED,
      );
    }
    const subPath = `/${pathname.slice(MAPS_PROXY_PREFIX.length)}`;
    const classified = classifyMapsProxyPath(subPath, url.searchParams);
    if (classified === null) {
      return json({ code: "NOT_FOUND", message: "Unsupported map asset path" }, HTTP_NOT_FOUND);
    }

    const decision = await checkLocationBudget(env, classified.operation, clientKey);
    if (decision === null || !decision.allowed) {
      logEvent("warn", "maps_request_blocked", {
        operation: classified.operation,
        reason: decision?.reason ?? "budget_unavailable",
      });
      return budgetDeniedResponse(decision);
    }

    const upstreamUrl = new URL(`https://maps.geo.${region}.api.aws${classified.upstreamPath}`);
    for (const [key, value] of classified.upstreamQuery.entries()) {
      upstreamUrl.searchParams.set(key, value);
    }

    const accept = request.headers.get("accept");
    const ifNoneMatch = request.headers.get("if-none-match");
    const extraUpstreamHeaders: Record<string, string> = {};
    if (accept !== null && accept !== "") {
      extraUpstreamHeaders.accept = accept;
    }
    if (ifNoneMatch !== null && ifNoneMatch !== "") {
      extraUpstreamHeaders["if-none-match"] = ifNoneMatch;
    }
    const signed = await signAwsV4Request({
      method: "GET",
      url: upstreamUrl.toString(),
      region,
      service: GEO_MAPS_SERVICE,
      credentials,
      headers: Object.keys(extraUpstreamHeaders).length > 0 ? extraUpstreamHeaders : undefined,
    });

    let upstream: Response;
    try {
      upstream = await fetchImpl(upstreamUrl.toString(), {
        method: "GET",
        headers: signed.headers,
        cf: { cacheTtl: 0 },
      });
    } catch (error) {
      logEvent("error", "maps_upstream_error", {
        path: classified.upstreamPath,
        error: error instanceof Error ? error.message : String(error),
      });
      return json(
        { code: "UPSTREAM_ERROR", message: "Could not reach Amazon Location" },
        HTTP_BAD_GATEWAY,
      );
    }

    const cacheControl = browserMapCacheControl(
      upstream.headers.get("cache-control"),
      classified.operation,
      classified.isStyleDescriptor,
    );
    const etag = upstream.headers.get("etag");

    if (upstream.status === HTTP_NOT_MODIFIED) {
      const headers: Record<string, string> = {
        "cache-control": cacheControl,
      };
      if (etag !== null && etag !== "") {
        headers.etag = etag;
      }
      return new Response(null, {
        status: HTTP_NOT_MODIFIED,
        headers,
      });
    }

    if (!upstream.ok) {
      logEvent("warn", "maps_upstream_status", {
        path: classified.upstreamPath,
        status: upstream.status,
      });
      return json(
        {
          code: "UPSTREAM_STATUS",
          message: `Amazon Location Maps returned HTTP ${upstream.status}`,
        },
        upstream.status >= 500 ? HTTP_BAD_GATEWAY : upstream.status,
      );
    }

    const contentType = upstream.headers.get("content-type") ?? "application/octet-stream";

    if (classified.isStyleDescriptor) {
      const text = await upstream.text();
      const rewritten = rewriteStyleDescriptorUrls(text, region, url.origin);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        // Browser-only cache; never cache AWS map descriptors at the CDN edge.
        "cache-control": cacheControl,
      };
      if (etag !== null && etag !== "") {
        headers.etag = etag;
      }
      return new Response(rewritten, {
        status: HTTP_OK,
        headers,
      });
    }

    const headers: Record<string, string> = {
      "content-type": contentType,
      // Browser-only cache; never cache AWS map tiles at the CDN edge.
      "cache-control": cacheControl,
    };
    if (etag !== null && etag !== "") {
      headers.etag = etag;
    }
    return new Response(upstream.body, {
      status: HTTP_OK,
      headers,
    });
  }

  if (isSearch) {
    if (request.method !== "POST") {
      return json(
        { code: "METHOD_NOT_ALLOWED", message: "Place search requires POST" },
        HTTP_METHOD_NOT_ALLOWED,
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ code: "BAD_REQUEST", message: "Search body must be JSON" }, HTTP_BAD_REQUEST);
    }

    if (!isRecord(body) || typeof body.query !== "string") {
      return json(
        { code: "BAD_REQUEST", message: "Search query must be a string" },
        HTTP_BAD_REQUEST,
      );
    }

    const queryText = body.query.trim().replace(/\s+/g, " ");
    if (queryText.length === 0 || queryText.length > MAX_QUERY_CHARS) {
      return json(
        {
          code: "BAD_REQUEST",
          message: `Search query must be 1-${MAX_QUERY_CHARS} characters`,
        },
        HTTP_BAD_REQUEST,
      );
    }

    const awsPayload: Record<string, unknown> = {
      QueryText: queryText,
      MaxResults: MAX_SEARCH_RESULTS,
      // Hardcoded server-side so search browsing always bills the $0.50/1k tier.
      IntendedUse: "SingleUse",
    };

    if (isRecord(body.bias)) {
      const lat = body.bias.lat;
      const lon = body.bias.lon;
      if (
        typeof lat === "number" &&
        typeof lon === "number" &&
        Number.isFinite(lat) &&
        Number.isFinite(lon) &&
        lat >= MIN_LAT &&
        lat <= MAX_LAT &&
        lon >= MIN_LON &&
        lon <= MAX_LON
      ) {
        awsPayload.BiasPosition = [lon, lat];
      }
      if (typeof body.bias.lang === "string" && body.bias.lang.trim() !== "") {
        awsPayload.Language = body.bias.lang.trim().slice(0, 16);
      }
    }

    const decision = await checkLocationBudget(env, "place_search", clientKey);
    if (decision === null || !decision.allowed) {
      logEvent("warn", "places_search_blocked", {
        reason: decision?.reason ?? "budget_unavailable",
      });
      return budgetDeniedResponse(decision);
    }

    const upstreamUrl = `https://places.geo.${region}.api.aws/v2/search-text`;
    const serialized = JSON.stringify(awsPayload);
    const signed = await signAwsV4Request({
      method: "POST",
      url: upstreamUrl,
      region,
      service: GEO_PLACES_SERVICE,
      credentials,
      headers: { "content-type": "application/json" },
      body: serialized,
    });

    let upstream: Response;
    try {
      upstream = await fetchImpl(upstreamUrl, {
        method: "POST",
        headers: signed.headers,
        body: serialized,
        cf: { cacheTtl: 0 },
      });
    } catch (error) {
      logEvent("error", "places_search_upstream_error", {
        error: error instanceof Error ? error.message : String(error),
      });
      return json(
        { code: "UPSTREAM_ERROR", message: "Could not reach Amazon Location" },
        HTTP_BAD_GATEWAY,
      );
    }

    if (!upstream.ok) {
      logEvent("warn", "places_search_upstream_status", {
        status: upstream.status,
      });
      return json(
        {
          code: "UPSTREAM_STATUS",
          message: `Amazon Location Places returned HTTP ${upstream.status}`,
        },
        upstream.status >= 500 ? HTTP_BAD_GATEWAY : upstream.status,
      );
    }

    let rawJson: unknown;
    try {
      rawJson = await upstream.json();
    } catch {
      return json(
        { code: "UPSTREAM_ERROR", message: "Unreadable Places response" },
        HTTP_BAD_GATEWAY,
      );
    }

    return json({
      provider: "amazon-location",
      results: parseAwsSearchTextResponse(rawJson),
    });
  }

  // POST /api/places/save -> GetPlace with IntendedUse=Storage ($4/1k) so
  // saved places comply with AWS Service Terms for permanent IndexedDB storage.
  if (request.method !== "POST") {
    return json(
      { code: "METHOD_NOT_ALLOWED", message: "Place save requires POST" },
      HTTP_METHOD_NOT_ALLOWED,
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ code: "BAD_REQUEST", message: "Save body must be JSON" }, HTTP_BAD_REQUEST);
  }

  if (!isRecord(body) || typeof body.placeId !== "string") {
    return json({ code: "BAD_REQUEST", message: "placeId must be a string" }, HTTP_BAD_REQUEST);
  }

  const placeId = body.placeId.trim();
  if (placeId.length === 0 || placeId.length > MAX_PLACE_ID_CHARS || /[\r\n]/.test(placeId)) {
    return json({ code: "BAD_REQUEST", message: "Invalid placeId" }, HTTP_BAD_REQUEST);
  }

  const decision = await checkLocationBudget(env, "place_storage", clientKey);
  if (decision === null || !decision.allowed) {
    logEvent("warn", "places_save_blocked", {
      reason: decision?.reason ?? "budget_unavailable",
    });
    return budgetDeniedResponse(decision);
  }

  const upstreamUrl = `https://places.geo.${region}.api.aws/v2/place/${encodeURIComponent(placeId)}?intended-use=Storage`;
  const signed = await signAwsV4Request({
    method: "GET",
    url: upstreamUrl,
    region,
    service: GEO_PLACES_SERVICE,
    credentials,
  });

  let upstream: Response;
  try {
    upstream = await fetchImpl(upstreamUrl, {
      method: "GET",
      headers: signed.headers,
      cf: { cacheTtl: 0 },
    });
  } catch (error) {
    logEvent("error", "places_save_upstream_error", {
      error: error instanceof Error ? error.message : String(error),
    });
    return json(
      { code: "UPSTREAM_ERROR", message: "Could not reach Amazon Location" },
      HTTP_BAD_GATEWAY,
    );
  }

  if (!upstream.ok) {
    logEvent("warn", "places_save_upstream_status", {
      status: upstream.status,
    });
    return json(
      {
        code: "UPSTREAM_STATUS",
        message: `Amazon Location GetPlace returned HTTP ${upstream.status}`,
      },
      upstream.status >= 500 ? HTTP_BAD_GATEWAY : upstream.status,
    );
  }

  let rawJson: unknown;
  try {
    rawJson = await upstream.json();
  } catch {
    return json(
      { code: "UPSTREAM_ERROR", message: "Unreadable GetPlace response" },
      HTTP_BAD_GATEWAY,
    );
  }

  const place = parseAwsPlaceItem(rawJson);
  if (place === null) {
    return json(
      { code: "UPSTREAM_ERROR", message: "GetPlace returned incomplete place" },
      HTTP_BAD_GATEWAY,
    );
  }

  return json({ provider: "amazon-location", place });
}
