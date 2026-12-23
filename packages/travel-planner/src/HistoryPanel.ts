import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { currencyDigits } from "./fx.ts";
import { formatCost } from "./model.ts";
import type { Trip } from "./types.ts";
import {
  compareUndoNodes,
  listUndoTimeline,
  type UndoGraph,
  type UndoNode,
  type UndoNodeKind,
} from "./undoTree.ts";
import "./history.css";

const NO_SELECTION = "";
const CHECKPOINT_PLACEHOLDER = "Before Berlin test";
const BRANCH_PLACEHOLDER = "With Berlin";
const FORK_SELECT_LABEL = "Fork from version";
const CLOSE_ICON_PATH = "M4 4l8 8M12 4l-8 8";
const CURRENT_LABEL = "Current";
const COMPARE_LABEL = "Compare";
const RESTORE_LABEL = "Restore";
const MAIN_BRANCH_HINT = "Main branch";
const NO_NODE_SELECTION = "";
const COMPARE_EMPTY_HINT = "Check any two versions above to compare deltas.";
const CLEAR_COMPARE_LABEL = "Clear compare";
const AGENT_AUTHOR = "agent";
const SYSTEM_AUTHOR = "system";
const AGENT_BADGE_FALLBACK = "Agent";
const SYSTEM_BADGE_LABEL = "System";
const UNDO_LAST_AGENT_LABEL = "Undo last agent edit";
const UNDO_LAST_AGENT_HINT = "Undo the latest agent edit — it stays in History";
const AGENT_BADGE_HINT_PREFIX = "Edited by ";

type NodeKindMeta = {
  readonly label: string;
  readonly path: string;
};

const NODE_KIND_META: Record<UndoNodeKind, NodeKindMeta> = {
  root: { label: "Root", path: "M8 2.5 13.5 8 8 13.5 2.5 8Z" },
  checkpoint: {
    label: "Checkpoint",
    path: "M4.5 13V3.5h6l-1.5 2.5 1.5 2h-6",
  },
  branch: {
    label: "Branch",
    path: "M4.5 3v10M4.5 8c3.5 0 6-1.8 6-5M10.5 3l2 1.5-2 1.5",
  },
  edit: {
    label: "Edit",
    path: "M3 13l.8-3.2 7-7 2.4 2.4-7 7L3 13ZM9.6 3.8l2.4 2.4",
  },
  restore: {
    label: "Restore",
    path: "M3.5 8a4.5 4.5 0 1 0 1.4-3.3M3.5 3.5v2.4h2.4",
  },
  promote: {
    label: "Promote",
    path: "M8 13V3.5M4.5 7 8 3.5 11.5 7",
  },
};

const TIMESTAMP_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const INTEGER_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const TripData = Schema.declare<Trip>(
  (value): value is Trip =>
    typeof value === "object" &&
    value !== null &&
    "days" in value &&
    Array.isArray((value as { days?: unknown }).days),
);

const GraphData = Schema.declare<UndoGraph>(
  (value): value is UndoGraph =>
    typeof value === "object" &&
    value !== null &&
    "headId" in value &&
    "nodes" in value &&
    "branches" in value,
);

const HistoryPanelProps = Schema.Struct({
  trip: TripData,
  graph: GraphData,
  busy: Schema.Boolean,
  error: Schema.String,
});

export const HistoryPanelEvents = UiSchema.TaggedEnum({
  Close: {},
  Checkpoint: { label: Schema.String },
  Fork: { name: Schema.String, fromNodeId: Schema.String },
  Checkout: { nodeId: Schema.String },
  UndoLastAgent: {},
});

const HistoryModelSchema = Schema.Struct({
  checkpointLabel: Schema.String,
  branchName: Schema.String,
  forkFromNodeId: Schema.String,
  compareLeftId: Schema.String,
  compareRightId: Schema.String,
});

type HistoryModel = typeof HistoryModelSchema.Type;

const HistoryMessage = UiSchema.TaggedEnum({
  UpdatedCheckpointLabel: { value: Schema.String },
  SubmittedCheckpoint: {},
  UpdatedBranchName: { value: Schema.String },
  UpdatedForkFrom: { nodeId: Schema.String },
  SubmittedFork: {},
  ToggledCompare: { nodeId: Schema.String, checked: Schema.Boolean },
  ClickedClearCompare: {},
  ClickedRestore: { nodeId: Schema.String },
  ClickedUndoLastAgent: {},
  ClickedClose: {},
  ResetForTrip: {},
});

