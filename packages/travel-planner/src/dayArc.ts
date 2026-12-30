import { computeDayLabels, type DayDisplayLabel } from "./dayLabels.ts";
import { dayDate, isActiveEntry } from "./model.ts";
import { formatShortDate, groupDaysByCity, shouldUseCityDayRail } from "./outline/display.ts";
import type { Day, Id, Trip } from "./types.ts";

export const DAY_JUMP_POPOVER_THRESHOLD = 8;
const DAY_JUMP_FILTER_THRESHOLD = 10;
const ARC_SCROLL_EDGE_EPSILON = 2;
const ARC_MIN_STEP_PX = 180;
const ARC_STEP_RATIO = 0.6;
const ARC_SHORT_TITLE_MAX_LEN = 14;

export interface DayArcItem {
  readonly dayId: Id;
  readonly dayNumber: number | null;
  readonly numText: string;
  readonly title: string;
  readonly shortName: string;
  readonly city: string;
  readonly dateLabel: string;
  readonly stopCount: number;
  readonly hasBooked: boolean;
  readonly kind: "day" | "transit";
}

export interface DayJumpGroup {
  readonly key: string;
  readonly city: string;
  readonly rangeLabel: string;
  readonly items: readonly DayArcItem[];
}

export interface ArcFadeState {
  readonly canLeft: boolean;
  readonly canRight: boolean;
  readonly isOverflowing: boolean;
}

const LEADING_DAY_PREFIX_RE = /^Day\s+\d+\s*[·:—-]*\s*/i;
const LEADING_BEFORE_PREFIX_RE = /^Before\s*[·:—-]*\s*/i;

export function formatCompactArcTitle(rawTitle: string): string {
  const compactTitle = rawTitle
    .trim()
    .replace(LEADING_DAY_PREFIX_RE, "")
    .replace(LEADING_BEFORE_PREFIX_RE, "")
    .trim();
  if (compactTitle.length > ARC_SHORT_TITLE_MAX_LEN) {
    return `${compactTitle.slice(0, ARC_SHORT_TITLE_MAX_LEN - 1)}…`;
  }
  return compactTitle;
}

export function shouldShowDayJumpTrigger(dayCount: number, isOverflowing: boolean): boolean {
  return isOverflowing || dayCount >= DAY_JUMP_POPOVER_THRESHOLD;
}

export function shouldShowDayJumpFilter(dayCount: number): boolean {
  return dayCount >= DAY_JUMP_FILTER_THRESHOLD;
}

export function computeArcFadeState(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
): ArcFadeState {
  const maxScroll = Math.max(0, scrollWidth - clientWidth);
  const isOverflowing = maxScroll > ARC_SCROLL_EDGE_EPSILON;
  if (!isOverflowing) {
    return { canLeft: false, canRight: false, isOverflowing: false };
  }
  return {
    canLeft: scrollLeft > ARC_SCROLL_EDGE_EPSILON,
    canRight: scrollLeft < maxScroll - ARC_SCROLL_EDGE_EPSILON,
    isOverflowing: true,
  };
}

export function computeArcStepDelta(clientWidth: number, direction: -1 | 1): number {
  const magnitude = Math.max(ARC_MIN_STEP_PX, Math.round(clientWidth * ARC_STEP_RATIO));
  return magnitude * direction;
}

