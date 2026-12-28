// Stateless zero-account OAuth 2.1 + PKCE + DCR for Waybook remote MCP.
// All clients, authorization codes, form CSRF tokens, access tokens, and refresh
// tokens are sealed with AES-256-GCM using an HKDF key derived from
// env.MCP_TOKEN_SECRET. Zero database or KV storage is required.
// Uses only Web Standard APIs (zero Node built-ins).

import { sanitizeIdentityField } from "../src/identity.ts";
import {
  deriveAuthToken,
  deriveRoomId,
  parseShareLink,
  sha256Base64Url,
} from "../src/syncCrypto.ts";
import type { RelayEnv } from "./index.ts";
import {
  MAX_KEYRING_TRIPS,
  generateKeyringCredentials,
  readKeyring,
  writeKeyring,
  type KeyringTripEntry,
} from "./keyring.ts";

const MIN_SECRET_LENGTH = 32;
const NONCE_BYTES = 12;
const GCM_TAG_BITS = 128;
const BASE64_PAD_MOD = 4;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const CUSTOM_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:$/;
const DANGEROUS_SCHEMES = new Set(["javascript:", "data:", "vbscript:", "file:", "blob:"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const HKDF_SALT_TEXT = "waybook:mcp-oauth:hkdf-salt:v1";
const SEAL_KEY_INFO_TEXT = "waybook:mcp-oauth:seal-key:v1";

const PREFIX_CLIENT = "wbcli_v1.";
const PREFIX_FORM = "wbform_v1.";
const PREFIX_CODE = "wbcode_v1.";
const PREFIX_ACCESS = "wbmcp_v1.";
const PREFIX_REFRESH = "wbrtk_v1.";

const FORM_TTL_SECONDS = 600;
const CODE_TTL_SECONDS = 300;
const ACCESS_TTL_SECONDS = 86_400;
const REFRESH_TTL_SECONDS = 90 * 86_400;

const OAUTH_SCOPE = "waybook:trip";
const MAX_REDIRECT_URIS = 16;
const MAX_URI_LENGTH = 2048;
const MAX_CODE_VERIFIER_LENGTH = 256;
const DEFAULT_CLIENT_NAME = "AI Agent";

const PATH_PROTECTED_RESOURCE = "/.well-known/oauth-protected-resource";
const PATH_PROTECTED_RESOURCE_MCP = "/.well-known/oauth-protected-resource/mcp";
const PATH_AUTH_SERVER = "/.well-known/oauth-authorization-server";
const PATH_REGISTER = "/oauth/register";
const PATH_AUTHORIZE = "/oauth/authorize";
const PATH_TOKEN = "/oauth/token";

const OAUTH_PATHS = new Set([
  PATH_PROTECTED_RESOURCE,
  PATH_PROTECTED_RESOURCE_MCP,
  PATH_AUTH_SERVER,
  PATH_REGISTER,
  PATH_AUTHORIZE,
  PATH_TOKEN,
]);

const INTERNAL_CHECK_URL = "https://mailbox.internal/internal/check";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

interface ClientPayload {
  typ: "client";
  name: string;
  redirectUris: string[];
  iat: number;
}

interface FormPayload {
  typ: "form";
  clientId: string;
  clientName: string;
  redirectUri: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  state?: string;
  resource?: string;
  exp: number;
}

interface CodePayload {
  typ: "code";
  keyringId?: string;
  keyringSecret?: string;
  tripId?: string;
  shareKey?: string;
  ownerName: string;
  clientName: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  resource?: string;
  exp: number;
}

export interface LegacySingleTripAccessTokenPayload {
  typ: "access";
  tripId: string;
  shareKey: string;
  keyringId?: undefined;
  keyringSecret?: undefined;
  ownerName: string;
  clientName: string;
  resource?: string;
  iat: number;
  exp: number;
}

export interface KeyringAccessTokenPayload {
  typ: "access";
  keyringId: string;
  keyringSecret: string;
  tripId?: undefined;
  shareKey?: undefined;
  ownerName: string;
  clientName: string;
  resource?: string;
  iat: number;
  exp: number;
}

type AccessTokenPayload = LegacySingleTripAccessTokenPayload | KeyringAccessTokenPayload;

interface RefreshTokenPayload {
  typ: "refresh";
  keyringId?: string;
  keyringSecret?: string;
  tripId?: string;
  shareKey?: string;
  ownerName: string;
  clientName: string;
  resource?: string;
  iat: number;
  exp: number;
}

type SealPayload =
  | ClientPayload
  | FormPayload
  | CodePayload
  | AccessTokenPayload
  | RefreshTokenPayload;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function base64UrlToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (
    encoded.length === 0 ||
    !BASE64URL_PATTERN.test(encoded) ||
    encoded.length % BASE64_PAD_MOD === 1
  ) {
    throw new Error("Invalid base64url token");
  }
  let padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const paddingChars = (BASE64_PAD_MOD - (padded.length % BASE64_PAD_MOD)) % BASE64_PAD_MOD;
  padded += "=".repeat(paddingChars);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function timingSafeEqualString(left: string, right: string): boolean {
  const leftBytes = textEncoder.encode(left);
  const rightBytes = textEncoder.encode(right);
  const length = Math.max(leftBytes.length, rightBytes.length);
  let diff = leftBytes.length ^ rightBytes.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return diff === 0;
}

function getValidSecret(env: RelayEnv): string | null {
  const secret = env.MCP_TOKEN_SECRET;
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    return null;
  }
  return secret;
}

async function deriveSealKey(secret: string): Promise<CryptoKey> {
  const hkdfKey = await crypto.subtle.importKey("raw", textEncoder.encode(secret), "HKDF", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: textEncoder.encode(HKDF_SALT_TEXT),
      info: textEncoder.encode(SEAL_KEY_INFO_TEXT),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

async function sealToken<T extends SealPayload>(
  secret: string,
  prefix: string,
  payload: T,
): Promise<string> {
  const key = await deriveSealKey(secret);
  const nonce = new Uint8Array(NONCE_BYTES);
  crypto.getRandomValues(nonce);
  const plaintext = textEncoder.encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: textEncoder.encode(prefix),
      tagLength: GCM_TAG_BITS,
    },
    key,
    plaintext,
  );
  const ciphertextBytes = new Uint8Array(ciphertext);
  const combined = new Uint8Array(NONCE_BYTES + ciphertextBytes.length);
  combined.set(nonce, 0);
  combined.set(ciphertextBytes, NONCE_BYTES);
  return `${prefix}${bytesToBase64Url(combined)}`;
}

async function unsealToken<T extends SealPayload>(
  secret: string,
  prefix: string,
  expectedType: T["typ"],
  token: string,
): Promise<T | null> {
  if (typeof token !== "string" || !token.startsWith(prefix)) {
    return null;
  }
  try {
    const combined = base64UrlToBytes(token.slice(prefix.length));
    if (combined.length < NONCE_BYTES + 16 + 2) {
      return null;
    }
    const nonce = combined.subarray(0, NONCE_BYTES);
    const ciphertext = combined.subarray(NONCE_BYTES);
    const key = await deriveSealKey(secret);
    const plainBuffer = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: textEncoder.encode(prefix),
        tagLength: GCM_TAG_BITS,
      },
      key,
      ciphertext,
    );
    const parsed: unknown = JSON.parse(textDecoder.decode(new Uint8Array(plainBuffer)));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    if ((parsed as { typ?: unknown }).typ !== expectedType) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// Verifies and unseals a remote MCP access token; returns null if invalid, tampered, or expired.
export async function unsealAccessToken(
  secret: string | undefined,
  token: string,
): Promise<AccessTokenPayload | null> {
  if (typeof secret !== "string" || secret.length < MIN_SECRET_LENGTH) {
    return null;
  }
  const payload = await unsealToken<AccessTokenPayload>(secret, PREFIX_ACCESS, "access", token);
  if (payload === null) {
    return null;
  }
  if (
    typeof payload.ownerName !== "string" ||
    typeof payload.clientName !== "string" ||
    typeof payload.exp !== "number" ||
    payload.exp <= nowSeconds()
  ) {
    return null;
  }
  const hasKeyring =
    typeof payload.keyringId === "string" &&
    payload.keyringId.length > 0 &&
    typeof payload.keyringSecret === "string" &&
    payload.keyringSecret.length > 0;
  const hasLegacyTrip =
    typeof payload.tripId === "string" &&
    payload.tripId.length > 0 &&
    typeof payload.shareKey === "string" &&
    payload.shareKey.length > 0;
  if (!hasKeyring && !hasLegacyTrip) {
    return null;
  }
  return payload;
}

// Normalizes a resource URI by stripping a trailing slash on non-root paths.
export function normalizeResourceUri(raw: string): string {
  try {
    const url = new URL(raw);
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, "") : url.pathname;
    return `${url.origin}${path}`;
  } catch {
    return raw.replace(/\/+$/, "");
  }
}

