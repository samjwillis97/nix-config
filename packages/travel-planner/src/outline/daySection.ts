import { summarizeChanges } from "../changes.ts";
import { dayDate, propose } from "../model.ts";
import { isTransitDay } from "../dayLabels.ts";
import { canOptimizeDay } from "../routeOptimizer.ts";
import { dayDaylight } from "../sunlight.ts";
import { formatDaylightPill, safeExternalUrl } from "../uiShared.ts";
import {
  buildFlightSearchLinks,
  buildHotelSearchLinks,
  deriveFlightSearchContext,
  deriveStaySearchContext,
} from "../travelLinks.ts";
import type { Day, Id, Trip, TripProposal } from "../types.ts";
import { dayLabelFor, formatShortDate } from "./display.ts";
import {
  allGapsForDay,
  gapMatchesFilter,
  gapsForDay,
  gapSummary,
  isUnbookedKind,
  isUnlocatedKind,
} from "./gaps.ts";
import { isBucketDay, rootDayEntries, rootInboxEntries } from "./helpers.ts";
import { dayMarginalia } from "./actions.ts";
import type { CaptureRenderers } from "./capture.ts";
import {
  renderAlertIcon,
  renderCalendarIcon,
  renderClockIcon,
  renderExternalLinkIcon,
  renderFocusIcon,
  renderIdeaIcon,
  renderInboxIcon,
  renderKindIcon,
  renderSparkIcon,
  renderSunIcon,
} from "./icons.ts";
import type { RowRenderers } from "./row.ts";
import {
  DAY_IDEAS_CAPTURE_PLACEHOLDER,
  DAY_IDEAS_LABEL,
  DAY_IDEAS_ZONE_PREFIX,
  DayTitleInputRef,
  DEFAULT_BUCKET_TITLE,
  DEFAULT_DAY_TITLE,
  DISPLAYED_GAP_KINDS,
  DRAG_TYPE,
  DROP_EFFECT_MOVE,
  DROP_POSITION_ON,
  DROP_ZONE_DAY,
  DROP_ZONE_DAY_IDEAS,
  DROP_ZONE_LOOSE,
  DROP_ZONE_ROW,
  GAP_ACTION_LABELS,
  GAP_KIND_EMPTY_DAY,
  GAP_KIND_MISSING_LEG,
  GAP_KIND_MISSING_STAY,
  INBOX_ZONE,
  KEY_ENTER,
  KEY_ESCAPE,
  LOOSE_COLLAPSE_THRESHOLD,
  LOOSE_DROP_TARGET_ID,
  LivingOutlineMessage,
  MORE_ACTIONS_GLYPH,
  MOVE_DOWN,
  MOVE_UP,
  SectionRef,
  type OutlineViewState,
} from "./types.ts";

