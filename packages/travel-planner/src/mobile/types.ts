import { dayDate } from "../model.ts";
import type { ProjectedPin } from "../geo.ts";
import type { CityCluster } from "../street/clusters.ts";
import type { Day, Id, Trip } from "../types.ts";

export type MobileTab = "today" | "plan" | "map" | "agent";

export interface MobileMapCard {
  id: string;
  kind: "cluster" | "stop";
  title: string;
  subtitle: string;
  badge: string;
  color: string;
  dayId?: Id;
  entryId?: Id;
  clusterId?: string;
}

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const FALLBACK_STOP_COLOR = "#2563eb";
const FALLBACK_STAY_COLOR = "#6d4996";
const FALLBACK_IDEA_COLOR = "#6f6e69";
const SUBTITLE_SEPARATOR = " · ";

function isValidIsoDate(value: string): boolean {
  return ISO_DATE_PATTERN.test(value);
}

function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function pinOrderRank(pin: ProjectedPin): number {
  switch (pin.role) {
    case "stop": {
      return 0;
    }
    case "stay": {
      return 1;
    }
    case "idea": {
      return 2;
    }
    case "option-inactive": {
      return 3;
    }
  }
}

function dayMap(trip: Trip): Map<string, Day> {
  const map = new Map<string, Day>();
  for (const day of trip.days) {
    map.set(day.id, day);
  }
  return map;
}

/**
 * Picks the initial mobile tab: "today" when any non-bucket day resolves to todayIso
 * or when the trip's resolved date range spans todayIso; otherwise "plan".
 */
export function defaultMobileTab(trip: Trip, todayIso: string): MobileTab {
  const target = todayIso.trim();
  if (!isValidIsoDate(target)) {
    return "plan";
  }

  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const day of trip.days) {
    if (day.kind === "bucket") {
      continue;
    }
    const resolved = dayDate(trip, day.id);
    if (!isValidIsoDate(resolved)) {
      continue;
    }
    if (resolved === target) {
      return "today";
    }
    if (minDate === null || resolved < minDate) {
      minDate = resolved;
    }
    if (maxDate === null || resolved > maxDate) {
      maxDate = resolved;
    }
  }

  if (minDate !== null && maxDate !== null && target >= minDate && target <= maxDate) {
    return "today";
  }

  return "plan";
}

function buildClusterSubtitle(
  cluster: CityCluster,
  pinsByEntryId: ReadonlyMap<string, ProjectedPin>,
): string {
  const parts: string[] = [];
  if (cluster.stopCount > 0) {
    parts.push(pluralize(cluster.stopCount, "stop"));
  }
  if (cluster.stayCount > 0) {
    parts.push(pluralize(cluster.stayCount, "stay"));
  }
  if (cluster.ideaCount > 0 && cluster.stopCount === 0) {
    parts.push(pluralize(cluster.ideaCount, "idea"));
  }

  const firstPin =
    pinsByEntryId.get(cluster.primaryEntryId) ??
    cluster.entryIds.map((entryId) => pinsByEntryId.get(entryId)).find((pin) => pin !== undefined);
  const firstName = firstPin?.title.trim() || firstPin?.label.trim() || "";
  if (firstName !== "" && firstName.toLowerCase() !== cluster.city.toLowerCase()) {
    parts.push(firstName);
  }

  return parts.length > 0 ? parts.join(SUBTITLE_SEPARATOR) : cluster.city;
}

function buildClusterBadge(cluster: CityCluster): string {
  if (cluster.stopRange !== "") {
    return cluster.stopRange;
  }
  if (cluster.stayCount > 0) {
    return "Stay";
  }
  if (cluster.ideaCount > 0) {
    return "Idea";
  }
  return "";
}

