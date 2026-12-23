// Pure undo graph model for travel-planner. Every applied edit becomes a node
// linked to its parent, while branches keep their own heads so navigating back
// to an older revision never discards alternative histories.

import { isActiveEntry, tripBudget } from "./model.ts";
import { distanceKm } from "./mapsLinks.ts";
import { listBranchAnchorDays } from "./detour.ts";
import type { LatLon } from "./geo.ts";
import type { Trip } from "./types.ts";

export type UndoAuthor = "user" | "agent" | "system";

export type UndoNodeKind =
  | "root"
  | "edit"
  | "checkpoint"
  | "branch"
  | "restore"
  | "promote";

export interface TripMetrics {
  days: number;
  stops: number;
  ideas: number;
  km: number;
  bookedMinor: number;
  plannedMinor: number;
  ideasMinor: number;
}

export interface UndoNode {
  id: string;
  parentId: string | null;
  kind: UndoNodeKind;
  label: string;
  branch: string;
  createdAt: string;
  author: UndoAuthor;
  authorLabel?: string;
  snapshot: Trip;
  metrics: TripMetrics;
}

export interface UndoGraph {
  tripId: string;
  headId: string;
  mainBranch: string;
  branches: Record<string, string>;
  nodes: Record<string, UndoNode>;
}

export interface AppendUndoMeta {
  kind?: UndoNodeKind;
  label: string;
  author?: UndoAuthor;
  authorLabel?: string;
  branch?: string;
  parentId?: string;
}

export interface UndoAttribution {
  author?: UndoAuthor;
  authorLabel?: string;
}

export interface LegacyHistory {
  head: number;
  stack: Trip[];
}

export const MAX_AUTO_NODES = 120;
const ROOT_NODE_ID = "root";
const DEFAULT_BRANCH = "main";
const NODE_ID_PREFIX = "node-";
const ROOT_LABEL = "Initial state";
const DEFAULT_AUTHOR: UndoAuthor = "user";
const AUTO_BRANCH_PREFIX = "branch-";
const AUTO_BRANCH_START_INDEX = 2;

// Captures the trip's headline shape and budget state for branch comparison.
export function computeTripMetrics(trip: Trip): TripMetrics {
  const budget = tripBudget(trip);
  const dayById = new Map(trip.days.map((day) => [day.id, day]));
  let stops = 0;
  let ideas = 0;

  for (const entry of trip.entries) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    const day =
      entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    const scheduled =
      entry.isIdea !== true && day !== undefined && day.kind !== "bucket";
    if (!scheduled) {
      ideas += 1;
      continue;
    }
    stops += 1;
  }

  // Match route branch previews: sum travel between non-transit day anchors.
  const anchorPoints: LatLon[] = [];
  for (const anchor of listBranchAnchorDays(trip)) {
    if (anchor.isTransit) {
      continue;
    }
    anchorPoints.push({ lat: anchor.lat, lon: anchor.lon });
  }

  let km = 0;
  for (let index = 1; index < anchorPoints.length; index += 1) {
    km += distanceKm(anchorPoints[index - 1], anchorPoints[index]);
  }

  return {
    days: trip.days.length,
    stops,
    ideas,
    km,
    bookedMinor: budget.bookedMinor,
    plannedMinor: budget.plannedMinor,
    ideasMinor: budget.ideasMinor,
  };
}

function createNode(
  id: string,
  parentId: string | null,
  kind: UndoNodeKind,
  label: string,
  branch: string,
  author: UndoAuthor,
  authorLabel: string | undefined,
  snapshot: Trip,
): UndoNode {
  const node: UndoNode = {
    id,
    parentId,
    kind,
    label,
    branch,
    createdAt: new Date().toISOString(),
    author,
    snapshot: structuredClone(snapshot),
    metrics: computeTripMetrics(snapshot),
  };
  if (authorLabel !== undefined) {
    node.authorLabel = authorLabel;
  }
  return node;
}

function nextNodeId(graph: UndoGraph): string {
  let index = Object.keys(graph.nodes).length;
  while (true) {
    const candidate = `${NODE_ID_PREFIX}${index}`;
    if (!Object.hasOwn(graph.nodes, candidate)) {
      return candidate;
    }
    index += 1;
  }
}

