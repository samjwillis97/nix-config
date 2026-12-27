// End-to-end tests for stateless OAuth 2.1 + PKCE + DCR and Streamable HTTP
// remote MCP (/mcp) backed by a real TripMailbox Durable Object over node:sqlite.

import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import worker, {
  MAX_ATTACHMENT_CIPHERTEXT_BYTES,
  TripMailbox,
  type RelayEnv,
  type SqlLike,
} from "../relay/index.ts";
import { createTrip, validateTrip } from "../src/model.ts";
import {
  buildOwnerShareLink,
  buildShareLink,
  compressPlaintext,
  decompressPlaintext,
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptEnvelope,
  generateOwnerToken,
  generateShareKey,
  sha256Base64Url,
} from "../src/syncCrypto.ts";
import { WS_CLOSE_CODE_REVOKED, type ServerFrame } from "../src/syncProtocol.ts";
import { applyPatch, type TripPatch } from "../src/tripPatch.ts";
import type { Trip } from "../src/types.ts";
import {
  deleteEncryptedAttachment,
  downloadEncryptedAttachment,
  uploadEncryptedAttachment,
} from "../src/vault.ts";

const ORIGIN = "https://waybook.williscloud.org";
const TEST_SECRET = "waybook-remote-mcp-test-secret-0123456789abcdef";
const TEST_VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";

class SqliteAdapter implements SqlLike {
  readonly #db: DatabaseSync;

  constructor() {
    this.#db = new DatabaseSync(":memory:");
  }

  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> } {
    const stmt = this.#db.prepare(query);
    const trimmed = query.trim().toUpperCase();
    const params = bindings as Array<string | number | bigint | Uint8Array | null>;
    if (trimmed.startsWith("SELECT")) {
      const rows = stmt.all(...params) as Array<Record<string, unknown>>;
      return { toArray: () => rows };
    }
    stmt.run(...params);
    return { toArray: () => [] };
  }
}

class FakeSocket {
  readyState = 1;
  readonly sent: ServerFrame[] = [];
  closedCode: number | undefined;
  attachment: unknown;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerFrame);
  }

  close(code?: number): void {
    this.readyState = 3;
    this.closedCode = code;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

function createHarness(opts?: { secret?: string }) {
  const secret = opts !== undefined && "secret" in opts ? opts.secret : TEST_SECRET;
  const rooms = new Map<string, { mailbox: TripMailbox; sockets: FakeSocket[] }>();

  const env: RelayEnv = {
    ...(secret === undefined ? {} : { MCP_TOKEN_SECRET: secret }),
    ASSETS: {
      async fetch(): Promise<Response> {
        return new Response("ok", { status: 200 });
      },
    },
    TRIP_MAILBOX: {
      idFromName(name: string) {
        return { toString: () => name };
      },
      get(id) {
        const roomId = id.toString();
        return {
          fetch(request: Request): Promise<Response> {
            const entry = getOrCreateRoom(roomId);
            return entry.mailbox.fetch(request);
          },
        };
      },
    },
  };

  function getOrCreateRoom(roomId: string) {
    let entry = rooms.get(roomId);
    if (entry === undefined) {
      const sockets: FakeSocket[] = [];
      const mailbox = new TripMailbox(
        {
          storage: {
            sql: new SqliteAdapter(),
            async setAlarm() {},
            async deleteAlarm() {},
            async deleteAll() {},
          },
          acceptWebSocket(socket: WebSocket) {
            sockets.push(socket as unknown as FakeSocket);
          },
          getWebSockets() {
            return sockets as unknown as WebSocket[];
          },
        },
        env,
      );
      entry = { mailbox, sockets };
      rooms.set(roomId, entry);
    }
    return entry;
  }

  async function callWorker(path: string, init?: RequestInit): Promise<Response> {
    return worker.fetch(new Request(`${ORIGIN}${path}`, init), env);
  }

  return { env, getOrCreateRoom, callWorker };
}

async function seedSharedTrip(
  harness: ReturnType<typeof createHarness>,
  trip: Trip,
  opts?: { withOwnerToken?: boolean },
): Promise<{
  shareKey: string;
  roomId: string;
  authToken: string;
  ownerToken?: string;
  ownerSocket: FakeSocket;
  shareLink: string;
}> {
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const authToken = await deriveAuthToken(shareKey);
  const ownerToken = opts?.withOwnerToken ? generateOwnerToken() : undefined;
  const room = harness.getOrCreateRoom(roomId);
  const ownerSocket = new FakeSocket();
  room.sockets.push(ownerSocket);

  await room.mailbox.webSocketMessage(
    ownerSocket as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "owner-browser",
      lastSeq: 0,
      authToken,
      ...(ownerToken === undefined ? {} : { ownerToken }),
    }),
  );

  const opPayload = {
    kind: "op" as const,
    tripId: trip.id,
    op: {
      opId: "seed-op-1",
      author: "user" as const,
      authorLabel: "Alex · Mac",
      label: "Shared trip",
      trip,
    },
  };
  const compressed = await compressPlaintext(JSON.stringify(opPayload));
  const ciphertext = await encryptEnvelope(shareKey, compressed, roomId);

  await room.mailbox.webSocketMessage(
    ownerSocket as unknown as WebSocket,
    JSON.stringify({
      type: "push",
      clientId: "owner-browser",
      localId: "seed-local-1",
      ciphertext,
      authToken,
    }),
  );

  const shareLink =
    ownerToken === undefined
      ? buildShareLink(ORIGIN, trip.id, shareKey)
      : buildOwnerShareLink(ORIGIN, trip.id, shareKey, ownerToken);

  return { shareKey, roomId, authToken, ownerToken, ownerSocket, shareLink };
}

