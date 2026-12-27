// Integration tests for the self-hosted Streamable HTTP MCP server
// (`server/http.ts`) and its CLI wiring in `server/mcp.ts`.

import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { MCP_DEFAULT_PROTOCOL_VERSION, RPC_PARSE_ERROR } from "../src/mcpCore.ts";
import type { Trip } from "../src/types.ts";
import { startMcpHttpServer } from "../server/http.ts";
import { createMcpApi } from "../server/mcp.ts";

const execFileAsync = promisify(execFile);
const MCP_SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../server/mcp.ts",
);

const DAY_ID = "11111111-1111-4111-8111-111111111111";
const ENTRY_ID = "22222222-2222-4222-8222-222222222222";
const PLACE_ID = "33333333-3333-4333-8333-333333333333";

async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "waybook-http-mcp-test-"));
}

async function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

async function postMcp(
  baseUrl: string,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
    body: JSON.stringify(payload),
  });
}

function parseToolJson<T>(responseJson: {
  result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
}): T {
  assert.ok(responseJson.result, "expected JSON-RPC result");
  assert.notEqual(
    responseJson.result.isError,
    true,
    `tool error: ${responseJson.result.content[0]?.text}`,
  );
  return JSON.parse(responseJson.result.content[0].text) as T;
}

