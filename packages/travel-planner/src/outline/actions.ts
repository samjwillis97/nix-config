import {
  daySummary,
  formatCost,
  isActiveEntry,
  parseCostMinor,
  resolveEntryCost,
} from "../model.ts";
import { initialEditableLineText, reconcileLivingLineEdit } from "../livingLine.ts";
import { reconcilePlaceIdFromText } from "../mentions.ts";
import { inferCaptureKind, type ParsedMapUrl, type Suggestion } from "../recognize.ts";
import { parseInlineCost, stripInlineCost } from "../smartTime.ts";
import type { Action, Day, Entry, Id, Kind, Place, Trip } from "../types.ts";
import { formatCoords, formatDuration } from "./display.ts";
import {
  allocateId,
  descendantEntriesOf,
  findDay,
  findEntry,
  findPlace,
  isBucketDay,
  parseZoneTarget,
  siblingsOf,
  smartForDraft,
  usedIds,
} from "./helpers.ts";
import {
  DROP_POSITION_AFTER,
  DROP_ZONE_DAY,
  DROP_ZONE_DAY_IDEAS,
  DROP_ZONE_GROUP,
  DROP_ZONE_LOOSE,
  DROP_ZONE_ROW,
  GROUP_KIND,
  MISSING_FX_RATE_PREFIX,
  MISSING_FX_RATE_SUFFIX,
  NOTE_KIND,
  NO_DAY_VALUE,
  TIME_PATTERN,
  TRANSIT_MODE_OPTIONS,
  VISIT_KIND,
  type CaptureDraft,
  type DropPosition,
  type DropZone,
  type IdeaMode,
  type LivingOutlineModel,
  type PendingEntryCommit,
} from "./types.ts";

