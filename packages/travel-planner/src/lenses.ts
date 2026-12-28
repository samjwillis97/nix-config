// Pure disposable Lens query engine and live spend formula calculator.
// Zero DOM dependencies so it stays reusable and unit-testable.

import { currencyDigits, formatMoney } from "./fx.ts";
import { timelineGaps } from "./gaps.ts";
import { distanceKm } from "./mapsLinks.ts";
import { isActiveEntry, resolveEntryCost, tripBudget } from "./model.ts";
import type { Day, Entry, Id, Place, Trip } from "./types.ts";

export type LensPresetId =
  | "unbooked"
  | "gaps"
  | "under-budget"
  | "nearby-ideas"
  | "split"
  | "search";

export interface LensConfig {
  readonly preset: LensPresetId;
  readonly keyword?: string;
  readonly maxCostMinor?: number;
  readonly maxDistanceKm?: number;
  readonly splitRatio?: number;
  readonly kept?: boolean;
}

export interface LensPresetMeta {
  readonly id: LensPresetId;
  readonly title: string;
  readonly subtitle: string;
  readonly tag: string;
  readonly keywords: readonly string[];
}

interface LensMatchItem {
  readonly id: string;
  readonly entryId?: Id;
  readonly dayId?: Id;
  readonly title: string;
  readonly detail: string;
  readonly badge?: string;
  readonly tone?: "warn" | "ok" | "info";
}

interface LensSplitRow {
  readonly label: string;
  readonly sharePercent: number;
  readonly amountMinor: number;
  readonly formatted: string;
}

export interface LensResult {
  readonly config: LensConfig;
  readonly title: string;
  readonly tag: string;
  readonly summary: string;
  readonly items: readonly LensMatchItem[];
  readonly splitRows?: readonly LensSplitRow[];
  readonly totalCount: number;
}

interface FormulaCategoryLine {
  readonly key: "stay" | "visit" | "meal" | "leg" | "other";
  readonly label: string;
  readonly amountMinor: number;
  readonly formatted: string;
}

interface NativeCurrencyLine {
  readonly currency: string;
  readonly nativeMinor: number;
  readonly formatted: string;
}

export interface SpendFormulaResult {
  readonly scopeLabel: string;
  readonly currency: string;
  readonly baseCurrency: string;
  readonly isConverted: boolean;
  readonly totalMinor: number;
  readonly perPersonMinor: number;
  readonly splitPercent: number;
  readonly includeIdeas: boolean;
  readonly categories: readonly FormulaCategoryLine[];
  readonly nativeLines: readonly NativeCurrencyLine[];
  readonly missingCurrencies: readonly string[];
  readonly unconvertedCount: number;
  readonly expression: string;
}

export const LENS_COMMAND_PREFIX = "lens:";

const LENS_STORAGE_PREFIX = "waybook-lens:";
const DEFAULT_UNDER_BUDGET_UNITS = 25;
const DEFAULT_NEARBY_KM = 3;
const DEFAULT_SPLIT_RATIO = 0.5;
const MAX_LENS_ROWS = 12;
const UNBOOKED_KINDS = new Set<Entry["kind"]>(["stay", "leg", "meal"]);

export const LENS_PRESETS: readonly LensPresetMeta[] = [
  {
    id: "unbooked",
    title: "Unbooked items",
    subtitle: "Stays, transit legs, and meals not yet confirmed",
    tag: "Unbooked",
    keywords: ["lens", "filter", "unbooked", "booking", "stays", "flights", "meals", "pending"],
  },
  {
    id: "gaps",
    title: "Gaps & clashes",
    subtitle: "Missing stays, transit legs, tight transfers, and overlaps",
    tag: "Gaps",
    keywords: ["lens", "filter", "gaps", "clashes", "overlap", "missing", "conflict", "issues"],
  },
  {
    id: "under-budget",
    title: "Under budget",
    subtitle: "Stops below a configurable cost ceiling",
    tag: "Budget",
    keywords: ["lens", "filter", "under", "budget", "cheap", "free", "cost", "price", "under 25"],
  },
  {
    id: "nearby-ideas",
    title: "Nearby ideas",
    subtitle: "Saved ideas within walking/short-ride distance",
    tag: "Nearby",
    keywords: ["lens", "filter", "nearby", "ideas", "close", "distance", "km", "around"],
  },
  {
    id: "split",
    title: "Cost split",
    subtitle: "Live 50/50 or custom percentage split across travelers",
    tag: "Split",
    keywords: ["lens", "split", "cost", "share", "50/50", "60/40", "per person", "travelers"],
  },
  {
    id: "search",
    title: "Keyword filter",
    subtitle: "Filter entries by title, note, place, or day",
    tag: "Filter",
    keywords: ["lens", "search", "keyword", "filter", "find", "text", "notes"],
  },
];