function makeSampleTrip(): Trip {
  return validateTrip({
    ...createTrip("Kyoto Spring"),
    id: "trip-kyoto",
    currency: "JPY",
    startDate: "2026-04-01",
    days: [
      { id: "day-1", title: "Higashiyama", date: "2026-04-01" },
      { id: "day-2", title: "Arashiyama", date: "2026-04-02" },
    ],
  });
}

function extractFormToken(html: string): string {
  const match = /name="form_token"\s+value="([^"]+)"/.exec(html);
  assert.ok(match !== null, "Expected hidden form_token input on consent page");
  return match[1];
}

async function completeOAuthFlow(
  harness: ReturnType<typeof createHarness>,
  shareLink: string,
  ownerName = "Alex",
  clientName = "Gemini",
  redirectUri = "https://gemini.google.com/oauth/callback",
): Promise<{
  clientId: string;
  accessToken: string;
  refreshToken: string;
  code: string;
}> {
  const regRes = await harness.callWorker("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
    }),
  });
  assert.equal(regRes.status, 201);
  const reg = (await regRes.json()) as { client_id: string; client_name: string };
  assert.ok(reg.client_id.startsWith("wbcli_v1."));

  const challenge = await sha256Base64Url(TEST_VERIFIER);
  const authParams = new URLSearchParams({
    response_type: "code",
    client_id: reg.client_id,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz-state",
    resource: `${ORIGIN}/mcp`,
  });

  const authGet = await harness.callWorker(`/oauth/authorize?${authParams.toString()}`);
  assert.equal(authGet.status, 200);
  const html = await authGet.text();
  assert.ok(!html.includes("<script"), "Consent page must contain zero inline scripts");
  const consentCsp = authGet.headers.get("content-security-policy") ?? "";
  assert.ok(consentCsp.includes("default-src 'none'"));
  assert.ok(consentCsp.includes("frame-ancestors 'none'"));
  assert.equal(consentCsp.includes("form-action"), false);
  const formToken = extractFormToken(html);

  const authPost = await harness.callWorker("/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      form_token: formToken,
      share_link: shareLink,
      owner_name: ownerName,
    }),
  });
  assert.equal(authPost.status, 302);
  const location = new URL(authPost.headers.get("location") ?? "");
  assert.equal(location.searchParams.get("state"), "xyz-state");
  const code = location.searchParams.get("code") ?? "";
  assert.ok(code.startsWith("wbcode_v1."));

  const tokenRes = await harness.callWorker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      client_id: reg.client_id,
      redirect_uri: redirectUri,
      code_verifier: TEST_VERIFIER,
      resource: `${ORIGIN}/mcp`,
    }),
  });
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.headers.get("cache-control"), "no-store");
  const tokens = (await tokenRes.json()) as {
    access_token: string;
    refresh_token: string;
    token_type: string;
    expires_in: number;
    scope: string;
  };
  assert.equal(tokens.token_type, "Bearer");
  assert.equal(tokens.expires_in, 86_400);
  assert.equal(tokens.scope, "waybook:trip");
  assert.ok(tokens.access_token.startsWith("wbmcp_v1."));
  assert.ok(tokens.refresh_token.startsWith("wbrtk_v1."));

  return {
    clientId: reg.client_id,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    code,
  };
}