interface BranchGroup {
  readonly branch: string;
  readonly nodes: UndoNode[];
}

interface CompareRow {
  readonly key: string;
  readonly label: string;
  readonly left: string;
  readonly right: string;
  readonly delta: string;
  readonly tone: "up" | "down" | "same";
}

function initialModel(graph: UndoGraph): HistoryModel {
  return {
    checkpointLabel: "",
    branchName: "",
    forkFromNodeId: graph.headId,
    compareLeftId: NO_NODE_SELECTION,
    compareRightId: NO_NODE_SELECTION,
  };
}

function findNode(graph: UndoGraph, nodeId: string): UndoNode | undefined {
  if (nodeId === NO_NODE_SELECTION) {
    return undefined;
  }
  if (!Object.hasOwn(graph.nodes, nodeId)) {
    return undefined;
  }
  return graph.nodes[nodeId];
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.valueOf())) {
    return iso;
  }
  return TIMESTAMP_FORMAT.format(date);
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  return INTEGER_FORMAT.format(Math.round(value));
}

function formatKm(km: number): string {
  return formatNumber(Math.max(0, km));
}

function formatCompactCost(trip: Trip, minor: number): string {
  const safeMinor = Number.isFinite(minor) ? Math.max(0, Math.round(minor)) : 0;
  try {
    const digits = currencyDigits(trip.currency);
    const major = safeMinor / 10 ** digits;
    const compact = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: trip.currency,
      notation: "compact",
      maximumFractionDigits: 1,
    }).format(major);
    return compact.replace(/K/g, "k");
  } catch {
    return formatCost(trip, safeMinor);
  }
}

function formatCompactMetrics(trip: Trip, node: UndoNode): string {
  const totalMinor = node.metrics.bookedMinor + node.metrics.plannedMinor;
  return [
    `${formatNumber(node.metrics.days)}d`,
    `${formatNumber(node.metrics.stops)} stops`,
    `${formatKm(node.metrics.km)} km`,
    formatCompactCost(trip, totalMinor),
  ].join(" · ");
}

function formatSignedMetric(value: number, suffix = ""): string {
  const rounded = Math.round(Number.isFinite(value) ? value : 0);
  if (rounded === 0) {
    return `0${suffix}`;
  }
  const magnitude = INTEGER_FORMAT.format(Math.abs(rounded));
  return `${rounded > 0 ? "+" : "−"}${magnitude}${suffix}`;
}

function formatSignedCost(trip: Trip, deltaMinor: number): string {
  const rounded = Number.isFinite(deltaMinor) ? Math.round(deltaMinor) : 0;
  if (rounded === 0) {
    return formatCost(trip, 0);
  }
  const magnitude = formatCost(trip, Math.abs(rounded));
  return `${rounded > 0 ? "+" : "−"}${magnitude}`;
}

function toneForDelta(value: number): CompareRow["tone"] {
  if (value > 0) {
    return "up";
  }
  if (value < 0) {
    return "down";
  }
  return "same";
}

function buildCompareRows(
  trip: Trip,
  left: UndoNode,
  right: UndoNode,
): CompareRow[] {
  const deltas = compareUndoNodes(left, right);
  return [
    {
      key: "days",
      label: "Days",
      left: formatNumber(left.metrics.days),
      right: formatNumber(right.metrics.days),
      delta: formatSignedMetric(deltas.daysDelta, "d"),
      tone: toneForDelta(deltas.daysDelta),
    },
    {
      key: "stops",
      label: "Stops",
      left: formatNumber(left.metrics.stops),
      right: formatNumber(right.metrics.stops),
      delta: formatSignedMetric(deltas.stopsDelta),
      tone: toneForDelta(deltas.stopsDelta),
    },
    {
      key: "ideas",
      label: "Ideas",
      left: formatNumber(left.metrics.ideas),
      right: formatNumber(right.metrics.ideas),
      delta: formatSignedMetric(deltas.ideasDelta),
      tone: toneForDelta(deltas.ideasDelta),
    },
    {
      key: "km",
      label: "Distance",
      left: `${formatKm(left.metrics.km)} km`,
      right: `${formatKm(right.metrics.km)} km`,
      delta: `${formatSignedMetric(deltas.kmDelta)} km`,
      tone: toneForDelta(deltas.kmDelta),
    },
    {
      key: "booked",
      label: "Booked",
      left: formatCost(trip, left.metrics.bookedMinor),
      right: formatCost(trip, right.metrics.bookedMinor),
      delta: formatSignedCost(trip, deltas.bookedDeltaMinor),
      tone: toneForDelta(deltas.bookedDeltaMinor),
    },
    {
      key: "planned",
      label: "Planned",
      left: formatCost(trip, left.metrics.plannedMinor),
      right: formatCost(trip, right.metrics.plannedMinor),
      delta: formatSignedCost(trip, deltas.plannedDeltaMinor),
      tone: toneForDelta(deltas.plannedDeltaMinor),
    },
  ];
}

