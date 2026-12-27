// Tests for the feature-detected WebMCP adapter. The adapter must probe the
// three draft host surfaces in priority order, register every Waybook tool
// with MCP-compatible execution and error handling, degrade cleanly when the
// browser lacks WebMCP, and unregister every tool via whichever teardown
// mechanism the host exposes.

import assert from "node:assert/strict";
import test from "node:test";

import type {
  WaybookSyncApi,
  WaybookToolMutation,
  WaybookToolDefinition,
} from "../src/toolRegistry.ts";
import { WAYBOOK_TOOLS } from "../src/toolRegistry.ts";
import type { Store } from "../src/store.ts";
import type { Trip } from "../src/types.ts";
import { createMemoryVaultBackend } from "../src/vault.ts";
import { detectWebMcpSurface, registerWaybookWebMcp, type WebMcpSurface } from "../src/webmcp.ts";

const SYNC_TOOL_NAMES = new Set([
  "waybook_enable_sync",
  "waybook_join_trip",
  "waybook_sync_status",
  "waybook_sync_now",
  "waybook_disable_sync",
]);
const NON_SYNC_TOOLS = WAYBOOK_TOOLS.filter((tool) => !SYNC_TOOL_NAMES.has(tool.name));
const EXPECTED_TOOL_COUNT = NON_SYNC_TOOLS.length;
const TRIP_TITLE = "Kyoto in spring";
const MISSING_TRIP_ID = "00000000-0000-4000-8000-000000000000";

interface RegisteredTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  execute: (args: unknown) => Promise<{
    content: Array<{ type: string; text: string }>;
    isError?: boolean;
  }>;
}

// In-memory Store used by adapter execution tests so no IndexedDB is needed.
class MemoryStore implements Store {
  trips = new Map<string, Trip>();
  listeners = new Set<() => void>();

  async list(): Promise<Trip[]> {
    return Array.from(this.trips.values(), (trip) => structuredClone(trip));
  }

  async get(id: string): Promise<Trip> {
    const trip = this.trips.get(id);
    if (!trip) {
      throw new Error(`Unknown trip: ${id}`);
    }
    return structuredClone(trip);
  }