export function buildDayArcItems(
  trip: Trip,
  dayLabelsMap?: ReadonlyMap<string, DayDisplayLabel>,
): DayArcItem[] {
  const labels = dayLabelsMap ?? computeDayLabels(trip);
  const days = trip.days.filter((day) => day.kind !== "bucket");

  const bookedByDay = new Set<Id>();
  const stopCountByDay = new Map<Id, number>();
  for (const entry of trip.entries) {
    if (entry.dayId === undefined || !isActiveEntry(trip, entry)) {
      continue;
    }
    if (entry.booked === true) {
      bookedByDay.add(entry.dayId);
    }
    if (entry.isIdea !== true && entry.parentId === undefined) {
      stopCountByDay.set(entry.dayId, (stopCountByDay.get(entry.dayId) ?? 0) + 1);
    }
  }

  return days.map((day, idx) => {
    const labelInfo = labels.get(day.id);
    const dayNumber =
      labelInfo?.dayNumber !== null && labelInfo?.dayNumber !== undefined
        ? labelInfo.dayNumber
        : null;
    const numText = dayNumber !== null ? `D${dayNumber}` : labelInfo?.shortLabel || `D${idx + 1}`;
    const rawTitle = (day.title || "").trim();
    const shortName = formatCompactArcTitle(rawTitle);
    const cityFallback =
      rawTitle.replace(LEADING_DAY_PREFIX_RE, "").trim() || labelInfo?.shortLabel || numText;
    const isoDate = dayDate(trip, day.id);
    const dateLabel = isoDate !== "" ? formatShortDate(isoDate) : "";

    return {
      dayId: day.id,
      dayNumber,
      numText,
      title: rawTitle || numText,
      shortName,
      city: cityFallback,
      dateLabel,
      stopCount: stopCountByDay.get(day.id) ?? 0,
      hasBooked: bookedByDay.has(day.id),
      kind: labelInfo?.kind === "transit" ? "transit" : "day",
    };
  });
}

function matchesSingleTerm(item: DayArcItem, term: string): boolean {
  const numericMatch = /^d(?:ay\s*)?(\d+)$/i.exec(term);
  if (numericMatch !== null) {
    const wanted = Number(numericMatch[1]);
    if (item.dayNumber === wanted) {
      return true;
    }
  }
  if (/^\d+$/.test(term) && item.dayNumber !== null && String(item.dayNumber) === term) {
    return true;
  }
  const haystack = `${item.numText} ${item.title} ${item.city} ${item.dateLabel}`.toLowerCase();
  return haystack.includes(term);
}

export function filterDayArcItems(items: readonly DayArcItem[], query: string): DayArcItem[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed === "") {
    return [...items];
  }
  const terms = trimmed.split(/\s+/).filter((term) => term !== "");
  if (terms.length === 0) {
    return [...items];
  }
  // Allow natural queries like "day 42" by stripping standalone "day" when paired with a number.
  const normalizedTerms =
    terms.length > 1 && terms.some((term) => /^\d+$/.test(term))
      ? terms.filter((term) => term !== "day")
      : terms;
  const activeTerms = normalizedTerms.length > 0 ? normalizedTerms : terms;
  return items.filter((item) => activeTerms.every((term) => matchesSingleTerm(item, term)));
}

export function groupDayJumpItems(
  days: readonly Day[],
  items: readonly DayArcItem[],
  dayLabelsMap: ReadonlyMap<string, DayDisplayLabel>,
  query: string,
): DayJumpGroup[] {
  if (items.length === 0) {
    return [];
  }
  const byId = new Map<Id, DayArcItem>();
  for (const item of items) {
    byId.set(item.dayId, item);
  }
  const isFiltered = query.trim() !== "";
  if (isFiltered) {
    return [
      {
        key: "filtered",
        city: "",
        rangeLabel: "",
        items,
      },
    ];
  }

  const orderedDays = days.filter((day) => byId.has(day.id));
  const cityGroups = groupDaysByCity(orderedDays, dayLabelsMap);
  if (!shouldUseCityDayRail(cityGroups)) {
    return [
      {
        key: "all",
        city: "",
        rangeLabel: "",
        items,
      },
    ];
  }

  return cityGroups
    .map((group) => {
      const groupItems = group.dayIds
        .map((id) => byId.get(id))
        .filter((item): item is DayArcItem => item !== undefined);
      return {
        key: group.key,
        city: group.kind === "day" ? group.city : "",
        rangeLabel: group.rangeLabel,
        items: groupItems,
      };
    })
    .filter((group) => group.items.length > 0);
}

export function resolveDayJumpKeyIndex(
  currentIndex: number,
  key: string,
  total: number,
): number | null {
  if (total <= 0) {
    return null;
  }
  const clamped = Math.max(0, Math.min(total - 1, currentIndex));
  switch (key) {
    case "ArrowDown":
      return (clamped + 1) % total;
    case "ArrowUp":
      return (clamped - 1 + total) % total;
    case "Home":
      return 0;
    case "End":
      return total - 1;
    default:
      return null;
  }
}

export function clampDayJumpIndex(index: number, total: number): number {
  if (total <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(total - 1, index));
}