function groupNodesByBranch(nodes: readonly UndoNode[]): BranchGroup[] {
  const groups = new Map<string, UndoNode[]>();
  for (const node of nodes) {
    const existing = groups.get(node.branch);
    if (existing !== undefined) {
      existing.push(node);
      continue;
    }
    groups.set(node.branch, [node]);
  }
  return [...groups.entries()].map(([branch, branchNodes]) => ({
    branch,
    nodes: branchNodes,
  }));
}

// Picks the agent badge text, preferring the stored author label when present.
function agentBadgeLabel(node: UndoNode): string {
  const label = node.authorLabel?.trim() ?? "";
  return label === "" ? AGENT_BADGE_FALLBACK : label;
}

// Walks parent links from headId to match agent.undoLastAgent() exactly.
function hasUndoableAgentNode(graph: UndoGraph): boolean {
  const seen = new Set<string>();
  let currentId: string | null = graph.headId;
  while (currentId !== null && !seen.has(currentId)) {
    seen.add(currentId);
    const node: UndoNode | undefined = graph.nodes[currentId];
    if (node === undefined) {
      break;
    }
    if (node.author === AGENT_AUTHOR && node.parentId !== null) {
      return true;
    }
    currentId = node.parentId;
  }
  return false;
}

function toggleCompare(
  model: HistoryModel,
  nodeId: string,
  checked: boolean,
): HistoryModel {
  if (!checked) {
    if (model.compareLeftId === nodeId) {
      return {
        ...model,
        compareLeftId: model.compareRightId,
        compareRightId: NO_NODE_SELECTION,
      };
    }
    if (model.compareRightId === nodeId) {
      return { ...model, compareRightId: NO_NODE_SELECTION };
    }
    return model;
  }
  if (model.compareLeftId === nodeId || model.compareRightId === nodeId) {
    return model;
  }
  if (model.compareLeftId === NO_NODE_SELECTION) {
    return { ...model, compareLeftId: nodeId };
  }
  if (model.compareRightId === NO_NODE_SELECTION) {
    return { ...model, compareRightId: nodeId };
  }
  return {
    ...model,
    compareLeftId: model.compareRightId,
    compareRightId: nodeId,
  };
}