  async put(trip: Trip, expectedRevision: number | null): Promise<void> {
    const current = this.trips.get(trip.id);
    if (expectedRevision === null) {
      if (current) {
        throw new Error(`Trip already exists: ${trip.id}`);
      }
    } else if (!current) {
      throw new Error(`Unknown trip: ${trip.id}`);
    } else if (current.revision !== expectedRevision) {
      throw new Error(`Stale revision: expected ${expectedRevision}, found ${current.revision}`);
    }
    this.trips.set(trip.id, structuredClone(trip));
    for (const listener of this.listeners) {
      listener();
    }
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const current = this.trips.get(id);
    if (!current) {
      throw new Error(`Unknown trip: ${id}`);
    }
    if (current.revision !== expectedRevision) {
      throw new Error(`Stale revision: expected ${expectedRevision}, found ${current.revision}`);
    }
    this.trips.delete(id);
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

// Minimal modern WebMCP host that stores tools and tracks explicit removals.
class FakeHost {
  tools = new Map<string, RegisteredTool>();
  unregistered: string[] = [];

  registerTool(tool: RegisteredTool): void {
    this.tools.set(tool.name, tool);
  }

  unregisterTool(name: string): void {
    this.tools.delete(name);
    this.unregistered.push(name);
  }
}

// Legacy host variant that rejects annotation hints on the first attempt.
class AnnotationsRejectingHost {
  tools = new Map<string, RegisteredTool>();
  annotatedRejections = 0;

  registerTool(tool: RegisteredTool): void {
    if (tool.annotations !== undefined) {
      this.annotatedRejections += 1;
      throw new Error("annotations are not supported by this draft");
    }
    this.tools.set(tool.name, tool);
  }
}

// Host without unregisterTool that returns an AbortController per registration.
class ControllerHost {
  controllers = new Map<string, AbortController>();

  registerTool(tool: RegisteredTool): AbortController {
    const controller = new AbortController();
    this.controllers.set(tool.name, controller);
    return controller;
  }
}

// Host without unregisterTool that returns a disposer function per registration.
class DisposerHost {
  disposed: string[] = [];

  registerTool(tool: RegisteredTool): () => void {
    return () => {
      this.disposed.push(tool.name);
    };
  }
}

// Builds a fake host object accepted as a WebMCP surface.
function makeHost(): { registerTool: (tool: RegisteredTool) => void } {
  const host = new FakeHost();
  return {
    registerTool: (tool: RegisteredTool): void => {
      host.registerTool(tool);
    },
  };
}

// Missing globals and non-host browser objects resolve to the inert handle.
test("unsupported environments return supported false cleanly", () => {
  const missing = detectWebMcpSurface({});
  assert.equal(missing.surface, "none");
  assert.equal(missing.host, null);

  const empty = detectWebMcpSurface({
    document: {},
    window: { toolManager: {} },
    navigator: { modelContext: {} },
  });
  assert.equal(empty.surface, "none");
  assert.equal(empty.host, null);

  const handle = registerWaybookWebMcp({
    store: new MemoryStore(),
    target: {},
  });
  assert.deepEqual(handle.status, {
    supported: false,
    surface: "none",
    registeredCount: 0,
  });
  assert.doesNotThrow(() => {
    handle.unregister();
  });
});

// Detection prefers document.modelContext, then window.toolManager, then the
// legacy navigator.modelContext fallback.
test("detects WebMCP surfaces in draft priority order", () => {
  const documentHost = makeHost();
  const windowHost = makeHost();
  const navigatorHost = makeHost();

  const allPresent = detectWebMcpSurface({
    document: { modelContext: documentHost },
    window: { toolManager: windowHost },
    navigator: { modelContext: navigatorHost },
  });
  assert.equal(allPresent.surface, "document.modelContext");
  assert.equal(allPresent.host, documentHost);

  const windowFallback = detectWebMcpSurface({
    document: { modelContext: {} },
    window: { toolManager: windowHost },
    navigator: { modelContext: navigatorHost },
  });
  assert.equal(windowFallback.surface, "window.toolManager");
  assert.equal(windowFallback.host, windowHost);

  const navigatorFallback = detectWebMcpSurface({
    window: { toolManager: {} },
    navigator: { modelContext: navigatorHost },
  });
  assert.equal(navigatorFallback.surface, "navigator.modelContext");
  assert.equal(navigatorFallback.host, navigatorHost);

  const surfaces: WebMcpSurface[] = [
    allPresent.surface,
    windowFallback.surface,
    navigatorFallback.surface,
  ];
  assert.deepEqual(surfaces, [
    "document.modelContext",
    "window.toolManager",
    "navigator.modelContext",
  ]);
});

// Registers all 22 tools, executes read and mutating tools against an
// in-memory store, fires onMutation, reports errors as MCP isError content,
// and removes every tool on unregister.
test("registers every tool, executes against the store and unregisters all", async () => {
  const store = new MemoryStore();
  const host = new FakeHost();
  const mutations: WaybookToolMutation[] = [];

  const handle = registerWaybookWebMcp({
    store,
    onMutation: (event) => {
      mutations.push(event);
    },
    target: { document: { modelContext: host } },
  });

  assert.equal(handle.status.supported, true);
  assert.equal(handle.status.surface, "document.modelContext");
  assert.equal(handle.status.registeredCount, EXPECTED_TOOL_COUNT);
  assert.equal(handle.status.registeredCount, NON_SYNC_TOOLS.length);
  assert.equal(host.tools.size, EXPECTED_TOOL_COUNT);

  for (const syncToolName of SYNC_TOOL_NAMES) {
    assert.equal(
      host.tools.has(syncToolName),
      false,
      `sync tool ${syncToolName} should be omitted`,
    );
  }

  for (const definition of NON_SYNC_TOOLS) {
    const tool = host.tools.get(definition.name);
    assert.ok(tool, `missing registered tool ${definition.name}`);
    assert.equal(tool.description, definition.description);
    assert.deepEqual(tool.inputSchema, definition.inputSchema);
    const hasAnnotations = hasAnnotationHints(definition);
    assert.equal(tool.annotations === undefined, !hasAnnotations);
    if (hasAnnotations) {
      assert.equal(tool.annotations?.readOnlyHint, definition.readOnlyHint);
      assert.equal(tool.annotations?.consequentialHint, definition.consequentialHint);
      assert.equal(tool.annotations?.destructiveHint, definition.destructiveHint);
      assert.equal(tool.annotations?.openWorldHint, definition.openWorldHint);
    }
  }

  const listTool = host.tools.get("waybook_list_trips");
  assert.ok(listTool);
  const initial = await listTool.execute({});
  assert.equal(initial.isError, undefined);
  assert.equal(initial.content[0].text, '{"count":0,"trips":[]}');
  assert.deepEqual(JSON.parse(initial.content[0].text), {
    count: 0,
    trips: [],
  });

  const createTool = host.tools.get("waybook_create_trip");
  assert.ok(createTool);
  const created = await createTool.execute({ title: TRIP_TITLE });
  assert.equal(created.isError, undefined);
  assert.equal(created.content[0].text.includes("\n"), false);
  const createdPayload = JSON.parse(created.content[0].text) as { trip: { id: string } };
  assert.ok(createdPayload.trip.id);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].toolName, "waybook_create_trip");
  assert.equal(mutations[0].author, "agent");
  assert.ok(mutations[0].tripId);

  for (const huntingToolName of [
    "waybook_propose_stay_options",
    "waybook_propose_flight_options",
    "waybook_propose_places",
  ]) {
    const huntingTool = host.tools.get(huntingToolName);
    assert.ok(huntingTool, `missing ${huntingToolName}`);
    assert.deepEqual(huntingTool.annotations, {
      readOnlyHint: false,
      consequentialHint: false,
      destructiveHint: false,
    });
  }

  const searchTool = host.tools.get("waybook_search_places");
  assert.ok(searchTool);
  assert.equal(searchTool.annotations?.openWorldHint, true);
  assert.equal(searchTool.annotations?.readOnlyHint, true);

  const applyTool = host.tools.get("waybook_apply_batch");
  assert.ok(applyTool);
  const stale = await applyTool.execute({
    tripId: createdPayload.trip.id,
    revision: 99,
    actions: [{ op: "trip.edit", fields: { title: "Stale" } }],
  });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /stale revision/i);
  assert.match(stale.content[0].text, /waybook_query_summary/);

