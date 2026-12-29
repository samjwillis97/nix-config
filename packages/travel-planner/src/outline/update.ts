import { HtmlCommand } from "effect/ui/html";
import { costInput, parseCostMinor } from "../model.ts";
import { initialEditableLineText } from "../livingLine.ts";
import { normalizeSoftTime, parseMapUrl } from "../recognize.ts";
import type { Action, Day, Entry, Trip } from "../types.ts";
import { formatCoords } from "./display.ts";
import { unbookedEntryIdForDay } from "./gaps.ts";
import {
  allocateId,
  descendantEntriesOf,
  detectInlineSlashQuery,
  draftOf,
  draftWithSlashRemoved,
  filterSlashCommands,
  findDay,
  findEntry,
  isBucketDay,
  parseZoneTarget,
  removeDraft,
  setDraft,
  usedIds,
} from "./helpers.ts";
import {
  atResultsFor,
  pickedAtResult,
  resolvePickedAtOption,
  stripUrlOrCoords,
  syncAtState,
} from "./places.ts";
import {
  buildActiveEditActions,
  buildCaptureActions,
  buildDropActions,
  buildEntrySuggestionActions,
  buildIndentEntryActions,
  buildMakeEntryIdeaActions,
  buildMoveDayActions,
  buildMoveEntryToDayIdeasActions,
  buildMoveEntryToLooseActions,
  buildMoveEntryToScopeActions,
  buildOutdentEntryActions,
  buildPendingCommitActions,
  buildReorderEntryActions,
  buildScheduledEntryActions,
  buildStayEditAction,
  buildTransitEditAction,
  entryEditActionFromValues,
  entryWithPendingEdit,
  isEntryInScope,
  modelAfterPendingFlush,
  modelWithActionsClosed,
  reconcileEntryTitleFields,
  resolveScope,
  applySuggestionToDraft,
} from "./actions.ts";
import {
  AFTER_ZONE_PREFIX,
  BUCKET_KIND,
  CAPTURE_SOURCE_PREFIX,
  CaptureInputRef,
  DAY_IDEAS_ZONE_PREFIX,
  DayTitleInputRef,
  DEFAULT_BUCKET_TITLE,
  DEFAULT_GROUP_TITLE,
  DEFAULT_LEG_TITLE,
  DEFAULT_STAY_TITLE,
  ENTRY_SOURCE_PREFIX,
  LOOSE_COLLAPSE_THRESHOLD,
  EntryRowRef,
  EntryTitleInputRef,
  GAP_ACTION_ADD_LEG,
  GAP_ACTION_ADD_STAY,
  GAP_ACTION_LOCATE_PLACES,
  GAP_ACTION_MARK_BOOKED,
  GROUP_KIND,
  INBOX_ZONE,
  InlinePopoverSchema,
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_BACKSPACE,
  KEY_ENTER,
  KEY_ESCAPE,
  KEY_TAB,
  LivingOutlineComponent,
  LivingOutlineEvents,
  MOVE_DOWN,
  MOVE_UP,
  NOTE_KIND,
  NO_DAY_VALUE,
  NO_SLASH_INDEX,
  OPTION_ZONE_PREFIX,
  PopoverInputRef,
  RemoteStateSchema,
  SCROLL_BEHAVIOR_SMOOTH,
  SCROLL_BLOCK_CENTER,
  SearchPhoton,
  SectionRef,
  TIME_PATTERN,
  VISIT_KIND,
  emptyDraft,
  emptyModel,
  silent,
  type CaptureDraft,
  type LivingOutlineModel,
  type PendingEntryCommit,
  type PendingPlace,
} from "./types.ts";

function runInlineSlashCommand(
  trip: Trip,
  model: LivingOutlineModel,
  zone: string,
  slash: { start: number; end: number },
  commandId: string,
): {
  nextModel: LivingOutlineModel;
  actions?: Action[];
  selectId?: string;
  focusCaptureZone?: string;
  focusDayId?: string;
  focusEntryId?: string;
} {
  const cleanedModel = draftWithSlashRemoved(model, zone, slash);
  const cleanedDraft = draftOf(cleanedModel, zone);

  if (commandId === "day") {
    const target = parseZoneTarget(trip, zone);
    const currentDayId = target?.dayId;
    const currentIdx =
      currentDayId !== undefined ? trip.days.findIndex((day) => day.id === currentDayId) : -1;
    const nextDay = currentIdx >= 0 ? trip.days[currentIdx + 1] : undefined;
    const forbidden = usedIds(trip);
    const id = allocateId(forbidden);
    const nextNum = trip.days.filter((day) => !isBucketDay(day)).length + 1;
    const title = `Day ${nextNum}`;
    const addAction: Action =
      nextDay !== undefined
        ? { op: "day.add", day: { id, title }, beforeId: nextDay.id }
        : { op: "day.add", day: { id, title } };
    const pendingActions = buildPendingCommitActions(trip, model);
    return {
      nextModel: {
        ...modelAfterPendingFlush(cleanedModel),
        editingDay: { id, title },
      },
      actions: [addAction, ...pendingActions],
      focusDayId: id,
    };
  }

  if (commandId === "options") {
    const target = parseZoneTarget(trip, zone);
    if (target !== null && !target.isOption && cleanedDraft.text.trim() === "") {
      const forbidden = usedIds(trip);
      const groupId = allocateId(forbidden);
      const entry: Entry = {
        id: groupId,
        kind: GROUP_KIND,
        title: DEFAULT_GROUP_TITLE,
      };
      if (target.dayId !== undefined) {
        entry.dayId = target.dayId;
      }
      if (target.parentId !== undefined) {
        entry.parentId = target.parentId;
      }
      if (target.isIdea === true && target.parentId === undefined) {
        entry.isIdea = true;
      }
      const addAction: Action =
        target.beforeId !== undefined
          ? { op: "entry.add", entry, beforeId: target.beforeId }
          : { op: "entry.add", entry };
      const pendingActions = buildPendingCommitActions(trip, model);
      return {
        nextModel: {
          ...modelAfterPendingFlush(cleanedModel),
          popover: InlinePopoverSchema.None(),
          editingEntry: {
            id: groupId,
            title: entry.title,
            note: "",
            cursor: entry.title.length,
          },
          openOptionGroupId: groupId,
        },
        actions: [addAction, ...pendingActions],
        selectId: groupId,
        focusEntryId: groupId,
      };
    }
    return {
      nextModel: setDraft(cleanedModel, zone, { ...cleanedDraft, asGroup: true }),
      focusCaptureZone: zone,
    };
  }

  const kindMap: Record<
    string,
    { kind: "visit" | "stay" | "meal" | "leg" | "note"; prefill?: string }
  > = {
    visit: { kind: "visit" },
    stay: { kind: "stay", prefill: "Check-in " },
    meal: { kind: "meal" },
    transit: { kind: "leg", prefill: "Train to " },
    note: { kind: "note" },
  };
  const mapping = kindMap[commandId];
  if (mapping !== undefined) {
    const nextText =
      cleanedDraft.text.trim() === "" && mapping.prefill !== undefined
        ? mapping.prefill
        : cleanedDraft.text;
    return {
      nextModel: setDraft(cleanedModel, zone, {
        ...cleanedDraft,
        text: nextText,
        cursor: nextText.length,
        captureKind: mapping.kind,
      }),
      focusCaptureZone: zone,
    };
  }

  return { nextModel: cleanedModel, focusCaptureZone: zone };
}

