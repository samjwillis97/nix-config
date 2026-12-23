import {
  createTrip,
  duplicateTrip,
  propose,
  validateTrip,
  warnings as tripWarnings,
} from "./model.ts";
import {
  appendUndoNode,
  checkoutUndoNode,
  compareUndoNodes,
  createUndoGraph,
  forkUndoBranch,
  migrateLegacyHistory,
  saveCheckpoint,
} from "./undoTree.ts";
import type { UndoAuthor, UndoGraph, UndoNode } from "./undoTree.ts";
import { decode as decodeBackup, encode as encodeBackup } from "./store.ts";
import type { HistoryRecord, Store } from "./store.ts";
import { applyPatch, diffTrips } from "./tripPatch.ts";
import type { Batch, Day, Entry, Id, Place, Trip } from "./types.ts";

interface ActionDoc {
  op:
    | "trip.edit"
    | "day.add"
    | "day.edit"
    | "day.move"
    | "day.delete"
    | "entry.add"
    | "entry.edit"
    | "entry.move"
    | "entry.delete"
    | "place.add"
    | "place.edit"
    | "place.delete";
  description: string;
  required: string[];
  optional: string[];
  fields?: Record<string, string>;
}

const ACTION_DOCS: ActionDoc[] = [
  {
    op: "trip.edit",
    description:
      "Edit trip metadata. Empty string clears an optional string field.",
    required: ["fields"],
    optional: [],
    fields: {
      title: "string",
      currency: "ISO currency code",
      startDate: "YYYY-MM-DD, or empty string to clear",
      window: "string, or empty string to clear",
      source: "string, or empty string to clear",
    },
  },
  {
    op: "day.add",
    description:
      "Insert a day before beforeId, or append when beforeId is omitted.",
    required: ["day"],
    optional: ["beforeId"],
    fields: {
      day: "{ id, title, date?, note?, kind?, flex? }",
    },
  },
  {
    op: "day.edit",
    description: "Edit a day's title, date, note, kind or flex window.",
    required: ["id", "fields"],
    optional: [],
    fields: {
      title: "string",
      date: "YYYY-MM-DD, or empty string to clear",
      note: "string, or empty string to clear",
      kind: "day | bucket",
      flex: "string, or empty string to clear",
    },
  },
  {
    op: "day.move",
    description: "Move a day before beforeId, or to the end when omitted.",
    required: ["id"],
    optional: ["beforeId"],
  },
  {
    op: "day.delete",
    description: "Delete a day; entries on that day move to the notebook.",
    required: ["id"],
    optional: [],
  },
  {
    op: "entry.add",
    description:
      "Insert an entry before beforeId, or append to its day/notebook when omitted.",
    required: ["entry"],
    optional: ["beforeId"],
    fields: {
      entry:
        "{ id, kind, title, note?, dayId?, parentId?, placeId?, toPlaceId?, mode?, date?, time?, zone?, endDate?, endTime?, endZone?, number?, booked?, done?, costMinor?, source?, activeOptionId?, durationMin?, softTime? }",
    },
  },
  {
    op: "entry.edit",
    description:
      "Edit entry fields. Move placement with entry.move; empty string clears an optional string.",
    required: ["id", "fields"],
    optional: [],
    fields: {
      title: "string",
      kind: "note | visit | stay | leg | meal | group",
      note: "string",
      placeId: "Place ID, or empty string to clear",
      toPlaceId: "Place ID, or empty string to clear",
      mode: "walk | drive | train | flight | ferry | bus | other, or empty string to clear",
      date: "YYYY-MM-DD, or empty string to clear",
      time: "HH:mm, or empty string to clear",
      softTime: "flexible time label, or empty string to clear",
      zone: "IANA time zone, or empty string to clear",
      endDate: "YYYY-MM-DD, or empty string to clear",
      endTime: "HH:mm, or empty string to clear",
      endZone: "IANA time zone, or empty string to clear",
      number: "string, or empty string to clear",
      booked: "boolean",
      done: "boolean",
      costMinor: "integer minor units",
      durationMin: "integer minutes",
      activeOptionId: "child entry ID, or empty string to clear",
      source: "string, or empty string to clear",
    },
  },
  {
    op: "entry.move",
    description:
      "Move an entry and its subtree to a day/notebook or under a parent entry.",
    required: ["id"],
    optional: ["dayId", "parentId", "beforeId"],
  },
  {
    op: "entry.delete",
    description:
      "Delete an entry; its children are promoted to the deleted entry's placement.",
    required: ["id"],
    optional: [],
  },
  {
    op: "place.add",
    description: "Add a trip-local place.",
    required: ["place"],
    optional: [],
    fields: {
      place: "{ id, name, address?, lat?, lon? }",
    },
  },
  {
    op: "place.edit",
    description: "Edit a place. Empty string clears an optional string.",
    required: ["id", "fields"],
    optional: [],
    fields: {
      name: "string",
      address: "string, or empty string to clear",
      lat: "number",
      lon: "number",
    },
  },
  {
    op: "place.delete",
    description: "Delete a place and clear references to it from entries.",
    required: ["id"],
    optional: [],
  },
];