export const HistoryPanel = Html.component({
  name: "HistoryPanel",
  props: HistoryPanelProps,
  model: HistoryModelSchema,
  message: HistoryMessage,
  events: HistoryPanelEvents,
}).make({
  init: ($) => initialModel($.props.graph),
  onPropsChange: (props, previous) => {
    if (
      props.trip.id !== previous.trip.id ||
      props.graph.tripId !== previous.graph.tripId
    ) {
      return HistoryMessage.ResetForTrip();
    }
    return undefined;
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      {
        key: "Escape",
        message: HistoryMessage.ClickedClose(),
        whileTyping: true,
      },
    ]),
  ],
  update: {
    UpdatedCheckpointLabel: ($, { value }) =>
      $.evolve({ checkpointLabel: value }),
    SubmittedCheckpoint: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      const label = $.model.checkpointLabel.trim();
      if (label === "") {
        return $.model;
      }
      return $.set({ ...$.model, checkpointLabel: "" }).emit(
        HistoryPanelEvents.Checkpoint({ label }),
      );
    },
    UpdatedBranchName: ($, { value }) => $.evolve({ branchName: value }),
    UpdatedForkFrom: ($, { nodeId }) => $.evolve({ forkFromNodeId: nodeId }),
    SubmittedFork: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      const name = $.model.branchName.trim();
      if (name === "") {
        return $.model;
      }
      const selected = findNode($.props.graph, $.model.forkFromNodeId);
      const fromNodeId =
        selected !== undefined
          ? selected.id
          : findNode($.props.graph, $.props.graph.headId)?.id;
      if (fromNodeId === undefined) {
        return $.model;
      }
      return $.set({ ...$.model, branchName: "" }).emit(
        HistoryPanelEvents.Fork({ name, fromNodeId }),
      );
    },
    ToggledCompare: ($, { nodeId, checked }) => {
      if (findNode($.props.graph, nodeId) === undefined) {
        return $.model;
      }
      return $.set(toggleCompare($.model, nodeId, checked));
    },
    ClickedClearCompare: ($) =>
      $.set({
        ...$.model,
        compareLeftId: NO_NODE_SELECTION,
        compareRightId: NO_NODE_SELECTION,
      }),
    ClickedRestore: ($, { nodeId }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (nodeId === $.props.graph.headId) {
        return $.model;
      }
      if (findNode($.props.graph, nodeId) === undefined) {
        return $.model;
      }
      return $.emit(HistoryPanelEvents.Checkout({ nodeId }));
    },
    ClickedUndoLastAgent: ($) => {
      if ($.props.busy || !hasUndoableAgentNode($.props.graph)) {
        return $.model;
      }
      return $.emit(HistoryPanelEvents.UndoLastAgent());
    },
    ClickedClose: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      return $.emit(HistoryPanelEvents.Close());
    },
    ResetForTrip: ($) => $.set(initialModel($.props.graph)),
  },
  view: (h, model) => {
    const { trip, graph, busy, error } = h.props;
    const timeline = listUndoTimeline(graph);
    const branchGroups = groupNodesByBranch(timeline);
    const selectedFork = findNode(graph, model.forkFromNodeId);
    const forkFromId =
      selectedFork !== undefined ? selectedFork.id : graph.headId;
    const leftNode = findNode(graph, model.compareLeftId);
    const rightNode = findNode(graph, model.compareRightId);
    const compareRows =
      leftNode !== undefined && rightNode !== undefined
        ? buildCompareRows(trip, leftNode, rightNode)
        : [];
    const checkpointReady = !busy && model.checkpointLabel.trim() !== "";
    const forkReady = !busy && model.branchName.trim() !== "";
    const canUndoAgent = hasUndoableAgentNode(graph);

    const icon = (path: string, className = "wb-history__icon") =>
      h.svg
        .class(className)
        .attrs({
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .children(h.path.attrs({ d: path }));

    const authorBadge = (node: UndoNode) => {
      if (node.author === AGENT_AUTHOR) {
        const label = agentBadgeLabel(node);
        return h.span
          .class("wb-history__author-badge", "wb-history__author-badge--agent")
          .attr("title", `${AGENT_BADGE_HINT_PREFIX}${label}`)
          .children(label);
      }
      if (node.author === SYSTEM_AUTHOR) {
        return h.span
          .class("wb-history__author-badge", "wb-history__author-badge--system")
          .attr("title", "System change")
          .children(SYSTEM_BADGE_LABEL);
      }
      return null;
    };

    const kindIcon = (kind: UndoNodeKind) => {
      const meta = NODE_KIND_META[kind];
      return h.span
        .class("wb-history__kind")
        .attrs({ title: meta.label, role: "img", "aria-label": meta.label })
        .attr("data-kind", kind)
        .children(icon(meta.path, "wb-history__kind-icon"));
    };

    const branchGroupView = (group: BranchGroup) =>
      h.div
        .key(group.branch)
        .class("wb-history__branch-group")
        .children(
          h.div.class("wb-history__branch-head").children(
            h.span
              .class(
                "wb-history__branch-badge",
                group.branch === graph.mainBranch && "is-main",
              )
              .attr(
                "title",
                group.branch === graph.mainBranch
                  ? MAIN_BRANCH_HINT
                  : undefined,
              )
              .children(group.branch),
            h.span
              .class("wb-history__branch-count")
              .children(
                `${group.nodes.length} ${group.nodes.length === 1 ? "version" : "versions"}`,
              ),
          ),
          h.ul.class("wb-history__nodes").children(
            group.nodes.map((node) => {
              const isCurrent = node.id === graph.headId;
              const isCompared =
                node.id === model.compareLeftId ||
                node.id === model.compareRightId;
              return h.li
                .key(node.id)
                .class(
                  "wb-history__node",
                  isCurrent && "is-current",
                  isCompared && "is-compared",
                )
                .attr("data-kind", node.kind)
                .children(
                  h.div.class("wb-history__node-head").children(
                    kindIcon(node.kind),
                    h.div
                      .class("wb-history__node-text")
                      .children(
                        h.div
                          .class("wb-history__node-label-row")
                          .children(
                            h.span
                              .class("wb-history__node-label")
                              .children(node.label),
                            authorBadge(node),
                            isCurrent &&
                              h.span
                                .class("wb-history__current")
                                .children(CURRENT_LABEL),
                          ),
                        h.p
                          .class("wb-history__node-meta")
                          .children(
                            `${NODE_KIND_META[node.kind].label} · ${formatTimestamp(node.createdAt)}`,
                          ),
                      ),
                    h.button
                      .attr("type", "button")
                      .class("wb-history__restore-btn")
                      .disabled(busy || isCurrent)
                      .attr(
                        "title",
                        isCurrent
                          ? "Already viewing this version"
                          : "Restore this version",
                      )
                      .on(
                        "click",
                        HistoryMessage.ClickedRestore({ nodeId: node.id }),
                      )
                      .children(RESTORE_LABEL),
                  ),
                  h.div.class("wb-history__node-foot").children(
                    h.p
                      .class("wb-history__metrics")
                      .children(formatCompactMetrics(trip, node)),
                    h.label.class("wb-history__compare-toggle").children(
                      h.input
                        .class("wb-history__checkbox")
                        .attrs({ type: "checkbox" })
                        .checked(isCompared)
                        .disabled(busy)
                        .on("change", ({ checked }) =>
                          HistoryMessage.ToggledCompare({
                            nodeId: node.id,
                            checked,
                          }),
                        ),
                      h.span.children(COMPARE_LABEL),
                    ),
                  ),
                );
            }),
          ),
        );

    const closeIcon = icon(CLOSE_ICON_PATH, "wb-history__close-icon");

    const treeSection = h.section
      .class("wb-history__section")
      .attrs({ "aria-label": "Branching undo tree" })
      .children(
        h.div
          .class("wb-history__section-head")
          .children(
            h.h3.class("wb-history__section-title").children("History tree"),
            h.span
              .class("wb-history__section-meta")
              .children(
                `${timeline.length} ${timeline.length === 1 ? "version" : "versions"}`,
              ),
          ),
        timeline.length === 0
          ? h.p.class("wb-history__hint").children("No versions recorded yet.")
          : h.div
              .class("wb-history__branch-groups")
              .children(branchGroups.map(branchGroupView)),
      );

    const compareReady = leftNode !== undefined && rightNode !== undefined;
    const compareSection = h.section
      .class("wb-history__section")
      .attrs({ "aria-label": "Branch compare" })
      .children(
        h.div
          .class("wb-history__section-head")
          .children(
            h.h3.class("wb-history__section-title").children("Branch compare"),
            compareReady
              ? h.button
                  .attr("type", "button")
                  .class("wb-history__btn wb-history__btn--quiet")
                  .disabled(busy)
                  .on("click", HistoryMessage.ClickedClearCompare())
                  .children(CLEAR_COMPARE_LABEL)
              : null,
          ),
        compareReady
          ? h.div
              .class("wb-history__compare-card")
              .attr("role", "group")
              .attr(
                "aria-label",
                `Compare ${leftNode.label} with ${rightNode.label}`,
              )
              .children(
                h.div
                  .class("wb-history__compare-head")
                  .children(
                    h.div
                      .class("wb-history__compare-node")
                      .children(
                        h.span
                          .class("wb-history__branch-badge")
                          .children(leftNode.branch),
                        h.span
                          .class("wb-history__compare-label")
                          .children(leftNode.label),
                      ),
                    h.span
                      .class("wb-history__compare-arrow")
                      .attr("aria-hidden", "true")
                      .children("→"),
                    h.div
                      .class("wb-history__compare-node")
                      .children(
                        h.span
                          .class("wb-history__branch-badge")
                          .children(rightNode.branch),
                        h.span
                          .class("wb-history__compare-label")
                          .children(rightNode.label),
                      ),
                  ),
                h.table
                  .class("wb-history__compare-table")
                  .children(
                    h.thead.children(
                      h.tr.children(
                        h.th.attr("scope", "col").children("Metric"),
                        h.th.attr("scope", "col").children("Base"),
                        h.th.attr("scope", "col").children("Against"),
                        h.th.attr("scope", "col").children("Δ"),
                      ),
                    ),
                    h.tbody.children(
                      compareRows.map((row) =>
                        h.tr
                          .key(row.key)
                          .children(
                            h.th.attr("scope", "row").children(row.label),
                            h.td
                              .class("wb-history__compare-value")
                              .children(row.left),
                            h.td
                              .class("wb-history__compare-value")
                              .children(row.right),
                            h.td
                              .class(
                                "wb-history__compare-delta",
                                `is-${row.tone}`,
                              )
                              .children(row.delta),
                          ),
                      ),
                    ),
                  ),
              )
          : h.p.class("wb-history__hint").children(COMPARE_EMPTY_HINT),
      );

    return h.aside
      .class("wb-history", busy && "is-busy")
      .attrs({
        role: "complementary",
        "aria-label": "History",
        "aria-busy": busy ? "true" : "false",
      })
      .children(
        h.header.class("wb-history__head").children(
          h.div
            .class("wb-history__heading")
            .children(
              h.p
                .class("wb-history__kicker")
                .children(
                  h.span.class("wb-history__kicker-title").children(trip.title),
                  h.span
                    .class("wb-history__kicker-dot")
                    .attr("aria-hidden", "true"),
                  h.span.children("History"),
                ),
              h.h2.class("wb-history__title").children("History"),
              h.p
                .class("wb-history__subtitle")
                .children(
                  "Checkpoints, branches, and version history — nothing is ever lost.",
                ),
            ),
          h.button
            .attr("type", "button")
            .class("wb-history__icon-btn")
            .disabled(busy)
            .attrs({
              "aria-label": "Close history panel",
              title: "Close (Esc)",
            })
            .on("click", HistoryMessage.ClickedClose())
            .children(closeIcon),
        ),
        error !== ""
          ? h.p.class("wb-history__alert").attr("role", "alert").children(error)
          : null,
        h.div.class("wb-history__body").children(
          h.section
            .class("wb-history__section wb-history__section--first")
            .attrs({ "aria-label": "Checkpoints and branches" })
            .children(
              h.div
                .class("wb-history__section-head")
                .children(
                  h.h3
                    .class("wb-history__section-title")
                    .children("Checkpoints & branches"),
                  canUndoAgent
                    ? h.button
                        .attr("type", "button")
                        .class("wb-history__btn wb-history__undo-agent")
                        .disabled(busy)
                        .attr("title", UNDO_LAST_AGENT_HINT)
                        .on("click", HistoryMessage.ClickedUndoLastAgent())
                        .children(UNDO_LAST_AGENT_LABEL)
                    : null,
                ),
              h.form
                .class("wb-history__inline-form")
                .attr("novalidate", "")
                .on("submit", HistoryMessage.SubmittedCheckpoint())
                .children(
                  h.input
                    .class("wb-history__input")
                    .attrs({
                      type: "text",
                      placeholder: CHECKPOINT_PLACEHOLDER,
                      autocomplete: "off",
                      "aria-label": "Checkpoint label",
                    })
                    .value(model.checkpointLabel)
                    .disabled(busy)
                    .on("input", ({ value }) =>
                      HistoryMessage.UpdatedCheckpointLabel({ value }),
                    ),
                  h.button
                    .attr("type", "submit")
                    .class("wb-history__btn wb-history__btn--primary")
                    .disabled(!checkpointReady)
                    .children("Save checkpoint"),
                ),
              h.form
                .class("wb-history__fork-form")
                .attr("novalidate", "")
                .on("submit", HistoryMessage.SubmittedFork())
                .children(
                  h.input
                    .class("wb-history__input")
                    .attrs({
                      type: "text",
                      placeholder: BRANCH_PLACEHOLDER,
                      autocomplete: "off",
                      "aria-label": "Branch name",
                    })
                    .value(model.branchName)
                    .disabled(busy)
                    .on("input", ({ value }) =>
                      HistoryMessage.UpdatedBranchName({ value }),
                    ),
                  h.select
                    .class("wb-history__select")
                    .disabled(busy || timeline.length === 0)
                    .attr("aria-label", FORK_SELECT_LABEL)
                    .value(forkFromId)
                    .on("change", ({ value }) =>
                      HistoryMessage.UpdatedForkFrom({ nodeId: value }),
                    )
                    .children(
                      timeline.map((node) =>
                        h.option
                          .key(node.id)
                          .attr("value", node.id)
                          .children(`${node.label} · ${node.branch}`),
                      ),
                    ),
                  h.button
                    .attr("type", "submit")
                    .class("wb-history__btn")
                    .disabled(!forkReady)
                    .children("Fork branch"),
                ),
            ),
          treeSection,
          compareSection,
        ),
      );
  },
});
