import { Effect, Stream } from "effect";
import { Mount } from "effect/ui";
import { buildLiveHighlightRuns, buildLivingLineDisplay } from "../livingLine.ts";
import { activeOptionOf } from "../model.ts";
import { tokenizeMentions } from "../mentions.ts";
import { getEntryClosedDayWarning } from "../realityCheck.ts";
import { normalizeSoftTime, parseMapUrl } from "../recognize.ts";
import { closedDayBadgeLabel } from "../uiShared.ts";
import { summarizeVotes } from "../bundleCViews.ts";
import type { SmartToken } from "../smartTime.ts";
import { computeLegTiming } from "../timezones.ts";
import {
  buildFlightSearchLinks,
  buildHotelSearchLinks,
  deriveFlightSearchContext,
  deriveStaySearchContext,
} from "../travelLinks.ts";
import type { Entry, Id } from "../types.ts";
import {
  dayLabelFor,
  entryCostPillLabel,
  entryCostPillStatus,
  entryKindLabel,
  formatDuration,
  inlineSmartLoadedLabel,
  legTimingLabel,
  matchingInlineCostForEntry,
  stayDatesPillLabel,
  suggestionChipLabel,
  suggestionChipValue,
  transitModeLabel,
} from "./display.ts";
import { entryClashesFor } from "./gaps.ts";
import {
  childrenOf,
  descendantEntriesOf,
  filteredSuggestionsForEntry,
  findDay,
  isBucketDay,
} from "./helpers.ts";
import { costDeltaForOption, mapUrlChipLabel, reorderableSiblingsOf } from "./actions.ts";
import type { CaptureRenderers } from "./capture.ts";
import {
  renderAlertIcon,
  renderEntryIcon,
  renderExternalLinkIcon,
  renderLockIcon,
  renderSplitIcon,
} from "./icons.ts";
import {
  ACTIONS_ID_PREFIX,
  ACTION_CANCEL_LABEL,
  ACTION_DELETE_LABEL,
  ACTION_EDIT_DETAILS_LABEL,
  ACTION_MAKE_IDEA_LABEL,
  ACTION_MARK_BOOKED_LABEL,
  ACTION_MOVE_TO_LABEL,
  ACTION_SCHEDULE_LABEL,
  ACTION_UNMARK_BOOKED_LABEL,
  AFTER_ZONE_PREFIX,
  CloseActionsOnOutsideClick,
  DEFAULT_OPTION_TITLE,
  DRAG_TYPE,
  DROP_EFFECT_MOVE,
  DROP_POSITION_AFTER,
  DROP_POSITION_BEFORE,
  DROP_POSITION_ON,
  DROP_ZONE_GROUP,
  DROP_ZONE_ROW,
  ENTRY_SOURCE_PREFIX,
  EntryRowRef,
  EntryTitleInputRef,
  FACT_SEPARATOR,
  GROUP_KIND,
  INLINE_TIME_LOADED_PREFIX,
  INLINE_TIME_LOADED_SUFFIX,
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_TAB,
  LivingOutlineMessage,
  MORE_ACTIONS_GLYPH,
  MORE_ACTIONS_LABEL,
  MOVE_DOWN,
  MOVE_UP,
  NO_DAY_VALUE,
  OPTION_ZONE_PREFIX,
  SyncLiveBackdropScroll,
  type LivingOutlineMessageValue,
  type OutlineNode,
  type OutlineViewState,
} from "./types.ts";

// Fallback auto-sizer for inline note textareas in browsers without CSS field-sizing: content.
const AutoResizeNoteTextarea = Mount.makeStream(
  "LivingOutline.AutoResizeNoteTextarea",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        if (!(node instanceof HTMLTextAreaElement)) {
          return;
        }
        const abort = new AbortController();
        const resize = () => {
          node.style.height = "auto";
          node.style.height = `${node.scrollHeight}px`;
        };
        node.addEventListener("input", resize, { passive: true, signal: abort.signal });
        resize();
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()));
      }),
    ),
);

