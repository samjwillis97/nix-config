import { Schema } from "effect";
import type { Action, Entry, Trip } from "./types.ts";

// The repository validates snapshots and commands before they enter the UI.
export const TripData = Schema.declare<Trip>(
  (value): value is Trip =>
    typeof value === "object" && value !== null && "days" in value,
);
export const EntryData = Schema.declare<Entry>(
  (value): value is Entry =>
    typeof value === "object" && value !== null && "kind" in value,
);
export const Actions = Schema.declare<Action[]>((value): value is Action[] =>
  Array.isArray(value),
);