export function buildCaptureActions(
  trip: Trip,
  zone: string,
  draft: CaptureDraft,
): Action[] | null {
  const target = parseZoneTarget(trip, zone);
  if (target === null) {
    return null;
  }
  const smart = smartForDraft(draft);
  const trimmed = draft.text.trim();
  const fallbackTitle =
    draft.pendingPlace?.name ?? findPlace(trip, draft.placeId || undefined)?.name ?? "";
  const rawTitle = trimmed !== "" ? trimmed : fallbackTitle;
  if (rawTitle === "") {
    return null;
  }

  const smartTime = draft.time === "" && smart.time !== undefined ? smart.time : undefined;
  const smartEndTime = smartTime !== undefined ? smart.endTime : undefined;
  const smartDurationMin =
    draft.durationMin === null && smart.durationMin !== undefined ? smart.durationMin : undefined;

  const inlineCost = parseInlineCost(rawTitle);
  let captureCostMinor: number | undefined;
  let captureCostCurrency: string | undefined;
  let title = rawTitle;
  if (draft.costMinor !== null) {
    captureCostMinor = draft.costMinor;
    captureCostCurrency =
      draft.costCurrency !== undefined && draft.costCurrency !== ""
        ? draft.costCurrency
        : trip.currency;
    if (
      inlineCost !== null &&
      inlineCost.costMinor === captureCostMinor &&
      inlineCost.costCurrency === captureCostCurrency
    ) {
      const stripped = stripInlineCost(rawTitle, inlineCost);
      if (stripped !== "") {
        title = stripped;
      }
    }
  } else if (inlineCost !== null) {
    captureCostMinor = inlineCost.costMinor;
    captureCostCurrency = inlineCost.costCurrency;
    const stripped = stripInlineCost(rawTitle, inlineCost);
    if (stripped !== "") {
      title = stripped;
    }
  }

  const forbidden = usedIds(trip);
  const actions: Action[] = [];
  let placeId: Id | undefined = draft.placeId !== "" ? draft.placeId : undefined;

  if (placeId === undefined && draft.pendingPlace !== null) {
    const newPlaceId = allocateId(forbidden);
    const place: Place = {
      id: newPlaceId,
      name: draft.pendingPlace.name,
      lat: draft.pendingPlace.lat,
      lon: draft.pendingPlace.lon,
    };
    if (draft.pendingPlace.address !== "") {
      place.address = draft.pendingPlace.address;
    }
    actions.push({ op: "place.add", place });
    placeId = newPlaceId;
  }

  // Load a linked place from an inline @Place mention when no answer was picked from the menu.
  if (placeId === undefined) {
    placeId = reconcilePlaceIdFromText(title, trip.places);
  }

  // Respect explicit slash-command kind first, then infer stay or transit leg from phrasing.
  const inferred = inferCaptureKind(title);
  const promotedKind: Kind =
    draft.captureKind !== undefined
      ? draft.captureKind
      : inferred !== null
        ? inferred.kind
        : placeId !== undefined ||
            draft.time !== "" ||
            smart.date !== undefined ||
            smartTime !== undefined ||
            draft.durationMin !== null ||
            smartDurationMin !== undefined
          ? VISIT_KIND
          : NOTE_KIND;
  const resolvedMode =
    promotedKind === "leg" ? (inferred?.kind === "leg" ? inferred.mode : "train") : undefined;

  if (draft.asGroup && !target.isOption) {
    const groupId = allocateId(forbidden);
    const firstOptionId = allocateId(forbidden);
    const group: Entry = {
      id: groupId,
      kind: GROUP_KIND,
      title,
      activeOptionId: firstOptionId,
    };
    if (target.dayId !== undefined) {
      group.dayId = target.dayId;
    }
    if (target.parentId !== undefined) {
      group.parentId = target.parentId;
    }
    if (target.isIdea === true && target.parentId === undefined) {
      group.isIdea = true;
    }
    const firstOption: Entry = {
      id: firstOptionId,
      kind: promotedKind,
      title,
      parentId: groupId,
    };
    if (resolvedMode !== undefined) {
      firstOption.mode = resolvedMode;
    }
    if (target.dayId !== undefined) {
      firstOption.dayId = target.dayId;
    }
    if (placeId !== undefined) {
      firstOption.placeId = placeId;
    }
    if (smart.date !== undefined) {
      firstOption.date = smart.date;
    }
    if (draft.time !== "") {
      firstOption.time = draft.time;
    } else if (smartTime !== undefined) {
      firstOption.time = smartTime;
      if (smartEndTime !== undefined) {
        firstOption.endTime = smartEndTime;
      }
    }
    if (draft.softTime !== "") {
      firstOption.softTime = draft.softTime;
    }
    if (draft.durationMin !== null) {
      firstOption.durationMin = draft.durationMin;
    } else if (smartDurationMin !== undefined) {
      firstOption.durationMin = smartDurationMin;
    }
    if (captureCostMinor !== undefined) {
      firstOption.costMinor = captureCostMinor;
      if (captureCostCurrency !== undefined) {
        firstOption.costCurrency = captureCostCurrency;
      }
    }
    if (draft.booked) {
      firstOption.booked = true;
    }
    actions.push(
      target.beforeId !== undefined
        ? { op: "entry.add", entry: group, beforeId: target.beforeId }
        : { op: "entry.add", entry: group },
    );
    actions.push({ op: "entry.add", entry: firstOption });
    return actions;
  }

  const entry: Entry = {
    id: allocateId(forbidden),
    kind: promotedKind,
    title,
  };
  if (resolvedMode !== undefined) {
    entry.mode = resolvedMode;
  }
  if (target.dayId !== undefined) {
    entry.dayId = target.dayId;
  }
  if (target.parentId !== undefined) {
    entry.parentId = target.parentId;
  }
  if (target.isIdea === true && target.parentId === undefined) {
    entry.isIdea = true;
  }
  if (placeId !== undefined) {
    entry.placeId = placeId;
  }
  if (smart.date !== undefined) {
    entry.date = smart.date;
  }
  if (draft.time !== "") {
    entry.time = draft.time;
  } else if (smartTime !== undefined) {
    entry.time = smartTime;
    if (smartEndTime !== undefined) {
      entry.endTime = smartEndTime;
    }
  }
  if (draft.softTime !== "") {
    entry.softTime = draft.softTime;
  }
  if (draft.durationMin !== null) {
    entry.durationMin = draft.durationMin;
  } else if (smartDurationMin !== undefined) {
    entry.durationMin = smartDurationMin;
  }
  if (captureCostMinor !== undefined) {
    entry.costMinor = captureCostMinor;
    if (captureCostCurrency !== undefined) {
      entry.costCurrency = captureCostCurrency;
    }
  }
  if (draft.booked) {
    entry.booked = true;
  }
  actions.push(
    target.beforeId !== undefined
      ? { op: "entry.add", entry, beforeId: target.beforeId }
      : { op: "entry.add", entry },
  );
  return actions;
}