export function createRowRenderers(state: OutlineViewState, capture: CaptureRenderers) {
  const {
    h,
    model,
    trip,
    selectedId,
    gapFilterActive,
    dayLabels,
    normalDays,
    entryMatchesGapFilter,
    startedEditAtPointer,
    dayChoiceOptions,
    dropPositionAt,
  } = state;
  const {
    renderAtMenu,
    renderCaptureRow,
    renderTimePopover,
    renderCostPopover,
    renderStayPopover,
    renderTransitPopover,
  } = capture;

  const renderChevronIcon = () =>
    h.svg
      .attrs({
        width: "14",
        height: "14",
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
      })
      .class("wb-out__chevron-svg")
      .children(
        h.path.attrs({
          d: "M4 6l4 4 4-4",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );

  const renderInlineMention = (name: string, entryId: Id, isSynthetic = false) =>
    h.button
      .attr("type", "button")
      .class("wb-out__mention", isSynthetic && "wb-out__mention--synthetic")
      .attr("title", `Show ${name} on map`)
      .attr("aria-label", `Show ${name} on map`)
      .on("click", LivingOutlineMessage.ClickedSelectEntry({ id: entryId }))
      .children(`@${name}`);

  // Calm inline smart time/duration/date token: keeps the written line intact and opens time/transit editing.
  const renderInlineSmartToken = (entry: Entry, token: SmartToken, text: string) => {
    const isLeg = entry.kind === "leg";
    const loadedTitle = `${INLINE_TIME_LOADED_PREFIX}${inlineSmartLoadedLabel(token)}${INLINE_TIME_LOADED_SUFFIX}`;
    return h.button
      .attr("type", "button")
      .class("wb-out__inline-time")
      .attr("data-popover-toggle", `${isLeg ? "transit" : "time"}:${entry.id}`)
      .attr("title", loadedTitle)
      .attr("aria-label", loadedTitle)
      .on("mousedown", () => undefined, { preventDefault: "always" })
      .on(
        "click",
        isLeg
          ? LivingOutlineMessage.OpenedTransitPopover({ entryId: entry.id })
          : LivingOutlineMessage.OpenedTimePopover({ entryId: entry.id }),
      )
      .children(text);
  };

  const renderEntryRow = (
    entry: Entry,
    options?: {
      inGroup?: Entry;
      isActiveOption?: boolean;
      delta?: {
        label: string;
        isCheaper: boolean;
        isPricier: boolean;
      } | null;
    },
  ): OutlineNode => {
    const isSelected = selectedId === entry.id;
    const isEditing = model.editingEntry?.id === entry.id;
    const isConfirmingDelete = model.confirmDeleteEntryId === entry.id;
    const isInactive = options?.inGroup !== undefined && options.isActiveOption === false;
    const entryDay = entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
    const isNormalDayRoot =
      entryDay !== undefined && !isBucketDay(entryDay) && entry.parentId === undefined;
    const isLooseRoot = entry.dayId === undefined && entry.parentId === undefined;
    const isDayIdea = isNormalDayRoot && entry.isIdea === true;
    const isScheduledDayRoot = isNormalDayRoot && entry.isIdea !== true;
    const dropHover = model.dropHover;
    const isDropBefore =
      dropHover !== null &&
      dropHover.zone === DROP_ZONE_ROW &&
      dropHover.targetId === entry.id &&
      dropHover.position === DROP_POSITION_BEFORE;
    const isDropAfter =
      dropHover !== null &&
      dropHover.zone === DROP_ZONE_ROW &&
      dropHover.targetId === entry.id &&
      dropHover.position === DROP_POSITION_AFTER;
    const source = `${ENTRY_SOURCE_PREFIX}${entry.id}`;
    const editingTitle = isEditing ? model.editingEntry!.title : entry.title;
    const editingNote = isEditing ? model.editingEntry!.note : (entry.note ?? "");
    const lineDisplay = buildLivingLineDisplay(entry, trip.places, undefined, {
      matchEntryFields: true,
    });
    const mapParsed = isEditing ? parseMapUrl(editingTitle) : null;
    const rowSuggestions = isEditing ? filteredSuggestionsForEntry(trip, entry, editingTitle) : [];
    const legHasTimingInput =
      entry.kind === "leg" &&
      (entry.time !== undefined ||
        entry.endTime !== undefined ||
        entry.zone !== undefined ||
        entry.endZone !== undefined ||
        entry.endDate !== undefined);
    const legTiming = legHasTimingInput
      ? computeLegTiming({
          date: entry.date,
          time: entry.time,
          zone: entry.zone,
          endDate: entry.endDate,
          endTime: entry.endTime,
          endZone: entry.endZone,
        })
      : null;
    const legTimingText =
      legTiming !== null && (!legTiming.invalidOrder || entry.zone || entry.endZone)
        ? legTimingLabel(entry, legTiming)
        : "";
    const durationFact =
      entry.durationMin !== undefined &&
      entry.durationMin > 0 &&
      (entry.time === undefined || legTimingText === "")
        ? `~${formatDuration(entry.durationMin)}`
        : "";
    const timeFactParts: string[] = [];
    if (!lineDisplay.hasInlineTime && entry.time !== undefined && entry.time !== "") {
      timeFactParts.push(entry.time);
    }
    if (!lineDisplay.hasInlineDuration && durationFact !== "") {
      timeFactParts.push(durationFact);
    }
    const timeLabel = timeFactParts.join(FACT_SEPARATOR);
    const softTimeLabel =
      timeLabel === "" &&
      entry.time === undefined &&
      entry.softTime !== undefined &&
      entry.softTime !== ""
        ? normalizeSoftTime(entry.softTime)
        : "";
    const actionsOpen = model.openActionsEntryId === entry.id;
    const entryClashes = entry.isIdea === true ? entryClashesFor(trip, entry) : [];
    const closedDayWarning = getEntryClosedDayWarning(trip, entry);
    const closedDayLabel = closedDayWarning !== null ? closedDayBadgeLabel(closedDayWarning) : "";
    const siblings = reorderableSiblingsOf(trip, entry);
    const siblingIndex = siblings.findIndex((item) => item.id === entry.id);
    const canMoveUp = siblingIndex > 0;
    const canMoveDown = siblingIndex >= 0 && siblingIndex < siblings.length - 1;
    const isStay = entry.kind === "stay";
    const isLeg = entry.kind === "leg";
    const inlineCost = matchingInlineCostForEntry(trip, entry);
    const stayDatesText = isStay ? stayDatesPillLabel(entry) : "";
    const stayHasDates =
      isStay && ((entry.date?.trim() ?? "") !== "" || (entry.endDate?.trim() ?? "") !== "");
    const legModeText = isLeg
      ? entry.number !== undefined && entry.number.trim() !== ""
        ? `${transitModeLabel(entry.mode)}${FACT_SEPARATOR}${entry.number.trim()}`
        : transitModeLabel(entry.mode)
      : "";
    const hasFacts =
      options?.inGroup !== undefined ||
      isStay ||
      isLeg ||
      timeLabel !== "" ||
      legTimingText !== "" ||
      softTimeLabel !== "" ||
      (entry.costMinor !== undefined && inlineCost === null) ||
      (options?.delta !== undefined && options.delta !== null) ||
      entry.booked === true ||
      closedDayWarning !== null ||
      entryClashes.length > 0;
    const children = childrenOf(trip, entry.id).filter(entryMatchesGapFilter);

    const dragHandle = h.span
      .class("wb-out__grip")
      .attr("aria-hidden", "true")
      .attr("title", "Drag to reorder or move")
      .attr("data-drag-entry-id", entry.id)
      .attr("data-drag-label", entry.title)
      .children("⋮⋮");

    const bulletControl =
      options?.inGroup !== undefined
        ? h.button
            .attr("type", "button")
            .class("wb-out__radio", options.isActiveOption && "is-active")
            .attr("role", "radio")
            .attr("aria-checked", options.isActiveOption ? "true" : "false")
            .attr(
              "aria-label",
              options.isActiveOption
                ? `Selected option: ${entry.title}`
                : `Choose option: ${entry.title}`,
            )
            .on(
              "click",
              LivingOutlineMessage.ClickedSelectOption({
                groupId: options.inGroup.id,
                optionId: entry.id,
              }),
            )
            .children(h.span.class("wb-out__radio-ring").attr("aria-hidden", "true"))
        : h.button
            .attr("type", "button")
            .class("wb-out__bullet")
            .attr("title", entryKindLabel(entry.kind))
            .attr("aria-label", `${entryKindLabel(entry.kind)}: ${entry.title}`)
            .on("click", LivingOutlineMessage.ClickedSelectEntry({ id: entry.id }))
            .children(
              h.span
                .class("wb-out__emoji")
                .attr("aria-hidden", "true")
                .children(renderEntryIcon(h, entry, "14")),
            );

    const moveSelect = h.select
      .class("wb-out__move-select")
      .attr("aria-label", ACTION_MOVE_TO_LABEL)
      .attr("title", ACTION_MOVE_TO_LABEL)
      .value(entry.dayId ?? NO_DAY_VALUE)
      .on("change", ({ value }) =>
        LivingOutlineMessage.ChangedMoveEntry({ id: entry.id, dayId: value }),
      )
      .children(
        h.option.attr("value", NO_DAY_VALUE).children("Loose thoughts"),
        trip.days.map((day) =>
          h.option
            .key(day.id)
            .attr("value", day.id)
            .children(dayLabelFor(dayLabels, day).chipLabel),
        ),
      );

    const actionStrip: OutlineNode | null = actionsOpen
      ? h.div
          .class("wb-out__actions")
          .attr("id", `${ACTIONS_ID_PREFIX}${entry.id}`)
          .attr("role", "group")
          .attr("aria-label", `Actions for ${entry.title}`)
          .onMount(CloseActionsOnOutsideClick())
          .children(
            h.label
              .class("wb-out__action-field")
              .children(
                h.span.class("wb-out__action-label").children(ACTION_MOVE_TO_LABEL),
                moveSelect,
              ),
            isLooseRoot && normalDays.length > 0
              ? h.select
                  .class("wb-out__move-select", "wb-out__lifecycle-select")
                  .attr("aria-label", "Schedule or make idea")
                  .attr("title", "Schedule into a day")
                  .value(NO_DAY_VALUE)
                  .on("change", ({ value }) =>
                    value === NO_DAY_VALUE
                      ? undefined
                      : LivingOutlineMessage.ScheduledEntry({
                          id: entry.id,
                          dayId: value,
                        }),
                  )
                  .children(
                    h.option.attr("value", NO_DAY_VALUE).children("Schedule…"),
                    ...dayChoiceOptions(),
                  )
              : null,
            isDayIdea
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .attr("title", "Schedule this idea")
                  .on(
                    "click",
                    LivingOutlineMessage.ScheduledEntry({
                      id: entry.id,
                      dayId: entry.dayId ?? NO_DAY_VALUE,
                    }),
                  )
                  .children(ACTION_SCHEDULE_LABEL)
              : null,
            isScheduledDayRoot
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .attr("title", "Make this a day idea")
                  .on("click", LivingOutlineMessage.MadeEntryIdea({ id: entry.id }))
                  .children(ACTION_MAKE_IDEA_LABEL)
              : null,
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .attr("aria-pressed", entry.booked === true ? "true" : "false")
              .on("click", LivingOutlineMessage.ClickedToggleBooked({ id: entry.id }))
              .children(
                entry.booked === true ? ACTION_UNMARK_BOOKED_LABEL : ACTION_MARK_BOOKED_LABEL,
              ),
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on("click", LivingOutlineMessage.ClickedInspect({ entry }))
              .children(ACTION_EDIT_DETAILS_LABEL),
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .attr("title", "Move up (Alt+Up)")
              .attr("aria-label", "Move item up")
              .disabled(!canMoveUp)
              .on(
                "click",
                LivingOutlineMessage.ClickedReorderEntry({
                  id: entry.id,
                  direction: MOVE_UP,
                }),
              )
              .children("↑"),
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .attr("title", "Move down (Alt+Down)")
              .attr("aria-label", "Move item down")
              .disabled(!canMoveDown)
              .on(
                "click",
                LivingOutlineMessage.ClickedReorderEntry({
                  id: entry.id,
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
                    .on("click", LivingOutlineMessage.CanceledDeleteEntry())
                    .children(ACTION_CANCEL_LABEL),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__btn-danger")
                    .on(
                      "click",
                      LivingOutlineMessage.ConfirmedDeleteEntry({
                        id: entry.id,
                      }),
                    )
                    .children(ACTION_DELETE_LABEL),
                )
              : h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn", "wb-out__ghost-btn--danger")
                  .attr("aria-label", `Delete ${entry.title}`)
                  .on(
                    "click",
                    LivingOutlineMessage.RequestedDeleteEntry({
                      id: entry.id,
                    }),
                  )
                  .children(ACTION_DELETE_LABEL),
          )
      : null;

    const moreActionsButton = h.button
      .attr("type", "button")
      .class("wb-out__more-btn", actionsOpen && "is-open")
      .attr("aria-label", MORE_ACTIONS_LABEL)
      .attr("title", MORE_ACTIONS_LABEL)
      .attr("aria-expanded", actionsOpen ? "true" : "false")
      .attr("aria-controls", `${ACTIONS_ID_PREFIX}${entry.id}`)
      .on("click", LivingOutlineMessage.ClickedToggleEntryActions({ id: entry.id }))
      .children(MORE_ACTIONS_GLYPH);

    const titleEditingInput = h.input
      .attr("type", "text")
      .class("wb-out__title-input")
      .ref(EntryTitleInputRef.at(entry.id))
      .attr("aria-label", "Entry title")
      .attr("autocomplete", "off")
      .attr("spellcheck", "false")
      .value(editingTitle)
      .on("input", ({ value, selectionStart }) =>
        LivingOutlineMessage.UpdatedEntryTitle({
          id: entry.id,
          title: value,
          cursor: selectionStart ?? value.length,
        }),
      )
      .on(
        "keydown",
        ({ key, composing, ctrl, meta, alt, shift }) => {
          if (composing || ctrl || meta) {
            return undefined;
          }
          const atOpen = model.at !== null && model.at.source === source;
          if (
            key === KEY_ENTER ||
            key === KEY_ESCAPE ||
            key === KEY_TAB ||
            (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)) ||
            (atOpen && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN))
          ) {
            return LivingOutlineMessage.PressedEntryTitleKey({
              id: entry.id,
              key,
              shift,
              alt,
            });
          }
          return undefined;
        },
        { preventDefault: true },
      );

    const titleEditingField: OutlineNode = h.div
      .class("wb-out__live-field")
      .onMount(SyncLiveBackdropScroll())
      .children(
        h.span
          .class("wb-out__live-backdrop", "wb-out__live-backdrop--title")
          .attr("aria-hidden", "true")
          .children(
            buildLiveHighlightRuns(editingTitle, trip.places).map((run, idx) => {
              if (run.kind === "mention") {
                return h.mark
                  .key(`elm:${idx}`)
                  .class("wb-out__live-mention")
                  .children(`@${run.label}`);
              }
              if (run.kind === "smart") {
                return h.mark.key(`els:${idx}`).class("wb-out__live-smart").children(run.text);
              }
              if (run.kind === "cost") {
                return h.mark.key(`elc:${idx}`).class("wb-out__live-cost").children(run.text);
              }
              return h.span.key(`elt:${idx}`).children(run.text);
            }),
          ),
        titleEditingInput,
      );

    const titleLine = isEditing
      ? h.div.class("wb-out__line", "wb-out__title-line").children(titleEditingField)
      : h.div
          .class("wb-out__line", "wb-out__title-line")
          .attr("title", "Click to rename")
          .on("click", ({ x, y }) => startedEditAtPointer(entry.id, x, y))
          .children(
            h.span.class("wb-out__title-text").children(
              lineDisplay.runs.flatMap((run, idx) => {
                if (run.kind === "mention") {
                  const name = run.label.startsWith("@") ? run.label.slice(1) : run.label;
                  return [renderInlineMention(name, entry.id).key(`m:${idx}`)];
                }
                if (run.kind === "smart") {
                  return [renderInlineSmartToken(entry, run.token, run.text).key(`s:${idx}`)];
                }
                if (inlineCost !== null && run.text.includes(inlineCost.raw)) {
                  const pos = run.text.indexOf(inlineCost.raw);
                  const before = run.text.slice(0, pos);
                  const after = run.text.slice(pos + inlineCost.raw.length);
                  const costLabel = entryCostPillLabel(trip, entry);
                  return [
                    before !== ""
                      ? h.button
                          .key(`t:${idx}:b`)
                          .attr("type", "button")
                          .class("wb-out__title-btn")
                          .attr("title", "Click to rename")
                          .on("mousedown", () => undefined, {
                            preventDefault: "always",
                          })
                          .on("click", ({ x, y }) => startedEditAtPointer(entry.id, x, y))
                          .children(before)
                      : null,
                    h.button
                      .key(`c:${idx}`)
                      .attr("type", "button")
                      .class("wb-out__inline-cost")
                      .attr("data-popover-toggle", `cost:${entry.id}`)
                      .attr("title", `Cost ${costLabel} — click to edit`)
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on("click", LivingOutlineMessage.OpenedCostPopover({ entryId: entry.id }))
                      .children(inlineCost.raw),
                    after !== ""
                      ? h.button
                          .key(`t:${idx}:a`)
                          .attr("type", "button")
                          .class("wb-out__title-btn")
                          .attr("title", "Click to rename")
                          .on("mousedown", () => undefined, {
                            preventDefault: "always",
                          })
                          .on("click", ({ x, y }) => startedEditAtPointer(entry.id, x, y))
                          .children(after)
                      : null,
                  ];
                }
                return [
                  h.button
                    .key(`t:${idx}`)
                    .attr("type", "button")
                    .class("wb-out__title-btn")
                    .attr("title", "Click to rename")
                    .on("mousedown", () => undefined, {
                      preventDefault: "always",
                    })
                    .on("click", ({ x, y }) => startedEditAtPointer(entry.id, x, y))
                    .children(run.text),
                ];
              }),
              lineDisplay.syntheticPlace !== null
                ? renderInlineMention(lineDisplay.syntheticPlace.name, entry.id, true)
                : null,
            ),
          );

    const inGroup = options?.inGroup;
    const isActiveOption = options?.isActiveOption === true;
    const hasOpenPopoverOnEntry =
      (model.popover._tag === "Time" ||
        model.popover._tag === "Cost" ||
        model.popover._tag === "Stay" ||
        model.popover._tag === "Transit") &&
      model.popover.data.entryId === entry.id;
    const optionCardWide =
      inGroup !== undefined &&
      (isEditing || children.length > 0 || actionsOpen || hasOpenPopoverOnEntry);

    const optionCardTop: OutlineNode | null =
      inGroup !== undefined
        ? h.div.class("wb-out__opt-top").children(
            h.button
              .attr("type", "button")
              .class("wb-out__opt-status", isActiveOption && "is-active")
              .attr("role", "radio")
              .attr("aria-checked", isActiveOption ? "true" : "false")
              .attr(
                "aria-label",
                isActiveOption ? `Active option: ${entry.title}` : `Switch to ${entry.title}`,
              )
              .on(
                "click",
                LivingOutlineMessage.ClickedSelectOption({
                  groupId: inGroup.id,
                  optionId: entry.id,
                }),
              )
              .children(
                h.span.class("wb-out__opt-dot").attr("aria-hidden", "true"),
                isActiveOption ? "Active" : "Backup",
              ),
            entry.costMinor !== undefined
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__opt-price")
                  .attr("data-popover-toggle", `cost:${entry.id}`)
                  .on("mousedown", () => undefined, { preventDefault: "always" })
                  .on("click", LivingOutlineMessage.OpenedCostPopover({ entryId: entry.id }))
                  .children(entryCostPillLabel(trip, entry))
              : options?.delta !== undefined && options.delta !== null
                ? h.span
                    .class(
                      "wb-out__opt-price",
                      options.delta.isCheaper && "is-cheaper",
                      options.delta.isPricier && "is-pricier",
                    )
                    .children(options.delta.label)
                : null,
          )
        : null;

    const row: OutlineNode = h.div
      .key(`row:${entry.id}`)
      .attr("data-drop-row", entry.id)
      .class(
        "wb-out__row",
        inGroup !== undefined && "wb-out__option-row",
        inGroup !== undefined && isActiveOption && "is-active-option",
        optionCardWide && "is-wide",
        isSelected && "is-selected",
        isEditing && "is-editing",
        isInactive && "is-inactive",
        entry.done === true && "is-done",
        isDropBefore && "is-drop-before",
        isDropAfter && "is-drop-after",
      )
      .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
      .on(
        "keydown",
        ({ key, alt, shift, editable }) => {
          if (editable || !alt) {
            return undefined;
          }
          if (key !== KEY_ARROW_UP && key !== KEY_ARROW_DOWN) {
            return undefined;
          }
          return LivingOutlineMessage.PressedEntryTitleKey({
            id: entry.id,
            key,
            shift,
            alt,
          });
        },
        { preventDefault: true },
      )
      .on("pointerenter", ({ pointerType }) =>
        pointerType === "touch"
          ? undefined
          : LivingOutlineMessage.HoveredEntry({ entryId: entry.id }),
      )
      .on("pointerleave", ({ pointerType }) =>
        pointerType === "touch" ? undefined : LivingOutlineMessage.HoveredEntry({ entryId: "" }),
      )
      .on("dragenter", () =>
        LivingOutlineMessage.DraggedOverDropTarget({
          zone: DROP_ZONE_ROW,
          targetId: entry.id,
          position: DROP_POSITION_BEFORE,
        }),
      )
      .on("dragover", ({ y, height }) =>
        LivingOutlineMessage.DraggedOverDropTarget({
          zone: DROP_ZONE_ROW,
          targetId: entry.id,
          position: dropPositionAt(y, height),
        }),
      )
      .on("dragleave", () =>
        LivingOutlineMessage.DragLeftDropTarget({
          zone: DROP_ZONE_ROW,
          targetId: entry.id,
        }),
      )
      .on("drop", ({ data, y, height }) => {
        const draggedId = data[DRAG_TYPE];
        if (draggedId === undefined || draggedId === "") {
          return undefined;
        }
        return LivingOutlineMessage.DroppedOnTarget({
          id: draggedId,
          zone: DROP_ZONE_ROW,
          targetId: entry.id,
          position: dropPositionAt(y, height),
        });
      })
      .children(
        optionCardTop,
        dragHandle,
        inGroup === undefined ? bulletControl : null,
        h.div.class("wb-out__main").children(
          isEditing
            ? h.div
                .key(`edit-group:${entry.id}`)
                .class("wb-out__edit-group")
                .on("focusout", ({ within }) =>
                  within ? undefined : LivingOutlineMessage.LeftEntryRow({ id: entry.id }),
                )
                .children(
                  titleLine,
                  h.textarea
                    .attr("rows", "1")
                    .class("wb-out__note-input")
                    .attr("placeholder", "Add a note…")
                    .attr("aria-label", "Entry note")
                    .value(editingNote)
                    .onMount(AutoResizeNoteTextarea())
                    .on("input", ({ value }) =>
                      LivingOutlineMessage.UpdatedEntryNote({
                        id: entry.id,
                        note: value,
                      }),
                    )
                    .on(
                      "keydown",
                      ({ key, composing, ctrl, meta, alt, shift }) => {
                        if (composing || ctrl || meta) {
                          return undefined;
                        }
                        if (key === KEY_ENTER && !shift) {
                          return LivingOutlineMessage.CommittedEntryNote({
                            id: entry.id,
                          });
                        }
                        if (key === KEY_ESCAPE) {
                          return LivingOutlineMessage.CanceledEditEntry();
                        }
                        if (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)) {
                          return LivingOutlineMessage.PressedEntryTitleKey({
                            id: entry.id,
                            key,
                            shift,
                            alt,
                          });
                        }
                        return undefined;
                      },
                      { preventDefault: true },
                    ),
                  renderAtMenu(source, true),
                )
            : titleLine,
          !isEditing && entry.note !== undefined && entry.note.trim() !== ""
            ? h.p
                .class("wb-out__note-text")
                .children(
                  tokenizeMentions(entry.note, trip.places).map((run, idx) =>
                    run.kind === "mention"
                      ? renderInlineMention(
                          run.label.startsWith("@") ? run.label.slice(1) : run.label,
                          entry.id,
                        ).key(`nm:${idx}`)
                      : run.text,
                  ),
                )
            : null,
          hasFacts
            ? h.div.class("wb-out__facts").children(
                isStay
                  ? h.button
                      .attr("type", "button")
                      .class(
                        "wb-out__fact",
                        "wb-out__fact--stay",
                        !stayHasDates && "is-placeholder",
                      )
                      .attr("data-popover-toggle", `stay:${entry.id}`)
                      .attr("title", "Edit stay check-in / check-out dates")
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on("click", LivingOutlineMessage.OpenedStayPopover({ entryId: entry.id }))
                      .children(stayDatesText)
                  : null,
                isLeg
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__fact", "wb-out__fact--mode")
                      .attr("data-popover-toggle", `transit:${entry.id}`)
                      .attr("title", "Edit transport mode, times, and number")
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on("click", LivingOutlineMessage.OpenedTransitPopover({ entryId: entry.id }))
                      .children(renderEntryIcon(h, entry, "12", "wb-out__icon--mode"), legModeText)
                  : null,
                timeLabel !== ""
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__fact", "wb-out__fact--time")
                      .attr("data-popover-toggle", `${isLeg ? "transit" : "time"}:${entry.id}`)
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on(
                        "click",
                        isLeg
                          ? LivingOutlineMessage.OpenedTransitPopover({ entryId: entry.id })
                          : LivingOutlineMessage.OpenedTimePopover({ entryId: entry.id }),
                      )
                      .children(timeLabel)
                  : softTimeLabel !== ""
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__fact", "wb-out__fact--time")
                        .attr("data-popover-toggle", `${isLeg ? "transit" : "time"}:${entry.id}`)
                        .on("mousedown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on(
                          "click",
                          isLeg
                            ? LivingOutlineMessage.OpenedTransitPopover({ entryId: entry.id })
                            : LivingOutlineMessage.OpenedTimePopover({ entryId: entry.id }),
                        )
                        .children(softTimeLabel)
                    : null,
                legTimingText !== ""
                  ? h.button
                      .attr("type", "button")
                      .class(
                        "wb-out__fact",
                        "wb-out__fact--timing",
                        legTiming?.invalidOrder === true && "is-warn",
                      )
                      .attr("data-popover-toggle", `transit:${entry.id}`)
                      .attr("title", "Edit transit times")
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on("click", LivingOutlineMessage.OpenedTransitPopover({ entryId: entry.id }))
                      .children(legTimingText)
                  : null,
                entry.costMinor !== undefined && inlineCost === null && inGroup === undefined
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__fact", "wb-out__fact--cost")
                      .attr("data-popover-toggle", `cost:${entry.id}`)
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on(
                        "click",
                        LivingOutlineMessage.OpenedCostPopover({
                          entryId: entry.id,
                        }),
                      )
                      .children(
                        entryCostPillStatus(trip, entry) === "missing"
                          ? renderAlertIcon(h, "11", "wb-out__icon--warn")
                          : null,
                        entryCostPillLabel(trip, entry),
                        entryCostPillStatus(trip, entry) === "fixed"
                          ? renderLockIcon(h, "10", "wb-out__icon--lock")
                          : null,
                      )
                  : null,
                options?.delta !== undefined && options.delta !== null
                  ? h.span
                      .class(
                        "wb-out__fact",
                        "wb-out__fact--delta",
                        options.delta.isCheaper && "is-cheaper",
                        options.delta.isPricier && "is-pricier",
                      )
                      .children(options.delta.label)
                  : null,
                entry.booked === true
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__fact", "wb-out__fact--booked")
                      .attr("aria-pressed", "true")
                      .on(
                        "click",
                        LivingOutlineMessage.ClickedToggleBooked({
                          id: entry.id,
                        }),
                      )
                      .children("Booked")
                  : null,
                closedDayWarning !== null
                  ? h.span
                      .class("wb-out__closed-badge")
                      .attr("role", "note")
                      .attr("title", closedDayWarning)
                      .children(renderAlertIcon(h, "11", "wb-out__icon--warn"), closedDayLabel)
                  : null,
                entryClashes.map((clash, idx) =>
                  h.span
                    .key(`clash:${entry.id}:${idx}`)
                    .class("wb-out__clash-badge")
                    .attr("title", clash.hint !== "" ? clash.hint : clash.label)
                    .children(clash.label),
                ),
                options?.inGroup !== undefined
                  ? (() => {
                      const summary = summarizeVotes(entry.votes);
                      const hasVotes = summary.upCount > 0 || summary.vetoCount > 0;
                      return h.span
                        .class("wb-bc-votes wb-bc-vote-bar", hasVotes ? "has-votes" : "is-unvoted")
                        .children(
                          h.button
                            .attr("type", "button")
                            .class("wb-bc-vote-btn is-up", summary.upCount > 0 && "is-active")
                            .attr("title", summary.upTooltip)
                            .attr("aria-label", summary.upTooltip)
                            .on(
                              "click",
                              LivingOutlineMessage.ClickedVoteOption({
                                entryId: entry.id,
                                vote: "up",
                              }),
                            )
                            .children(summary.upCount > 0 ? `+1 ${summary.upCount}` : "+1"),
                          h.button
                            .attr("type", "button")
                            .class("wb-bc-vote-btn is-veto", summary.vetoCount > 0 && "is-active")
                            .attr("title", summary.vetoTooltip)
                            .attr("aria-label", summary.vetoTooltip)
                            .on(
                              "click",
                              LivingOutlineMessage.ClickedVoteOption({
                                entryId: entry.id,
                                vote: "veto",
                              }),
                            )
                            .children(summary.vetoCount > 0 ? `✕ ${summary.vetoCount}` : "✕"),
                        );
                    })()
                  : null,
              )
            : null,
          mapParsed !== null || rowSuggestions.length > 0
            ? h.div.class("wb-out__chips", "wb-out__chips--row").children(
                mapParsed !== null
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__chip", "wb-out__chip--place")
                      .on(
                        "click",
                        LivingOutlineMessage.AppliedMapUrlToEntry({
                          entryId: entry.id,
                        }),
                      )
                      .children(mapUrlChipLabel(mapParsed))
                  : null,
                rowSuggestions.map((suggestion) =>
                  h.button
                    .key(`esug:${entry.id}:${suggestion.kind}`)
                    .attr("type", "button")
                    .class(
                      "wb-out__chip",
                      suggestion.kind === "booked" && "wb-out__chip--booked",
                      suggestion.kind === "hedge" && "wb-out__chip--warn",
                    )
                    .on(
                      "click",
                      LivingOutlineMessage.AppliedEntrySuggestion({
                        entryId: entry.id,
                        kind: suggestion.kind,
                        value: suggestionChipValue(suggestion),
                      }),
                    )
                    .children(suggestionChipLabel(suggestion, trip.currency)),
                ),
              )
            : null,
          renderTimePopover(entry.id),
          renderCostPopover(entry.id),
          renderStayPopover(entry.id),
          renderTransitPopover(entry.id),
        ),
        h.div.class("wb-out__row-rail").children(moreActionsButton, actionStrip),
      );

    const siblingCapture =
      !gapFilterActive && model.siblingAfterEntryId === entry.id
        ? renderCaptureRow(
            `${AFTER_ZONE_PREFIX}${entry.id}`,
            "Continue writing, @place, or paste a link…",
            "wb-out__sibling-capture",
          )
        : null;

    if (inGroup !== undefined) {
      return h.div
        .key(`tree:${entry.id}`)
        .attr("data-entry-tree-id", entry.id)
        .class("wb-out__tree", "wb-out__option-tree", optionCardWide && "is-wide")
        .ref(EntryRowRef.at(entry.id))
        .children(
          row,
          children.length > 0
            ? h.div
                .class("wb-out__children")
                .children(children.map((child) => renderEntryNode(child)))
            : null,
          siblingCapture,
        );
    }

    if (children.length === 0) {
      return h.div
        .key(`tree:${entry.id}`)
        .attr("data-entry-tree-id", entry.id)
        .class("wb-out__tree")
        .ref(EntryRowRef.at(entry.id))
        .children(row, siblingCapture);
    }
    return h.div
      .key(`tree:${entry.id}`)
      .attr("data-entry-tree-id", entry.id)
      .class("wb-out__tree")
      .ref(EntryRowRef.at(entry.id))
      .children(
        row,
        h.div.class("wb-out__children").children(children.map((child) => renderEntryNode(child))),
        siblingCapture,
      );
  };

  const renderOptionGroup = (group: Entry): OutlineNode => {
    const isSelected = selectedId === group.id;
    const isEditing = model.editingEntry?.id === group.id;
    const isConfirmingDelete = model.confirmDeleteEntryId === group.id;
    const isCollapsed = model.collapsedGroupIds.includes(group.id);
    const allOptions = childrenOf(trip, group.id);
    const options = allOptions.filter(entryMatchesGapFilter);
    const descendants = descendantEntriesOf(trip, group.id);
    const activeId = activeOptionOf(trip, group.id);
    const activeEntry = allOptions.find((opt) => opt.id === activeId);
    const hasStayOption = allOptions.some((opt) => opt.kind === "stay");
    const hasFlightOption = allOptions.some((opt) => opt.kind === "leg" && opt.mode === "flight");
    const groupSearchMode = hasStayOption
      ? ("stay-options" as const)
      : hasFlightOption
        ? ("flight-options" as const)
        : null;
    const groupSearchLinks =
      !isCollapsed && groupSearchMode === "stay-options"
        ? buildHotelSearchLinks(deriveStaySearchContext(trip, group.dayId ?? ""))
        : !isCollapsed && groupSearchMode === "flight-options"
          ? buildFlightSearchLinks(deriveFlightSearchContext(trip, group.dayId ?? "", activeEntry))
          : [];
    const optionZone = `${OPTION_ZONE_PREFIX}${group.id}`;
    const showOptionCapture =
      !gapFilterActive &&
      (model.openOptionGroupId === group.id ||
        options.length === 0 ||
        (model.drafts[optionZone]?.text ?? "") !== "");
    const dropHover = model.dropHover;
    const groupDropActive =
      dropHover !== null &&
      ((dropHover.zone === DROP_ZONE_GROUP && dropHover.targetId === group.id) ||
        (dropHover.zone === DROP_ZONE_ROW &&
          options.some((option) => option.id === dropHover.targetId)));
    const groupDragHandle = h.span
      .class("wb-out__grip")
      .attr("aria-hidden", "true")
      .attr("title", "Drag to reorder or move")
      .attr("data-drag-entry-id", group.id)
      .attr("data-drag-label", group.title)
      .children("⋮⋮");

    const collapseButton = h.button
      .attr("type", "button")
      .class("wb-out__chevron", "wb-out__group-collapse", isCollapsed && "is-collapsed")
      .attr("aria-expanded", isCollapsed ? "false" : "true")
      .attr(
        "aria-label",
        isCollapsed ? `Expand options for ${group.title}` : `Minimize options for ${group.title}`,
      )
      .attr("title", isCollapsed ? "Expand options" : "Minimize options")
      .on("click", LivingOutlineMessage.ClickedToggleGroup({ groupId: group.id }))
      .children(renderChevronIcon());

    const collapsedMetaParts: string[] = [];
    if (activeEntry !== undefined) {
      if (activeEntry.kind === "stay") {
        const hasStayDates =
          (activeEntry.date?.trim() ?? "") !== "" || (activeEntry.endDate?.trim() ?? "") !== "";
        if (hasStayDates) {
          collapsedMetaParts.push(stayDatesPillLabel(activeEntry));
        }
      } else if (activeEntry.kind === "leg") {
        collapsedMetaParts.push(transitModeLabel(activeEntry.mode));
        const hasTiming =
          activeEntry.time !== undefined ||
          activeEntry.endTime !== undefined ||
          activeEntry.zone !== undefined ||
          activeEntry.endZone !== undefined ||
          activeEntry.endDate !== undefined;
        if (hasTiming) {
          const timing = computeLegTiming({
            date: activeEntry.date,
            time: activeEntry.time,
            zone: activeEntry.zone,
            endDate: activeEntry.endDate,
            endTime: activeEntry.endTime,
            endZone: activeEntry.endZone,
          });
          if (timing !== null && !timing.invalidOrder && timing.formatted !== "") {
            collapsedMetaParts.push(timing.formatted);
          }
        } else if (activeEntry.durationMin !== undefined && activeEntry.durationMin > 0) {
          collapsedMetaParts.push(formatDuration(activeEntry.durationMin));
        }
      } else if (activeEntry.time !== undefined && activeEntry.time !== "") {
        collapsedMetaParts.push(activeEntry.time);
      } else if (activeEntry.durationMin !== undefined && activeEntry.durationMin > 0) {
        collapsedMetaParts.push(`~${formatDuration(activeEntry.durationMin)}`);
      }
    }
    const collapsedMeta = collapsedMetaParts.join(FACT_SEPARATOR);
    const collapsedCountLabel =
      activeEntry !== undefined
        ? allOptions.length > 1
          ? `+ ${allOptions.length - 1} more`
          : "1 option"
        : allOptions.length === 1
          ? "1 option"
          : `${allOptions.length} options`;

    const collapsedSummary = h.button
      .attr("type", "button")
      .class("wb-out__group-collapsed")
      .attr("aria-expanded", "false")
      .attr("aria-label", `Expand options for ${group.title}`)
      .on("click", LivingOutlineMessage.ClickedToggleGroup({ groupId: group.id }))
      .children(
        activeEntry !== undefined
          ? h.span.class("wb-out__group-collapsed-dot").attr("aria-hidden", "true")
          : null,
        h.span
          .class("wb-out__group-collapsed-title", activeEntry === undefined && "is-unpicked")
          .children(
            activeEntry !== undefined
              ? activeEntry.title
              : allOptions.length === 0
                ? "No options yet"
                : "No option picked yet",
          ),
        collapsedMeta !== ""
          ? h.span.class("wb-out__group-collapsed-meta").children(collapsedMeta)
          : null,
        activeEntry !== undefined && activeEntry.costMinor !== undefined
          ? h.span
              .class("wb-out__group-collapsed-cost")
              .children(entryCostPillLabel(trip, activeEntry))
          : null,
        allOptions.length > 0
          ? h.span.class("wb-out__group-collapsed-count").children(collapsedCountLabel)
          : null,
      );

    return h.div
      .key(`group:${group.id}`)
      .attr("data-entry-tree-id", group.id)
      .attr("data-drop-group", group.id)
      .ref(EntryRowRef.at(group.id))
      .class(
        "wb-out__group",
        isSelected && "is-selected",
        isCollapsed && "is-collapsed",
        groupDropActive && "is-drop-target",
      )
      .attr("role", "radiogroup")
      .attr("aria-label", group.title)
      .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
      .on(
        "keydown",
        ({ key, alt, shift, editable }) => {
          if (editable || !alt) {
            return undefined;
          }
          if (key !== KEY_ARROW_UP && key !== KEY_ARROW_DOWN) {
            return undefined;
          }
          return LivingOutlineMessage.PressedEntryTitleKey({
            id: group.id,
            key,
            shift,
            alt,
          });
        },
        { preventDefault: true },
      )
      .on("dragenter", () =>
        LivingOutlineMessage.DraggedOverDropTarget({
          zone: DROP_ZONE_GROUP,
          targetId: group.id,
          position: DROP_POSITION_ON,
        }),
      )
      .on("dragleave", () =>
        LivingOutlineMessage.DragLeftDropTarget({
          zone: DROP_ZONE_GROUP,
          targetId: group.id,
        }),
      )
      .on("drop", ({ data }) => {
        const draggedId = data[DRAG_TYPE];
        if (draggedId === undefined || draggedId === "") {
          return undefined;
        }
        return LivingOutlineMessage.DroppedOnTarget({
          id: draggedId,
          zone: DROP_ZONE_GROUP,
          targetId: group.id,
          position: DROP_POSITION_ON,
        });
      })
      .on("focusout", ({ within }) =>
        within ? undefined : LivingOutlineMessage.LeftEntryRow({ id: group.id }),
      )
      .children(
        h.div.class("wb-out__group-head").children(
          h.div.class("wb-out__group-title-wrap").children(
            groupDragHandle,
            collapseButton,
            h.div.class("wb-out__group-meta").children(
              h.span.class("wb-out__group-tag").children(renderSplitIcon(h), "OPTIONS · pick one"),
              isEditing
                ? h.input
                    .attr("type", "text")
                    .class("wb-out__group-title-input")
                    .ref(EntryTitleInputRef.at(group.id))
                    .attr("aria-label", "Option group title")
                    .value(model.editingEntry!.title)
                    .on("input", ({ value, selectionStart }) =>
                      LivingOutlineMessage.UpdatedEntryTitle({
                        id: group.id,
                        title: value,
                        cursor: selectionStart ?? value.length,
                      }),
                    )
                    .on(
                      "keydown",
                      ({ key, composing, ctrl, meta, alt, shift }) => {
                        if (composing || ctrl || meta) {
                          return undefined;
                        }
                        if (
                          key === KEY_ENTER ||
                          key === KEY_ESCAPE ||
                          (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN))
                        ) {
                          return LivingOutlineMessage.PressedEntryTitleKey({
                            id: group.id,
                            key,
                            shift,
                            alt,
                          });
                        }
                        return undefined;
                      },
                      { preventDefault: true },
                    )
                : h.button
                    .attr("type", "button")
                    .class("wb-out__group-title-btn")
                    .attr("title", "Click to rename")
                    .on("mousedown", () => undefined, {
                      preventDefault: "always",
                    })
                    .on("click", LivingOutlineMessage.StartedEditEntry({ id: group.id }))
                    .children(group.title),
            ),
          ),
          h.div.class("wb-out__group-actions").children(
            h.button
              .attr("type", "button")
              .class("wb-out__ghost-btn")
              .on(
                "click",
                LivingOutlineMessage.ClickedOpenOptionCapture({
                  groupId: group.id,
                }),
              )
              .children("+ Option"),
            h.button
              .attr("type", "button")
              .class(
                "wb-out__ghost-btn",
                "wb-out__group-action-secondary",
                h.props.scopeId === group.id && "is-active",
              )
              .on(
                "click",
                LivingOutlineMessage.ClickedScope({
                  id: h.props.scopeId === group.id ? "" : group.id,
                }),
              )
              .children(h.props.scopeId === group.id ? "Unfocus" : "Focus"),
            isConfirmingDelete
              ? h.span.class("wb-out__confirm").children(
                  descendants.length > 0
                    ? `Delete group and ${descendants.length === 1 ? "1 option" : `${descendants.length} options`}?`
                    : "Delete group?",
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .on("click", LivingOutlineMessage.CanceledDeleteEntry())
                    .children("Cancel"),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__btn-danger")
                    .on(
                      "click",
                      LivingOutlineMessage.ConfirmedDeleteEntry({
                        id: group.id,
                      }),
                    )
                    .children("Delete"),
                )
              : h.button
                  .attr("type", "button")
                  .class(
                    "wb-out__ghost-btn",
                    "wb-out__ghost-btn--danger",
                    "wb-out__group-action-secondary",
                  )
                  .attr("aria-label", `Delete option group ${group.title} and its options`)
                  .on(
                    "click",
                    LivingOutlineMessage.RequestedDeleteEntry({
                      id: group.id,
                    }),
                  )
                  .children("×"),
          ),
        ),
        isCollapsed
          ? collapsedSummary
          : h.div
              .class("wb-out__options", options.length >= 2 && "wb-out__options--cards")
              .children(
                options.map((opt) =>
                  renderEntryRow(opt, {
                    inGroup: group,
                    isActiveOption: opt.id === activeId,
                    delta: costDeltaForOption(trip, opt, activeEntry),
                  }),
                ),
                showOptionCapture
                  ? h.div
                      .class("wb-out__options-capture")
                      .children(
                        renderCaptureRow(optionZone, `Add ${DEFAULT_OPTION_TITLE.toLowerCase()}…`),
                      )
                  : null,
              ),
        !isCollapsed && groupSearchMode !== null
          ? h.div.class("wb-out__group-search", "wb-out__search-row").children(
              groupSearchLinks.map((link) =>
                h.a
                  .key(`grpsearch:${group.id}:${link.id}`)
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
                    ...(group.dayId !== undefined ? { dayId: group.dayId } : {}),
                    mode: groupSearchMode,
                    groupId: group.id,
                  }),
                )
                .children("Paste option…"),
            )
          : null,
        model.siblingAfterEntryId === group.id && !gapFilterActive
          ? renderCaptureRow(
              `${AFTER_ZONE_PREFIX}${group.id}`,
              "Continue writing, @place, or paste a link…",
              "wb-out__sibling-capture",
            )
          : null,
      );
  };

  const renderEntryNode = (entry: Entry): OutlineNode =>
    entry.kind === GROUP_KIND ? renderOptionGroup(entry) : renderEntryRow(entry);

  return {
    renderChevronIcon,
    renderInlineMention,
    renderInlineSmartToken,
    renderEntryRow,
    renderOptionGroup,
    renderEntryNode,
  };
}

export type RowRenderers = ReturnType<typeof createRowRenderers>;
