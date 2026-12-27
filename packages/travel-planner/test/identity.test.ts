import assert from "node:assert/strict";
import test from "node:test";

import { createAgent } from "../src/agent.ts";
import {
  IDENTITY_STORAGE_KEY,
  detectDefaultDeviceName,
  formatAgentActorLabel,
  formatHumanActorLabel,
  readDeviceIdentity,
  sanitizeIdentityField,
  writeDeviceIdentity,
  type StorageLike,
} from "../src/identity.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
import type { Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";

class MemoryKv implements StorageLike {
  readonly data = new Map<string, string>();

  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.data.set(key, value);
  }
}

class MemoryStore implements Store {
  readonly trips = new Map<string, Trip>();
  readonly histories = new Map<string, HistoryRecord>();
  readonly graphs = new Map<string, UndoGraph>();
  readonly listeners = new Set<() => void>();

  async list(): Promise<Trip[]> {
    return structuredClone([...this.trips.values()]);
  }

  async get(id: string): Promise<Trip> {
    const trip = this.trips.get(id);
    if (!trip) {
      throw new Error(`Missing trip: ${id}`);
    }
    return structuredClone(trip);
  }

  async put(trip: Trip, expectedRevision: number | null): Promise<void> {
    const current = this.trips.get(trip.id)?.revision ?? null;
    if (current !== expectedRevision) {
      throw new Error(`Stale revision: expected ${expectedRevision}, got ${current}`);
    }
    this.trips.set(trip.id, structuredClone(trip));
    for (const listener of this.listeners) {
      listener();
    }
  }

  async remove(id: string): Promise<void> {
    this.trips.delete(id);
  }

  async getHistory(id: string): Promise<HistoryRecord | null> {
    return structuredClone(this.histories.get(id) ?? null);
  }

  async putHistory(id: string, record: HistoryRecord): Promise<void> {
    this.histories.set(id, structuredClone(record));
  }

  async getGraph(id: string): Promise<UndoGraph | null> {
    return structuredClone(this.graphs.get(id) ?? null);
  }