  const afterCreate = await listTool.execute({});
  const listed = JSON.parse(afterCreate.content[0].text) as {
    count: number;
    trips: Array<{ title: string }>;
  };
  assert.equal(listed.count, 1);
  assert.equal(listed.trips.length, 1);
  assert.equal(listed.trips[0].title, TRIP_TITLE);

  const getTool = host.tools.get("waybook_get_trip");
  assert.ok(getTool);
  const failed = await getTool.execute({ tripId: MISSING_TRIP_ID });
  assert.equal(failed.isError, true);
  assert.ok(failed.content[0].text.length > 0);

  handle.unregister();
  assert.equal(host.tools.size, 0);
  assert.equal(host.unregistered.length, EXPECTED_TOOL_COUNT);
  assert.ok(NON_SYNC_TOOLS.every((tool) => host.unregistered.includes(tool.name)));

  handle.unregister();
  assert.equal(host.unregistered.length, EXPECTED_TOOL_COUNT);
});

test("registers sync tools when a sync API is supplied", async () => {
  const host = new FakeHost();
  const fakeSync: WaybookSyncApi = {
    getStatus: () => [],
    joinTrip: async () => ({
      tripId: "t1",
      relayUrl: "https://relay.example",
      state: "connected",
      confirmedSeq: 0,
      pendingCount: 0,
    }),
    enableSync: async () => ({
      tripId: "t1",
      relayUrl: "https://relay.example",
      state: "connected",
      confirmedSeq: 0,
      pendingCount: 0,
      shareLink: "https://waybook.example/#share/t1/key",
    }),
    disableSync: () => {},
    syncNow: async () => [],
  };

  const handle = registerWaybookWebMcp({
    store: new MemoryStore(),
    sync: fakeSync,
    target: { document: { modelContext: host } },
  });

  assert.equal(handle.status.registeredCount, WAYBOOK_TOOLS.length);
  for (const syncToolName of SYNC_TOOL_NAMES) {
    const syncTool = host.tools.get(syncToolName);
    assert.ok(syncTool, `missing sync tool ${syncToolName}`);
    assert.equal(syncTool.annotations?.openWorldHint, true);
  }
  const statusTool = host.tools.get("waybook_sync_status");
  assert.ok(statusTool);
  const statusRes = await statusTool.execute({});
  assert.equal(statusRes.isError, undefined);
  assert.equal(statusRes.content[0].text, '{"count":0,"trips":[]}');
});

