// Transport-agnostic Waybook tool registry. Runs identically in browsers,
// Node and Cloudflare Workers without importing Node built-ins.

import { createAgent } from "./agent.ts";
import type { Agent, MutationMeta } from "./agent.ts";
import { describeChanges, summarizeChanges } from "./changes.ts";
import { computeDayLabels, tripDurationSummary } from "./dayLabels.ts";
import type { DayDisplayLabel } from "./dayLabels.ts";
import {
  formatBranchLabel,
  previewDetour,
  previewRouteBranch,
} from "./detour.ts";
import type {
  BranchMode,
  DetourCandidate,
  RouteBranchInput,
  RouteBranchStop,
} from "./detour.ts";
import { convertMinor, formatMoney } from "./fx.ts";
import { checkDraftClashes, timelineGaps } from "./gaps.ts";
import type { GapKind, TimelineGap } from "./gaps.ts";
import {
  createTrip,
  daySummary,
  formatCost,
  tripBudget,
  validateTrip,
  warnings as tripWarnings,
} from "./model.ts";
import { buildRouteBranchActions } from "./routeBranchApply.ts";
import { listUndoTimeline } from "./undoTree.ts";
import type { UndoGraph, UndoNode } from "./undoTree.ts";
import type { Action, Batch, Entry, Trip } from "./types.ts";
import type { Store } from "./store.ts";

const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

const DEFAULT_AGENT_NAME = "mcp-agent";
const AGENT_AUTHOR = "agent" as const;
const DEFAULT_ROUTE_STOP_NIGHTS = 1;
const BRANCH_NAME_SUFFIX_START = 2;
const GAP_FILTER_ALL = "all";
const GAP_FILTER_GAPS = "gaps";
const GAP_FILTER_UNBOOKED = "unbooked";
const GAP_FILTER_VALUES = new Set<string>([
  GAP_FILTER_ALL,
  GAP_FILTER_GAPS,
  GAP_FILTER_UNBOOKED,
]);
const REAL_GAP_KINDS: ReadonlySet<GapKind> = new Set<GapKind>([
  "missing-stay",
  "missing-leg",
  "time-overlap",
  "booked-clash",
  "empty-day",
]);
const UNBOOKED_GAP_KINDS: ReadonlySet<GapKind> = new Set<GapKind>([
  "unbooked-stay",
  "unbooked-leg",
]);
const BRANCH_MODES: ReadonlySet<BranchMode> = new Set<BranchMode>([
  "replace-start",
  "splice",
  "replace-end",
]);

type GapFilter = "all" | "gaps" | "unbooked";

interface MutationAttribution {
  author: typeof AGENT_AUTHOR;
  authorLabel: string;
  nodeId: string;
  branch: string;
}

export interface WaybookToolMutation {
  toolName: string;
  tripId?: string;
  author: "agent";
  authorLabel: string;
  nodeId?: string;
  branch?: string;
  label?: string;
}

export interface WaybookToolApi {
  store: Store;
  dataDir?: string;
  onMutation?: (event: WaybookToolMutation) => void;
}

export interface WaybookToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint?: boolean;
  consequentialHint?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value;
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Missing required string argument "${key}"`);
  }
  return value;
}

function optionalString(
  record: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`Argument "${key}" must be a string`);
  }
  return value;
}

function requireRevision(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Argument "${key}" must be a non-negative integer`);
  }
  return value;
}

function optionalRecord(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  return asRecord(value, `Argument "${key}"`);
}

function requireNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Argument "${key}" must be a finite number`);
  }
  return value;
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Argument "${key}" must be a finite number`);
  }
  return value;
}

function optionalBoolean(
  record: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = record[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`Argument "${key}" must be a boolean`);
  }
  return value;
}

