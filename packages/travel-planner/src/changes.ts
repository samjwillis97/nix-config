import type { Day, Entry, Place, Trip } from "./types.ts";

const KIND_LABELS: Record<string, string> = {
  note: "note",
  visit: "visit",
  stay: "stay",
  leg: "transport",
  meal: "meal",
  group: "option group",
};

const FIELD_LABELS: Record<string, string> = {
  title: "title",
  date: "date",
  note: "note",
  kind: "kind",
  flex: "flexibility",
  time: "time",
  softTime: "soft time",
  zone: "time zone",
  endDate: "end date",
  endTime: "end time",
  endZone: "end zone",
  number: "number",
  booked: "booking status",
  done: "visited status",
  isIdea: "status",
  costMinor: "cost",
  costCurrency: "cost currency",
  fxRateFixed: "fixed FX rate",
  fxRates: "FX rates",
  source: "source",
  mode: "transport mode",
  placeId: "place",
  toPlaceId: "destination",
  activeOptionId: "active option",
  durationMin: "duration",
  checklist: "checklist",
  startDate: "start date",
  window: "trip window",
  currency: "currency",
  address: "address",
  lat: "latitude",
  lon: "longitude",
};

const EMPTY_VALUE = "(empty)";
const LOOSE_THOUGHTS_LABEL = "Loose thoughts";
const UNTITLED_DAY = "Untitled day";
const UNTITLED_ENTRY = "Untitled";
const ID_PLACEMENT_KEYS = new Set(["id", "dayId", "parentId"]);
const TRIP_STRUCTURAL_KEYS = new Set([
  "id",
  "revision",
  "title",
  "currency",
  "startDate",
  "proposals",
  "days",
  "entries",
  "places",
]);

export interface ChangeItem {
  id: string;
  kind: "add" | "edit" | "move" | "delete";
  summary: string;
  detail?: string;
}

interface FieldDiff {
  key: string;
  label: string;
  text: string;
}

interface ReorderInfo {
  beforeIndex: number;
  afterIndex: number;
}

function dayLabel(trip: Trip, dayId: string | undefined): string {
  if (dayId === undefined) {
    return LOOSE_THOUGHTS_LABEL;
  }
  const index = trip.days.findIndex((day) => day.id === dayId);
  if (index < 0) {
    return "a removed day";
  }
  return trip.days[index]?.title.trim() || `Day ${index + 1}`;
}

function dayName(day: Day): string {
  return day.title.trim() || UNTITLED_DAY;
}

function entryTitle(entry: Entry): string {
  return entry.title.trim() || UNTITLED_ENTRY;
}

function parentLabel(trip: Trip, parentId: string | undefined): string {
  if (parentId === undefined) {
    return "(top level)";
  }
  const parent = trip.entries.find((entry) => entry.id === parentId);
  if (!parent) {
    return "a removed entry";
  }
  return `“${entryTitle(parent)}”`;
}

function kindLabel(entry: Entry): string {
  return KIND_LABELS[entry.kind] ?? entry.kind;
}

function quote(value: string): string {
  return `"${value.replaceAll('"', '\\"')}"`;
}

function formatCostMinor(minor: number, currency: string): string {
  const digits =
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const factor = 10 ** digits;
  const isWhole = minor % factor === 0;
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      minimumFractionDigits: isWhole ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(minor / factor);
  } catch {
    return `${currency} ${minor / factor}`;
  }
}

function placeLabel(trip: Trip, placeId: string): string {
  const place = trip.places.find((candidate) => candidate.id === placeId);
  return place ? place.name : placeId;
}

function formatFxRates(value: unknown): string {
  if (value === undefined || value === null || typeof value !== "object") {
    return EMPTY_VALUE;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  if (entries.length === 0) {
    return EMPTY_VALUE;
  }
  return entries
    .map(([code, raw]) => {
      if (raw !== null && typeof raw === "object" && "rate" in raw) {
        const record = raw as { rate?: unknown; source?: unknown };
        const rate = typeof record.rate === "number" ? String(record.rate) : "?";
        const source = typeof record.source === "string" ? ` (${record.source})` : "";
        return `${code}: ${rate}${source}`;
      }
      return `${code}: ${String(raw)}`;
    })
    .join(", ");
}

function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (typeof left === "object" && left !== null && typeof right === "object" && right !== null) {
    try {
      return JSON.stringify(left) === JSON.stringify(right);
    } catch {
      return false;
    }
  }
  return false;
}