export function oauthNotConfiguredResponse(): Response {
  return jsonResponse(
    {
      error: "mcp_not_configured",
      error_description: "Remote MCP is not configured on this server.",
    },
    503,
    true,
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function corsHeaders(allowMethods: string): Record<string, string> {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": allowMethods,
    "access-control-allow-headers": "Content-Type, Authorization, Accept",
  };
}

function jsonResponse(
  payload: unknown,
  status = 200,
  withCors = false,
  noStore = true,
  allowMethods = "GET, POST, OPTIONS",
): Response {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
  };
  if (noStore) {
    headers["cache-control"] = "no-store";
    headers.pragma = "no-cache";
  }
  if (withCors) {
    Object.assign(headers, corsHeaders(allowMethods));
  }
  return new Response(JSON.stringify(payload), { status, headers });
}

function oauthError(error: string, description: string, status = 400, withCors = true): Response {
  return jsonResponse({ error, error_description: description }, status, withCors);
}

function isValidRedirectUri(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_URI_LENGTH) {
    return false;
  }
  if (raw !== raw.trim()) {
    return false;
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  const scheme = url.protocol.toLowerCase();
  if (DANGEROUS_SCHEMES.has(scheme)) {
    return false;
  }
  if (scheme === "https:") {
    return url.hostname.length > 0;
  }
  if (scheme === "http:") {
    return LOOPBACK_HOSTS.has(url.hostname.toLowerCase());
  }
  return CUSTOM_SCHEME_PATTERN.test(scheme);
}

