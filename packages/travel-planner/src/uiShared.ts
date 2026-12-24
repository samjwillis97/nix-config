import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Kind, Mode } from "./types.ts";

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