// Day-root entries render scheduled and idea lists separately, so reordering follows that split.
export function reorderableSiblingsOf(trip: Trip, entry: Entry): Entry[] {
  const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
  const day = entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
  const splitIdeaLists = day !== undefined && !isBucketDay(day) && entry.parentId === undefined;
  if (!splitIdeaLists) {
    return siblings;
  }
  const wantsIdea = entry.isIdea === true;
  return siblings.filter((candidate) => (candidate.isIdea === true) === wantsIdea);
}

export function buildReorderEntryActions(
  trip: Trip,
  entry: Entry,
  direction: number,
): Action[] | null {
  const siblings = reorderableSiblingsOf(trip, entry);
  const index = siblings.findIndex((item) => item.id === entry.id);
  if (index === -1) {
    return null;
  }
  if (direction < 0) {
    if (index === 0) {
      return null;
    }
    const target = siblings[index - 1];
    return [
      {
        op: "entry.move",
        id: entry.id,
        dayId: entry.dayId,
        parentId: entry.parentId,
        beforeId: target.id,
      },
    ];
  }
  if (index >= siblings.length - 1) {
    return null;
  }
  const afterNext = siblings[index + 2];
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: entry.dayId,
      parentId: entry.parentId,
      beforeId: afterNext?.id,
    },
  ];
}

export function buildIndentEntryActions(trip: Trip, entry: Entry): Action[] | null {
  const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
  const index = siblings.findIndex((item) => item.id === entry.id);
  if (index <= 0) {
    return null;
  }
  const prevSibling = siblings[index - 1];
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: prevSibling.dayId,
      parentId: prevSibling.id,
    },
  ];
}

export function buildOutdentEntryActions(trip: Trip, entry: Entry): Action[] | null {
  if (entry.parentId === undefined) {
    return null;
  }
  const parent = findEntry(trip, entry.parentId);
  if (!parent) {
    return null;
  }
  const parentSiblings = siblingsOf(trip, parent.dayId, parent.parentId);
  const parentIndex = parentSiblings.findIndex((item) => item.id === parent.id);
  const afterParent = parentIndex >= 0 ? parentSiblings[parentIndex + 1] : undefined;
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: parent.dayId,
      parentId: parent.parentId,
      beforeId: afterParent?.id,
    },
  ];
}

interface EntryDestination {
  dayId?: Id;
  parentId?: Id;
  beforeId?: Id;
  idea: IdeaMode;
  promoteNote: boolean;
  reorder?: boolean;
}

function isEntryWithin(trip: Trip, ancestorId: Id, candidateId: Id): boolean {
  if (ancestorId === candidateId) {
    return true;
  }
  return descendantEntriesOf(trip, ancestorId).some((descendant) => descendant.id === candidateId);
}

function siblingAfterId(trip: Trip, target: Entry, draggedId: Id): Id | undefined {
  const siblings = siblingsOf(trip, target.dayId, target.parentId);
  const index = siblings.findIndex((item) => item.id === target.id);
  if (index < 0) {
    return undefined;
  }
  for (let nextIndex = index + 1; nextIndex < siblings.length; nextIndex += 1) {
    const candidate = siblings[nextIndex];
    if (candidate.id !== draggedId) {
      return candidate.id;
    }
  }
  return undefined;
}