function hostMatches(hostname: string, domain: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === domain || lower.endsWith(`.${domain}`);
}

function deriveFriendlyClientName(rawClientName: string | undefined, redirectUri: string): string {
  let hostname = "";
  try {
    hostname = new URL(redirectUri).hostname.toLowerCase();
  } catch {
    hostname = "";
  }

  if (
    hostMatches(hostname, "google.com") ||
    hostMatches(hostname, "googleapis.com") ||
    hostMatches(hostname, "googleusercontent.com")
  ) {
    return "Gemini";
  }
  if (
    hostMatches(hostname, "claude.ai") ||
    hostMatches(hostname, "anthropic.com") ||
    hostMatches(hostname, "claude.com")
  ) {
    return "Claude";
  }
  if (hostMatches(hostname, "chatgpt.com") || hostMatches(hostname, "openai.com")) {
    return "ChatGPT";
  }

  const cleaned = rawClientName === undefined ? "" : sanitizeIdentityField(rawClientName);
  if (cleaned !== "") {
    return cleaned;
  }

  if (hostname !== "" && !LOOPBACK_HOSTS.has(hostname)) {
    const trimmedHost = hostname.replace(/^www\./, "");
    const safeHost = sanitizeIdentityField(trimmedHost);
    if (safeHost !== "") {
      return safeHost;
    }
  }

  return DEFAULT_CLIENT_NAME;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderConsentPage(opts: {
  clientName: string;
  formToken: string;
  errorMessage?: string;
  shareLinkValue?: string;
  ownerNameValue?: string;
  status?: number;
}): Response {
  const clientNameEsc = escapeHtml(opts.clientName);
  const formTokenEsc = escapeHtml(opts.formToken);
  const shareLinkEsc = escapeHtml(opts.shareLinkValue ?? "");
  const ownerNameEsc = escapeHtml(opts.ownerNameValue ?? "");
  const errorBlock =
    opts.errorMessage === undefined
      ? ""
      : `<div class="error" role="alert">${escapeHtml(opts.errorMessage)}</div>`;

  // Omit form-action intentionally: Chromium enforces form-action across every
  // downstream 3xx redirect hop (e.g. oauth-redirect.googleusercontent.com ->
  // gemini.google.com), which silently aborts valid OAuth callbacks.
  const csp = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect ${clientNameEsc} · Waybook</title>
<style>
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    background: #f6f3ee;
    color: #1c1917;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    line-height: 1.5;
  }
  .card {
    width: 100%;
    max-width: 440px;
    background: #ffffff;
    border: 1px solid #e4ddd3;
    border-radius: 16px;
    padding: 28px 24px;
    box-shadow: 0 8px 28px rgba(28, 25, 23, 0.06);
  }
  .brand {
    font-size: 13px;
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: #78716c;
    margin: 0 0 8px;
  }
  h1 {
    font-size: 22px;
    font-weight: 650;
    margin: 0 0 8px;
    letter-spacing: -0.02em;
  }
  .subtitle {
    font-size: 14px;
    color: #57534e;
    margin: 0 0 20px;
  }
  .error {
    background: #fef2f2;
    border: 1px solid #fecaca;
    color: #991b1b;
    border-radius: 10px;
    padding: 10px 12px;
    font-size: 14px;
    margin-bottom: 16px;
  }
  label {
    display: block;
    font-size: 13px;
    font-weight: 600;
    color: #292524;
    margin: 0 0 6px;
  }
  input[type="text"],
  input[type="url"],
  textarea {
    width: 100%;
    min-height: 44px;
    padding: 10px 12px;
    font-size: 15px;
    font-family: inherit;
    border: 1px solid #d6cec2;
    border-radius: 10px;
    background: #faf8f5;
    color: #1c1917;
    margin-bottom: 16px;
  }
  textarea {
    min-height: 88px;
    resize: vertical;
    line-height: 1.4;
  }
  input[type="text"]:focus,
  input[type="url"]:focus,
  textarea:focus {
    outline: 2px solid #0f766e;
    outline-offset: 1px;
    border-color: #0f766e;
    background: #ffffff;
  }
  .hint {
    font-size: 12px;
    color: #78716c;
    margin: -10px 0 16px;
  }
  button {
    width: 100%;
    min-height: 46px;
    border: 0;
    border-radius: 10px;
    background: #0f766e;
    color: #ffffff;
    font-size: 15px;
    font-weight: 600;
    cursor: pointer;
  }
  button:hover { background: #0d625b; }
  .privacy {
    font-size: 12px;
    color: #78716c;
    margin: 16px 0 0;
  }
</style>
</head>
<body>
  <main class="card">
    <p class="brand">Waybook</p>
    <h1>Connect ${clientNameEsc}</h1>
    <p class="subtitle">Connect <strong>${clientNameEsc}</strong> to Waybook once — paste existing trip links now, or add links and create new trips right inside chat.</p>
    ${errorBlock}
    <form method="post" action="${PATH_AUTHORIZE}">
      <input type="hidden" name="form_token" value="${formTokenEsc}">
      <label for="owner_name">Your name</label>
      <input id="owner_name" name="owner_name" type="text" required maxlength="40" autocomplete="name" placeholder="Sam" value="${ownerNameEsc}">
      <label for="share_links">Waybook share links (optional)</label>
      <textarea id="share_links" name="share_links" autocomplete="off" spellcheck="false" placeholder="https://waybook.williscloud.org/#share/... (one per line, or leave blank and paste links in chat)">${shareLinkEsc}</textarea>
      <p class="hint">You can join more trips or create brand-new trips anytime in chat without reconnecting.</p>
      <button type="submit">Allow access</button>
    </form>
    <p class="privacy">Your trip keys are encrypted with a secret held only in your app's OAuth token. Waybook decrypts in memory only during tool calls, and revoking any trip's Share link cuts off access to that trip immediately.</p>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: opts.status ?? 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": csp,
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}

function extractShareHash(rawLink: string): string {
  const trimmed = rawLink.trim();
  const hashIndex = trimmed.indexOf("#");
  return hashIndex === -1 ? trimmed : trimmed.slice(hashIndex);
}

async function verifyMailboxClaimed(env: RelayEnv, shareKey: string): Promise<boolean> {
  const roomId = await deriveRoomId(shareKey);
  const authToken = await deriveAuthToken(shareKey);
  const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(roomId));
  const response = await stub.fetch(
    new Request(INTERNAL_CHECK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authToken }),
    }),
  );
  return response.ok;
}