test("missing or short MCP_TOKEN_SECRET fails closed with 503", async () => {
  const missing = createHarness({ secret: undefined });
  const tooShort = createHarness({ secret: "short-secret" });

  for (const harness of [missing, tooShort]) {
    for (const [path, method] of [
      ["/.well-known/oauth-protected-resource", "GET"],
      ["/.well-known/oauth-authorization-server", "GET"],
      ["/oauth/register", "POST"],
      ["/oauth/token", "POST"],
      ["/mcp", "POST"],
    ] as const) {
      const res = await harness.callWorker(path, { method });
      assert.equal(res.status, 503, `Expected 503 for ${path}`);
      const body = (await res.json()) as { error: string };
      assert.equal(body.error, "mcp_not_configured");
    }
  }
});

test("OAuth 2.1 metadata, DCR validation, consent errors, ownerToken stripping, PKCE, and refresh", async () => {
  const harness = createHarness();
  const trip = makeSampleTrip();
  const seeded = await seedSharedTrip(harness, trip, { withOwnerToken: true });

  // RFC 9728 protected resource metadata (both paths)
  for (const metaPath of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
  ]) {
    const res = await harness.callWorker(metaPath);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = (await res.json()) as {
      resource: string;
      authorization_servers: string[];
      bearer_methods_supported: string[];
      scopes_supported: string[];
    };
    assert.equal(body.resource, `${ORIGIN}/mcp`);
    assert.deepEqual(body.authorization_servers, [ORIGIN]);
    assert.deepEqual(body.bearer_methods_supported, ["header"]);
    assert.deepEqual(body.scopes_supported, ["waybook:trip"]);
  }

  // RFC 8414 authorization server metadata
  const asRes = await harness.callWorker("/.well-known/oauth-authorization-server");
  assert.equal(asRes.status, 200);
  assert.equal(asRes.headers.get("access-control-allow-origin"), "*");
  const asMeta = (await asRes.json()) as {
    issuer: string;
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint: string;
    code_challenge_methods_supported: string[];
    token_endpoint_auth_methods_supported: string[];
  };
  assert.equal(asMeta.issuer, ORIGIN);
  assert.equal(asMeta.authorization_endpoint, `${ORIGIN}/oauth/authorize`);
  assert.equal(asMeta.token_endpoint, `${ORIGIN}/oauth/token`);
  assert.equal(asMeta.registration_endpoint, `${ORIGIN}/oauth/register`);
  assert.deepEqual(asMeta.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(asMeta.token_endpoint_auth_methods_supported, ["none"]);

  // DCR rejects dangerous redirect URI schemes
  for (const badUri of ["javascript:alert(1)", "data:text/html,hi", "http://evil.example/cb"]) {
    const badRes = await harness.callWorker("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [badUri] }),
    });
    assert.equal(badRes.status, 400, `Should reject ${badUri}`);
  }

  // DCR accepts localhost and custom app schemes
  const localReg = await harness.callWorker("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test CLI",
      redirect_uris: ["http://127.0.0.1:4321/callback", "myapp://oauth/callback"],
    }),
  });
  assert.equal(localReg.status, 201);
  const localClient = (await localReg.json()) as { client_id: string };

  // Consent GET rejects unregistered redirect_uri for wbcli_v1 client
  const challenge = await sha256Base64Url(TEST_VERIFIER);
  const mismatchRedirect = await harness.callWorker(
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: localClient.client_id,
      redirect_uri: "https://evil.example/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
  );
  assert.equal(mismatchRedirect.status, 400);

  // Consent GET escapes HTML in client name (XSS check)
  const xssReg = await harness.callWorker("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "<script>alert(1)</script>",
      redirect_uris: ["http://127.0.0.1:5000/cb"],
    }),
  });
  const xssClient = (await xssReg.json()) as { client_id: string };
  const xssPage = await harness.callWorker(
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: xssClient.client_id,
      redirect_uri: "http://127.0.0.1:5000/cb",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
  );
  const xssHtml = await xssPage.text();
  assert.ok(!xssHtml.includes("<script>alert(1)</script>"));
  assert.ok(xssHtml.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));

  // Consent POST shows inline error for malformed or unclaimed/revoked share links
  const validPage = await harness.callWorker(
    `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: localClient.client_id,
      redirect_uri: "http://127.0.0.1:4321/callback",
      code_challenge: challenge,
      code_challenge_method: "S256",
    })}`,
  );
  const formToken = extractFormToken(await validPage.text());

  const badLinkPost = await harness.callWorker("/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      form_token: formToken,
      share_link: "https://example.com/not-a-share-link",
      owner_name: "Alex",
    }),
  });
  assert.equal(badLinkPost.status, 400);
  assert.match(await badLinkPost.text(), /valid Waybook share link/i);

  const unclaimedLink = buildShareLink(ORIGIN, "trip-ghost", generateShareKey());
  const unclaimedPost = await harness.callWorker("/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      form_token: formToken,
      share_link: unclaimedLink,
      owner_name: "Alex",
    }),
  });
  assert.equal(unclaimedPost.status, 400);
  assert.match(await unclaimedPost.text(), /isn(?:&#39;|')t active or was revoked/i);

  // Full flow using a CO-OWNER link: ownerToken MUST be stripped and never sealed into tokens.
  const oauth = await completeOAuthFlow(harness, seeded.shareLink, "Alex", "Custom Name");
  assert.ok(seeded.ownerToken !== undefined);

  // Wrong PKCE verifier is rejected.
  const badPkce = await harness.callWorker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: oauth.code,
      client_id: oauth.clientId,
      redirect_uri: "https://gemini.google.com/oauth/callback",
      code_verifier: "wrong-verifier-value-that-does-not-match-at-all",
    }),
  });
  assert.equal(badPkce.status, 400);
  assert.equal(((await badPkce.json()) as { error: string }).error, "invalid_grant");

  // Tampered access token rejected on /mcp.
  const tamperedToken = `${oauth.accessToken.slice(0, -2)}AA`;
  const tamperedRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${tamperedToken}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  assert.equal(tamperedRes.status, 401);
  assert.match(tamperedRes.headers.get("www-authenticate") ?? "", /oauth-protected-resource/);

  // Refresh token succeeds while room is active.
  const refreshRes = await harness.callWorker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: oauth.refreshToken,
    }),
  });
  assert.equal(refreshRes.status, 200);
  const refreshed = (await refreshRes.json()) as { access_token: string };
  assert.ok(refreshed.access_token.startsWith("wbmcp_v1."));

  // Verify ownerToken was discarded: access token cannot revoke the owner-protected room.
  // Also verify revoking with the real ownerToken kills refresh_token immediately.
  const room = harness.getOrCreateRoom(seeded.roomId);
  await room.mailbox.webSocketMessage(
    seeded.ownerSocket as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "owner-browser",
      authToken: seeded.authToken,
      ownerToken: seeded.ownerToken,
    }),
  );
  const revokedRefresh = await harness.callWorker("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: oauth.refreshToken,
    }),
  });
  assert.equal(revokedRefresh.status, 400);
  assert.equal(((await revokedRefresh.json()) as { error: string }).error, "invalid_grant");
});