function buildEntryDestinationActions(
  trip: Trip,
  entry: Entry,
  destination: EntryDestination,
): Action[] | null {
  if (destination.dayId !== undefined && findDay(trip, destination.dayId) === undefined) {
    return null;
  }
  if (destination.parentId !== undefined) {
    const parent = findEntry(trip, destination.parentId);
    if (!parent) {
      return null;
    }
    if (isEntryWithin(trip, entry.id, parent.id)) {
      return null;
    }
    if ((parent.dayId ?? undefined) !== (destination.dayId ?? undefined)) {
      return null;
    }
  }
  if (destination.beforeId !== undefined) {
    if (destination.beforeId === entry.id) {
      return null;
    }
    const before = findEntry(trip, destination.beforeId);
    if (!before) {
      return null;
    }
    if (
      (before.dayId ?? undefined) !== (destination.dayId ?? undefined) ||
      (before.parentId ?? undefined) !== (destination.parentId ?? undefined)
    ) {
      return null;
    }
    if (isEntryWithin(trip, entry.id, before.id)) {
      return null;
    }
  }

  const actions: Action[] = [];
  const placementChanged =
    (entry.dayId ?? undefined) !== (destination.dayId ?? undefined) ||
    (entry.parentId ?? undefined) !== (destination.parentId ?? undefined) ||
    destination.beforeId !== undefined ||
    destination.reorder === true;
  if (placementChanged) {
    const moveAction: Extract<Action, { op: "entry.move" }> = {
      op: "entry.move",
      id: entry.id,
      dayId: destination.dayId,
      parentId: destination.parentId,
    };
    if (destination.beforeId !== undefined) {
      moveAction.beforeId = destination.beforeId;
    }
    actions.push(moveAction);
  }

  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {};
  let editChanged = false;
  if (destination.idea === "idea" && entry.isIdea !== true) {
    fields.isIdea = true;
    editChanged = true;
  }
  if (destination.idea === "scheduled" && entry.isIdea === true) {
    fields.isIdea = undefined;
    editChanged = true;
  }
  if (destination.promoteNote && entry.kind === NOTE_KIND) {
    fields.kind = VISIT_KIND;
    editChanged = true;
  }
  if (editChanged) {
    actions.push({ op: "entry.edit", id: entry.id, fields });
  }
  return actions.length > 0 ? actions : null;
}

export function buildMoveEntryToDayIdeasActions(
  trip: Trip,
  entry: Entry,
  dayId: Id,
): Action[] | null {
  if (findDay(trip, dayId) === undefined) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId,
    parentId: undefined,
    idea: "idea",
    promoteNote: false,
  });
}

export function buildScheduledEntryActions(trip: Trip, entry: Entry, dayId: Id): Action[] | null {
  const day = findDay(trip, dayId);
  if (day === undefined || isBucketDay(day)) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId: day.id,
    parentId: undefined,
    idea: "scheduled",
    promoteNote: true,
  });
}

export function buildMoveEntryToLooseActions(trip: Trip, entry: Entry): Action[] | null {
  return buildEntryDestinationActions(trip, entry, {
    dayId: undefined,
    parentId: undefined,
    idea: "scheduled",
    promoteNote: false,
  });
}

export function buildMakeEntryIdeaActions(trip: Trip, entry: Entry): Action[] | null {
  return buildEntryDestinationActions(trip, entry, {
    dayId: entry.dayId,
    parentId: undefined,
    idea: "idea",
    promoteNote: false,
  });
}

export function buildDropActions(
  trip: Trip,
  entry: Entry,
  zone: DropZone,
  targetId: Id,
  position: DropPosition,
): Action[] | null {
  switch (zone) {
    case DROP_ZONE_ROW: {
      const target = findEntry(trip, targetId);
      if (target === undefined || target.id === entry.id) {
        return null;
      }
      const beforeId =
        position === DROP_POSITION_AFTER ? siblingAfterId(trip, target, entry.id) : target.id;
      if (beforeId === entry.id) {
        return null;
      }
      const targetDay = target.dayId !== undefined ? findDay(trip, target.dayId) : undefined;
      const bucketTarget = targetDay !== undefined && isBucketDay(targetDay);
      const idea: IdeaMode =
        target.parentId !== undefined
          ? "scheduled"
          : bucketTarget || target.isIdea === true
            ? "idea"
            : "scheduled";
      const promoteNote =
        target.dayId !== undefined &&
        target.parentId === undefined &&
        !bucketTarget &&
        target.isIdea !== true;
      return buildEntryDestinationActions(trip, entry, {
        dayId: target.dayId,
        parentId: target.parentId,
        beforeId,
        idea,
        promoteNote,
        reorder: true,
      });
    }
    case DROP_ZONE_DAY: {
      const day = findDay(trip, targetId);
      if (day === undefined) {
        return null;
      }
      const bucket = isBucketDay(day);
      return buildEntryDestinationActions(trip, entry, {
        dayId: day.id,
        parentId: undefined,
        idea: bucket ? "idea" : "scheduled",
        promoteNote: !bucket,
        reorder: true,
      });
    }
    case DROP_ZONE_DAY_IDEAS: {
      if (findDay(trip, targetId) === undefined) {
        return null;
      }
      return buildEntryDestinationActions(trip, entry, {
        dayId: targetId,
        parentId: undefined,
        idea: "idea",
        promoteNote: false,
        reorder: true,
      });
    }
    case DROP_ZONE_LOOSE:
      return buildEntryDestinationActions(trip, entry, {
        dayId: undefined,
        parentId: undefined,
        idea: "scheduled",
        promoteNote: false,
        reorder: true,
      });
    case DROP_ZONE_GROUP: {
      const group = findEntry(trip, targetId);
      if (
        group === undefined ||
        group.kind !== GROUP_KIND ||
        isEntryWithin(trip, entry.id, group.id)
      ) {
        return null;
      }
      return buildEntryDestinationActions(trip, entry, {
        dayId: group.dayId,
        parentId: group.id,
        idea: "scheduled",
        promoteNote: false,
        reorder: true,
      });
    }
  }
}