async function parseBodyParams(request: Request): Promise<Record<string, string> | null> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  try {
    if (contentType.includes("application/json")) {
      const parsed: unknown = await request.json();
      if (!isPlainRecord(parsed)) {
        return null;
      }
      const out: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          out[key] = value;
        }
      }
      return out;
    }
    const text = await request.text();
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    for (const [key, value] of params.entries()) {
      out[key] = value;
    }
    return out;
  } catch {
    return null;
  }
}

async function handleRegister(request: Request, secret: string): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders("POST, OPTIONS") });
  }
  if (request.method !== "POST") {
    return oauthError("invalid_request", "Client registration requires POST", 405);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return oauthError("invalid_client_metadata", "Request body must be valid JSON", 400);
  }

  if (!isPlainRecord(body)) {
    return oauthError("invalid_client_metadata", "Request body must be a JSON object", 400);
  }

  const rawRedirectUris = body.redirect_uris;
  if (
    !Array.isArray(rawRedirectUris) ||
    rawRedirectUris.length === 0 ||
    rawRedirectUris.length > MAX_REDIRECT_URIS
  ) {
    return oauthError(
      "invalid_redirect_uri",
      `redirect_uris must be a non-empty array of up to ${MAX_REDIRECT_URIS} URIs`,
      400,
    );
  }

  const redirectUris: string[] = [];
  for (const candidate of rawRedirectUris) {
    if (!isValidRedirectUri(candidate)) {
      return oauthError("invalid_redirect_uri", "Invalid or disallowed redirect_uri", 400);
    }
    redirectUris.push(candidate);
  }

  const rawName = typeof body.client_name === "string" ? body.client_name : undefined;
  const name = deriveFriendlyClientName(rawName, redirectUris[0]);
  const iat = nowSeconds();
  const payload: ClientPayload = {
    typ: "client",
    name,
    redirectUris,
    iat,
  };
  const clientId = await sealToken(secret, PREFIX_CLIENT, payload);

  return jsonResponse(
    {
      client_id: clientId,
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    201,
    true,
    true,
    "POST, OPTIONS",
  );
}

