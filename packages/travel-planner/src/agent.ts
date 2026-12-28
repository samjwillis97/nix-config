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
import { describeChanges, summarizeChanges } from "./changes.ts";
import type { ChangeItem } from "./changes.ts";
import type {
  Action,
  Batch,
  Day,
  Entry,
  Id,
  Place,
  ProposalSource,
  Trip,
  TripProposal,
} from "./types.ts";

interface ActionDoc {
  op: Action["op"];
  description: string;
  required: string[];
  optional: string[];
  fields?: Record<string, string>;
}

const ACTION_DOCS: ActionDoc[] = [
  {
    op: "trip.edit",
    description: "Edit trip metadata. Empty string clears an optional string field.",
    required: ["fields"],
    optional: [],
    fields: {
      title: "string",
      currency: "ISO currency code",
      startDate: "YYYY-MM-DD, or empty string to clear",
      window: "string, or empty string to clear",
      source: "string, or empty string to clear",
      fxRates:
        "Record<ISO currency code, { rate: positive number, source: 'manual' | 'live', updatedAt: ISO timestamp }>, or null to clear",
      fieldCard:
        "{ category: 'allergy' | 'dietary' | 'medical' | 'emergency', headline, detail? }, or null to clear",
      travelers: "Array<{ id, name }>, or null/[] to clear",
    },
  },
  {
    op: "day.add",
    description: "Insert a day before beforeId, or append when beforeId is omitted.",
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
    description: "Insert an entry before beforeId, or append to its day/notebook when omitted.",
    required: ["entry"],
    optional: ["beforeId"],
    fields: {
      entry:
        "{ id, kind, title, note?, dayId?, parentId?, placeId?, toPlaceId?, mode?, date?, time?, zone?, endDate?, endTime?, endZone?, number?, booked?, done?, isIdea?, costMinor?, costCurrency?, fxRateFixed?, actualCostMinor?, paidBy?, splitMode?, splitAmong?, votes?, source?, activeOptionId?, durationMin?, softTime?, bookBy?, cancelBy? }",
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
      mode: "walk | cycle | drive | train | flight | ferry | bus | other, or empty string to clear",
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
      isIdea: "boolean",
      costMinor: "integer minor units",
      costCurrency: "ISO currency code, or empty string to clear",
      fxRateFixed: "positive number, or null to clear",
      actualCostMinor: "non-negative integer minor units, or null to clear",
      paidBy: "traveler ID, or empty string to clear",
      splitMode: "equal | exact | percent, or empty string to clear",
      splitAmong: "Array<{ travelerId, amountMinor?, percent? }>, or null/[] to clear",
      votes: "Record<voter, 'up' | 'veto'>, or null/{} to clear",
      durationMin: "integer minutes",
      activeOptionId: "child entry ID, or empty string to clear",
      source: "string, or empty string to clear",
      bookBy: "YYYY-MM-DD booking deadline, or empty string to clear",
      cancelBy: "YYYY-MM-DD free-cancellation deadline, or empty string to clear",
    },
  },
  {
    op: "entry.move",
    description: "Move an entry and its subtree to a day/notebook or under a parent entry.",
    required: ["id"],
    optional: ["dayId", "parentId", "beforeId"],
  },
  {
    op: "entry.delete",
    description: "Delete an entry; its children are promoted to the deleted entry's placement.",
    required: ["id"],
    optional: [],
  },
  {
    op: "place.add",
    description: "Add a trip-local place.",
    required: ["place"],
    optional: [],
    fields: {
      place:
        "{ id, name, address?, lat?, lon?, hoursNote?, officialUrl?, verifiedAt?, closedDays? }",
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
      hoursNote: "string, or empty string to clear",
      officialUrl: "URL string, or empty string to clear",
      verifiedAt: "YYYY-MM-DD, or empty string to clear",
      closedDays: "array of weekday ints (0=Sun..6=Sat), or empty array/null to clear",
    },
  },
  {
    op: "place.delete",
    description: "Delete a place and clear references to it from entries.",
    required: ["id"],
    optional: [],
  },
  {
    op: "proposal.add",
    description:
      "Add an inline reviewable suggestion card containing non-proposal actions validated against the current trip.",
    required: ["proposal"],
    optional: [],
    fields: {
      proposal:
        "{ id, authorLabel, title, rationale?, targetDayId?, createdAt, verifiedAt?, sources?, actions }",
    },
  },
  {
    op: "proposal.dismiss",
    description: "Remove a pending suggestion card by proposal ID.",
    required: ["id"],
    optional: [],
  },
  {
    op: "checklist.add",
    description: "Add a booking, prep, or packing checklist item to the trip.",
    required: ["item"],
    optional: [],
    fields: {
      item: "{ id, text, category, done, dueDate?, entryId?, url?, quantity?, note? }",
    },
  },
  {
    op: "checklist.edit",
    description:
      "Edit fields on a checklist item. Empty string clears optional string/date/id fields.",
    required: ["id", "fields"],
    optional: [],
    fields: {
      text: "string",
      category: "booking | prep | packing",
      done: "boolean",
      dueDate: "YYYY-MM-DD, or empty string to clear",
      entryId: "entry ID, or empty string to clear",
      url: "URL string, or empty string to clear",
      quantity: "positive integer, or null to clear",
      note: "string, or empty string to clear",
    },
  },
  {
    op: "checklist.delete",
    description: "Delete a checklist item by ID.",
    required: ["id"],
    optional: [],
  },
  {
    op: "ping.add",
    description: "Drop a threaded map ping with coordinates, optional description, and comments.",
    required: ["ping"],
    optional: [],
    fields: {
      ping: "{ id, title, desc?, lat, lon, author?, createdAt, elevatedEntryId?, comments }",
    },
  },
  {
    op: "ping.edit",
    description: "Edit fields on a map ping (use empty string or null to clear optional fields).",
    required: ["id", "patch"],
    optional: [],
    fields: {
      title: "string",
      desc: "string, or empty string to clear",
      lat: "number (-90..90)",
      lon: "number (-180..180)",
      author: "string, or empty string to clear",
      elevatedEntryId: "entry ID, or empty string to clear",
    },
  },
  {
    op: "ping.comment",
    description: "Append a comment to a map ping thread.",
    required: ["id", "comment"],
    optional: [],
    fields: {
      comment: "{ id, author?, text, createdAt }",
    },
  },
  {
    op: "ping.delete",
    description: "Delete a map ping by ID.",
    required: ["id"],
    optional: [],
  },
];

