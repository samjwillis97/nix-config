import type { Action, Day, Entry, Id, Place, Trip } from "./types.ts";

const VISIT_KIND = "visit";
const NOTE_KIND = "note";
const BUCKET_DAY_KIND = "bucket";
const MIN_LATITUDE = -90;
const MAX_LATITUDE = 90;
const MIN_LONGITUDE = -180;
const MAX_LONGITUDE = 180;
const MAX_ID_ATTEMPTS = 100;

// Allocates a fresh UUID that does not collide with IDs already in the trip.
function allocateId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") {
    throw new Error("crypto.randomUUID is required to allocate IDs");
  }
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = cryptoApi.randomUUID();
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a fresh ID");
}

function isCoordinate(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

function hasKnownAddress(place: Place): boolean {
  return place.address !== undefined && place.address.trim().length > 0;
}

function isBucketDay(day: Day): boolean {
  return (day as Day & { kind?: string }).kind === BUCKET_DAY_KIND;
}

// Builds a quick-save batch: reuse an identical place by coordinates and name,
// add the supplied address only when the place has none, and add a fresh visit.
export function savePlaceActions(
  trip: Trip,
  input: {
    lat: number;
    lon: number;
    name: string;
    address: string;
    dayId: string;
  },
): Action[] {
  // A non-empty target day that has disappeared is a stale edit target.
  const targetDay =
    input.dayId === ""
      ? undefined
      : trip.days.find((day) => day.id === input.dayId);
  if (input.dayId !== "" && targetDay === undefined) {
    throw new Error(`Stale day "${input.dayId}": the day no longer exists`);
  }
  if (!isCoordinate(input.lat, MIN_LATITUDE, MAX_LATITUDE)) {
    throw new Error("Latitude must be a finite coordinate between -90 and 90");
  }
  if (!isCoordinate(input.lon, MIN_LONGITUDE, MAX_LONGITUDE)) {
    throw new Error(
      "Longitude must be a finite coordinate between -180 and 180",
    );
  }
  if (input.name.trim().length === 0) {
    throw new Error("Place name must be a non-empty string");
  }

  const hasAddress = input.address.trim().length > 0;
  const existing = trip.places.find(
    (place) =>
      place.lat === input.lat &&
      place.lon === input.lon &&
      place.name === input.name,
  );

  const forbidden = new Set<Id>([trip.id]);
  for (const day of trip.days) {
    forbidden.add(day.id);
  }
  for (const entry of trip.entries) {
    forbidden.add(entry.id);
  }
  for (const place of trip.places) {
    forbidden.add(place.id);
  }

  const actions: Action[] = [];
  let placeId: Id;

  if (existing) {
    placeId = existing.id;
    // Preserve an existing address; only fill it when the place has none.
    if (!hasKnownAddress(existing) && hasAddress) {
      actions.push({
        op: "place.edit",
        id: existing.id,
        fields: { address: input.address },
      });
    }
  } else {
    placeId = allocateId(forbidden);
    const place: Place = {
      id: placeId,
      name: input.name,
      lat: input.lat,
      lon: input.lon,
    };
    if (hasAddress) {
      place.address = input.address;
    }
    actions.push({ op: "place.add", place });
  }

  // Scheduling an existing Notebook note or idea moves it instead of cloning.
  const unscheduled =
    input.dayId === ""
      ? undefined
      : trip.entries.find(
          (entry) =>
            entry.placeId === placeId &&
            entry.dayId === undefined &&
            entry.parentId === undefined &&
            (entry.kind === VISIT_KIND || entry.kind === NOTE_KIND),
        );
  if (unscheduled) {
    actions.push({ op: "entry.move", id: unscheduled.id, dayId: input.dayId });
    // Moving a note onto a normal day promotes it so time and cost become editable.
    if (
      targetDay !== undefined &&
      !isBucketDay(targetDay) &&
      unscheduled.kind === NOTE_KIND
    ) {
      actions.push({
        op: "entry.edit",
        id: unscheduled.id,
        fields: { kind: VISIT_KIND },
      });
    }
    return actions;
  }

  // Otherwise create a fresh visit, allowing deliberate repeat visits.
  const entry: Entry = {
    id: allocateId(forbidden),
    kind: VISIT_KIND,
    title: input.name,
    placeId,
  };
  if (input.dayId !== "") {
    entry.dayId = input.dayId;
  }
  actions.push({ op: "entry.add", entry });
  return actions;
}