async function handleAuthorizeGet(url: URL, origin: string, secret: string): Promise<Response> {
  const responseType = url.searchParams.get("response_type");
  if (responseType !== "code") {
    return oauthError("unsupported_response_type", 'response_type must be "code"', 400, false);
  }

  const clientId = url.searchParams.get("client_id") ?? "";
  if (clientId.length === 0) {
    return oauthError("invalid_request", "Missing client_id", 400, false);
  }

  const redirectUri = url.searchParams.get("redirect_uri") ?? "";
  if (!isValidRedirectUri(redirectUri)) {
    return oauthError("invalid_request", "Invalid or missing redirect_uri", 400, false);
  }

  let registeredName: string | undefined;
  if (clientId.startsWith(PREFIX_CLIENT)) {
    const client = await unsealToken<ClientPayload>(secret, PREFIX_CLIENT, "client", clientId);
    if (client === null) {
      return oauthError("invalid_client", "Unknown or invalid client_id", 400, false);
    }
    if (!client.redirectUris.includes(redirectUri)) {
      return oauthError(
        "invalid_request",
        "redirect_uri does not match registered client",
        400,
        false,
      );
    }
    registeredName = client.name;
  }

  const codeChallenge = url.searchParams.get("code_challenge") ?? "";
  if (codeChallenge.length === 0) {
    return oauthError("invalid_request", "Missing code_challenge", 400, false);
  }

  const codeChallengeMethod = url.searchParams.get("code_challenge_method");
  if (codeChallengeMethod !== "S256") {
    return oauthError("invalid_request", 'code_challenge_method must be "S256"', 400, false);
  }

  const rawResource = url.searchParams.get("resource");
  let normalizedResource: string | undefined;
  if (rawResource !== null && rawResource.length > 0) {
    normalizedResource = normalizeResourceUri(rawResource);
    const expectedResource = normalizeResourceUri(`${origin}/mcp`);
    if (normalizedResource !== expectedResource) {
      return oauthError("invalid_target", "Unsupported resource URI", 400, false);
    }
  }

  const state = url.searchParams.get("state") ?? undefined;
  const clientName = deriveFriendlyClientName(registeredName, redirectUri);
  const formPayload: FormPayload = {
    typ: "form",
    clientId,
    clientName,
    redirectUri,
    codeChallenge,
    codeChallengeMethod: "S256",
    ...(state === undefined ? {} : { state }),
    ...(normalizedResource === undefined ? {} : { resource: normalizedResource }),
    exp: nowSeconds() + FORM_TTL_SECONDS,
  };
  const formToken = await sealToken(secret, PREFIX_FORM, formPayload);

  return renderConsentPage({
    clientName,
    formToken,
  });
}