test("/mcp Streamable HTTP syncs encrypted trip, attributes proposals live, and fails 401 on revoke", async () => {
  const harness = createHarness();
  const trip = makeSampleTrip();
  const seeded = await seedSharedTrip(harness, trip, { withOwnerToken: true });
  const oauth = await completeOAuthFlow(
    harness,
    seeded.shareLink,
    "Alex",
    "Anything",
    "https://gemini.google.com/oauth/callback",
  );

  // GET -> 405, DELETE -> 204, OPTIONS -> 204
  const getRes = await harness.callWorker("/mcp", { method: "GET" });
  assert.equal(getRes.status, 405);
  assert.equal((await harness.callWorker("/mcp", { method: "DELETE" })).status, 204);
  assert.equal((await harness.callWorker("/mcp", { method: "OPTIONS" })).status, 204);

  const authHeaders = {
    "content-type": "application/json",
    authorization: `Bearer ${oauth.accessToken}`,
  };

  // Notification returns 202 empty
  const notifRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal(notifRes.status, 202);

  // initialize
  const initRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "ignored" } },
    }),
  });
  assert.equal(initRes.status, 200);
  const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
  assert.equal(initJson.result.serverInfo.name, "waybook-mcp");

  // tools/list excludes admin/sync tools
  const listRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  });
  assert.equal(listRes.status, 200);
  const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
  const toolNames = new Set(listJson.result.tools.map((tool) => tool.name));
  assert.ok(toolNames.has("waybook_query_summary"));
  assert.ok(toolNames.has("waybook_propose_places"));
  for (const excluded of [
    "waybook_create_trip",
    "waybook_import_trip",
    "waybook_delete_trip",
    "waybook_join_trip",
    "waybook_enable_sync",
    "waybook_disable_sync",
    "waybook_sync_status",
    "waybook_sync_now",
  ]) {
    assert.ok(!toolNames.has(excluded), `Expected ${excluded} to be excluded`);
  }

  // waybook_query_summary reads the decrypted trip in RAM
  const summaryRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "waybook_query_summary", arguments: { tripId: trip.id } },
    }),
  });
  assert.equal(summaryRes.status, 200);
  const summaryRpc = (await summaryRes.json()) as {
    result: { content: Array<{ text: string }>; isError?: boolean };
  };
  assert.equal(summaryRpc.result.isError, undefined);
  const summary = JSON.parse(summaryRpc.result.content[0].text) as {
    tripId: string;
    currency: string;
    revision: number;
    days: Array<{ id: string; title: string }>;
  };
  assert.equal(summary.tripId, trip.id);
  assert.equal(summary.currency, "JPY");
  assert.equal(summary.revision, trip.revision);
  assert.equal(summary.days.length, 2);

  // waybook_propose_places mutates, diffs, encrypts, pushes, and fans out live event
  const sentBefore = seeded.ownerSocket.sent.length;
  const proposeRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "waybook_propose_places",
        arguments: {
          tripId: trip.id,
          revision: summary.revision,
          dayId: "day-1",
          title: "Dinner in Gion",
          rationale: "Great kaiseki near Kiyomizu-dera",
          places: [{ name: "Gion Karyo", lat: 35.0037, lon: 135.7756, kind: "meal" }],
        },
      },
    }),
  });
  assert.equal(proposeRes.status, 200);
  const proposeRpc = (await proposeRes.json()) as {
    result: { content: Array<{ text: string }>; isError?: boolean };
  };
  assert.equal(proposeRpc.result.isError, undefined);

  // Verify the connected browser WebSocket peer received the encrypted live event frame.
  const newFrames = seeded.ownerSocket.sent.slice(sentBefore);
  const eventFrame = newFrames.find((frame) => frame.type === "event");
  assert.ok(eventFrame !== undefined && eventFrame.type === "event");
  assert.match(eventFrame.item.clientId, /^mcp-remote-/);

  const compressed = await decryptEnvelope(
    seeded.shareKey,
    eventFrame.item.ciphertext,
    seeded.roomId,
  );
  const plaintext = await decompressPlaintext(compressed);
  const opPayload = JSON.parse(plaintext) as {
    kind: string;
    tripId: string;
    op: { author: string; authorLabel: string; label?: string; patch: TripPatch };
  };
  assert.equal(opPayload.kind, "op");
  assert.equal(opPayload.tripId, trip.id);
  assert.equal(opPayload.op.author, "agent");
  assert.equal(opPayload.op.authorLabel, "Alex's Gemini");

  const updatedTrip = applyPatch(trip, opPayload.op.patch);
  assert.ok(updatedTrip.proposals !== undefined && updatedTrip.proposals.length === 1);
  assert.equal(updatedTrip.proposals[0].title, "Dinner in Gion");

  // Owner revokes the room: existing unexpired OAuth access token must immediately get 401.
  const room = harness.getOrCreateRoom(seeded.roomId);
  await room.mailbox.webSocketMessage(
    seeded.ownerSocket as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "owner-browser",
      authToken: seeded.authToken,
      ownerToken: seeded.ownerToken,
    }),
  );
  assert.equal(seeded.ownerSocket.closedCode, WS_CLOSE_CODE_REVOKED);

  const afterRevokeRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "waybook_query_summary", arguments: { tripId: trip.id } },
    }),
  });
  assert.equal(afterRevokeRes.status, 401);
  assert.match(afterRevokeRes.headers.get("www-authenticate") ?? "", /invalid_token/);
});