const LENS_PRESET_SET = new Set<string>(LENS_PRESETS.map((preset) => preset.id));

function formatMoneySafe(minor: number, currency: string): string {
  const safe = Number.isSafeInteger(minor) && minor >= 0 ? minor : 0;
  return formatMoney(safe, currency);
}

function defaultThresholdMinor(currency: string): number {
  const digits = currencyDigits(currency);
  return DEFAULT_UNDER_BUDGET_UNITS * 10 ** digits;
}

export function defaultLensConfig(preset: LensPresetId, currency = "EUR"): LensConfig {
  switch (preset) {
    case "under-budget":
      return { preset, maxCostMinor: defaultThresholdMinor(currency), kept: false };
    case "nearby-ideas":
      return { preset, maxDistanceKm: DEFAULT_NEARBY_KM, kept: false };
    case "split":
      return { preset, splitRatio: DEFAULT_SPLIT_RATIO, kept: false };
    case "search":
      return { preset, keyword: "", kept: false };
    case "unbooked":
    case "gaps":
      return { preset, kept: false };
  }
}

export function parseLensCommandId(id: string): LensPresetId | null {
  if (!id.startsWith(LENS_COMMAND_PREFIX)) {
    return null;
  }
  const candidate = id.slice(LENS_COMMAND_PREFIX.length);
  return LENS_PRESET_SET.has(candidate) ? (candidate as LensPresetId) : null;
}

function clampRatio(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio)) {
    return DEFAULT_SPLIT_RATIO;
  }
  return Math.max(0.05, Math.min(0.95, ratio));
}

function clampPercent(percent: number): number {
  if (!Number.isFinite(percent)) {
    return 100;
  }
  return Math.max(1, Math.min(100, Math.round(percent)));
}

function isIdeaOrBucketEntry(entry: Entry, dayById: ReadonlyMap<Id, Day>): boolean {
  if (entry.isIdea === true) {
    return true;
  }
  if (entry.dayId === undefined) {
    return true;
  }
  const day = dayById.get(entry.dayId);
  return day === undefined || day.kind === "bucket";
}

function hasCoordinates(place: Place | undefined): place is Place & { lat: number; lon: number } {
  return (
    place !== undefined &&
    typeof place.lat === "number" &&
    typeof place.lon === "number" &&
    Number.isFinite(place.lat) &&
    Number.isFinite(place.lon)
  );
}

function convertBaseMinorToDisplay(
  amountMinor: number,
  baseCurrency: string,
  displayCurrency: string,
  trip: Trip,
): { minor: number; converted: boolean } {
  if (displayCurrency === baseCurrency) {
    return { minor: amountMinor, converted: true };
  }
  const fx = trip.fxRates?.[displayCurrency];
  if (fx === undefined || !Number.isFinite(fx.rate) || fx.rate <= 0) {
    return { minor: amountMinor, converted: false };
  }
  // Stored fxRates represent: 1 foreign unit = rate base units.
  const baseDigits = currencyDigits(baseCurrency);
  const displayDigits = currencyDigits(displayCurrency);
  const raw = (amountMinor / fx.rate) * 10 ** (displayDigits - baseDigits);
  const rounded = Math.round(raw);
  if (!Number.isSafeInteger(rounded) || rounded < 0) {
    return { minor: amountMinor, converted: false };
  }
  return { minor: rounded, converted: true };
}

function entryCategoryKey(kind: Entry["kind"]): FormulaCategoryLine["key"] {
  switch (kind) {
    case "stay":
      return "stay";
    case "visit":
      return "visit";
    case "meal":
      return "meal";
    case "leg":
      return "leg";
    default:
      return "other";
  }
}