  async putGraph(id: string, graph: UndoGraph): Promise<void> {
    this.graphs.set(id, structuredClone(graph));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

test("sanitizeIdentityField trims, collapses whitespace, and caps at 40 chars", () => {
  assert.equal(sanitizeIdentityField("   Sam   Smith   "), "Sam Smith");
  assert.equal(sanitizeIdentityField("a".repeat(55)), "a".repeat(40));
  assert.equal(sanitizeIdentityField(`${"a".repeat(39)}  b`), "a".repeat(39));
  assert.equal(sanitizeIdentityField("   \t\n  "), "");
});

test("detectDefaultDeviceName maps common UAs and platforms to clean labels", () => {
  assert.equal(
    detectDefaultDeviceName(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      "iPhone",
    ),
    "iPhone",
  );
  assert.equal(
    detectDefaultDeviceName(
      "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15",
      "iPad",
    ),
    "iPad",
  );
  assert.equal(
    detectDefaultDeviceName(
      "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36",
      "Linux armv8l",
    ),
    "Android phone",
  );
  assert.equal(
    detectDefaultDeviceName(
      "Mozilla/5.0 (Linux; Android 15; SM-X910) AppleWebKit/537.36 Safari/537.36",
      "Linux armv8l",
    ),
    "Android tablet",
  );
  assert.equal(
    detectDefaultDeviceName(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7) AppleWebKit/537.36",
      "MacIntel",
    ),
    "Mac",
  );
  assert.equal(
    detectDefaultDeviceName("Mozilla/5.0 (Windows NT 10.0; Win64; x64)", "Win32"),
    "Windows PC",
  );
  assert.equal(
    detectDefaultDeviceName("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36", "Linux x86_64"),
    "Linux PC",
  );
  assert.equal(detectDefaultDeviceName("", ""), "Browser");
});

test("formatHumanActorLabel formats person and device combinations", () => {
  assert.equal(formatHumanActorLabel({ personName: "Sam", deviceName: "iPhone" }), "Sam · iPhone");
  assert.equal(formatHumanActorLabel({ personName: "  Sam  ", deviceName: "" }), "Sam");
  assert.equal(formatHumanActorLabel({ personName: "", deviceName: "iPhone" }), "iPhone");
  assert.equal(formatHumanActorLabel({ personName: "   ", deviceName: "  " }), undefined);
  assert.equal(formatHumanActorLabel(null), undefined);
  assert.equal(formatHumanActorLabel(undefined), undefined);
});

test("formatAgentActorLabel handles possessive forms and avoids double-prefixing", () => {
  assert.equal(formatAgentActorLabel("Antigravity", "Sam"), "Sam's Antigravity");
  assert.equal(formatAgentActorLabel("Claude Code", "Sam"), "Sam's Claude Code");
  assert.equal(formatAgentActorLabel("Antigravity", "James"), "James' Antigravity");
  assert.equal(formatAgentActorLabel("Sam's Antigravity", "Sam"), "Sam's Antigravity");
  assert.equal(formatAgentActorLabel("sam's antigravity", "Sam"), "sam's antigravity");
  assert.equal(formatAgentActorLabel("James' Claude", "James"), "James' Claude");
  assert.equal(formatAgentActorLabel("Sam Assistant", "Sam"), "Sam Assistant");
  assert.equal(formatAgentActorLabel("Claude Code", undefined), "Claude Code");
  assert.equal(formatAgentActorLabel("Claude Code", "   "), "Claude Code");
  assert.equal(formatAgentActorLabel(undefined, "Sam"), "Sam's Agent");
  assert.equal(formatAgentActorLabel(undefined, undefined), "Agent");
});

test("readDeviceIdentity and writeDeviceIdentity persist safely and sync voter key", () => {
  const storage = new MemoryKv();
  const voterKey = "waybook:voterName";

  assert.deepEqual(readDeviceIdentity(storage, "iPhone"), {
    personName: "",
    deviceName: "iPhone",
  });
  assert.deepEqual(readDeviceIdentity(null, "Mac"), {
    personName: "",
    deviceName: "Mac",
  });

  // Malformed JSON falls back cleanly.
  storage.setItem(IDENTITY_STORAGE_KEY, "{not-json");
  assert.deepEqual(readDeviceIdentity(storage, "Windows PC"), {
    personName: "",
    deviceName: "Windows PC",
  });

  // Writing identity populates empty voter key.
  const first = writeDeviceIdentity(
    storage,
    { personName: "  Sam  ", deviceName: "  iPhone  " },
    voterKey,
  );
  assert.deepEqual(first, { personName: "Sam", deviceName: "iPhone" });
  assert.equal(storage.getItem(voterKey), "Sam");
  assert.deepEqual(readDeviceIdentity(storage, "Mac"), {
    personName: "Sam",
    deviceName: "iPhone",
  });

  // Updating personName updates voter key when it matched the previous personName.
  writeDeviceIdentity(storage, { personName: "Samantha" }, voterKey);
  assert.equal(storage.getItem(voterKey), "Samantha");
  assert.deepEqual(readDeviceIdentity(storage, "Mac"), {
    personName: "Samantha",
    deviceName: "iPhone",
  });

  // Voter key customized independently is NOT overwritten.
  storage.setItem(voterKey, "Alex");
  writeDeviceIdentity(storage, { personName: "Sam" }, voterKey);
  assert.equal(storage.getItem(voterKey), "Alex");

  // Explicitly clearing deviceName persists "" rather than falling back.
  writeDeviceIdentity(storage, { deviceName: "" }, voterKey);
  assert.deepEqual(readDeviceIdentity(storage, "Linux PC"), {
    personName: "Sam",
    deviceName: "",
  });
  assert.equal(formatHumanActorLabel(readDeviceIdentity(storage, "Linux PC")), "Sam");
});

test("createAgent resolves getDefaultAuthorLabel dynamically while keeping meta overrides", async () => {
  const store = new MemoryStore();
  let label: string | undefined = "Sam · iPhone";
  const agent = createAgent(store, {
    defaultAuthorLabel: "Fallback Device",
    getDefaultAuthorLabel: () => label,
  });

  const trip = await agent.create("Kyoto");
  let graph = await agent.getHistoryGraph(trip.id);
  assert.equal(graph.nodes[graph.headId].authorLabel, "Sam · iPhone");

  label = "Sam · Mac";
  const edited = await agent.apply({
    tripId: trip.id,
    revision: trip.revision,
    actions: [{ op: "trip.edit", fields: { title: "Kyoto Spring" } }],
  });
  graph = await agent.getHistoryGraph(trip.id);
  assert.equal(graph.nodes[graph.headId].authorLabel, "Sam · Mac");

  // Explicit meta.authorLabel overrides dynamic label.
  const explicit = await agent.apply(
    {
      tripId: trip.id,
      revision: edited.revision,
      actions: [{ op: "trip.edit", fields: { title: "Kyoto Autumn" } }],
    },
    { author: "agent", authorLabel: "Sam's Antigravity" },
  );
  graph = await agent.getHistoryGraph(trip.id);
  assert.equal(graph.nodes[graph.headId].authorLabel, "Sam's Antigravity");

  // When dynamic callback returns undefined, falls back to static defaultAuthorLabel.
  label = undefined;
  await agent.apply({
    tripId: trip.id,
    revision: explicit.revision,
    actions: [{ op: "trip.edit", fields: { title: "Kyoto Winter" } }],
  });
  graph = await agent.getHistoryGraph(trip.id);
  assert.equal(graph.nodes[graph.headId].authorLabel, "Fallback Device");
});
