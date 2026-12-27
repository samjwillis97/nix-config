// Pure Calm Notion Canvas render helper for Bundle B: Booking Radar, Pre-trip Checklist,
// Packing List, and Pre-flight Reality Check modal/sheet.
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { computeBookingRadar, type BookingRadarItem, type RadarUrgency } from "./readiness.ts";
import { runPreFlightRealityCheck, type RealityIssue } from "./realityCheck.ts";
import type { ChecklistItem, Trip } from "./types.ts";
import { safeExternalUrl } from "./uiShared.ts";

export type BundleBBuilder<Msg, Props = unknown> = View.WithTags<Msg, Props, Html.Elements>;

export type ReadinessTab = "radar" | "prep" | "packing" | "reality";

export interface ReadinessModalProps<Msg> {
  readonly trip: Trip;
  readonly todayIso: string;
  readonly tab: ReadinessTab;
  readonly draftText: string;
  readonly busy: boolean;
  readonly savedMessage: string;
  readonly onClose: Msg;
  readonly onSelectTab: (tab: ReadinessTab) => Msg;
  readonly onDraftChange: (value: string) => Msg;
  readonly onAddItem: (category: "prep" | "packing") => Msg;
  readonly onToggleItem: (id: string, done: boolean) => Msg;
  readonly onDeleteItem: (id: string) => Msg;
  readonly onGeneratePrep: Msg;
  readonly onGeneratePacking: Msg;
  readonly onExportRadarIcs: Msg;
  readonly onJumpToEntry: (entryId: string) => Msg;
  readonly warnGapCount?: number;
  readonly unbookedCount?: number;
  readonly unlocatedPlaceCount?: number;
  readonly onFilterGaps?: Msg;
  readonly onFilterUnbooked?: Msg;
  readonly onLocatePlaces?: Msg;
}

function monoIcon<Msg, Props>(
  h: BundleBBuilder<Msg, Props>,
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
      "stroke-width": "1.5",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .class(className)
    .children(...paths.map((d) => h.path.attr("d", d)));
}

function formatUrgencyBadge(item: BookingRadarItem): string {
  const days = item.daysUntilDue;
  switch (item.urgency) {
    case "overdue":
      if (days === undefined) {
        return "Overdue";
      }
      return days === -1 ? "1d overdue" : `${Math.abs(days)}d overdue`;
    case "urgent":
      if (days === 0) {
        return "Due today";
      }
      return days !== undefined ? `Due in ${days}d` : "Urgent";
    case "soon":
      return days !== undefined ? `Soon · ${days}d` : "Soon";
    case "upcoming":
      return days !== undefined ? `In ${days}d` : "Upcoming";
    case "undated":
      return "Undated";
  }
}

function urgencyClass(urgency: RadarUrgency): string {
  switch (urgency) {
    case "overdue":
      return "is-danger";
    case "urgent":
      return "is-warn";
    case "soon":
      return "is-info";
    case "upcoming":
    case "undated":
      return "is-neutral";
  }
}

function severityLabel(severity: RealityIssue["severity"]): string {
  switch (severity) {
    case "error":
      return "Conflict";
    case "warn":
      return "Deadline";
    case "info":
      return "Check";
  }
}

function severityClass(severity: RealityIssue["severity"]): string {
  switch (severity) {
    case "error":
      return "is-danger";
    case "warn":
      return "is-warn";
    case "info":
      return "is-info";
  }
}