export function buildMoveEntryToScopeActions(
  trip: Trip,
  entry: Entry,
  rawDayId: string,
): Action[] | null {
  const nextDayId = rawDayId === NO_DAY_VALUE ? undefined : rawDayId;
  if ((entry.dayId ?? undefined) === nextDayId && entry.parentId === undefined) {
    return null;
  }
  if (nextDayId === undefined) {
    return buildMoveEntryToLooseActions(trip, entry);
  }
  const targetDay = findDay(trip, nextDayId);
  if (targetDay === undefined) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId: nextDayId,
    parentId: undefined,
    idea: "unchanged",
    promoteNote: !isBucketDay(targetDay) && entry.kind === NOTE_KIND,
  });
}

export function buildMoveDayActions(trip: Trip, dayId: Id, direction: number): Action[] | null {
  const index = trip.days.findIndex((day) => day.id === dayId);
  if (index === -1) {
    return null;
  }
  if (direction < 0) {
    if (index === 0) {
      return null;
    }
    return [{ op: "day.move", id: dayId, beforeId: trip.days[index - 1].id }];
  }
  if (index >= trip.days.length - 1) {
    return null;
  }
  const afterNext = trip.days[index + 2];
  return [{ op: "day.move", id: dayId, beforeId: afterNext?.id }];
}

export function costDeltaForOption(
  trip: Trip,
  child: Entry,
  active: Entry | undefined,
): { label: string; isCheaper: boolean; isPricier: boolean } | null {
  if (active === undefined || child.id === active.id) {
    return null;
  }
  // Compare only when both options carry a cost, never treating an empty side as zero.
  if (child.costMinor === undefined || active.costMinor === undefined) {
    return null;
  }
  const childResolved = resolveEntryCost(trip, child);
  const activeResolved = resolveEntryCost(trip, active);
  if (childResolved.baseMinor === null) {
    return {
      label: `${MISSING_FX_RATE_PREFIX}${childResolved.currency}${MISSING_FX_RATE_SUFFIX}`,
      isCheaper: false,
      isPricier: false,
    };
  }
  if (activeResolved.baseMinor === null) {
    return {
      label: `${MISSING_FX_RATE_PREFIX}${activeResolved.currency}${MISSING_FX_RATE_SUFFIX}`,
      isCheaper: false,
      isPricier: false,
    };
  }
  const delta = childResolved.baseMinor - activeResolved.baseMinor;
  if (delta === 0) {
    return null;
  }
  const formatted = formatCost(trip, Math.abs(delta));
  return {
    label: delta > 0 ? `+${formatted} vs selected` : `-${formatted} vs selected`,
    isCheaper: delta < 0,
    isPricier: delta > 0,
  };
}

export function resolveScope(
  trip: Trip,
  scopeId: string,
): { kind: "all" } | { kind: "day"; day: Day } | { kind: "entry"; entry: Entry; day?: Day } {
  if (scopeId === "") {
    return { kind: "all" };
  }
  const day = findDay(trip, scopeId);
  if (day !== undefined) {
    return { kind: "day", day };
  }
  const entry = findEntry(trip, scopeId);
  if (entry !== undefined) {
    const parentDay = entry.dayId ? findDay(trip, entry.dayId) : undefined;
    return { kind: "entry", entry, day: parentDay };
  }
  return { kind: "all" };
}

