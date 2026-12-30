import { computeDayLabels } from "./dayLabels.ts";
import { DAY_JUMP_POPOVER_THRESHOLD } from "./dayArc.ts";
import { dayDate, tripBudget, warnings } from "./model.ts";
import { formatBudgetStripMeta } from "./bundleCViews.ts";
import type { Day, Entry, Id } from "./types.ts";
import { resolveScope } from "./outline/actions.ts";
import { createCaptureRenderers } from "./outline/capture.ts";
import { createSectionRenderers } from "./outline/daySection.ts";
import {
  buildDayCardVisualMap,
  caretOffsetAtPoint,
  dayLabelFor,
  formatShortDate,
  groupDaysByCity,
  interDayTransitBridge,
  shouldUseCityDayRail,
} from "./outline/display.ts";
import { gapFilterInfoForDay } from "./outline/gaps.ts";
import { descendantEntriesOf, findDay, findEntry, isBucketDay } from "./outline/helpers.ts";
import { createRowRenderers } from "./outline/row.ts";
import {
  renderAlertIcon,
  renderCalendarIcon,
  renderChevronLeftIcon,
  renderChevronRightIcon,
  renderIdeaIcon,
  renderKindIcon,
  renderModeIcon,
} from "./outline/icons.ts";
import {
  DROP_POSITION_AFTER,
  DROP_POSITION_BEFORE,
  GAP_FILTER_ALL,
  LivingOutlineComponent,
  LivingOutlineMessage,
  NO_DAY_VALUE,
  PointerDragController,
  ScrollDayObserver,
  SyncJumpsScroll,
  emptyModel,
  type DropPosition,
  type GapFilterValue,
  type OutlineViewState,
} from "./outline/types.ts";
import { livingOutlineUpdate } from "./outline/update.ts";
import "./outline.css";

