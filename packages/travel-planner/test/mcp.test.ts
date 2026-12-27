// Integration tests for the local Waybook file store, MCP server and HTTP
// bridge. Each test works in a fresh temp directory and uses the real model,
// agent and change-description code.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createAgent } from "../src/agent.ts";
import { convertMinor } from "../src/fx.ts";
import { createTrip } from "../src/model.ts";
import type { Batch, Trip } from "../src/types.ts";
import { createBridgeServer } from "../server/bridge.ts";
import { FileStore } from "../server/fileStore.ts";
import { createMcpApi, handleMcpRequest } from "../server/mcp.ts";

const DAY_ID = "11111111-1111-4111-8111-111111111111";
const DAY_TWO_ID = "44444444-4444-4444-8444-444444444444";
const DAY_THREE_ID = "55555555-5555-4555-8555-555555555555";
const ENTRY_ID = "22222222-2222-4222-8222-222222222222";
const ENTRY_TWO_ID = "66666666-6666-4666-8666-666666666666";
const ENTRY_THREE_ID = "77777777-7777-4777-8777-777777777777";
const PLACE_ID = "33333333-3333-4333-8333-333333333333";
const PLACE_TWO_ID = "88888888-8888-4888-8888-888888888888";
const PLACE_THREE_ID = "99999999-9999-4999-8999-999999999999";
const SSE_TIMEOUT_MS = 4000;

const NEW_TOOL_NAMES = [
  "waybook_get_gaps",
  "waybook_check_draft_clashes",
  "waybook_preview_detour",
  "waybook_preview_route_branch",
  "waybook_apply_route_branch",
  "waybook_get_history",
  "waybook_checkpoint",
  "waybook_fork_branch",
  "waybook_checkout",
  "waybook_compare_branches",
  "waybook_undo_last_agent",
];

interface ToolCallOutcome {
  isError: boolean;
  text: string;
  data: unknown;
}

// Creates a clean temporary data directory for one test.
async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "waybook-server-test-"));
}

// Calls one MCP tool and parses its JSON text payload when successful.
async function callTool(
  api: ReturnType<typeof createMcpApi>,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallOutcome> {
  const response = await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id: 99,
      method: "tools/call",
      params: { name, arguments: args },
    },
    api,
  );
  assert.ok(response);
  assert.ok(response.result);
  const result = response.result as {
    isError?: boolean;
    content: Array<{ type: string; text: string }>;
  };
  const text = result.content[0].text;
  if (result.isError) {
    return { isError: true, text, data: null };
  }
  return { isError: false, text, data: JSON.parse(text) };
}

// Asserts a tool call succeeded and narrows its parsed payload type.
function toolData<T>(outcome: ToolCallOutcome, toolName: string): T {
  assert.equal(outcome.isError, false, `${toolName} failed: ${outcome.text}`);
  return outcome.data as T;
}

// FileStore enforces CAS, persists undo history across reloads, notifies
// subscribers and rejects path-traversal IDs before touching the filesystem.
test("fileStore enforces CAS, persists undo history and rejects unsafe IDs", async () => {
  const dataDir = await makeTempDir();
  try {
    const store = new FileStore(dataDir);
    const trip = createTrip("CAS trip");
    await store.put(trip, null);

    const storedPath = path.join(dataDir, "trips", `${trip.id}.json`);
    const storedRaw = JSON.parse(await readFile(storedPath, "utf8")) as Trip;
    assert.equal(storedRaw.id, trip.id);
    assert.equal(storedRaw.revision, 1);

    await assert.rejects(() => store.put(trip, null), /Trip already exists/);

    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    const updated: Trip = { ...trip, revision: 2, title: "CAS trip updated" };
    await store.put(updated, 1);
    assert.ok(notifications > 0);
    unsubscribe();

    const stale: Trip = { ...trip, revision: 3, title: "Stale write" };
    await assert.rejects(() => store.put(stale, 1), /Stale revision/);
    assert.equal((await store.get(trip.id)).revision, 2);

    await assert.rejects(() => store.get("../outside"), /Invalid trip ID/);
    await assert.rejects(() => store.get("a/b"), /Invalid trip ID/);
    await assert.rejects(() => store.put({ ...trip, id: "../evil" }, null), /Invalid trip ID/);
    await assert.rejects(() => store.remove("../evil", 1), /Invalid trip ID/);
    await assert.rejects(() => store.getHistory("../evil"), /Invalid trip ID/);
    await assert.rejects(
      () => store.putHistory("../evil", { head: 0, stack: [] }),
      /Invalid trip ID/,
    );

    const agent = createAgent(store);
    const fresh = await agent.create("Undo trip");
    const batch: Batch = {
      tripId: fresh.id,
      revision: fresh.revision,
      actions: [
        {
          op: "day.add",
          day: { id: DAY_ID, title: "Day 1", date: "2026-04-01" },
        },
        {
          op: "entry.add",
          entry: {
            id: ENTRY_ID,
            kind: "visit",
            title: "Market",
            dayId: DAY_ID,
          },
        },
      ],
    };
    const applied = await agent.apply(batch);
    assert.equal(applied.revision, 2);
    assert.equal(applied.days.length, 1);

    const reloadedStore = new FileStore(dataDir);
    const reloadedAgent = createAgent(reloadedStore);
    const restored = await reloadedAgent.undo(fresh.id, 2);
    assert.equal(restored.revision, 3);
    assert.equal(restored.days.length, 0);
    assert.equal(restored.entries.length, 0);
    assert.deepEqual(await reloadedStore.get(fresh.id), restored);
    assert.equal((await reloadedStore.getHistory(fresh.id))?.head, 3);

    await assert.rejects(() => reloadedStore.remove(fresh.id, 1), /Stale revision/);
    await reloadedStore.remove(fresh.id, 3);
    await assert.rejects(() => reloadedStore.get(fresh.id), /Missing trip/);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// MCP JSON-RPC handles initialize, tools/list and a full local workflow:
// create, preview without writing, apply, stale rejection, resolve, summary,
// undo and backup export/import.
test("MCP server supports initialize, tools/list and full trip workflow", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);

    const initialize = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      },
      api,
    );
    assert.ok(initialize?.result);
    const initialized = initialize.result as {
      protocolVersion: string;
      capabilities: { tools: object };
      serverInfo: { name: string };
    };
    assert.equal(initialized.protocolVersion, "2025-06-18");
    assert.deepEqual(initialized.capabilities.tools, {});
    assert.equal(initialized.serverInfo.name, "waybook-mcp");

    const notification = await handleMcpRequest(
      { jsonrpc: "2.0", method: "notifications/initialized" },
      api,
    );
    assert.equal(notification, null);

    const ping = await handleMcpRequest({ jsonrpc: "2.0", id: 2, method: "ping" }, api);
    assert.deepEqual(ping?.result, {});

    const listed = await handleMcpRequest({ jsonrpc: "2.0", id: 3, method: "tools/list" }, api);
    assert.ok(listed, "expected tools/list response");
    const tools = (listed.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((tool) => tool.name);
    for (const expected of [
      "waybook_describe",
      "waybook_list_trips",
      "waybook_get_trip",
      "waybook_create_trip",
      "waybook_resolve",
      "waybook_query_summary",
      "waybook_preview_batch",
      "waybook_apply_batch",
      "waybook_undo",
      "waybook_export_trip",
      "waybook_import_trip",
    ]) {
      assert.ok(names.includes(expected), `missing tool ${expected}`);
    }

    const created = await callTool(api, "waybook_create_trip", {
      title: "Kyoto in spring",
      currency: "JPY",
      window: "April",
    });
    assert.equal(created.isError, false);
    const createdTrip = (created.data as { trip: Trip }).trip;
    assert.equal(createdTrip.revision, 1);
    assert.equal(createdTrip.currency, "JPY");
    assert.equal(createdTrip.window, "April");

    const trips = await callTool(api, "waybook_list_trips", {});
    const tripSummaries = (trips.data as { trips: Array<{ id: string }> }).trips;
    assert.equal(tripSummaries.length, 1);
    assert.equal(tripSummaries[0].id, createdTrip.id);

    const fetched = await callTool(api, "waybook_get_trip", {
      tripId: createdTrip.id,
    });
    assert.deepEqual((fetched.data as { trip: Trip }).trip, createdTrip);

    const batch: Batch = {
      tripId: createdTrip.id,
      revision: createdTrip.revision,
      actions: [
        {
          op: "place.add",
          place: { id: PLACE_ID, name: "Kyoto Station" },
        },
        {
          op: "day.add",
          day: { id: DAY_ID, title: "Day 1", date: "2026-04-01" },
        },
        {
          op: "entry.add",
          entry: {
            id: ENTRY_ID,
            kind: "visit",
            title: "Kyoto if it rains",
            dayId: DAY_ID,
            placeId: PLACE_ID,
            booked: true,
            costMinor: 1000,
            costCurrency: "USD",
            fxRateFixed: 150,
          },
        },
      ],
    };

    const preview = await callTool(api, "waybook_preview_batch", { ...batch });
    assert.equal(preview.isError, false);
    const previewData = preview.data as {
      baseRevision: number;
      nextRevision: number;
      summary: string[];
    };
    assert.equal(previewData.baseRevision, 1);
    assert.equal(previewData.nextRevision, 2);
    assert.ok(previewData.summary.some((line) => line.includes("Kyoto")));

    const stillOriginal = await callTool(api, "waybook_get_trip", {
      tripId: createdTrip.id,
    });
    assert.equal((stillOriginal.data as { trip: Trip }).trip.revision, 1);

    const applied = await callTool(api, "waybook_apply_batch", {
      ...batch,
      includeTrip: true,
    });
    assert.equal(applied.isError, false);
    const appliedData = applied.data as {
      revision: number;
      previousRevision: number;
      summary: string[];
      trip: Trip;
    };
    assert.equal(appliedData.previousRevision, 1);
    assert.equal(appliedData.revision, 2);
    assert.equal(appliedData.trip.days.length, 1);
    assert.equal(appliedData.trip.entries.length, 1);

    const stale = await callTool(api, "waybook_apply_batch", { ...batch });
    assert.equal(stale.isError, true);
    assert.match(stale.text, /Stale revision/i);
    assert.match(stale.text, /waybook_query_summary/);

    const invalid = await callTool(api, "waybook_apply_batch", {
      tripId: createdTrip.id,
      revision: 2,
      actions: [{ op: "entry.edit", id: "missing-entry", fields: { title: "Nope" } }],
    });
    assert.equal(invalid.isError, true);
    assert.match(invalid.text, /Unknown entry/);

    const resolved = await callTool(api, "waybook_resolve", {
      tripId: createdTrip.id,
      query: "kyto",
    });
    const resolvedData = resolved.data as {
      days: unknown[];
      places: unknown[];
      entries: Array<{ id: string }>;
    };
    assert.equal(resolvedData.places.length, 1);
    assert.equal(resolvedData.entries[0].id, ENTRY_ID);
    assert.equal(resolvedData.days.length, 0);

    const summary = await callTool(api, "waybook_query_summary", {
      tripId: createdTrip.id,
      displayCurrency: "USD",
      fxRates: { JPY: 0.0067 },
    });
    assert.equal(summary.isError, false);
    const summaryData = summary.data as {
      currency: string;
      budget: { bookedMinor: number };
      days: Array<{ bookedMinor: number }>;
      warnings: string[];
      fx: { displayCurrency: string; budget: { bookedMinor: number } };
    };
    assert.equal(summaryData.currency, "JPY");
    // 1000 USD minor units at a fixed 150 JPY/USD rate resolves to 1500 JPY.
    assert.equal(summaryData.budget.bookedMinor, 1500);
    assert.equal(summaryData.days[0].bookedMinor, 1500);
    assert.equal(summaryData.fx.displayCurrency, "USD");
    assert.equal(summaryData.fx.budget.bookedMinor, convertMinor(1500, "JPY", "USD", 0.0067));

    const secondPreview = await callTool(api, "waybook_preview_batch", {
      tripId: createdTrip.id,
      revision: 2,
      actions: [{ op: "trip.edit", fields: { title: "Kyoto in autumn" } }],
    });
    assert.equal(secondPreview.isError, false);
    assert.ok(
      (secondPreview.data as { summary: string[] }).summary.some((line) =>
        line.includes("Rename trip"),
      ),
    );

    const undone = await callTool(api, "waybook_undo", {
      tripId: createdTrip.id,
      revision: 2,
      includeTrip: true,
    });
    assert.equal(undone.isError, false);
    const undoneData = undone.data as { revision: number; trip: Trip };
    assert.equal(undoneData.revision, 3);
    assert.equal(undoneData.trip.days.length, 0);
    assert.equal(undoneData.trip.entries.length, 0);
    assert.equal(undoneData.trip.title, "Kyoto in spring");

    const exported = await callTool(api, "waybook_export_trip", {
      tripId: createdTrip.id,
    });
    assert.equal(exported.isError, false);
    const json = (exported.data as { json: string }).json;
    assert.equal(typeof json, "string");

    const imported = await callTool(api, "waybook_import_trip", { json });
    assert.equal(imported.isError, false);
    const importedTrip = (imported.data as { trip: Trip }).trip;
    assert.notEqual(importedTrip.id, createdTrip.id);
    assert.equal(importedTrip.title, "Kyoto in spring");
    assert.equal(importedTrip.revision, 1);

    const finalList = await callTool(api, "waybook_list_trips", {});
    assert.equal((finalList.data as { count: number }).count, 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// HTTP bridge enforces localhost Origin rules, serves health/trip CRUD with
// CAS, applies and undoes batches, and pushes trip-changed SSE frames when the
// MCP server writes a trip file.
test("HTTP bridge serves health, CRUD, apply, undo and SSE updates", async () => {
  const dataDir = await makeTempDir();
  const server = createBridgeServer(dataDir, 0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const healthResponse = await fetch(`${base}/api/health`);
    assert.equal(healthResponse.status, 200);
    const health = (await healthResponse.json()) as {
      ok: boolean;
      dataDir: string;
      tripCount: number;
    };
    assert.equal(health.ok, true);
    assert.equal(health.dataDir, dataDir);
    assert.equal(health.tripCount, 0);

    const forbidden = await fetch(`${base}/api/trips`, {
      headers: { Origin: "http://evil.example" },
    });
    assert.equal(forbidden.status, 403);

    const trip = createTrip("Bridge trip");
    const createResponse = await fetch(`${base}/api/trips`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip, expectedRevision: null }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json()) as {
      ok: boolean;
      trip: Trip;
    };
    assert.equal(created.trip.id, trip.id);

    const duplicateResponse = await fetch(`${base}/api/trips`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip, expectedRevision: null }),
    });
    assert.equal(duplicateResponse.status, 409);

    const listResponse = await fetch(`${base}/api/trips`);
    assert.equal(listResponse.status, 200);
    const listed = (await listResponse.json()) as {
      trips: Array<{ id: string }>;
    };
    assert.equal(listed.trips.length, 1);
    assert.equal(listed.trips[0].id, trip.id);

    const getResponse = await fetch(`${base}/api/trips/${trip.id}`);
    assert.equal(getResponse.status, 200);
    const fetched = (await getResponse.json()) as { trip: Trip };
    assert.deepEqual(fetched.trip, trip);

    const updated: Trip = {
      ...trip,
      revision: 2,
      title: "Bridge trip updated",
    };
    const putResponse = await fetch(`${base}/api/trips/${trip.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip: updated, expectedRevision: 1 }),
    });
    assert.equal(putResponse.status, 200);
    assert.equal(((await putResponse.json()) as { trip: Trip }).trip.title, "Bridge trip updated");

    const stalePut = await fetch(`${base}/api/trips/${trip.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trip: updated, expectedRevision: 1 }),
    });
    assert.equal(stalePut.status, 409);

    const applyResponse = await fetch(`${base}/api/trips/${trip.id}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tripId: trip.id,
        revision: 2,
        actions: [{ op: "day.add", day: { id: DAY_ID, title: "Bridge Day" } }],
      }),
    });
    assert.equal(applyResponse.status, 200);
    const applied = (await applyResponse.json()) as {
      trip: Trip;
      summary: string[];
    };
    assert.equal(applied.trip.revision, 3);
    assert.equal(applied.trip.days.length, 1);
    assert.ok(applied.summary.length > 0);

    const undoResponse = await fetch(`${base}/api/trips/${trip.id}/undo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ revision: 3 }),
    });
    assert.equal(undoResponse.status, 200);
    const undone = (await undoResponse.json()) as { trip: Trip };
    assert.equal(undone.trip.revision, 4);
    assert.equal(undone.trip.days.length, 0);

    const abort = new AbortController();
    const sseResponse = await fetch(`${base}/api/events`, {
      signal: abort.signal,
    });
    assert.equal(sseResponse.status, 200);
    assert.match(sseResponse.headers.get("content-type") ?? "", /text\/event-stream/);
    assert.ok(sseResponse.body);
    const reader = sseResponse.body.getReader();
    const decoder = new TextDecoder();
    let sseText = "";
    const initial = await reader.read();
    sseText += decoder.decode(initial.value ?? new Uint8Array(), {
      stream: !initial.done,
    });

    const mcpApi = createMcpApi(dataDir);
    const mcpApply = await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "waybook_apply_batch",
          arguments: {
            tripId: trip.id,
            revision: 4,
            actions: [{ op: "trip.edit", fields: { title: "From MCP" } }],
          },
        },
      },
      mcpApi,
    );
    assert.ok(mcpApply?.result);
    const mcpResult = mcpApply.result as { isError?: boolean };
    assert.notEqual(mcpResult.isError, true);

    const eventTimeout = setTimeout(() => {
      abort.abort();
    }, SSE_TIMEOUT_MS);
    try {
      while (!sseText.includes("event: trip-changed")) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        sseText += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      clearTimeout(eventTimeout);
    }
    assert.match(sseText, /event: trip-changed/);
    assert.match(sseText, new RegExp(`${trip.id}\\.json`));

    await reader.cancel().catch(() => undefined);
    abort.abort();

    const deleteResponse = await fetch(`${base}/api/trips/${trip.id}?revision=5`, {
      method: "DELETE",
    });
    assert.equal(deleteResponse.status, 200);
    const missingResponse = await fetch(`${base}/api/trips/${trip.id}`);
    assert.equal(missingResponse.status, 404);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dataDir, { recursive: true, force: true });
  }
});

