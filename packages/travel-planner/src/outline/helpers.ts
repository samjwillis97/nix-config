import { parseCostMinor } from "../model.ts";
import { normalizeSoftTime, recognizeSuggestions } from "../recognize.ts";
import type { Suggestion } from "../recognize.ts";
import { parseInlineCost, parseSmartInput } from "../smartTime.ts";
import type { SmartParseResult } from "../smartTime.ts";
import type { Day, Entry, Id, Kind, Place, Trip } from "../types.ts";
import {
  AFTER_ZONE_PREFIX,
  BUCKET_KIND,
  DAY_IDEAS_ZONE_PREFIX,
  GROUP_KIND,
  INBOX_ZONE,
  MAX_ID_ATTEMPTS,
  NO_SLASH_INDEX,
  OPTION_ZONE_PREFIX,
  emptyDraft,
  type CaptureDraft,
  type LivingOutlineModel,
} from "./types.ts";

export function usedIds(trip: Trip): Set<Id> {
  const ids = new Set<Id>([trip.id]);
  for (const day of trip.days) {
    ids.add(day.id);
  }
  for (const entry of trip.entries) {
    ids.add(entry.id);
  }
  for (const place of trip.places) {
    ids.add(place.id);
  }
  return ids;
}

export function allocateId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      const id = cryptoApi.randomUUID();
      if (!forbidden.has(id)) {
        forbidden.add(id);
        return id;
      }
    }
  }
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a unique identifier");
}

// Removes a "/" command token from a capture draft while keeping the rest of the text intact.
function stripSlashToken(text: string, slash: { start: number; end: number }): string {
  const before = text.slice(0, slash.start);
  const after = text.slice(slash.end);
  return `${before}${after}`.replace(/\s{2,}/g, " ").trim();
}

export function draftWithSlashRemoved(
  model: LivingOutlineModel,
  zone: string,
  slash: { start: number; end: number },
): LivingOutlineModel {
  const draft = draftOf(model, zone);
  const nextText = stripSlashToken(draft.text, slash);
  const nextDraft: CaptureDraft = {
    ...draft,
    text: nextText,
    cursor: nextText.length,
  };
  return setDraft(
    {
      ...model,
      slashIndex: NO_SLASH_INDEX,
      slashDismissed: false,
    },
    zone,
    nextDraft,
  );
}

export function draftOf(model: LivingOutlineModel, zone: string): CaptureDraft {
  return model.drafts[zone] ?? emptyDraft();
}

export function setDraft(
  model: LivingOutlineModel,
  zone: string,
  draft: CaptureDraft,
): LivingOutlineModel {
  return {
    ...model,
    drafts: {
      ...model.drafts,
      [zone]: draft,
    },
  };
}

export function removeDraft(model: LivingOutlineModel, zone: string): LivingOutlineModel {
  if (!(zone in model.drafts)) {
    return model;
  }
  const next = { ...model.drafts };
  delete next[zone];
  return { ...model, drafts: next };
}

export function findEntry(trip: Trip, id: string): Entry | undefined {
  return trip.entries.find((entry) => entry.id === id);
}

export function findDay(trip: Trip, id: string): Day | undefined {
  return trip.days.find((day) => day.id === id);
}

export function findPlace(trip: Trip, id: string | undefined): Place | undefined {
  if (id === undefined) {
    return undefined;
  }
  return trip.places.find((place) => place.id === id);
}

export function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_KIND;
}

export function siblingsOf(trip: Trip, dayId: Id | undefined, parentId: Id | undefined): Entry[] {
  return trip.entries.filter(
    (entry) =>
      (entry.dayId ?? undefined) === (dayId ?? undefined) &&
      (entry.parentId ?? undefined) === (parentId ?? undefined),
  );
}

export function childrenOf(trip: Trip, parentId: Id): Entry[] {
  return trip.entries.filter((entry) => entry.parentId === parentId);
}

export function descendantEntriesOf(trip: Trip, parentId: Id): Entry[] {
  const descendants: Entry[] = [];
  const pendingParents: Id[] = [parentId];
  while (pendingParents.length > 0) {
    const currentParent = pendingParents.pop()!;
    for (const entry of trip.entries) {
      if (entry.parentId !== currentParent) {
        continue;
      }
      descendants.push(entry);
      pendingParents.push(entry.id);
    }
  }
  return descendants;
}

export function rootInboxEntries(trip: Trip): Entry[] {
  return siblingsOf(trip, undefined, undefined);
}

export function rootDayEntries(trip: Trip, dayId: Id): Entry[] {
  return siblingsOf(trip, dayId, undefined);
}

// Inline "/" slash commands scoped specifically to capture bars.
type InlineSlashCommandId = "visit" | "stay" | "meal" | "transit" | "options" | "day" | "note";

export interface InlineSlashCommand {
  readonly id: InlineSlashCommandId;
  readonly command: string;
  readonly title: string;
  readonly subtitle: string;
  readonly iconKind: Kind | "day";
  readonly keywords: readonly string[];
  readonly prefill?: string;
}