async function handleAuthorizePost(
  request: Request,
  env: RelayEnv,
  secret: string,
): Promise<Response> {
  const fields = await parseBodyParams(request);
  if (fields === null) {
    return oauthError("invalid_request", "Malformed authorization form submission", 400, false);
  }

  const formToken = fields.form_token ?? "";
  const form = await unsealToken<FormPayload>(secret, PREFIX_FORM, "form", formToken);
  if (form === null || form.exp <= nowSeconds()) {
    return oauthError(
      "invalid_request",
      "Authorization session expired. Please restart connecting from your AI app.",
      400,
      false,
    );
  }

  const rawShareLinks = fields.share_links ?? fields.share_link ?? "";
  const rawOwnerName = fields.owner_name ?? "";
  const ownerName = sanitizeIdentityField(rawOwnerName);

  if (ownerName === "") {
    return renderConsentPage({
      clientName: form.clientName,
      formToken,
      shareLinkValue: rawShareLinks,
      ownerNameValue: rawOwnerName,
      errorMessage: "Please enter your name so edits are clearly attributed in trip history.",
      status: 400,
    });
  }

  const rawTokens = rawShareLinks
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (rawTokens.length > MAX_KEYRING_TRIPS) {
    return renderConsentPage({
      clientName: form.clientName,
      formToken,
      shareLinkValue: rawShareLinks,
      ownerNameValue: ownerName,
      errorMessage: `Please paste at most ${MAX_KEYRING_TRIPS} share links at once.`,
      status: 400,
    });
  }

  const initialTrips: KeyringTripEntry[] = [];
  const seenTripIds = new Set<string>();
  const nowIso = new Date().toISOString();

  for (const rawLink of rawTokens) {
    const hash = extractShareHash(rawLink);
    const parsed = parseShareLink(hash);
    if (parsed === null) {
      return renderConsentPage({
        clientName: form.clientName,
        formToken,
        shareLinkValue: rawShareLinks,
        ownerNameValue: ownerName,
        errorMessage:
          "One of those doesn't look like a valid Waybook share link. Paste full links containing #share/...",
        status: 400,
      });
    }

    // Explicitly discard any ownerToken — pasted links only ever carry guest shareKey.
    const isClaimed = await verifyMailboxClaimed(env, parsed.key);
    if (!isClaimed) {
      return renderConsentPage({
        clientName: form.clientName,
        formToken,
        shareLinkValue: rawShareLinks,
        ownerNameValue: ownerName,
        errorMessage:
          "That share link isn't active or was revoked. Open the trip in Waybook, enable sharing, and paste a fresh link.",
        status: 400,
      });
    }

    if (!seenTripIds.has(parsed.tripId)) {
      seenTripIds.add(parsed.tripId);
      initialTrips.push({
        tripId: parsed.tripId,
        shareKey: parsed.key,
        addedAt: nowIso,
      });
    }
  }

  const { keyringId, keyringSecret } = generateKeyringCredentials();
  await writeKeyring(env, keyringId, keyringSecret, {
    version: 1,
    trips: initialTrips,
  });

  const codePayload: CodePayload = {
    typ: "code",
    keyringId,
    keyringSecret,
    ownerName,
    clientName: form.clientName,
    clientId: form.clientId,
    redirectUri: form.redirectUri,
    codeChallenge: form.codeChallenge,
    ...(form.resource === undefined ? {} : { resource: form.resource }),
    exp: nowSeconds() + CODE_TTL_SECONDS,
  };
  const code = await sealToken(secret, PREFIX_CODE, codePayload);

  const redirectTarget = new URL(form.redirectUri);
  redirectTarget.searchParams.set("code", code);
  if (form.state !== undefined) {
    redirectTarget.searchParams.set("state", form.state);
  }

  return new Response(null, {
    status: 302,
    headers: {
      location: redirectTarget.toString(),
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

async function issueTokenPair(
  secret: string,
  claims:
    | {
        keyringId: string;
        keyringSecret: string;
        ownerName: string;
        clientName: string;
        resource?: string;
      }
    | {
        tripId: string;
        shareKey: string;
        ownerName: string;
        clientName: string;
        resource?: string;
      },
): Promise<Response> {
  const iat = nowSeconds();
  const baseClaims =
    "keyringId" in claims
      ? { keyringId: claims.keyringId, keyringSecret: claims.keyringSecret }
      : { tripId: claims.tripId, shareKey: claims.shareKey };
  const accessPayload = {
    typ: "access" as const,
    ...baseClaims,
    ownerName: claims.ownerName,
    clientName: claims.clientName,
    ...(claims.resource === undefined ? {} : { resource: claims.resource }),
    iat,
    exp: iat + ACCESS_TTL_SECONDS,
  } as AccessTokenPayload;
  const refreshPayload: RefreshTokenPayload = {
    typ: "refresh",
    ...baseClaims,
    ownerName: claims.ownerName,
    clientName: claims.clientName,
    ...(claims.resource === undefined ? {} : { resource: claims.resource }),
    iat,
    exp: iat + REFRESH_TTL_SECONDS,
  };
  const [accessToken, refreshToken] = await Promise.all([
    sealToken(secret, PREFIX_ACCESS, accessPayload),
    sealToken(secret, PREFIX_REFRESH, refreshPayload),
  ]);
  return jsonResponse(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: ACCESS_TTL_SECONDS,
      refresh_token: refreshToken,
      scope: OAUTH_SCOPE,
    },
    200,
    true,
    true,
    "POST, OPTIONS",
  );
}

function extractBasicAuthClientId(headerValue: string | null): string {
  if (headerValue === null) {
    return "";
  }
  const match = /^Basic\s+(\S+)$/i.exec(headerValue.trim());
  if (match === null) {
    return "";
  }
  try {
    const decoded = atob(match[1]);
    const colon = decoded.indexOf(":");
    const rawUser = colon === -1 ? decoded : decoded.slice(0, colon);
    return decodeURIComponent(rawUser.replaceAll("+", "%20"));
  } catch {
    return "";
  }
}

async function handleToken(request: Request, env: RelayEnv, secret: string): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders("POST, OPTIONS") });
  }
  if (request.method !== "POST") {
    return oauthError("invalid_request", "Token endpoint requires POST", 405);
  }

  const fields = await parseBodyParams(request);
  if (fields === null) {
    return oauthError("invalid_request", "Malformed token request body", 400);
  }

  const grantType = fields.grant_type;
  if (grantType === "authorization_code") {
    const rawCode = fields.code ?? "";
    const clientId =
      fields.client_id && fields.client_id.length > 0
        ? fields.client_id
        : extractBasicAuthClientId(request.headers.get("authorization"));
    const redirectUri = fields.redirect_uri ?? "";
    const codeVerifier = fields.code_verifier ?? "";

    const code = await unsealToken<CodePayload>(secret, PREFIX_CODE, "code", rawCode);
    if (code === null || code.exp <= nowSeconds()) {
      return oauthError("invalid_grant", "Authorization code is invalid or expired", 400);
    }
    if (clientId !== code.clientId) {
      return oauthError("invalid_grant", "client_id does not match authorization code", 400);
    }
    if (redirectUri !== code.redirectUri) {
      return oauthError("invalid_grant", "redirect_uri does not match authorization code", 400);
    }
    if (
      fields.resource !== undefined &&
      fields.resource !== "" &&
      code.resource !== undefined &&
      normalizeResourceUri(fields.resource) !== code.resource
    ) {
      return oauthError("invalid_target", "resource does not match authorization code", 400);
    }
    if (codeVerifier.length === 0 || codeVerifier.length > MAX_CODE_VERIFIER_LENGTH) {
      return oauthError("invalid_grant", "Missing or invalid code_verifier", 400);
    }

    const expectedChallenge = await sha256Base64Url(codeVerifier);
    if (!timingSafeEqualString(expectedChallenge, code.codeChallenge)) {
      return oauthError("invalid_grant", "PKCE code_verifier verification failed", 400);
    }

    if (code.keyringId !== undefined && code.keyringSecret !== undefined) {
      return issueTokenPair(secret, {
        keyringId: code.keyringId,
        keyringSecret: code.keyringSecret,
        ownerName: code.ownerName,
        clientName: code.clientName,
        ...(code.resource === undefined ? {} : { resource: code.resource }),
      });
    }
    if (code.tripId !== undefined && code.shareKey !== undefined) {
      return issueTokenPair(secret, {
        tripId: code.tripId,
        shareKey: code.shareKey,
        ownerName: code.ownerName,
        clientName: code.clientName,
        ...(code.resource === undefined ? {} : { resource: code.resource }),
      });
    }
    return oauthError("invalid_grant", "Malformed authorization code payload", 400);
  }

  if (grantType === "refresh_token") {
    const rawRefresh = fields.refresh_token ?? "";
    const refresh = await unsealToken<RefreshTokenPayload>(
      secret,
      PREFIX_REFRESH,
      "refresh",
      rawRefresh,
    );
    if (refresh === null || refresh.exp <= nowSeconds()) {
      return oauthError("invalid_grant", "Refresh token is invalid or expired", 400);
    }
    if (
      fields.resource !== undefined &&
      fields.resource !== "" &&
      refresh.resource !== undefined &&
      normalizeResourceUri(fields.resource) !== refresh.resource
    ) {
      return oauthError("invalid_target", "resource does not match refresh token", 400);
    }

    if (refresh.keyringId !== undefined && refresh.keyringSecret !== undefined) {
      const keyring = await readKeyring(env, refresh.keyringId, refresh.keyringSecret);
      if (keyring === null) {
        return oauthError("invalid_grant", "Waybook session is no longer active", 400);
      }
      return issueTokenPair(secret, {
        keyringId: refresh.keyringId,
        keyringSecret: refresh.keyringSecret,
        ownerName: refresh.ownerName,
        clientName: refresh.clientName,
        ...(refresh.resource === undefined ? {} : { resource: refresh.resource }),
      });
    }

    if (refresh.tripId !== undefined && refresh.shareKey !== undefined) {
      const isClaimed = await verifyMailboxClaimed(env, refresh.shareKey);
      if (!isClaimed) {
        return oauthError("invalid_grant", "Trip sharing was revoked", 400);
      }
      return issueTokenPair(secret, {
        tripId: refresh.tripId,
        shareKey: refresh.shareKey,
        ownerName: refresh.ownerName,
        clientName: refresh.clientName,
        ...(refresh.resource === undefined ? {} : { resource: refresh.resource }),
      });
    }

    return oauthError("invalid_grant", "Malformed refresh token payload", 400);
  }

  return oauthError("unsupported_grant_type", `Unsupported grant_type: ${grantType ?? ""}`, 400);
}