export function isEntryInScope(
  trip: Trip,
  scope: ReturnType<typeof resolveScope>,
  entry: Entry,
): boolean {
  if (scope.kind === "all") {
    return true;
  }
  if (scope.kind === "day") {
    return entry.dayId === scope.day.id;
  }
  let current: Entry | undefined = entry;
  const seen = new Set<Id>();
  while (current !== undefined && !seen.has(current.id)) {
    if (current.id === scope.entry.id) {
      return true;
    }
    seen.add(current.id);
    current = current.parentId !== undefined ? findEntry(trip, current.parentId) : undefined;
  }
  return false;
}

export function applySuggestionToDraft(
  trip: Trip,
  draft: CaptureDraft,
  kind: Suggestion["kind"],
  value: string,
): CaptureDraft {
  const next: CaptureDraft = {
    ...draft,
    dismissed: draft.dismissed.includes(kind) ? draft.dismissed : [...draft.dismissed, kind],
  };
  switch (kind) {
    case "time":
      return { ...next, time: value };
    case "softTime":
      return { ...next, softTime: value };
    case "duration": {
      const minutes = Number(value);
      return Number.isSafeInteger(minutes) && minutes > 0
        ? { ...next, durationMin: minutes }
        : next;
    }
    case "cost": {
      const [currencyRaw, amountRaw = ""] = value.split("|");
      const currency = currencyRaw || trip.currency;
      const parsed = parseCostMinor(amountRaw, currency);
      return parsed.value !== undefined
        ? { ...next, costMinor: parsed.value, costCurrency: currency }
        : next;
    }
    case "booked":
      return { ...next, booked: true };
    case "hedge":
      return { ...next, asGroup: true };
  }
}

export function buildEntrySuggestionActions(
  trip: Trip,
  entry: Entry,
  kind: Suggestion["kind"],
  value: string,
): Action[] | null {
  switch (kind) {
    case "time":
      return [
        {
          op: "entry.edit",
          id: entry.id,
          fields: entry.kind === NOTE_KIND ? { time: value, kind: VISIT_KIND } : { time: value },
        },
      ];
    case "softTime":
      return [{ op: "entry.edit", id: entry.id, fields: { softTime: value } }];
    case "duration": {
      const minutes = Number(value);
      if (!Number.isSafeInteger(minutes) || minutes <= 0) {
        return null;
      }
      return [{ op: "entry.edit", id: entry.id, fields: { durationMin: minutes } }];
    }
    case "cost": {
      const [currencyRaw, amountRaw = ""] = value.split("|");
      const currency = currencyRaw || trip.currency;
      const parsed = parseCostMinor(amountRaw, currency);
      if (parsed.value === undefined) {
        return null;
      }
      return [
        {
          op: "entry.edit",
          id: entry.id,
          fields: { costMinor: parsed.value, costCurrency: currency },
        },
      ];
    }
    case "booked":
      return [{ op: "entry.edit", id: entry.id, fields: { booked: true } }];
    case "hedge": {
      // Wrap an entry inside a new option group so the user can compare alternatives.
      const forbidden = usedIds(trip);
      const groupId = allocateId(forbidden);
      const altId = allocateId(forbidden);
      const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
      const index = siblings.findIndex((item) => item.id === entry.id);
      const nextSibling = index >= 0 ? siblings[index + 1] : undefined;
      const group: Entry = {
        id: groupId,
        kind: GROUP_KIND,
        title: `${entry.title} options`,
        activeOptionId: entry.id,
      };
      if (entry.dayId !== undefined) {
        group.dayId = entry.dayId;
      }
      if (entry.parentId !== undefined) {
        group.parentId = entry.parentId;
      }
      const alternative: Entry = {
        id: altId,
        kind: NOTE_KIND,
        title: "Alternative plan",
        parentId: groupId,
      };
      if (entry.dayId !== undefined) {
        alternative.dayId = entry.dayId;
      }
      return [
        nextSibling !== undefined
          ? { op: "entry.add", entry: group, beforeId: nextSibling.id }
          : { op: "entry.add", entry: group },
        {
          op: "entry.move",
          id: entry.id,
          dayId: entry.dayId,
          parentId: groupId,
        },
        { op: "entry.add", entry: alternative },
      ];
    }
  }
}