function branchForHead(graph: UndoGraph): string {
  let matched: string | undefined;
  for (const [branch, headId] of Object.entries(graph.branches)) {
    if (headId === graph.headId) {
      matched = branch;
    }
  }
  if (matched !== undefined) {
    return matched;
  }
  const headNode = graph.nodes[graph.headId];
  if (headNode !== undefined) {
    return headNode.branch;
  }
  return graph.mainBranch;
}

// Builds a fresh graph whose root node holds the supplied trip snapshot.
export function createUndoGraph(
  trip: Trip,
  author: UndoAuthor = DEFAULT_AUTHOR,
): UndoGraph {
  const root = createNode(
    ROOT_NODE_ID,
    null,
    "root",
    ROOT_LABEL,
    DEFAULT_BRANCH,
    author,
    undefined,
    trip,
  );
  return {
    tripId: trip.id,
    headId: root.id,
    mainBranch: DEFAULT_BRANCH,
    branches: { [DEFAULT_BRANCH]: root.id },
    nodes: { [root.id]: root },
  };
}

function protectedNodeIds(graph: UndoGraph): Set<string> {
  const protectedIds = new Set<string>([graph.headId]);
  for (const node of Object.values(graph.nodes)) {
    if (node.kind === "root" || node.kind === "checkpoint") {
      protectedIds.add(node.id);
    }
  }
  for (const headId of Object.values(graph.branches)) {
    protectedIds.add(headId);
  }
  return protectedIds;
}

// Drops only disposable nodes once the graph exceeds its soft limit. Children
// of a trimmed node are reparented to the trimmed node's parent so hierarchy
// stays navigable.
function trimUndoGraph(graph: UndoGraph): UndoGraph {
  if (Object.keys(graph.nodes).length <= MAX_AUTO_NODES) {
    return graph;
  }
  const protectedIds = protectedNodeIds(graph);
  let nodes = { ...graph.nodes };

  while (Object.keys(nodes).length > MAX_AUTO_NODES) {
    const insertionOrder = new Map(
      Object.keys(nodes).map((id, index) => [id, index]),
    );
    const candidate = Object.values(nodes)
      .filter((node) => !protectedIds.has(node.id))
      .sort((left, right) => {
        const timeOrder = left.createdAt.localeCompare(right.createdAt);
        if (timeOrder !== 0) {
          return timeOrder;
        }
        return (
          (insertionOrder.get(left.id) ?? 0) -
          (insertionOrder.get(right.id) ?? 0)
        );
      })[0];
    if (candidate === undefined) {
      break;
    }
    const nextNodes: Record<string, UndoNode> = {};
    for (const node of Object.values(nodes)) {
      if (node.id === candidate.id) {
        continue;
      }
      if (node.parentId === candidate.id) {
        nextNodes[node.id] = { ...node, parentId: candidate.parentId };
        continue;
      }
      nextNodes[node.id] = node;
    }
    nodes = nextNodes;
  }

  return { ...graph, nodes };
}

// A branch node is freshly forked when its snapshot matches its parent revision.
function isFreshBranchNode(graph: UndoGraph, node: UndoNode): boolean {
  if (node.kind !== "branch" || node.parentId === null) {
    return false;
  }
  const parent = graph.nodes[node.parentId];
  if (parent === undefined) {
    return false;
  }
  return parent.snapshot.revision === node.snapshot.revision;
}

function hasChildInBranch(
  graph: UndoGraph,
  parentId: string,
  branch: string,
): boolean {
  for (const node of Object.values(graph.nodes)) {
    if (node.parentId === parentId && node.branch === branch) {
      return true;
    }
  }
  return false;
}

function nextAutoBranchName(graph: UndoGraph): string {
  let index = AUTO_BRANCH_START_INDEX;
  while (true) {
    const candidate = `${AUTO_BRANCH_PREFIX}${index}`;
    if (!Object.hasOwn(graph.branches, candidate)) {
      return candidate;
    }
    index += 1;
  }
}