const INLINE_SLASH_COMMANDS: readonly InlineSlashCommand[] = [
  {
    id: "visit",
    command: "/visit",
    title: "Stop / Sight",
    subtitle: "Add a place, museum, or viewpoint",
    iconKind: "visit",
    keywords: ["visit", "stop", "sight", "place", "attraction", "museum"],
  },
  {
    id: "stay",
    command: "/stay",
    title: "Stay / Hotel",
    subtitle: "Add lodging check-in or nights",
    iconKind: "stay",
    keywords: ["stay", "hotel", "lodging", "accommodation", "checkin", "check-in", "hostel"],
    prefill: "Check-in ",
  },
  {
    id: "meal",
    command: "/meal",
    title: "Food & Coffee",
    subtitle: "Add a restaurant, cafe, or bar",
    iconKind: "meal",
    keywords: ["meal", "food", "coffee", "cafe", "restaurant", "dinner", "lunch", "breakfast"],
  },
  {
    id: "transit",
    command: "/transit",
    title: "Transit leg",
    subtitle: "Add a train, flight, ferry, or drive",
    iconKind: "leg",
    keywords: ["transit", "leg", "train", "flight", "fly", "ferry", "bus", "drive", "travel"],
    prefill: "Train to ",
  },
  {
    id: "options",
    command: "/options",
    title: "Compare options",
    subtitle: "Create a choice group for alternatives",
    iconKind: "group",
    keywords: ["options", "option", "compare", "choice", "group", "versus", "vs", "shortlist"],
  },
  {
    id: "day",
    command: "/day",
    title: "New day",
    subtitle: "Insert a new day right after this section",
    iconKind: "day",
    keywords: ["day", "new day", "add day", "insert day", "section"],
  },
  {
    id: "note",
    command: "/note",
    title: "Quick note",
    subtitle: "Write a freeform memo or reminder",
    iconKind: "note",
    keywords: ["note", "memo", "reminder", "text", "thought", "jot"],
  },
];

// Detects a leading "/" command token at the start of a capture input.
export function detectInlineSlashQuery(
  text: string,
  cursor: number,
): { start: number; end: number; query: string } | null {
  if (!Number.isFinite(cursor)) {
    return null;
  }
  const end = Math.max(0, Math.min(Math.floor(cursor), text.length));
  const leadingSpaces = text.length - text.trimStart().length;
  if (end <= leadingSpaces || text[leadingSpaces] !== "/") {
    return null;
  }
  const query = text.slice(leadingSpaces + 1, end);
  if (query.includes("/") || /\s/.test(query)) {
    return null;
  }
  return { start: leadingSpaces, end, query };
}

// Filters and ranks inline slash commands by id, title, keywords, and subtitle.
export function filterSlashCommands(query: string): InlineSlashCommand[] {
  const normalized = query.trim().toLowerCase().replace(/^\/+/, "");
  if (normalized === "") {
    return [...INLINE_SLASH_COMMANDS];
  }
  const scored: Array<{ cmd: InlineSlashCommand; score: number; index: number }> = [];
  for (let index = 0; index < INLINE_SLASH_COMMANDS.length; index += 1) {
    const cmd = INLINE_SLASH_COMMANDS[index];
    const titleLower = cmd.title.toLowerCase();
    const subLower = cmd.subtitle.toLowerCase();
    let score = 0;
    if (cmd.id === normalized) {
      score = 100;
    } else if (cmd.id.startsWith(normalized)) {
      score = 80;
    } else if (cmd.keywords.some((kw) => kw === normalized)) {
      score = 70;
    } else if (cmd.keywords.some((kw) => kw.startsWith(normalized))) {
      score = 60;
    } else if (titleLower.startsWith(normalized)) {
      score = 50;
    } else if (cmd.id.includes(normalized)) {
      score = 40;
    } else if (
      titleLower.includes(normalized) ||
      cmd.keywords.some((kw) => kw.includes(normalized))
    ) {
      score = 30;
    } else if (subLower.includes(normalized)) {
      score = 15;
    }
    if (score > 0) {
      scored.push({ cmd, score, index });
    }
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.index - b.index));
  return scored.map((item) => item.cmd);
}

export function smartForDraft(draft: CaptureDraft): SmartParseResult {
  return parseSmartInput(draft.text, new Date(), new Set(draft.dismissedTokenKeys ?? []));
}

// Rejects a legacy single-token cost suggestion when grouped inline digits parse differently.
function suggestionMatchesInlineCost(
  text: string,
  suggestion: Suggestion,
  fallbackCurrency: string,
): boolean {
  if (suggestion.kind !== "cost") {
    return true;
  }
  const inlineCost = parseInlineCost(text);
  if (inlineCost === null) {
    return true;
  }
  const currency = suggestion.currency ?? fallbackCurrency;
  if (currency !== inlineCost.costCurrency) {
    return false;
  }
  const parsed = parseCostMinor(suggestion.amount, currency);
  return parsed.value !== undefined && parsed.value === inlineCost.costMinor;
}