function buildStopSubtitle(pin: ProjectedPin, daysById: ReadonlyMap<string, Day>): string {
  const parts: string[] = [];
  if (pin.role === "stay") {
    parts.push("Stay");
  } else if (pin.role === "idea") {
    parts.push("Idea");
  }

  const day = pin.dayId !== undefined ? daysById.get(pin.dayId) : undefined;
  const dayTitle = day?.title.trim() ?? "";
  if (dayTitle !== "") {
    parts.push(dayTitle);
  }

  const label = pin.label.trim();
  const title = pin.title.trim();
  if (label !== "" && label.toLowerCase() !== title.toLowerCase()) {
    parts.push(label);
  }

  if (parts.length > 0) {
    return parts.join(SUBTITLE_SEPARATOR);
  }
  return "Mapped stop";
}

function buildStopColor(pin: ProjectedPin): string {
  if (pin.color !== undefined && pin.color.trim() !== "") {
    return pin.color;
  }
  if (pin.role === "stay") {
    return FALLBACK_STAY_COLOR;
  }
  if (pin.role === "idea") {
    return FALLBACK_IDEA_COLOR;
  }
  return FALLBACK_STOP_COLOR;
}

function buildStopBadge(pin: ProjectedPin): string {
  if (pin.role === "stop" && pin.number !== undefined) {
    return String(pin.number);
  }
  if (pin.role === "stay") {
    return "Stay";
  }
  if (pin.role === "idea") {
    return "Idea";
  }
  return "";
}

/**
 * Builds bottom carousel cards for the mobile Map tab.
 * In overview mode (empty scopeId with city clusters), returns one card per cluster;
 * otherwise returns cards for the in-scope stops/stays/ideas in route order.
 */
export function buildMobileMapCards(
  trip: Trip,
  scopeId: string,
  clusters: readonly CityCluster[],
  pins: readonly ProjectedPin[],
): MobileMapCard[] {
  const pinsByEntryId = new Map<string, ProjectedPin>();
  for (const pin of pins) {
    if (!pinsByEntryId.has(pin.entryId)) {
      pinsByEntryId.set(pin.entryId, pin);
    }
    for (const visitId of pin.visitIds) {
      if (!pinsByEntryId.has(visitId)) {
        pinsByEntryId.set(visitId, pin);
      }
    }
  }

  if (scopeId === "" && clusters.length > 0) {
    return clusters.map((cluster) => {
      const card: MobileMapCard = {
        id: cluster.id,
        kind: "cluster",
        title: cluster.label,
        subtitle: buildClusterSubtitle(cluster, pinsByEntryId),
        badge: buildClusterBadge(cluster),
        color: cluster.color || FALLBACK_STOP_COLOR,
        entryId: cluster.primaryEntryId,
        clusterId: cluster.id,
      };
      if (cluster.dayIds.length > 0) {
        card.dayId = cluster.dayIds[0];
      }
      return card;
    });
  }

  const daysById = dayMap(trip);
  const eligible = pins
    .map((pin, index) => ({ pin, index }))
    .filter(({ pin }) => pin.role !== "option-inactive" && (scopeId === "" || pin.inScope))
    .sort((left, right) => {
      const rankDiff = pinOrderRank(left.pin) - pinOrderRank(right.pin);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      if (left.pin.role === "stop" && right.pin.role === "stop") {
        const leftNum = left.pin.number ?? Number.MAX_SAFE_INTEGER;
        const rightNum = right.pin.number ?? Number.MAX_SAFE_INTEGER;
        if (leftNum !== rightNum) {
          return leftNum - rightNum;
        }
      }
      return left.index - right.index;
    });

  return eligible.map(({ pin }) => {
    const title = pin.title.trim() || pin.label.trim() || "Stop";
    const card: MobileMapCard = {
      id: pin.id,
      kind: "stop",
      title,
      subtitle: buildStopSubtitle(pin, daysById),
      badge: buildStopBadge(pin),
      color: buildStopColor(pin),
      entryId: pin.entryId,
    };
    if (pin.dayId !== undefined) {
      card.dayId = pin.dayId;
    }
    return card;
  });
}