function renderChecklistTab<Msg, Props>(
  h: BundleBBuilder<Msg, Props>,
  props: ReadinessModalProps<Msg>,
  category: "prep" | "packing",
  items: readonly ChecklistItem[],
) {
  const isPacking = category === "packing";
  const doneCount = items.filter((item) => item.done).length;
  const placeholder = isPacking ? "Add packing item…" : "Add prep task…";
  const generateLabel = isPacking ? "Generate packing list" : "Generate starter checklist";
  const emptyTitle = isPacking ? "No packing items yet" : "No pre-trip tasks yet";
  const emptyHint = isPacking
    ? "Generate a night-scaled packing list tailored to your route countries and plug types."
    : "Generate a dated pre-trip checklist scaled to your departure date.";

  return h.div.class("wb-rd-pane").children(
    h.div.class("wb-rd-toolbar").children(
      h.span
        .class("wb-rd-count")
        .children(items.length === 0 ? "0 items" : `${doneCount} of ${items.length} done`),
      h.button
        .attr("type", "button")
        .class("wb-rd-btn")
        .disabled(props.busy)
        .on("click", isPacking ? props.onGeneratePacking : props.onGeneratePrep)
        .children(generateLabel),
    ),
    h.form
      .class("wb-rd-add-form")
      .on("submit", props.onAddItem(category))
      .children(
        h.input
          .class("wb-rd-input")
          .attrs({
            type: "text",
            placeholder,
            "aria-label": placeholder,
            autocomplete: "off",
          })
          .value(props.draftText)
          .on("input", ({ value }) => props.onDraftChange(value)),
        h.button
          .attr("type", "submit")
          .class("wb-rd-btn wb-rd-btn--primary")
          .disabled(props.busy || props.draftText.trim() === "")
          .children("Add"),
      ),
    items.length === 0
      ? h.div
          .class("wb-rd-empty")
          .children(
            h.p.class("wb-rd-empty__title").children(emptyTitle),
            h.p.class("wb-rd-empty__hint").children(emptyHint),
          )
      : h.ul
          .class("wb-rd-list")
          .attr("aria-label", isPacking ? "Packing checklist" : "Pre-trip checklist")
          .children(
            items.map((item) =>
              h.li
                .key(item.id)
                .class("wb-rd-check-row", item.done && "is-done")
                .children(
                  h.label.class("wb-rd-check-label").children(
                    h.input
                      .attr("type", "checkbox")
                      .class("wb-rd-checkbox")
                      .checked(item.done)
                      .on("change", ({ checked }) => props.onToggleItem(item.id, checked)),
                    h.span
                      .class("wb-rd-check-body")
                      .children(
                        h.span
                          .class("wb-rd-check-title-row")
                          .children(
                            h.span.class("wb-rd-check-text").children(item.text),
                            item.quantity !== undefined && item.quantity > 1
                              ? h.span.class("wb-rd-qty-pill").children(`×${item.quantity}`)
                              : null,
                            item.dueDate !== undefined && item.dueDate !== ""
                              ? h.span.class("wb-rd-meta-pill").children(item.dueDate)
                              : null,
                          ),
                        item.note !== undefined && item.note !== ""
                          ? h.span.class("wb-rd-check-note").children(item.note)
                          : null,
                      ),
                  ),
                  h.button
                    .attr("type", "button")
                    .class("wb-rd-icon-btn")
                    .attr("aria-label", `Remove ${item.text}`)
                    .attr("title", "Remove item")
                    .disabled(props.busy)
                    .on("click", props.onDeleteItem(item.id))
                    .children(monoIcon(h, 15, "wb-rd-svg", "M6 6l12 12M18 6l-12 12")),
                ),
            ),
          ),
  );
}