test("getOwnerName signs WebMCP mutations as Sam's Browser agent or custom agent", async () => {
  const host = new FakeHost();
  const mutations: WaybookToolMutation[] = [];
  let owner: string | undefined = "Sam";
  registerWaybookWebMcp({
    store: new MemoryStore(),
    getOwnerName: () => owner,
    onMutation: (event) => mutations.push(event),
    target: { document: { modelContext: host } },
  });

  const createTool = host.tools.get("waybook_create_trip");
  assert.ok(createTool);
  const created = await createTool.execute({ title: "WebMCP Identity Trip" });
  const trip = JSON.parse(created.content[0].text) as { trip: Trip; authorLabel: string };
  assert.equal(trip.authorLabel, "Sam's Browser agent");
  assert.equal(mutations[0]?.authorLabel, "Sam's Browser agent");

  const applyTool = host.tools.get("waybook_apply_batch");
  assert.ok(applyTool);
  const edited = await applyTool.execute({
    tripId: trip.trip.id,
    revision: trip.trip.revision,
    agentName: "Copilot",
    actions: [{ op: "trip.edit", fields: { window: "June" } }],
  });
  const editedPayload = JSON.parse(edited.content[0].text) as {
    revision: number;
    authorLabel: string;
  };
  assert.equal(editedPayload.authorLabel, "Sam's Copilot");

  owner = undefined;
  const noOwner = await applyTool.execute({
    tripId: trip.trip.id,
    revision: editedPayload.revision,
    actions: [{ op: "trip.edit", fields: { window: "July" } }],
  });
  const noOwnerPayload = JSON.parse(noOwner.content[0].text) as { authorLabel: string };
  assert.equal(noOwnerPayload.authorLabel, "mcp-agent");
});

// A draft host that rejects optional annotations still receives every tool via
// a clean retry without the annotations field.
test("retries registration without annotations when the host rejects them", () => {
  const host = new AnnotationsRejectingHost();
  const annotatedCount = NON_SYNC_TOOLS.filter(hasAnnotationHints).length;
  assert.ok(annotatedCount > 0);

  const handle = registerWaybookWebMcp({
    store: new MemoryStore(),
    target: { window: { toolManager: host } },
  });

  assert.equal(handle.status.supported, true);
  assert.equal(handle.status.surface, "window.toolManager");
  assert.equal(handle.status.registeredCount, EXPECTED_TOOL_COUNT);
  assert.equal(host.tools.size, EXPECTED_TOOL_COUNT);
  assert.equal(host.annotatedRejections, annotatedCount);
  for (const tool of host.tools.values()) {
    assert.equal(tool.annotations, undefined);
  }
});

// Returned AbortControllers are aborted when the host has no unregisterTool.
test("unregister aborts returned AbortControllers", () => {
  const host = new ControllerHost();
  const handle = registerWaybookWebMcp({
    store: new MemoryStore(),
    target: { navigator: { modelContext: host } },
  });

  assert.equal(handle.status.registeredCount, EXPECTED_TOOL_COUNT);
  assert.equal(host.controllers.size, EXPECTED_TOOL_COUNT);

  handle.unregister();
  for (const controller of host.controllers.values()) {
    assert.equal(controller.signal.aborted, true);
  }
});

// Returned disposer functions are invoked when the host has no unregisterTool.
test("unregister calls returned disposer functions", () => {
  const host = new DisposerHost();
  const handle = registerWaybookWebMcp({
    store: new MemoryStore(),
    target: { document: { modelContext: host } },
  });

  assert.equal(handle.status.registeredCount, EXPECTED_TOOL_COUNT);
  handle.unregister();
  assert.equal(host.disposed.length, EXPECTED_TOOL_COUNT);
  assert.deepEqual([...host.disposed].sort(), NON_SYNC_TOOLS.map((tool) => tool.name).sort());
});

// Verifies registerWaybookWebMcp accepts an injected VaultBackend cleanly
// without requiring sync or breaking tool registration and execution.
test("accepts an optional vault backend without registering sync tools", async () => {
  const store = new MemoryStore();
  const vault = createMemoryVaultBackend();
  const host = new FakeHost();

  const handle = registerWaybookWebMcp({
    store,
    vault,
    target: { document: { modelContext: host } },
  });

  assert.equal(handle.status.supported, true);
  assert.equal(handle.status.registeredCount, EXPECTED_TOOL_COUNT);
  for (const syncToolName of SYNC_TOOL_NAMES) {
    assert.equal(host.tools.has(syncToolName), false);
  }

  const listTool = host.tools.get("waybook_list_trips");
  assert.ok(listTool);
  const res = await listTool.execute({});
  assert.equal(res.isError, undefined);
  assert.deepEqual(JSON.parse(res.content[0].text), { count: 0, trips: [] });
});

// Reports whether a registry entry declares any annotation hint.
function hasAnnotationHints(tool: WaybookToolDefinition): boolean {
  return (
    tool.readOnlyHint !== undefined ||
    tool.consequentialHint !== undefined ||
    tool.destructiveHint !== undefined ||
    tool.openWorldHint !== undefined
  );
}