export const LivingOutline = LivingOutlineComponent.make({
  init: () => emptyModel(),
  onPropsChange: (props, previous) => {
    if (props.trip.id !== previous.trip.id) {
      return LivingOutlineMessage.ResetForTrip();
    }
    if (props.selectedId !== previous.selectedId) {
      return props.selectedId === ""
        ? undefined
        : LivingOutlineMessage.RevealSelected({ id: props.selectedId });
    }
    if (props.trip.days !== previous.trip.days || props.trip.entries !== previous.trip.entries) {
      return LivingOutlineMessage.ClearedStaleRefs();
    }
    if (props.scopeId !== previous.scopeId) {
      return LivingOutlineMessage.ScopeChanged();
    }
    return undefined;
  },
  update: livingOutlineUpdate,
  view: (h, model) => {
    const trip = h.props.trip;
    const selectedId = h.props.selectedId;
    const scope = resolveScope(trip, h.props.scopeId);
    const gapFilter: GapFilterValue = h.props.gapFilter ?? GAP_FILTER_ALL;
    const gapFilterActive = gapFilter !== GAP_FILTER_ALL;
    const gapFilterCache = new Map<Id, { matches: boolean; entryIds: Set<Id> }>();
    const gapInfoForDay = (dayId: Id) => {
      const cached = gapFilterCache.get(dayId);
      if (cached !== undefined) {
        return cached;
      }
      const info = gapFilterInfoForDay(trip, dayId, gapFilter);
      gapFilterCache.set(dayId, info);
      return info;
    };
    const entryMatchesGapFilter = (entry: Entry): boolean => {
      if (!gapFilterActive) {
        return true;
      }
      const dayId = entry.dayId;
      if (dayId === undefined) {
        return false;
      }
      const info = gapInfoForDay(dayId);
      if (!info.matches || info.entryIds.size === 0) {
        return false;
      }
      if (info.entryIds.has(entry.id)) {
        return true;
      }
      return descendantEntriesOf(trip, entry.id).some((child) => info.entryIds.has(child.id));
    };
    const dayMatchesGapFilter = (day: Day): boolean =>
      !gapFilterActive || gapInfoForDay(day.id).matches;
    const startedEditAtPointer = (entryId: Id, x: number, y: number) => {
      const cursor = caretOffsetAtPoint(x, y);
      if (cursor === null) {
        return LivingOutlineMessage.StartedEditEntry({ id: entryId });
      }
      return LivingOutlineMessage.StartedEditEntry({ id: entryId, cursor });
    };
    const budget = tripBudget(trip);
    const budgetMeta = formatBudgetStripMeta(trip);
    const tripWarningList = warnings(trip);
    const dayLabels = computeDayLabels(trip);
    const dayCardVisuals = buildDayCardVisualMap(trip, dayLabels);
    const normalDays = trip.days.filter((day) => !isBucketDay(day));
    const dayChoiceOptions = () =>
      normalDays.map((day) =>
        h.option.key(day.id).attr("value", day.id).children(dayLabelFor(dayLabels, day).chipLabel),
      );
    const dropPositionAt = (y: number, height: number): DropPosition =>
      height > 0 && y >= height / 2 ? DROP_POSITION_AFTER : DROP_POSITION_BEFORE;

    const state: OutlineViewState = {
      h,
      model,
      trip,
      selectedId,
      scope,
      gapFilter,
      gapFilterActive,
      dayLabels,
      dayCardVisuals,
      normalDays,
      gapInfoForDay,
      entryMatchesGapFilter,
      dayMatchesGapFilter,
      startedEditAtPointer,
      dayChoiceOptions,
      dropPositionAt,
    };

    const capture = createCaptureRenderers(state);
    const row = createRowRenderers(state, capture);
    const { showFullInbox, renderDaySection, renderInboxSection, renderTripWideProposals } =
      createSectionRenderers(state, capture, row);
    const { renderEntryNode } = row;

    const isEmptyTrip = trip.days.length === 0 && trip.entries.length === 0;

    const rawWindowLabel =
      trip.window !== undefined && trip.window.trim() !== ""
        ? trip.window.trim()
        : trip.startDate !== undefined
          ? `Starts ${formatShortDate(trip.startDate)}`
          : "";
    const windowLabel = rawWindowLabel.replace(/\s*[·•]\s*\d+-day tour\b/i, "").trim();

    const scopeTitle =
      scope.kind === "day" ? scope.day.title : scope.kind === "entry" ? scope.entry.title : "";

    const topbar =
      isEmptyTrip && scope.kind === "all" && trip.days.length <= 1
        ? null
        : h.div.class("wb-out__topbar").children(
            h.div.class("wb-out__summary-row").children(
              h.div.class("wb-out__summary").children(
                h.button
                  .attr("type", "button")
                  .class("wb-out__summary-btn")
                  .attr("title", "Open budget, actual spend, and group split")
                  .attr("aria-label", "Open budget and group split")
                  .on("click", LivingOutlineMessage.ClickedOpenBudget())
                  .children(
                    h.span.class("wb-out__budget-booked").children(budgetMeta.bookedLabel),
                    h.span.class("wb-out__budget-planned").children(budgetMeta.plannedLabel),
                    budgetMeta.ideasLabel !== ""
                      ? h.span.class("wb-out__budget-ideas").children(budgetMeta.ideasLabel)
                      : null,
                    budgetMeta.showActual
                      ? h.span.class("wb-out__budget-actual").children(budgetMeta.actualLabel)
                      : null,
                    budgetMeta.showSettleUp
                      ? h.span.class("wb-out__settle-chip").children(budgetMeta.settleUpLabel)
                      : null,
                    h.span
                      .class("wb-out__budget-cue")
                      .attr("aria-hidden", "true")
                      .children("Split ›"),
                  ),
                windowLabel !== "" ? h.span.class("wb-out__window").children(windowLabel) : null,
                tripWarningList.length > 0
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__warn-count")
                      .attr("title", tripWarningList.join("\n"))
                      .attr(
                        "aria-label",
                        `${tripWarningList.length === 1 ? "1 note" : `${tripWarningList.length} notes`} — show Loose thoughts`,
                      )
                      .on("click", LivingOutlineMessage.ClickedOpenInboxCapture())
                      .children(
                        tripWarningList.length === 1
                          ? "· 1 note"
                          : `· ${tripWarningList.length} notes`,
                      )
                  : null,
                budget.missingCurrencies.length > 0
                  ? h.span
                      .class("wb-out__fx-missing")
                      .attr(
                        "title",
                        `No exchange rate set for ${budget.missingCurrencies.join(", ")}. Add rates in Trip settings.`,
                      )
                      .children(
                        renderAlertIcon(h),
                        budget.missingCurrencies.length === 1
                          ? `Add ${budget.missingCurrencies[0]} rate`
                          : `Add ${budget.missingCurrencies.join(", ")} rates`,
                      )
                  : null,
              ),
              h.div
                .class("wb-out__top-actions")
                .children(
                  scope.kind === "all" && !showFullInbox
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__ghost-btn")
                        .on("click", LivingOutlineMessage.ClickedOpenInboxCapture())
                        .children("+ Loose thought")
                    : null,
                ),
            ),
            scope.kind !== "all"
              ? h.nav
                  .class("wb-out__breadcrumb")
                  .attr("aria-label", "Scope breadcrumb")
                  .children(
                    h.div.class("wb-out__crumb-trail").children(
                      h.button
                        .attr("type", "button")
                        .class("wb-out__crumb-link")
                        .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                        .children("All trip"),
                      h.span.attr("aria-hidden", "true").children("/"),
                      scope.kind === "entry" && scope.day !== undefined
                        ? h.button
                            .attr("type", "button")
                            .class("wb-out__crumb-link")
                            .on("click", LivingOutlineMessage.ClickedScope({ id: scope.day.id }))
                            .children(scope.day.title)
                        : null,
                      scope.kind === "entry" && scope.day !== undefined
                        ? h.span.attr("aria-hidden", "true").children("/")
                        : null,
                      h.span.class("wb-out__crumb-current").children(scopeTitle),
                    ),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__show-all")
                      .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                      .children("Show all"),
                  )
              : null,
            trip.days.length > 1
              ? h.div
                  .class("wb-out__jumps-wrap")
                  .attrs({ "data-can-scroll-left": "false", "data-can-scroll-right": "false" })
                  .onMount(SyncJumpsScroll())
                  .children(
                    h.button
                      .attr("type", "button")
                      .attr("data-jump-nudge", "prev")
                      .attr("aria-label", "Scroll days left")
                      .class("wb-out__jump-nudge", "wb-out__jump-nudge--prev")
                      .children(renderChevronLeftIcon(h)),
                    h.nav
                      .class("wb-out__jumps")
                      .attr("aria-label", "Jump to day")
                      .children(
                        (() => {
                          const jumpDays = trip.days.filter(dayMatchesGapFilter);
                          const cityGroups = groupDaysByCity(jumpDays, dayLabels);
                          const activeDayId =
                            scope.kind === "day"
                              ? scope.day.id
                              : scope.kind === "entry"
                                ? scope.day?.id
                                : selectedId !== ""
                                  ? findEntry(trip, selectedId)?.dayId
                                  : undefined;

                          if (shouldUseCityDayRail(cityGroups)) {
                            return cityGroups.map((group) => {
                              const activeIdx =
                                activeDayId !== undefined ? group.dayIds.indexOf(activeDayId) : -1;
                              const active = activeIdx >= 0;
                              const targetDayId =
                                active && group.dayIds.length > 1
                                  ? group.dayIds[(activeIdx + 1) % group.dayIds.length]
                                  : group.dayIds[0];
                              if (group.kind === "day") {
                                return h.button
                                  .key(`jump:${group.key}`)
                                  .attr("type", "button")
                                  .attr("aria-label", group.ariaLabel)
                                  .attr("aria-current", active ? "true" : undefined)
                                  .attr(
                                    "title",
                                    group.dayIds.length > 1
                                      ? `${group.ariaLabel} — click again to cycle days`
                                      : group.ariaLabel,
                                  )
                                  .class("wb-out__jump", "wb-out__city-chip", active && "is-active")
                                  .on(
                                    "click",
                                    LivingOutlineMessage.ClickedJumpDay({ dayId: targetDayId }),
                                  )
                                  .children(
                                    group.rangeLabel !== ""
                                      ? h.span.class("wb-out__city-days").children(group.rangeLabel)
                                      : null,
                                    h.span.class("wb-out__city-name").children(group.city),
                                  );
                              }
                              return h.button
                                .key(`jump:${group.key}`)
                                .attr("type", "button")
                                .attr("aria-label", group.ariaLabel)
                                .attr("aria-current", active ? "true" : undefined)
                                .class("wb-out__jump", active && "is-active")
                                .on(
                                  "click",
                                  LivingOutlineMessage.ClickedJumpDay({ dayId: targetDayId }),
                                )
                                .children(
                                  group.kind === "bucket"
                                    ? renderIdeaIcon(h, "12", "wb-out__icon--jump")
                                    : renderKindIcon(h, "leg", "12", "wb-out__icon--jump"),
                                  h.span.children(group.chipLabel),
                                );
                            });
                          }

                          return jumpDays.map((day) => {
                            const bucket = isBucketDay(day);
                            const dayLabel = dayLabelFor(dayLabels, day);
                            const active = activeDayId === day.id;
                            return h.button
                              .key(`jump:${day.id}`)
                              .attr("type", "button")
                              .attr("aria-label", `Jump to ${dayLabel.chipLabel}`)
                              .attr("aria-current", active ? "true" : undefined)
                              .class("wb-out__jump", active && "is-active")
                              .on("click", LivingOutlineMessage.ClickedJumpDay({ dayId: day.id }))
                              .children(
                                bucket
                                  ? renderIdeaIcon(h, "12", "wb-out__icon--jump")
                                  : dayLabel.kind === "transit"
                                    ? renderKindIcon(h, "leg", "12", "wb-out__icon--jump")
                                    : dayDate(trip, day.id) !== ""
                                      ? renderCalendarIcon(h, "11", "wb-out__icon--jump")
                                      : null,
                                h.span.children(dayLabel.chipLabel),
                              );
                          });
                        })(),
                      ),
                    h.button
                      .attr("type", "button")
                      .attr("data-jump-nudge", "next")
                      .attr("aria-label", "Scroll days right")
                      .class("wb-out__jump-nudge", "wb-out__jump-nudge--next")
                      .children(renderChevronRightIcon(h)),
                    trip.days.filter((day) => day.kind !== "bucket").length >=
                      DAY_JUMP_POPOVER_THRESHOLD
                      ? h.button
                          .attr("type", "button")
                          .class("wb-out__jump-all-btn")
                          .attr("aria-label", "Jump to any day")
                          .attr("aria-haspopup", "listbox")
                          .on("click", LivingOutlineMessage.ClickedOpenDayJump())
                          .children(
                            h.span(
                              `All (${trip.days.filter((day) => day.kind !== "bucket").length})`,
                            ),
                            h.svg
                              .attrs({
                                viewBox: "0 0 12 12",
                                width: "11",
                                height: "11",
                                fill: "none",
                                stroke: "currentColor",
                                "stroke-width": "1.6",
                                "stroke-linecap": "round",
                                "stroke-linejoin": "round",
                                "aria-hidden": "true",
                              })
                              .children(h.path.attr("d", "M3 4.5L6 7.5L9 4.5")),
                          )
                      : null,
                  )
              : null,
          );

    const filteredAllDays = scope.kind === "all" ? trip.days.filter(dayMatchesGapFilter) : [];
    const visibleDays =
      scope.kind === "all"
        ? filteredAllDays.flatMap((day, idx) => {
            const sectionNode = renderDaySection(
              day,
              trip.days.findIndex((item) => item.id === day.id),
            );
            if (idx === 0) {
              return [sectionNode];
            }
            const bridge = interDayTransitBridge(trip, filteredAllDays[idx - 1], day, dayLabels);
            if (bridge === null) {
              return [sectionNode];
            }
            const bridgeNode = h.div
              .key(`bridge:${filteredAllDays[idx - 1].id}:${day.id}`)
              .class("wb-day-bridge")
              .children(
                h.button
                  .attr("type", "button")
                  .class("wb-bridge-pill")
                  .attr("data-bridge-entry-id", bridge.entryId)
                  .attr(
                    "title",
                    bridge.durationLabel !== ""
                      ? `${bridge.label} · ${bridge.durationLabel} — click to inspect`
                      : `${bridge.label} — click to inspect`,
                  )
                  .on("click", LivingOutlineMessage.ClickedSelectEntry({ id: bridge.entryId }))
                  .children(
                    renderModeIcon(h, bridge.mode ?? "train", "12", "wb-bridge-icon"),
                    h.span.class("wb-bridge-label").children(bridge.label),
                    bridge.durationLabel !== ""
                      ? h.span.class("wb-bridge-dur").children(bridge.durationLabel)
                      : null,
                  ),
              );
            return [bridgeNode, sectionNode];
          })
        : scope.kind === "day"
          ? dayMatchesGapFilter(scope.day)
            ? [
                renderDaySection(
                  scope.day,
                  trip.days.findIndex((day) => day.id === scope.day.id),
                ),
              ]
            : []
          : [];

    const hoistedEntryView =
      scope.kind === "entry" && entryMatchesGapFilter(scope.entry)
        ? h.section
            .class("wb-out__section")
            .attr("aria-label", scope.entry.title)
            .children(renderEntryNode(scope.entry))
        : null;

    const filterEmptyView =
      gapFilterActive && visibleDays.length === 0 && hoistedEntryView === null
        ? h.section
            .class("wb-out__section", "wb-out__filter-empty")
            .attr("aria-live", "polite")
            .children(
              h.p
                .class("wb-out__filter-empty-title")
                .children(
                  scope.kind === "all"
                    ? gapFilter === "unbooked"
                      ? "No unbooked items in this trip"
                      : "No gaps in this trip"
                    : gapFilter === "unbooked"
                      ? "No unbooked items in this day"
                      : "No gaps in this day",
                ),
              scope.kind !== "all"
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__show-all")
                    .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                    .children("Show all")
                : null,
            )
        : null;

    const footerTargetDay =
      scope.kind === "day"
        ? scope.day
        : scope.kind === "entry" && scope.entry.dayId !== undefined
          ? findDay(trip, scope.entry.dayId)
          : trip.days[trip.days.length - 1];
    const footerDayTarget = footerTargetDay?.id ?? NO_DAY_VALUE;
    const footerCompareTitle =
      footerTargetDay !== undefined
        ? `Add option group to “${footerTargetDay.title}”`
        : "Add option group";

    const footer = h.footer.class("wb-out__footer").children(
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .on("click", LivingOutlineMessage.ClickedAddDay())
        .children("+ Day"),
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .on("click", LivingOutlineMessage.ClickedAddBucket())
        .children("+ Idea bucket"),
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .attr("title", footerCompareTitle)
        .on("click", LivingOutlineMessage.ClickedAddGroup({ dayId: footerDayTarget }))
        .children("+ Compare options"),
    );

    return h.div
      .class("wb-out")
      .onMount(PointerDragController())
      .children(
        topbar,
        h.div
          .class("wb-out__scroll")
          .onMount(ScrollDayObserver({ scopeId: h.props.scopeId }))
          .children(
            h.div
              .class("wb-out__doc")
              .children(
                renderInboxSection(),
                renderTripWideProposals(),
                visibleDays,
                hoistedEntryView,
                filterEmptyView,
                footer,
              ),
          ),
      );
  },
});