const SAMPLE_BATCH: Batch = {
  tripId: "11111111-1111-4111-8111-111111111111",
  revision: 0,
  actions: [
    { op: "trip.edit", fields: { title: "Kyoto in spring" } },
    {
      op: "day.add",
      day: {
        id: "22222222-2222-4222-8222-222222222222",
        title: "Day 1",
        date: "2026-04-01",
      },
    },
    {
      op: "entry.add",
      entry: {
        id: "33333333-3333-4333-8333-333333333333",
        kind: "visit",
        title: "Kyoto if it rains",
        dayId: "22222222-2222-4222-8222-222222222222",
        time: "10:00",
      },
    },
  ],
};

export interface AgentOptions {
  defaultAuthor?: UndoAuthor;
  defaultAuthorLabel?: string;
}

export interface MutationMeta {
  author?: UndoAuthor;
  authorLabel?: string;
  label?: string;
}

const METHODS = [
  "describe()",
  "list()",
  "read(id)",
  "resolve(tripId, query)",
  "create(title?)",
  "preview(batch)",
  "apply(batch, meta?)",
  "undo(tripId, revision, meta?)",
  "undoLastAgent(tripId, revision, meta?)",
  "duplicate(id)",
  "importTrip(json)",
  "exportTrip(id)",
  "remove(id, revision)",
  "warnings(id)",
  "getHistoryGraph(tripId)",
  "checkpoint(tripId, label, meta?)",
  "forkBranch(tripId, name, fromNodeId?, meta?)",
  "checkout(tripId, revision, nodeId, meta?)",
  "compareBranches(tripId, leftNodeId, rightNodeId)",
];

const HISTORY_LIMIT = 30;
const EMPTY_HISTORY: HistoryRecord = { head: 0, stack: [] };
const DIACRITIC_PATTERN = /[\u0300-\u036f]/g;
const DEFAULT_AUTHOR: UndoAuthor = "user";
const AGENT_AUTHOR: UndoAuthor = "agent";
const NO_AGENT_EDITS_ERROR = "No agent edits to undo on the current branch";
const UNDO_LABEL = "Undo";
const MERGE_LABEL = "Synced edit";

// Normalizes display text for case-insensitive, accent-insensitive matching.
function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(DIACRITIC_PATTERN, "")
    .toLowerCase()
    .trim();
}

// Matches either a substring, all whitespace-separated words, or an ordered
// character subsequence so abbreviations such as "kyto" still find "Kyoto".
function fuzzyMatches(text: string, query: string): boolean {
  const haystack = normalizeSearch(text);
  if (haystack.length === 0) {
    return false;
  }
  if (haystack.includes(query)) {
    return true;
  }
  const tokens = query.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length > 1 && tokens.every((token) => haystack.includes(token))) {
    return true;
  }
  let matched = 0;
  for (const character of haystack) {
    if (character === query[matched]) {
      matched += 1;
      if (matched === query.length) {
        return true;
      }
    }
  }
  return matched === query.length;
}