function formatFieldValue(
  key: string,
  value: unknown,
  trip: Trip,
  currencyOverride?: string,
): string {
  if (key === "isIdea") {
    return value === true ? "idea" : "planned";
  }
  if (key === "fxRates") {
    return formatFxRates(value);
  }
  if (key === "checklist") {
    const count = Array.isArray(value) ? value.length : 0;
    return `${count} ${count === 1 ? "item" : "items"}`;
  }
  if (value === undefined || value === null || value === "") {
    return EMPTY_VALUE;
  }
  if (key === "costMinor" && typeof value === "number") {
    return formatCostMinor(value, currencyOverride ?? trip.currency);
  }
  if (key === "placeId" || key === "toPlaceId") {
    return typeof value === "string" ? placeLabel(trip, value) : String(value);
  }
  if (key === "durationMin" && typeof value === "number") {
    return `${value} min`;
  }
  if ((key === "title" || key === "name" || key === "note") && typeof value === "string") {
    return quote(value);
  }
  return String(value);
}

function formatFieldDiff(
  key: string,
  beforeValue: unknown,
  afterValue: unknown,
  beforeTrip: Trip,
  afterTrip: Trip,
  beforeCurrency?: string,
  afterCurrency?: string,
): string {
  const label = FIELD_LABELS[key] ?? key;
  if (key === "checklist") {
    const beforeCount = Array.isArray(beforeValue) ? beforeValue.length : 0;
    const afterCount = Array.isArray(afterValue) ? afterValue.length : 0;
    const unit = afterCount === 1 ? "item" : "items";
    return `${label}: ${beforeCount} → ${afterCount} ${unit}`;
  }
  const oldText = formatFieldValue(key, beforeValue, beforeTrip, beforeCurrency);
  const newText = formatFieldValue(key, afterValue, afterTrip, afterCurrency);
  return `${label}: ${oldText} → ${newText}`;
}

function fieldDiffs(
  before: object,
  after: object,
  beforeTrip: Trip,
  afterTrip: Trip,
  skip: Set<string>,
): FieldDiff[] {
  const beforeRecord = before as Record<string, unknown>;
  const afterRecord = after as Record<string, unknown>;
  const beforeCurrency =
    typeof beforeRecord.costCurrency === "string" ? beforeRecord.costCurrency : undefined;
  const afterCurrency =
    typeof afterRecord.costCurrency === "string" ? afterRecord.costCurrency : undefined;
  const keys = new Set([...Object.keys(beforeRecord), ...Object.keys(afterRecord)]);
  const diffs: FieldDiff[] = [];
  for (const key of keys) {
    if (skip.has(key)) {
      continue;
    }
    const oldValue = beforeRecord[key];
    const newValue = afterRecord[key];
    if (valuesEqual(oldValue, newValue)) {
      continue;
    }
    diffs.push({
      key,
      label: FIELD_LABELS[key] ?? key,
      text: formatFieldDiff(
        key,
        oldValue,
        newValue,
        beforeTrip,
        afterTrip,
        beforeCurrency,
        afterCurrency,
      ),
    });
  }
  return diffs;
}

function placementKey(dayId: string | undefined, parentId: string | undefined): string {
  return `${dayId ?? ""}\u0000${parentId ?? ""}`;
}

function groupSiblingIds(entries: Entry[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const entry of entries) {
    const key = placementKey(entry.dayId, entry.parentId);
    const ids = groups.get(key);
    if (ids) {
      ids.push(entry.id);
    } else {
      groups.set(key, [entry.id]);
    }
  }
  return groups;
}

// Finds entries whose relative order changed among siblings that stayed in the
// same day and parent. Added and removed entries do not count as reorders.
function findReorders(before: Entry[], after: Entry[]): Map<string, ReorderInfo> {
  const beforeGroups = groupSiblingIds(before);
  const afterGroups = groupSiblingIds(after);
  const reorders = new Map<string, ReorderInfo>();
  for (const [key, beforeIds] of beforeGroups) {
    const afterIds = afterGroups.get(key);
    if (!afterIds) {
      continue;
    }
    const afterSet = new Set(afterIds);
    const beforeSet = new Set(beforeIds);
    const beforeCommon = beforeIds.filter((id) => afterSet.has(id));
    const afterCommon = afterIds.filter((id) => beforeSet.has(id));
    if (beforeCommon.join("|") === afterCommon.join("|")) {
      continue;
    }
    beforeCommon.forEach((id, beforeIndex) => {
      const afterIndex = afterCommon.indexOf(id);
      if (afterIndex !== beforeIndex) {
        reorders.set(id, { beforeIndex, afterIndex });
      }
    });
  }
  return reorders;
}