// Finds the newest leaf on a branch so an overwritten branch pointer can be restored.
function latestBranchTipId(
  graph: UndoGraph,
  branch: string,
  excludeId: string,
): string | undefined {
  const insertionOrder = new Map(
    Object.keys(graph.nodes).map((id, index) => [id, index]),
  );
  const leaves = Object.values(graph.nodes)
    .filter((node) => node.branch === branch && node.id !== excludeId)
    .filter((node) => !hasChildInBranch(graph, node.id, branch))
    .sort((left, right) => {
      const timeOrder = left.createdAt.localeCompare(right.createdAt);
      if (timeOrder !== 0) {
        return timeOrder;
      }
      return (
        (insertionOrder.get(left.id) ?? 0) - (insertionOrder.get(right.id) ?? 0)
      );
    });
  return leaves.at(-1)?.id;
}

// Appends a node to the active branch without deleting sibling branches.
export function appendUndoNode(
  graph: UndoGraph,
  trip: Trip,
  meta: AppendUndoMeta,
): UndoGraph {
  const kind = meta.kind ?? "edit";
  let branch = meta.branch ?? branchForHead(graph);
  let parentId: string;

  if (meta.parentId !== undefined) {
    const parent = graph.nodes[meta.parentId];
    if (parent === undefined) {
      throw new Error(`Unknown undo node "${meta.parentId}"`);
    }
    parentId = parent.id;
    if (meta.branch === undefined) {
      branch = parent.branch;
    }
  } else if (meta.branch !== undefined) {
    parentId = graph.branches[meta.branch] ?? graph.headId;
  } else {
    parentId = graph.headId;
  }

  if (!Object.hasOwn(graph.nodes, parentId)) {
    parentId = graph.headId;
  }
  const parent = graph.nodes[parentId];
  if (parent === undefined) {
    throw new Error(`Unknown undo node "${parentId}"`);
  }

  // Skip redundant consecutive nodes at the same freshly forked snapshot.
  if (
    (kind === "edit" || kind === "branch") &&
    isFreshBranchNode(graph, parent) &&
    parent.snapshot.revision === trip.revision
  ) {
    return graph;
  }

  // Editing an older node after restore/undo forks a new branch so the old tip stays intact.
  const parentBranchHeadId = graph.branches[branch];
  const parentAlreadyBranched =
    parentBranchHeadId !== parentId ||
    (parentBranchHeadId === parentId &&
      hasChildInBranch(graph, parentId, branch));
  let branches = graph.branches;
  if (kind === "edit" && meta.branch === undefined && parentAlreadyBranched) {
    if (parentBranchHeadId === parentId) {
      const previousTipId = latestBranchTipId(graph, branch, parentId);
      if (previousTipId !== undefined) {
        branches = { ...branches, [branch]: previousTipId };
      }
    }
    branch = nextAutoBranchName(graph);
  }

  const id = nextNodeId(graph);
  const node = createNode(
    id,
    parentId,
    kind,
    meta.label,
    branch,
    meta.author ?? DEFAULT_AUTHOR,
    meta.authorLabel,
    trip,
  );
  const next: UndoGraph = {
    ...graph,
    headId: id,
    branches: { ...branches, [branch]: id },
    nodes: { ...graph.nodes, [id]: node },
  };
  return trimUndoGraph(next);
}

// Saves a checkpoint node that trimming can never remove.
export function saveCheckpoint(
  graph: UndoGraph,
  trip: Trip,
  label: string,
  meta?: UndoAttribution,
): UndoGraph {
  return appendUndoNode(graph, trip, {
    kind: "checkpoint",
    label,
    author: meta?.author ?? DEFAULT_AUTHOR,
    authorLabel: meta?.authorLabel,
  });
}

