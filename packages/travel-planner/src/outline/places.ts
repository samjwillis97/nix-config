import { activeAtMention, insertMentionText } from "../mentions.ts";
import { mergeSearchResults, searchLocalPlaces } from "../photon.ts";
import type { FoundPlace } from "../photon.ts";
import type { AtQuery } from "../recognize.ts";
import type { Action, Id, Place, Trip } from "../types.ts";
import { allocateId, draftOf, findEntry, findPlace, setDraft, usedIds } from "./helpers.ts";
import {
  AT_QUERY_CLAUSE_BREAK_PATTERN,
  CAPTURE_SOURCE_PREFIX,
  ENTRY_SOURCE_PREFIX,
  NOTE_KIND,
  RemoteStateSchema,
  VISIT_KIND,
  type AtState,
  type CaptureDraft,
  type LivingOutlineModel,
} from "./types.ts";

export function stripUrlOrCoords(text: string): string {
  const withoutUrls = text.replace(/https?:\/\/\S+/gi, " ");
  const withoutCoords = withoutUrls.replace(
    /(?<![\d.])-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?(?![\d.])/g,
    " ",
  );
  return withoutCoords.replace(/\s{2,}/g, " ").trim();
}

function placeIdFromFound(result: FoundPlace): string | null {
  if (result.origin !== "local") {
    return null;
  }
  return result.id.startsWith("place:") ? result.id.slice("place:".length) : null;
}

export function atResultsFor(
  trip: Trip,
  at: AtState | null,
  source: string,
): {
  results: ReadonlyArray<FoundPlace>;
  loading: boolean;
  loaded: boolean;
  error: string | null;
} {
  if (at === null || at.source !== source) {
    return { results: [], loading: false, loaded: false, error: null };
  }
  const trimmed = at.query.trim();
  const local = searchLocalPlaces(trip.places, at.query);
  const remoteLoaded = at.remote._tag === "Loaded" && at.remote.query === trimmed;
  const remote = remoteLoaded ? at.remote.results : [];
  const loading = at.remote._tag === "Loading" && at.remote.query === trimmed;
  const error =
    at.remote._tag === "Failed" && at.remote.query === trimmed ? at.remote.message : null;
  return {
    results: mergeSearchResults(local, remote),
    loading,
    loaded: remoteLoaded,
    error,
  };
}

function atQueryHasAnyMatch(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  query: string,
): boolean {
  if (searchLocalPlaces(trip.places, query).length > 0) {
    return true;
  }
  const at = model.at;
  return (
    at !== null &&
    at.source === source &&
    at.remote._tag === "Loaded" &&
    at.remote.query === query.trim() &&
    at.remote.results.length > 0
  );
}

function pickedPlaceNameForSource(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
): string | undefined {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    return (
      draft.pendingPlace?.name ??
      findPlace(trip, draft.placeId !== "" ? draft.placeId : undefined)?.name
    );
  }
  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    return findPlace(trip, entry?.placeId)?.name;
  }
  return undefined;
}

// Closes @ suggestions once the query turns into trailing prose or an unmatched completed mention.
function detectAtQueryForOutline(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  const detected = activeAtMention(text, cursor, {
    pickedName: pickedPlaceNameForSource(trip, model, source),
    resolvedNames: trip.places.map((place) => place.name),
  });
  if (detected === null) {
    return null;
  }
  if (AT_QUERY_CLAUSE_BREAK_PATTERN.test(detected.query)) {
    return null;
  }
  const rawQuery = text.slice(detected.start + 1, detected.end);
  const completedMention = rawQuery !== rawQuery.trimEnd();
  if (completedMention && !atQueryHasAnyMatch(trip, model, source, detected.query)) {
    return null;
  }
  return detected;
}

export function pickedAtResult(trip: Trip, at: AtState, source: string): FoundPlace | undefined {
  const { results } = atResultsFor(trip, at, source);
  if (results.length === 0) {
    return undefined;
  }
  if (at.activeIndex >= 0 && at.activeIndex < results.length) {
    return results[at.activeIndex];
  }
  if (results.length === 1) {
    return results[0];
  }
  return undefined;
}