function matchesFields(
  fields: Array<string | undefined>,
  query: string,
): boolean {
  return fields.some((field) => {
    if (field === undefined) {
      return false;
    }
    return fuzzyMatches(field, query);
  });
}

// Creates the agent API over a repository store. The agent holds undo history
// hydrated from the store when available; every read and write addresses an
// explicit trip ID and revision.
export function createAgent(store: Store, options: AgentOptions = {}) {
  const history = new Map<string, HistoryRecord>();
  const graphs = new Map<string, UndoGraph>();

  function resolveAuthor(meta?: MutationMeta): UndoAuthor {
    return meta?.author ?? options.defaultAuthor ?? DEFAULT_AUTHOR;
  }

  function resolveAuthorLabel(meta?: MutationMeta): string | undefined {
    return meta?.authorLabel ?? options.defaultAuthorLabel;
  }

  // Checks that the caller read the current revision before mutating a trip.
  function assertCurrentRevision(current: Trip, revision: number): void {
    if (current.revision !== revision) {
      throw new Error(
        `Stale revision: expected ${revision}, trip is at ${current.revision}. Read the trip again.`,
      );
    }
  }

  function cloneHistory(record: HistoryRecord): HistoryRecord {
    return {
      head: record.head,
      stack: record.stack.map((snapshot) => structuredClone(snapshot)),
    };
  }

  function cloneGraph(graph: UndoGraph): UndoGraph {
    return structuredClone(graph);
  }

  // Loads or builds the persistent undo graph for a trip. Stored graphs win over
  // the cache because WebMCP and other tabs write the same graph; otherwise
  // pre-graph history is migrated into a linear chain.
  async function hydrateGraph(
    tripId: string,
    current?: Trip,
  ): Promise<UndoGraph> {
    if (store.getGraph) {
      try {
        const stored = await store.getGraph(tripId);
        if (stored) {
          const copy = cloneGraph(stored);
          graphs.set(tripId, copy);
          return copy;
        }
      } catch (error) {
        console.error("Failed to load undo graph", error);
      }
    }
    const cached = graphs.get(tripId);
    if (cached) {
      return cached;
    }
    const trip = current ?? (await store.get(tripId));
    const legacy = await hydrateHistory(tripId);
    const migrated = migrateLegacyHistory(tripId, trip, legacy);
    graphs.set(tripId, migrated);
    await persistGraph(tripId, migrated);
    return migrated;
  }

  async function persistGraph(tripId: string, graph: UndoGraph): Promise<void> {
    if (!store.putGraph) {
      return;
    }
    try {
      await store.putGraph(tripId, cloneGraph(graph));
    } catch (error) {
      console.error("Failed to save undo graph", error);
    }
  }

  function batchLabel(batch: Batch): string {
    if (batch.actions.length === 1) {
      return batch.actions[0].op;
    }
    return `${batch.actions.length} edits`;
  }

  async function getHistoryGraph(tripId: string): Promise<UndoGraph> {
    const trip = await store.get(tripId);
    const graph = await hydrateGraph(tripId, trip);
    return cloneGraph(graph);
  }

  // Mutates an existing graph head without creating a new snapshot node.
  async function checkout(
    tripId: string,
    revision: number,
    nodeId: string,
    meta?: MutationMeta,
  ): Promise<Trip> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const graph = await hydrateGraph(tripId, current);
    const checkedOut = checkoutUndoNode(graph, nodeId);
    await hydrateHistory(tripId);
    const restored: Trip = {
      ...structuredClone(checkedOut.snapshot),
      id: current.id,
      revision: current.revision + 1,
    };
    await store.put(restored, revision);
    graphs.set(tripId, checkedOut.graph);
    await persistGraph(tripId, checkedOut.graph);
    const record = remember(tripId, current);
    await persistHistory(tripId, record);
    // Checkout records no new node, so attribution metadata stays on the target.
    void meta;
    return structuredClone(restored);
  }

  // Loads persisted history only when this agent has no cached record, so a
  // reload can undo previous edits without letting an old tab undo a newer one.
  async function hydrateHistory(tripId: string): Promise<HistoryRecord | null> {
    if (history.has(tripId)) {
      return history.get(tripId) ?? null;
    }
    if (!store.getHistory) {
      return null;
    }
    try {
      const record = await store.getHistory(tripId);
      if (!record) {
        return null;
      }
      const copy = cloneHistory(record);
      history.set(tripId, copy);
      return copy;
    } catch (error) {
      console.error("Failed to load undo history", error);
      return null;
    }
  }

  async function persistHistory(
    tripId: string,
    record: HistoryRecord,
  ): Promise<void> {
    if (!store.putHistory) {
      return;
    }
    try {
      await store.putHistory(tripId, cloneHistory(record));
    } catch (error) {
      console.error("Failed to save undo history", error);
    }
  }

  // Pushes the pre-change snapshot so undo can restore it after a successful apply.
  function remember(tripId: string, previous: Trip): HistoryRecord {
    // A revision gap is a write from another tab. Never undo across it.
    const last = history.get(tripId);
    const stack = last?.head === previous.revision ? last.stack : [];
    stack.push(structuredClone(previous));
    const record: HistoryRecord = {
      head: previous.revision + 1,
      stack: stack.slice(-HISTORY_LIMIT),
    };
    history.set(tripId, record);
    return record;
  }

  async function read(id: Id): Promise<Trip> {
    const trip = structuredClone(await store.get(id));
    await hydrateHistory(id);
    return trip;
  }

  async function preview(batch: Batch): Promise<Trip> {
    const trip = await store.get(batch.tripId);
    return propose(trip, batch);
  }

  async function apply(batch: Batch, meta?: MutationMeta): Promise<Trip> {
    const current = await store.get(batch.tripId);
    const next = propose(current, batch);
    await store.put(next, current.revision);
    await hydrateHistory(batch.tripId);
    const graph = await hydrateGraph(batch.tripId, current);
    const updatedGraph = appendUndoNode(graph, next, {
      kind: "edit",
      label: meta?.label ?? batchLabel(batch),
      author: resolveAuthor(meta),
      authorLabel: resolveAuthorLabel(meta),
    });
    graphs.set(batch.tripId, updatedGraph);
    await persistGraph(batch.tripId, updatedGraph);
    const record = remember(batch.tripId, current);
    await persistHistory(batch.tripId, record);
    return structuredClone(next);
  }

  // Stores content merged from another device. A null revision creates the trip.
  // The merge joins the undo graph under its author, and the local undo stack is
  // rebased so that Undo reverts this device's edit and keeps the merged one.
  async function adopt(
    merged: Trip,
    revision: number | null,
    meta?: MutationMeta,
  ): Promise<Trip> {
    if (revision === null) {
      await store.put(merged, null);
      const created = createUndoGraph(merged, resolveAuthor(meta));
      graphs.set(merged.id, created);
      await persistGraph(merged.id, created);
      return structuredClone(merged);
    }

    const current = await store.get(merged.id);
    assertCurrentRevision(current, revision);
    const next: Trip = { ...structuredClone(merged), revision: revision + 1 };
    await store.put(next, revision);
    const graph = await hydrateGraph(next.id, current);
    const updatedGraph = appendUndoNode(graph, next, {
      kind: "edit",
      label: meta?.label ?? MERGE_LABEL,
      author: resolveAuthor(meta),
      authorLabel: resolveAuthorLabel(meta),
    });
    graphs.set(next.id, updatedGraph);
    await persistGraph(next.id, updatedGraph);

    // An undo stack from an older revision is already unusable; leave it alone.
    const record = await hydrateHistory(next.id);
    if (record?.head !== revision) {
      return structuredClone(next);
    }

    const patch = diffTrips(current, next);
    const rebased: HistoryRecord = {
      head: next.revision,
      stack: record.stack.map((snapshot) => applyPatch(snapshot, patch)),
    };
    history.set(next.id, rebased);
    await persistHistory(next.id, rebased);
    return structuredClone(next);
  }

  async function undo(
    tripId: Id,
    revision: number,
    meta?: MutationMeta,
  ): Promise<Trip> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    await hydrateHistory(tripId);
    const record = history.get(tripId);
    const previous = record?.stack.at(-1);
    if (!record || record.head !== revision || !previous) {
      throw new Error(`Nothing to undo for trip ${tripId}`);
    }
    const restored: Trip = {
      ...structuredClone(previous),
      id: current.id,
      revision: current.revision + 1,
    };
    await store.put(restored, revision);
    const graph = await hydrateGraph(tripId, current);
    const updatedGraph = appendUndoNode(graph, restored, {
      kind: "restore",
      label: meta?.label ?? UNDO_LABEL,
      author: resolveAuthor(meta),
      authorLabel: resolveAuthorLabel(meta),
    });
    graphs.set(tripId, updatedGraph);
    await persistGraph(tripId, updatedGraph);
    record.stack.pop();
    record.head = restored.revision;
    await persistHistory(tripId, record);
    return structuredClone(restored);
  }

  // Restores the snapshot before the most recent agent edit on the current
  // parent chain while leaving every graph node reachable for later recovery.
  async function undoLastAgent(
    tripId: Id,
    revision: number,
    meta?: MutationMeta,
  ): Promise<Trip> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const graph = await hydrateGraph(tripId, current);
    const seen = new Set<string>();
    let currentId: string | null = graph.headId;
    let targetParentId: string | null = null;
    while (currentId !== null && !seen.has(currentId)) {
      seen.add(currentId);
      const node: UndoNode | undefined = graph.nodes[currentId];
      if (node === undefined) {
        break;
      }
      if (node.author === AGENT_AUTHOR && node.parentId !== null) {
        targetParentId = node.parentId;
        break;
      }
      currentId = node.parentId;
    }
    if (targetParentId === null) {
      throw new Error(NO_AGENT_EDITS_ERROR);
    }
    // Checkout restores the parent snapshot without duplicating any node.
    return checkout(tripId, revision, targetParentId, meta);
  }

  async function resolve(
    tripId: Id,
    query: string,
  ): Promise<{ days: Day[]; places: Place[]; entries: Entry[] }> {
    const trip = await store.get(tripId);
    const normalized = normalizeSearch(query);
    if (normalized.length === 0) {
      return { days: [], places: [], entries: [] };
    }
    const days = trip.days.filter((day) =>
      matchesFields(
        [day.id, day.title, day.date, day.note, day.flex],
        normalized,
      ),
    );
    const places = trip.places.filter((place) =>
      matchesFields([place.id, place.name, place.address], normalized),
    );
    const entries = trip.entries.filter((entry) =>
      matchesFields(
        [
          entry.id,
          entry.title,
          entry.note,
          entry.kind,
          entry.mode,
          entry.number,
          entry.source,
          entry.date,
          entry.time,
          entry.placeId,
          entry.toPlaceId,
          entry.softTime,
        ],
        normalized,
      ),
    );
    return {
      days: structuredClone(days),
      places: structuredClone(places),
      entries: structuredClone(entries),
    };
  }

  return {
    describe() {
      return {
        version: 1,
        name: "waybook-travel-planner",
        scope:
          "Trips addressed by explicit tripId and revision. Read again after every write; stale revisions are rejected. Empty strings clear optional string fields.",
        batch:
          "{ tripId, revision, actions: Action[] }. revision must equal the read trip's revision. IDs are unique safe UUID-like strings; entry parents and children share a dayId.",
        methods: [...METHODS],
        actions: ACTION_DOCS.map((action) => structuredClone(action)),
        sample: structuredClone(SAMPLE_BATCH),
      };
    },

    async list(): Promise<Trip[]> {
      const trips = await store.list();
      await Promise.all(trips.map((trip) => hydrateHistory(trip.id)));
      return trips.map((trip) => structuredClone(trip));
    },

    read,

    async create(title?: string): Promise<Trip> {
      const trip = createTrip(title);
      await store.put(trip, null);
      history.delete(trip.id);
      const graph = createUndoGraph(trip, "user");
      graphs.set(trip.id, graph);
      await persistGraph(trip.id, graph);
      return structuredClone(trip);
    },

    preview,

    apply,

    adopt,

    undo,

    undoLastAgent,
    canUndo(id: string, revision: number) {
      const record = history.get(id);
      return record?.head === revision && record.stack.length > 0;
    },

    resolve,

    async duplicate(id: string): Promise<Trip> {
      const source = await store.get(id);
      const copy = duplicateTrip(source);
      await store.put(copy, null);
      history.delete(copy.id);
      const graph = createUndoGraph(copy, "user");
      graphs.set(copy.id, graph);
      await persistGraph(copy.id, graph);
      return structuredClone(copy);
    },

    async importTrip(json: string): Promise<Trip> {
      const raw = decodeBackup(json);
      const decoded = validateTrip(raw);
      const copy = duplicateTrip(decoded);
      await store.put(copy, null);
      history.delete(copy.id);
      const graph = createUndoGraph(copy, "user");
      graphs.set(copy.id, graph);
      await persistGraph(copy.id, graph);
      return structuredClone(copy);
    },

    async exportTrip(id: string): Promise<string> {
      const trip = await store.get(id);
      return encodeBackup(trip);
    },

    async remove(id: string, revision: number): Promise<void> {
      await store.remove(id, revision);
      history.delete(id);
      graphs.delete(id);
      await persistHistory(id, EMPTY_HISTORY);
    },

    async warnings(id: string): Promise<string[]> {
      const trip = await store.get(id);
      return tripWarnings(trip);
    },

    getHistoryGraph,

    async checkpoint(
      tripId: string,
      label: string,
      meta?: MutationMeta,
    ): Promise<UndoGraph> {
      const trip = await store.get(tripId);
      const graph = await hydrateGraph(tripId, trip);
      const updated = saveCheckpoint(graph, trip, label, {
        author: resolveAuthor(meta),
        authorLabel: resolveAuthorLabel(meta),
      });
      graphs.set(tripId, updated);
      await persistGraph(tripId, updated);
      return cloneGraph(updated);
    },

    async forkBranch(
      tripId: string,
      name: string,
      fromNodeId?: string,
      meta?: MutationMeta,
    ): Promise<UndoGraph> {
      const trip = await store.get(tripId);
      const graph = await hydrateGraph(tripId, trip);
      const updated = forkUndoBranch(graph, name, fromNodeId, {
        author: resolveAuthor(meta),
        authorLabel: resolveAuthorLabel(meta),
      });
      graphs.set(tripId, updated);
      await persistGraph(tripId, updated);
      return cloneGraph(updated);
    },

    checkout,

    async compareBranches(
      tripId: string,
      leftNodeId: string,
      rightNodeId: string,
    ): Promise<{
      daysDelta: number;
      stopsDelta: number;
      ideasDelta: number;
      kmDelta: number;
      bookedDeltaMinor: number;
      plannedDeltaMinor: number;
    }> {
      const graph = await hydrateGraph(tripId, await store.get(tripId));
      const left = graph.nodes[leftNodeId];
      if (left === undefined) {
        throw new Error(`Unknown undo node "${leftNodeId}"`);
      }
      const right = graph.nodes[rightNodeId];
      if (right === undefined) {
        throw new Error(`Unknown undo node "${rightNodeId}"`);
      }
      return compareUndoNodes(left, right);
    },
  };
}

export type Agent = ReturnType<typeof createAgent>;
