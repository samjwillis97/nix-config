import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { formatBudgetStripMeta } from "../bundleCViews.ts";
import { formatCost, tripBudget } from "../model.ts";
import type { Trip } from "../types.ts";
import type { MobileTab } from "./types.ts";

export type MobileBuilder<Msg, Props = unknown> = View.WithTags<Msg, Props, Html.Elements>;

export type MobileSyncTone = "hidden" | "syncing" | "synced" | "offline" | "error";

export interface MobileTopBarProps<Msg> {
  title: string;
  syncTone: MobileSyncTone;
  syncLabel?: string;
  onBack: Msg;
  onOpenOverview: Msg;
  onOpenOverflow: Msg;
  onOpenSync?: Msg;
}

export interface MobileBottomNavProps<Msg> {
  activeTab: MobileTab;
  proposalCount: number;
  onSelectTab: (tab: MobileTab) => Msg;
}

export interface MobileCaptureFabProps<Msg> {
  onPress: Msg;
  label?: string;
}

export interface MobileOverflowSheetProps<Msg> {
  trip: Trip;
  warnGapCount: number;
  unbookedCount: number;
  dark: boolean;
  offlineMapSaved: boolean;
  canUndo: boolean;
  busy: boolean;
  syncEnabled: boolean;
  syncLabel: string;
  onClose: Msg;
  onOpenBudget: Msg;
  onMaybe: Msg;
  onImport: Msg;
  onShare: Msg;
  onFilterGaps: Msg;
  onFilterUnbooked: Msg;
  onOfflineMap: Msg;
  onExportPrint: Msg;
  onFieldGuide: Msg;
  onReadiness: Msg;
  readinessUrgentCount: number;
  onHistory: Msg;
  onToggleTheme: Msg;
  onSettings: Msg;
}

const BADGE_CAP = 99;
const MIN_MULTI_PEER_COUNT = 2;

export function resolveMobileSyncTone(
  syncEnabled: boolean,
  syncState: "local" | "connecting" | "synced" | "offline" | "error",
  syncPendingCount: number,
  syncPeerCount = 0,
): MobileSyncTone {
  if (!syncEnabled || syncState === "local") {
    return "hidden";
  }
  if (syncState === "error") {
    return "error";
  }
  if (syncState === "offline") {
    return "offline";
  }
  if (syncState === "connecting") {
    return "syncing";
  }
  if (syncPendingCount > 0 || syncPeerCount >= MIN_MULTI_PEER_COUNT) {
    return "synced";
  }
  return "hidden";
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

function renderTabIcon<Msg, Props>(h: MobileBuilder<Msg, Props>, tab: MobileTab) {
  switch (tab) {
    case "today": {
      return svgIcon(
        h,
        20,
        "wb-m-nav__icon",
        "M12 7v5l3 2",
        "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
      );
    }
    case "plan": {
      return svgIcon(
        h,
        20,
        "wb-m-nav__icon",
        "M8 6h12M8 12h12M8 18h12",
        "M4 6h.01M4 12h.01M4 18h.01",
      );
    }
    case "map": {
      return svgIcon(
        h,
        20,
        "wb-m-nav__icon",
        "M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z",
        "M9 3v15M15 6v15",
      );
    }
    case "agent": {
      return svgIcon(
        h,
        20,
        "wb-m-nav__icon",
        "m11 4 1.9 5.3L18.2 11l-5.3 1.9L11 18.2l-1.9-5.3L3.8 11l5.3-1.7L11 4Z",
        "M19 3v4M17 5h4",
      );
    }
  }
}

export function renderMobileTopBar<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileTopBarProps<Msg>,
) {
  const showDot = props.syncTone !== "hidden";
  const syncAria = props.syncLabel ? `Sync status: ${props.syncLabel}` : "Sync status";
  const syncDot =
    showDot &&
    (props.onOpenSync !== undefined
      ? h.button
          .attr("type", "button")
          .class("wb-m-topbar__sync-btn")
          .attr("aria-label", syncAria)
          .attr("title", syncAria)
          .on("click", props.onOpenSync)
          .children(
            h.span.class("wb-m-sync-dot", `is-${props.syncTone}`).attr("aria-hidden", "true"),
          )
      : h.span
          .class("wb-m-sync-dot", `is-${props.syncTone}`)
          .attr("role", "status")
          .attr("aria-label", syncAria));

  return h.header.class("wb-m-topbar wb-mobile-only").children(
    h.button
      .attr("type", "button")
      .class("wb-m-icon-btn")
      .attr("aria-label", "Back to trips")
      .on("click", props.onBack)
      .children(svgIcon(h, 20, "wb-m-topbar__icon", "M15 6l-6 6 6 6")),
    h.button
      .attr("type", "button")
      .class("wb-m-topbar__title-btn")
      .attr("aria-label", `${props.title}. Open trip overview`)
      .on("click", props.onOpenOverview)
      .children(
        h.span.class("wb-m-topbar__title").children(props.title),
        svgIcon(h, 14, "wb-m-topbar__chevron", "M6 9l6 6 6-6"),
      ),
    h.div.class("wb-m-topbar__right").children(
      syncDot,
      h.button
        .attr("type", "button")
        .class("wb-m-icon-btn")
        .attr("aria-label", "Trip tools and settings")
        .on("click", props.onOpenOverflow)
        .children(svgIcon(h, 20, "wb-m-topbar__icon", "M5 12h.01M12 12h.01M19 12h.01")),
    ),
  );
}