export function syncAtState(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): LivingOutlineModel {
  const detected = detectAtQueryForOutline(trip, model, source, text, cursor);
  if (detected === null) {
    if (model.at !== null && model.at.source === source) {
      return { ...model, at: null };
    }
    return model;
  }
  const prev = model.at;
  const keepRemote =
    prev !== null && prev.source === source && prev.query.trim() === detected.query.trim();
  return {
    ...model,
    at: {
      source,
      query: detected.query,
      start: detected.start,
      end: detected.end,
      activeIndex: keepRemote ? prev.activeIndex : -1,
      remote: keepRemote ? prev.remote : RemoteStateSchema.Idle(),
    },
  };
}

function atQueryForPickedSource(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  if (model.at !== null && model.at.source === source) {
    return {
      start: model.at.start,
      end: model.at.end,
      query: model.at.query,
    };
  }
  return detectAtQueryForOutline(trip, model, source, text, cursor);
}

// Pure helper to link a picked local or remote Photon place into either a capture draft or existing entry.
export function resolvePickedAtOption(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  result: FoundPlace,
): {
  nextModel: LivingOutlineModel;
  actions?: Action[];
  focusCaptureZone?: string;
  focusEntryId?: Id;
  focusCursor?: number;
} {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    const token = atQueryForPickedSource(trip, model, source, draft.text, draft.cursor);
    const inserted =
      token !== null
        ? insertMentionText(draft.text, token, result.name)
        : insertMentionText(
            draft.text,
            { start: draft.text.length, end: draft.text.length },
            result.name,
          );
    const localId = placeIdFromFound(result);
    const nextDraft: CaptureDraft = {
      ...draft,
      text: inserted.text,
      cursor: inserted.cursor,
      placeId: localId ?? "",
      pendingPlace:
        localId === null
          ? {
              name: result.name,
              address: result.address,
              lat: result.lat,
              lon: result.lon,
            }
          : null,
    };
    return {
      nextModel: setDraft({ ...model, at: null }, zone, nextDraft),
      focusCaptureZone: zone,
      focusCursor: inserted.cursor,
    };
  }

  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    if (!entry) {
      return { nextModel: { ...model, at: null } };
    }
    const editingTitle =
      model.editingEntry?.id === entryId ? model.editingEntry.title : entry.title;
    const editingCursor =
      model.editingEntry?.id === entryId ? model.editingEntry.cursor : editingTitle.length;
    const token = atQueryForPickedSource(trip, model, source, editingTitle, editingCursor);
    const inserted =
      token !== null
        ? insertMentionText(editingTitle, token, result.name)
        : insertMentionText(
            editingTitle,
            { start: editingTitle.length, end: editingTitle.length },
            result.name,
          );
    const nextTitle = inserted.text.trim();
    const localId = placeIdFromFound(result);
    const actions: Action[] = [];
    let placeId: Id;

    if (localId !== null) {
      placeId = localId;
    } else {
      const forbidden = usedIds(trip);
      placeId = allocateId(forbidden);
      const place: Place = {
        id: placeId,
        name: result.name,
        lat: result.lat,
        lon: result.lon,
      };
      if (result.address !== "") {
        place.address = result.address;
      }
      actions.push({ op: "place.add", place });
    }

    actions.push({
      op: "entry.edit",
      id: entry.id,
      fields: {
        title: nextTitle,
        placeId,
        kind: entry.kind === NOTE_KIND ? VISIT_KIND : entry.kind,
      },
    });

    const nextEditing =
      model.editingEntry?.id === entryId
        ? { ...model.editingEntry, title: inserted.text, cursor: inserted.cursor }
        : model.editingEntry;

    return {
      nextModel: { ...model, at: null, editingEntry: nextEditing },
      actions,
      focusEntryId: entry.id,
      focusCursor: inserted.cursor,
    };
  }

  return { nextModel: { ...model, at: null } };
}