const CATEGORY_ORDER: readonly { key: FormulaCategoryLine["key"]; label: string }[] = [
  { key: "stay", label: "stays" },
  { key: "visit", label: "visits" },
  { key: "meal", label: "meals" },
  { key: "leg", label: "transport" },
  { key: "other", label: "other" },
];

// Evaluates the active disposable Lens against the current trip state.
export function evaluateLens(
  trip: Trip,
  config: LensConfig,
  options?: { readonly activeDayId?: string; readonly includeIdeas?: boolean },
): LensResult {
  const dayById = new Map<Id, Day>(trip.days.map((day) => [day.id, day]));
  const placeById = new Map<Id, Place>(trip.places.map((place) => [place.id, place]));

  switch (config.preset) {
    case "unbooked": {
      const matches: LensMatchItem[] = [];
      for (const entry of trip.entries) {
        if (!isActiveEntry(trip, entry) || isIdeaOrBucketEntry(entry, dayById)) {
          continue;
        }
        const needsBooking = UNBOOKED_KINDS.has(entry.kind) || Boolean(entry.bookBy);
        if (!needsBooking || entry.booked === true) {
          continue;
        }
        const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
        const resolved = resolveEntryCost(trip, entry);
        const badge =
          resolved.nativeMinor > 0
            ? formatMoneySafe(resolved.nativeMinor, resolved.currency)
            : entry.kind;
        matches.push({
          id: `unbooked:${entry.id}`,
          entryId: entry.id,
          ...(entry.dayId !== undefined ? { dayId: entry.dayId } : {}),
          title: entry.title,
          detail: day?.title ?? "Unscheduled",
          badge,
          tone: "warn",
        });
      }
      return {
        config,
        title: "Unbooked items",
        tag: "Unbooked",
        summary:
          matches.length === 0
            ? "Every stay, leg, and meal is booked."
            : `${matches.length} unbooked ${matches.length === 1 ? "item" : "items"}`,
        items: matches.slice(0, MAX_LENS_ROWS),
        totalCount: matches.length,
      };
    }

    case "gaps": {
      const gaps = timelineGaps(trip);
      const matches: LensMatchItem[] = gaps.map((gap) => {
        const day = gap.dayId !== undefined ? dayById.get(gap.dayId) : undefined;
        const focusEntryId = gap.fromEntryId ?? gap.toEntryId;
        return {
          id: `gap:${gap.id}`,
          ...(focusEntryId !== undefined ? { entryId: focusEntryId } : {}),
          ...(gap.dayId !== undefined ? { dayId: gap.dayId } : {}),
          title: gap.message,
          detail: day?.title ?? "Trip timeline",
          badge: gap.severity === "warn" ? "Check" : "Info",
          tone: gap.severity === "warn" ? "warn" : "info",
        };
      });
      return {
        config,
        title: "Gaps & clashes",
        tag: "Gaps",
        summary:
          matches.length === 0
            ? "No timeline gaps or clashes detected."
            : `${matches.length} timeline ${matches.length === 1 ? "item" : "items"}`,
        items: matches.slice(0, MAX_LENS_ROWS),
        totalCount: matches.length,
      };
    }

    case "under-budget": {
      const thresholdMinor = config.maxCostMinor ?? defaultThresholdMinor(trip.currency);
      const thresholdLabel = formatMoneySafe(thresholdMinor, trip.currency);
      const matches: LensMatchItem[] = [];
      for (const entry of trip.entries) {
        if (!isActiveEntry(trip, entry)) {
          continue;
        }
        const resolved = resolveEntryCost(trip, entry);
        if (resolved.baseMinor === null || resolved.baseMinor <= 0) {
          continue;
        }
        if (resolved.baseMinor > thresholdMinor) {
          continue;
        }
        const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
        matches.push({
          id: `under:${entry.id}`,
          entryId: entry.id,
          ...(entry.dayId !== undefined ? { dayId: entry.dayId } : {}),
          title: entry.title,
          detail: day?.title ?? (entry.isIdea ? "Saved idea" : "Trip"),
          badge: formatMoneySafe(resolved.baseMinor, trip.currency),
          tone: "ok",
        });
      }
      matches.sort((a, b) => a.title.localeCompare(b.title));
      return {
        config: { ...config, maxCostMinor: thresholdMinor },
        title: `Under ${thresholdLabel}`,
        tag: "Budget",
        summary:
          matches.length === 0
            ? `No priced stops at or under ${thresholdLabel}.`
            : `${matches.length} ${matches.length === 1 ? "stop" : "stops"} ≤ ${thresholdLabel}`,
        items: matches.slice(0, MAX_LENS_ROWS),
        totalCount: matches.length,
      };
    }

    case "nearby-ideas": {
      const maxKm = Math.max(0.5, config.maxDistanceKm ?? DEFAULT_NEARBY_KM);
      const activeDayId = options?.activeDayId;
      const anchorPlaces: (Place & { lat: number; lon: number })[] = [];

      if (activeDayId !== undefined && activeDayId !== "") {
        for (const entry of trip.entries) {
          if (entry.dayId !== activeDayId || !isActiveEntry(trip, entry) || entry.isIdea) {
            continue;
          }
          const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
          if (hasCoordinates(place)) {
            anchorPlaces.push(place);
          }
        }
      }

      // Fall back to stays, then all scheduled mapped stops when active day has no pins.
      if (anchorPlaces.length === 0) {
        for (const entry of trip.entries) {
          if (!isActiveEntry(trip, entry) || entry.kind !== "stay") {
            continue;
          }
          const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
          if (hasCoordinates(place)) {
            anchorPlaces.push(place);
          }
        }
      }
      if (anchorPlaces.length === 0) {
        for (const entry of trip.entries) {
          if (!isActiveEntry(trip, entry) || isIdeaOrBucketEntry(entry, dayById)) {
            continue;
          }
          const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
          if (hasCoordinates(place)) {
            anchorPlaces.push(place);
          }
        }
      }

      const ranked: { distance: number; item: LensMatchItem }[] = [];
      for (const entry of trip.entries) {
        if (!isActiveEntry(trip, entry) || !isIdeaOrBucketEntry(entry, dayById)) {
          continue;
        }
        const ideaPlace = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
        if (!hasCoordinates(ideaPlace)) {
          continue;
        }
        let nearestKm = Number.POSITIVE_INFINITY;
        let nearestName = "";
        for (const anchor of anchorPlaces) {
          const d = distanceKm(
            { lat: anchor.lat, lon: anchor.lon },
            { lat: ideaPlace.lat, lon: ideaPlace.lon },
          );
          if (d < nearestKm) {
            nearestKm = d;
            nearestName = anchor.name;
          }
        }
        if (nearestKm > maxKm || !Number.isFinite(nearestKm)) {
          continue;
        }
        ranked.push({
          distance: nearestKm,
          item: {
            id: `nearby:${entry.id}`,
            entryId: entry.id,
            ...(entry.dayId !== undefined ? { dayId: entry.dayId } : {}),
            title: entry.title,
            detail: nearestName !== "" ? `Near ${nearestName}` : ideaPlace.name,
            badge: `${nearestKm < 1 ? nearestKm.toFixed(2) : nearestKm.toFixed(1)} km`,
            tone: "info",
          },
        });
      }
      ranked.sort((a, b) => a.distance - b.distance);
      return {
        config: { ...config, maxDistanceKm: maxKm },
        title: `Ideas within ${maxKm} km`,
        tag: "Nearby",
        summary:
          anchorPlaces.length === 0
            ? "Pin a stay or stop on the map to find nearby ideas."
            : ranked.length === 0
              ? `No mapped ideas within ${maxKm} km.`
              : `${ranked.length} nearby ${ranked.length === 1 ? "idea" : "ideas"}`,
        items: ranked.slice(0, MAX_LENS_ROWS).map((entry) => entry.item),
        totalCount: ranked.length,
      };
    }

    case "split": {
      const ratio = clampRatio(config.splitRatio);
      const pctA = Math.round(ratio * 100);
      const pctB = 100 - pctA;
      const budget = tripBudget(trip);
      const includeIdeas = options?.includeIdeas === true;
      const totalMinor =
        budget.bookedMinor + budget.plannedMinor + (includeIdeas ? budget.ideasMinor : 0);
      const shareAMinor = Math.round(totalMinor * ratio);
      const shareBMinor = Math.max(0, totalMinor - shareAMinor);
      const firstTraveler = trip.travelers?.[0]?.name.trim() || "You";
      const secondTraveler = trip.travelers?.[1]?.name.trim() || "Partner";

      const splitRows: LensSplitRow[] = [
        {
          label: firstTraveler,
          sharePercent: pctA,
          amountMinor: shareAMinor,
          formatted: formatMoneySafe(shareAMinor, trip.currency),
        },
        {
          label: secondTraveler,
          sharePercent: pctB,
          amountMinor: shareBMinor,
          formatted: formatMoneySafe(shareBMinor, trip.currency),
        },
      ];
      return {
        config: { ...config, splitRatio: ratio },
        title: `Split ${pctA}/${pctB}`,
        tag: "Split",
        summary: `${formatMoneySafe(totalMinor, trip.currency)} total · ${pctA}/${pctB}${includeIdeas ? " (incl. ideas)" : ""}`,
        items: [],
        splitRows,
        totalCount: splitRows.length,
      };
    }

    case "search": {
      const rawKeyword = (config.keyword ?? "").trim();
      const needle = rawKeyword.toLowerCase();
      const matches: LensMatchItem[] = [];
      if (needle !== "") {
        for (const entry of trip.entries) {
          if (!isActiveEntry(trip, entry)) {
            continue;
          }
          const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
          const place = entry.placeId !== undefined ? placeById.get(entry.placeId) : undefined;
          const haystack = [
            entry.title,
            entry.note ?? "",
            place?.name ?? "",
            place?.address ?? "",
            day?.title ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(needle)) {
            continue;
          }
          const resolved = resolveEntryCost(trip, entry);
          matches.push({
            id: `search:${entry.id}`,
            entryId: entry.id,
            ...(entry.dayId !== undefined ? { dayId: entry.dayId } : {}),
            title: entry.title,
            detail: day?.title ?? (place?.name || "Trip"),
            ...(resolved.nativeMinor > 0
              ? { badge: formatMoneySafe(resolved.nativeMinor, resolved.currency) }
              : {}),
            tone: "info",
          });
        }
      }
      return {
        config: { ...config, keyword: rawKeyword },
        title: rawKeyword === "" ? "Keyword filter" : `Matches “${rawKeyword}”`,
        tag: "Filter",
        summary:
          rawKeyword === ""
            ? "Use Tweak to type a keyword."
            : matches.length === 0
              ? `No entries match “${rawKeyword}”.`
              : `${matches.length} ${matches.length === 1 ? "match" : "matches"}`,
        items: matches.slice(0, MAX_LENS_ROWS),
        totalCount: matches.length,
      };
    }
  }
}