// Build a structured review list from the difference between two validated trips.
export function describeChanges(before: Trip, after: Trip): ChangeItem[] {
  const items: ChangeItem[] = [];

  if (before.title !== after.title) {
    items.push({
      id: "trip-title",
      kind: "edit",
      summary: `Rename trip to “${after.title}”`,
      detail: formatFieldDiff("title", before.title, after.title, before, after),
    });
  }
  if (before.currency !== after.currency) {
    items.push({
      id: "trip-currency",
      kind: "edit",
      summary: `Change currency to ${after.currency}`,
      detail: formatFieldDiff("currency", before.currency, after.currency, before, after),
    });
  }
  if (before.startDate !== after.startDate) {
    items.push({
      id: "trip-startDate",
      kind: "edit",
      summary: after.startDate
        ? `Set trip start date to ${after.startDate}`
        : "Remove the trip start date",
      detail: formatFieldDiff("startDate", before.startDate, after.startDate, before, after),
    });
  }
  const tripDiffs = fieldDiffs(before, after, before, after, TRIP_STRUCTURAL_KEYS);
  if (tripDiffs.length > 0) {
    items.push({
      id: "trip-fields",
      kind: "edit",
      summary: `Update trip (${tripDiffs.map((diff) => diff.text).join(", ")})`,
      detail: tripDiffs.map((diff) => diff.text).join("; "),
    });
  }

  const beforeDays = new Map(before.days.map((day) => [day.id, day]));
  const afterDays = new Map(after.days.map((day) => [day.id, day]));
  for (const day of after.days) {
    if (!beforeDays.has(day.id)) {
      items.push({
        id: `day-add-${day.id}`,
        kind: "add",
        summary: `Add day “${dayName(day)}”`,
      });
    }
  }
  for (const day of before.days) {
    const next = afterDays.get(day.id);
    if (next === undefined) {
      items.push({
        id: `day-delete-${day.id}`,
        kind: "delete",
        summary: `Remove day “${dayName(day)}”`,
      });
      continue;
    }
    const diffs = fieldDiffs(day, next, before, after, ID_PLACEMENT_KEYS);
    if (diffs.length > 0) {
      items.push({
        id: `day-edit-${day.id}`,
        kind: "edit",
        summary: `Update day “${dayName(next)}” (${diffs.map((diff) => diff.text).join(", ")})`,
        detail: diffs.map((diff) => diff.text).join("; "),
      });
    }
  }
  const commonBeforeDays = before.days.filter((day) => afterDays.has(day.id)).map((day) => day.id);
  const commonAfterDays = after.days.filter((day) => beforeDays.has(day.id)).map((day) => day.id);
  if (commonBeforeDays.join("|") !== commonAfterDays.join("|")) {
    items.push({
      id: "days-reorder",
      kind: "move",
      summary: "Reorder days",
      detail: `${before.days.map((day) => dayName(day)).join(" → ")} | ${after.days.map((day) => dayName(day)).join(" → ")}`,
    });
  }

  const beforeEntries = new Map(before.entries.map((entry) => [entry.id, entry]));
  const afterEntries = new Map(after.entries.map((entry) => [entry.id, entry]));
  for (const entry of after.entries) {
    if (!beforeEntries.has(entry.id)) {
      items.push({
        id: `entry-add-${entry.id}`,
        kind: "add",
        summary: `Add ${kindLabel(entry)} “${entryTitle(entry)}” to ${dayLabel(after, entry.dayId)}`,
      });
    }
  }
  const reorders = findReorders(before.entries, after.entries);
  for (const entry of before.entries) {
    const next = afterEntries.get(entry.id);
    if (next === undefined) {
      items.push({
        id: `entry-delete-${entry.id}`,
        kind: "delete",
        summary: `Remove ${kindLabel(entry)} “${entryTitle(entry)}”`,
      });
      continue;
    }

    const beforeDay = entry.dayId ?? undefined;
    const afterDay = next.dayId ?? undefined;
    const beforeParent = entry.parentId ?? undefined;
    const afterParent = next.parentId ?? undefined;
    const dayMoved = beforeDay !== afterDay;
    const parentMoved = beforeParent !== afterParent;
    const reorder = reorders.get(entry.id);
    if (dayMoved || parentMoved || reorder) {
      const details: string[] = [];
      let summary: string;
      if (dayMoved) {
        summary = `Move ${kindLabel(next)} “${entryTitle(entry)}”: ${dayLabel(before, beforeDay)} → ${dayLabel(after, afterDay)}`;
        if (parentMoved) {
          summary += `; parent: ${parentLabel(before, beforeParent)} → ${parentLabel(after, afterParent)}`;
        }
        details.push(`day: ${dayLabel(before, beforeDay)} → ${dayLabel(after, afterDay)}`);
      } else if (parentMoved) {
        summary = `Move ${kindLabel(next)} “${entryTitle(entry)}” under new parent: ${parentLabel(before, beforeParent)} → ${parentLabel(after, afterParent)}`;
      } else {
        summary = `Reorder ${kindLabel(next)} “${entryTitle(entry)}” within ${dayLabel(after, afterDay)}`;
      }
      if (parentMoved) {
        details.push(
          `parent: ${parentLabel(before, beforeParent)} → ${parentLabel(after, afterParent)}`,
        );
      }
      if (reorder) {
        details.push(`position: ${reorder.beforeIndex + 1} → ${reorder.afterIndex + 1}`);
      }
      items.push({
        id: `entry-move-${entry.id}`,
        kind: "move",
        summary,
        ...(details.length > 0 ? { detail: details.join("; ") } : {}),
      });
    }

    const diffs = fieldDiffs(entry, next, before, after, ID_PLACEMENT_KEYS);
    if (diffs.length > 0) {
      const diffText = diffs.map((diff) => diff.text).join(", ");
      items.push({
        id: `entry-edit-${entry.id}`,
        kind: "edit",
        summary: `Update ${kindLabel(next)} “${entryTitle(next)}” (${diffText})`,
        detail: diffs.map((diff) => diff.text).join("; "),
      });
    }
  }

  const beforePlaces = new Map<string, Place>(before.places.map((place) => [place.id, place]));
  const afterPlaces = new Map<string, Place>(after.places.map((place) => [place.id, place]));
  for (const place of after.places) {
    if (!beforePlaces.has(place.id)) {
      items.push({
        id: `place-add-${place.id}`,
        kind: "add",
        summary: `Add place “${place.name}”`,
      });
    }
  }
  for (const place of before.places) {
    const next = afterPlaces.get(place.id);
    if (next === undefined) {
      items.push({
        id: `place-delete-${place.id}`,
        kind: "delete",
        summary: `Remove place “${place.name}”`,
      });
      continue;
    }
    const diffs = fieldDiffs(place, next, before, after, ID_PLACEMENT_KEYS);
    if (diffs.length > 0) {
      items.push({
        id: `place-edit-${place.id}`,
        kind: "edit",
        summary: `Update place “${next.name}” (${diffs.map((diff) => diff.text).join(", ")})`,
        detail: diffs.map((diff) => diff.text).join("; "),
      });
    }
  }

  const beforeProposals = new Map(
    (before.proposals ?? []).map((proposal) => [proposal.id, proposal]),
  );
  const afterProposals = new Map(
    (after.proposals ?? []).map((proposal) => [proposal.id, proposal]),
  );
  for (const proposal of after.proposals ?? []) {
    if (!beforeProposals.has(proposal.id)) {
      items.push({
        id: `proposal-add-${proposal.id}`,
        kind: "add",
        summary: `Suggest “${proposal.title.trim() || UNTITLED_ENTRY}”`,
        ...(proposal.rationale ? { detail: proposal.rationale } : {}),
      });
    }
  }
  for (const proposal of before.proposals ?? []) {
    if (!afterProposals.has(proposal.id)) {
      items.push({
        id: `proposal-dismiss-${proposal.id}`,
        kind: "delete",
        summary: `Dismiss suggestion “${proposal.title.trim() || UNTITLED_ENTRY}”`,
      });
    }
  }

  return items;
}

// Build a short review list from the difference between two validated trips.
export function summarizeChanges(before: Trip, after: Trip): string[] {
  const items = describeChanges(before, after);
  if (items.length === 0) {
    return ["No changes"];
  }
  return items.map((item) => item.summary);
}
