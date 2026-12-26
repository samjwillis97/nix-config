import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Kind, Mode } from "./types.ts";
import type { DaylightInfo } from "./sunlight.ts";

export const SOFT_TIME_OPTIONS = ["", "morning", "afternoon", "evening", "night"] as const;

export const SOFT_TIME_CHOICES = [
  { value: "morning", label: "Morning" },
  { value: "afternoon", label: "Afternoon" },
  { value: "evening", label: "Evening" },
  { value: "night", label: "Night" },
] as const;

export const SOFT_TIME_RANK: Record<string, number> = {
  morning: 0,
  afternoon: 1,
  evening: 2,
  night: 3,
};

export const KIND_LABELS: Record<Kind, string> = {
  visit: "Visit",
  meal: "Meal",
  stay: "Stay",
  leg: "Leg",
  note: "Note",
  group: "Group",
};

export const MODE_LABELS: Record<Mode, string> = {
  walk: "Walk",
  cycle: "Cycle",
  drive: "Drive",
  train: "Train",
  flight: "Flight",
  ferry: "Ferry",
  bus: "Bus",
  other: "Other",
};

export const PHOTON_SEARCH_ERROR = "Online search failed. Please try again.";

const PlaceOriginSchema = Schema.Literals(["local", "remote"]);

export const FoundPlaceBaseSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
});

export const FoundPlaceSchema = Schema.Struct({
  ...FoundPlaceBaseSchema.fields,
  origin: PlaceOriginSchema,
});

export const RemoteSearchStateSchema = UiSchema.TaggedEnum({
  Idle: {},
  Loading: { query: Schema.String },
  Loaded: {
    query: Schema.String,
    results: Schema.Array(FoundPlaceSchema),
  },
  Failed: { query: Schema.String, message: Schema.String },
});

export const BaseRemoteSearchStateSchema = UiSchema.TaggedEnum({
  Idle: {},
  Loading: { query: Schema.String },
  Loaded: {
    query: Schema.String,
    results: Schema.Array(FoundPlaceBaseSchema),
  },
  Failed: { query: Schema.String, message: Schema.String },
});

export const WEEKDAY_SHORT_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function safeExternalUrl(url: string | undefined): string | null {
  if (url === undefined) {
    return null;
  }
  const trimmed = url.trim();
  if (trimmed === "") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function formatDaylightPill(info: DaylightInfo): { label: string; title: string } {
  if (info.polarState === "polar-day") {
    return {
      label: "Polar day",
      title: `24h daylight (${info.timeZoneUsed})`,
    };
  }
  if (info.polarState === "polar-night") {
    return {
      label: "Polar night",
      title: `0h daylight (${info.timeZoneUsed})`,
    };
  }
  const golden = info.goldenHourLabel !== "" ? ` · Golden hour ${info.goldenHourLabel}` : "";
  return {
    label: `${info.sunriseLabel}–${info.sunsetLabel}`,
    title: `Daylight ${info.daylightHours}h (${info.timeZoneUsed})${golden}`,
  };
}

export function closedDayBadgeLabel(warning: string): string {
  const match = /closed on\s+(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)/i.exec(
    warning,
  );
  if (match) {
    return `Closed ${match[1].slice(0, 3)}`;
  }
  return "Closed day";
}