test("serves health, OAuth metadata, OPTIONS CORS, GET 405, and DELETE 204", async () => {
  const dataDir = await makeTempDir();
  const handle = await startMcpHttpServer({
    api: createMcpApi(dataDir),
    host: "127.0.0.1",
    port: 0,
    baseUrl: "https://waybook-mcp.tail1234.ts.net/",
  });

  try {
    const healthRes = await fetch(`${handle.url}/health`);
    assert.equal(healthRes.status, 200);
    assert.deepEqual(await healthRes.json(), {
      ok: true,
      mode: "waybook-mcp-http",
      transport: "streamable-http",
      protocol: MCP_DEFAULT_PROTOCOL_VERSION,
      authRequired: false,
    });

    for (const metaPath of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const metaRes = await fetch(`${handle.url}${metaPath}`);
      assert.equal(metaRes.status, 200);
      assert.deepEqual(await metaRes.json(), {
        resource: "https://waybook-mcp.tail1234.ts.net/mcp",
        bearer_methods_supported: ["header"],
      });
    }

    const getRes = await fetch(`${handle.url}/mcp`);
    assert.equal(getRes.status, 405);
    assert.equal(getRes.headers.get("allow"), "POST, DELETE, OPTIONS");

    const optionsRes = await fetch(`${handle.url}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost:5173" },
    });
    assert.equal(optionsRes.status, 204);
    assert.equal(optionsRes.headers.get("access-control-allow-origin"), "http://localhost:5173");
    assert.equal(optionsRes.headers.get("vary"), "Origin");
    assert.equal(
      optionsRes.headers.get("access-control-allow-methods"),
      "GET, POST, DELETE, OPTIONS",
    );
    assert.equal(
      optionsRes.headers.get("access-control-allow-headers"),
      "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
    );
    assert.equal(
      optionsRes.headers.get("access-control-expose-headers"),
      "Mcp-Session-Id, WWW-Authenticate",
    );

    const deleteRes = await fetch(`${handle.url}/mcp/`, { method: "DELETE" });
    assert.equal(deleteRes.status, 204);

    const unknownRes = await fetch(`${handle.url}/does-not-exist`);
    assert.equal(unknownRes.status, 404);
  } finally {
    await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("runs full Streamable HTTP MCP session with attribution and JSON-RPC batching", async () => {
  const dataDir = await makeTempDir();
  const handle = await startMcpHttpServer({
    api: createMcpApi(dataDir, { ownerName: "Sam" }),
    host: "127.0.0.1",
    port: 0,
  });

  try {
    const initRes = await postMcp(handle.url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
        clientInfo: { name: "Gemini", version: "1.0.0" },
      },
    });
    assert.equal(initRes.status, 200);
    assert.equal(initRes.headers.get("mcp-protocol-version"), MCP_DEFAULT_PROTOCOL_VERSION);
    assert.equal(initRes.headers.get("cache-control"), "no-store");
    const initJson = (await initRes.json()) as {
      result: { protocolVersion: string; serverInfo: { name: string } };
    };
    assert.equal(initJson.result.protocolVersion, MCP_DEFAULT_PROTOCOL_VERSION);
    assert.equal(initJson.result.serverInfo.name, "waybook-mcp");

    const notifyRes = await postMcp(handle.url, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    assert.equal(notifyRes.status, 202);
    assert.equal(await notifyRes.text(), "");

    const listRes = await postMcp(handle.url, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      result: { tools: Array<{ name: string }> };
    };
    const toolNames = listJson.result.tools.map((tool) => tool.name);
    assert.ok(toolNames.includes("waybook_create_trip"));
    assert.ok(toolNames.includes("waybook_apply_batch"));
    assert.ok(toolNames.includes("waybook_query_summary"));

    const createRes = await postMcp(handle.url, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "waybook_create_trip",
        arguments: { title: "HTTP MCP Tokyo", currency: "JPY", window: "May" },
      },
    });
    assert.equal(createRes.status, 200);
    const created = parseToolJson<{ trip: Trip; authorLabel: string }>(await createRes.json());
    assert.equal(created.authorLabel, "Sam's Gemini");
    assert.equal(created.trip.revision, 1);

    const batchApplyAndSummaryRes = await postMcp(handle.url, [
      {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "waybook_apply_batch",
          arguments: {
            tripId: created.trip.id,
            revision: 1,
            actions: [
              { op: "place.add", place: { id: PLACE_ID, name: "Shinjuku" } },
              { op: "day.add", day: { id: DAY_ID, title: "Day 1", date: "2026-05-01" } },
              {
                op: "entry.add",
                entry: {
                  id: ENTRY_ID,
                  kind: "visit",
                  title: "Shinjuku Gyoen",
                  dayId: DAY_ID,
                  placeId: PLACE_ID,
                  costMinor: 500,
                },
              },
            ],
          },
        },
      },
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "waybook_query_summary",
          arguments: { tripId: created.trip.id },
        },
      },
    ]);
    assert.equal(batchApplyAndSummaryRes.status, 200);
    assert.equal(
      batchApplyAndSummaryRes.headers.get("mcp-protocol-version"),
      MCP_DEFAULT_PROTOCOL_VERSION,
    );
    const batchJson = (await batchApplyAndSummaryRes.json()) as Array<{
      id: number;
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    }>;
    assert.equal(batchJson.length, 2);
    assert.equal(batchJson[0].id, 4);
    assert.equal(batchJson[1].id, 5);

    const applied = parseToolJson<{ revision: number; authorLabel: string }>(batchJson[0]);
    assert.equal(applied.revision, 2);
    assert.equal(applied.authorLabel, "Sam's Gemini");

    const summary = parseToolJson<{
      revision: number;
      currency: string;
      days: Array<{ title: string }>;
    }>(batchJson[1]);
    assert.equal(summary.revision, 2);
    assert.equal(summary.currency, "JPY");
    assert.equal(summary.days.length, 1);
    assert.equal(summary.days[0].title, "Day 1");
  } finally {
    await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("enforces Bearer token auth with WWW-Authenticate and allows cross-origin CORS", async () => {
  const dataDir = await makeTempDir();
  const secret = "wbk-super-secret-token-value-12345";
  const handle = await startMcpHttpServer({
    api: createMcpApi(dataDir),
    host: "127.0.0.1",
    port: 0,
    token: secret,
  });

  try {
    const healthRes = await fetch(`${handle.url}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(((await healthRes.json()) as { authRequired: boolean }).authRequired, true);

    const missingRes = await postMcp(handle.url, { jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal(missingRes.status, 401);
    assert.equal(
      missingRes.headers.get("www-authenticate"),
      'Bearer realm="waybook-mcp", error="invalid_token"',
    );

    const shortWrongRes = await postMcp(
      handle.url,
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { Authorization: "Bearer nope" },
    );
    assert.equal(shortWrongRes.status, 401);
    assert.equal(
      shortWrongRes.headers.get("www-authenticate"),
      'Bearer realm="waybook-mcp", error="invalid_token"',
    );

    const sameLengthWrong = `${secret.slice(0, -1)}9`;
    const wrongRes = await postMcp(
      handle.url,
      { jsonrpc: "2.0", id: 3, method: "ping" },
      { Authorization: `Bearer ${sameLengthWrong}` },
    );
    assert.equal(wrongRes.status, 401);

    const unauthorizedDelete = await fetch(`${handle.url}/mcp`, { method: "DELETE" });
    assert.equal(unauthorizedDelete.status, 401);

    const optionsNoOrigin = await fetch(`${handle.url}/mcp`, { method: "OPTIONS" });
    assert.equal(optionsNoOrigin.status, 204);
    assert.equal(optionsNoOrigin.headers.get("access-control-allow-origin"), "*");

    const optionsWithOrigin = await fetch(`${handle.url}/mcp`, {
      method: "OPTIONS",
      headers: { Origin: "https://client.example" },
    });
    assert.equal(optionsWithOrigin.status, 204);
    assert.equal(
      optionsWithOrigin.headers.get("access-control-allow-origin"),
      "https://client.example",
    );

    const okRes = await postMcp(
      handle.url,
      { jsonrpc: "2.0", id: 4, method: "ping" },
      { Authorization: `Bearer ${secret}` },
    );
    assert.equal(okRes.status, 200);
    assert.deepEqual(await okRes.json(), { jsonrpc: "2.0", id: 4, result: {} });

    const authorizedDelete = await fetch(`${handle.url}/mcp`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${secret}` },
    });
    assert.equal(authorizedDelete.status, 204);
  } finally {
    await handle.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("enforces non-loopback, origin, host, JSON parse, and payload size safety guards", async () => {
  const dataDir = await makeTempDir();
  try {
    await assert.rejects(
      () =>
        startMcpHttpServer({
          api: createMcpApi(dataDir),
          host: "0.0.0.0",
          port: 0,
        }),
      /Refusing to start unauthenticated/,
    );

    await assert.rejects(
      () =>
        startMcpHttpServer({
          api: createMcpApi(dataDir),
          host: "127.0.0.1",
          port: 0,
          allowUnauthenticatedLoopback: false,
        }),
      /Refusing to start unauthenticated/,
    );

    const handle = await startMcpHttpServer({
      api: createMcpApi(dataDir),
      host: "127.0.0.1",
      port: 0,
      maxBodyBytes: 128,
    });

    try {
      const evilOriginPost = await postMcp(
        handle.url,
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { Origin: "https://evil.example" },
      );
      assert.equal(evilOriginPost.status, 403);

      const evilOriginOptions = await fetch(`${handle.url}/mcp`, {
        method: "OPTIONS",
        headers: { Origin: "https://evil.example" },
      });
      assert.equal(evilOriginOptions.status, 403);

      const evilHost = await rawHttpRequest({
        port: handle.port,
        method: "POST",
        path: "/mcp",
        headers: {
          Host: "evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      });
      assert.equal(evilHost.statusCode, 403);

      const invalidJsonRes = await fetch(`${handle.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not valid json",
      });
      assert.equal(invalidJsonRes.status, 400);
      const parseErr = (await invalidJsonRes.json()) as {
        error: { code: number; message: string };
      };
      assert.equal(parseErr.error.code, RPC_PARSE_ERROR);

      const oversizedRes = await fetch(`${handle.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "ping",
          params: { padding: "x".repeat(256) },
        }),
      });
      assert.equal(oversizedRes.status, 413);
    } finally {
      await handle.close();
    }
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("closes api.sync on shutdown unless opted out", async () => {
  const dataDir = await makeTempDir();
  try {
    let defaultClosed = 0;
    const apiDefault = createMcpApi(dataDir);
    const defaultSync = apiDefault.sync as unknown as { close: () => void };
    const originalDefaultClose = defaultSync.close.bind(defaultSync);
    defaultSync.close = () => {
      defaultClosed += 1;
      originalDefaultClose();
    };
    const handleDefault = await startMcpHttpServer({
      api: apiDefault,
      host: "127.0.0.1",
      port: 0,
    });
    await handleDefault.close();
    assert.equal(defaultClosed, 1);

    let optedOutClosed = 0;
    const apiOptOut = createMcpApi(dataDir);
    const optOutSync = apiOptOut.sync as unknown as { close: () => void };
    const originalOptOutClose = optOutSync.close.bind(optOutSync);
    optOutSync.close = () => {
      optedOutClosed += 1;
      originalOptOutClose();
    };
    const handleOptOut = await startMcpHttpServer({
      api: apiOptOut,
      host: "127.0.0.1",
      port: 0,
      closeSyncOnShutdown: false,
    });
    await handleOptOut.close();
    assert.equal(optedOutClosed, 0);
    originalOptOutClose();
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("CLI --help documents --http flags, rejects invalid ports, and runs --http without logging token", async () => {
  const helpResult = await execFileAsync(process.execPath, [MCP_SCRIPT_PATH, "--help"]);
  assert.match(helpResult.stdout, /--http/);
  assert.match(helpResult.stdout, /--host/);
  assert.match(helpResult.stdout, /--port/);
  assert.match(helpResult.stdout, /--token/);
  assert.match(helpResult.stdout, /--base-url/);
  assert.match(helpResult.stdout, /WAYBOOK_HTTP_HOST/);
  assert.match(helpResult.stdout, /WAYBOOK_HTTP_PORT/);
  assert.match(helpResult.stdout, /WAYBOOK_HTTP_TOKEN/);
  assert.match(helpResult.stdout, /WAYBOOK_HTTP_BASE_URL/);

  await assert.rejects(() =>
    execFileAsync(process.execPath, [MCP_SCRIPT_PATH, "--http", "--port", "70000"]),
  );
  await assert.rejects(() =>
    execFileAsync(process.execPath, [MCP_SCRIPT_PATH, "--http", "--port", "abc"]),
  );

  const dataDir = await makeTempDir();
  const secretToken = "cli-secret-token-do-not-log-9999";
  const child = spawn(
    process.execPath,
    [MCP_SCRIPT_PATH, "--http", "--host", "127.0.0.1", "--port", "0", "--token", secretToken],
    {
      env: { ...process.env, WAYBOOK_DATA_DIR: dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  try {
    let stderr = "";
    const url = await new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error(`Timed out waiting for HTTP startup. stderr=${stderr}`));
      }, 5000);
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
        const match = /http:\/\/127\.0\.0\.1:(\d+)\/mcp/.exec(stderr);
        if (match) {
          clearTimeout(timeout);
          resolve(`http://127.0.0.1:${match[1]}`);
        }
      });
      child.once("exit", (code) => {
        clearTimeout(timeout);
        reject(new Error(`Server exited early with code ${String(code)}. stderr=${stderr}`));
      });
    });

    assert.equal(stderr.includes(secretToken), false, "startup log leaked bearer token");

    const healthRes = await fetch(`${url}/health`);
    assert.equal(healthRes.status, 200);
    assert.equal(((await healthRes.json()) as { authRequired: boolean }).authRequired, true);

    const unauthRes = await postMcp(url, { jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal(unauthRes.status, 401);

    const authRes = await postMcp(
      url,
      { jsonrpc: "2.0", id: 2, method: "ping" },
      { Authorization: `Bearer ${secretToken}` },
    );
    assert.equal(authRes.status, 200);

    const exited = new Promise<number | null>((resolve) => {
      child.once("exit", (code) => resolve(code));
    });
    child.kill("SIGTERM");
    assert.equal(await exited, 0);
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
    await rm(dataDir, { recursive: true, force: true });
  }
});