export function renderMobileBottomNav<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileBottomNavProps<Msg>,
) {
  const tabs: ReadonlyArray<{ id: MobileTab; label: string }> = [
    { id: "today", label: "Today" },
    { id: "plan", label: "Plan" },
    { id: "map", label: "Map" },
    { id: "agent", label: "Agent" },
  ];
  const badgeText = props.proposalCount > BADGE_CAP ? `${BADGE_CAP}+` : String(props.proposalCount);

  return h.nav
    .class("wb-m-nav wb-mobile-only")
    .attr("aria-label", "Mobile navigation")
    .children(
      tabs.map((tab) => {
        const active = props.activeTab === tab.id;
        const showBadge = tab.id === "agent" && props.proposalCount > 0;
        return h.button
          .key(`m-tab:${tab.id}`)
          .attr("type", "button")
          .class("wb-m-nav__item", active && "is-active")
          .attr("aria-current", active ? "page" : undefined)
          .attr(
            "aria-label",
            showBadge
              ? `${tab.label}, ${props.proposalCount} pending ${props.proposalCount === 1 ? "proposal" : "proposals"}`
              : tab.label,
          )
          .on("click", props.onSelectTab(tab.id))
          .children(
            h.span
              .class("wb-m-nav__icon-wrap")
              .children(
                renderTabIcon(h, tab.id),
                showBadge &&
                  h.span.class("wb-m-nav__badge").attr("aria-hidden", "true").children(badgeText),
              ),
            h.span.class("wb-m-nav__label").children(tab.label),
          );
      }),
    );
}

export function renderMobileCaptureFab<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileCaptureFabProps<Msg>,
) {
  return h.button
    .attr("type", "button")
    .class("wb-m-fab wb-mobile-only")
    .attr("aria-label", props.label ?? "Quick capture")
    .on("click", props.onPress)
    .children(svgIcon(h, 22, "wb-m-fab__icon", "M12 5v14M5 12h14"));
}