export function renderReadinessModal<Msg, Props>(
  h: BundleBBuilder<Msg, Props>,
  props: ReadinessModalProps<Msg>,
) {
  const radar = computeBookingRadar(props.trip, props.todayIso);
  const datedRadarCount = radar.filter((item) => item.dueDate !== undefined).length;
  const urgentRadarCount = radar.filter(
    (item) => item.urgency === "overdue" || item.urgency === "urgent",
  ).length;
  const checklist = props.trip.checklist ?? [];
  const prepItems = checklist.filter((item) => item.category === "prep");
  const packingItems = checklist.filter((item) => item.category === "packing");
  const reality = runPreFlightRealityCheck(props.trip, { todayIso: props.todayIso });
  const errorCount = reality.issues.filter((issue) => issue.severity === "error").length;

  const tabButton = (
    id: ReadinessTab,
    label: string,
    shortLabel: string,
    count?: number,
    isAlert = false,
  ) =>
    h.button
      .key(`rd-tab:${id}`)
      .attr("type", "button")
      .attr("role", "tab")
      .attr("aria-selected", props.tab === id ? "true" : "false")
      .class("wb-rd-tab", props.tab === id && "is-active")
      .on("click", props.onSelectTab(id))
      .children(
        h.span.class("wb-rd-tab-label-full").children(label),
        h.span.class("wb-rd-tab-label-short").children(shortLabel),
        count !== undefined && count > 0
          ? h.span.class("wb-rd-tab-badge", isAlert && "is-alert").children(String(count))
          : null,
      );

  const radarPane = h.div.class("wb-rd-pane").children(
    h.div.class("wb-rd-toolbar").children(
      h.span
        .class("wb-rd-count")
        .children(
          radar.length === 0
            ? "No booking windows flagged"
            : `${radar.length} ${radar.length === 1 ? "window" : "windows"}${urgentRadarCount > 0 ? ` · ${urgentRadarCount} urgent` : ""}`,
        ),
      h.button
        .attr("type", "button")
        .class("wb-rd-btn")
        .disabled(props.busy || datedRadarCount === 0)
        .on("click", props.onExportRadarIcs)
        .children(
          monoIcon(
            h,
            14,
            "wb-rd-svg",
            "M8 2v4M16 2v4M3 10h18",
            "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z",
          ),
          "Export alarms (.ics)",
        ),
    ),
    datedRadarCount === 0 && radar.length > 0
      ? h.p
          .class("wb-rd-hint")
          .children("Add trip start dates or stop dates to enable calendar alarm export (.ics).")
      : null,
    radar.length === 0
      ? h.div
          .class("wb-rd-empty")
          .children(
            h.p.class("wb-rd-empty__title").children("All clear for now"),
            h.p
              .class("wb-rd-empty__hint")
              .children(
                "Add high-demand landmarks, flights, stays, or book-by / cancel-by dates to track ticket windows here.",
              ),
          )
      : h.ul
          .class("wb-rd-list")
          .attr("aria-label", "Booking radar")
          .children(
            radar.map((item) => {
              const safeUrl = safeExternalUrl(item.officialUrl);
              return h.li
                .key(item.id)
                .class("wb-rd-card")
                .children(
                  h.div
                    .class("wb-rd-card__head")
                    .children(
                      h.span
                        .class("wb-rd-pill", urgencyClass(item.urgency))
                        .children(formatUrgencyBadge(item)),
                      item.dueDate !== undefined
                        ? h.span.class("wb-rd-date").children(item.dueDate)
                        : null,
                    ),
                  h.p.class("wb-rd-card__title").children(item.title),
                  h.p.class("wb-rd-card__detail").children(item.reason),
                  (safeUrl !== null || item.entryId !== undefined) &&
                    h.div.class("wb-rd-card__actions").children(
                      safeUrl !== null
                        ? h.a
                            .class("wb-rd-link")
                            .attr("href", safeUrl)
                            .attr("target", "_blank")
                            .attr("rel", "noopener noreferrer")
                            .children(
                              "Official site",
                              monoIcon(
                                h,
                                12,
                                "wb-rd-svg",
                                "M14 4h6v6M10 14 20 4",
                                "M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5",
                              ),
                            )
                        : null,
                      item.entryId !== undefined
                        ? h.button
                            .attr("type", "button")
                            .class("wb-rd-link-btn")
                            .on("click", props.onJumpToEntry(item.entryId))
                            .children("Open stop")
                        : null,
                    ),
                );
            }),
          ),
  );

  const realityPane = h.div.class("wb-rd-pane").children(
    h.div
      .class("wb-rd-summary-grid")
      .attr("role", "region")
      .attr("aria-label", "Reality check summary")
      .children(
        h.div
          .class("wb-rd-stat", reality.summary.closedDays > 0 && "is-danger")
          .children(
            h.span.class("wb-rd-stat__val").children(String(reality.summary.closedDays)),
            h.span.class("wb-rd-stat__label").children("Closed days"),
          ),
        h.div
          .class("wb-rd-stat", reality.summary.deadlines > 0 && "is-warn")
          .children(
            h.span.class("wb-rd-stat__val").children(String(reality.summary.deadlines)),
            h.span.class("wb-rd-stat__label").children("Deadlines"),
          ),
        h.div
          .class("wb-rd-stat")
          .children(
            h.span.class("wb-rd-stat__val").children(String(reality.summary.unverified)),
            h.span.class("wb-rd-stat__label").children("Unverified"),
          ),
        h.div
          .class("wb-rd-stat")
          .children(
            h.span.class("wb-rd-stat__val").children(String(reality.summary.stale)),
            h.span.class("wb-rd-stat__label").children("Stale"),
          ),
        h.div
          .class("wb-rd-stat", reality.summary.verified > 0 && "is-ok")
          .children(
            h.span.class("wb-rd-stat__val").children(String(reality.summary.verified)),
            h.span.class("wb-rd-stat__label").children("Verified"),
          ),
      ),
    reality.issues.length === 0
      ? h.div
          .class("wb-rd-empty")
          .children(
            h.p.class("wb-rd-empty__title").children("No pre-flight issues found"),
            h.p
              .class("wb-rd-empty__hint")
              .children(
                "Scheduled stops have no detected closed-day conflicts or overdue deadlines.",
              ),
          )
      : h.ul
          .class("wb-rd-list")
          .attr("aria-label", "Reality check issues")
          .children(
            reality.issues.map((issue) =>
              h.li
                .key(issue.id)
                .class("wb-rd-card")
                .children(
                  h.div
                    .class("wb-rd-card__head")
                    .children(
                      h.span
                        .class("wb-rd-pill", severityClass(issue.severity))
                        .children(severityLabel(issue.severity)),
                    ),
                  h.p.class("wb-rd-card__title").children(issue.title),
                  h.p.class("wb-rd-card__detail").children(issue.detail),
                  h.p.class("wb-rd-card__action-note").children(issue.suggestedAction),
                  h.div
                    .class("wb-rd-card__actions")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("wb-rd-link-btn")
                        .on("click", props.onJumpToEntry(issue.entryId))
                        .children("Jump to stop"),
                    ),
                ),
            ),
          ),
  );

  return h.div
    .class("wb-rd-overlay")
    .attr("role", "dialog")
    .attr("aria-modal", "true")
    .attr("aria-label", "Prep, packing and reality check")
    .children(
      h.button
        .attr("type", "button")
        .class("wb-rd-scrim")
        .attr("aria-label", "Close prep and packing")
        .on("click", props.onClose),
      h.div.class("wb-rd-panel").children(
        h.header.class("wb-rd-head").children(
          h.div
            .class("wb-rd-titles")
            .children(
              h.span.class("wb-rd-eyebrow").children("Trip readiness"),
              h.h2.class("wb-rd-title").children("Prep & Packing"),
              h.p.class("wb-rd-subtitle").children(props.trip.title),
            ),
          h.button
            .attr("type", "button")
            .class("wb-rd-icon-btn")
            .attr("aria-label", "Close prep and packing")
            .on("click", props.onClose)
            .children(monoIcon(h, 18, "wb-rd-svg", "M6 6l12 12M18 6l-12 12")),
        ),
        h.div
          .class("wb-rd-tabs")
          .attr("role", "tablist")
          .attr("aria-label", "Readiness sections")
          .children(
            tabButton("radar", "Booking radar", "Radar", radar.length, urgentRadarCount > 0),
            tabButton("prep", "Pre-trip", "Prep", prepItems.length),
            tabButton("packing", "Packing", "Packing", packingItems.length),
            tabButton(
              "reality",
              "Reality check",
              "Checks",
              errorCount > 0 ? errorCount : undefined,
              true,
            ),
          ),
        props.savedMessage !== ""
          ? h.p.class("wb-rd-status").attr("role", "status").children(props.savedMessage)
          : null,
        ((props.warnGapCount ?? 0) > 0 && props.onFilterGaps !== undefined) ||
          ((props.unbookedCount ?? 0) > 0 && props.onFilterUnbooked !== undefined) ||
          ((props.unlocatedPlaceCount ?? 0) > 0 && props.onLocatePlaces !== undefined)
          ? h.div
              .class("wb-rd-filter-strip")
              .attr("role", "group")
              .attr("aria-label", "Outline filters")
              .children(
                (props.warnGapCount ?? 0) > 0 && props.onFilterGaps !== undefined
                  ? h.button
                      .attr("type", "button")
                      .class("wb-rd-link-btn")
                      .on("click", props.onFilterGaps)
                      .children(
                        `Filter outline to ${props.warnGapCount} ${props.warnGapCount === 1 ? "gap" : "gaps"}`,
                      )
                  : null,
                (props.unbookedCount ?? 0) > 0 && props.onFilterUnbooked !== undefined
                  ? h.button
                      .attr("type", "button")
                      .class("wb-rd-link-btn")
                      .on("click", props.onFilterUnbooked)
                      .children(`Filter outline to ${props.unbookedCount} unbooked`)
                  : null,
                (props.unlocatedPlaceCount ?? 0) > 0 && props.onLocatePlaces !== undefined
                  ? h.button
                      .attr("type", "button")
                      .class("wb-rd-link-btn")
                      .disabled(props.busy)
                      .on("click", props.onLocatePlaces)
                      .children(
                        props.busy
                          ? "Locating places…"
                          : props.unlocatedPlaceCount === 1
                            ? "Locate 1 place on map"
                            : `Locate ${props.unlocatedPlaceCount} places on map`,
                      )
                  : null,
              )
          : null,
        h.div
          .class("wb-rd-body")
          .children(
            props.tab === "radar"
              ? radarPane
              : props.tab === "prep"
                ? renderChecklistTab(h, props, "prep", prepItems)
                : props.tab === "packing"
                  ? renderChecklistTab(h, props, "packing", packingItems)
                  : realityPane,
          ),
        h.footer
          .class("wb-rd-foot")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-rd-btn")
              .on("click", props.onClose)
              .children("Done"),
          ),
      ),
    );
}