export function filteredSuggestionsForDraft(
  draft: CaptureDraft,
  currency: string,
  smart: SmartParseResult,
): Suggestion[] {
  const all = recognizeSuggestions(draft.text, currency);
  const inlineCost = parseInlineCost(draft.text);
  return all.filter((suggestion) => {
    if (draft.dismissed.includes(suggestion.kind)) {
      return false;
    }
    // Suppress legacy recognizer duplicates for both active and user-dismissed smart tokens.
    if (suggestion.kind === "time") {
      if (smart.time !== undefined) {
        return false;
      }
      if (smart.tokens.some((token) => token.dismissed && token.time === suggestion.value)) {
        return false;
      }
    }
    if (suggestion.kind === "duration") {
      if (smart.durationMin !== undefined) {
        return false;
      }
      if (
        smart.tokens.some((token) => token.dismissed && token.durationMin === suggestion.minutes)
      ) {
        return false;
      }
    }
    if (suggestion.kind === "softTime" && (smart.time !== undefined || smart.date !== undefined)) {
      return false;
    }
    switch (suggestion.kind) {
      case "time":
        return draft.time !== suggestion.value;
      case "softTime":
        return normalizeSoftTime(draft.softTime) !== suggestion.value;
      case "duration":
        return draft.durationMin !== suggestion.minutes;
      case "cost": {
        // Inline currency costs already auto-apply on commit; avoid showing an opposite-polarity "Add $X" chip.
        if (inlineCost !== null && draft.costMinor === null) {
          return false;
        }
        if (!suggestionMatchesInlineCost(draft.text, suggestion, currency)) {
          return false;
        }
        const parsed = parseCostMinor(suggestion.amount, suggestion.currency ?? currency);
        return parsed.value !== undefined && draft.costMinor !== parsed.value;
      }
      case "booked":
        return !draft.booked;
      case "hedge":
        return !draft.asGroup;
    }
  });
}

export function filteredSuggestionsForEntry(trip: Trip, entry: Entry, text: string): Suggestion[] {
  const all = recognizeSuggestions(text, trip.currency);
  return all.filter((suggestion) => {
    switch (suggestion.kind) {
      case "time":
        return entry.time !== suggestion.value;
      case "softTime":
        return entry.softTime !== suggestion.value;
      case "duration":
        return entry.durationMin !== suggestion.minutes;
      case "cost": {
        if (!suggestionMatchesInlineCost(text, suggestion, trip.currency)) {
          return false;
        }
        const parsed = parseCostMinor(suggestion.amount, suggestion.currency ?? trip.currency);
        return parsed.value !== undefined && entry.costMinor !== parsed.value;
      }
      case "booked":
        return entry.booked !== true;
      case "hedge": {
        const parent = entry.parentId ? findEntry(trip, entry.parentId) : undefined;
        return parent?.kind !== GROUP_KIND;
      }
    }
  });
}

export function parseZoneTarget(
  trip: Trip,
  zone: string,
): {
  dayId?: Id;
  parentId?: Id;
  beforeId?: Id;
  isOption: boolean;
  isIdea?: boolean;
} | null {
  if (zone === INBOX_ZONE) {
    return { isOption: false };
  }
  if (zone.startsWith(DAY_IDEAS_ZONE_PREFIX)) {
    const dayId = zone.slice(DAY_IDEAS_ZONE_PREFIX.length);
    const day = findDay(trip, dayId);
    if (!day) {
      return null;
    }
    return { dayId: day.id, isOption: false, isIdea: true };
  }
  if (zone.startsWith(OPTION_ZONE_PREFIX)) {
    const groupId = zone.slice(OPTION_ZONE_PREFIX.length);
    const group = findEntry(trip, groupId);
    if (!group) {
      return null;
    }
    return { dayId: group.dayId, parentId: group.id, isOption: true };
  }
  if (zone.startsWith(AFTER_ZONE_PREFIX)) {
    const entryId = zone.slice(AFTER_ZONE_PREFIX.length);
    const anchor = findEntry(trip, entryId);
    if (!anchor) {
      return null;
    }
    const siblings = siblingsOf(trip, anchor.dayId, anchor.parentId);
    const index = siblings.findIndex((item) => item.id === anchor.id);
    const nextSibling = index >= 0 ? siblings[index + 1] : undefined;
    const parent = anchor.parentId ? findEntry(trip, anchor.parentId) : undefined;
    return {
      dayId: anchor.dayId,
      parentId: anchor.parentId,
      beforeId: nextSibling?.id,
      isOption: parent?.kind === GROUP_KIND,
      isIdea: anchor.parentId === undefined && anchor.isIdea === true ? true : undefined,
    };
  }
  const day = findDay(trip, zone);
  if (!day) {
    return null;
  }
  return { dayId: day.id, isOption: false };
}