// New parity tools are advertised, apply_batch records attribution labels, and
// history/checkpoint/fork/compare/checkout preserve every branch non-destructively.
test("MCP attribution, history, checkpoint, fork, compare and checkout", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);

    const listed = await handleMcpRequest({ jsonrpc: "2.0", id: 10, method: "tools/list" }, api);
    assert.ok(listed, "expected tools/list response");
    const tools = (listed.result as { tools: Array<{ name: string }> }).tools;
    const names = tools.map((tool) => tool.name);
    for (const expected of NEW_TOOL_NAMES) {
      assert.ok(names.includes(expected), `missing tool ${expected}`);
    }

    const created = toolData<{
      trip: Trip;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
    }>(
      await callTool(api, "waybook_create_trip", {
        title: "Attribution trip",
        currency: "USD",
        agentName: "trip-agent",
      }),
      "waybook_create_trip",
    );
    assert.equal(created.author, "agent");
    assert.equal(created.authorLabel, "trip-agent");
    assert.equal(created.branch, "main");
    assert.equal(typeof created.nodeId, "string");

    const firstBatch: Batch = {
      tripId: created.trip.id,
      revision: created.trip.revision,
      actions: [
        {
          op: "place.add",
          place: {
            id: PLACE_ID,
            name: "Paris",
            lat: 48.8566,
            lon: 2.3522,
          },
        },
        {
          op: "day.add",
          day: { id: DAY_ID, title: "Day 1 · Paris", date: "2026-04-01" },
        },
        {
          op: "entry.add",
          entry: {
            id: ENTRY_ID,
            kind: "visit",
            title: "Louvre",
            dayId: DAY_ID,
            placeId: PLACE_ID,
          },
        },
      ],
    };
    const applied = toolData<{
      revision: number;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
      summary: string[];
    }>(
      await callTool(api, "waybook_apply_batch", {
        ...firstBatch,
        agentName: "trip-agent",
        label: "Add rain-day museum option",
      }),
      "waybook_apply_batch",
    );
    assert.equal("trip" in applied, false);
    assert.equal(applied.revision, 2);
    assert.equal(applied.author, "agent");
    assert.equal(applied.authorLabel, "trip-agent");
    assert.equal(applied.branch, "main");
    assert.notEqual(applied.nodeId, created.nodeId);
    assert.ok(applied.summary.length > 0);

    interface HistoryNode {
      id: string;
      kind: string;
      label: string;
      author: string;
      authorLabel?: string;
      branch: string;
      metrics: Record<string, number>;
      snapshot?: Trip;
    }
    interface HistoryPayload {
      headId: string;
      mainBranch: string;
      activeBranch: string;
      branches: Record<string, string>;
      nodes: HistoryNode[];
    }

    const history = toolData<HistoryPayload>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(history.headId, applied.nodeId);
    assert.equal(history.mainBranch, "main");
    assert.equal(history.activeBranch, "main");
    assert.equal(history.branches.main, applied.nodeId);
    assert.equal(history.nodes.length, 2);
    const latestNode = history.nodes[0];
    assert.equal(latestNode.id, applied.nodeId);
    assert.equal(latestNode.label, "Add rain-day museum option");
    assert.equal(latestNode.author, "agent");
    assert.equal(latestNode.authorLabel, "trip-agent");
    assert.equal(latestNode.branch, "main");
    assert.equal(latestNode.metrics.stops, 1);
    assert.equal("snapshot" in latestNode, false);

    const historyWithSnapshots = toolData<HistoryPayload>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
        includeSnapshots: true,
      }),
      "waybook_get_history",
    );
    assert.equal(historyWithSnapshots.nodes[0].snapshot?.title, "Attribution trip");
    assert.equal(historyWithSnapshots.nodes[0].snapshot?.revision, 2);

    // A batch without agentName falls back to the shared MCP default label.
    const defaultApplied = toolData<{
      trip: Trip;
      revision: number;
      authorLabel: string;
      nodeId: string;
    }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 2,
        actions: [{ op: "trip.edit", fields: { title: "Museum rain plan" } }],
      }),
      "waybook_apply_batch",
    );
    assert.equal(defaultApplied.revision, 3);
    assert.equal(defaultApplied.authorLabel, "mcp-agent");
    const afterDefaultHistory = toolData<HistoryPayload>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(afterDefaultHistory.nodes[0].label, "Rename trip to “Museum rain plan”");
    assert.equal(afterDefaultHistory.nodes[0].authorLabel, "mcp-agent");

    const checkpoint = toolData<{
      label: string;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
    }>(
      await callTool(api, "waybook_checkpoint", {
        tripId: created.trip.id,
        label: "Before detour",
        agentName: "trip-agent",
      }),
      "waybook_checkpoint",
    );
    assert.equal(checkpoint.label, "Before detour");
    assert.equal(checkpoint.author, "agent");
    assert.equal(checkpoint.authorLabel, "trip-agent");
    assert.equal(checkpoint.branch, "main");

    const forked = toolData<{
      name: string;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
    }>(
      await callTool(api, "waybook_fork_branch", {
        tripId: created.trip.id,
        name: "Museum alternate",
        fromNodeId: created.nodeId,
        agentName: "fork-agent",
      }),
      "waybook_fork_branch",
    );
    assert.equal(forked.name, "Museum alternate");
    assert.equal(forked.author, "agent");
    assert.equal(forked.authorLabel, "fork-agent");
    assert.equal(forked.branch, "Museum alternate");

    // Apply an edit on the forked branch and compare it with the checkpoint.
    const altApplied = toolData<{
      trip: Trip;
      revision: number;
      nodeId: string;
      branch: string;
    }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 3,
        actions: [
          {
            op: "entry.add",
            entry: {
              id: ENTRY_THREE_ID,
              kind: "visit",
              title: "Alt cafe",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
        ],
        agentName: "fork-agent",
        label: "Add alt cafe",
      }),
      "waybook_apply_batch",
    );
    assert.equal(altApplied.revision, 4);
    assert.equal(altApplied.branch, "Museum alternate");

    const compared = toolData<{
      leftNodeId: string;
      rightNodeId: string;
      daysDelta: number;
      stopsDelta: number;
      ideasDelta: number;
      kmDelta: number;
      bookedDeltaMinor: number;
      plannedDeltaMinor: number;
    }>(
      await callTool(api, "waybook_compare_branches", {
        tripId: created.trip.id,
        leftNodeId: checkpoint.nodeId,
        rightNodeId: altApplied.nodeId,
      }),
      "waybook_compare_branches",
    );
    assert.equal(compared.leftNodeId, checkpoint.nodeId);
    assert.equal(compared.rightNodeId, altApplied.nodeId);
    assert.equal(compared.daysDelta, 0);
    assert.equal(compared.stopsDelta, 1);
    assert.equal(compared.ideasDelta, 0);
    assert.equal(compared.bookedDeltaMinor, 0);
    assert.equal(compared.plannedDeltaMinor, 0);

    const branchedHistory = toolData<HistoryPayload>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(branchedHistory.activeBranch, "Museum alternate");
    assert.equal(branchedHistory.branches["Museum alternate"], altApplied.nodeId);
    const checkpointNode = branchedHistory.nodes.find((node) => node.id === checkpoint.nodeId);
    assert.equal(checkpointNode?.kind, "checkpoint");
    assert.equal(checkpointNode?.label, "Before detour");
    assert.equal(checkpointNode?.authorLabel, "trip-agent");

    const checkedOut = toolData<{
      trip: Trip;
      revision: number;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
    }>(
      await callTool(api, "waybook_checkout", {
        tripId: created.trip.id,
        revision: 4,
        nodeId: checkpoint.nodeId,
        agentName: "trip-agent",
        includeTrip: true,
      }),
      "waybook_checkout",
    );
    assert.equal(checkedOut.revision, 5);
    assert.equal(checkedOut.trip.title, "Museum rain plan");
    assert.equal(checkedOut.trip.entries.length, 1);
    assert.equal(checkedOut.author, "agent");
    assert.equal(checkedOut.authorLabel, "trip-agent");
    assert.equal(checkedOut.nodeId, checkpoint.nodeId);
    assert.equal(checkedOut.branch, "main");

    const afterCheckout = toolData<HistoryPayload>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(afterCheckout.activeBranch, "main");
    assert.equal(afterCheckout.headId, checkpoint.nodeId);
    assert.equal(afterCheckout.branches["Museum alternate"], altApplied.nodeId);
    assert.equal(
      afterCheckout.nodes.some(
        (node) => node.id === altApplied.nodeId && node.label === "Add alt cafe",
      ),
      true,
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// undo_last_agent walks the parent chain past newer user edits, restores the
// snapshot before the latest agent edit, and rejects a graph with no agent edits.
test("waybook_undo_last_agent restores predecessor of latest agent edit", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip; nodeId: string }>(
      await callTool(api, "waybook_create_trip", { title: "Undo base" }),
      "waybook_create_trip",
    );
    const agentEdit = toolData<{ revision: number; nodeId: string }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 1,
        actions: [{ op: "trip.edit", fields: { title: "Agent rename" } }],
        agentName: "undo-agent",
        label: "Agent rename",
      }),
      "waybook_apply_batch",
    );
    assert.equal(agentEdit.revision, 2);

    const userAgent = createAgent(api.store);
    const userEdit = await userAgent.apply({
      tripId: created.trip.id,
      revision: 2,
      actions: [{ op: "trip.edit", fields: { title: "User rename" } }],
    });
    assert.equal(userEdit.revision, 3);

    const undoOutcome = await callTool(api, "waybook_undo_last_agent", {
      tripId: created.trip.id,
      revision: 3,
      agentName: "undo-agent",
      includeTrip: true,
    });
    const undone = toolData<{
      trip: Trip;
      revision: number;
      author: string;
      authorLabel: string;
      nodeId: string;
      branch: string;
      summary: string[];
    }>(undoOutcome, "waybook_undo_last_agent");
    assert.equal(undone.revision, 4);
    assert.equal(undone.trip.title, "Undo base");
    assert.equal(undone.author, "agent");
    assert.equal(undone.authorLabel, "undo-agent");
    assert.equal(undone.nodeId, created.nodeId);
    assert.equal(undone.branch, "main");
    assert.ok(undone.summary.length > 0);

    const fetched = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_get_trip", {
        tripId: created.trip.id,
      }),
      "waybook_get_trip",
    );
    assert.equal(fetched.trip.revision, 4);
    assert.equal(fetched.trip.title, "Undo base");

    const noAgentEdits = await callTool(api, "waybook_undo_last_agent", {
      tripId: created.trip.id,
      revision: 4,
      agentName: "undo-agent",
    });
    assert.equal(noAgentEdits.isError, true);
    assert.match(noAgentEdits.text, /No agent edits/i);

    const stale = await callTool(api, "waybook_undo_last_agent", {
      tripId: created.trip.id,
      revision: 1,
      agentName: "undo-agent",
    });
    assert.equal(stale.isError, true);
    assert.match(stale.text, /Stale revision/i);

    const history = toolData<{
      headId: string;
      nodes: Array<{ id: string; author: string; label: string }>;
    }>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(history.headId, created.nodeId);
    assert.equal(
      history.nodes.some((node) => node.id === agentEdit.nodeId && node.author === "agent"),
      true,
    );
    assert.equal(
      history.nodes.some(
        (node) => node.author === "user" && node.label === "Rename trip to “User rename”",
      ),
      true,
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Summary and gap tools expose duration, day labels, counts, filtering and history metadata.
test("waybook_query_summary and waybook_get_gaps report duration, labels and filters", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip; nodeId: string }>(
      await callTool(api, "waybook_create_trip", {
        title: "Gap trip",
        currency: "USD",
      }),
      "waybook_create_trip",
    );
    const applied = toolData<{ trip: Trip; nodeId: string }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 1,
        actions: [
          {
            op: "place.add",
            place: {
              id: PLACE_ID,
              name: "Kyoto",
              lat: 35.0116,
              lon: 135.7681,
            },
          },
          {
            op: "place.add",
            place: {
              id: PLACE_TWO_ID,
              name: "Tokyo",
              lat: 35.6762,
              lon: 139.6503,
            },
          },
          {
            op: "day.add",
            day: { id: DAY_ID, title: "Day 1 · Kyoto", date: "2026-04-01" },
          },
          {
            op: "day.add",
            day: { id: DAY_TWO_ID, title: "Day 2 · Tokyo", date: "2026-04-02" },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "stay",
              title: "Stay in Kyoto",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "visit",
              title: "Tokyo day trip",
              dayId: DAY_ID,
              placeId: PLACE_TWO_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_THREE_ID,
              kind: "leg",
              title: "Train to Tokyo",
              dayId: DAY_ID,
              mode: "train",
            },
          },
        ],
        label: "Plan Kyoto and Tokyo",
      }),
      "waybook_apply_batch",
    );

    const summary = toolData<{
      duration: {
        days: number;
        nights: number;
        transitDays: number;
        label: string;
      };
      dayLabels: Array<{
        dayId: string;
        kind: string;
        dayNumber: number | null;
        shortLabel: string;
        chipLabel: string;
        dateRangeNote?: string;
      }>;
      gaps: { warnCount: number; unbookedCount: number; items: unknown[] };
      history: {
        headId: string;
        activeBranch: string;
        branches: Record<string, string>;
      };
    }>(
      await callTool(api, "waybook_query_summary", {
        tripId: created.trip.id,
      }),
      "waybook_query_summary",
    );
    assert.deepEqual(summary.duration, {
      days: 2,
      nights: 1,
      transitDays: 0,
      label: "2 days",
    });
    assert.equal(summary.dayLabels.length, 2);
    assert.deepEqual(summary.dayLabels[0], {
      dayId: DAY_ID,
      kind: "day",
      dayNumber: 1,
      shortLabel: "Day 1",
      chipLabel: "Day 1 · Kyoto",
    });
    assert.equal(summary.dayLabels[1].dayId, DAY_TWO_ID);
    assert.equal(summary.dayLabels[1].shortLabel, "Day 2");
    assert.equal(summary.dayLabels[1].chipLabel, "Day 2 · Tokyo");
    assert.equal(summary.gaps.warnCount, 1);
    assert.equal(summary.gaps.unbookedCount, 2);
    assert.equal(summary.gaps.items.length, 4);
    assert.equal(summary.history.headId, applied.nodeId);
    assert.equal(summary.history.activeBranch, "main");
    assert.equal(summary.history.branches.main, applied.nodeId);

    const allGaps = toolData<{
      filter: string;
      warnCount: number;
      unbookedCount: number;
      items: Array<{ kind: string; severity: string }>;
    }>(
      await callTool(api, "waybook_get_gaps", {
        tripId: created.trip.id,
      }),
      "waybook_get_gaps",
    );
    assert.equal(allGaps.filter, "all");
    assert.equal(allGaps.warnCount, 1);
    assert.equal(allGaps.unbookedCount, 2);
    assert.equal(allGaps.items.length, 4);

    const realGaps = toolData<{
      items: Array<{ kind: string }>;
      warnCount: number;
      unbookedCount: number;
    }>(
      await callTool(api, "waybook_get_gaps", {
        tripId: created.trip.id,
        filter: "gaps",
      }),
      "waybook_get_gaps",
    );
    assert.equal(realGaps.warnCount, 1);
    assert.equal(realGaps.unbookedCount, 2);
    assert.deepEqual(realGaps.items.map((gap) => gap.kind).sort(), ["empty-day", "missing-leg"]);

    const unbookedGaps = toolData<{
      items: Array<{ kind: string }>;
      warnCount: number;
      unbookedCount: number;
    }>(
      await callTool(api, "waybook_get_gaps", {
        tripId: created.trip.id,
        filter: "unbooked",
      }),
      "waybook_get_gaps",
    );
    assert.equal(unbookedGaps.items.length, 2);
    assert.deepEqual(unbookedGaps.items.map((gap) => gap.kind).sort(), [
      "unbooked-leg",
      "unbooked-stay",
    ]);

    const invalidFilter = await callTool(api, "waybook_get_gaps", {
      tripId: created.trip.id,
      filter: "bogus",
    });
    assert.equal(invalidFilter.isError, true);
    assert.match(invalidFilter.text, /filter/i);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// check_draft_clashes flags overlapping booked stays and timed activities.