// Lists currencies eligible for live display flipping in the Formula Inspector.
export function availableFormulaCurrencies(trip: Trip): readonly string[] {
  const codes = new Set<string>([trip.currency]);
  for (const code of Object.keys(trip.fxRates ?? {})) {
    codes.add(code);
  }
  return [...codes];
}

// Builds the live equation breakdown for either the full trip or a single Day Card.
export function computeSpendFormula(
  trip: Trip,
  options: {
    readonly dayId?: string;
    readonly includeIdeas: boolean;
    readonly splitPercent: number;
    readonly displayCurrency?: string;
  },
): SpendFormulaResult {
  const dayById = new Map<Id, Day>(trip.days.map((day) => [day.id, day]));
  const scopedDay = options.dayId !== undefined ? dayById.get(options.dayId) : undefined;
  const baseCurrency = trip.currency;
  const requestedDisplay =
    options.displayCurrency && options.displayCurrency !== ""
      ? options.displayCurrency
      : baseCurrency;

  const canConvertToDisplay =
    requestedDisplay === baseCurrency ||
    (trip.fxRates?.[requestedDisplay] !== undefined &&
      Number.isFinite(trip.fxRates[requestedDisplay].rate) &&
      trip.fxRates[requestedDisplay].rate > 0);
  const effectiveDisplay = canConvertToDisplay ? requestedDisplay : baseCurrency;

  const categorySums = new Map<FormulaCategoryLine["key"], number>();
  const nativeSums = new Map<string, number>();
  const missingSet = new Set<string>();
  let totalBaseMinor = 0;
  let unconvertedCount = 0;

  for (const entry of trip.entries) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    if (scopedDay !== undefined && entry.dayId !== scopedDay.id) {
      continue;
    }
    const isIdea = isIdeaOrBucketEntry(entry, dayById);
    if (isIdea && !options.includeIdeas) {
      continue;
    }
    const resolved = resolveEntryCost(trip, entry);
    if (resolved.nativeMinor <= 0) {
      continue;
    }
    if (resolved.currency !== baseCurrency) {
      nativeSums.set(
        resolved.currency,
        (nativeSums.get(resolved.currency) ?? 0) + resolved.nativeMinor,
      );
    }
    if (resolved.baseMinor === null) {
      unconvertedCount += 1;
      missingSet.add(resolved.currency);
      continue;
    }
    totalBaseMinor += resolved.baseMinor;
    const catKey = entryCategoryKey(entry.kind);
    categorySums.set(catKey, (categorySums.get(catKey) ?? 0) + resolved.baseMinor);
  }

  const convertedTotal = convertBaseMinorToDisplay(
    totalBaseMinor,
    baseCurrency,
    effectiveDisplay,
    trip,
  );

  const categories: FormulaCategoryLine[] = [];
  for (const spec of CATEGORY_ORDER) {
    const baseAmount = categorySums.get(spec.key) ?? 0;
    if (baseAmount <= 0) {
      continue;
    }
    const converted = convertBaseMinorToDisplay(baseAmount, baseCurrency, effectiveDisplay, trip);
    categories.push({
      key: spec.key,
      label: spec.label,
      amountMinor: converted.minor,
      formatted: formatMoneySafe(converted.minor, effectiveDisplay),
    });
  }

  const nativeLines: NativeCurrencyLine[] = [...nativeSums.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, nativeMinor]) => ({
      currency,
      nativeMinor,
      formatted: formatMoneySafe(nativeMinor, currency),
    }));

  const splitPercent = clampPercent(options.splitPercent);
  const perPersonMinor = Math.round((convertedTotal.minor * splitPercent) / 100);
  const expression =
    categories.length === 0
      ? `= ${formatMoneySafe(0, effectiveDisplay)}`
      : `= ${categories.map((line) => `${line.label} ${line.formatted}`).join(" + ")}`;

  return {
    scopeLabel: scopedDay !== undefined ? scopedDay.title : "Trip total",
    currency: effectiveDisplay,
    baseCurrency,
    isConverted: effectiveDisplay !== baseCurrency && convertedTotal.converted,
    totalMinor: convertedTotal.minor,
    perPersonMinor,
    splitPercent,
    includeIdeas: options.includeIdeas,
    categories,
    nativeLines,
    missingCurrencies: [...missingSet].sort(),
    unconvertedCount,
    expression,
  };
}