function optionalAgentName(
  record: Record<string, unknown>,
  fallback?: Record<string, unknown>,
): string {
  const raw =
    optionalString(record, "agentName") ??
    (fallback !== undefined
      ? optionalString(fallback, "agentName")
      : undefined);
  if (raw === undefined) {
    return DEFAULT_AGENT_NAME;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? DEFAULT_AGENT_NAME : trimmed;
}

function optionalLabel(
  record: Record<string, unknown>,
  fallback?: Record<string, unknown>,
): string | undefined {
  const raw =
    optionalString(record, "label") ??
    (fallback !== undefined ? optionalString(fallback, "label") : undefined);
  if (raw === undefined) {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed === "" ? undefined : trimmed;
}

// Creates an agent whose history nodes default to agent attribution for the caller's label.
function agentFor(api: WaybookToolApi, args: unknown): Agent {
  const record = isRecord(args) ? args : {};
  const source = isRecord(record.batch) ? record.batch : record;
  const authorLabel = optionalAgentName(record, source);
  return createAgent(api.store, {
    defaultAuthor: AGENT_AUTHOR,
    defaultAuthorLabel: authorLabel,
  });
}

function mutationMeta(authorLabel: string, label?: string): MutationMeta {
  const meta: MutationMeta = {
    author: AGENT_AUTHOR,
    authorLabel,
  };
  if (label !== undefined) {
    meta.label = label;
  }
  return meta;
}

interface MutationNotice {
  toolName: string;
  tripId?: string;
  authorLabel: string;
  nodeId?: string;
  branch?: string;
  label?: string;
}

// Reports a successful mutating tool call without letting a failing UI
// listener break the completed store mutation or its result.
function notifyMutation(api: WaybookToolApi, notice: MutationNotice): void {
  if (api.onMutation === undefined) {
    return;
  }
  const event: WaybookToolMutation = {
    toolName: notice.toolName,
    author: AGENT_AUTHOR,
    authorLabel: notice.authorLabel,
  };
  if (notice.tripId !== undefined) {
    event.tripId = notice.tripId;
  }
  if (notice.nodeId !== undefined) {
    event.nodeId = notice.nodeId;
  }
  if (notice.branch !== undefined) {
    event.branch = notice.branch;
  }
  if (notice.label !== undefined) {
    event.label = notice.label;
  }
  try {
    api.onMutation(event);
  } catch (error) {
    console.error("Waybook tool mutation listener failed", error);
  }
}

// Finds the branch whose tip is the current head, preferring the latest branch entry.
function activeBranchForGraph(graph: UndoGraph): string {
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

function attributionForGraph(
  graph: UndoGraph,
  authorLabel: string,
): MutationAttribution {
  const headNode = graph.nodes[graph.headId];
  if (headNode === undefined) {
    throw new Error(`Undo graph head "${graph.headId}" is missing`);
  }
  return {
    author: AGENT_AUTHOR,
    authorLabel,
    nodeId: headNode.id,
    branch: activeBranchForGraph(graph),
  };
}

async function attributionAfterMutation(
  agent: Agent,
  tripId: string,
  authorLabel: string,
): Promise<MutationAttribution> {
  const graph = await agent.getHistoryGraph(tripId);
  return attributionForGraph(graph, authorLabel);
}

function parseGapFilter(record: Record<string, unknown>): GapFilter {
  const raw = optionalString(record, "filter");
  if (raw === undefined) {
    return GAP_FILTER_ALL;
  }
  if (!GAP_FILTER_VALUES.has(raw)) {
    throw new Error(
      'Argument "filter" must be one of "all", "gaps" or "unbooked"',
    );
  }
  return raw as GapFilter;
}

function isUnbookedGap(gap: TimelineGap): boolean {
  return UNBOOKED_GAP_KINDS.has(gap.kind);
}

function isRealGap(gap: TimelineGap): boolean {
  return REAL_GAP_KINDS.has(gap.kind);
}

function gapMatchesFilter(gap: TimelineGap, filter: GapFilter): boolean {
  if (filter === GAP_FILTER_ALL) {
    return true;
  }
  if (filter === GAP_FILTER_UNBOOKED) {
    return isUnbookedGap(gap);
  }
  return isRealGap(gap);
}

function warnGapCount(gaps: readonly TimelineGap[]): number {
  let count = 0;
  for (const gap of gaps) {
    if (gap.severity === "warn") {
      count += 1;
    }
  }
  return count;
}

function unbookedGapCount(gaps: readonly TimelineGap[]): number {
  let count = 0;
  for (const gap of gaps) {
    if (isUnbookedGap(gap)) {
      count += 1;
    }
  }
  return count;
}

function dayLabelList(trip: Trip): DayDisplayLabel[] {
  const labels = computeDayLabels(trip);
  const result: DayDisplayLabel[] = [];
  for (const day of trip.days) {
    const label = labels.get(day.id);
    if (label !== undefined) {
      result.push(label);
    }
  }
  return result;
}

async function graphIfExists(
  api: WaybookToolApi,
  tripId: string,
): Promise<UndoGraph | null> {
  if (!api.store.getGraph) {
    return null;
  }
  const graph = await api.store.getGraph(tripId);
  return graph ?? null;
}

function parseBranchMode(record: Record<string, unknown>): BranchMode {
  const raw = requireString(record, "mode");
  if (!BRANCH_MODES.has(raw as BranchMode)) {
    throw new Error(
      'Argument "mode" must be one of "replace-start", "splice" or "replace-end"',
    );
  }
  return raw as BranchMode;
}

function parseRouteBranchInput(
  record: Record<string, unknown>,
): RouteBranchInput {
  const mode = parseBranchMode(record);
  const rawStops = record.stops;
  if (!Array.isArray(rawStops)) {
    throw new Error('Argument "stops" must be an array');
  }
  const stops: RouteBranchStop[] = [];
  for (let index = 0; index < rawStops.length; index += 1) {
    const stopRecord = asRecord(rawStops[index], `Argument "stops[${index}]"`);
    const name = requireString(stopRecord, "name");
    const lat = requireNumber(stopRecord, "lat");
    const lon = requireNumber(stopRecord, "lon");
    const nights =
      optionalNumber(stopRecord, "nights") ?? DEFAULT_ROUTE_STOP_NIGHTS;
    stops.push({ name, lat, lon, nights });
  }
  const input: RouteBranchInput = { mode, stops };
  const fromDayId = optionalString(record, "fromDayId");
  if (fromDayId !== undefined) {
    input.fromDayId = fromDayId;
  }
  const rejoinDayId = optionalString(record, "rejoinDayId");
  if (rejoinDayId !== undefined) {
    input.rejoinDayId = rejoinDayId;
  }
  return input;
}

function parseDetourCandidate(
  record: Record<string, unknown>,
): DetourCandidate {
  const name = requireString(record, "name");
  const lat = requireNumber(record, "lat");
  const lon = requireNumber(record, "lon");
  const nights = optionalNumber(record, "nights");
  const candidate: DetourCandidate = { name, lat, lon };
  if (nights !== undefined) {
    candidate.nights = nights;
  }
  return candidate;
}

function assertCurrentRevision(trip: Trip, revision: number): void {
  if (trip.revision !== revision) {
    throw new Error(
      `Stale revision: expected ${revision}, trip is at ${trip.revision}. Read the trip again.`,
    );
  }
}

function uniqueBranchName(graph: UndoGraph, baseName: string): string {
  let branchName = baseName;
  let suffix = BRANCH_NAME_SUFFIX_START;
  while (Object.hasOwn(graph.branches, branchName)) {
    branchName = `${baseName} ${suffix}`;
    suffix += 1;
  }
  return branchName;
}

function stripUndoSnapshot(
  node: UndoNode,
  includeSnapshots: boolean,
): Record<string, unknown> {
  const { snapshot, ...rest } = node;
  if (includeSnapshots) {
    return { ...rest, snapshot };
  }
  return rest;
}

function parseBatchArguments(args: unknown): Batch {
  const record = asRecord(args, "Tool arguments");
  const source = isRecord(record.batch) ? record.batch : record;
  const tripId = requireString(source, "tripId");
  const revision = requireRevision(source, "revision");
  const actions = source.actions;
  if (!Array.isArray(actions)) {
    throw new Error('Argument "actions" must be an array');
  }
  return {
    tripId,
    revision,
    actions: actions as Action[],
  };
}

function summarizeTrip(trip: Trip): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    id: trip.id,
    revision: trip.revision,
    title: trip.title,
    currency: trip.currency,
    dayCount: trip.days.length,
    entryCount: trip.entries.length,
    placeCount: trip.places.length,
  };
  if (trip.startDate !== undefined) {
    summary.startDate = trip.startDate;
  }
  if (trip.window !== undefined) {
    summary.window = trip.window;
  }
  return summary;
}

const TOOLS: WaybookToolDefinition[] = [
  {
    name: "waybook_describe",
    description:
      "Return Waybook's action schema, batch rules and a sample batch for local trip editing.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "waybook_list_trips",
    description:
      "List summaries of all local Waybook trips, including each trip's ID and current revision.",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_trip",
    description:
      "Read the full trip document for a trip ID, including its current revision needed for edits.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to read." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_create_trip",
    description:
      "Create a new blank local trip with an optional title, currency and trip window.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Trip title." },
        currency: {
          type: "string",
          description: "Three-letter uppercase ISO currency code, e.g. JPY.",
        },
        window: {
          type: "string",
          description: "Flexible trip window label.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "waybook_resolve",
    description:
      "Fuzzy-search days, places and entries in a trip by name, note, date, kind or ID.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to search." },
        query: {
          type: "string",
          description: "Fuzzy search text such as a place name or day title.",
        },
      },
      required: ["tripId", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_query_summary",
    description:
      "Summarize a trip's budget, duration, day labels, timeline gaps, history pointer and warnings. Pass displayCurrency " +
      "and fxRates (units of displayCurrency per one unit of trip currency) to convert totals.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to summarize." },
        displayCurrency: {
          type: "string",
          description:
            "Optional three-letter currency code for converted totals.",
        },
        fxRates: {
          type: "object",
          description:
            "Optional map of source currency code to units of displayCurrency per one source currency unit.",
          additionalProperties: { type: "number" },
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_batch",
    description:
      "Validate a batch and return plain-language describeChanges output without writing anything.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        actions: {
          type: "array",
          items: { type: "object" },
        },
      },
      required: ["tripId", "revision", "actions"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_apply_batch",
    description:
      "Atomically apply a revision-checked batch to a trip and return the new revision, attribution and a change summary.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        actions: {
          type: "array",
          items: { type: "object" },
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
        label: {
          type: "string",
          description: "Optional human-readable history label for this batch.",
        },
      },
      required: ["tripId", "revision", "actions"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_undo",
    description:
      "Revert the last applied batch for a trip at the given current revision.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to undo." },
        revision: {
          type: "number",
          description: "Current trip revision to undo from.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_export_trip",
    description:
      "Export a trip as a versioned Waybook backup JSON string for round-trip import.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to export." },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_import_trip",
    description:
      "Import a Waybook backup JSON string as a new trip with fresh IDs.",
    inputSchema: {
      type: "object",
      properties: {
        json: {
          type: "string",
          description:
            "Waybook backup JSON text produced by waybook_export_trip.",
        },
        agentName: {
          type: "string",
          description: "Optional human-readable agent name for attribution.",
        },
      },
      required: ["json"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_gaps",
    description:
      "List timeline gaps for a trip, optionally filtered to real gaps or unbooked items.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to inspect." },
        filter: {
          type: "string",
          enum: ["all", "gaps", "unbooked"],
          description: "Optional gap filter.",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_check_draft_clashes",
    description:
      "Check whether an unsaved draft entry clashes with booked stays, travel or activities.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to check against." },
        draft: { type: "object", description: "Draft entry fields to test." },
      },
      required: ["tripId", "draft"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_detour",
    description:
      "Preview inserting a candidate city into a trip's route as a ranked detour.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string", description: "Trip ID to preview against." },
        name: { type: "string", description: "Candidate city name." },
        lat: { type: "number", description: "Candidate latitude." },
        lon: { type: "number", description: "Candidate longitude." },
        nights: {
          type: "number",
          description: "Optional suggested nights at the candidate city.",
        },
      },
      required: ["tripId", "name", "lat", "lon"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_preview_route_branch",
    description:
      "Preview replacing a route segment with a multi-stop branch before applying anything.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        mode: {
          type: "string",
          enum: ["replace-start", "splice", "replace-end"],
        },
        stops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              lat: { type: "number" },
              lon: { type: "number" },
              nights: { type: "number" },
            },
            required: ["name", "lat", "lon"],
          },
        },
        fromDayId: { type: "string" },
        rejoinDayId: { type: "string" },
      },
      required: ["tripId", "mode", "stops"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_apply_route_branch",
    description:
      "Fork one attributed agent branch and apply a previewed multi-stop route branch atomically.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        mode: {
          type: "string",
          enum: ["replace-start", "splice", "replace-end"],
        },
        stops: {
          type: "array",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              lat: { type: "number" },
              lon: { type: "number" },
              nights: { type: "number" },
            },
            required: ["name", "lat", "lon"],
          },
        },
        fromDayId: { type: "string" },
        rejoinDayId: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "revision", "mode", "stops"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_get_history",
    description:
      "Read the undo graph head, branches and timeline nodes with attribution and metrics.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        includeSnapshots: {
          type: "boolean",
          description:
            "Include full trip snapshots on timeline nodes when true.",
        },
      },
      required: ["tripId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_checkpoint",
    description: "Save an attributed checkpoint milestone for a trip.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        label: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "label"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_fork_branch",
    description: "Fork an attributed named branch from an existing undo node.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        name: { type: "string" },
        fromNodeId: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "name"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_checkout",
    description:
      "Non-destructively check out an existing undo node and restore its trip snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        nodeId: { type: "string" },
        agentName: { type: "string" },
      },
      required: ["tripId", "revision", "nodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_compare_branches",
    description:
      "Compare metrics between two undo nodes as right-minus-left deltas.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        leftNodeId: { type: "string" },
        rightNodeId: { type: "string" },
      },
      required: ["tripId", "leftNodeId", "rightNodeId"],
      additionalProperties: false,
    },
  },
  {
    name: "waybook_undo_last_agent",
    description:
      "Restore the snapshot before the latest agent edit on the current branch without deleting history.",
    inputSchema: {
      type: "object",
      properties: {
        tripId: { type: "string" },
        revision: { type: "number" },
        agentName: { type: "string" },
      },
      required: ["tripId", "revision"],
      additionalProperties: false,
    },
  },
];