test("waybook_check_draft_clashes reports booked stay and activity conflicts", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Clash trip" }),
      "waybook_create_trip",
    );
    toolData<{ trip: Trip }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 1,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Hotel A", lat: 35, lon: 135 },
          },
          {
            op: "place.add",
            place: { id: PLACE_TWO_ID, name: "Ryokan", lat: 35.1, lon: 135.1 },
          },
          {
            op: "day.add",
            day: { id: DAY_ID, title: "Day 1 · Kyoto", date: "2026-04-01" },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "stay",
              title: "Hotel A",
              dayId: DAY_ID,
              placeId: PLACE_ID,
              booked: true,
              date: "2026-04-01",
              endDate: "2026-04-03",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "leg",
              title: "Flight home",
              dayId: DAY_ID,
              mode: "flight",
              booked: true,
              date: "2026-04-01",
              time: "09:00",
              durationMin: 120,
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );

    const stayClashes = toolData<{
      clashes: Array<{
        kind: string;
        toEntryId?: string;
        message: string;
      }>;
    }>(
      await callTool(api, "waybook_check_draft_clashes", {
        tripId: created.trip.id,
        draft: {
          kind: "stay",
          title: "Ryokan",
          dayId: DAY_ID,
          placeId: PLACE_TWO_ID,
          date: "2026-04-02",
          endDate: "2026-04-03",
        },
      }),
      "waybook_check_draft_clashes",
    );
    assert.equal(stayClashes.clashes.length, 1);
    assert.equal(stayClashes.clashes[0].kind, "booked-clash");
    assert.equal(stayClashes.clashes[0].toEntryId, ENTRY_ID);
    assert.match(stayClashes.clashes[0].message, /Hotel A/);

    const samePlaceClashes = toolData<{ clashes: unknown[] }>(
      await callTool(api, "waybook_check_draft_clashes", {
        tripId: created.trip.id,
        draft: {
          kind: "stay",
          title: "Hotel A again",
          dayId: DAY_ID,
          placeId: PLACE_ID,
          date: "2026-04-02",
          endDate: "2026-04-03",
        },
      }),
      "waybook_check_draft_clashes",
    );
    assert.equal(samePlaceClashes.clashes.length, 0);

    const activityClashes = toolData<{
      clashes: Array<{ kind: string; toEntryId?: string }>;
    }>(
      await callTool(api, "waybook_check_draft_clashes", {
        tripId: created.trip.id,
        draft: {
          kind: "visit",
          title: "Museum",
          dayId: DAY_ID,
          date: "2026-04-01",
          time: "10:00",
          durationMin: 60,
        },
      }),
      "waybook_check_draft_clashes",
    );
    assert.equal(activityClashes.clashes.length, 1);
    assert.equal(activityClashes.clashes[0].kind, "booked-clash");
    assert.equal(activityClashes.clashes[0].toEntryId, ENTRY_TWO_ID);

    const emptyDraft = toolData<{ clashes: unknown[] }>(
      await callTool(api, "waybook_check_draft_clashes", {
        tripId: created.trip.id,
        draft: {},
      }),
      "waybook_check_draft_clashes",
    );
    assert.equal(emptyDraft.clashes.length, 0);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Detour and route-branch previews are read-only, and apply_route_branch forks one
