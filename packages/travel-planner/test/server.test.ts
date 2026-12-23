// Tests for the local file store undo graphs and the bridge's history,
// checkpoint, fork, checkout, gaps, undo-agent and undo-directory watch paths.
// Each test runs against a fresh temporary data directory.

import assert from "node:assert/strict";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { timelineGaps } from "../src/gaps.ts";
import { createTrip } from "../src/model.ts";
import type { Trip } from "../src/types.ts";
import { createUndoGraph } from "../src/undoTree.ts";
import type { UndoGraph } from "../src/undoTree.ts";
import { createBridgeServer } from "../server/bridge.ts";
import { FileStore } from "../server/fileStore.ts";

const DAY_ONE_ID = "11111111-1111-4111-8111-111111111111";
const DAY_TWO_ID = "22222222-2222-4222-8222-222222222222";
const STAY_ID = "33333333-3333-4333-8333-333333333333";
const SSE_TIMEOUT_MS = 4000;

interface JsonResponse<T> {
  status: number;
  body: T;
}

// Creates a clean temporary data directory for one test.
async function makeTempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "waybook-bridge-test-"));
}

// Sends a fetch request and parses its JSON body with the status code.
async function fetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<JsonResponse<T>> {
  const response = await fetch(url, init);
  const body = (await response.json()) as T;
  return { status: response.status, body };
}