const READ_ONLY_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_describe",
  "waybook_list_trips",
  "waybook_get_trip",
  "waybook_resolve",
  "waybook_query_summary",
  "waybook_preview_batch",
  "waybook_export_trip",
  "waybook_get_gaps",
  "waybook_check_draft_clashes",
  "waybook_preview_detour",
  "waybook_preview_route_branch",
  "waybook_get_history",
  "waybook_compare_branches",
]);

const CONSEQUENTIAL_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_apply_batch",
  "waybook_undo",
  "waybook_import_trip",
  "waybook_apply_route_branch",
  "waybook_checkout",
  "waybook_undo_last_agent",
]);

export const MUTATING_TOOL_NAMES: ReadonlySet<string> = new Set<string>([
  "waybook_create_trip",
  "waybook_apply_batch",
  "waybook_undo",
  "waybook_import_trip",
  "waybook_apply_route_branch",
  "waybook_checkpoint",
  "waybook_fork_branch",
  "waybook_checkout",
  "waybook_undo_last_agent",
]);

export const WAYBOOK_TOOLS: readonly WaybookToolDefinition[] = TOOLS.map(
  (tool) => {
    const definition: WaybookToolDefinition = { ...tool };
    if (READ_ONLY_TOOL_NAMES.has(tool.name)) {
      definition.readOnlyHint = true;
    }
    if (CONSEQUENTIAL_TOOL_NAMES.has(tool.name)) {
      definition.consequentialHint = true;
    }
    return definition;
  },
);