export function loadKeptLens(tripId: string): LensConfig | null {
  if (tripId === "" || typeof localStorage === "undefined") {
    return null;
  }
  try {
    const raw = localStorage.getItem(`${LENS_STORAGE_PREFIX}${tripId}`);
    if (raw === null) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<LensConfig>;
    if (typeof parsed.preset !== "string" || !LENS_PRESET_SET.has(parsed.preset)) {
      return null;
    }
    return {
      preset: parsed.preset as LensPresetId,
      ...(typeof parsed.keyword === "string" ? { keyword: parsed.keyword } : {}),
      ...(typeof parsed.maxCostMinor === "number" && Number.isFinite(parsed.maxCostMinor)
        ? { maxCostMinor: Math.max(0, Math.round(parsed.maxCostMinor)) }
        : {}),
      ...(typeof parsed.maxDistanceKm === "number" && Number.isFinite(parsed.maxDistanceKm)
        ? { maxDistanceKm: Math.max(0.5, parsed.maxDistanceKm) }
        : {}),
      ...(typeof parsed.splitRatio === "number" && Number.isFinite(parsed.splitRatio)
        ? { splitRatio: clampRatio(parsed.splitRatio) }
        : {}),
      kept: true,
    };
  } catch {
    return null;
  }
}

export function saveKeptLens(tripId: string, config: LensConfig | null): void {
  if (tripId === "" || typeof localStorage === "undefined") {
    return;
  }
  const key = `${LENS_STORAGE_PREFIX}${tripId}`;
  try {
    if (config === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, JSON.stringify({ ...config, kept: true }));
    }
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}