// Builds a JSON POST/PUT request body with the expected content type.
function jsonInit(method: "POST" | "PUT", body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

// FileStore persists undo graphs atomically, notifies subscribers, validates
// ids and shapes, returns null for missing graphs and removes graphs with trips.
test("fileStore persists undo graphs atomically and validates them", async () => {
  const dataDir = await makeTempDir();
  try {
    const store = new FileStore(dataDir);
    const trip = createTrip("Graph trip");
    const graph = createUndoGraph(trip, "user");

    assert.equal(await store.getGraph(trip.id), null);

    let notifications = 0;
    const unsubscribe = store.subscribe(() => {
      notifications += 1;
    });
    await store.putGraph(trip.id, graph);
    unsubscribe();
    assert.equal(notifications, 1);

    const graphPath = path.join(dataDir, "undo", `graph-${trip.id}.json`);
    const raw = await readFile(graphPath, "utf8");
    assert.deepEqual(JSON.parse(raw) as UndoGraph, graph);
    assert.deepEqual(await readdir(path.join(dataDir, "undo")), [
      `graph-${trip.id}.json`,
    ]);

    const reloaded = new FileStore(dataDir);
    assert.deepEqual(await reloaded.getGraph(trip.id), graph);

    await assert.rejects(() => store.getGraph("../evil"), /Invalid trip ID/);
    await assert.rejects(
      () => store.putGraph("../evil", graph),
      /Invalid trip ID/,
    );
    await assert.rejects(
      () => store.putGraph(trip.id, { ...graph, tripId: "other-trip" }),
      /does not match/,
    );
    await assert.rejects(
      () =>
        store.putGraph(trip.id, {
          ...graph,
          nodes: null,
        } as unknown as UndoGraph),
      /shape is invalid/,
    );

    const badJsonId = "bad-json";
    const badShapeId = "bad-shape";
    await writeFile(
      path.join(dataDir, "undo", `graph-${badJsonId}.json`),
      "{",
      "utf8",
    );
    await assert.rejects(() => store.getGraph(badJsonId), /not valid JSON/);
    await mkdir(path.join(dataDir, "undo"), { recursive: true });
    await writeFile(
      path.join(dataDir, "undo", `graph-${badShapeId}.json`),
      JSON.stringify({ ...graph, tripId: badShapeId, branches: null }),
      "utf8",
    );
    await assert.rejects(() => store.getGraph(badShapeId), /shape is invalid/);

    await store.put(trip, null);
    await store.remove(trip.id, trip.revision);
    assert.equal(await store.getGraph(trip.id), null);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

// The bridge exposes undo graph history, checkpoints, forks, revision-checked
// checkout, timeline gaps and agent undo while preserving old endpoints.
test("bridge serves history, checkpoint, fork, checkout, gaps and undo-agent", async () => {
  const dataDir = await makeTempDir();
  const server = createBridgeServer(dataDir, 0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const trip = createTrip("Bridge history trip");
    const created = await fetchJson<{ trip: Trip }>(
      `${base}/api/trips`,
      jsonInit("POST", { trip, expectedRevision: null }),
    );
    assert.equal(created.status, 201);

    const history = await fetchJson<{ graph: UndoGraph }>(
      `${base}/api/trips/${trip.id}/history`,
    );
    assert.equal(history.status, 200);
    assert.equal(history.body.graph.tripId, trip.id);
    assert.equal(history.body.graph.headId, "root");
    assert.equal(history.body.graph.nodes.root.kind, "root");

    const applied = await fetchJson<{ trip: Trip; graph?: UndoGraph }>(
      `${base}/api/trips/${trip.id}/apply`,
      jsonInit("POST", {
        tripId: trip.id,
        revision: trip.revision,
        actions: [
          {
            op: "day.add",
            day: { id: DAY_ONE_ID, title: "Day 1" },
          },
          {
            op: "day.add",
            day: { id: DAY_TWO_ID, title: "Day 2" },
          },
          {
            op: "entry.add",
            entry: {
              id: STAY_ID,
              kind: "stay",
              title: "Ryokan",
              dayId: DAY_TWO_ID,
            },
          },
        ],
      }),
    );
    assert.equal(applied.status, 200);
    assert.equal(applied.body.trip.revision, 2);
    assert.equal(applied.body.trip.days.length, 2);

    const graphAfterApply = await fetchJson<{ graph: UndoGraph }>(
      `${base}/api/trips/${trip.id}/history`,
    );
    assert.equal(graphAfterApply.status, 200);
    assert.equal(graphAfterApply.body.graph.headId, "node-1");
    assert.equal(graphAfterApply.body.graph.nodes["node-1"].kind, "edit");

    const gaps = await fetchJson<{
      gaps: ReturnType<typeof timelineGaps>;
      warnCount: number;
      unbookedCount: number;
    }>(`${base}/api/trips/${trip.id}/gaps`);
    assert.equal(gaps.status, 200);
    const fetchedTrip = await fetchJson<{ trip: Trip }>(
      `${base}/api/trips/${trip.id}`,
    );
    const expectedGaps = timelineGaps(fetchedTrip.body.trip);
    assert.deepEqual(gaps.body.gaps, expectedGaps);
    assert.equal(
      gaps.body.warnCount,
      expectedGaps.filter((gap) => gap.severity === "warn").length,
    );
    assert.equal(
      gaps.body.unbookedCount,
      expectedGaps.filter(
        (gap) => gap.kind === "unbooked-stay" || gap.kind === "unbooked-leg",
      ).length,
    );
    assert.ok(gaps.body.warnCount > 0);
    assert.equal(gaps.body.unbookedCount, 1);

    const checkpoint = await fetchJson<{ graph: UndoGraph }>(
      `${base}/api/trips/${trip.id}/checkpoint`,
      jsonInit("POST", {
        label: "Booked plan",
        author: "agent",
        authorLabel: "Test agent",
      }),
    );
    assert.equal(checkpoint.status, 200);
    const checkpointId = checkpoint.body.graph.headId;
    assert.equal(checkpoint.body.graph.nodes[checkpointId].kind, "checkpoint");
    assert.equal(
      checkpoint.body.graph.nodes[checkpointId].label,
      "Booked plan",
    );

    const fork = await fetchJson<{ graph: UndoGraph }>(
      `${base}/api/trips/${trip.id}/fork`,
      jsonInit("POST", {
        name: "Alt plan",
        fromNodeId: checkpointId,
        author: "agent",
        authorLabel: "Test agent",
      }),
    );
    assert.equal(fork.status, 200);
    assert.ok(Object.hasOwn(fork.body.graph.branches, "Alt plan"));
    assert.equal(fork.body.graph.headId, fork.body.graph.branches["Alt plan"]);

    const duplicateFork = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/fork`,
      jsonInit("POST", { name: "Alt plan" }),
    );
    assert.equal(duplicateFork.status, 409);

    const checkout = await fetchJson<{ trip: Trip; graph: UndoGraph }>(
      `${base}/api/trips/${trip.id}/checkout`,
      jsonInit("POST", {
        revision: 2,
        nodeId: "root",
        author: "agent",
        authorLabel: "Test agent",
      }),
    );
    assert.equal(checkout.status, 200);
    assert.equal(checkout.body.trip.revision, 3);
    assert.equal(checkout.body.trip.days.length, 0);
    assert.equal(checkout.body.graph.headId, "root");

    const staleCheckout = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/checkout`,
      jsonInit("POST", { revision: 1, nodeId: "root" }),
    );
    assert.equal(staleCheckout.status, 409);

    const unknownNode = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/checkout`,
      jsonInit("POST", { revision: 3, nodeId: "bogus" }),
    );
    assert.equal(unknownNode.status, 400);

    // No agent edit exists on the root branch, so undo-agent rejects cleanly.
    const noAgentUndo = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/undo-agent`,
      jsonInit("POST", { revision: 3 }),
    );
    assert.equal(noAgentUndo.status, 400);
    assert.match(noAgentUndo.body.error, /No agent edits/i);

    const missingLabel = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/checkpoint`,
      jsonInit("POST", { author: "agent" }),
    );
    assert.equal(missingLabel.status, 400);

    const wrongMethod = await fetchJson<{ error: string }>(
      `${base}/api/trips/${trip.id}/checkpoint`,
    );
    assert.equal(wrongMethod.status, 405);

    const missingTrip = await fetchJson<{ error: string }>(
      `${base}/api/trips/does-not-exist/history`,
    );
    assert.equal(missingTrip.status, 404);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dataDir, { recursive: true, force: true });
  }
});

// Regression test: POST /api/trips/:id/undo-agent calls undoLastAgent(),
// skipping intervening user edits and restoring the snapshot before the latest
// agent edit (instead of calling plain undo()).
test("bridge undo-agent skips user edits and undoes the latest agent edit", async () => {
  const dataDir = await makeTempDir();
  const server = createBridgeServer(dataDir, 0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const store = new FileStore(dataDir);
    const { createAgent } = await import("../src/agent.ts");
    const agent = createAgent(store);
    const baseTrip = await agent.create("Original");
    const afterAgent = await agent.apply(
      {
        tripId: baseTrip.id,
        revision: baseTrip.revision,
        actions: [{ op: "trip.edit", fields: { title: "Agent title" } }],
      },
      { author: "agent", authorLabel: "Claude Code" },
    );
    const afterUser = await agent.apply(
      {
        tripId: baseTrip.id,
        revision: afterAgent.revision,
        actions: [{ op: "trip.edit", fields: { title: "User title" } }],
      },
      { author: "user", authorLabel: "Sam" },
    );
    assert.equal(afterUser.revision, 3);

    const undone = await fetchJson<{ trip: Trip; graph: UndoGraph }>(
      `${base}/api/trips/${baseTrip.id}/undo-agent`,
      jsonInit("POST", { revision: afterUser.revision }),
    );
    assert.equal(undone.status, 200);
    assert.equal(undone.body.trip.revision, 4);
    assert.equal(undone.body.trip.title, "Original");
    assert.equal(undone.body.graph.headId, "root");
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dataDir, { recursive: true, force: true });
  }
});

// The bridge watches the undo directory and pushes trip-changed SSE frames
// when a graph write, checkpoint or branch change lands on disk.
test("bridge emits trip-changed SSE events for undo graph writes", async () => {
  const dataDir = await makeTempDir();
  const server = createBridgeServer(dataDir, 0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const store = new FileStore(dataDir);
    const trip = createTrip("SSE graph trip");
    await store.put(trip, null);
    await store.putGraph(trip.id, createUndoGraph(trip, "user"));

    const abort = new AbortController();
    const sseResponse = await fetch(`${base}/api/events`, {
      signal: abort.signal,
    });
    assert.equal(sseResponse.status, 200);
    assert.ok(sseResponse.body);
    const reader = sseResponse.body.getReader();
    const decoder = new TextDecoder();
    let sseText = "";
    const initial = await reader.read();
    sseText += decoder.decode(initial.value ?? new Uint8Array(), {
      stream: !initial.done,
    });

    const checkpoint = await fetch(
      `${base}/api/trips/${trip.id}/checkpoint`,
      jsonInit("POST", { label: "SSE checkpoint" }),
    );
    assert.equal(checkpoint.status, 200);

    const timeout = setTimeout(() => {
      abort.abort();
    }, SSE_TIMEOUT_MS);
    try {
      while (
        !sseText.includes("event: trip-changed") ||
        !sseText.includes(`graph-${trip.id}.json`)
      ) {
        const chunk = await reader.read();
        if (chunk.done) {
          break;
        }
        sseText += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      clearTimeout(timeout);
    }
    assert.match(sseText, /event: trip-changed/);
    assert.match(sseText, new RegExp(`graph-${trip.id}\\.json`));

    await reader.cancel().catch(() => undefined);
    abort.abort();
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await rm(dataDir, { recursive: true, force: true });
  }
});