// Reconciles a committed inline entry title with place, smart time, duration, and date fields.
export function reconcileEntryTitleFields(
  trip: Trip,
  entry: Entry,
  title: string,
  referenceDate: Date,
): {
  fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">>;
  changed: boolean;
} {
  const trimmed = title.trim();
  if (trimmed === "") {
    return { fields: {}, changed: false };
  }
  const result = reconcileLivingLineEdit(entry, trimmed, trip.places, {
    referenceDate,
    inlinePlaceShown: initialEditableLineText(entry, trip.places) !== entry.title,
  });
  const fields = { ...result.fields };
  const inlineCost = parseInlineCost(trimmed);
  if (
    inlineCost !== null &&
    (fields.costMinor === inlineCost.costMinor || entry.costMinor === inlineCost.costMinor) &&
    (fields.costCurrency === inlineCost.costCurrency ||
      entry.costCurrency === inlineCost.costCurrency)
  ) {
    const stripped = stripInlineCost(trimmed, inlineCost);
    if (stripped !== "") {
      if (stripped !== entry.title) {
        fields.title = stripped;
      } else {
        delete fields.title;
      }
    }
  }
  const changed = Object.keys(fields).length > 0;
  return { fields, changed };
}

export function entryEditActionFromValues(
  trip: Trip,
  id: string,
  title: string,
  note: string,
): Action | null {
  const entry = findEntry(trip, id);
  if (entry === undefined) {
    return null;
  }
  const titleResult = reconcileEntryTitleFields(trip, entry, title, new Date());
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
    ...titleResult.fields,
  };
  let changed = titleResult.changed;
  const nextNote = note.trim();
  if (nextNote !== (entry.note ?? "").trim()) {
    fields.note = nextNote === "" ? undefined : nextNote;
    changed = true;
  }
  return changed ? { op: "entry.edit", id: entry.id, fields } : null;
}

function dayEditActionFromTitle(trip: Trip, id: string, title: string): Action | null {
  const day = findDay(trip, id);
  const nextTitle = title.trim();
  if (day === undefined || nextTitle === "" || nextTitle === day.title) {
    return null;
  }
  return { op: "day.edit", id: day.id, fields: { title: nextTitle } };
}

export function buildPendingCommitActions(trip: Trip, model: LivingOutlineModel): Action[] {
  const actions: Action[] = [];
  const pendingEntry = model.pendingEntryCommit;

  // Flush an inline entry title/note edit captured when the input lost focus.
  if (pendingEntry !== null) {
    const action = entryEditActionFromValues(
      trip,
      pendingEntry.id,
      pendingEntry.title,
      pendingEntry.note,
    );
    if (action !== null) {
      actions.push(action);
    }
  }

  // Flush an inline day title edit captured when the input lost focus.
  const pendingDay = model.pendingDayCommit;
  if (pendingDay !== null) {
    const action = dayEditActionFromTitle(trip, pendingDay.id, pendingDay.title);
    if (action !== null) {
      actions.push(action);
    }
  }

  return actions;
}

// Commits whichever inline title/note editor is still open (used when a title click skips blur).
export function buildActiveEditActions(trip: Trip, model: LivingOutlineModel): Action[] {
  const actions: Action[] = [];
  if (model.editingEntry !== null) {
    const action = entryEditActionFromValues(
      trip,
      model.editingEntry.id,
      model.editingEntry.title,
      model.editingEntry.note,
    );
    if (action !== null) {
      actions.push(action);
    }
  }
  if (model.editingDay !== null) {
    const action = dayEditActionFromTitle(trip, model.editingDay.id, model.editingDay.title);
    if (action !== null) {
      actions.push(action);
    }
  }
  return actions;
}

export function modelAfterPendingFlush(model: LivingOutlineModel): LivingOutlineModel {
  const pendingDay = model.pendingDayCommit;
  return {
    ...model,
    pendingDayCommit: null,
    pendingEntryCommit: null,
    editingDay:
      pendingDay !== null && model.editingDay?.id === pendingDay.id ? null : model.editingDay,
  };
}

// Closes whichever row action strip is open without touching other model fields.
export function modelWithActionsClosed(model: LivingOutlineModel): LivingOutlineModel {
  if (model.openActionsEntryId === "") {
    return model;
  }
  return { ...model, openActionsEntryId: "" };
}

