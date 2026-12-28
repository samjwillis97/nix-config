import { formatAgentOwnerSnippets } from "../bundleCViews.ts";
import { summarizeChanges } from "../changes.ts";
import { propose } from "../model.ts";
import type { Trip, TripProposal } from "../types.ts";
import { safeExternalUrl } from "../uiShared.ts";
import { resolveMobileSyncTone, type MobileBuilder } from "./MobileChrome.ts";

export interface MobileAgentTabProps<Msg> {
  trip: Trip;
  syncEnabled: boolean;
  syncState: "local" | "connecting" | "synced" | "offline" | "error";
  syncPeerCount: number;
  syncPendingCount: number;
  syncShareLink: string;
  syncError: string;
  canUndoAgent: boolean;
  busy: boolean;
  savedMessage?: string;
  onEnableSync: Msg;
  onCopyShareLink: (link: string) => Msg;
  onOpenSyncSettings: Msg;
  onUndoLastAgent: Msg;
  onAcceptProposal: (proposalId: string) => Msg;
  onInspectProposalOnMap: (proposalId: string) => Msg;
  onBranchProposal: (proposalId: string) => Msg;
  onDismissProposal: (proposalId: string) => Msg;
  onOpenPasteCapture: Msg;
  onCopyCliCommand: (command: string) => Msg;
}

const MAX_PROPOSAL_LINES = 6;
const MCP_SERVER_PATH = "packages/travel-planner/server/mcp.ts";
const WAYBOOK_MCP_PAIR_COMMAND = "waybook-mcp pair";
const CLAUDE_MCP_COMMAND = `claude mcp add waybook -- node ${MCP_SERVER_PATH}`;
const OPENCODE_JSON_SNIPPET = JSON.stringify(
  {
    mcp: {
      waybook: {
        type: "local",
        command: ["node", MCP_SERVER_PATH],
      },
    },
  },
  null,
  2,
);

function formatSyncSummary(
  syncEnabled: boolean,
  syncState: MobileAgentTabProps<unknown>["syncState"],
  syncPeerCount: number,
  syncPendingCount: number,
): string {
  if (!syncEnabled || syncState === "local") {
    return "Local only on this device";
  }
  if (syncState === "error") {
    return "Sync error";
  }
  if (syncState === "offline") {
    return syncPendingCount > 0 ? `Offline · ${syncPendingCount} pending` : "Offline";
  }
  if (syncState === "connecting") {
    return "Syncing…";
  }
  return syncPeerCount >= 2 ? `Synced · ${syncPeerCount} devices` : "Synced · Live link ready";
}

function describeProposal(
  tripWithoutProposals: Trip,
  proposal: TripProposal,
): { hasConflict: boolean; lines: string[]; hiddenCount: number } {
  try {
    const preview = propose(tripWithoutProposals, {
      tripId: tripWithoutProposals.id,
      revision: tripWithoutProposals.revision,
      actions: proposal.actions,
    });
    const allLines = summarizeChanges(tripWithoutProposals, preview).filter(
      (line) => line !== "No changes",
    );
    const lines = allLines.slice(0, MAX_PROPOSAL_LINES);
    return {
      hasConflict: false,
      lines,
      hiddenCount: Math.max(0, allLines.length - lines.length),
    };
  } catch {
    return { hasConflict: true, lines: [], hiddenCount: 0 };
  }
}