export const livingOutlineUpdate = LivingOutlineComponent.update({
  ResetForTrip: ($) => $.set(emptyModel()),

  ClearedStaleRefs: ($) => {
    const trip = $.props.trip;
    const model = $.model;
    let changed = false;
    let collapsedDayIds = model.collapsedDayIds;
    let collapsedDayIdeaIds = model.collapsedDayIdeaIds;
    let collapsedGroupIds = model.collapsedGroupIds;
    let openEmptyIdeaDayIds = model.openEmptyIdeaDayIds;
    let expandedGapDayIds = model.expandedGapDayIds;
    let dropHover = model.dropHover;
    let pendingRevealId = model.pendingRevealId;
    let openActionsEntryId = model.openActionsEntryId;
    const validDayIds = new Set(trip.days.map((day) => day.id));
    const validEntryIds = new Set(trip.entries.map((entry) => entry.id));

    const filteredCollapsed = collapsedDayIds.filter((id) => validDayIds.has(id));
    if (filteredCollapsed.length !== collapsedDayIds.length) {
      collapsedDayIds = filteredCollapsed;
      changed = true;
    }

    const filteredIdeaCollapsed = collapsedDayIdeaIds.filter((id) => validDayIds.has(id));
    if (filteredIdeaCollapsed.length !== collapsedDayIdeaIds.length) {
      collapsedDayIdeaIds = filteredIdeaCollapsed;
      changed = true;
    }

    const filteredGroupCollapsed = collapsedGroupIds.filter((id) => validEntryIds.has(id));
    if (filteredGroupCollapsed.length !== collapsedGroupIds.length) {
      collapsedGroupIds = filteredGroupCollapsed;
      changed = true;
    }

    const filteredOpenEmptyIdeas = openEmptyIdeaDayIds.filter((id) => validDayIds.has(id));
    if (filteredOpenEmptyIdeas.length !== openEmptyIdeaDayIds.length) {
      openEmptyIdeaDayIds = filteredOpenEmptyIdeas;
      changed = true;
    }

    const filteredGapDays = expandedGapDayIds.filter((id) => validDayIds.has(id));
    if (filteredGapDays.length !== expandedGapDayIds.length) {
      expandedGapDayIds = filteredGapDays;
      changed = true;
    }

    if (openActionsEntryId !== "" && !validEntryIds.has(openActionsEntryId)) {
      openActionsEntryId = "";
      changed = true;
    }

    if (dropHover !== null) {
      dropHover = null;
      changed = true;
    }

    if (pendingRevealId !== "" && !validEntryIds.has(pendingRevealId)) {
      pendingRevealId = "";
      changed = true;
    }

    let editingDay = model.editingDay;
    if (editingDay !== null && !validDayIds.has(editingDay.id)) {
      editingDay = null;
      changed = true;
    }

    let editingEntry = model.editingEntry;
    if (editingEntry !== null && !validEntryIds.has(editingEntry.id)) {
      editingEntry = null;
      changed = true;
    }

    let pendingEntryCommit = model.pendingEntryCommit;
    if (pendingEntryCommit !== null && !validEntryIds.has(pendingEntryCommit.id)) {
      pendingEntryCommit = null;
      changed = true;
    }

    let pendingDayCommit = model.pendingDayCommit;
    if (pendingDayCommit !== null && !validDayIds.has(pendingDayCommit.id)) {
      pendingDayCommit = null;
      changed = true;
    }

    let confirmDeleteDayId = model.confirmDeleteDayId;
    if (confirmDeleteDayId !== "" && !validDayIds.has(confirmDeleteDayId)) {
      confirmDeleteDayId = "";
      changed = true;
    }

    let confirmDeleteEntryId = model.confirmDeleteEntryId;
    if (confirmDeleteEntryId !== "" && !validEntryIds.has(confirmDeleteEntryId)) {
      confirmDeleteEntryId = "";
      changed = true;
    }

    let openOptionGroupId = model.openOptionGroupId;
    if (openOptionGroupId !== "" && !validEntryIds.has(openOptionGroupId)) {
      openOptionGroupId = "";
      changed = true;
    }

    let popover = model.popover;
    if (
      (popover._tag === "Day" && !validDayIds.has(popover.data.dayId)) ||
      ((popover._tag === "Time" ||
        popover._tag === "Cost" ||
        popover._tag === "Stay" ||
        popover._tag === "Transit") &&
        !validEntryIds.has(popover.data.entryId))
    ) {
      popover = InlinePopoverSchema.None();
      changed = true;
    }

    let siblingAfterEntryId = model.siblingAfterEntryId;
    if (siblingAfterEntryId !== "" && !validEntryIds.has(siblingAfterEntryId)) {
      siblingAfterEntryId = "";
      changed = true;
    }

    if (!changed) {
      return model;
    }
    return $.set({
      ...model,
      collapsedDayIds,
      collapsedDayIdeaIds,
      collapsedGroupIds,
      openEmptyIdeaDayIds,
      expandedGapDayIds,
      dropHover,
      pendingRevealId,
      openActionsEntryId,
      editingDay,
      editingEntry,
      pendingDayCommit,
      pendingEntryCommit,
      confirmDeleteDayId,
      confirmDeleteEntryId,
      openOptionGroupId,
      popover,
      siblingAfterEntryId,
    });
  },

  BlurredDayTitle: ($) => {
    const editing = $.model.editingDay;
    if (editing === null) {
      return $.model;
    }
    const day = findDay($.props.trip, editing.id);
    const trimmed = editing.title.trim();
    const cleared = $.set({
      ...$.model,
      editingDay: null,
      pendingDayCommit:
        $.model.pendingDayCommit?.id === editing.id ? null : $.model.pendingDayCommit,
    });
    if (!day || trimmed === "" || trimmed === day.title) {
      return cleared;
    }
    return cleared.emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "day.edit", id: day.id, fields: { title: trimmed } }],
      }),
    );
  },

  LeftDayHead: ($, { dayId }) => {
    const editing = $.model.editingDay;
    if (editing === null || editing.id !== dayId) {
      return $.model;
    }
    const pending = { id: editing.id, title: editing.title };
    const actions = buildPendingCommitActions($.props.trip, {
      ...$.model,
      pendingDayCommit: pending,
    });
    const nextModel = {
      ...modelAfterPendingFlush({
        ...$.model,
        pendingDayCommit: pending,
      }),
      editingDay: null,
    };
    const step = $.set(nextModel);
    return actions.length > 0 ? step.emit(LivingOutlineEvents.Commit({ actions })) : step;
  },

  ClickedJumpDay: ($, { dayId }) => {
    const model = $.model;
    const scope = resolveScope($.props.trip, $.props.scopeId);
    const nextModel = model.collapsedDayIds.includes(dayId)
      ? {
          ...model,
          collapsedDayIds: model.collapsedDayIds.filter((id) => id !== dayId),
        }
      : model;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const flushed = {
      ...modelAfterPendingFlush(nextModel),
      collapsedDayIds: nextModel.collapsedDayIds,
      popover: InlinePopoverSchema.None(),
    };
    if (scope.kind !== "all" && (scope.kind !== "day" || scope.day.id !== dayId)) {
      let step = $.set(flushed).emit(LivingOutlineEvents.Scope({ id: dayId }));
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    let step = $.set(flushed);
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(
      HtmlCommand.scrollIntoView(SectionRef.at(dayId), silent, {
        block: "start",
        behavior: "smooth",
      }),
    );
  },

  ClickedToggleDay: ($, { dayId }) => {
    const collapsed = $.model.collapsedDayIds;
    const next = collapsed.includes(dayId)
      ? collapsed.filter((id) => id !== dayId)
      : [...collapsed, dayId];
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      collapsedDayIds: next,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedToggleDayIdeas: ($, { dayId }) => {
    const hasIdeas = $.props.trip.entries.some(
      (entry) => entry.dayId === dayId && entry.parentId === undefined && entry.isIdea === true,
    );
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if (!hasIdeas) {
      const open = $.model.openEmptyIdeaDayIds;
      const opening = !open.includes(dayId);
      const next = opening ? [...open, dayId] : open.filter((id) => id !== dayId);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        openEmptyIdeaDayIds: next,
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return opening
        ? step.run(
            HtmlCommand.focus(CaptureInputRef.at(`${DAY_IDEAS_ZONE_PREFIX}${dayId}`), silent),
          )
        : step;
    }
    const collapsed = $.model.collapsedDayIdeaIds;
    const next = collapsed.includes(dayId)
      ? collapsed.filter((id) => id !== dayId)
      : [...collapsed, dayId];
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      collapsedDayIdeaIds: next,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  RevealSelected: ($, { id }) => {
    const trip = $.props.trip;
    const entry = findEntry(trip, id);
    if (entry === undefined) {
      return $.model;
    }
    const dayId = entry.dayId;
    const collapsedDayIds =
      dayId !== undefined
        ? $.model.collapsedDayIds.filter((candidate) => candidate !== dayId)
        : $.model.collapsedDayIds;
    const collapsedDayIdeaIds =
      dayId !== undefined && entry.isIdea === true
        ? $.model.collapsedDayIdeaIds.filter((candidate) => candidate !== dayId)
        : $.model.collapsedDayIdeaIds;
    const inboxExpanded = dayId === undefined ? true : $.model.inboxExpanded;
    const inboxToggled = dayId === undefined ? true : $.model.inboxToggled;
    const scope = resolveScope(trip, $.props.scopeId);
    const nextModel: LivingOutlineModel = {
      ...$.model,
      collapsedDayIds,
      collapsedDayIdeaIds,
      inboxExpanded,
      inboxToggled,
      pendingRevealId: "",
    };
    if (!isEntryInScope(trip, scope, entry)) {
      return $.set({ ...nextModel, pendingRevealId: id }).emit(
        LivingOutlineEvents.Scope({ id: "" }),
      );
    }
    return $.set(nextModel).run(
      HtmlCommand.scrollIntoView(EntryRowRef.at(entry.id), silent, {
        behavior: SCROLL_BEHAVIOR_SMOOTH,
        block: SCROLL_BLOCK_CENTER,
      }),
    );
  },

  ScopeChanged: ($) => {
    const pendingId = $.model.pendingRevealId;
    if (pendingId === "") {
      return $.model;
    }
    const trip = $.props.trip;
    const entry = findEntry(trip, pendingId);
    if (entry === undefined) {
      return $.set({ ...$.model, pendingRevealId: "" });
    }
    const dayId = entry.dayId;
    const nextModel: LivingOutlineModel = {
      ...$.model,
      collapsedDayIds:
        dayId !== undefined
          ? $.model.collapsedDayIds.filter((candidate) => candidate !== dayId)
          : $.model.collapsedDayIds,
      collapsedDayIdeaIds:
        dayId !== undefined && entry.isIdea === true
          ? $.model.collapsedDayIdeaIds.filter((candidate) => candidate !== dayId)
          : $.model.collapsedDayIdeaIds,
      inboxExpanded: dayId === undefined ? true : $.model.inboxExpanded,
      pendingRevealId: "",
    };
    return $.set(nextModel).run(
      HtmlCommand.scrollIntoView(EntryRowRef.at(entry.id), silent, {
        behavior: SCROLL_BEHAVIOR_SMOOTH,
        block: SCROLL_BLOCK_CENTER,
      }),
    );
  },

  ClickedScope: ($, { id }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(LivingOutlineEvents.Scope({ id }));
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedOpenInboxCapture: ($) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      inboxExpanded: true,
      inboxToggled: true,
      popover: InlinePopoverSchema.None(),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(CaptureInputRef.at(INBOX_ZONE), silent));
  },

  ClickedToggleInbox: ($) => {
    const inboxCount = $.props.trip.entries.filter(
      (entry) => entry.dayId === undefined && entry.parentId === undefined,
    ).length;
    const defaultExpanded =
      $.props.trip.days.length === 0 || inboxCount <= LOOSE_COLLAPSE_THRESHOLD;
    const currentlyExpanded = $.model.inboxToggled ?? defaultExpanded;
    return $.set({
      ...$.model,
      inboxToggled: !currentlyExpanded,
    });
  },

  StartedEditDayTitle: ($, { dayId, title }) => {
    const activeActions = buildActiveEditActions($.props.trip, $.model);
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const flushActions = [...activeActions, ...pendingActions];
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      editingDay: { id: dayId, title },
      editingEntry: null,
      popover: InlinePopoverSchema.None(),
    });
    if (flushActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: flushActions }));
    }
    return step.run(HtmlCommand.focus(DayTitleInputRef.at(dayId), silent));
  },

  UpdatedEditDayTitle: ($, { title }) => {
    if ($.model.editingDay === null) {
      return $.model;
    }
    return $.set({
      ...$.model,
      editingDay: { ...$.model.editingDay, title },
      pendingDayCommit:
        $.model.pendingDayCommit?.id === $.model.editingDay.id ? null : $.model.pendingDayCommit,
    });
  },

  CommittedEditDayTitle: ($) => {
    const editing = $.model.editingDay;
    if (editing === null) {
      return $.model;
    }
    const day = findDay($.props.trip, editing.id);
    const trimmed = editing.title.trim();
    const cleared = $.set({
      ...$.model,
      editingDay: null,
      pendingDayCommit:
        $.model.pendingDayCommit?.id === editing.id ? null : $.model.pendingDayCommit,
    });
    if (!day || trimmed === "" || trimmed === day.title) {
      return cleared;
    }
    return cleared.emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "day.edit", id: day.id, fields: { title: trimmed } }],
      }),
    );
  },

  CanceledEditDayTitle: ($) => {
    const editing = $.model.editingDay;
    return $.set({
      ...$.model,
      editingDay: null,
      pendingDayCommit:
        editing !== null && $.model.pendingDayCommit?.id === editing.id
          ? null
          : $.model.pendingDayCommit,
    });
  },

  OpenedDayPopover: ($, { dayId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if ($.model.popover._tag === "Day" && $.model.popover.data.dayId === dayId) {
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    const day = findDay($.props.trip, dayId);
    if (!day) {
      return $.model;
    }
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: "",
      popover: InlinePopoverSchema.Day({
        data: {
          dayId,
          date: day.date ?? "",
          flex: day.flex ?? "",
          note: day.note ?? "",
        },
      }),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(PopoverInputRef.at(`day:${dayId}`), silent));
  },

  UpdatedDayPopover: ($, { field, value }) => {
    if ($.model.popover._tag !== "Day") {
      return $.model;
    }
    return $.set({
      ...$.model,
      popover: InlinePopoverSchema.Day({
        data: { ...$.model.popover.data, [field]: value },
      }),
    });
  },

  SubmittedDayPopover: ($) => {
    if ($.model.popover._tag !== "Day") {
      return $.model;
    }
    const data = $.model.popover.data;
    const day = findDay($.props.trip, data.dayId);
    if (!day) {
      return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
    }
    const fields: Partial<Omit<Day, "id">> = {
      date: data.date.trim() || undefined,
      flex: data.flex.trim() || undefined,
      note: data.note.trim() || undefined,
    };
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "day.edit", id: day.id, fields }, ...pendingActions],
      }),
    );
  },

  ClickedMoveDay: ($, { dayId, direction }) => {
    const actions = buildMoveDayActions($.props.trip, dayId, direction);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  RequestedDeleteDay: ($, { dayId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      confirmDeleteDayId: dayId,
      confirmDeleteEntryId: "",
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  CanceledDeleteDay: ($) => $.set({ ...$.model, confirmDeleteDayId: "" }),

  ConfirmedDeleteDay: ($, { dayId }) =>
    $.set({ ...$.model, confirmDeleteDayId: "" }).emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "day.delete", id: dayId }],
      }),
    ),

  ClickedAddDay: ($) => {
    const forbidden = usedIds($.props.trip);
    const id = allocateId(forbidden);
    const nextNum = $.props.trip.days.filter((day) => !isBucketDay(day)).length + 1;
    const title = `Day ${nextNum}`;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      editingDay: { id, title },
    })
      .emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.add", day: { id, title } }, ...pendingActions],
        }),
      )
      .run(HtmlCommand.focus(DayTitleInputRef.at(id), silent));
  },

  ClickedAddBucket: ($) => {
    const forbidden = usedIds($.props.trip);
    const id = allocateId(forbidden);
    const title = DEFAULT_BUCKET_TITLE;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      editingDay: { id, title },
    })
      .emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.add", day: { id, title, kind: BUCKET_KIND } }, ...pendingActions],
        }),
      )
      .run(HtmlCommand.focus(DayTitleInputRef.at(id), silent));
  },

  ClickedAddGroup: ($, { dayId }) => {
    const forbidden = usedIds($.props.trip);
    const groupId = allocateId(forbidden);
    const resolvedDayId =
      dayId !== NO_DAY_VALUE && findDay($.props.trip, dayId) !== undefined ? dayId : undefined;
    const entry: Entry = {
      id: groupId,
      kind: GROUP_KIND,
      title: DEFAULT_GROUP_TITLE,
    };
    if (resolvedDayId !== undefined) {
      entry.dayId = resolvedDayId;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
      editingEntry: {
        id: groupId,
        title: entry.title,
        note: "",
        cursor: entry.title.length,
      },
      openOptionGroupId: groupId,
    })
      .emit(LivingOutlineEvents.Select({ id: groupId }))
      .emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "entry.add", entry }, ...pendingActions],
        }),
      )
      .run(HtmlCommand.focus(EntryTitleInputRef.at(groupId), silent));
  },

  ClickedSelectEntry: ($, { id }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set(modelAfterPendingFlush($.model)).emit(LivingOutlineEvents.Select({ id }));
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedToggleEntryActions: ($, { id }) => {
    if (findEntry($.props.trip, id) === undefined) {
      return $.model;
    }
    const nextOpen = $.model.openActionsEntryId === id ? "" : id;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: nextOpen,
      popover: nextOpen !== "" ? InlinePopoverSchema.None() : $.model.popover,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClosedEntryActions: ($) => {
    if ($.model.openActionsEntryId === "") {
      return $.model;
    }
    return $.set({ ...$.model, openActionsEntryId: "" });
  },

  ClickedToggleDayGaps: ($, { dayId }) => {
    if (findDay($.props.trip, dayId) === undefined) {
      return $.model;
    }
    const expanded = $.model.expandedGapDayIds;
    const nextExpanded = expanded.includes(dayId)
      ? expanded.filter((id) => id !== dayId)
      : [...expanded, dayId];
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      expandedGapDayIds: nextExpanded,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedGapQuickAction: ($, { dayId, action, entryId }) => {
    const trip = $.props.trip;
    const day = findDay(trip, dayId);
    if (day === undefined || isBucketDay(day)) {
      return $.model;
    }
    if (action === GAP_ACTION_LOCATE_PLACES) {
      const pendingActions = buildPendingCommitActions(trip, $.model);
      let step = $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
        LivingOutlineEvents.LocateDayPlaces({ dayId: day.id }),
      );
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    let actions: Action[] | null = null;
    if (action === GAP_ACTION_MARK_BOOKED) {
      const targetId =
        entryId !== "" && findEntry(trip, entryId) !== undefined
          ? entryId
          : unbookedEntryIdForDay(trip, day.id);
      if (targetId === "") {
        return $.model;
      }
      actions = [{ op: "entry.edit", id: targetId, fields: { booked: true } }];
    }
    if (action === GAP_ACTION_ADD_STAY || action === GAP_ACTION_ADD_LEG) {
      const forbidden = usedIds(trip);
      const entry: Entry = {
        id: allocateId(forbidden),
        kind: action === GAP_ACTION_ADD_STAY ? "stay" : "leg",
        title: action === GAP_ACTION_ADD_STAY ? DEFAULT_STAY_TITLE : DEFAULT_LEG_TITLE,
        dayId: day.id,
      };
      actions = [{ op: "entry.add", entry }];
    }
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions(trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  StartedEditEntry: ($, { id, cursor }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const activeActions = buildActiveEditActions($.props.trip, $.model);
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const flushActions = [...activeActions, ...pendingActions];
    const editableTitle = initialEditableLineText(entry, $.props.trip.places);
    const startCursor =
      cursor === undefined
        ? editableTitle.length
        : Math.max(0, Math.min(editableTitle.length, cursor));
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      editingDay: null,
      editingEntry: {
        id: entry.id,
        title: editableTitle,
        note: entry.note ?? "",
        cursor: startCursor,
      },
      confirmDeleteEntryId: "",
    }).emit(LivingOutlineEvents.Select({ id: entry.id }));
    if (flushActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: flushActions }));
    }
    return step.run(HtmlCommand.focus(EntryTitleInputRef.at(entry.id), silent)).run(
      HtmlCommand.select(EntryTitleInputRef.at(entry.id), silent, {
        start: startCursor,
      }),
    );
  },

  UpdatedEntryTitle: ($, { id, title, cursor }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const nextNote =
      $.model.editingEntry?.id === id ? $.model.editingEntry.note : (entry.note ?? "");
    const updated = syncAtState(
      $.props.trip,
      {
        ...$.model,
        editingEntry: { id, title, note: nextNote, cursor },
        pendingEntryCommit:
          $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit,
      },
      `${ENTRY_SOURCE_PREFIX}${id}`,
      title,
      cursor,
    );
    return $.set(updated);
  },

  UpdatedEntryNote: ($, { id, note }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const currentTitle = $.model.editingEntry?.id === id ? $.model.editingEntry.title : entry.title;
    const currentCursor =
      $.model.editingEntry?.id === id ? $.model.editingEntry.cursor : currentTitle.length;
    return $.set({
      ...$.model,
      editingEntry: { id, title: currentTitle, note, cursor: currentCursor },
      pendingEntryCommit: $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit,
    });
  },

  CommittedEntryTitle: ($, { id, openSiblingAfter }) => {
    const entry = findEntry($.props.trip, id);
    const editing = $.model.editingEntry;
    if (!entry) {
      return $.set({ ...$.model, editingEntry: null, at: null });
    }
    const nextTitle = editing !== null && editing.id === id ? editing.title.trim() : entry.title;
    const reconciled =
      nextTitle !== ""
        ? reconcileEntryTitleFields($.props.trip, entry, nextTitle, new Date())
        : { fields: {}, changed: false };
    const shouldCommit = nextTitle !== "" && reconciled.changed;
    const clearPending = $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit;

    let nextModel: LivingOutlineModel = {
      ...$.model,
      editingEntry: openSiblingAfter ? null : $.model.editingEntry,
      pendingEntryCommit: clearPending,
      at:
        openSiblingAfter && $.model.at?.source === `${ENTRY_SOURCE_PREFIX}${id}`
          ? null
          : $.model.at,
    };
    if (openSiblingAfter) {
      const zone = `${AFTER_ZONE_PREFIX}${id}`;
      nextModel = setDraft({ ...nextModel, siblingAfterEntryId: id }, zone, emptyDraft());
    }

    if (!shouldCommit && !openSiblingAfter) {
      return clearPending === $.model.pendingEntryCommit ? $.model : $.set(nextModel);
    }
    const chain = $.set(nextModel);
    const withCommit = shouldCommit
      ? chain.emit(
          LivingOutlineEvents.Commit({
            actions: [{ op: "entry.edit", id, fields: reconciled.fields }],
          }),
        )
      : chain;

    if (openSiblingAfter) {
      return withCommit.run(
        HtmlCommand.focus(CaptureInputRef.at(`${AFTER_ZONE_PREFIX}${id}`), silent),
      );
    }
    return withCommit;
  },

  CommittedEntryNote: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    const editing = $.model.editingEntry;
    if (!entry || editing === null || editing.id !== id) {
      return $.model;
    }
    const trimmed = editing.note.trim();
    const previous = (entry.note ?? "").trim();
    const clearPending = $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit;
    if (trimmed === previous) {
      return clearPending === $.model.pendingEntryCommit
        ? $.model
        : $.set({ ...$.model, pendingEntryCommit: clearPending });
    }
    return $.set({ ...$.model, pendingEntryCommit: clearPending }).emit(
      LivingOutlineEvents.Commit({
        actions: [
          {
            op: "entry.edit",
            id,
            fields: { note: trimmed === "" ? undefined : trimmed },
          },
        ],
      }),
    );
  },

  CanceledEditEntry: ($) => {
    const editing = $.model.editingEntry;
    return $.set({
      ...$.model,
      editingEntry: null,
      pendingEntryCommit:
        editing !== null && $.model.pendingEntryCommit?.id === editing.id
          ? null
          : $.model.pendingEntryCommit,
      at: $.model.at?.source.startsWith(ENTRY_SOURCE_PREFIX) === true ? null : $.model.at,
    });
  },

  LeftEntryRow: ($, { id }) => {
    const source = `${ENTRY_SOURCE_PREFIX}${id}`;
    const editing = $.model.editingEntry;
    const closeAt = $.model.at?.source === source;
    const clearPending = $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit;
    if (editing === null || editing.id !== id) {
      if (!closeAt) {
        return clearPending === $.model.pendingEntryCommit
          ? $.model
          : $.set({ ...$.model, pendingEntryCommit: clearPending });
      }
      return $.set({
        ...$.model,
        pendingEntryCommit: clearPending,
        at: null,
      });
    }
    const entry = findEntry($.props.trip, id);
    const nextModel: LivingOutlineModel = {
      ...$.model,
      editingEntry: null,
      pendingEntryCommit: clearPending,
      at: closeAt ? null : $.model.at,
    };
    if (!entry) {
      return $.set(nextModel);
    }
    const titleResult = reconcileEntryTitleFields($.props.trip, entry, editing.title, new Date());
    const nextNote = editing.note.trim();
    const prevNote = (entry.note ?? "").trim();
    const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
      ...titleResult.fields,
    };
    let changed = titleResult.changed;
    if (nextNote !== prevNote) {
      fields.note = nextNote === "" ? undefined : nextNote;
      changed = true;
    }
    if (!changed) {
      return $.set(nextModel);
    }
    return $.set(nextModel).emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "entry.edit", id, fields }],
      }),
    );
  },

  PressedEntryTitleKey: ($, { id, key, shift, alt }) => {
    const source = `${ENTRY_SOURCE_PREFIX}${id}`;
    const at = $.model.at;
    const atOpen = at !== null && at.source === source;

    if (key === KEY_ESCAPE) {
      if (atOpen) {
        return $.set({ ...$.model, at: null });
      }
      return $.set({
        ...$.model,
        editingEntry: null,
        pendingEntryCommit:
          $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit,
      });
    }

    if (atOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
      const { results } = atResultsFor($.props.trip, at, source);
      if (results.length === 0) {
        return $.model;
      }
      const step = key === KEY_ARROW_DOWN ? 1 : -1;
      const current =
        at.activeIndex >= 0 && at.activeIndex < results.length
          ? at.activeIndex
          : key === KEY_ARROW_DOWN
            ? -1
            : 0;
      const nextIndex = (current + step + results.length) % results.length;
      return $.set({ ...$.model, at: { ...at, activeIndex: nextIndex } });
    }

    if (key === KEY_ENTER) {
      if (atOpen) {
        const picked = pickedAtResult($.props.trip, at, source);
        if (picked !== undefined) {
          const outcome = resolvePickedAtOption($.props.trip, $.model, source, picked);
          const step = $.set(outcome.nextModel);
          const emitted = outcome.actions
            ? step.emit(LivingOutlineEvents.Commit({ actions: outcome.actions }))
            : step;
          return outcome.focusEntryId
            ? outcome.focusCursor !== undefined
              ? emitted
                  .run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent))
                  .run(
                    HtmlCommand.select(EntryTitleInputRef.at(outcome.focusEntryId), silent, {
                      start: outcome.focusCursor,
                    }),
                  )
              : emitted.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent))
            : outcome.focusCaptureZone
              ? outcome.focusCursor !== undefined
                ? emitted
                    .run(HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent))
                    .run(
                      HtmlCommand.select(CaptureInputRef.at(outcome.focusCaptureZone), silent, {
                        start: outcome.focusCursor,
                      }),
                    )
                : emitted.run(
                    HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent),
                  )
              : emitted;
        }
      }
      // Commit title and spawn a sibling capture right below the row.
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const editing = $.model.editingEntry;
      const nextTitle = editing !== null && editing.id === id ? editing.title : entry.title;
      const nextNote = editing !== null && editing.id === id ? editing.note : (entry.note ?? "");
      const editAction = entryEditActionFromValues($.props.trip, id, nextTitle, nextNote);
      const zone = `${AFTER_ZONE_PREFIX}${id}`;
      const nextModel = setDraft(
        {
          ...$.model,
          editingEntry: null,
          pendingEntryCommit:
            $.model.pendingEntryCommit?.id === id ? null : $.model.pendingEntryCommit,
          siblingAfterEntryId: id,
          at: null,
        },
        zone,
        emptyDraft(),
      );
      const chain = $.set(nextModel);
      const withCommit =
        editAction !== null
          ? chain.emit(LivingOutlineEvents.Commit({ actions: [editAction] }))
          : chain;
      return withCommit.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    }

    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }

    if (key === KEY_TAB) {
      const actions = shift
        ? buildOutdentEntryActions($.props.trip, entry)
        : buildIndentEntryActions($.props.trip, entry);
      if (actions === null) {
        return $.model;
      }
      return $.set(modelWithActionsClosed($.model)).emit(LivingOutlineEvents.Commit({ actions }));
    }

    if (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)) {
      const direction = key === KEY_ARROW_UP ? MOVE_UP : MOVE_DOWN;
      const actions = buildReorderEntryActions($.props.trip, entry, direction);
      if (actions === null) {
        return $.model;
      }
      return $.set(modelWithActionsClosed($.model)).emit(LivingOutlineEvents.Commit({ actions }));
    }

    return $.model;
  },

  ClickedSelectOption: ($, { groupId, optionId }) => {
    // Switching away from a booked option stays non-blocking; the host announces the undo notice.
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model)))
      .emit(LivingOutlineEvents.Select({ id: optionId }))
      .emit(
        LivingOutlineEvents.Commit({
          actions: [
            {
              op: "entry.edit",
              id: groupId,
              fields: { activeOptionId: optionId },
            },
            ...pendingActions,
          ],
        }),
      );
  },

  ClickedToggleGroup: ($, { groupId }) => {
    const collapsed = $.model.collapsedGroupIds;
    const next = collapsed.includes(groupId)
      ? collapsed.filter((id) => id !== groupId)
      : [...collapsed, groupId];
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      collapsedGroupIds: next,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedOpenOptionCapture: ($, { groupId }) => {
    const zone = `${OPTION_ZONE_PREFIX}${groupId}`;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const collapsedGroupIds = $.model.collapsedGroupIds.filter((id) => id !== groupId);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      collapsedGroupIds,
      openOptionGroupId: groupId,
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
  },

  ClickedToggleBooked: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [
          {
            op: "entry.edit",
            id,
            fields: { booked: entry.booked === true ? false : true },
          },
          ...pendingActions,
        ],
      }),
    );
  },

  ClickedClearPlace: ($, { id }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "entry.edit", id, fields: { placeId: undefined } }, ...pendingActions],
      }),
    );
  },

  ChangedMoveEntry: ($, { id, dayId }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildMoveEntryToScopeActions($.props.trip, entry, dayId);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  MovedToDayIdeas: ($, { id, dayId }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildMoveEntryToDayIdeasActions($.props.trip, entry, dayId);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  ScheduledEntry: ($, { id, dayId }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const targetDayId = dayId === NO_DAY_VALUE ? entry.dayId : dayId;
    if (targetDayId === undefined) {
      return $.model;
    }
    const actions = buildScheduledEntryActions($.props.trip, entry, targetDayId);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  MovedToLoose: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildMoveEntryToLooseActions($.props.trip, entry);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  MadeEntryIdea: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildMakeEntryIdeaActions($.props.trip, entry);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  DraggedOverDropTarget: ($, { zone, targetId, position }) => {
    const current = $.model.dropHover;
    if (
      current !== null &&
      current.zone === zone &&
      current.targetId === targetId &&
      current.position === position
    ) {
      return $.model;
    }
    return $.set({
      ...$.model,
      dropHover: { zone, targetId, position },
    });
  },

  DragLeftDropTarget: ($, { zone, targetId }) => {
    const current = $.model.dropHover;
    if (current === null || current.zone !== zone || current.targetId !== targetId) {
      return $.model;
    }
    return $.set({ ...$.model, dropHover: null });
  },

  DroppedOnTarget: ($, { id, zone, targetId, position }) => {
    const trip = $.props.trip;
    const entry = findEntry(trip, id);
    const cleared = {
      ...modelAfterPendingFlush($.model),
      dropHover: null,
    };
    if (!entry) {
      return $.set(cleared);
    }
    const actions = buildDropActions(trip, entry, zone, targetId, position);
    if (actions === null) {
      return $.set(cleared);
    }
    const pendingActions = buildPendingCommitActions(trip, $.model);
    return $.set(cleared).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  DragEnded: ($) => ($.model.dropHover === null ? $.model : $.set({ ...$.model, dropHover: null })),

  ClickedInspect: ($, { entry }) => {
    const pending = $.model.pendingEntryCommit;
    const editing = $.model.editingEntry;
    const active: PendingEntryCommit | null =
      pending !== null && pending.id === entry.id
        ? pending
        : editing !== null && editing.id === entry.id
          ? { id: editing.id, title: editing.title, note: editing.note }
          : null;
    const inspected = active === null ? entry : entryWithPendingEdit(entry, active);
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const nextModel = {
      ...modelWithActionsClosed(modelAfterPendingFlush($.model)),
      popover: InlinePopoverSchema.None(),
      editingEntry: $.model.editingEntry?.id === entry.id ? null : $.model.editingEntry,
    };
    let step = $.set(nextModel)
      .emit(LivingOutlineEvents.Select({ id: entry.id }))
      .emit(LivingOutlineEvents.Inspect({ entry: inspected }));
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  ClickedReorderEntry: ($, { id, direction }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildReorderEntryActions($.props.trip, entry, direction);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  ClickedIndentEntry: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildIndentEntryActions($.props.trip, entry);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  ClickedOutdentEntry: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    if (!entry) {
      return $.model;
    }
    const actions = buildOutdentEntryActions($.props.trip, entry);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  RequestedDeleteEntry: ($, { id }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      confirmDeleteEntryId: id,
      confirmDeleteDayId: "",
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  CanceledDeleteEntry: ($) => $.set({ ...$.model, confirmDeleteEntryId: "" }),

  ConfirmedDeleteEntry: ($, { id }) => {
    const entry = findEntry($.props.trip, id);
    const deleteActions: Action[] = [];
    // Deleting an option group removes its options too instead of orphaning them as plain notes.
    if (entry !== undefined && entry.kind === GROUP_KIND) {
      for (const descendant of descendantEntriesOf($.props.trip, id)) {
        deleteActions.push({ op: "entry.delete", id: descendant.id });
      }
    }
    deleteActions.push({ op: "entry.delete", id });
    return $.set({
      ...modelWithActionsClosed(modelAfterPendingFlush($.model)),
      confirmDeleteEntryId: "",
      editingEntry: $.model.editingEntry?.id === id ? null : $.model.editingEntry,
    }).emit(
      LivingOutlineEvents.Commit({
        actions: deleteActions,
      }),
    );
  },

  OpenedTimePopover: ($, { entryId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if ($.model.popover._tag === "Time" && $.model.popover.data.entryId === entryId) {
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: "",
      popover: InlinePopoverSchema.Time({
        data: {
          entryId,
          time: entry.time ?? "",
          softTime:
            entry.softTime !== undefined && entry.softTime !== ""
              ? normalizeSoftTime(entry.softTime)
              : "",
          duration: entry.durationMin !== undefined ? String(entry.durationMin) : "",
          error: "",
        },
      }),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(PopoverInputRef.at(`time:${entryId}`), silent));
  },

  UpdatedTimePopover: ($, { field, value }) => {
    if ($.model.popover._tag !== "Time") {
      return $.model;
    }
    return $.set({
      ...$.model,
      popover: InlinePopoverSchema.Time({
        data: { ...$.model.popover.data, [field]: value, error: "" },
      }),
    });
  },

  SubmittedTimePopover: ($) => {
    if ($.model.popover._tag !== "Time") {
      return $.model;
    }
    const data = $.model.popover.data;
    const time = data.time.trim();
    if (time !== "" && !TIME_PATTERN.test(time)) {
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Time({
          data: { ...data, error: "Use HH:mm format (e.g. 14:30)." },
        }),
      });
    }
    const durationRaw = data.duration.trim();
    let durationMin: number | undefined;
    if (durationRaw !== "") {
      const parsed = Number(durationRaw);
      if (!Number.isSafeInteger(parsed) || parsed < 0) {
        return $.set({
          ...$.model,
          popover: InlinePopoverSchema.Time({
            data: { ...data, error: "Duration must be whole minutes." },
          }),
        });
      }
      durationMin = parsed;
    }
    const entry = findEntry($.props.trip, data.entryId);
    if (!entry) {
      return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
    }
    const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
      time: time === "" ? undefined : time,
      softTime: data.softTime.trim() === "" ? undefined : data.softTime.trim(),
      durationMin,
    };
    if (time !== "" && entry.kind === NOTE_KIND) {
      fields.kind = VISIT_KIND;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [{ op: "entry.edit", id: entry.id, fields }, ...pendingActions],
      }),
    );
  },

  OpenedCostPopover: ($, { entryId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if ($.model.popover._tag === "Cost" && $.model.popover.data.entryId === entryId) {
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    const raw =
      entry.costMinor !== undefined ? costInput(entry.costMinor, $.props.trip.currency) : "";
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: "",
      popover: InlinePopoverSchema.Cost({
        data: { entryId, raw, error: "" },
      }),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(PopoverInputRef.at(`cost:${entryId}`), silent));
  },

  UpdatedCostPopover: ($, { raw }) => {
    if ($.model.popover._tag !== "Cost") {
      return $.model;
    }
    return $.set({
      ...$.model,
      popover: InlinePopoverSchema.Cost({
        data: { ...$.model.popover.data, raw, error: "" },
      }),
    });
  },

  SubmittedCostPopover: ($) => {
    if ($.model.popover._tag !== "Cost") {
      return $.model;
    }
    const data = $.model.popover.data;
    const parsed = parseCostMinor(data.raw, $.props.trip.currency);
    if (parsed.error !== undefined) {
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Cost({
          data: { ...data, error: parsed.error },
        }),
      });
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [
          {
            op: "entry.edit",
            id: data.entryId,
            fields: { costMinor: parsed.value },
          },
          ...pendingActions,
        ],
      }),
    );
  },

  OpenedStayPopover: ($, { entryId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if ($.model.popover._tag === "Stay" && $.model.popover.data.entryId === entryId) {
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: "",
      popover: InlinePopoverSchema.Stay({
        data: {
          entryId,
          date: entry.date ?? "",
          endDate: entry.endDate ?? "",
          booked: entry.booked === true,
          error: "",
        },
      }),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(PopoverInputRef.at(`stay:${entryId}`), silent));
  },

  UpdatedStayPopover: ($, { field, value }) => {
    if ($.model.popover._tag !== "Stay") {
      return $.model;
    }
    const data = $.model.popover.data;
    const nextData =
      field === "booked"
        ? { ...data, booked: value === "true", error: "" }
        : { ...data, [field]: value, error: "" };
    return $.set({
      ...$.model,
      popover: InlinePopoverSchema.Stay({ data: nextData }),
    });
  },

  SubmittedStayPopover: ($) => {
    if ($.model.popover._tag !== "Stay") {
      return $.model;
    }
    const data = $.model.popover.data;
    const result = buildStayEditAction($.props.trip, data);
    if (result.error !== undefined) {
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Stay({
          data: { ...data, error: result.error },
        }),
      });
    }
    if (result.action === null) {
      return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [result.action, ...pendingActions],
      }),
    );
  },

  OpenedTransitPopover: ($, { entryId }) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    if ($.model.popover._tag === "Transit" && $.model.popover.data.entryId === entryId) {
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
      }
      return step;
    }
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      openActionsEntryId: "",
      popover: InlinePopoverSchema.Transit({
        data: {
          entryId,
          mode: entry.mode ?? "train",
          time: entry.time ?? "",
          endTime: entry.endTime ?? "",
          number: entry.number ?? "",
          booked: entry.booked === true,
          error: "",
        },
      }),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(PopoverInputRef.at(`transit:${entryId}`), silent));
  },

  UpdatedTransitPopover: ($, { field, value }) => {
    if ($.model.popover._tag !== "Transit") {
      return $.model;
    }
    const data = $.model.popover.data;
    const nextData =
      field === "booked"
        ? { ...data, booked: value === "true", error: "" }
        : { ...data, [field]: value, error: "" };
    return $.set({
      ...$.model,
      popover: InlinePopoverSchema.Transit({ data: nextData }),
    });
  },

  SubmittedTransitPopover: ($) => {
    if ($.model.popover._tag !== "Transit") {
      return $.model;
    }
    const data = $.model.popover.data;
    const result = buildTransitEditAction($.props.trip, data);
    if (result.error !== undefined) {
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Transit({
          data: { ...data, error: result.error },
        }),
      });
    }
    if (result.action === null) {
      return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [result.action, ...pendingActions],
      }),
    );
  },

  ClosedPopover: ($) => {
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set({
      ...modelAfterPendingFlush($.model),
      popover: InlinePopoverSchema.None(),
    });
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step;
  },

  UpdatedCapture: ($, { zone, text, cursor }) => {
    const current = draftOf($.model, zone);
    const nextDraft: CaptureDraft = { ...current, text, cursor };
    const withDraft: LivingOutlineModel = {
      ...setDraft($.model, zone, nextDraft),
      slashIndex: NO_SLASH_INDEX,
      slashDismissed: false,
    };
    const synced = syncAtState(
      $.props.trip,
      withDraft,
      `${CAPTURE_SOURCE_PREFIX}${zone}`,
      text,
      cursor,
    );
    return $.set(synced);
  },

  PressedCaptureKey: ($, { zone, key }) => {
    const source = `${CAPTURE_SOURCE_PREFIX}${zone}`;
    const at = $.model.at;
    const atOpen = at !== null && at.source === source;
    const draft = draftOf($.model, zone);
    const slash =
      atOpen || $.model.slashDismissed ? null : detectInlineSlashQuery(draft.text, draft.cursor);
    const slashCommands = slash !== null ? filterSlashCommands(slash.query) : [];
    const slashOpen = slash !== null && slashCommands.length > 0;

    if (key === KEY_ESCAPE) {
      if (atOpen) {
        return $.set({ ...$.model, at: null });
      }
      if (slash !== null) {
        return $.set({
          ...$.model,
          slashDismissed: true,
          slashIndex: NO_SLASH_INDEX,
        });
      }
      if (zone.startsWith(AFTER_ZONE_PREFIX)) {
        return $.set(removeDraft({ ...$.model, siblingAfterEntryId: "" }, zone));
      }
      return $.model;
    }

    if (key === KEY_BACKSPACE && draft.text === "" && zone.startsWith(AFTER_ZONE_PREFIX)) {
      const prevEntryId = zone.slice(AFTER_ZONE_PREFIX.length);
      const prevEntry = findEntry($.props.trip, prevEntryId);
      const cleared = removeDraft({ ...$.model, siblingAfterEntryId: "" }, zone);
      if (!prevEntry) {
        return $.set(cleared);
      }
      return $.set({
        ...cleared,
        editingEntry: {
          id: prevEntry.id,
          title: prevEntry.title,
          note: prevEntry.note ?? "",
          cursor: prevEntry.title.length,
        },
      }).run(HtmlCommand.focus(EntryTitleInputRef.at(prevEntry.id), silent));
    }

    if (atOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
      const { results } = atResultsFor($.props.trip, at, source);
      if (results.length === 0) {
        return $.model;
      }
      const step = key === KEY_ARROW_DOWN ? 1 : -1;
      const current =
        at.activeIndex >= 0 && at.activeIndex < results.length
          ? at.activeIndex
          : key === KEY_ARROW_DOWN
            ? -1
            : 0;
      const nextIndex = (current + step + results.length) % results.length;
      return $.set({ ...$.model, at: { ...at, activeIndex: nextIndex } });
    }

    if (slashOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
      const step = key === KEY_ARROW_DOWN ? 1 : -1;
      const current =
        $.model.slashIndex >= 0 && $.model.slashIndex < slashCommands.length
          ? $.model.slashIndex
          : key === KEY_ARROW_DOWN
            ? -1
            : 0;
      const nextIndex = (current + step + slashCommands.length) % slashCommands.length;
      return $.set({ ...$.model, slashIndex: nextIndex });
    }

    if (key === KEY_ENTER || (key === KEY_TAB && slashOpen)) {
      if (atOpen && key === KEY_ENTER) {
        const picked = pickedAtResult($.props.trip, at, source);
        if (picked !== undefined) {
          const outcome = resolvePickedAtOption($.props.trip, $.model, source, picked);
          const pendingActions = buildPendingCommitActions($.props.trip, $.model);
          const flushed = modelAfterPendingFlush($.model);
          const nextModel = {
            ...outcome.nextModel,
            pendingEntryCommit: flushed.pendingEntryCommit,
            pendingDayCommit: flushed.pendingDayCommit,
            editingDay: flushed.editingDay,
          };
          const actions = outcome.actions
            ? [...outcome.actions, ...pendingActions]
            : pendingActions;
          const step = $.set(nextModel);
          const emitted =
            actions.length > 0 ? step.emit(LivingOutlineEvents.Commit({ actions })) : step;
          return outcome.focusEntryId
            ? outcome.focusCursor !== undefined
              ? emitted
                  .run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent))
                  .run(
                    HtmlCommand.select(EntryTitleInputRef.at(outcome.focusEntryId), silent, {
                      start: outcome.focusCursor,
                    }),
                  )
              : emitted.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent))
            : outcome.focusCaptureZone
              ? outcome.focusCursor !== undefined
                ? emitted
                    .run(HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent))
                    .run(
                      HtmlCommand.select(CaptureInputRef.at(outcome.focusCaptureZone), silent, {
                        start: outcome.focusCursor,
                      }),
                    )
                : emitted.run(
                    HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent),
                  )
              : emitted;
        }
      }
      if (slash !== null) {
        if (slashCommands.length === 0) {
          return $.model;
        }
        const activeIndex =
          $.model.slashIndex >= 0 && $.model.slashIndex < slashCommands.length
            ? $.model.slashIndex
            : 0;
        const picked = slashCommands[activeIndex];
        const outcome = runInlineSlashCommand($.props.trip, $.model, zone, slash, picked.id);
        let step = $.set(outcome.nextModel);
        if (outcome.selectId !== undefined) {
          step = step.emit(LivingOutlineEvents.Select({ id: outcome.selectId }));
        }
        if (outcome.actions !== undefined && outcome.actions.length > 0) {
          step = step.emit(LivingOutlineEvents.Commit({ actions: outcome.actions }));
        }
        if (outcome.focusDayId !== undefined) {
          return step.run(HtmlCommand.focus(DayTitleInputRef.at(outcome.focusDayId), silent));
        }
        if (outcome.focusEntryId !== undefined) {
          return step.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent));
        }
        return step.run(
          HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone ?? zone), silent),
        );
      }
      const actions = buildCaptureActions($.props.trip, zone, draft);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const cleared = setDraft(
        {
          ...modelAfterPendingFlush($.model),
          at: atOpen ? null : $.model.at,
          siblingAfterEntryId: zone.startsWith(AFTER_ZONE_PREFIX)
            ? ""
            : $.model.siblingAfterEntryId,
        },
        zone,
        emptyDraft(),
      );
      return $.set(cleared).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    }

    return $.model;
  },

  HoveredSlashOption: ($, { index }) => {
    if ($.model.slashIndex === index) {
      return $.model;
    }
    return $.set({ ...$.model, slashIndex: index });
  },

  PickedSlashCommand: ($, { zone, id }) => {
    const draft = draftOf($.model, zone);
    const slash = detectInlineSlashQuery(draft.text, draft.cursor);
    if (slash === null) {
      return $.model;
    }
    const outcome = runInlineSlashCommand($.props.trip, $.model, zone, slash, id);
    let step = $.set(outcome.nextModel);
    if (outcome.selectId !== undefined) {
      step = step.emit(LivingOutlineEvents.Select({ id: outcome.selectId }));
    }
    if (outcome.actions !== undefined && outcome.actions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: outcome.actions }));
    }
    if (outcome.focusDayId !== undefined) {
      return step.run(HtmlCommand.focus(DayTitleInputRef.at(outcome.focusDayId), silent));
    }
    if (outcome.focusEntryId !== undefined) {
      return step.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent));
    }
    return step.run(
      HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone ?? zone), silent),
    );
  },

  SubmittedCapture: ($, { zone }) => {
    const draft = draftOf($.model, zone);
    const actions = buildCaptureActions($.props.trip, zone, draft);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const cleared = setDraft(
      {
        ...modelAfterPendingFlush($.model),
        at: $.model.at?.source === `${CAPTURE_SOURCE_PREFIX}${zone}` ? null : $.model.at,
        siblingAfterEntryId: zone.startsWith(AFTER_ZONE_PREFIX) ? "" : $.model.siblingAfterEntryId,
      },
      zone,
      emptyDraft(),
    );
    return $.set(cleared).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  ToggledCaptureSmartToken: ($, { zone, key }) => {
    const draft = draftOf($.model, zone);
    const currentKeys = draft.dismissedTokenKeys ?? [];
    const nextKeys = currentKeys.includes(key)
      ? currentKeys.filter((candidate) => candidate !== key)
      : [...currentKeys, key];
    const next: CaptureDraft = { ...draft, dismissedTokenKeys: nextKeys };
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set(setDraft(modelAfterPendingFlush($.model), zone, next));
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
  },

  ClearedCapturePlace: ($, { zone }) => {
    const draft = draftOf($.model, zone);
    return $.set(
      setDraft($.model, zone, {
        ...draft,
        placeId: "",
        pendingPlace: null,
      }),
    );
  },

  ClearedCaptureKind: ($, { zone }) => {
    const draft = draftOf($.model, zone);
    return $.set(
      setDraft($.model, zone, {
        ...draft,
        captureKind: undefined,
      }),
    );
  },

  AppliedCaptureSuggestion: ($, { zone, kind, value }) => {
    const draft = draftOf($.model, zone);
    const next = applySuggestionToDraft($.props.trip, draft, kind, value);
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set(setDraft(modelAfterPendingFlush($.model), zone, next));
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
  },

  AppliedEntrySuggestion: ($, { entryId, kind, value }) => {
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    const actions = buildEntrySuggestionActions($.props.trip, entry, kind, value);
    if (actions === null) {
      return $.model;
    }
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model))).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  AppliedMapUrlToCapture: ($, { zone }) => {
    const draft = draftOf($.model, zone);
    const parsed = parseMapUrl(draft.text);
    if (parsed === null) {
      return $.model;
    }
    const label = parsed.label ?? formatCoords(parsed.lat, parsed.lon);
    const cleaned = stripUrlOrCoords(draft.text);
    const nextText = cleaned !== "" ? cleaned : label;
    const pendingPlace: PendingPlace = {
      name: label,
      address: "",
      lat: parsed.lat,
      lon: parsed.lon,
    };
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    let step = $.set(
      setDraft(modelAfterPendingFlush($.model), zone, {
        ...draft,
        text: nextText,
        cursor: nextText.length,
        placeId: "",
        pendingPlace,
      }),
    );
    if (pendingActions.length > 0) {
      step = step.emit(LivingOutlineEvents.Commit({ actions: pendingActions }));
    }
    return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
  },

  AppliedMapUrlToEntry: ($, { entryId }) => {
    const entry = findEntry($.props.trip, entryId);
    if (!entry) {
      return $.model;
    }
    const editingText =
      $.model.editingEntry?.id === entryId ? $.model.editingEntry.title : entry.title;
    const parsed = parseMapUrl(editingText);
    if (parsed === null) {
      return $.model;
    }
    const label = parsed.label ?? formatCoords(parsed.lat, parsed.lon);
    const cleaned = stripUrlOrCoords(editingText);
    const nextTitle = cleaned !== "" ? cleaned : label;
    const forbidden = usedIds($.props.trip);
    const placeId = allocateId(forbidden);
    const actions: Action[] = [
      {
        op: "place.add",
        place: {
          id: placeId,
          name: label,
          lat: parsed.lat,
          lon: parsed.lon,
        },
      },
      {
        op: "entry.edit",
        id: entry.id,
        fields: {
          title: nextTitle,
          placeId,
          kind: entry.kind === NOTE_KIND ? VISIT_KIND : entry.kind,
        },
      },
    ];
    const nextEditing =
      $.model.editingEntry?.id === entryId
        ? {
            ...$.model.editingEntry,
            title: nextTitle,
            cursor: nextTitle.length,
          }
        : $.model.editingEntry;
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    return $.set({
      ...modelAfterPendingFlush($.model),
      editingEntry: nextEditing,
    }).emit(
      LivingOutlineEvents.Commit({
        actions: [...actions, ...pendingActions],
      }),
    );
  },

  HoveredAtOption: ($, { index }) => {
    if ($.model.at === null || $.model.at.activeIndex === index) {
      return $.model;
    }
    return $.set({ ...$.model, at: { ...$.model.at, activeIndex: index } });
  },

  PickedAtOption: ($, { source, result }) => {
    const outcome = resolvePickedAtOption($.props.trip, $.model, source, result);
    const pendingActions = buildPendingCommitActions($.props.trip, $.model);
    const flushed = modelAfterPendingFlush($.model);
    const nextModel = {
      ...outcome.nextModel,
      pendingEntryCommit: flushed.pendingEntryCommit,
      pendingDayCommit: flushed.pendingDayCommit,
      editingDay: flushed.editingDay,
    };
    const step = $.set(nextModel);
    const actions = outcome.actions ? [...outcome.actions, ...pendingActions] : pendingActions;
    const emitted = actions.length > 0 ? step.emit(LivingOutlineEvents.Commit({ actions })) : step;
    return outcome.focusEntryId
      ? outcome.focusCursor !== undefined
        ? emitted.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent)).run(
            HtmlCommand.select(EntryTitleInputRef.at(outcome.focusEntryId), silent, {
              start: outcome.focusCursor,
            }),
          )
        : emitted.run(HtmlCommand.focus(EntryTitleInputRef.at(outcome.focusEntryId), silent))
      : outcome.focusCaptureZone
        ? outcome.focusCursor !== undefined
          ? emitted
              .run(HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent))
              .run(
                HtmlCommand.select(CaptureInputRef.at(outcome.focusCaptureZone), silent, {
                  start: outcome.focusCursor,
                }),
              )
          : emitted.run(HtmlCommand.focus(CaptureInputRef.at(outcome.focusCaptureZone), silent))
        : emitted;
  },

  RequestedPhotonSearch: ($, { source }) => {
    const at = $.model.at;
    if (at === null || at.source !== source) {
      return $.model;
    }
    const query = at.query.trim();
    if (query === "") {
      return $.model;
    }
    if (at.remote._tag === "Loading" && at.remote.query === query) {
      return $.model;
    }
    return $.set({
      ...$.model,
      at: { ...at, remote: RemoteStateSchema.Loading({ query }) },
    }).run(SearchPhoton.make({ query }));
  },

  SucceededPhoton: ($, { query, results }) => {
    const at = $.model.at;
    if (at === null || at.remote._tag !== "Loading" || at.remote.query !== query) {
      return $.model;
    }
    return $.set({
      ...$.model,
      at: {
        ...at,
        remote: RemoteStateSchema.Loaded({ query, results }),
      },
    });
  },

  FailedPhoton: ($, { query, message }) => {
    const at = $.model.at;
    if (at === null || at.remote._tag !== "Loading" || at.remote.query !== query) {
      return $.model;
    }
    return $.set({
      ...$.model,
      at: {
        ...at,
        remote: RemoteStateSchema.Failed({ query, message }),
      },
    });
  },

  ClosedAtMenu: ($, { source }) => {
    if ($.model.at === null || $.model.at.source !== source) {
      return $.model;
    }
    return $.set({ ...$.model, at: null });
  },

  ClickedAcceptProposal: ($, { proposalId }) =>
    $.set($.model).emit(LivingOutlineEvents.AcceptProposal({ proposalId })),

  ClickedPreviewProposal: ($, { proposalId }) =>
    $.set($.model).emit(LivingOutlineEvents.PreviewProposal({ proposalId })),

  ClickedTryProposalOnBranch: ($, { proposalId }) =>
    $.set($.model).emit(LivingOutlineEvents.TryProposalOnBranch({ proposalId })),

  ClickedDismissProposal: ($, { proposalId }) =>
    $.set($.model).emit(LivingOutlineEvents.DismissProposal({ proposalId })),

  ClickedOptimizeRoute: ($, { dayId }) =>
    $.set($.model).emit(LivingOutlineEvents.OptimizeRoute({ dayId })),

  ClickedOpenQuickImport: ($, payload) =>
    $.set($.model).emit(LivingOutlineEvents.OpenQuickImport(payload)),

  ActiveScrollDayChanged: ($, { dayId }) =>
    $.set($.model).emit(LivingOutlineEvents.ActiveScrollDay({ dayId })),

  HoveredEntry: ($, { entryId }) =>
    $.set($.model).emit(LivingOutlineEvents.HoverEntry({ entryId })),

  ClickedOpenBudget: ($) => $.set($.model).emit(LivingOutlineEvents.OpenBudget()),

  ClickedOpenFormula: ($, { dayId }) =>
    $.set($.model).emit(LivingOutlineEvents.OpenFormula({ dayId })),

  ClickedOpenDayJump: ($) => $.set($.model).emit(LivingOutlineEvents.OpenDayJump()),

  ClickedVoteOption: ($, { entryId, vote }) =>
    $.set($.model).emit(LivingOutlineEvents.VoteOption({ entryId, vote })),
});