// Creates a named branch head starting from an existing node (default: head).
export function forkUndoBranch(
  graph: UndoGraph,
  branchName: string,
  fromNodeId?: string,
  meta?: UndoAttribution,
): UndoGraph {
  const trimmedName = branchName.trim();
  if (trimmedName.length === 0) {
    throw new Error("Branch name must not be empty");
  }
  if (Object.hasOwn(graph.branches, trimmedName)) {
    throw new Error(`Branch already exists: ${trimmedName}`);
  }
  const sourceId = fromNodeId ?? graph.headId;
  const source = graph.nodes[sourceId];
  if (source === undefined) {
    throw new Error(`Unknown undo node "${sourceId}"`);
  }

  // Reuse a freshly forked branch node instead of stacking duplicate markers,
  // applying newer attribution metadata to the reused node when supplied.
  if (isFreshBranchNode(graph, source)) {
    const author = meta?.author ?? source.author;
    const authorLabel = meta?.authorLabel ?? source.authorLabel;
    const updatedSource: UndoNode = { ...source, author };
    if (authorLabel !== undefined) {
      updatedSource.authorLabel = authorLabel;
    }
    const reused: UndoGraph = {
      ...graph,
      headId: source.id,
      branches: { ...graph.branches, [trimmedName]: source.id },
      nodes: { ...graph.nodes, [source.id]: updatedSource },
    };
    return trimUndoGraph(reused);
  }

  const id = nextNodeId(graph);
  const node = createNode(
    id,
    source.id,
    "branch",
    `Forked branch "${trimmedName}"`,
    trimmedName,
    meta?.author ?? DEFAULT_AUTHOR,
    meta?.authorLabel,
    source.snapshot,
  );
  const next: UndoGraph = {
    ...graph,
    headId: id,
    branches: { ...graph.branches, [trimmedName]: id },
    nodes: { ...graph.nodes, [id]: node },
  };
  return trimUndoGraph(next);
}

// Moves the graph head to an existing node and returns its snapshot clone.
// Branch tips stay on their latest nodes so diverging edits fork cleanly later.
export function checkoutUndoNode(
  graph: UndoGraph,
  nodeId: string,
): { graph: UndoGraph; snapshot: Trip } {
  const target = graph.nodes[nodeId];
  if (target === undefined) {
    throw new Error(`Unknown undo node "${nodeId}"`);
  }
  const next: UndoGraph = {
    ...graph,
    headId: target.id,
  };
  return { graph: next, snapshot: structuredClone(target.snapshot) };
}

// Computes right-minus-left metric deltas between two nodes.
export function compareUndoNodes(
  left: UndoNode,
  right: UndoNode,
): {
  daysDelta: number;
  stopsDelta: number;
  ideasDelta: number;
  kmDelta: number;
  bookedDeltaMinor: number;
  plannedDeltaMinor: number;
} {
  return {
    daysDelta: right.metrics.days - left.metrics.days,
    stopsDelta: right.metrics.stops - left.metrics.stops,
    ideasDelta: right.metrics.ideas - left.metrics.ideas,
    kmDelta: right.metrics.km - left.metrics.km,
    bookedDeltaMinor: right.metrics.bookedMinor - left.metrics.bookedMinor,
    plannedDeltaMinor: right.metrics.plannedMinor - left.metrics.plannedMinor,
  };
}

// Lists every node newest-first, breaking timestamp ties by insertion order.
export function listUndoTimeline(graph: UndoGraph): UndoNode[] {
  const insertionOrder = new Map(
    Object.keys(graph.nodes).map((id, index) => [id, index]),
  );
  return Object.values(graph.nodes)
    .sort((left, right) => {
      const timeOrder = right.createdAt.localeCompare(left.createdAt);
      if (timeOrder !== 0) {
        return timeOrder;
      }
      return (
        (insertionOrder.get(right.id) ?? 0) - (insertionOrder.get(left.id) ?? 0)
      );
    })
    .map((node) => structuredClone(node));
}

// Converts the pre-graph history stack into a linear undo graph ending at current.
export function migrateLegacyHistory(
  tripId: string,
  current: Trip,
  legacy?: LegacyHistory | null,
): UndoGraph {
  const stack = legacy?.stack ?? [];
  let graph: UndoGraph;

  if (stack.length === 0) {
    graph = createUndoGraph(current, DEFAULT_AUTHOR);
    return { ...graph, tripId };
  }

  graph = createUndoGraph(stack[0], DEFAULT_AUTHOR);
  graph = { ...graph, tripId };
  for (let index = 1; index < stack.length; index += 1) {
    graph = appendUndoNode(graph, stack[index], {
      kind: "edit",
      label: `Recovered snapshot ${index + 1}`,
      author: DEFAULT_AUTHOR,
    });
  }
  graph = appendUndoNode(graph, current, {
    kind: "edit",
    label: "Current state",
    author: DEFAULT_AUTHOR,
  });
  return graph;
}