function svgIcon<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  size: number,
  className: string,
  ...paths: ReadonlyArray<string>
) {
  return h.svg
    .attrs({
      width: String(size),
      height: String(size),
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.6",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class(className)
    .children(...paths.map((d) => h.path.attr("d", d)));
}

export function renderMobileAgentTab<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileAgentTabProps<Msg>,
) {
  const { trip } = props;
  const proposals = trip.proposals ?? [];
  const tripWithoutProposals: Trip =
    trip.proposals === undefined
      ? trip
      : (() => {
          const copy = { ...trip };
          delete copy.proposals;
          return copy;
        })();
  const dayTitleById = new Map(trip.days.map((day) => [day.id, day.title]));
  const syncTone = resolveMobileSyncTone(
    props.syncEnabled,
    props.syncState,
    props.syncPendingCount,
    props.syncPeerCount,
  );
  const syncSummary = formatSyncSummary(
    props.syncEnabled,
    props.syncState,
    props.syncPeerCount,
    props.syncPendingCount,
  );

  const { remoteMcpUrl } = formatAgentOwnerSnippets(
    "",
    MCP_SERVER_PATH,
    typeof window !== "undefined" ? window.location.origin : undefined,
  );

  const renderCliSnippet = (label: string, code: string) =>
    h.div
      .class("wb-m-code-block")
      .children(
        h.div
          .class("wb-m-code-block__head")
          .children(
            h.span.class("wb-m-code-block__label").children(label),
            h.button
              .attr("type", "button")
              .class("wb-m-btn wb-m-btn--ghost wb-m-btn--compact")
              .on("click", props.onCopyCliCommand(code))
              .children("Copy"),
          ),
        h.pre.class("wb-m-code-block__pre").children(code),
      );

  return h.section
    .class("wb-m-agent wb-mobile-only")
    .attr("aria-label", "Agent and sync")
    .children(
      h.section
        .class("wb-m-card")
        .attr("aria-label", "Share and live sync")
        .children(
          h.div.class("wb-m-card__head").children(
            h.div.class("wb-m-card__title-wrap").children(
              h.h2.class("wb-m-card__title").children("Share & Live Sync"),
              h.p
                .class("wb-m-sync-line")
                .attr("role", "status")
                .children(
                  syncTone !== "hidden"
                    ? h.span.class("wb-m-sync-dot", `is-${syncTone}`).attr("aria-hidden", "true")
                    : null,
                  h.span(syncSummary),
                ),
            ),
            props.syncEnabled
              ? h.button
                  .attr("type", "button")
                  .class("wb-m-btn wb-m-btn--ghost wb-m-btn--compact")
                  .disabled(props.busy)
                  .on("click", props.onOpenSyncSettings)
                  .children("Manage")
              : null,
          ),
          props.syncError !== ""
            ? h.p.class("wb-m-error-text").attr("role", "alert").children(props.syncError)
            : null,
          props.savedMessage !== undefined && props.savedMessage !== ""
            ? h.p.class("wb-m-status-note").attr("role", "status").children(props.savedMessage)
            : null,
          h.div
            .class("wb-m-card__actions")
            .children(
              props.syncEnabled && props.syncShareLink !== ""
                ? h.button
                    .attr("type", "button")
                    .class("wb-m-btn wb-m-btn--primary")
                    .disabled(props.busy)
                    .on("click", props.onCopyShareLink(props.syncShareLink))
                    .children("Copy share link")
                : h.button
                    .attr("type", "button")
                    .class("wb-m-btn wb-m-btn--primary")
                    .disabled(props.busy)
                    .on("click", props.onEnableSync)
                    .children("Enable live sync & create link"),
              props.canUndoAgent
                ? h.button
                    .attr("type", "button")
                    .class("wb-m-btn")
                    .disabled(props.busy)
                    .on("click", props.onUndoLastAgent)
                    .children("Undo last agent change")
                : null,
            ),
        ),
      h.section
        .class("wb-m-agent__section")
        .attr("aria-label", "Pending proposals")
        .children(
          h.div
            .class("wb-m-section-head")
            .children(
              h.h2.class("wb-m-section-head__title").children("Pending proposals"),
              proposals.length > 0
                ? h.span.class("wb-m-count-badge").children(String(proposals.length))
                : null,
            ),
          proposals.length === 0
            ? h.div
                .class("wb-m-empty")
                .children(
                  svgIcon(
                    h,
                    22,
                    "wb-m-empty__icon",
                    "m11 4 1.9 5.3L18.2 11l-5.3 1.9L11 18.2l-1.9-5.3L3.8 11l5.3-1.7L11 4Z",
                    "M19 3v4M17 5h4",
                  ),
                  h.p.class("wb-m-empty__title").children("No pending suggestions"),
                  h.p
                    .class("wb-m-empty__desc")
                    .children("Paste booking links or connect an assistant to review ideas here."),
                )
            : h.div.class("wb-m-proposals").children(
                proposals.map((proposal) => {
                  const summary = describeProposal(tripWithoutProposals, proposal);
                  const dayContext =
                    proposal.targetDayId !== undefined
                      ? (dayTitleById.get(proposal.targetDayId) ?? "")
                      : "";
                  return h.article
                    .key(`m-prop:${proposal.id}`)
                    .class("wb-m-card wb-m-proposal")
                    .attr("data-proposal-id", proposal.id)
                    .children(
                      h.div
                        .class("wb-m-proposal__meta")
                        .children(
                          h.span
                            .class("wb-m-proposal__author")
                            .children(
                              svgIcon(
                                h,
                                13,
                                "wb-m-svg",
                                "m11 4 1.9 5.3L18.2 11l-5.3 1.9L11 18.2l-1.9-5.3L3.8 11l5.3-1.7L11 4Z",
                              ),
                              proposal.authorLabel,
                            ),
                          dayContext !== ""
                            ? h.span.class("wb-m-proposal__day").children(dayContext)
                            : null,
                        ),
                      h.h3.class("wb-m-proposal__title").children(proposal.title),
                      proposal.rationale !== undefined && proposal.rationale.trim() !== ""
                        ? h.p.class("wb-m-proposal__rationale").children(proposal.rationale)
                        : null,
                      (proposal.verifiedAt !== undefined && proposal.verifiedAt.trim() !== "") ||
                        (proposal.sources !== undefined && proposal.sources.length > 0)
                        ? h.div.class("wb-m-proposal__provenance").children(
                            proposal.verifiedAt !== undefined && proposal.verifiedAt.trim() !== ""
                              ? h.span
                                  .class("wb-m-proposal__verified")
                                  .children(`Verified ${proposal.verifiedAt}`)
                              : null,
                            proposal.sources?.map((source, index) => {
                              const href = safeExternalUrl(source.url);
                              if (href === null) {
                                return null;
                              }
                              return h.a
                                .key(`msrc:${proposal.id}:${index}`)
                                .class("wb-m-proposal__source")
                                .attr("href", href)
                                .attr("target", "_blank")
                                .attr("rel", "noopener noreferrer")
                                .children(`${source.label} ↗`);
                            }),
                          )
                        : null,
                      summary.hasConflict
                        ? h.p
                            .class("wb-m-error-text")
                            .attr("role", "alert")
                            .children("Conflicts with newer edits — dismiss or re-propose.")
                        : summary.lines.length > 0
                          ? h.ul.class("wb-m-proposal__lines").children(
                              summary.lines.map((line, index) =>
                                h.li.key(`line:${proposal.id}:${index}`).children(line),
                              ),
                              summary.hiddenCount > 0
                                ? h.li
                                    .key(`more:${proposal.id}`)
                                    .class("wb-m-proposal__more")
                                    .children(`+${summary.hiddenCount} more`)
                                : null,
                            )
                          : null,
                      h.div.class("wb-m-proposal__actions").children(
                        h.button
                          .attr("type", "button")
                          .class("wb-m-btn wb-m-btn--primary")
                          .disabled(props.busy || summary.hasConflict)
                          .on("click", props.onAcceptProposal(proposal.id))
                          .children("Accept"),
                        h.button
                          .attr("type", "button")
                          .class("wb-m-btn")
                          .disabled(props.busy)
                          .on("click", props.onInspectProposalOnMap(proposal.id))
                          .children("Map"),
                        h.button
                          .attr("type", "button")
                          .class("wb-m-btn")
                          .disabled(props.busy || summary.hasConflict)
                          .on("click", props.onBranchProposal(proposal.id))
                          .children("Branch"),
                        h.button
                          .attr("type", "button")
                          .class("wb-m-btn wb-m-btn--ghost")
                          .disabled(props.busy)
                          .on("click", props.onDismissProposal(proposal.id))
                          .children("Dismiss"),
                      ),
                    );
                }),
              ),
        ),
      h.button
        .attr("type", "button")
        .class("wb-m-card wb-m-paste-cta")
        .disabled(props.busy)
        .on("click", props.onOpenPasteCapture)
        .children(
          h.span
            .class("wb-m-paste-cta__icon")
            .children(
              svgIcon(
                h,
                18,
                "wb-m-svg",
                "M12 3v12",
                "M8 11l4 4 4-4",
                "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
              ),
            ),
          h.span
            .class("wb-m-paste-cta__copy")
            .children(
              h.strong.children("Quick paste itinerary or link"),
              h.span.children("Booking.com, Airbnb, Google Maps, or rough notes"),
            ),
          svgIcon(h, 16, "wb-m-sheet-row__chev", "M9 6l6 6-6 6"),
        ),
      h.details
        .class("wb-m-card wb-m-cli-disclosure")
        .children(
          h.summary
            .class("wb-m-cli-disclosure__summary")
            .children(
              h.span.children("Connect AI (Remote MCP & Desktop CLI)"),
              svgIcon(h, 16, "wb-m-cli-disclosure__chevron", "M9 6l6 6-6 6"),
            ),
          h.div
            .class("wb-m-cli-disclosure__body")
            .children(
              h.p
                .class("wb-m-cli-disclosure__hint")
                .children(
                  "Connect once in Gemini, Claude.ai, Claude mobile, or ChatGPT with your name, then paste any trip's Share link or start new trips right in chat. Keys stay encrypted in an isolated keyring unlocked only by your app's token; revoking a Share link cuts off that trip immediately.",
                ),
              renderCliSnippet("Remote MCP URL", remoteMcpUrl),
              h.p
                .class("wb-m-cli-disclosure__hint")
                .children(
                  "Or pair waybook-mcp from your computer for 100% E2EE local access with Antigravity, Claude Code, Claude Desktop, or OpenCode. Agent edits stay reversible in History.",
                ),
              renderCliSnippet("Pair waybook-mcp", WAYBOOK_MCP_PAIR_COMMAND),
              renderCliSnippet("Claude Code", CLAUDE_MCP_COMMAND),
              renderCliSnippet("opencode.json", OPENCODE_JSON_SNIPPET),
            ),
        ),
    );
}