export function isOAuthPath(pathname: string): boolean {
  return OAUTH_PATHS.has(pathname);
}

export async function handleOAuthRequest(request: Request, env: RelayEnv): Promise<Response> {
  const secret = getValidSecret(env);
  if (secret === null) {
    return oauthNotConfiguredResponse();
  }

  const url = new URL(request.url);
  const { origin, pathname } = url;

  if (pathname === PATH_PROTECTED_RESOURCE || pathname === PATH_PROTECTED_RESOURCE_MCP) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders("GET, OPTIONS") });
    }
    if (request.method !== "GET") {
      return oauthError("invalid_request", "Metadata endpoint requires GET", 405);
    }
    return jsonResponse(
      {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ["header"],
        scopes_supported: [OAUTH_SCOPE],
      },
      200,
      true,
      false,
      "GET, OPTIONS",
    );
  }

  if (pathname === PATH_AUTH_SERVER) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders("GET, OPTIONS") });
    }
    if (request.method !== "GET") {
      return oauthError("invalid_request", "Metadata endpoint requires GET", 405);
    }
    return jsonResponse(
      {
        issuer: origin,
        authorization_endpoint: `${origin}${PATH_AUTHORIZE}`,
        token_endpoint: `${origin}${PATH_TOKEN}`,
        registration_endpoint: `${origin}${PATH_REGISTER}`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        token_endpoint_auth_methods_supported: ["none"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: [OAUTH_SCOPE],
      },
      200,
      true,
      false,
      "GET, OPTIONS",
    );
  }

  if (pathname === PATH_REGISTER) {
    return handleRegister(request, secret);
  }

  if (pathname === PATH_AUTHORIZE) {
    if (request.method === "GET") {
      return handleAuthorizeGet(url, origin, secret);
    }
    if (request.method === "POST") {
      return handleAuthorizePost(request, env, secret);
    }
    return oauthError("invalid_request", "Authorize endpoint requires GET or POST", 405, false);
  }

  if (pathname === PATH_TOKEN) {
    return handleToken(request, env, secret);
  }

  return jsonResponse({ error: "not_found" }, 404, true);
}