// attributed branch and swaps the removed city days for the new stops atomically.
test("waybook preview detour and route branches plus apply_route_branch", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip; nodeId: string }>(
      await callTool(api, "waybook_create_trip", { title: "Route trip" }),
      "waybook_create_trip",
    );
    toolData<{ trip: Trip }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 1,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Paris", lat: 48.8566, lon: 2.3522 },
          },
          {
            op: "place.add",
            place: {
              id: PLACE_TWO_ID,
              name: "Munich",
              lat: 48.1351,
              lon: 11.582,
            },
          },
          {
            op: "place.add",
            place: {
              id: PLACE_THREE_ID,
              name: "Vienna",
              lat: 48.2082,
              lon: 16.3738,
            },
          },
          {
            op: "day.add",
            day: { id: DAY_ID, title: "Day 1 · Paris", date: "2026-04-01" },
          },
          {
            op: "day.add",
            day: {
              id: DAY_TWO_ID,
              title: "Day 2 · Munich",
              date: "2026-04-02",
            },
          },
          {
            op: "day.add",
            day: {
              id: DAY_THREE_ID,
              title: "Day 3 · Vienna",
              date: "2026-04-03",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Louvre",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "visit",
              title: "Munich museum",
              dayId: DAY_TWO_ID,
              placeId: PLACE_TWO_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_THREE_ID,
              kind: "visit",
              title: "Vienna palace",
              dayId: DAY_THREE_ID,
              placeId: PLACE_THREE_ID,
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );

    const detour = toolData<{
      slots: Array<{
        id: string;
        candidateName: string;
        suggestedNights: number;
        addedKm: number;
        fromLabel: string;
        toLabel: string;
      }>;
    }>(
      await callTool(api, "waybook_preview_detour", {
        tripId: created.trip.id,
        name: "Berlin",
        lat: 52.52,
        lon: 13.405,
        nights: 2,
      }),
      "waybook_preview_detour",
    );
    assert.equal(detour.slots.length > 0, true);
    assert.equal(detour.slots[0].candidateName, "Berlin");
    assert.equal(detour.slots[0].suggestedNights, 2);
    for (const slot of detour.slots) {
      assert.equal(slot.candidateName, "Berlin");
    }
    if (detour.slots.length > 1) {
      assert.ok(detour.slots[0].addedKm <= detour.slots[1].addedKm);
    }

    const routeInput = {
      mode: "splice",
      stops: [{ name: "Salzburg", lat: 47.8095, lon: 13.055, nights: 1 }],
      fromDayId: DAY_ID,
      rejoinDayId: DAY_THREE_ID,
    };
    const routePreview = toolData<{
      label: string;
      preview: {
        removedDayIds: string[];
        removedDays: number;
        addedDays: number;
        netDays: number;
        removedStops: number;
        polyline: unknown[];
      };
    }>(
      await callTool(api, "waybook_preview_route_branch", {
        tripId: created.trip.id,
        ...routeInput,
      }),
      "waybook_preview_route_branch",
    );
    assert.equal(routePreview.label, "Alt: Salzburg");
    assert.deepEqual(routePreview.preview.removedDayIds, [DAY_TWO_ID]);
    assert.equal(routePreview.preview.removedDays, 1);
    assert.equal(routePreview.preview.addedDays, 1);
    assert.equal(routePreview.preview.netDays, 0);
    assert.equal(routePreview.preview.removedStops, 1);
    assert.equal(routePreview.preview.polyline.length, 3);

    const invalidMode = await callTool(api, "waybook_preview_route_branch", {
      tripId: created.trip.id,
      mode: "warp",
      stops: [],
    });
    assert.equal(invalidMode.isError, true);
    assert.match(invalidMode.text, /mode/i);

    const staleApply = await callTool(api, "waybook_apply_route_branch", {
      tripId: created.trip.id,
      revision: 99,
      ...routeInput,
      agentName: "route-agent",
    });
    assert.equal(staleApply.isError, true);
    assert.match(staleApply.text, /Stale revision/i);
    const historyBeforeApply = toolData<{
      branches: Record<string, string>;
    }>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.deepEqual(Object.keys(historyBeforeApply.branches), ["main"]);

    const applied = toolData<{
      trip: Trip;
      revision: number;
      branchName: string;
      nodeId: string;
      branch: string;
      author: string;
      authorLabel: string;
      summary: string[];
    }>(
      await callTool(api, "waybook_apply_route_branch", {
        tripId: created.trip.id,
        revision: 2,
        ...routeInput,
        agentName: "route-agent",
        includeTrip: true,
      }),
      "waybook_apply_route_branch",
    );
    assert.equal(applied.revision, 3);
    assert.equal(applied.branchName, "Alt: Salzburg");
    assert.equal(applied.branch, "Alt: Salzburg");
    assert.equal(applied.author, "agent");
    assert.equal(applied.authorLabel, "route-agent");
    assert.ok(applied.summary.length > 0);
    assert.deepEqual(
      applied.trip.days.map((day) => day.title),
      ["Day 1 · Paris", "Salzburg", "Day 3 · Vienna"],
    );
    assert.equal(
      applied.trip.entries.some((entry) => entry.title === "Stay in Salzburg"),
      true,
    );
    assert.equal(
      applied.trip.entries.some((entry) => entry.title === "Munich museum"),
      false,
    );

    const historyAfterApply = toolData<{
      headId: string;
      activeBranch: string;
      branches: Record<string, string>;
      nodes: Array<{
        id: string;
        kind: string;
        label: string;
        branch: string;
        authorLabel?: string;
      }>;
    }>(
      await callTool(api, "waybook_get_history", {
        tripId: created.trip.id,
      }),
      "waybook_get_history",
    );
    assert.equal(historyAfterApply.headId, applied.nodeId);
    assert.equal(historyAfterApply.activeBranch, "Alt: Salzburg");
    assert.equal(historyAfterApply.branches["Alt: Salzburg"], applied.nodeId);
    assert.equal(Object.keys(historyAfterApply.branches).length, 2);
    assert.equal(historyAfterApply.nodes.length, 4);
    assert.equal(historyAfterApply.nodes[0].id, applied.nodeId);
    assert.equal(historyAfterApply.nodes[0].label, "Alt: Salzburg");
    assert.equal(historyAfterApply.nodes[0].authorLabel, "route-agent");
    const forkNode = historyAfterApply.nodes.find((node) => node.kind === "branch");
    assert.equal(forkNode?.branch, "Alt: Salzburg");
    assert.equal(forkNode?.authorLabel, "route-agent");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("MCP exposes annotations, captures clientInfo.name, and attributes root nodes", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: "init-str-1",
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          clientInfo: { name: "Claude Code", version: "1.0.0" },
        },
      },
      api,
    );

    const listed = await handleMcpRequest(
      { jsonrpc: "2.0", id: "list-str-1", method: "tools/list" },
      api,
    );
    assert.ok(listed, "expected tools/list response");
    assert.equal(listed.id, "list-str-1");
    const tools = (
      listed.result as {
        tools: Array<{
          name: string;
          inputSchema: Record<string, unknown>;
          annotations: { readOnlyHint: boolean; destructiveHint: boolean };
        }>;
      }
    ).tools;

    const getDay = tools.find((tool) => tool.name === "waybook_get_day");
    assert.deepEqual(getDay?.annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
    });
    const removeTrip = tools.find((tool) => tool.name === "waybook_remove_trip");
    assert.deepEqual(removeTrip?.annotations, {
      readOnlyHint: false,
      destructiveHint: true,
    });
    const applyBatch = tools.find((tool) => tool.name === "waybook_apply_batch");
    assert.ok(applyBatch, "expected waybook_apply_batch tool");
    assert.deepEqual(applyBatch.annotations, {
      readOnlyHint: false,
      destructiveHint: true,
    });
    const actionsProp = (
      applyBatch.inputSchema.properties as Record<
        string,
        { items?: { properties?: { op?: { enum?: unknown[] } } } }
      >
    ).actions;
    assert.equal(actionsProp.items?.properties?.op?.enum?.length, 19);

    const created = toolData<{
      trip: Trip;
      author: string;
      authorLabel: string;
      nodeId: string;
    }>(
      await callTool(api, "waybook_create_trip", {
        title: "Attributed root",
        currency: "JPY",
      }),
      "waybook_create_trip",
    );
    assert.equal(created.author, "agent");
    assert.equal(created.authorLabel, "Claude Code");

    const storeGraph = await api.store.getGraph?.(created.trip.id);
    assert.ok(storeGraph);
    assert.equal(storeGraph.nodes[storeGraph.headId].author, "agent");
    assert.equal(storeGraph.nodes[storeGraph.headId].authorLabel, "Claude Code");

    const exported = toolData<{ json: string }>(
      await callTool(api, "waybook_export_trip", { tripId: created.trip.id }),
      "waybook_export_trip",
    );
    const imported = toolData<{ trip: Trip; authorLabel: string }>(
      await callTool(api, "waybook_import_trip", { json: exported.json }),
      "waybook_import_trip",
    );
    assert.equal(imported.authorLabel, "Claude Code");
    const importedGraph = await api.store.getGraph?.(imported.trip.id);
    assert.ok(importedGraph);
    assert.equal(importedGraph.nodes[importedGraph.headId].author, "agent");
    assert.equal(importedGraph.nodes[importedGraph.headId].authorLabel, "Claude Code");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("selective reads, search_places, summary fxRates reuse, duplicate and remove", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    api.fetchImpl = async (url) => {
      assert.match(url, /photon\.komoot\.io/);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [135.7681, 35.0116] },
              properties: {
                osm_type: "R",
                osm_id: 1,
                name: "Kyoto",
                country: "Japan",
              },
            },
            {
              geometry: { coordinates: [135.5023, 34.6937] },
              properties: {
                osm_type: "R",
                osm_id: 2,
                name: "Osaka",
                country: "Japan",
              },
            },
          ],
        }),
      };
    };

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", {
        title: "Japan",
        currency: "JPY",
      }),
      "waybook_create_trip",
    );
    const applied = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: 1,
        actions: [
          {
            op: "trip.edit",
            fields: {
              fxRates: {
                USD: {
                  rate: 150,
                  source: "manual",
                  updatedAt: "2026-04-01T00:00:00.000Z",
                },
              },
            },
          },
          {
            op: "place.add",
            place: {
              id: PLACE_ID,
              name: "Kyoto",
              lat: 35.0116,
              lon: 135.7681,
            },
          },
          {
            op: "day.add",
            day: { id: DAY_ID, title: "Day 1", date: "2026-04-01" },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Fushimi Inari",
              dayId: DAY_ID,
              placeId: PLACE_ID,
              costMinor: 1500,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "note",
              title: "Buy ICOCA card",
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );
    assert.equal(applied.revision, 2);
    assert.equal("trip" in applied, false);

    const daySlice = toolData<{
      day: { id: string };
      entries: Array<{ id: string }>;
      places: Array<{ id: string }>;
    }>(
      await callTool(api, "waybook_get_day", {
        tripId: created.trip.id,
        dayId: DAY_ID,
      }),
      "waybook_get_day",
    );
    assert.equal(daySlice.day.id, DAY_ID);
    assert.deepEqual(
      daySlice.entries.map((entry) => entry.id),
      [ENTRY_ID],
    );
    assert.deepEqual(
      daySlice.places.map((place) => place.id),
      [PLACE_ID],
    );

    const unscheduled = toolData<{
      total: number;
      entries: Array<{ id: string }>;
    }>(
      await callTool(api, "waybook_get_entries", {
        tripId: created.trip.id,
        unscheduled: true,
      }),
      "waybook_get_entries",
    );
    assert.equal(unscheduled.total, 1);
    assert.equal(unscheduled.entries[0].id, ENTRY_TWO_ID);

    const places = toolData<{
      total: number;
      places: Array<{ name: string }>;
    }>(
      await callTool(api, "waybook_list_places", {
        tripId: created.trip.id,
        query: "kyo",
      }),
      "waybook_list_places",
    );
    assert.equal(places.total, 1);
    assert.equal(places.places[0].name, "Kyoto");

    const searched = toolData<{
      count: number;
      results: Array<{ name: string; origin: string }>;
    }>(
      await callTool(api, "waybook_search_places", {
        tripId: created.trip.id,
        query: "Kyoto",
      }),
      "waybook_search_places",
    );
    assert.equal(searched.results[0].name, "Kyoto");
    assert.equal(searched.results[0].origin, "local");
    assert.equal(searched.results.filter((place) => place.name === "Kyoto").length, 1);
    assert.ok(searched.results.some((place) => place.name === "Osaka"));

    // Summary uses trip.fxRates automatically when fxRates arg is omitted,
    // and includes compact per-day entry outlines.
    const summary = toolData<{
      days: Array<{ entries: Array<{ title: string }> }>;
      fx: { rateSource: string; displayCurrency: string; budget: { plannedMinor: number } };
    }>(
      await callTool(api, "waybook_query_summary", {
        tripId: created.trip.id,
        displayCurrency: "USD",
      }),
      "waybook_query_summary",
    );
    assert.equal(summary.days[0].entries[0].title, "Fushimi Inari");
    assert.equal(summary.fx.rateSource, "trip");
    assert.equal(summary.fx.displayCurrency, "USD");
    // 1500 JPY at 150 JPY/USD = 10 USD = 1000 cents.
    assert.equal(summary.fx.budget.plannedMinor, 1000);

    const dup = toolData<{ tripId: string; revision: number }>(
      await callTool(api, "waybook_duplicate_trip", {
        tripId: created.trip.id,
      }),
      "waybook_duplicate_trip",
    );
    assert.notEqual(dup.tripId, created.trip.id);
    assert.equal(dup.revision, 1);

    const removed = toolData<{ removed: boolean }>(
      await callTool(api, "waybook_remove_trip", {
        tripId: dup.tripId,
        revision: dup.revision,
      }),
      "waybook_remove_trip",
    );
    assert.equal(removed.removed, true);
    const missing = await callTool(api, "waybook_get_trip", {
      tripId: dup.tripId,
    });
    assert.equal(missing.isError, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_disable_sync supports local disconnect and revokeForEveryone", async () => {
  const dataDir = await makeTempDir();
  try {
    const calls: string[] = [];
    const store = new FileStore(dataDir);
    const api = {
      store,
      dataDir,
      sync: {
        getStatus: () => [],
        joinTrip: async () => {
          throw new Error("unused");
        },
        enableSync: async () => {
          throw new Error("unused");
        },
        disableSync: (tripId: string) => {
          calls.push(`disable:${tripId}`);
        },
        stopSharingForEveryone: async (tripId: string) => {
          calls.push(`revoke:${tripId}`);
        },
        syncNow: async () => [],
      },
    };

    const localOnly = toolData<{
      tripId: string;
      disabled: boolean;
      revokedForEveryone: boolean;
    }>(
      await callTool(api, "waybook_disable_sync", { tripId: "trip-local" }),
      "waybook_disable_sync local",
    );
    assert.deepEqual(localOnly, {
      tripId: "trip-local",
      disabled: true,
      revokedForEveryone: false,
    });

    const revoked = toolData<{
      tripId: string;
      disabled: boolean;
      revokedForEveryone: boolean;
    }>(
      await callTool(api, "waybook_disable_sync", {
        tripId: "trip-shared",
        revokeForEveryone: true,
      }),
      "waybook_disable_sync revoke",
    );
    assert.deepEqual(revoked, {
      tripId: "trip-shared",
      disabled: true,
      revokedForEveryone: true,
    });

    assert.deepEqual(calls, ["disable:trip-local", "revoke:trip-shared"]);

    // Runtime without stopSharingForEveryone reports an explicit error.
    const apiNoRevoke = {
      store,
      dataDir,
      sync: {
        getStatus: () => [],
        joinTrip: async () => {
          throw new Error("unused");
        },
        enableSync: async () => {
          throw new Error("unused");
        },
        disableSync: () => {},
        syncNow: async () => [],
      },
    };
    const unsupported = await callTool(apiNoRevoke, "waybook_disable_sync", {
      tripId: "trip-shared",
      revokeForEveryone: true,
    });
    assert.equal(unsupported.isError, true);
    assert.match(unsupported.text, /does not support revoking/i);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook-mcp prints usage and exits 0 for --help, -h, and help", async () => {
  const runFile = promisify(execFile);
  const mcpPath = fileURLToPath(new URL("../server/mcp.ts", import.meta.url));
  for (const flag of ["--help", "-h", "help"]) {
    const { stdout, stderr } = await runFile(process.execPath, [mcpPath, flag]);
    assert.equal(stderr, "");
    assert.match(stdout, /Usage: waybook-mcp/);
    assert.match(stdout, /pair/);
    assert.match(stdout, /status/);
    assert.match(stdout, /sync/);
    assert.match(stdout, /revoke/);
    assert.match(stdout, /stdio/);
  }
});

test("waybook_propose_batch, waybook_list_proposals, and waybook_dismiss_proposal work end-to-end", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: "init-prop-1",
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          clientInfo: { name: "Antigravity", version: "1.0.0" },
        },
      },
      api,
    );
    const listedTools = await handleMcpRequest(
      { jsonrpc: "2.0", id: "list-prop-1", method: "tools/list" },
      api,
    );
    assert.ok(listedTools, "expected tools/list response");
    const tools = (
      listedTools.result as {
        tools: Array<{
          name: string;
          annotations?: { readOnlyHint: boolean; destructiveHint: boolean };
        }>;
      }
    ).tools;
    const proposeTool = tools.find((tool) => tool.name === "waybook_propose_batch");
    const listTool = tools.find((tool) => tool.name === "waybook_list_proposals");
    const dismissTool = tools.find((tool) => tool.name === "waybook_dismiss_proposal");
    assert.ok(proposeTool);
    assert.ok(listTool);
    assert.ok(dismissTool);
    assert.equal(proposeTool.annotations?.destructiveHint, false);
    assert.equal(listTool.annotations?.readOnlyHint, true);

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Kyoto Proposals" }),
      "waybook_create_trip",
    );
    const withDay = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [{ op: "day.add", day: { id: "d1", title: "Day 1" } }],
      }),
      "waybook_apply_batch day",
    );

    const proposed = toolData<{
      revision: number;
      proposal: { id: string; authorLabel: string; title: string; targetDayId?: string };
      previewChanges: Array<{ summary: string }>;
      summary: string[];
    }>(
      await callTool(api, "waybook_propose_batch", {
        tripId: created.trip.id,
        revision: withDay.revision,
        title: "Add Kiyomizu-dera",
        rationale: "Iconic sunset view",
        targetDayId: "d1",
        actions: [
          {
            op: "entry.add",
            entry: {
              id: "e-temple",
              kind: "visit",
              title: "Kiyomizu-dera",
              dayId: "d1",
              time: "16:30",
            },
          },
        ],
      }),
      "waybook_propose_batch",
    );
    assert.equal(proposed.proposal.authorLabel, "Antigravity");
    assert.equal(proposed.proposal.targetDayId, "d1");
    assert.ok(proposed.summary.some((line) => line.includes("Kiyomizu-dera")));

    // Rejects nested proposal actions inside waybook_propose_batch.
    const nestedErr = await callTool(api, "waybook_propose_batch", {
      tripId: created.trip.id,
      revision: proposed.revision,
      title: "Nested bad",
      actions: [{ op: "proposal.dismiss", id: proposed.proposal.id }],
    });
    assert.equal(nestedErr.isError, true);

    const listed = toolData<{
      count: number;
      proposals: Array<{ id: string; applicable: boolean; summary: string[]; error?: string }>;
    }>(
      await callTool(api, "waybook_list_proposals", { tripId: created.trip.id }),
      "waybook_list_proposals",
    );
    assert.equal(listed.count, 1);
    assert.equal(listed.proposals[0].id, proposed.proposal.id);
    assert.equal(listed.proposals[0].applicable, true);
    assert.ok(listed.proposals[0].summary.some((line) => line.includes("Kiyomizu-dera")));

    // Conflicting edit makes the existing proposal report applicable: false instead of crashing.
    const conflicted = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: proposed.revision,
        actions: [
          {
            op: "entry.add",
            entry: { id: "e-temple", kind: "visit", title: "Already added", dayId: "d1" },
          },
        ],
      }),
      "waybook_apply_batch conflict",
    );
    const staleList = toolData<{
      count: number;
      proposals: Array<{ applicable: boolean; error?: string }>;
    }>(
      await callTool(api, "waybook_list_proposals", { tripId: created.trip.id }),
      "waybook_list_proposals stale",
    );
    assert.equal(staleList.count, 1);
    assert.equal(staleList.proposals[0].applicable, false);
    assert.match(staleList.proposals[0].error ?? "", /Duplicate ID/i);

    const dismissed = toolData<{
      revision: number;
      proposalId: string;
      dismissed: boolean;
      summary: string[];
    }>(
      await callTool(api, "waybook_dismiss_proposal", {
        tripId: created.trip.id,
        revision: conflicted.revision,
        proposalId: proposed.proposal.id,
      }),
      "waybook_dismiss_proposal",
    );
    assert.equal(dismissed.dismissed, true);
    assert.equal(dismissed.proposalId, proposed.proposal.id);
    assert.deepEqual(dismissed.summary, ["Dismiss suggestion “Add Kiyomizu-dera”"]);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_propose_stay_options wraps choice groups, reuses places, appends existing groups, and accepts single stay", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: "init-stay-1",
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          clientInfo: { name: "HotelHunter", version: "1.0.0" },
        },
      },
      api,
    );

    const listedTools = await handleMcpRequest(
      { jsonrpc: "2.0", id: "list-stay-1", method: "tools/list" },
      api,
    );
    assert.ok(listedTools, "expected tools/list response");
    const tools = (
      listedTools.result as {
        tools: Array<{
          name: string;
          annotations: { readOnlyHint: boolean; destructiveHint: boolean };
        }>;
      }
    ).tools;
    const stayTool = tools.find((tool) => tool.name === "waybook_propose_stay_options");
    assert.ok(stayTool);
    assert.deepEqual(stayTool.annotations, {
      readOnlyHint: false,
      destructiveHint: false,
    });

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Stay Hunt", currency: "JPY" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Park Hyatt Kyoto", lat: 34.9993, lon: 135.7809 },
          },
          { op: "day.add", day: { id: DAY_ID, title: "Kyoto Night 1", date: "2026-04-10" } },
          {
            op: "entry.add",
            entry: { id: ENTRY_ID, kind: "group", title: "Existing stays", dayId: DAY_ID },
          },
        ],
      }),
      "waybook_apply_batch setup",
    );

    // 2+ options create a Choice Group with activeOptionId on the recommended stay,
    // default checkIn from the day's date, and reuse Park Hyatt Kyoto by name/coords.
    const multi = toolData<{
      tripId: string;
      revision: number;
      proposalId: string;
      title: string;
      optionCount: number;
      reusedPlaces: number;
      previewSummary: string[];
      author: string;
      authorLabel: string;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_stay_options", {
        tripId: created.trip.id,
        revision: setup.revision,
        dayId: DAY_ID,
        checkOut: "2026-04-12",
        rationale: "Compare Higashiyama options",
        includeTrip: true,
        options: [
          {
            name: "park hyatt kyoto",
            lat: 34.9994,
            lon: 135.7809,
            costMinor: 180000,
            costCurrency: "JPY",
            bookingUrl: "https://example.com/hyatt",
            note: "Great views",
          },
          {
            name: "The Shinmonzen",
            lat: 35.007,
            lon: 135.774,
            costMinor: 150000,
            costCurrency: "JPY",
            recommended: true,
          },
        ],
      }),
      "waybook_propose_stay_options multi",
    );
    assert.equal(multi.optionCount, 2);
    assert.equal(multi.reusedPlaces, 1);
    assert.equal(multi.author, "agent");
    assert.equal(multi.authorLabel, "HotelHunter");
    assert.equal(multi.title, "Stay options · Kyoto Night 1");
    const proposal = multi.trip.proposals?.find((item) => item.id === multi.proposalId);
    assert.ok(proposal);
    assert.equal(proposal.targetDayId, DAY_ID);
    const groupAction = proposal.actions.find(
      (action) => action.op === "entry.add" && action.entry.kind === "group",
    );
    assert.ok(groupAction && groupAction.op === "entry.add");
    const stayActions = proposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "stay",
    );
    assert.equal(stayActions.length, 2);
    assert.equal(stayActions[0].entry.parentId, groupAction.entry.id);
    assert.equal(stayActions[0].entry.placeId, PLACE_ID);
    assert.equal(stayActions[0].entry.date, "2026-04-10");
    assert.equal(stayActions[0].entry.endDate, "2026-04-12");
    assert.equal(stayActions[0].entry.booked, false);
    assert.equal(stayActions[0].entry.source, "https://example.com/hyatt");
    assert.equal(groupAction.entry.activeOptionId, stayActions[1].entry.id);
    const placeAdds = proposal.actions.filter((action) => action.op === "place.add");
    assert.equal(placeAdds.length, 1);

    // Compact response omits trip when includeTrip is not set, and single option adds directly on dayId.
    const single = toolData<{
      revision: number;
      proposalId: string;
      optionCount: number;
      reusedPlaces: number;
      trip?: Trip;
    }>(
      await callTool(api, "waybook_propose_stay_options", {
        tripId: created.trip.id,
        revision: multi.revision,
        dayId: DAY_ID,
        options: [{ name: "Ace Hotel Kyoto", booked: true }],
      }),
      "waybook_propose_stay_options single",
    );
    assert.equal(single.optionCount, 1);
    assert.equal(single.reusedPlaces, 0);
    assert.equal("trip" in single, false);

    // Appending into an existing group attaches options with parentId: existingGroupId.
    const appended = toolData<{ revision: number; proposalId: string; trip: Trip }>(
      await callTool(api, "waybook_propose_stay_options", {
        tripId: created.trip.id,
        revision: single.revision,
        dayId: DAY_ID,
        existingGroupId: ENTRY_ID,
        includeTrip: true,
        options: [{ name: "Suiran Kyoto" }, { name: "Sowaka Kyoto" }],
      }),
      "waybook_propose_stay_options existingGroupId",
    );
    const appendProposal = appended.trip.proposals?.find((item) => item.id === appended.proposalId);
    assert.ok(appendProposal);
    assert.equal(
      appendProposal.actions.some(
        (action) => action.op === "entry.add" && action.entry.kind === "group",
      ),
      false,
    );
    const childStays = appendProposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "stay",
    );
    assert.equal(childStays.length, 2);
    assert.equal(childStays[0].entry.parentId, ENTRY_ID);
    assert.equal(childStays[1].entry.parentId, ENTRY_ID);

    // Non-group existingGroupId is rejected.
    const badGroup = await callTool(api, "waybook_propose_stay_options", {
      tripId: created.trip.id,
      revision: appended.revision,
      dayId: DAY_ID,
      existingGroupId: "missing-group",
      options: [{ name: "Nope" }],
    });
    assert.equal(badGroup.isError, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_propose_flight_options formats titles, stops, airport places and choice groups", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Flight Hunt", currency: "AUD" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Sydney Airport (SYD)", lat: -33.9399, lon: 151.1753 },
          },
          { op: "day.add", day: { id: DAY_ID, title: "Fly to London", date: "2026-06-01" } },
        ],
      }),
      "waybook_apply_batch setup",
    );

    const proposed = toolData<{
      revision: number;
      proposalId: string;
      optionCount: number;
      reusedPlaces: number;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_flight_options", {
        tripId: created.trip.id,
        revision: setup.revision,
        dayId: DAY_ID,
        includeTrip: true,
        options: [
          {
            flightNumber: "QF1",
            fromName: "Sydney Airport",
            fromCode: "SYD",
            fromLat: -33.9399,
            fromLon: 151.1753,
            toName: "London Heathrow",
            toCode: "LHR",
            toLat: 51.47,
            toLon: -0.4543,
            date: "2026-06-01",
            departTime: "15:55",
            departZone: "Australia/Sydney",
            arriveDate: "2026-06-02",
            arriveTime: "06:35",
            arriveZone: "Europe/London",
            durationMin: 1420,
            stops: 1,
            costMinor: 240000,
            costCurrency: "AUD",
            bookingUrl: "https://example.com/qf1",
            note: "Via SIN",
          },
          {
            fromName: "Sydney Airport (SYD)",
            fromCode: "SYD",
            toName: "Paris Charles de Gaulle",
            toCode: "CDG",
            stops: 0,
            recommended: true,
          },
        ],
      }),
      "waybook_propose_flight_options",
    );
    assert.equal(proposed.optionCount, 2);
    // SYD reused on both options (2)
    assert.equal(proposed.reusedPlaces, 2);
    const proposal = proposed.trip.proposals?.find((item) => item.id === proposed.proposalId);
    assert.ok(proposal);
    const groupAction = proposal.actions.find(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "group",
    );
    assert.ok(groupAction);
    const legActions = proposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "leg",
    );
    assert.equal(legActions.length, 2);
    assert.equal(legActions[0].entry.title, "QF1 · SYD → LHR");
    assert.equal(legActions[0].entry.mode, "flight");
    assert.equal(legActions[0].entry.number, "QF1");
    assert.equal(legActions[0].entry.placeId, PLACE_ID);
    assert.equal(legActions[0].entry.note, "1 stop · Via SIN");
    assert.equal(legActions[0].entry.source, "https://example.com/qf1");
    assert.equal(legActions[1].entry.title, "Direct · SYD → CDG");
    assert.equal(legActions[1].entry.note, "Direct");
    assert.equal(groupAction.entry.activeOptionId, legActions[1].entry.id);
    const placeAdds = proposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "place.add" }> =>
        action.op === "place.add",
    );
    assert.deepEqual(
      placeAdds.map((action) => action.place.name),
      ["London Heathrow (LHR)", "Paris Charles de Gaulle (CDG)"],
    );

    // Single flight option adds directly without creating a group.
    const single = toolData<{ revision: number; proposalId: string; trip: Trip }>(
      await callTool(api, "waybook_propose_flight_options", {
        tripId: created.trip.id,
        revision: proposed.revision,
        dayId: DAY_ID,
        includeTrip: true,
        options: [
          {
            airline: "Air France",
            flightNumber: "AF168",
            fromName: "Paris",
            toName: "Tokyo",
            stops: 0,
          },
        ],
      }),
      "waybook_propose_flight_options single",
    );
    const singleProp = single.trip.proposals?.find((item) => item.id === single.proposalId);
    assert.ok(singleProp);
    assert.equal(
      singleProp.actions.some(
        (action) => action.op === "entry.add" && action.entry.kind === "group",
      ),
      false,
    );
    const singleLeg = singleProp.actions.find(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "leg",
    );
    assert.equal(singleLeg?.entry.title, "Air France AF168 · Paris → Tokyo");
    assert.equal(singleLeg?.entry.note, "Direct");

    // Verify offline airport resolution fills coords & IANA zones for SYD → CDG.
    const offline = toolData<{ revision: number; proposalId: string; trip: Trip }>(
      await callTool(api, "waybook_propose_flight_options", {
        tripId: created.trip.id,
        revision: single.revision,
        dayId: DAY_ID,
        includeTrip: true,
        options: [
          {
            fromName: "Sydney",
            fromCode: "SYD",
            toName: "Paris",
            toCode: "CDG",
            stops: 1,
          },
        ],
      }),
      "waybook_propose_flight_options offline airports",
    );
    const offlineProp = offline.trip.proposals?.find((item) => item.id === offline.proposalId);
    assert.ok(offlineProp);
    const offlineLeg = offlineProp.actions.find(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add" && action.entry.kind === "leg",
    );
    assert.equal(offlineLeg?.entry.zone, "Australia/Sydney");
    assert.equal(offlineLeg?.entry.endZone, "Europe/Paris");
    const cdgPlace = offlineProp.actions.find(
      (action): action is Extract<Batch["actions"][number], { op: "place.add" }> =>
        action.op === "place.add" && action.place.name.includes("(CDG)"),
    );
    assert.ok(cdgPlace, "Expected CDG place.add action");
    assert.ok(
      typeof cdgPlace.place.lat === "number" && typeof cdgPlace.place.lon === "number",
      "Expected CDG lat/lon numbers",
    );
    assert.ok(Math.abs(cdgPlace.place.lat - 49.0097) < 0.05);
    assert.ok(Math.abs(cdgPlace.place.lon - 2.5479) < 0.05);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_propose_places dedupes places, defaults isIdea, and enriches search_places + get_gaps", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    api.fetchImpl = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        features: [
          {
            geometry: { coordinates: [135.7851, 34.9949] },
            properties: {
              osm_type: "N",
              osm_id: 100,
              name: "Kiyomizu Temple",
              country: "Japan",
            },
          },
          {
            geometry: { coordinates: [135.67, 35.017] },
            properties: {
              osm_type: "N",
              osm_id: 200,
              name: "Arashiyama Bamboo Grove",
              country: "Japan",
            },
          },
        ],
      }),
    });

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Places & Gaps" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Kiyomizu-dera", lat: 34.9949, lon: 135.785 },
          },
          {
            op: "place.add",
            place: { id: PLACE_TWO_ID, name: "Tokyo Station", lat: 35.6812, lon: 139.7671 },
          },
          { op: "day.add", day: { id: DAY_ID, title: "Day 1 · Kyoto", date: "2026-04-01" } },
          { op: "day.add", day: { id: DAY_TWO_ID, title: "Day 2 · Tokyo", date: "2026-04-02" } },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Morning temple",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "visit",
              title: "Arrive Tokyo",
              dayId: DAY_TWO_ID,
              placeId: PLACE_TWO_ID,
            },
          },
        ],
      }),
      "waybook_apply_batch setup",
    );

    // search_places annotates both local and nearby remote matches with existingPlaceId.
    const searched = toolData<{
      results: Array<{ name: string; origin: string; existingPlaceId?: string }>;
    }>(
      await callTool(api, "waybook_search_places", {
        tripId: created.trip.id,
        query: "Kiyomizu",
      }),
      "waybook_search_places existingPlaceId",
    );
    const localHit = searched.results.find((item) => item.origin === "local");
    const remoteMatch = searched.results.find((item) => item.name === "Kiyomizu Temple");
    const remoteFresh = searched.results.find((item) => item.name === "Arashiyama Bamboo Grove");
    assert.equal(localHit?.existingPlaceId, PLACE_ID);
    assert.equal(remoteMatch?.existingPlaceId, PLACE_ID);
    assert.equal(remoteFresh?.existingPlaceId, undefined);

    // get_gaps enriches missing-stay and missing-leg with context.
    const gaps = toolData<{
      items: Array<{
        kind: string;
        context?: {
          dayId?: string;
          dayTitle?: string;
          date?: string;
          fromPlace?: string;
          toPlace?: string;
        };
      }>;
    }>(
      await callTool(api, "waybook_get_gaps", { tripId: created.trip.id, filter: "gaps" }),
      "waybook_get_gaps context",
    );
    const stayGap = gaps.items.find((gap) => gap.kind === "missing-stay");
    const legGap = gaps.items.find((gap) => gap.kind === "missing-leg");
    assert.deepEqual(stayGap?.context, {
      dayId: DAY_ID,
      dayTitle: "Day 1 · Kyoto",
      date: "2026-04-01",
    });
    assert.deepEqual(legGap?.context, {
      dayId: DAY_TWO_ID,
      date: "2026-04-02",
      fromPlace: "Kiyomizu-dera",
      toPlace: "Tokyo Station",
    });

    // propose_places without dayId goes to Loose thoughts with isIdea: true and dedupes existing places.
    const loose = toolData<{
      revision: number;
      proposalId: string;
      addedPlaces: number;
      reusedPlaces: number;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_places", {
        tripId: created.trip.id,
        revision: setup.revision,
        includeTrip: true,
        places: [
          { name: "kiyomizu-dera", kind: "visit" },
          {
            name: "Nishiki Market",
            kind: "meal",
            lat: 35.005,
            lon: 135.7649,
            bookingUrl: "https://example.com/nishiki",
          },
        ],
      }),
      "waybook_propose_places loose",
    );
    assert.equal(loose.addedPlaces, 1);
    assert.equal(loose.reusedPlaces, 1);
    const looseProp = loose.trip.proposals?.find((item) => item.id === loose.proposalId);
    assert.ok(looseProp);
    const looseEntries = looseProp.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add",
    );
    assert.equal(looseEntries[0].entry.placeId, PLACE_ID);
    assert.equal(looseEntries[0].entry.isIdea, true);
    assert.equal(looseEntries[0].entry.dayId, undefined);
    assert.equal(looseEntries[1].entry.kind, "meal");
    assert.equal(looseEntries[1].entry.isIdea, true);
    assert.equal(looseEntries[1].entry.source, "https://example.com/nishiki");

    // propose_places with dayId and explicit time defaults isIdea off; untimed stays an idea.
    const scheduled = toolData<{ revision: number; proposalId: string; trip: Trip }>(
      await callTool(api, "waybook_propose_places", {
        tripId: created.trip.id,
        revision: loose.revision,
        dayId: DAY_ID,
        includeTrip: true,
        places: [
          { name: "Timed Lunch", kind: "meal", time: "12:30", durationMin: 60 },
          { name: "Flexible Note", kind: "note" },
        ],
      }),
      "waybook_propose_places scheduled",
    );
    const schedProp = scheduled.trip.proposals?.find((item) => item.id === scheduled.proposalId);
    assert.ok(schedProp);
    const schedEntries = schedProp.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "entry.add" }> =>
        action.op === "entry.add",
    );
    assert.equal(schedEntries[0].entry.isIdea, undefined);
    assert.equal(schedEntries[0].entry.time, "12:30");
    assert.equal(schedEntries[1].entry.isIdea, true);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Bundle A MCP tools export .ics/.gpx and serve offline country guides read-only.