export function entryWithPendingEdit(entry: Entry, pending: PendingEntryCommit): Entry {
  const next: Entry = { ...entry };
  const nextTitle = pending.title.trim();
  if (nextTitle !== "" && nextTitle !== entry.title) {
    next.title = nextTitle;
  }
  const nextNote = pending.note.trim();
  if (nextNote !== (entry.note ?? "").trim()) {
    if (nextNote === "") {
      delete next.note;
    } else {
      next.note = nextNote;
    }
  }
  return next;
}

export function dayMarginalia(trip: Trip, day: Day): { text: string; warnings: string[] } {
  if (isBucketDay(day)) {
    const count = trip.entries.filter(
      (entry) => entry.dayId === day.id && entry.kind !== GROUP_KIND && isActiveEntry(trip, entry),
    ).length;
    return {
      text: count === 1 ? "1 item" : `${count} items`,
      warnings: [],
    };
  }
  const summary = daySummary(trip, day.id);
  let stopCount = 0;
  let noteCount = 0;
  let ideaCount = 0;
  for (const entry of trip.entries) {
    if (entry.dayId !== day.id || !isActiveEntry(trip, entry)) {
      continue;
    }
    // Option-group containers are not stops, notes, or ideas themselves; their active option is counted below.
    if (entry.kind === GROUP_KIND) {
      continue;
    }
    if (entry.isIdea === true) {
      ideaCount += 1;
      continue;
    }
    if (entry.kind === NOTE_KIND) {
      noteCount += 1;
      continue;
    }
    stopCount += 1;
  }
  const parts: string[] = [];
  parts.push(stopCount === 1 ? "1 stop" : `${stopCount} stops`);
  if (noteCount > 0) {
    parts.push(noteCount === 1 ? "1 note" : `${noteCount} notes`);
  }
  if (ideaCount > 0) {
    parts.push(ideaCount === 1 ? "1 idea" : `${ideaCount} ideas`);
  }
  const dur = formatDuration(summary.durationMin);
  if (dur !== "") {
    parts.push(`~${dur}`);
  }
  const totalMinor = summary.bookedMinor + summary.plannedMinor;
  if (totalMinor > 0) {
    parts.push(formatCost(trip, totalMinor));
  }
  return { text: parts.join(" · "), warnings: summary.warnings };
}

export function buildStayEditAction(
  trip: Trip,
  input: { entryId: string; date: string; endDate: string; booked: boolean },
): { action: Action | null; error?: string } {
  const date = input.date.trim();
  const endDate = input.endDate.trim();
  if (date !== "" && endDate !== "" && endDate < date) {
    return { action: null, error: "Check-out must be on or after check-in." };
  }
  const entry = findEntry(trip, input.entryId);
  if (!entry) {
    return { action: null };
  }
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
    date: date === "" ? undefined : date,
    endDate: endDate === "" ? undefined : endDate,
    booked: input.booked ? true : false,
  };
  return { action: { op: "entry.edit", id: entry.id, fields } };
}

export function buildTransitEditAction(
  trip: Trip,
  input: {
    entryId: string;
    mode: string;
    time: string;
    endTime: string;
    number: string;
    booked: boolean;
  },
): { action: Action | null; error?: string } {
  const time = input.time.trim();
  const endTime = input.endTime.trim();
  if (
    (time !== "" && !TIME_PATTERN.test(time)) ||
    (endTime !== "" && !TIME_PATTERN.test(endTime))
  ) {
    return { action: null, error: "Use HH:mm format (e.g. 14:30)." };
  }
  const entry = findEntry(trip, input.entryId);
  if (!entry) {
    return { action: null };
  }
  const validModes: ReadonlySet<string> = new Set([...TRANSIT_MODE_OPTIONS, "other"]);
  const mode = validModes.has(input.mode) ? (input.mode as Entry["mode"]) : entry.mode;
  const number = input.number.trim();
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
    mode,
    time: time === "" ? undefined : time,
    endTime: endTime === "" ? undefined : endTime,
    number: number === "" ? undefined : number,
    booked: input.booked ? true : false,
  };
  return { action: { op: "entry.edit", id: entry.id, fields } };
}

export function mapUrlChipLabel(parsed: ParsedMapUrl): string {
  if (parsed.label) {
    return `Pin ${parsed.label}`;
  }
  return `Pin ${formatCoords(parsed.lat, parsed.lon)}`;
}
