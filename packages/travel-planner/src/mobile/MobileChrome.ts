import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { formatBudgetStripMeta } from "../bundleCViews.ts";
import { formatCost, tripBudget } from "../model.ts";
import type { Trip } from "../types.ts";

export type MobileBuilder<Msg, Props = unknown> = View.WithTags<Msg, Props, Html.Elements>;

export type MobileSyncTone = "hidden" | "syncing" | "synced" | "offline" | "error";

export type MobileNavTabId = "days" | "map" | "ideas" | "pings" | "today";

export interface MobileBottomNavProps<Msg> {
  activeTab: MobileNavTabId;
  ideasCount: number;
  pingsCount: number;
  onSelect: (tab: MobileNavTabId) => Msg;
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

const MOBILE_NAV_ITEMS: ReadonlyArray<{
  id: MobileNavTabId;
  label: string;
  paths: ReadonlyArray<string>;
}> = [
  {
    id: "days",
    label: "Days",
    paths: [
      "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
      "M16 2v4M8 2v4M3 10h18",
    ],
  },
  {
    id: "map",
    label: "Map",
    paths: ["M3 6l6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z", "M9 3v15M15 6v15"],
  },
  {
    id: "ideas",
    label: "Ideas",
    paths: [
      "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.4 1 2.3h6c0-.9.3-1.7 1-2.3A7 7 0 0 0 12 2z",
    ],
  },
  {
    id: "pings",
    label: "Pings",
    paths: ["M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10Z", "M12 11a2 2 0 1 0 0-.01"],
  },
  {
    id: "today",
    label: "Today",
    paths: ["M12 7v5l3 2", "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z"],
  },
];

export function renderMobileBottomNav<Msg, Props>(
  h: MobileBuilder<Msg, Props>,
  props: MobileBottomNavProps<Msg>,
) {
  return h.nav
    .class("wb-m-nav wb-mobile-only")
    .attr("aria-label", "Workspace tabs")
    .children(
      MOBILE_NAV_ITEMS.map((item) => {
        const active = props.activeTab === item.id;
        const badgeCount =
          item.id === "ideas" ? props.ideasCount : item.id === "pings" ? props.pingsCount : 0;
        const badgeLabel = badgeCount > 99 ? "99+" : String(badgeCount);
        return h.button
          .key(`m-nav:${item.id}`)
          .attr("type", "button")
          .attr("data-tab", item.id)
          .class("wb-m-nav__item", active && "is-active")
          .attr("aria-current", active ? "page" : "false")
          .on("click", props.onSelect(item.id))
          .children(
            h.span
              .class("wb-m-nav__icon-wrap")
              .children(
                svgIcon(h, 20, "wb-m-nav__icon", ...item.paths),
                badgeCount > 0 &&
                  h.span
                    .class("wb-m-nav__badge", item.id === "pings" && "is-ping")
                    .children(badgeLabel),
              ),
            h.span.class("wb-m-nav__label").children(item.label),
          );
      }),
    );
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