const SAMPLE_BATCH: Batch = {
  tripId: "11111111-1111-4111-8111-111111111111",
  revision: 1,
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
  getDefaultAuthorLabel?: () => string | undefined;
}

export interface MutationMeta {
  author?: UndoAuthor;
  authorLabel?: string;
  label?: string;
}

export interface ProposalInput {
  id?: Id;
  authorLabel?: string;
  title: string;
  rationale?: string;
  targetDayId?: Id;
  createdAt?: string;
  verifiedAt?: string;
  sources?: readonly ProposalSource[];
  actions: Action[];
}

const METHODS = [
  "describe()",
  "list()",
  "read(id)",
  "resolve(tripId, query)",
  "create(title?)",
  "preview(batch)",
  "apply(batch, meta?)",
  "proposeSuggestion(tripId, revision, proposalInput, meta?)",
  "acceptProposal(tripId, revision, proposalId)",
  "tryProposalOnBranch(tripId, revision, proposalId, branchName?)",
  "dismissProposal(tripId, revision, proposalId, meta?)",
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
const RESOLVE_SUBSEQUENCE_LIMIT = 15;

export interface ResolveOptions {
  subsequenceLimit?: number;
}

interface StoreWithDeleteGraph extends Store {
  deleteGraph?(tripId: string): Promise<void>;
}

// Normalizes display text for case-insensitive, accent-insensitive matching.
function normalizeSearch(value: string): string {
  return value.normalize("NFKD").replace(DIACRITIC_PATTERN, "").toLowerCase().trim();
}

// Scores a text match: strong matches (exact/prefix/substring/all-tokens) get
// >= 40; ordered character subsequence fallback scores in (0, 20].
function fuzzyMatchScore(text: string, query: string): number {
  const haystack = normalizeSearch(text);
  if (haystack.length === 0) {
    return 0;
  }
  if (haystack === query) {
    return 100;
  }
  if (haystack.startsWith(query)) {
    return 80;
  }
  if (haystack.includes(query)) {
    return 60;
  }
  const tokens = query.split(/\s+/).filter((token) => token.length > 0);
  if (tokens.length > 1 && tokens.every((token) => haystack.includes(token))) {
    return 40;
  }
  let matched = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  for (let index = 0; index < haystack.length; index += 1) {
    if (haystack[index] === query[matched]) {
      if (firstMatch === -1) {
        firstMatch = index;
      }
      lastMatch = index;
      matched += 1;
      if (matched === query.length) {
        const span = lastMatch - firstMatch + 1;
        const density = query.length / Math.max(span, 1);
        return Math.max(1, Math.round(density * 20));
      }
    }
  }
  return 0;
}

function bestFieldScore(fields: Array<string | undefined>, query: string): number {
  let best = 0;
  for (const field of fields) {
    if (field === undefined) {
      continue;
    }
    const score = fuzzyMatchScore(field, query);
    if (score > best) {
      best = score;
    }
  }
  return best;
}

function rankAndFilter<T>(
  items: readonly T[],
  fieldsOf: (item: T) => Array<string | undefined>,
  query: string,
  subsequenceLimit: number,
): T[] {
  const strong: Array<{ item: T; score: number; index: number }> = [];
  const weak: Array<{ item: T; score: number; index: number }> = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const score = bestFieldScore(fieldsOf(item), query);
    if (score >= 40) {
      strong.push({ item, score, index });
    } else if (score > 0) {
      weak.push({ item, score, index });
    }
  }
  const byScoreThenOrder = (
    left: { score: number; index: number },
    right: { score: number; index: number },
  ) => right.score - left.score || left.index - right.index;
  strong.sort(byScoreThenOrder);
  weak.sort(byScoreThenOrder);
  const keptWeak = subsequenceLimit >= 0 ? weak.slice(0, subsequenceLimit) : weak;
  return [...strong, ...keptWeak].map((entry) => entry.item);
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

  function defaultAuthorLabel(): string | undefined {
    return options.getDefaultAuthorLabel?.() ?? options.defaultAuthorLabel;
  }

  function resolveAuthorLabel(meta?: MutationMeta): string | undefined {
    return meta?.authorLabel ?? defaultAuthorLabel();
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
  async function hydrateGraph(tripId: string, current?: Trip): Promise<UndoGraph> {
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

  function batchLabel(before: Trip, after: Trip, batch: Batch): string {
    const summaries = summarizeChanges(before, after).filter((line) => line !== "No changes");
    if (summaries.length === 1) {
      return summaries[0];
    }
    if (summaries.length > 1) {
      return `${summaries[0]} (+${summaries.length - 1} more)`;
    }
    return batch.actions.length === 1 ? "Updated trip" : `${batch.actions.length} edits`;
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

  async function persistHistory(tripId: string, record: HistoryRecord): Promise<void> {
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
      label: meta?.label ?? batchLabel(current, next, batch),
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
  async function adopt(merged: Trip, revision: number | null, meta?: MutationMeta): Promise<Trip> {
    if (revision === null) {
      await store.put(merged, null);
      const created = createUndoGraph(merged, resolveAuthor(meta));
      const rootNode = created.nodes[created.headId];
      const authorLabel = resolveAuthorLabel(meta);
      if (rootNode !== undefined && authorLabel !== undefined) {
        rootNode.authorLabel = authorLabel;
      }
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
    // Rebase the newest contiguous suffix that still applies cleanly. Dropping
    // a snapshot on patch failure avoids throwing post-write and causing sync
    // to mistake an adopted remote edit for a new local change.
    const rebasedSuffix: Trip[] = [];
    for (let index = record.stack.length - 1; index >= 0; index -= 1) {
      try {
        rebasedSuffix.push(applyPatch(record.stack[index], patch));
      } catch (error) {
        console.warn("Dropped un-rebaseable undo snapshot during adopt", error);
        break;
      }
    }
    rebasedSuffix.reverse();
    const rebased: HistoryRecord = {
      head: next.revision,
      stack: rebasedSuffix,
    };
    history.set(next.id, rebased);
    await persistHistory(next.id, rebased);
    return structuredClone(next);
  }

  async function undo(tripId: Id, revision: number, meta?: MutationMeta): Promise<Trip> {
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
  async function undoLastAgent(tripId: Id, revision: number, meta?: MutationMeta): Promise<Trip> {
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
    resolveOptions?: ResolveOptions,
  ): Promise<{ days: Day[]; places: Place[]; entries: Entry[] }> {
    const trip = await store.get(tripId);
    const normalized = normalizeSearch(query);
    if (normalized.length === 0) {
      return { days: [], places: [], entries: [] };
    }
    const subsequenceLimit = resolveOptions?.subsequenceLimit ?? RESOLVE_SUBSEQUENCE_LIMIT;
    const days = rankAndFilter(
      trip.days,
      (day) => [day.id, day.title, day.date, day.note, day.flex],
      normalized,
      subsequenceLimit,
    );
    const places = rankAndFilter(
      trip.places,
      (place) => [place.id, place.name, place.address],
      normalized,
      subsequenceLimit,
    );
    const entries = rankAndFilter(
      trip.entries,
      (entry) => [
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
      subsequenceLimit,
    );
    return {
      days: structuredClone(days),
      places: structuredClone(places),
      entries: structuredClone(entries),
    };
  }

  function findProposal(trip: Trip, proposalId: Id): TripProposal {
    const proposal = trip.proposals?.find((candidate) => candidate.id === proposalId);
    if (proposal === undefined) {
      throw new Error(`Unknown proposal "${proposalId}"`);
    }
    return proposal;
  }

  function uniqueProposalBranchName(graph: UndoGraph, baseName: string): string {
    let candidate = baseName;
    let suffix = 2;
    while (Object.hasOwn(graph.branches, candidate)) {
      candidate = `${baseName}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  async function proposeSuggestion(
    tripId: Id,
    revision: number,
    proposalInput: ProposalInput,
    meta?: MutationMeta,
  ): Promise<{ trip: Trip; proposal: TripProposal; previewChanges: ChangeItem[] }> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const authorLabel =
      proposalInput.authorLabel?.trim() ||
      meta?.authorLabel?.trim() ||
      defaultAuthorLabel()?.trim() ||
      "Agent";
    const proposal: TripProposal = {
      id: proposalInput.id ?? globalThis.crypto.randomUUID(),
      authorLabel,
      title: proposalInput.title,
      createdAt: proposalInput.createdAt ?? new Date().toISOString(),
      actions: structuredClone(proposalInput.actions),
    };
    if (proposalInput.rationale !== undefined && proposalInput.rationale.trim() !== "") {
      proposal.rationale = proposalInput.rationale;
    }
    if (proposalInput.targetDayId !== undefined && proposalInput.targetDayId.trim() !== "") {
      proposal.targetDayId = proposalInput.targetDayId;
    }
    if (proposalInput.verifiedAt !== undefined && proposalInput.verifiedAt.trim() !== "") {
      proposal.verifiedAt = proposalInput.verifiedAt.trim();
    }
    if (proposalInput.sources !== undefined && proposalInput.sources.length > 0) {
      proposal.sources = structuredClone(proposalInput.sources) as ProposalSource[];
    }
    const previewTrip = propose(current, {
      tripId,
      revision,
      actions: proposal.actions,
    });
    const previewChanges = describeChanges(current, previewTrip);
    const updated = await apply(
      {
        tripId,
        revision,
        actions: [{ op: "proposal.add", proposal }],
      },
      {
        author: meta?.author ?? AGENT_AUTHOR,
        authorLabel,
        label: meta?.label ?? `Suggest “${proposal.title}”`,
      },
    );
    const storedProposal = findProposal(updated, proposal.id);
    return {
      trip: updated,
      proposal: structuredClone(storedProposal),
      previewChanges,
    };
  }

  async function acceptProposal(tripId: Id, revision: number, proposalId: Id): Promise<Trip> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const proposal = findProposal(current, proposalId);
    return apply(
      {
        tripId,
        revision,
        actions: [...structuredClone(proposal.actions), { op: "proposal.dismiss", id: proposalId }],
      },
      {
        author: AGENT_AUTHOR,
        authorLabel: proposal.authorLabel,
        label: proposal.title,
      },
    );
  }

  async function tryProposalOnBranch(
    tripId: Id,
    revision: number,
    proposalId: Id,
    branchName?: string,
  ): Promise<{ trip: Trip; branchName: string; baseNodeId: string; graph: UndoGraph }> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const proposal = findProposal(current, proposalId);
    const actions: Action[] = [
      ...structuredClone(proposal.actions),
      { op: "proposal.dismiss", id: proposalId },
    ];
    // Validate the full proposal before forking so failed proposals leave no empty branch.
    propose(current, { tripId, revision, actions });
    const graphBefore = await hydrateGraph(tripId, current);
    const baseNodeId = graphBefore.headId;
    const baseBranchName =
      branchName !== undefined && branchName.trim() !== ""
        ? branchName.trim()
        : `proposal-${proposal.id.slice(0, 8)}`;
    const resolvedBranchName = uniqueProposalBranchName(graphBefore, baseBranchName);
    const forkedGraph = forkUndoBranch(graphBefore, resolvedBranchName, baseNodeId, {
      author: AGENT_AUTHOR,
      authorLabel: proposal.authorLabel,
    });
    graphs.set(tripId, forkedGraph);
    await persistGraph(tripId, forkedGraph);
    const trip = await apply(
      { tripId, revision, actions },
      {
        author: AGENT_AUTHOR,
        authorLabel: proposal.authorLabel,
        label: proposal.title,
      },
    );
    const graph = await getHistoryGraph(tripId);
    return {
      trip,
      branchName: resolvedBranchName,
      baseNodeId,
      graph,
    };
  }

  async function dismissProposal(
    tripId: Id,
    revision: number,
    proposalId: Id,
    meta?: MutationMeta,
  ): Promise<Trip> {
    const current = await store.get(tripId);
    assertCurrentRevision(current, revision);
    const proposal = findProposal(current, proposalId);
    return apply(
      {
        tripId,
        revision,
        actions: [{ op: "proposal.dismiss", id: proposalId }],
      },
      {
        author: resolveAuthor(meta),
        authorLabel: resolveAuthorLabel(meta),
        label: meta?.label ?? `Dismiss suggestion “${proposal.title}”`,
      },
    );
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
        workflow:
          "Prep & Packing / Booking Radar / Reality Check / Route Optimizer workflow: start with waybook_query_summary (includes readiness summary and per-day daylight) -> inspect details with waybook_get_readiness (bookingRadar, checklistSummary, suggestedPrepItems, suggestedPackingItems, fieldCard) and waybook_reality_check (closed-day conflicts, deadlines, unverified/stale venues) -> propose changes via waybook_propose_checklist (deduplicated booking/prep/packing items), waybook_optimize_day_route (exact route optimization proposal), or waybook_propose_batch (include verifiedAt and sources on proposals when verifying venues). Use waybook_apply_batch / waybook_propose_batch with checklist.add, checklist.edit, checklist.delete to manage checklist items and set entry.bookBy/entry.cancelBy, place.hoursNote/closedDays/officialUrl/verifiedAt, or trip.fieldCard.",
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

    async create(title?: string, meta?: MutationMeta): Promise<Trip> {
      const trip = createTrip(title);
      await store.put(trip, null);
      history.delete(trip.id);
      const author = resolveAuthor(meta);
      const authorLabel = resolveAuthorLabel(meta);
      const graph = createUndoGraph(trip, author);
      const rootNode = graph.nodes[graph.headId];
      if (rootNode !== undefined && authorLabel !== undefined) {
        rootNode.authorLabel = authorLabel;
      }
      graphs.set(trip.id, graph);
      await persistGraph(trip.id, graph);
      return structuredClone(trip);
    },

    preview,

    apply,

    proposeSuggestion,

    acceptProposal,

    tryProposalOnBranch,

    dismissProposal,

    adopt,

    undo,

    undoLastAgent,
    canUndo(id: string, revision: number) {
      const record = history.get(id);
      return record?.head === revision && record.stack.length > 0;
    },

    resolve,

    async duplicate(id: string, meta?: MutationMeta): Promise<Trip> {
      const source = await store.get(id);
      const copy = duplicateTrip(source);
      await store.put(copy, null);
      history.delete(copy.id);
      const author = resolveAuthor(meta);
      const authorLabel = resolveAuthorLabel(meta);
      const graph = createUndoGraph(copy, author);
      const rootNode = graph.nodes[graph.headId];
      if (rootNode !== undefined && authorLabel !== undefined) {
        rootNode.authorLabel = authorLabel;
      }
      graphs.set(copy.id, graph);
      await persistGraph(copy.id, graph);
      return structuredClone(copy);
    },

    async importTrip(json: string, meta?: MutationMeta): Promise<Trip> {
      const raw = decodeBackup(json);
      const decoded = validateTrip(raw);
      const copy = duplicateTrip(decoded);
      await store.put(copy, null);
      history.delete(copy.id);
      const author = resolveAuthor(meta);
      const authorLabel = resolveAuthorLabel(meta);
      const graph = createUndoGraph(copy, author);
      const rootNode = graph.nodes[graph.headId];
      if (rootNode !== undefined && authorLabel !== undefined) {
        rootNode.authorLabel = authorLabel;
      }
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
      const storeWithDeleteGraph = store as StoreWithDeleteGraph;
      if (storeWithDeleteGraph.deleteGraph) {
        try {
          await storeWithDeleteGraph.deleteGraph(id);
        } catch (error) {
          console.error("Failed to delete undo graph", error);
        }
      }
    },

    async warnings(id: string): Promise<string[]> {
      const trip = await store.get(id);
      return tripWarnings(trip);
    },

    getHistoryGraph,

    async checkpoint(tripId: string, label: string, meta?: MutationMeta): Promise<UndoGraph> {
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