export function createSectionRenderers(
  state: OutlineViewState,
  capture: CaptureRenderers,
  row: RowRenderers,
) {
  const { h, model, trip, scope, gapFilter, gapFilterActive, dayLabels, entryMatchesGapFilter } =
    state;
  const { renderCaptureRow, renderDayPopover } = capture;
  const { renderChevronIcon, renderEntryNode } = row;

  const MAX_PROPOSAL_CHANGES = 5;
  const tripWithoutProposals: Trip =
    trip.proposals === undefined
      ? trip
      : (() => {
          const copy = { ...trip };
          delete copy.proposals;
          return copy;
        })();
  const validDayIds = new Set(trip.days.map((day) => day.id));
  const proposals = trip.proposals ?? [];
  const proposalsForDay = (dayId: Id) =>
    proposals.filter((proposal) => proposal.targetDayId === dayId);
  const tripWideProposals = proposals.filter(
    (proposal) => proposal.targetDayId === undefined || !validDayIds.has(proposal.targetDayId),
  );

  const renderProposalCard = (proposal: TripProposal) => {
    let changes: string[] = [];
    let hasConflict = false;
    try {
      const after = propose(tripWithoutProposals, {
        tripId: trip.id,
        revision: trip.revision,
        actions: proposal.actions,
      });
      changes = summarizeChanges(tripWithoutProposals, after);
    } catch {
      hasConflict = true;
    }
    const shownChanges = changes.slice(0, MAX_PROPOSAL_CHANGES);
    const hiddenChangeCount = Math.max(0, changes.length - shownChanges.length);

    return h.aside
      .key(`proposal:${proposal.id}`)
      .class("wb-out__proposal")
      .attr("role", "region")
      .attr("data-proposal-id", proposal.id)
      .attr("aria-label", `Suggestion from ${proposal.authorLabel}: ${proposal.title}`)
      .children(
        h.div
          .class("wb-out__proposal-head")
          .children(
            h.span
              .class("wb-out__proposal-badge")
              .children(renderSparkIcon(h, "12", "wb-out__icon--spark"), proposal.authorLabel),
            h.p.class("wb-out__proposal-title").children(proposal.title),
          ),
        proposal.rationale !== undefined && proposal.rationale.trim() !== ""
          ? h.p.class("wb-out__proposal-rationale").children(proposal.rationale)
          : null,
        (proposal.verifiedAt !== undefined && proposal.verifiedAt.trim() !== "") ||
          (proposal.sources !== undefined && proposal.sources.length > 0)
          ? h.div.class("wb-out__proposal-provenance").children(
              proposal.verifiedAt !== undefined && proposal.verifiedAt.trim() !== ""
                ? h.span
                    .class("wb-out__proposal-verified")
                    .children(`Verified ${proposal.verifiedAt}`)
                : null,
              proposal.sources?.map((source, index) => {
                const href = safeExternalUrl(source.url);
                if (href === null) {
                  return null;
                }
                return h.a
                  .key(`src:${proposal.id}:${index}`)
                  .class("wb-out__proposal-source")
                  .attr("href", href)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .children(source.label, renderExternalLinkIcon(h, "10"));
              }),
            )
          : null,
        hasConflict
          ? h.p
              .class("wb-out__proposal-conflict")
              .attr("role", "alert")
              .children(
                renderAlertIcon(h, "12", "wb-out__icon--warn"),
                "Conflicts with newer edits",
              )
          : shownChanges.length > 0
            ? h.ul.class("wb-out__proposal-changes").children(
                shownChanges.map((line, index) =>
                  h.li.key(`change:${proposal.id}:${index}`).children(line),
                ),
                hiddenChangeCount > 0
                  ? h.li
                      .key(`change:${proposal.id}:more`)
                      .class("wb-out__proposal-more")
                      .children(`+${hiddenChangeCount} more`)
                  : null,
              )
            : null,
        h.div.class("wb-out__proposal-actions").children(
          h.button
            .attr("type", "button")
            .class("wb-out__btn-primary")
            .disabled(hasConflict)
            .on("click", LivingOutlineMessage.ClickedAcceptProposal({ proposalId: proposal.id }))
            .children("Accept"),
          h.button
            .attr("type", "button")
            .class("wb-out__ghost-btn")
            .disabled(hasConflict)
            .on(
              "click",
              LivingOutlineMessage.ClickedTryProposalOnBranch({ proposalId: proposal.id }),
            )
            .children("Try on branch"),
          h.button
            .attr("type", "button")
            .class("wb-out__ghost-btn")
            .on("click", LivingOutlineMessage.ClickedDismissProposal({ proposalId: proposal.id }))
            .children("Dismiss"),
        ),
      );
  };

  const renderTripWideProposals = () => {
    if (scope.kind !== "all" || tripWideProposals.length === 0) {
      return null;
    }
    return h.section
      .key("proposals:trip")
      .class("wb-out__section", "wb-out__section--proposals")
      .attr("aria-label", "Suggestions")
      .children(tripWideProposals.map(renderProposalCard));
  };

  const renderDaySection = (day: Day, dayIdx: number) => {
    const bucket = isBucketDay(day);
    const collapsed = model.collapsedDayIds.includes(day.id);
    const isEditingTitle = model.editingDay?.id === day.id;
    const isHoisted = scope.kind === "day" && scope.day.id === day.id;
    const isConfirmingDelete = model.confirmDeleteDayId === day.id;
    const resolvedDate = bucket ? "" : dayDate(trip, day.id);
    const formattedDate = formatShortDate(resolvedDate);
    const dateBadgeText =
      formattedDate !== ""
        ? formattedDate
        : day.flex !== undefined && day.flex.trim() !== ""
          ? day.flex.trim()
          : bucket
            ? ""
            : "Undated";
    const marginalia = dayMarginalia(trip, day);
    const daylight = bucket ? null : dayDaylight(trip, day);
    const daylightBadge = daylight !== null ? formatDaylightPill(daylight) : null;
    const optimizable = !bucket && canOptimizeDay(trip, day.id);
    const entries = rootDayEntries(trip, day.id).filter(entryMatchesGapFilter);
    const dayLabel = dayLabelFor(dayLabels, day);
    const transitDay = !bucket && isTransitDay(trip, day);
    const scheduledEntries = bucket ? entries : entries.filter((entry) => entry.isIdea !== true);
    const ideaEntries = bucket ? [] : entries.filter((entry) => entry.isIdea === true);
    const hasIdeas = ideaEntries.length > 0;
    // Empty idea trays rest as a tiny "+ idea" link; non-empty trays use the normal collapse toggle.
    const ideasCollapsed = hasIdeas
      ? model.collapsedDayIdeaIds.includes(day.id)
      : !model.openEmptyIdeaDayIds.includes(day.id);
    const dayIdeasZone = `${DAY_IDEAS_ZONE_PREFIX}${day.id}`;
    const dropHover = model.dropHover;
    const scheduleDropActive =
      dropHover !== null && dropHover.zone === DROP_ZONE_DAY && dropHover.targetId === day.id;
    const ideasDropActive =
      dropHover !== null &&
      ((dropHover.zone === DROP_ZONE_DAY_IDEAS && dropHover.targetId === day.id) ||
        (dropHover.zone === DROP_ZONE_ROW &&
          ideaEntries.some((entry) => entry.id === dropHover.targetId)));
    const dayGaps = bucket
      ? []
      : gapFilterActive
        ? allGapsForDay(trip, day.id).filter(
            (gap) =>
              gapMatchesFilter(gap, gapFilter) &&
              (gap.kind === "" ||
                DISPLAYED_GAP_KINDS.has(gap.kind) ||
                gap.kind === GAP_KIND_EMPTY_DAY),
          )
        : gapsForDay(trip, day.id);
    const gapsExpanded = model.expandedGapDayIds.includes(day.id);
    const gapSummaryText = gapSummary(dayGaps);
    const hasRealGap = dayGaps.some(
      (gap) => !isUnbookedKind(gap.kind) && !isUnlocatedKind(gap.kind),
    );
    const hasUnbooked = dayGaps.some((gap) => isUnbookedKind(gap.kind));
    const gapToggleSubject = hasRealGap
      ? "gaps"
      : hasUnbooked
        ? "unbooked items"
        : "unlocated places";
    const hasBookedFlight = scheduledEntries.some(
      (entry) => entry.kind === "leg" && entry.mode === "flight" && entry.booked === true,
    );
    const flightEntryOnDay = scheduledEntries.find(
      (entry) => entry.kind === "leg" && entry.mode === "flight",
    );
    const renderSearchLinks = (
      links: ReturnType<typeof buildHotelSearchLinks>,
      pasteLabel: string,
      mode: "stay-options" | "flight-options",
    ) =>
      h.div.class("wb-out__search-row").children(
        links.map((link) =>
          h.a
            .key(`search:${day.id}:${link.id}`)
            .class("wb-out__search-link")
            .attr("href", link.url)
            .attr("target", "_blank")
            .attr("rel", "noopener noreferrer")
            .attr("title", link.hint)
            .children(link.label, renderExternalLinkIcon(h, "10")),
        ),
        h.button
          .attr("type", "button")
          .class("wb-out__search-btn")
          .on(
            "click",
            LivingOutlineMessage.ClickedOpenQuickImport({
              dayId: day.id,
              mode,
            }),
          )
          .children(pasteLabel),
      );
    const transitFlightLinks =
      transitDay && !hasBookedFlight
        ? buildFlightSearchLinks(deriveFlightSearchContext(trip, day.id, flightEntryOnDay))
        : [];
    const transitSearchNode =
      transitDay &&
      !hasBookedFlight &&
      (!gapsExpanded || !dayGaps.some((g) => g.kind === GAP_KIND_MISSING_LEG))
        ? h.div
            .class("wb-out__transit-search")
            .children(
              transitFlightLinks.length > 0
                ? renderSearchLinks(transitFlightLinks, "Paste flight…", "flight-options")
                : renderSearchLinks([], "Paste flight…", "flight-options"),
            )
        : null;
    const gapsNode =
      dayGaps.length === 0
        ? null
        : h.div.class("wb-out__gaps", !hasRealGap && "wb-out__gaps--unbooked").children(
            h.button
              .attr("type", "button")
              .class("wb-out__gap-toggle")
              .attr("aria-expanded", gapsExpanded ? "true" : "false")
              .attr(
                "aria-label",
                gapsExpanded
                  ? `Hide ${gapToggleSubject} for ${day.title}`
                  : `Show ${gapToggleSubject} for ${day.title}`,
              )
              .on(
                "click",
                LivingOutlineMessage.ClickedToggleDayGaps({
                  dayId: day.id,
                }),
              )
              .children(
                h.span
                  .class("wb-out__gap-chevron", gapsExpanded && "is-open")
                  .attr("aria-hidden", "true")
                  .children(renderChevronIcon()),
                h.span
                  .class("wb-out__gap-mark")
                  .attr("aria-hidden", "true")
                  .children(hasRealGap ? renderAlertIcon(h) : renderClockIcon(h)),
                h.span.class("wb-out__gap-summary").children(gapSummaryText),
              ),
            gapsExpanded
              ? h.ul.class("wb-out__gap-list").children(
                  dayGaps.map((gap, idx) => {
                    const gapStayLinks =
                      gap.kind === GAP_KIND_MISSING_STAY
                        ? buildHotelSearchLinks(deriveStaySearchContext(trip, day.id))
                        : [];
                    const gapFlightLinks =
                      gap.kind === GAP_KIND_MISSING_LEG
                        ? buildFlightSearchLinks(deriveFlightSearchContext(trip, day.id))
                        : [];
                    const showGapSearchRow =
                      gap.kind === GAP_KIND_MISSING_STAY || gap.kind === GAP_KIND_MISSING_LEG;
                    const isInfoGap = isUnlocatedKind(gap.kind);
                    return h.li
                      .key(`gap:${day.id}:${idx}`)
                      .class("wb-out__gap-item", isInfoGap && "wb-out__gap-item--info")
                      .children(
                        h.span.class("wb-out__gap-message").children(gap.message),
                        gap.hint !== ""
                          ? h.span.class("wb-out__gap-hint").children(gap.hint)
                          : null,
                        gap.action !== ""
                          ? h.button
                              .attr("type", "button")
                              .class("wb-out__ghost-btn", "wb-out__gap-action")
                              .on(
                                "click",
                                LivingOutlineMessage.ClickedGapQuickAction({
                                  dayId: day.id,
                                  action: gap.action,
                                  entryId: gap.entryId,
                                }),
                              )
                              .children(GAP_ACTION_LABELS[gap.action])
                          : null,
                        showGapSearchRow
                          ? h.div
                              .class("wb-out__gap-search")
                              .children(
                                gap.kind === GAP_KIND_MISSING_STAY
                                  ? renderSearchLinks(gapStayLinks, "Paste stay…", "stay-options")
                                  : renderSearchLinks(
                                      gapFlightLinks,
                                      "Paste flight…",
                                      "flight-options",
                                    ),
                              )
                          : null,
                      );
                  }),
                )
              : null,
          );

    const rawTitle = day.title.trim() || (bucket ? DEFAULT_BUCKET_TITLE : DEFAULT_DAY_TITLE);
    const chipSep = dayLabel.chipLabel.indexOf(" · ");
    const strippedTitle = chipSep >= 0 ? dayLabel.chipLabel.slice(chipSep + 3).trim() : "";
    const hasCustomTitle =
      strippedTitle !== "" ||
      (rawTitle.toLowerCase() !== dayLabel.shortLabel.toLowerCase() &&
        !(
          !bucket &&
          /^day\s+\d+$/i.test(rawTitle) &&
          rawTitle.toLowerCase() === dayLabel.shortLabel.toLowerCase()
        ));
    const displayTitle = strippedTitle !== "" ? strippedTitle : rawTitle;

    return h.section
      .key(`day:${day.id}`)
      .ref(SectionRef.at(day.id))
      .class(
        "wb-out__section",
        bucket ? "wb-out__section--bucket" : "wb-out__section--day",
        transitDay && "wb-out__section--transit",
      )
      .attr("data-day-id", bucket ? undefined : day.id)
      .attr("aria-label", day.title)
      .children(
        h.header
          .class("wb-out__section-head")
          .on("focusout", ({ within }) =>
            within ? undefined : LivingOutlineMessage.LeftDayHead({ dayId: day.id }),
          )
          .children(
            h.button
              .attr("type", "button")
              .class("wb-out__chevron", collapsed && "is-collapsed")
              .attr("aria-expanded", collapsed ? "false" : "true")
              .attr("aria-label", collapsed ? `Expand ${day.title}` : `Collapse ${day.title}`)
              .on("click", LivingOutlineMessage.ClickedToggleDay({ dayId: day.id }))
              .children(renderChevronIcon()),
            bucket
              ? renderIdeaIcon(h, "14", "wb-out__icon--header")
              : transitDay
                ? renderKindIcon(h, "leg", "13", "wb-out__icon--header")
                : resolvedDate !== ""
                  ? renderCalendarIcon(h, "13", "wb-out__icon--header")
                  : null,
            hasCustomTitle ? h.span.class("wb-out__day-index").children(dayLabel.shortLabel) : null,
            h.div.class("wb-out__section-head-main").children(
              h.div.class("wb-out__section-title-row").children(
                isEditingTitle
                  ? h.input
                      .attr("type", "text")
                      .class("wb-out__section-title-input")
                      .ref(DayTitleInputRef.at(day.id))
                      .attr("aria-label", bucket ? "Bucket title" : "Day title")
                      .attr("placeholder", bucket ? "Bucket title…" : "Day title…")
                      .attr("autocomplete", "off")
                      .value(model.editingDay!.title)
                      .on("input", ({ value }) =>
                        LivingOutlineMessage.UpdatedEditDayTitle({
                          title: value,
                        }),
                      )
                      .on("blur", LivingOutlineMessage.BlurredDayTitle())
                      .on(
                        "keydown",
                        ({ key, composing }) => {
                          if (composing) {
                            return undefined;
                          }
                          if (key === KEY_ENTER) {
                            return LivingOutlineMessage.CommittedEditDayTitle();
                          }
                          if (key === KEY_ESCAPE) {
                            return LivingOutlineMessage.CanceledEditDayTitle();
                          }
                          return undefined;
                        },
                        { preventDefault: true },
                      )
                  : h.button
                      .attr("type", "button")
                      .class("wb-out__section-title-btn")
                      .attr("title", "Click to rename")
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on(
                        "click",
                        LivingOutlineMessage.StartedEditDayTitle({
                          dayId: day.id,
                          title: day.title,
                        }),
                      )
                      .children(hasCustomTitle ? displayTitle : dayLabel.shortLabel),
                dayLabel.dateRangeNote !== undefined
                  ? h.span
                      .class("wb-out__day-shift-note")
                      .attr("title", "Arrival date differs from departure date")
                      .children(dayLabel.dateRangeNote)
                  : null,
                dateBadgeText !== ""
                  ? h.button
                      .attr("type", "button")
                      .class(
                        "wb-out__date-badge",
                        formattedDate === "" && "wb-out__date-badge--flex",
                      )
                      .attr("data-popover-toggle", `day:${day.id}`)
                      .on(
                        "click",
                        LivingOutlineMessage.OpenedDayPopover({
                          dayId: day.id,
                        }),
                      )
                      .children(dateBadgeText)
                  : null,
                daylightBadge !== null
                  ? h.span
                      .class("wb-out__daylight-pill")
                      .attr("title", daylightBadge.title)
                      .children(renderSunIcon(h, "11", "wb-out__icon--sun"), daylightBadge.label)
                  : null,
              ),
              h.span
                .class("wb-out__marginalia")
                .attr(
                  "title",
                  marginalia.warnings.length > 0 ? marginalia.warnings.join("\n") : undefined,
                )
                .children(
                  marginalia.text,
                  marginalia.warnings.length > 0
                    ? h.span
                        .class("wb-out__warn-mark")
                        .attr("aria-hidden", "true")
                        .attr("title", `${marginalia.warnings.length} warnings`)
                        .children(renderAlertIcon(h))
                    : null,
                ),
            ),
            h.div.class("wb-out__section-actions", isConfirmingDelete && "is-open").children(
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn", "wb-out__focus-btn", isHoisted && "is-active")
                .attr("title", isHoisted ? "Show all trip" : "Focus this section on the map")
                .on(
                  "click",
                  LivingOutlineMessage.ClickedScope({
                    id: isHoisted ? "" : day.id,
                  }),
                )
                .children(renderFocusIcon(h), isHoisted ? "Unfocus" : "Focus"),
              h.div.class("wb-out__section-actions-extra").children(
                h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .attr("title", "Edit date / flex / note")
                  .attr("data-popover-toggle", `day:${day.id}`)
                  .on("click", LivingOutlineMessage.OpenedDayPopover({ dayId: day.id }))
                  .children("Date"),
                optimizable
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__ghost-btn")
                      .attr(
                        "title",
                        "Reorder flexible stops to reduce backtracking (creates a suggestion)",
                      )
                      .on("click", LivingOutlineMessage.ClickedOptimizeRoute({ dayId: day.id }))
                      .children("Optimize order")
                  : null,
                h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .attr("title", "Add option group to compare alternatives")
                  .on("click", LivingOutlineMessage.ClickedAddGroup({ dayId: day.id }))
                  .children("+ Compare"),
                h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .disabled(dayIdx === 0)
                  .attr("aria-label", "Move section up")
                  .on(
                    "click",
                    LivingOutlineMessage.ClickedMoveDay({
                      dayId: day.id,
                      direction: MOVE_UP,
                    }),
                  )
                  .children("↑"),
                h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .disabled(dayIdx >= trip.days.length - 1)
                  .attr("aria-label", "Move section down")
                  .on(
                    "click",
                    LivingOutlineMessage.ClickedMoveDay({
                      dayId: day.id,
                      direction: MOVE_DOWN,
                    }),
                  )
                  .children("↓"),
                isConfirmingDelete
                  ? h.span.class("wb-out__confirm").children(
                      "Delete?",
                      h.button
                        .attr("type", "button")
                        .class("wb-out__ghost-btn")
                        .on("click", LivingOutlineMessage.CanceledDeleteDay())
                        .children("Cancel"),
                      h.button
                        .attr("type", "button")
                        .class("wb-out__btn-danger")
                        .on(
                          "click",
                          LivingOutlineMessage.ConfirmedDeleteDay({
                            dayId: day.id,
                          }),
                        )
                        .children("Delete"),
                    )
                  : h.button
                      .attr("type", "button")
                      .class("wb-out__ghost-btn", "wb-out__ghost-btn--danger")
                      .attr("aria-label", `Delete ${day.title}`)
                      .on(
                        "click",
                        LivingOutlineMessage.RequestedDeleteDay({
                          dayId: day.id,
                        }),
                      )
                      .children("×"),
              ),
            ),
            h.details
              .class("wb-out__day-menu")
              .attr("open", isConfirmingDelete ? "" : undefined)
              .children(
                h.summary
                  .class("wb-out__day-menu-toggle")
                  .attr("aria-label", `Day actions for ${day.title}`)
                  .attr("title", "Day actions")
                  .children(MORE_ACTIONS_GLYPH),
                h.div
                  .class("wb-out__day-menu-panel")
                  .attr("role", "group")
                  .attr("aria-label", `Actions for ${day.title}`)
                  .children(
                    h.button
                      .attr("type", "button")
                      .class("wb-out__day-menu-item", isHoisted && "is-active")
                      .on(
                        "click",
                        LivingOutlineMessage.ClickedScope({
                          id: isHoisted ? "" : day.id,
                        }),
                      )
                      .children(renderFocusIcon(h), isHoisted ? "Unfocus" : "Focus"),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__day-menu-item")
                      .attr("data-popover-toggle", `day:${day.id}`)
                      .on("click", LivingOutlineMessage.OpenedDayPopover({ dayId: day.id }))
                      .children("Date"),
                    optimizable
                      ? h.button
                          .attr("type", "button")
                          .class("wb-out__day-menu-item")
                          .on("click", LivingOutlineMessage.ClickedOptimizeRoute({ dayId: day.id }))
                          .children("Optimize order")
                      : null,
                    h.button
                      .attr("type", "button")
                      .class("wb-out__day-menu-item")
                      .on("click", LivingOutlineMessage.ClickedAddGroup({ dayId: day.id }))
                      .children("+ Compare"),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__day-menu-item")
                      .disabled(dayIdx === 0)
                      .attr("aria-label", "Move section up")
                      .on(
                        "click",
                        LivingOutlineMessage.ClickedMoveDay({
                          dayId: day.id,
                          direction: MOVE_UP,
                        }),
                      )
                      .children("↑ Move up"),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__day-menu-item")
                      .disabled(dayIdx >= trip.days.length - 1)
                      .attr("aria-label", "Move section down")
                      .on(
                        "click",
                        LivingOutlineMessage.ClickedMoveDay({
                          dayId: day.id,
                          direction: MOVE_DOWN,
                        }),
                      )
                      .children("↓ Move down"),
                    h.div.class("wb-out__day-menu-sep").attr("aria-hidden", "true"),
                    isConfirmingDelete
                      ? h.span.class("wb-out__confirm", "wb-out__day-menu-confirm").children(
                          "Delete?",
                          h.button
                            .attr("type", "button")
                            .class("wb-out__ghost-btn")
                            .on("click", LivingOutlineMessage.CanceledDeleteDay())
                            .children("Cancel"),
                          h.button
                            .attr("type", "button")
                            .class("wb-out__btn-danger")
                            .on(
                              "click",
                              LivingOutlineMessage.ConfirmedDeleteDay({
                                dayId: day.id,
                              }),
                            )
                            .children("Delete"),
                        )
                      : h.button
                          .attr("type", "button")
                          .class("wb-out__day-menu-item", "wb-out__day-menu-item--danger")
                          .attr("aria-label", `Delete ${day.title}`)
                          .on(
                            "click",
                            LivingOutlineMessage.RequestedDeleteDay({
                              dayId: day.id,
                            }),
                          )
                          .children("Delete"),
                  ),
              ),
          ),
        renderDayPopover(day.id),
        day.note !== undefined && day.note.trim() !== ""
          ? h.p.class("wb-out__day-note").children(day.note)
          : null,
        gapsNode,
        transitSearchNode,
        !collapsed
          ? h.div.class("wb-out__rows").children(
              h.div
                .class("wb-out__schedule", scheduleDropActive && "is-drop-target")
                .attr("data-drop-day", day.id)
                .dropTarget({
                  accepts: [DRAG_TYPE],
                  dropEffect: DROP_EFFECT_MOVE,
                })
                .on("dragenter", () =>
                  LivingOutlineMessage.DraggedOverDropTarget({
                    zone: DROP_ZONE_DAY,
                    targetId: day.id,
                    position: DROP_POSITION_ON,
                  }),
                )
                .on("dragleave", () =>
                  LivingOutlineMessage.DragLeftDropTarget({
                    zone: DROP_ZONE_DAY,
                    targetId: day.id,
                  }),
                )
                .on("drop", ({ data }) => {
                  const draggedId = data[DRAG_TYPE];
                  if (draggedId === undefined || draggedId === "") {
                    return undefined;
                  }
                  return LivingOutlineMessage.DroppedOnTarget({
                    id: draggedId,
                    zone: DROP_ZONE_DAY,
                    targetId: day.id,
                    position: DROP_POSITION_ON,
                  });
                })
                .children(
                  scheduledEntries.map((entry) => renderEntryNode(entry)),
                  proposalsForDay(day.id).map(renderProposalCard),
                  !gapFilterActive
                    ? renderCaptureRow(day.id, "Add a thought, @place, or stop…")
                    : null,
                ),
              bucket || (gapFilterActive && ideaEntries.length === 0)
                ? null
                : h.div
                    .class(
                      "wb-out__ideas",
                      !hasIdeas && ideasCollapsed && "wb-out__ideas--empty",
                      ideasDropActive && "is-drop-target",
                    )
                    .attr("data-drop-day-ideas", day.id)
                    .dropTarget({
                      accepts: [DRAG_TYPE],
                      dropEffect: DROP_EFFECT_MOVE,
                    })
                    .on("dragenter", () =>
                      LivingOutlineMessage.DraggedOverDropTarget({
                        zone: DROP_ZONE_DAY_IDEAS,
                        targetId: day.id,
                        position: DROP_POSITION_ON,
                      }),
                    )
                    .on("dragleave", () =>
                      LivingOutlineMessage.DragLeftDropTarget({
                        zone: DROP_ZONE_DAY_IDEAS,
                        targetId: day.id,
                      }),
                    )
                    .on("drop", ({ data }) => {
                      const draggedId = data[DRAG_TYPE];
                      if (draggedId === undefined || draggedId === "") {
                        return undefined;
                      }
                      return LivingOutlineMessage.DroppedOnTarget({
                        id: draggedId,
                        zone: DROP_ZONE_DAY_IDEAS,
                        targetId: day.id,
                        position: DROP_POSITION_ON,
                      });
                    })
                    .children(
                      ...(!hasIdeas && ideasCollapsed
                        ? [
                            h.button
                              .attr("type", "button")
                              .class("wb-out__ideas-add")
                              .on(
                                "click",
                                LivingOutlineMessage.ClickedToggleDayIdeas({
                                  dayId: day.id,
                                }),
                              )
                              .children("+ idea"),
                          ]
                        : [
                            h.div.class("wb-out__ideas-head").children(
                              h.button
                                .attr("type", "button")
                                .class("wb-out__ideas-toggle")
                                .attr("aria-expanded", ideasCollapsed ? "false" : "true")
                                .on(
                                  "click",
                                  LivingOutlineMessage.ClickedToggleDayIdeas({
                                    dayId: day.id,
                                  }),
                                )
                                .children(
                                  h.span
                                    .class(
                                      "wb-out__ideas-chevron",
                                      ideasCollapsed && "is-collapsed",
                                    )
                                    .attr("aria-hidden", "true")
                                    .children(renderChevronIcon()),
                                  renderIdeaIcon(h, "12", "wb-out__icon--ideas"),
                                  h.span
                                    .class("wb-out__ideas-label")
                                    .children(`${DAY_IDEAS_LABEL} · ${ideaEntries.length}`),
                                ),
                            ),
                            !ideasCollapsed
                              ? h.div
                                  .class("wb-out__ideas-body")
                                  .children(
                                    ideaEntries.length > 0
                                      ? h.div
                                          .class("wb-out__rows", "wb-out__rows--ideas")
                                          .children(
                                            ideaEntries.map((entry) => renderEntryNode(entry)),
                                          )
                                      : null,
                                    !gapFilterActive
                                      ? renderCaptureRow(
                                          dayIdeasZone,
                                          DAY_IDEAS_CAPTURE_PLACEHOLDER,
                                          "wb-out__capture-wrap--idea",
                                        )
                                      : null,
                                  )
                              : null,
                          ]),
                    ),
            )
          : null,
      );
  };

  const inboxEntriesList = rootInboxEntries(trip);
  const looseDropActive =
    model.dropHover !== null &&
    ((model.dropHover.zone === DROP_ZONE_LOOSE &&
      model.dropHover.targetId === LOOSE_DROP_TARGET_ID) ||
      (model.dropHover.zone === DROP_ZONE_ROW &&
        inboxEntriesList.some((entry) => entry.id === model.dropHover?.targetId)));
  const showFullInbox =
    !gapFilterActive &&
    scope.kind === "all" &&
    (trip.days.length === 0 || inboxEntriesList.length > 0 || model.inboxExpanded);

  const defaultInboxExpanded =
    trip.days.length === 0 || inboxEntriesList.length <= LOOSE_COLLAPSE_THRESHOLD;
  const inboxIsExpanded = model.inboxToggled ?? defaultInboxExpanded;

  const renderInboxSection = () => {
    if (scope.kind !== "all") {
      return null;
    }
    if (!showFullInbox) {
      return null;
    }
    return h.section
      .key("inbox")
      .class(
        "wb-out__section",
        "wb-out__section--inbox",
        !inboxIsExpanded && "is-collapsed",
        looseDropActive && "is-drop-target",
      )
      .attr("data-drop-loose", LOOSE_DROP_TARGET_ID)
      .attr("aria-label", "Loose thoughts")
      .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
      .on("dragenter", () =>
        LivingOutlineMessage.DraggedOverDropTarget({
          zone: DROP_ZONE_LOOSE,
          targetId: LOOSE_DROP_TARGET_ID,
          position: DROP_POSITION_ON,
        }),
      )
      .on("dragleave", () =>
        LivingOutlineMessage.DragLeftDropTarget({
          zone: DROP_ZONE_LOOSE,
          targetId: LOOSE_DROP_TARGET_ID,
        }),
      )
      .on("drop", ({ data }) => {
        const draggedId = data[DRAG_TYPE];
        if (draggedId === undefined || draggedId === "") {
          return undefined;
        }
        return LivingOutlineMessage.DroppedOnTarget({
          id: draggedId,
          zone: DROP_ZONE_LOOSE,
          targetId: LOOSE_DROP_TARGET_ID,
          position: DROP_POSITION_ON,
        });
      })
      .children(
        h.header.class("wb-out__section-head", "wb-out__section-head--inbox").children(
          trip.days.length > 0 && inboxEntriesList.length > 0
            ? h.button
                .attr("type", "button")
                .class("wb-out__chevron", !inboxIsExpanded && "is-collapsed")
                .attr("aria-expanded", inboxIsExpanded ? "true" : "false")
                .attr(
                  "aria-label",
                  inboxIsExpanded ? "Collapse Loose thoughts" : "Expand Loose thoughts",
                )
                .on("click", LivingOutlineMessage.ClickedToggleInbox())
                .children(renderChevronIcon())
            : null,
          renderInboxIcon(h, "14", "wb-out__icon--header"),
          h.div.class("wb-out__section-head-main").children(
            trip.days.length > 0 && inboxEntriesList.length > 0
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__section-label-btn")
                  .attr("aria-expanded", inboxIsExpanded ? "true" : "false")
                  .on("click", LivingOutlineMessage.ClickedToggleInbox())
                  .children("Loose thoughts")
              : h.span.class("wb-out__section-label").children("Loose thoughts"),
            inboxEntriesList.length > 0
              ? h.span
                  .class("wb-out__marginalia")
                  .children(
                    inboxEntriesList.length === 1 ? "1 item" : `${inboxEntriesList.length} items`,
                  )
              : null,
          ),
          trip.days.length > 0 && inboxEntriesList.length > 0
            ? h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn", "wb-out__inbox-toggle-btn")
                .on("click", LivingOutlineMessage.ClickedToggleInbox())
                .children(inboxIsExpanded ? "Hide" : "Show")
            : null,
        ),
        inboxIsExpanded
          ? h.div.class("wb-out__rows").children(
              inboxEntriesList.map((entry) => renderEntryNode(entry)),
              renderCaptureRow(INBOX_ZONE, "Jot a thought, @place, or paste a Maps link…"),
            )
          : null,
      );
  };

  return {
    showFullInbox,
    renderDaySection,
    renderInboxSection,
    renderTripWideProposals,
  };
}