export function renderMobileOverflowSheet<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileOverflowSheetProps<Msg>,
) {
  const budget = tripBudget(props.trip);
  const budgetMeta = formatBudgetStripMeta(props.trip);

  const actionRow = (
    key: string,
    label: string,
    paths: ReadonlyArray<string>,
    message: Msg,
    detail?: string,
    disabled = false,
  ) =>
    h.button
      .key(key)
      .attr("type", "button")
      .class("wb-m-sheet-row")
      .disabled(props.busy || disabled)
      .on("click", message)
      .children(
        h.span.class("wb-m-sheet-row__icon").children(svgIcon(h, 18, "wb-m-svg", ...paths)),
        h.span.class("wb-m-sheet-row__label").children(label),
        detail !== undefined && detail !== ""
          ? h.span.class("wb-m-sheet-row__detail").children(detail)
          : null,
        svgIcon(h, 16, "wb-m-sheet-row__chev", "M9 6l6 6-6 6"),
      );

  return h.div
    .class("wb-m-sheet-backdrop wb-mobile-only")
    .attr("role", "dialog")
    .attr("aria-modal", "true")
    .attr("aria-label", "Trip overview and tools")
    .children(
      h.button
        .attr("type", "button")
        .class("wb-m-sheet-scrim")
        .attr("aria-label", "Close trip overview")
        .on("click", props.onClose),
      h.div.class("wb-m-sheet").children(
        h.div.class("wb-m-sheet__grabber").attr("aria-hidden", "true"),
        h.header.class("wb-m-sheet__head").children(
          h.div
            .class("wb-m-sheet__titles")
            .children(
              h.h2.class("wb-m-sheet__title").children(props.trip.title),
              props.trip.window !== undefined && props.trip.window.trim() !== ""
                ? h.p.class("wb-m-sheet__subtitle").children(props.trip.window.trim())
                : null,
            ),
          h.button
            .attr("type", "button")
            .class("wb-m-icon-btn")
            .attr("aria-label", "Close")
            .on("click", props.onClose)
            .children(svgIcon(h, 18, "wb-m-svg", "M6 6l12 12M18 6 6 18")),
        ),
        h.button
          .attr("type", "button")
          .class("wb-m-budget-card")
          .attr("aria-label", "Open budget and group split")
          .on("click", props.onOpenBudget)
          .children(
            h.div
              .class("wb-m-budget-card__head")
              .children(
                h.div
                  .class("wb-m-budget-card__meta")
                  .children(
                    budgetMeta.showActual
                      ? h.span.class("wb-m-budget-card__pill").children(budgetMeta.actualLabel)
                      : null,
                    budgetMeta.showSettleUp
                      ? h.span
                          .class("wb-m-budget-card__pill is-action")
                          .children(
                            `${budgetMeta.transferCount} ${budgetMeta.transferCount === 1 ? "settle-up" : "settle-ups"}`,
                          )
                      : null,
                  ),
                h.span.class("wb-m-budget-card__cue").children("Budget & Split ›"),
              ),
            h.div
              .class("wb-m-budget-grid")
              .children(
                h.div
                  .class("wb-m-budget-cell")
                  .children(
                    h.span.class("wb-m-budget-cell__label").children("Booked"),
                    h.strong
                      .class("wb-m-budget-cell__value is-booked")
                      .children(formatCost(props.trip, budget.bookedMinor)),
                  ),
                h.div
                  .class("wb-m-budget-cell")
                  .children(
                    h.span.class("wb-m-budget-cell__label").children("Planned"),
                    h.strong
                      .class("wb-m-budget-cell__value")
                      .children(formatCost(props.trip, budget.plannedMinor)),
                  ),
                h.div
                  .class("wb-m-budget-cell")
                  .children(
                    h.span.class("wb-m-budget-cell__label").children("Ideas"),
                    h.strong
                      .class("wb-m-budget-cell__value is-muted")
                      .children(formatCost(props.trip, budget.ideasMinor)),
                  ),
              ),
          ),
        h.div
          .class("wb-m-sheet-list")
          .children(
            actionRow(
              "maybe",
              "Try a city",
              ["M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10Z", "M12 11a2 2 0 1 0 0-.01"],
              props.onMaybe,
            ),
            actionRow(
              "import",
              "Import / Paste",
              ["M12 3v12", "M8 11l4 4 4-4", "M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"],
              props.onImport,
            ),
            actionRow(
              "share",
              "Share & Live Sync",
              [
                "M10 13a5 5 0 0 0 7.07 0l2.12-2.12a5 5 0 1 0-7.07-7.07L10.8 5.1",
                "M14 11a5 5 0 0 0-7.07 0L4.8 13.12a5 5 0 0 0 7.07 7.07l1.3-1.3",
              ],
              props.onShare,
              props.syncEnabled ? props.syncLabel : "Local only",
            ),
            actionRow(
              "gaps",
              `Gaps (${props.warnGapCount})`,
              ["M12 3l9 16H3L12 3Z", "M12 9v4", "M12 17h.01"],
              props.onFilterGaps,
              props.warnGapCount > 0 ? "Review" : "Clear",
            ),
            actionRow(
              "unbooked",
              `Unbooked (${props.unbookedCount})`,
              ["M5 4h14v16H5V4Z", "M8 9h8M8 13h5"],
              props.onFilterUnbooked,
              props.unbookedCount > 0 ? "Filter" : "All set",
            ),
            actionRow(
              "offline",
              "Offline street map",
              ["M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z", "M9 3v15M15 6v15"],
              props.onOfflineMap,
              props.offlineMapSaved ? "Saved" : "Download",
            ),
            actionRow(
              "export",
              "Print / Export",
              [
                "M6 9V3h12v6M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2",
                "M6 14h12v7H6z",
              ],
              props.onExportPrint,
              "ICS · GPX · PDF",
            ),
            actionRow(
              "readiness",
              "Prep & packing",
              [
                "M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2",
                "M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2",
                "m9 14 2 2 4-4",
              ],
              props.onReadiness,
              props.readinessUrgentCount > 0 ? `${props.readinessUrgentCount} due` : "Radar · List",
            ),
            actionRow(
              "field-guide",
              "Country & Field Cards",
              [
                "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z",
                "M3 12h18M12 3c2.5 2.7 4 5.8 4 9s-1.5 6.3-4 9c-2.5-2.7-4-5.8-4-9s1.5-6.3 4-9Z",
              ],
              props.onFieldGuide,
              "Offline",
            ),
            actionRow(
              "history",
              "History & Undo",
              ["M3 12a9 9 0 1 0 2.6-6.4", "M3 4v5h5", "M12 8v4l3 2"],
              props.onHistory,
              props.canUndo ? "Can undo" : undefined,
            ),
            actionRow(
              "theme",
              props.dark ? "Light theme" : "Dark theme",
              props.dark
                ? [
                    "M12 3v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.41 1.41M7.05 16.95l-1.41 1.41m12.72 0-1.41-1.41M7.05 7.05 5.64 5.64",
                    "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z",
                  ]
                : ["M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"],
              props.onToggleTheme,
              props.dark ? "Dark" : "Light",
            ),
            actionRow(
              "settings",
              "Trip settings",
              [
                "M4 7h8m4 0h4M4 17h4m4 0h8",
                "M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
                "M12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
              ],
              props.onSettings,
            ),
          ),
      ),
    );
}