test("bundle A read-only MCP tools export ics/gpx and return country guides", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const listResponse = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
      },
      api,
    )) as {
      result: {
        tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
      };
    };
    const tools = listResponse.result.tools;
    assert.equal(tools.length, 53);
    for (const name of [
      "waybook_export_ics",
      "waybook_export_gpx",
      "waybook_get_country_guide",
      "waybook_get_expenses",
      "waybook_get_passport",
    ]) {
      const def = tools.find((tool) => tool.name === name);
      assert.ok(def, `missing tool ${name}`);
      assert.equal(def.annotations?.readOnlyHint, true, `${name} should be read-only`);
    }

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", {
        title: "Paris to Istanbul",
        currency: "EUR",
        startDate: "2027-05-01",
      }),
      "waybook_create_trip",
    );
    toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          { op: "trip.edit", fields: { startDate: "2027-05-01" } },
          { op: "day.add", day: { id: "d1", title: "Paris", date: "2027-05-01" } },
          { op: "place.add", place: { id: "p1", name: "Louvre", lat: 48.8606, lon: 2.3376 } },
          {
            op: "entry.add",
            entry: {
              id: "e1",
              kind: "visit",
              title: "Louvre",
              dayId: "d1",
              placeId: "p1",
              time: "10:00",
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );

    const icsRes = toolData<{ filename: string; eventCount: number; ics: string }>(
      await callTool(api, "waybook_export_ics", { tripId: created.trip.id }),
      "waybook_export_ics",
    );
    assert.equal(icsRes.filename, "paris-to-istanbul.ics");
    assert.equal(icsRes.eventCount, 1);
    assert.match(icsRes.ics, /BEGIN:VCALENDAR/);

    const gpxRes = toolData<{ filename: string; waypointCount: number; gpx: string }>(
      await callTool(api, "waybook_export_gpx", { tripId: created.trip.id }),
      "waybook_export_gpx",
    );
    assert.equal(gpxRes.filename, "paris-to-istanbul.gpx");
    assert.equal(gpxRes.waypointCount, 1);
    assert.match(gpxRes.gpx, /<gpx /);

    const guideTrip = toolData<{ countries: Array<{ code: string }> }>(
      await callTool(api, "waybook_get_country_guide", { tripId: created.trip.id }),
      "waybook_get_country_guide trip",
    );
    assert.ok(guideTrip.countries.some((c) => c.code === "FR"));

    const guideLookup = toolData<{ country: { code: string; name: string } | null }>(
      await callTool(api, "waybook_get_country_guide", { country: "Japan" }),
      "waybook_get_country_guide lookup",
    );
    assert.equal(guideLookup.country?.code, "JP");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Bundle B MCP tools: route optimization proposal, readiness radar/daylight, and reality check.
test("bundle B MCP tools optimize day routes, return readiness, and run reality checks", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const listResponse = (await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
      },
      api,
    )) as {
      result: {
        tools: Array<{
          name: string;
          annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        }>;
      };
    };
    const tools = listResponse.result.tools;
    assert.equal(tools.length, 53);
    for (const tool of tools) {
      assert.equal(typeof tool.annotations?.readOnlyHint, "boolean", `${tool.name} readOnlyHint`);
      assert.equal(
        typeof tool.annotations?.destructiveHint,
        "boolean",
        `${tool.name} destructiveHint`,
      );
    }

    const optTool = tools.find((tool) => tool.name === "waybook_optimize_day_route");
    assert.ok(optTool);
    assert.equal(optTool.annotations?.readOnlyHint, false);
    assert.equal(optTool.annotations?.destructiveHint, false);

    const proposeChecklistTool = tools.find((tool) => tool.name === "waybook_propose_checklist");
    assert.ok(proposeChecklistTool);
    assert.equal(proposeChecklistTool.annotations?.readOnlyHint, false);
    assert.equal(proposeChecklistTool.annotations?.destructiveHint, false);

    for (const name of ["waybook_get_readiness", "waybook_reality_check"]) {
      const def = tools.find((tool) => tool.name === name);
      assert.ok(def, `missing tool ${name}`);
      assert.equal(def.annotations?.readOnlyHint, true, `${name} should be read-only`);
    }

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", {
        title: "Paris Zigzag",
        currency: "EUR",
        startDate: "2027-05-03",
      }),
      "waybook_create_trip",
    );
    toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          { op: "trip.edit", fields: { startDate: "2027-05-03" } },
          { op: "day.add", day: { id: "d1", title: "Day 1", date: "2027-05-03" } }, // Monday
          {
            op: "place.add",
            place: {
              id: "p-stay",
              name: "Marais Hotel",
              lat: 48.8566,
              lon: 2.3522,
            },
          },
          {
            op: "place.add",
            place: {
              id: "p-eiffel",
              name: "Eiffel Tower",
              lat: 48.8584,
              lon: 2.2945,
            },
          },
          {
            op: "place.add",
            place: {
              id: "p-louvre",
              name: "Louvre Museum",
              lat: 48.8606,
              lon: 2.3376,
              closedDays: [1],
            },
          },
          {
            op: "place.add",
            place: {
              id: "p-bastille",
              name: "Bastille",
              lat: 48.8531,
              lon: 2.3692,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "e-stay",
              kind: "stay",
              title: "Marais Hotel",
              dayId: "d1",
              placeId: "p-stay",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "e-eiffel",
              kind: "visit",
              title: "Eiffel Tower",
              dayId: "d1",
              placeId: "p-eiffel",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "e-bastille",
              kind: "visit",
              title: "Bastille",
              dayId: "d1",
              placeId: "p-bastille",
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "e-louvre",
              kind: "visit",
              title: "Louvre Museum",
              dayId: "d1",
              placeId: "p-louvre",
            },
          },
          {
            op: "checklist.add",
            item: {
              id: "chk-1",
              text: "Passport",
              category: "packing",
              done: false,
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );

    const optRes = toolData<{
      optimized: boolean;
      proposed: boolean;
      proposalId?: string;
      savedKm: number;
    }>(
      await callTool(api, "waybook_optimize_day_route", {
        tripId: created.trip.id,
        dayId: "d1",
        propose: true,
      }),
      "waybook_optimize_day_route",
    );
    assert.equal(optRes.optimized, true);
    assert.equal(optRes.proposed, true);
    assert.ok(optRes.proposalId);
    assert.ok(optRes.savedKm > 0);

    const readinessRes = toolData<{
      bookingRadar: Array<{ title: string }>;
      checklist: Array<{ id: string }>;
      daylightByDay: Array<{ dayId: string; daylight: { sunriseLabel: string } }>;
    }>(
      await callTool(api, "waybook_get_readiness", {
        tripId: created.trip.id,
        todayIso: "2027-04-01",
      }),
      "waybook_get_readiness",
    );
    assert.ok(readinessRes.bookingRadar.some((item) => item.title.includes("Louvre")));
    assert.equal(readinessRes.checklist.length, 1);
    assert.equal(readinessRes.daylightByDay.length, 1);
    assert.match(readinessRes.daylightByDay[0].daylight.sunriseLabel, /^\d{2}:\d{2}$/);

    const realityRes = toolData<{
      summary: { closedDays: number; unverified: number };
      issues: Array<{ kind: string }>;
    }>(
      await callTool(api, "waybook_reality_check", {
        tripId: created.trip.id,
        todayIso: "2027-04-01",
      }),
      "waybook_reality_check",
    );
    assert.equal(realityRes.summary.closedDays, 1);
    assert.ok(realityRes.issues.some((issue) => issue.kind === "closed-day"));
    assert.ok(realityRes.summary.unverified >= 2);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("query_summary surfaces readiness and daylight, get_readiness suggests missing items, and propose_checklist deduplicates and applies", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", {
        title: "Kyoto Readiness Trip",
        currency: "JPY",
        startDate: "2027-05-03",
      }),
      "waybook_create_trip",
    );
    const applied = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "trip.edit",
            fields: {
              startDate: "2027-05-03",
              fieldCard: {
                category: "allergy",
                headline: "Severe peanut allergy",
                detail: "Carry EpiPen",
              },
            },
          },
          { op: "day.add", day: { id: "d1", title: "Kyoto", date: "2027-05-03" } },
          {
            op: "place.add",
            place: {
              id: "p-museum",
              name: "Kyoto National Museum",
              lat: 34.99,
              lon: 135.773,
              closedDays: [1],
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "e-museum",
              kind: "visit",
              title: "Kyoto National Museum",
              dayId: "d1",
              placeId: "p-museum",
            },
          },
          {
            op: "checklist.add",
            item: {
              id: "prep-existing",
              text: "Check passport validity (6-month rule)",
              category: "prep",
              done: true,
            },
          },
          {
            op: "checklist.add",
            item: {
              id: "pack-existing",
              text: "Tops / shirts",
              category: "packing",
              done: false,
            },
          },
        ],
      }),
      "waybook_apply_batch",
    );

    const optRes = toolData<{ revision: number }>(
      await callTool(api, "waybook_propose_places", {
        tripId: created.trip.id,
        revision: applied.revision,
        dayId: "d1",
        places: [{ name: "Fushimi Inari", lat: 34.9671, lon: 135.7727 }],
      }),
      "waybook_propose_places",
    );

    const summary = toolData<{
      days: Array<{ id: string; daylight?: { sunriseLabel: string; sunsetLabel: string } }>;
      readiness: {
        bookingRadar: {
          total: number;
          overdue: number;
          urgent: number;
          soon: number;
          upcoming: number;
          undated: number;
          items: unknown[];
        };
        checklist: {
          total: number;
          done: number;
          remaining: number;
          byCategory: {
            booking: { total: number; done: number };
            prep: { total: number; done: number };
            packing: { total: number; done: number };
          };
        };
        realityCheck: {
          summary: { closedDays: number };
          conflicts: Array<{ kind: string; severity: string }>;
        };
        hasFieldCard: boolean;
        pendingProposalCount: number;
      };
    }>(
      await callTool(api, "waybook_query_summary", { tripId: created.trip.id }),
      "waybook_query_summary",
    );
    assert.ok(summary.days[0].daylight);
    assert.match(summary.days[0].daylight.sunriseLabel, /^\d{2}:\d{2}$/);
    assert.match(summary.days[0].daylight.sunsetLabel, /^\d{2}:\d{2}$/);
    assert.equal(summary.readiness.checklist.total, 2);
    assert.equal(summary.readiness.checklist.done, 1);
    assert.equal(summary.readiness.checklist.remaining, 1);
    assert.deepEqual(summary.readiness.checklist.byCategory, {
      booking: { total: 0, done: 0 },
      prep: { total: 1, done: 1 },
      packing: { total: 1, done: 0 },
    });
    assert.equal(summary.readiness.realityCheck.summary.closedDays, 1);
    assert.ok(summary.readiness.realityCheck.conflicts.some((c) => c.kind === "closed-day"));
    assert.equal(summary.readiness.hasFieldCard, true);
    assert.equal(summary.readiness.pendingProposalCount, 1);

    const readiness = toolData<{
      checklistSummary: {
        total: number;
        done: number;
        remaining: number;
        byCategory: {
          booking: { total: number; done: number };
          prep: { total: number; done: number };
          packing: { total: number; done: number };
        };
      };
      suggestedPrepItems: Array<{ text: string; category: string }>;
      suggestedPackingItems: Array<{ text: string; category: string }>;
      fieldCard: { category: string; headline: string } | null;
    }>(
      await callTool(api, "waybook_get_readiness", {
        tripId: created.trip.id,
        todayIso: "2027-04-01",
      }),
      "waybook_get_readiness",
    );
    assert.equal(readiness.checklistSummary.total, 2);
    assert.equal(readiness.checklistSummary.done, 1);
    assert.equal(readiness.checklistSummary.remaining, 1);
    assert.ok(readiness.suggestedPrepItems.length > 0);
    assert.ok(
      !readiness.suggestedPrepItems.some((item) => item.text.toLowerCase().includes("passport")),
    );
    assert.ok(readiness.suggestedPackingItems.length > 0);
    assert.ok(
      !readiness.suggestedPackingItems.some((item) => item.text.toLowerCase() === "tops / shirts"),
    );
    assert.equal(readiness.fieldCard?.category, "allergy");
    assert.equal(readiness.fieldCard?.headline, "Severe peanut allergy");

    const proposed = toolData<{
      revision: number;
      proposed: boolean;
      proposalId: string;
      addedCount: number;
      skippedDuplicates: number;
    }>(
      await callTool(api, "waybook_propose_checklist", {
        tripId: created.trip.id,
        revision: optRes.revision,
        title: "Kyoto extras",
        rationale: "Add missing essentials and skip duplicates",
        items: [
          { text: "  TOPS / SHIRTS ", category: "packing" },
          { text: "Rain jacket", category: "packing", quantity: 1, note: "May showers" },
          { text: "Book Shinkansen seat", category: "booking", dueDate: "2027-04-03" },
          { text: "Rain jacket", category: "packing" },
        ],
      }),
      "waybook_propose_checklist",
    );
    assert.equal(proposed.proposed, true);
    assert.equal(proposed.addedCount, 2);
    assert.equal(proposed.skippedDuplicates, 2);
    assert.ok(proposed.proposalId);

    const allDupes = toolData<{
      revision: number;
      proposed: boolean;
      addedCount: number;
      skippedDuplicates: number;
    }>(
      await callTool(api, "waybook_propose_checklist", {
        tripId: created.trip.id,
        revision: proposed.revision,
        items: [{ text: "tops / shirts", category: "packing" }],
      }),
      "waybook_propose_checklist all duplicates",
    );
    assert.equal(allDupes.proposed, false);
    assert.equal(allDupes.addedCount, 0);
    assert.equal(allDupes.skippedDuplicates, 1);
    assert.equal(allDupes.revision, proposed.revision);

    const agent = createAgent(api.store);
    const accepted = await agent.acceptProposal(
      created.trip.id,
      proposed.revision,
      proposed.proposalId,
    );
    assert.equal(accepted.checklist?.length, 4);
    assert.ok(
      accepted.checklist?.some(
        (item) => item.id.startsWith("pack-") && item.text === "Rain jacket",
      ),
    );
    assert.ok(
      accepted.checklist?.some(
        (item) => item.id.startsWith("book-") && item.text === "Book Shinkansen seat",
      ),
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_propose_stay_options auto-geocodes in city context, rejects >50km mismatches, and skips Photon when coords supplied", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const queries: string[] = [];
    api.fetchImpl = async (url) => {
      const parsed = new URL(url);
      const query = parsed.searchParams.get("q") ?? "";
      queries.push(query);
      if (/Hotel Adlon/i.test(query)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [13.3801, 52.5161] },
                properties: {
                  osm_type: "W",
                  osm_id: 1,
                  name: "Hotel Adlon Kempinski",
                  street: "Unter den Linden",
                  housenumber: "77",
                  city: "Berlin",
                  country: "Germany",
                },
              },
            ],
          }),
        };
      }
      if (/Faraway Inn/i.test(query)) {
        // Wrong-city match > 50 km away (Munich instead of Berlin) must be rejected.
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [11.582, 48.1351] },
                properties: {
                  osm_type: "N",
                  osm_id: 2,
                  name: "Faraway Inn",
                  city: "Munich",
                  country: "Germany",
                },
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ features: [] }),
      };
    };

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Berlin Auto-Geo", currency: "EUR" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Brandenburg Gate", lat: 52.5163, lon: 13.3777 },
          },
          { op: "day.add", day: { id: DAY_ID, title: "Day 1 · Berlin", date: "2026-06-01" } },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Morning walk",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
        ],
      }),
      "waybook_apply_batch setup",
    );

    // Explicit coordinates must NOT trigger Photon.
    const explicit = toolData<{
      revision: number;
      unlocatedPlaces?: Array<{ id: string; name: string }>;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_stay_options", {
        tripId: created.trip.id,
        revision: setup.revision,
        dayId: DAY_ID,
        includeTrip: true,
        options: [{ name: "Explicit Hotel", lat: 52.52, lon: 13.405 }],
      }),
      "waybook_propose_stay_options explicit",
    );
    assert.equal(queries.length, 0);
    assert.equal(explicit.unlocatedPlaces, undefined);

    // Missing coordinates trigger city-aware auto-geocoding; >50km wrong-city match is reported unlocated.
    const auto = toolData<{
      revision: number;
      proposalId: string;
      unlocatedPlaces?: Array<{ id: string; name: string }>;
      unlocatedNote?: string;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_stay_options", {
        tripId: created.trip.id,
        revision: explicit.revision,
        dayId: DAY_ID,
        includeTrip: true,
        options: [{ name: "Hotel Adlon Kempinski" }, { name: "Faraway Inn" }],
      }),
      "waybook_propose_stay_options auto",
    );
    assert.ok(queries.some((query) => /Hotel Adlon.*Berlin/i.test(query)));
    const proposal = auto.trip.proposals?.find((item) => item.id === auto.proposalId);
    assert.ok(proposal);
    const placeAdds = proposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "place.add" }> =>
        action.op === "place.add",
    );
    const adlon = placeAdds.find((action) => action.place.name === "Hotel Adlon Kempinski");
    const faraway = placeAdds.find((action) => action.place.name === "Faraway Inn");
    assert.ok(adlon);
    assert.equal(adlon.place.lat, 52.5161);
    assert.equal(adlon.place.lon, 13.3801);
    assert.ok(adlon.place.address && adlon.place.address.includes("Berlin"));
    assert.ok(faraway);
    assert.equal(faraway.place.lat, undefined);
    assert.equal(faraway.place.lon, undefined);
    assert.deepEqual(auto.unlocatedPlaces, [{ id: faraway.place.id, name: "Faraway Inn" }]);
    assert.ok(auto.unlocatedNote);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_propose_places auto-geocodes missing coords and reports unresolved places", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    api.fetchImpl = async (url) => {
      const query = new URL(url).searchParams.get("q") ?? "";
      if (/Cafe Central/i.test(query)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [16.3653, 48.2104] },
                properties: {
                  osm_type: "N",
                  osm_id: 10,
                  name: "Cafe Central",
                  street: "Herrengasse",
                  housenumber: "14",
                  city: "Vienna",
                  country: "Austria",
                },
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    };

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Vienna Spots" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "St. Stephen's Cathedral", lat: 48.2082, lon: 16.3738 },
          },
          { op: "day.add", day: { id: DAY_ID, title: "Day 1 · Vienna", date: "2026-07-01" } },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Cathedral",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
        ],
      }),
      "waybook_apply_batch setup",
    );

    const proposed = toolData<{
      revision: number;
      proposalId: string;
      unlocatedPlaces?: Array<{ id: string; name: string }>;
      unlocatedNote?: string;
      trip: Trip;
    }>(
      await callTool(api, "waybook_propose_places", {
        tripId: created.trip.id,
        revision: setup.revision,
        dayId: DAY_ID,
        includeTrip: true,
        places: [
          { name: "Cafe Central", kind: "meal" },
          { name: "Mystery Secret Door", kind: "visit" },
        ],
      }),
      "waybook_propose_places auto",
    );

    const proposal = proposed.trip.proposals?.find((item) => item.id === proposed.proposalId);
    assert.ok(proposal);
    const placeAdds = proposal.actions.filter(
      (action): action is Extract<Batch["actions"][number], { op: "place.add" }> =>
        action.op === "place.add",
    );
    const cafe = placeAdds.find((action) => action.place.name === "Cafe Central");
    const mystery = placeAdds.find((action) => action.place.name === "Mystery Secret Door");
    assert.equal(cafe?.place.lat, 48.2104);
    assert.equal(cafe?.place.lon, 16.3653);
    assert.ok(cafe?.place.address && cafe.place.address.includes("Vienna"));
    assert.equal(mystery?.place.lat, undefined);
    assert.deepEqual(proposed.unlocatedPlaces, [
      { id: mystery?.place.id, name: "Mystery Secret Door" },
    ]);
    assert.ok(proposed.unlocatedNote);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("waybook_locate_places backfills unlocated places atomically, skips located ones, and handles zero matches", async () => {
  const dataDir = await makeTempDir();
  try {
    const api = createMcpApi(dataDir);
    const queries: string[] = [];
    api.fetchImpl = async (url) => {
      const query = new URL(url).searchParams.get("q") ?? "";
      queries.push(query);
      if (/Hotel Sacher/i.test(query)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [16.3694, 48.2039] },
                properties: {
                  osm_type: "W",
                  osm_id: 21,
                  name: "Hotel Sacher Wien",
                  street: "Philharmonikerstraße",
                  housenumber: "4",
                  city: "Vienna",
                  country: "Austria",
                },
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ features: [] }) };
    };

    const listed = (await handleMcpRequest(
      { jsonrpc: "2.0", id: "list-locate", method: "tools/list" },
      api,
    )) as {
      result: {
        tools: Array<{
          name: string;
          annotations?: {
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            openWorldHint?: boolean;
          };
        }>;
      };
    };
    const locateTool = listed.result.tools.find((tool) => tool.name === "waybook_locate_places");
    assert.ok(locateTool, "missing waybook_locate_places");
    assert.equal(locateTool.annotations?.readOnlyHint, false);
    assert.equal(locateTool.annotations?.destructiveHint, false);
    assert.equal(locateTool.annotations?.openWorldHint, true);

    const created = toolData<{ trip: Trip }>(
      await callTool(api, "waybook_create_trip", { title: "Backfill Vienna" }),
      "waybook_create_trip",
    );
    const setup = toolData<{ revision: number }>(
      await callTool(api, "waybook_apply_batch", {
        tripId: created.trip.id,
        revision: created.trip.revision,
        actions: [
          {
            op: "place.add",
            place: { id: PLACE_ID, name: "Vienna Center", lat: 48.2082, lon: 16.3738 },
          },
          {
            op: "place.add",
            place: { id: PLACE_TWO_ID, name: "Hotel Sacher Wien" },
          },
          {
            op: "place.add",
            place: { id: "33333333-3333-4333-8333-333333333399", name: "Unfindable Inn" },
          },
          { op: "day.add", day: { id: DAY_TWO_ID, title: "Transit · Sydney → Vienna" } },
          { op: "day.add", day: { id: DAY_ID, title: "Day 1 · Vienna", date: "2026-07-01" } },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_ID,
              kind: "visit",
              title: "Center walk",
              dayId: DAY_ID,
              placeId: PLACE_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: ENTRY_TWO_ID,
              kind: "stay",
              title: "Hotel Sacher Wien",
              dayId: DAY_ID,
              placeId: PLACE_TWO_ID,
            },
          },
          {
            op: "entry.add",
            entry: {
              id: "44444444-4444-4444-8444-444444444499",
              kind: "stay",
              title: "Unfindable Inn",
              dayId: DAY_ID,
              placeId: "33333333-3333-4333-8333-333333333399",
            },
          },
        ],
      }),
      "waybook_apply_batch setup",
    );

    const summaryBefore = toolData<{
      unlocatedPlaceCount: number;
      days: Array<{ id: string; isTransit?: boolean }>;
    }>(
      await callTool(api, "waybook_query_summary", { tripId: created.trip.id }),
      "waybook_query_summary before",
    );
    assert.equal(summaryBefore.unlocatedPlaceCount, 2);
    assert.equal(summaryBefore.days.find((d) => d.id === DAY_TWO_ID)?.isTransit, true);
    assert.equal(summaryBefore.days.find((d) => d.id === DAY_ID)?.isTransit, undefined);

    const located = toolData<{
      tripId: string;
      revision: number;
      locatedCount: number;
      located: Array<{ placeId: string; lat: number; lon: number; address?: string }>;
      failed: Array<{ placeId: string; name: string }>;
      trip: Trip;
    }>(
      await callTool(api, "waybook_locate_places", {
        tripId: created.trip.id,
        revision: setup.revision,
        includeTrip: true,
      }),
      "waybook_locate_places backfill",
    );
    assert.equal(located.locatedCount, 1);
    assert.equal(located.revision, setup.revision + 1);
    assert.equal(located.located[0].placeId, PLACE_TWO_ID);
    assert.equal(located.located[0].lat, 48.2039);
    assert.equal(located.located[0].lon, 16.3694);
    assert.deepEqual(
      located.failed.map((item) => item.name),
      ["Unfindable Inn"],
    );
    assert.equal(
      queries.some((query) => /Vienna Center/i.test(query)),
      false,
      "already-located places must be skipped",
    );
    const updatedSacher = located.trip.places.find((place) => place.id === PLACE_TWO_ID);
    assert.equal(updatedSacher?.lat, 48.2039);
    assert.equal(updatedSacher?.lon, 16.3694);
    assert.ok(updatedSacher?.address?.includes("Vienna"));

    // Zero matches returns cleanly without bumping revision.
    const second = toolData<{
      revision: number;
      locatedCount: number;
      located: unknown[];
      failed: Array<{ name: string }>;
    }>(
      await callTool(api, "waybook_locate_places", {
        tripId: created.trip.id,
        revision: located.revision,
      }),
      "waybook_locate_places zero matches",
    );
    assert.equal(second.locatedCount, 0);
    assert.equal(second.located.length, 0);
    assert.equal(second.revision, located.revision);
    assert.deepEqual(
      second.failed.map((item) => item.name),
      ["Unfindable Inn"],
    );
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