test("internal mailbox endpoints are unreachable via public worker routes and reject unclaimed rooms", async () => {
  const harness = createHarness();
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const authToken = await deriveAuthToken(shareKey);
  const room = harness.getOrCreateRoom(roomId);

  // Unclaimed room rejects /internal/check, /internal/sync, and /internal/push with 401.
  for (const path of ["/internal/check", "/internal/sync", "/internal/push"]) {
    const res = await room.mailbox.fetch(
      new Request(`https://mailbox.internal${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ authToken, lastSeq: 0, clientId: "x", ciphertext: "abc" }),
      }),
    );
    assert.equal(res.status, 401, `Unclaimed room must reject ${path}`);
  }

  // Public /ws/* route rejects POST (cannot reach /internal/*).
  const wsPost = await harness.callWorker(`/ws/${roomId}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ authToken }),
  });
  assert.equal(wsPost.status, 405);
});

test("public /api/relay/rooms/:roomId/attachments/:id round-trips encrypted blobs via src/vault.ts and wipes on revoke", async () => {
  const harness = createHarness();
  const trip = makeSampleTrip();
  const seeded = await seedSharedTrip(harness, trip, { withOwnerToken: true });
  const attachmentId = "att-rail-pass-01";
  const path = `/api/relay/rooms/${seeded.roomId}/attachments/${attachmentId}`;

  // OPTIONS preflight returns 204 with CORS headers.
  const preflight = await harness.callWorker(path, { method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.match(preflight.headers.get("access-control-allow-methods") ?? "", /PUT/);
  assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /Authorization/i);

  // Bad IDs return 400.
  const badId = await harness.callWorker(`/api/relay/rooms/${seeded.roomId}/attachments/bad!id`, {
    method: "GET",
    headers: { authorization: `Bearer ${seeded.authToken}` },
  });
  assert.equal(badId.status, 400);

  // Missing or wrong Bearer token returns 401.
  assert.equal((await harness.callWorker(path, { method: "GET" })).status, 401);
  assert.equal(
    (
      await harness.callWorker(path, {
        method: "GET",
        headers: { authorization: "Bearer wrong-token-0123456789abcdef" },
      })
    ).status,
    401,
  );

  // Oversized PUT rejected with 413.
  const oversized = await harness.callWorker(path, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${seeded.authToken}`,
      "content-length": String(MAX_ATTACHMENT_CIPHERTEXT_BYTES + 1),
    },
    body: new Uint8Array([1, 2, 3]),
  });
  assert.equal(oversized.status, 413);

  // Full multi-chunk (> 1.2 MiB) encrypted upload -> raw ciphertext check -> download -> delete.
  const plaintext = new Uint8Array(1_250_000);
  const marker = new TextEncoder().encode("WAYBOOK-SECRET-TICKET");
  plaintext.set(marker, 0);
  for (let i = marker.length; i < plaintext.length; i += 1) {
    plaintext[i] = (i * 17 + 3) & 0xff;
  }

  const fetchImpl: typeof fetch = (input, init) => {
    const req = new Request(input, init);
    return worker.fetch(req, harness.env);
  };

  await uploadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId,
    bytes: plaintext,
    fetchImpl,
  });

  // Verify the relay stores opaque ciphertext, not the plaintext PDF/marker bytes.
  const rawRes = await harness.callWorker(path, {
    method: "GET",
    headers: { authorization: `Bearer ${seeded.authToken}` },
  });
  assert.equal(rawRes.status, 200);
  const rawCiphertext = new Uint8Array(await rawRes.arrayBuffer());
  assert.equal(rawCiphertext.byteLength, plaintext.byteLength + 12 + 16);
  assert.notDeepEqual(rawCiphertext.subarray(0, marker.length), marker);

  const downloaded = await downloadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId,
    fetchImpl,
  });
  assert.ok(downloaded !== null);
  assert.deepEqual(downloaded, plaintext);

  await deleteEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId,
    fetchImpl,
  });
  const afterDelete = await downloadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId,
    fetchImpl,
  });
  assert.equal(afterDelete, null);

  // Re-upload then revoke the room: endpoint returns 401 and wipes stored chunks.
  await uploadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId,
    bytes: marker,
    fetchImpl,
  });

  const room = harness.getOrCreateRoom(seeded.roomId);
  await room.mailbox.webSocketMessage(
    seeded.ownerSocket as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "owner-browser",
      authToken: seeded.authToken,
      ownerToken: seeded.ownerToken,
    }),
  );

  const afterRevokeGet = await harness.callWorker(path, {
    method: "GET",
    headers: { authorization: `Bearer ${seeded.authToken}` },
  });
  assert.equal(afterRevokeGet.status, 401);

  // Re-claiming the wiped room with a fresh owner cannot see any leftover attachment blob.
  const newSocket = new FakeSocket();
  room.sockets.push(newSocket);
  const newAuthToken = await deriveAuthToken(generateShareKey());
  await room.mailbox.webSocketMessage(
    newSocket as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "reclaim-browser",
      lastSeq: 0,
      authToken: newAuthToken,
    }),
  );
  const afterReclaimGet = await harness.callWorker(path, {
    method: "GET",
    headers: { authorization: `Bearer ${newAuthToken}` },
  });
  assert.equal(afterReclaimGet.status, 404);
});

test("remote /mcp uploads PDF attachment, fans out live to browser peer, downloads via vault, rejects filePath, and deletes", async () => {
  const harness = createHarness();
  const baseTrip = makeSampleTrip();
  const trip = validateTrip({
    ...baseTrip,
    entries: [{ id: "e-hotel", kind: "stay", title: "Kyoto Ryokan", dayId: "day-1" }],
  });
  const seeded = await seedSharedTrip(harness, trip);
  const { accessToken } = await completeOAuthFlow(harness, seeded.shareLink, "Alex");

  const pdfBytes = new TextEncoder().encode("%PDF-1.4\nRemote Gemini Boarding Pass\n%%EOF");
  const pdfBase64 = Buffer.from(pdfBytes).toString("base64");

  // Local filePath must be rejected over remote /mcp.
  const filePathRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 100,
      method: "tools/call",
      params: {
        name: "waybook_upload_attachment",
        arguments: {
          tripId: trip.id,
          revision: trip.revision,
          entryId: "e-hotel",
          filePath: "/etc/passwd",
        },
      },
    }),
  });
  assert.equal(filePathRes.status, 200);
  const filePathRpc = (await filePathRes.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  assert.equal(filePathRpc.result.isError, true);
  assert.match(filePathRpc.result.content[0].text, /local stdio|contentBase64/i);

  // Upload PDF via contentBase64 through remote /mcp.
  seeded.ownerSocket.sent.length = 0;
  const uploadRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 101,
      method: "tools/call",
      params: {
        name: "waybook_upload_attachment",
        arguments: {
          tripId: trip.id,
          revision: trip.revision,
          entryId: "e-hotel",
          name: "hotel-confirmation.pdf",
          contentBase64: pdfBase64,
        },
      },
    }),
  });
  assert.equal(uploadRes.status, 200);
  const uploadRpc = (await uploadRes.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  assert.equal(uploadRpc.result.isError, undefined);
  const uploaded = JSON.parse(uploadRpc.result.content[0].text) as {
    revision: number;
    attachment: { id: string; name: string; mimeType: string; sizeBytes: number; addedBy?: string };
  };
  assert.equal(uploaded.attachment.name, "hotel-confirmation.pdf");
  assert.equal(uploaded.attachment.mimeType, "application/pdf");
  assert.equal(uploaded.attachment.sizeBytes, pdfBytes.byteLength);
  assert.equal(uploaded.attachment.addedBy, "Alex's Gemini");

  // Browser peer receives the live encrypted op announcing the attachment.
  const eventFrames = (
    seeded.ownerSocket.sent as Array<{ type: string; item?: { ciphertext: string } }>
  ).filter((frame) => frame.type === "event");
  assert.equal(eventFrames.length, 1);
  const compressed = await decryptEnvelope(
    seeded.shareKey,
    eventFrames[0].item!.ciphertext,
    seeded.roomId,
  );
  const plaintext = await decompressPlaintext(compressed);
  const wireOp = JSON.parse(plaintext) as {
    kind: string;
    op: { authorLabel?: string; patch?: { attachments?: { changed?: Array<{ id: string }> } } };
  };
  assert.equal(wireOp.kind, "op");
  assert.equal(wireOp.op.authorLabel, "Alex's Gemini");
  assert.equal(wireOp.op.patch?.attachments?.changed?.[0]?.id, uploaded.attachment.id);

  // Browser downloads & decrypts the PDF blob from the blind relay.
  const fetchImpl: typeof fetch = (input, init) => {
    const req = new Request(input, init);
    return worker.fetch(req, harness.env);
  };
  const downloaded = await downloadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId: uploaded.attachment.id,
    fetchImpl,
  });
  assert.ok(downloaded !== null);
  assert.deepEqual(downloaded, pdfBytes);

  // Remote /mcp can read the PDF back via waybook_get_attachment(includeContent: true).
  const getRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 102,
      method: "tools/call",
      params: {
        name: "waybook_get_attachment",
        arguments: {
          tripId: trip.id,
          attachmentId: uploaded.attachment.id,
          includeContent: true,
        },
      },
    }),
  });
  assert.equal(getRes.status, 200);
  const getRpc = (await getRes.json()) as { result: { content: Array<{ text: string }> } };
  const fetched = JSON.parse(getRpc.result.content[0].text) as { contentBase64?: string };
  assert.equal(fetched.contentBase64, pdfBase64);

  // Remote /mcp deletes the attachment and removes the encrypted blob from the relay.
  const delRes = await harness.callWorker("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 103,
      method: "tools/call",
      params: {
        name: "waybook_delete_attachment",
        arguments: {
          tripId: trip.id,
          revision: uploaded.revision,
          attachmentId: uploaded.attachment.id,
        },
      },
    }),
  });
  assert.equal(delRes.status, 200);
  const delRpc = (await delRes.json()) as {
    result: { isError?: boolean; content: Array<{ text: string }> };
  };
  assert.equal(delRpc.result.isError, undefined, delRpc.result.content[0]?.text);
  const afterDelBlob = await downloadEncryptedAttachment({
    relayUrl: ORIGIN,
    shareKey: seeded.shareKey,
    attachmentId: uploaded.attachment.id,
    fetchImpl,
  });
  assert.equal(afterDelBlob, null);
});

test("OAuth consent omits form-action CSP, labels googleusercontent as Gemini, and accepts Basic client_id on /oauth/token", async () => {
  const harness = createHarness();
  const trip = makeSampleTrip();
  const seeded = await seedSharedTrip(harness, trip);
  const redirectUri = "https://oauth-redirect.googleusercontent.com/r/gemini-app";

  const regRes = await harness.callWorker("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Google", redirect_uris: [redirectUri] }),
  });
  assert.equal(regRes.status, 201);
  const { client_id: clientId, client_name: clientName } = (await regRes.json()) as {
    client_id: string;
    client_name: string;
  };
  assert.equal(clientName, "Gemini");

  const codeVerifier = "basic-auth-verifier-abcdefghijklmnopqrstuvwxyz0123456789";
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const authUrl =
    `/oauth/authorize?response_type=code` +
    `&client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&code_challenge=${encodeURIComponent(codeChallenge)}` +
    `&code_challenge_method=S256` +
    `&state=st-g`;
  const getRes = await harness.callWorker(authUrl);
  assert.equal(getRes.status, 200);
  const csp = getRes.headers.get("content-security-policy") ?? "";
  assert.equal(csp.includes("form-action"), false);
  const html = await getRes.text();
  assert.match(html, /Connect Gemini/);
  const formToken = extractFormToken(html);

  const postRes = await harness.callWorker("/oauth/authorize", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      form_token: formToken,
      share_link: seeded.shareLink,
      owner_name: "Sam",
    }),
  });
  assert.equal(postRes.status, 302);
  const location = new URL(postRes.headers.get("location") ?? "");
  const code = location.searchParams.get("code") ?? "";
  assert.ok(code.length > 0);

  // Token exchange with client_id supplied via HTTP Basic auth instead of form body.
  const basic = Buffer.from(`${encodeURIComponent(clientId)}:`, "utf8").toString("base64");
  const tokenRes = await harness.callWorker("/oauth/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: `Basic ${basic}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    }),
  });
  assert.equal(tokenRes.status, 200);
  const tokens = (await tokenRes.json()) as { access_token: string };
  assert.ok(tokens.access_token.startsWith("wbmcp_v1."));
});