async function handleDescribe(api: WaybookToolApi): Promise<unknown> {
  const agent = createAgent(api.store);
  const described = agent.describe();
  return {
    ...described,
    dataDir: api.dataDir,
  };
}

async function handleListTrips(api: WaybookToolApi): Promise<unknown> {
  const agent = createAgent(api.store);
  const trips = await agent.list();
  return {
    count: trips.length,
    trips: trips.map(summarizeTrip),
  };
}

async function handleGetTrip(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  return { trip };
}

async function handleCreateTrip(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const title = optionalString(record, "title");
  const currency = optionalString(record, "currency");
  const window = optionalString(record, "window");
  const agentName = optionalAgentName(record);
  const base = createTrip(title);
  if (currency !== undefined) {
    base.currency = currency;
  }
  if (window !== undefined) {
    base.window = window;
  }
  const canonical = validateTrip(base);
  await api.store.put(canonical, null);
  const agent = agentFor(api, args);
  const attribution = await attributionAfterMutation(
    agent,
    canonical.id,
    agentName,
  );
  notifyMutation(api, {
    toolName: "waybook_create_trip",
    tripId: canonical.id,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  return { trip: canonical, ...attribution };
}

async function handleResolve(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const query = record.query;
  if (typeof query !== "string") {
    throw new Error('Missing required string argument "query"');
  }
  const agent = createAgent(api.store);
  return agent.resolve(tripId, query);
}

function readFxRate(
  fxRates: Record<string, unknown> | undefined,
  sourceCurrency: string,
): number | undefined {
  if (fxRates === undefined) {
    return undefined;
  }
  const value = fxRates[sourceCurrency];
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(
      `Argument "fxRates.${sourceCurrency}" must be a positive finite number`,
    );
  }
  return value;
}

async function handleQuerySummary(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const displayCurrency = optionalString(record, "displayCurrency");
  const fxRates = optionalRecord(record, "fxRates");
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const budget = tripBudget(trip);
  const formattedBudget = {
    booked: formatCost(trip, budget.bookedMinor),
    planned: formatCost(trip, budget.plannedMinor),
    ideas: formatCost(trip, budget.ideasMinor),
  };
  const days = trip.days.map((day) => {
    const summary = daySummary(trip, day.id);
    const item: Record<string, unknown> = {
      id: day.id,
      title: day.title,
      kind: day.kind,
      stopCount: summary.stopCount,
      doneCount: summary.doneCount,
      durationMin: summary.durationMin,
      bookedMinor: summary.bookedMinor,
      plannedMinor: summary.plannedMinor,
      missingCurrencies: summary.missingCurrencies,
      warnings: summary.warnings,
    };
    if (day.date !== undefined) {
      item.date = day.date;
    }
    return item;
  });
  const allGaps = timelineGaps(trip);
  const gaps = {
    warnCount: warnGapCount(allGaps),
    unbookedCount: unbookedGapCount(allGaps),
    items: allGaps,
  };
  const historyGraph = await graphIfExists(api, tripId);
  const result: Record<string, unknown> = {
    tripId: trip.id,
    revision: trip.revision,
    currency: trip.currency,
    duration: tripDurationSummary(trip),
    dayLabels: dayLabelList(trip),
    budget,
    formattedBudget,
    days,
    gaps,
    warnings: tripWarnings(trip),
  };
  if (historyGraph !== null) {
    result.history = {
      headId: historyGraph.headId,
      activeBranch: activeBranchForGraph(historyGraph),
      branches: historyGraph.branches,
    };
  }
  if (displayCurrency !== undefined) {
    if (!CURRENCY_CODE_PATTERN.test(displayCurrency)) {
      throw new Error(
        'Argument "displayCurrency" must be a three-letter uppercase currency code',
      );
    }
    const rate =
      displayCurrency === trip.currency
        ? 1
        : readFxRate(fxRates, trip.currency);
    if (rate === undefined) {
      throw new Error(
        `Missing fxRates.${trip.currency} to convert from ${trip.currency} to ${displayCurrency}`,
      );
    }
    const converted = {
      bookedMinor: convertMinor(
        budget.bookedMinor,
        trip.currency,
        displayCurrency,
        rate,
      ),
      plannedMinor: convertMinor(
        budget.plannedMinor,
        trip.currency,
        displayCurrency,
        rate,
      ),
      ideasMinor: convertMinor(
        budget.ideasMinor,
        trip.currency,
        displayCurrency,
        rate,
      ),
    };
    result.fx = {
      fromCurrency: trip.currency,
      displayCurrency,
      rate,
      budget: converted,
      formattedBudget: {
        booked: formatMoney(converted.bookedMinor, displayCurrency),
        planned: formatMoney(converted.plannedMinor, displayCurrency),
        ideas: formatMoney(converted.ideasMinor, displayCurrency),
      },
    };
  }
  return result;
}

async function handlePreviewBatch(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const batch = parseBatchArguments(args);
  const agent = createAgent(api.store);
  const before = await agent.read(batch.tripId);
  const proposed = await agent.preview(batch);
  return {
    tripId: batch.tripId,
    baseRevision: before.revision,
    nextRevision: proposed.revision,
    changes: describeChanges(before, proposed),
    summary: summarizeChanges(before, proposed),
  };
}

async function handleApplyBatch(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const batch = parseBatchArguments(args);
  const record = asRecord(args, "Tool arguments");
  const source = isRecord(record.batch) ? record.batch : record;
  const agentName = optionalAgentName(record, source);
  const label = optionalLabel(record, source);
  const agent = agentFor(api, args);
  const before = await agent.read(batch.tripId);
  const applied = await agent.apply(batch, mutationMeta(agentName, label));
  const attribution = await attributionAfterMutation(
    agent,
    batch.tripId,
    agentName,
  );
  notifyMutation(api, {
    toolName: "waybook_apply_batch",
    tripId: batch.tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label,
  });
  return {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    changes: describeChanges(before, applied),
    summary: summarizeChanges(before, applied),
    trip: applied,
    ...attribution,
  };
}

async function handleUndo(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.undo(tripId, revision, mutationMeta(agentName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  notifyMutation(api, {
    toolName: "waybook_undo",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  return {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    trip: restored,
    ...attribution,
  };
}

async function handleExportTrip(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const agent = createAgent(api.store);
  const json = await agent.exportTrip(tripId);
  return { tripId, json };
}

async function handleImportTrip(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const json = requireString(record, "json");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const trip = await agent.importTrip(json);
  const attribution = await attributionAfterMutation(agent, trip.id, agentName);
  notifyMutation(api, {
    toolName: "waybook_import_trip",
    tripId: trip.id,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  return { trip, ...attribution };
}

async function handleGetGaps(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const filter = parseGapFilter(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const allGaps = timelineGaps(trip);
  const items = allGaps.filter((gap) => gapMatchesFilter(gap, filter));
  return {
    tripId,
    filter,
    warnCount: warnGapCount(allGaps),
    unbookedCount: unbookedGapCount(allGaps),
    items,
  };
}

async function handleCheckDraftClashes(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const draft = asRecord(
    record.draft,
    'Argument "draft"',
  ) as unknown as Partial<Entry>;
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const clashes = checkDraftClashes(trip, draft);
  return { tripId, clashes };
}

async function handlePreviewDetour(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const candidate = parseDetourCandidate(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const slots = previewDetour(trip, candidate);
  return { tripId, slots };
}

async function handlePreviewRouteBranch(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const input = parseRouteBranchInput(record);
  const agent = createAgent(api.store);
  const trip = await agent.read(tripId);
  const preview = previewRouteBranch(trip, input);
  return { tripId, label: formatBranchLabel(input.stops), preview };
}

async function handleApplyRouteBranch(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const input = parseRouteBranchInput(record);
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  assertCurrentRevision(before, revision);

  const preview = previewRouteBranch(before, input);
  if (preview === null) {
    throw new Error(
      "Route branch preview failed; check mode, stops, fromDayId and rejoinDayId",
    );
  }
  const graphBefore = await agent.getHistoryGraph(tripId);
  const branchName = uniqueBranchName(
    graphBefore,
    formatBranchLabel(input.stops),
  );
  const attributionMeta = mutationMeta(agentName);
  await agent.forkBranch(tripId, branchName, undefined, attributionMeta);
  const actions = buildRouteBranchActions(before, preview, input);
  const batch: Batch = {
    tripId,
    revision: before.revision,
    actions,
  };
  const applied = await agent.apply(batch, mutationMeta(agentName, branchName));
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  notifyMutation(api, {
    toolName: "waybook_apply_route_branch",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: branchName,
  });
  return {
    tripId: applied.id,
    previousRevision: before.revision,
    revision: applied.revision,
    trip: applied,
    branchName,
    ...attribution,
    changes: describeChanges(before, applied),
    summary: summarizeChanges(before, applied),
  };
}

async function handleGetHistory(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const includeSnapshots = optionalBoolean(record, "includeSnapshots") === true;
  const agent = createAgent(api.store);
  const graph = await agent.getHistoryGraph(tripId);
  const nodes = listUndoTimeline(graph).map((node) =>
    stripUndoSnapshot(node, includeSnapshots),
  );
  return {
    tripId,
    headId: graph.headId,
    mainBranch: graph.mainBranch,
    activeBranch: activeBranchForGraph(graph),
    branches: graph.branches,
    nodes,
  };
}

async function handleCheckpoint(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const label = requireString(record, "label");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const graph = await agent.checkpoint(tripId, label, mutationMeta(agentName));
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_checkpoint",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label,
  });
  return { tripId, label, ...attribution };
}

async function handleForkBranch(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const name = requireString(record, "name");
  const fromNodeId = optionalString(record, "fromNodeId");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const graph = await agent.forkBranch(
    tripId,
    name,
    fromNodeId,
    mutationMeta(agentName),
  );
  const attribution = attributionForGraph(graph, agentName);
  notifyMutation(api, {
    toolName: "waybook_fork_branch",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
    label: name,
  });
  return { tripId, name, ...attribution };
}

async function handleCheckout(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const nodeId = requireString(record, "nodeId");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.checkout(
    tripId,
    revision,
    nodeId,
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  notifyMutation(api, {
    toolName: "waybook_checkout",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  return {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    trip: restored,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    ...attribution,
  };
}

async function handleCompareBranches(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const leftNodeId = requireString(record, "leftNodeId");
  const rightNodeId = requireString(record, "rightNodeId");
  const agent = createAgent(api.store);
  const deltas = await agent.compareBranches(tripId, leftNodeId, rightNodeId);
  return { tripId, leftNodeId, rightNodeId, ...deltas };
}

async function handleUndoLastAgent(
  api: WaybookToolApi,
  args: unknown,
): Promise<unknown> {
  const record = asRecord(args, "Tool arguments");
  const tripId = requireString(record, "tripId");
  const revision = requireRevision(record, "revision");
  const agentName = optionalAgentName(record);
  const agent = agentFor(api, args);
  const before = await agent.read(tripId);
  const restored = await agent.undoLastAgent(
    tripId,
    revision,
    mutationMeta(agentName),
  );
  const attribution = await attributionAfterMutation(agent, tripId, agentName);
  notifyMutation(api, {
    toolName: "waybook_undo_last_agent",
    tripId,
    authorLabel: agentName,
    nodeId: attribution.nodeId,
    branch: attribution.branch,
  });
  return {
    tripId: restored.id,
    previousRevision: before.revision,
    revision: restored.revision,
    trip: restored,
    changes: describeChanges(before, restored),
    summary: summarizeChanges(before, restored),
    ...attribution,
  };
}

const TOOL_HANDLERS: Record<
  string,
  (api: WaybookToolApi, args: unknown) => Promise<unknown>
> = {
  waybook_describe: handleDescribe,
  waybook_list_trips: handleListTrips,
  waybook_get_trip: handleGetTrip,
  waybook_create_trip: handleCreateTrip,
  waybook_resolve: handleResolve,
  waybook_query_summary: handleQuerySummary,
  waybook_preview_batch: handlePreviewBatch,
  waybook_apply_batch: handleApplyBatch,
  waybook_undo: handleUndo,
  waybook_export_trip: handleExportTrip,
  waybook_import_trip: handleImportTrip,
  waybook_get_gaps: handleGetGaps,
  waybook_check_draft_clashes: handleCheckDraftClashes,
  waybook_preview_detour: handlePreviewDetour,
  waybook_preview_route_branch: handlePreviewRouteBranch,
  waybook_apply_route_branch: handleApplyRouteBranch,
  waybook_get_history: handleGetHistory,
  waybook_checkpoint: handleCheckpoint,
  waybook_fork_branch: handleForkBranch,
  waybook_checkout: handleCheckout,
  waybook_compare_branches: handleCompareBranches,
  waybook_undo_last_agent: handleUndoLastAgent,
};

// Executes one named Waybook tool against the supplied store API.
export async function executeWaybookTool(
  api: WaybookToolApi,
  name: string,
  args: unknown,
): Promise<unknown> {
  if (!Object.hasOwn(TOOL_HANDLERS, name)) {
    throw new Error(`Unknown tool "${name}"`);
  }
  return TOOL_HANDLERS[name](api, args);
}
