// Field-level trip patches for multi-device sync. A patch records only the
// fields, records and positions one edit changed, so concurrent edits to
// different parts of a trip merge. Applying the same patches in the same order
// is deterministic, which is what lets every device converge.

import { validateTrip } from "./model.ts";
import type { ChoiceVote, Entry, MapPingComment, Trip, TripProposal } from "./types.ts";

const COLLECTIONS = ["days", "entries", "places"] as const;
const TRIP_FIELDS = ["title", "currency", "startDate", "source", "window", "fieldCard"] as const;
const ID_FIELD = "id";

type Collection = (typeof COLLECTIONS)[number];
type Fields = Record<string, unknown>;
type TripRecord = Fields & { id: string };

// One created, edited or moved record. A null field value clears the field.
interface RecordChange {
  id: string;
  isNew?: true;
  fields?: Fields;
  // Per-voter vote diffs for option entries; null removes that voter's vote.
  votes?: Record<string, ChoiceVote | null>;
  // Per-comment diffs for map pings; null removes that comment.
  comments?: Record<string, MapPingComment | null>;
  // The record that must precede this one, or null for the first position.
  // Absent when the record keeps its position.
  after?: string | null;
}

interface CollectionPatch {
  removed: string[];
  changed: RecordChange[];
}

export interface TripPatch {
  fields: Fields;
  // Per-currency FX rate diffs; null removes that currency key.
  fxRates?: Record<string, unknown | null>;
  // Per-proposal diffs keyed by proposal ID; null removes that proposal.
  proposals?: Record<string, TripProposal | null>;
  // Per-item checklist patch supporting concurrent edits, check-offs and reorders.
  checklist?: CollectionPatch;
  // Per-item attachment manifest patch supporting concurrent uploads and removals.
  attachments?: CollectionPatch;
  // Per-traveler patch supporting concurrent additions, renames and reorders.
  travelers?: CollectionPatch;
  // Optional map ping patch supporting concurrent drops, edits, replies and elevation.
  pings?: CollectionPatch;
  days: CollectionPatch;
  entries: CollectionPatch;
  places: CollectionPatch;
}

// Reads one collection as generic records so the three share one code path.
function recordsOf(trip: Trip, collection: Collection): TripRecord[] {
  return trip[collection] as unknown as TripRecord[];
}

// Compares JSON-safe field values structurally.
function isSameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

// Lists the fields that differ, using null for fields absent from `after`.
function diffFields(before: Fields, after: Fields, keys: Iterable<string>): Fields {
  const changed: Fields = {};
  for (const key of keys) {
    if (key === ID_FIELD || isSameValue(before[key], after[key])) {
      continue;
    }

    changed[key] = after[key] ?? null;
  }

  return changed;
}

// Finds the largest set of surviving records already in the right relative
// order, so a single move does not rewrite the position of its neighbours.
function stableIds(beforeIds: string[], afterIds: string[]): Set<string> {
  const position = new Map(beforeIds.map((id, index) => [id, index]));
  const kept = afterIds.filter((id) => position.has(id));
  const lengths: number[] = [];
  const previous: number[] = [];
  let best = -1;

  // Longest increasing subsequence over the original positions.
  for (let index = 0; index < kept.length; index += 1) {
    lengths[index] = 1;
    previous[index] = -1;
    for (let earlier = 0; earlier < index; earlier += 1) {
      const isIncreasing = (position.get(kept[earlier]) ?? 0) < (position.get(kept[index]) ?? 0);
      if (isIncreasing && lengths[earlier] + 1 > lengths[index]) {
        lengths[index] = lengths[earlier] + 1;
        previous[index] = earlier;
      }
    }

    if (best === -1 || lengths[index] > lengths[best]) {
      best = index;
    }
  }

  const stable = new Set<string>();
  for (let index = best; index !== -1; index = previous[index]) {
    stable.add(kept[index]);
  }

  return stable;
}

// Diffs per-voter vote maps so concurrent votes on the same entry merge cleanly.
function diffVotes(
  before: Record<string, ChoiceVote> | undefined,
  after: Record<string, ChoiceVote> | undefined,
): Record<string, ChoiceVote | null> | undefined {
  const left = before ?? {};
  const right = after ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const diff: Record<string, ChoiceVote | null> = {};
  for (const key of keys) {
    if (left[key] === right[key]) {
      continue;
    }

    diff[key] = right[key] ?? null;
  }

  return Object.keys(diff).length > 0 ? diff : undefined;
}

// Diffs per-comment ping threads so concurrent replies on the same ping merge cleanly.
function diffPingComments(
  before: MapPingComment[] | undefined,
  after: MapPingComment[] | undefined,
): Record<string, MapPingComment | null> | undefined {
  const left = new Map((before ?? []).map((comment) => [comment.id, comment]));
  const right = new Map((after ?? []).map((comment) => [comment.id, comment]));
  const ids = new Set([...left.keys(), ...right.keys()]);
  const diff: Record<string, MapPingComment | null> = {};
  for (const id of ids) {
    const prev = left.get(id);
    const next = right.get(id);
    if (isSameValue(prev, next)) {
      continue;
    }

    diff[id] = next ?? null;
  }

  return Object.keys(diff).length > 0 ? diff : undefined;
}

// Diffs one ordered collection into removals and per-record changes.
function diffCollection(
  before: TripRecord[],
  after: TripRecord[],
  perKeyVotes = false,
  perKeyComments = false,
): CollectionPatch {
  const beforeById = new Map(before.map((record) => [record.id, record]));
  const afterIds = after.map((record) => record.id);
  const survivingIds = new Set(afterIds);
  const stable = stableIds(
    before.map((record) => record.id),
    afterIds,
  );
  const changed: RecordChange[] = [];

  for (const [index, record] of after.entries()) {
    const original = beforeById.get(record.id);
    const base: Record<string, unknown> = original ?? {};
    const keys = new Set([...Object.keys(base), ...Object.keys(record)]);
    if (perKeyVotes) {
      keys.delete("votes");
    }
    if (perKeyComments) {
      keys.delete("comments");
    }
    const fields = diffFields(base, record, keys);
    const votes = perKeyVotes
      ? diffVotes(
          base.votes as Record<string, ChoiceVote> | undefined,
          record.votes as Record<string, ChoiceVote> | undefined,
        )
      : undefined;
    const comments = perKeyComments
      ? diffPingComments(
          base.comments as MapPingComment[] | undefined,
          record.comments as MapPingComment[] | undefined,
        )
      : undefined;
    const change: RecordChange = { id: record.id };

    if (original === undefined) {
      change.isNew = true;
    }

    if (Object.keys(fields).length > 0) {
      change.fields = fields;
    }

    if (votes !== undefined) {
      change.votes = votes;
    }

    if (comments !== undefined) {
      change.comments = comments;
    }

    if (!stable.has(record.id)) {
      change.after = index === 0 ? null : afterIds[index - 1];
    }

    if (
      change.fields !== undefined ||
      change.votes !== undefined ||
      change.comments !== undefined ||
      change.after !== undefined
    ) {
      changed.push(change);
    }
  }

  return {
    removed: before.map((record) => record.id).filter((id) => !survivingIds.has(id)),
    changed,
  };
}

// Diffs per-currency FX rate maps so concurrent updates to distinct currencies merge cleanly.
function diffFxRates(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
): Record<string, unknown | null> | undefined {
  const left = before ?? {};
  const right = after ?? {};
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  const diff: Record<string, unknown | null> = {};
  for (const key of keys) {
    if (isSameValue(left[key], right[key])) {
      continue;
    }

    diff[key] = right[key] ?? null;
  }

  return Object.keys(diff).length > 0 ? diff : undefined;
}

// Diffs proposals keyed by proposal ID so concurrent additions and dismissals merge cleanly.
function diffProposals(
  before: TripProposal[] | undefined,
  after: TripProposal[] | undefined,
): Record<string, TripProposal | null> | undefined {
  const left = new Map((before ?? []).map((proposal) => [proposal.id, proposal]));
  const right = new Map((after ?? []).map((proposal) => [proposal.id, proposal]));
  const ids = new Set([...left.keys(), ...right.keys()]);
  const diff: Record<string, TripProposal | null> = {};
  for (const id of ids) {
    const prev = left.get(id);
    const next = right.get(id);
    if (isSameValue(prev, next)) {
      continue;
    }

    diff[id] = next ?? null;
  }

  return Object.keys(diff).length > 0 ? diff : undefined;
}

// Builds the patch that turns `before` into `after`, ignoring revisions because
// each device counts its own.
export function diffTrips(before: Trip, after: Trip): TripPatch {
  const fxRates = diffFxRates(
    before.fxRates as Record<string, unknown> | undefined,
    after.fxRates as Record<string, unknown> | undefined,
  );
  const proposals = diffProposals(before.proposals, after.proposals);
  const checklist = diffCollection(
    (before.checklist ?? []) as unknown as TripRecord[],
    (after.checklist ?? []) as unknown as TripRecord[],
  );
  const hasChecklistChanges = checklist.removed.length > 0 || checklist.changed.length > 0;
  const attachments = diffCollection(
    (before.attachments ?? []) as unknown as TripRecord[],
    (after.attachments ?? []) as unknown as TripRecord[],
  );
  const hasAttachmentChanges = attachments.removed.length > 0 || attachments.changed.length > 0;
  const travelers = diffCollection(
    (before.travelers ?? []) as unknown as TripRecord[],
    (after.travelers ?? []) as unknown as TripRecord[],
  );
  const hasTravelerChanges = travelers.removed.length > 0 || travelers.changed.length > 0;
  const pings = diffCollection(
    (before.pings ?? []) as unknown as TripRecord[],
    (after.pings ?? []) as unknown as TripRecord[],
    false,
    true,
  );
  const hasPingChanges = pings.removed.length > 0 || pings.changed.length > 0;
  const patch: TripPatch = {
    fields: diffFields(before as unknown as Fields, after as unknown as Fields, TRIP_FIELDS),
    ...(fxRates === undefined ? {} : { fxRates }),
    ...(proposals === undefined ? {} : { proposals }),
    ...(hasChecklistChanges ? { checklist } : {}),
    ...(hasAttachmentChanges ? { attachments } : {}),
    ...(hasTravelerChanges ? { travelers } : {}),
    ...(hasPingChanges ? { pings } : {}),
    days: diffCollection(recordsOf(before, "days"), recordsOf(after, "days")),
    entries: diffCollection(recordsOf(before, "entries"), recordsOf(after, "entries"), true),
    places: diffCollection(recordsOf(before, "places"), recordsOf(after, "places")),
  };
  return structuredClone(patch);
}

// Reports whether a patch changes nothing.
export function isEmptyPatch(patch: TripPatch): boolean {
  return (
    Object.keys(patch.fields).length === 0 &&
    (patch.fxRates === undefined || Object.keys(patch.fxRates).length === 0) &&
    (patch.proposals === undefined || Object.keys(patch.proposals).length === 0) &&
    (patch.checklist === undefined ||
      (patch.checklist.removed.length === 0 && patch.checklist.changed.length === 0)) &&
    (patch.attachments === undefined ||
      (patch.attachments.removed.length === 0 && patch.attachments.changed.length === 0)) &&
    (patch.travelers === undefined ||
      (patch.travelers.removed.length === 0 && patch.travelers.changed.length === 0)) &&
    (patch.pings === undefined ||
      (patch.pings.removed.length === 0 && patch.pings.changed.length === 0)) &&
    COLLECTIONS.every(
      (collection) =>
        patch[collection].removed.length === 0 && patch[collection].changed.length === 0,
    )
  );
}

// Writes changed fields onto a record, removing the ones cleared with null.
function assignFields(target: Fields, fields: Fields): void {
  for (const [key, value] of Object.entries(fields)) {
    if (value === null) {
      delete target[key];
      continue;
    }

    target[key] = value;
  }
}

// Applies per-voter vote diffs without clobbering concurrent votes by other companions.
function applyVotesPatch(target: Fields, patch: Record<string, ChoiceVote | null>): void {
  const nextVotes: Record<string, ChoiceVote> = {
    ...(target.votes as Record<string, ChoiceVote> | undefined),
  };
  for (const [voter, vote] of Object.entries(patch)) {
    if (vote === null) {
      delete nextVotes[voter];
      continue;
    }

    nextVotes[voter] = vote;
  }

  if (Object.keys(nextVotes).length === 0) {
    delete target.votes;
    return;
  }

  target.votes = nextVotes;
}

// Applies per-comment diffs on a map ping without clobbering concurrent replies.
function applyPingCommentsPatch(
  target: Fields,
  patch: Record<string, MapPingComment | null>,
): void {
  const existing = Array.isArray(target.comments) ? (target.comments as MapPingComment[]) : [];
  const byId = new Map<string, MapPingComment>(existing.map((comment) => [comment.id, comment]));
  for (const [id, comment] of Object.entries(patch)) {
    if (comment === null) {
      byId.delete(id);
      continue;
    }

    byId.set(id, comment);
  }

  target.comments = [...byId.values()].sort(
    (left, right) =>
      Date.parse(left.createdAt) - Date.parse(right.createdAt) || left.id.localeCompare(right.id),
  );
}

// Applies removals, edits, inserts and moves to one collection in place.
function applyCollection(records: TripRecord[], patch: CollectionPatch): void {
  for (const id of patch.removed) {
    const index = records.findIndex((record) => record.id === id);
    if (index !== -1) {
      records.splice(index, 1);
    }
  }

  for (const change of patch.changed) {
    let index = records.findIndex((record) => record.id === change.id);

    // An edit to a record another device already deleted stays deleted.
    if (index === -1 && change.isNew !== true) {
      continue;
    }

    if (index === -1) {
      index = records.push({ id: change.id }) - 1;
    }

    const record = records[index];
    assignFields(record, change.fields ?? {});
    if (change.votes !== undefined) {
      applyVotesPatch(record, change.votes);
    }
    if (change.comments !== undefined) {
      applyPingCommentsPatch(record, change.comments);
    }
    if (change.after === undefined) {
      continue;
    }

    // Keep the current position when the anchor record no longer exists.
    const hasAnchor =
      change.after === null || records.some((candidate) => candidate.id === change.after);
    if (!hasAnchor) {
      continue;
    }

    records.splice(index, 1);
    const anchorIndex = records.findIndex((candidate) => candidate.id === change.after);
    records.splice(anchorIndex + 1, 0, record);
  }
}

// Reports whether following parents from an entry leads back to a seen entry.
function hasParentCycle(entry: Entry, entryById: Map<string, Entry>): boolean {
  const seen = new Set<string>();
  let current: Entry | undefined = entry;
  while (current !== undefined) {
    if (seen.has(current.id)) {
      return true;
    }

    seen.add(current.id);
    current = current.parentId === undefined ? undefined : entryById.get(current.parentId);
  }

  return false;
}

// Clears references that concurrent edits left dangling. An entry added to a
// day another device deleted moves to the notebook instead of disappearing.
function repairReferences(trip: Trip): void {
  const dayIds = new Set(trip.days.map((day) => day.id));
  const placeIds = new Set(trip.places.map((place) => place.id));
  const entryById = new Map(trip.entries.map((entry) => [entry.id, entry]));

  for (const entry of trip.entries) {
    if (entry.dayId !== undefined && !dayIds.has(entry.dayId)) {
      delete entry.dayId;
    }

    if (entry.placeId !== undefined && !placeIds.has(entry.placeId)) {
      delete entry.placeId;
    }

    if (entry.toPlaceId !== undefined && !placeIds.has(entry.toPlaceId)) {
      delete entry.toPlaceId;
    }

    if (entry.activeOptionId !== undefined && !entryById.has(entry.activeOptionId)) {
      delete entry.activeOptionId;
    }
  }

  // Day repairs above must finish first because parents must share their day.
  for (const entry of trip.entries) {
    if (entry.parentId === undefined) {
      continue;
    }

    const parent = entryById.get(entry.parentId);
    if (parent === undefined || parent.dayId !== entry.dayId || hasParentCycle(entry, entryById)) {
      delete entry.parentId;
    }
  }

  if (trip.proposals !== undefined) {
    for (const proposal of trip.proposals) {
      if (proposal.targetDayId !== undefined && !dayIds.has(proposal.targetDayId)) {
        delete proposal.targetDayId;
      }
    }
  }

  if (trip.checklist !== undefined) {
    trip.checklist = trip.checklist.map((item) => {
      if (item.entryId !== undefined && !entryById.has(item.entryId)) {
        const next = { ...item };
        delete (next as { entryId?: string }).entryId;
        return next;
      }
      return item;
    });
  }

  if (trip.attachments !== undefined) {
    const remaining = trip.attachments.filter((item) => entryById.has(item.entryId));
    if (remaining.length === 0) {
      delete trip.attachments;
    } else {
      trip.attachments = remaining;
    }
  }

  if (trip.pings !== undefined) {
    trip.pings = trip.pings.map((ping) => {
      if (ping.elevatedEntryId !== undefined && !entryById.has(ping.elevatedEntryId)) {
        const next = { ...ping };
        delete next.elevatedEntryId;
        return next;
      }
      return ping;
    });
  }
}

// Applies per-ping additions, edits, threaded comment merges, removals and reorders.
function applyPingsPatch(target: Trip, patch: CollectionPatch | undefined): void {
  if (patch === undefined) {
    return;
  }

  const records: TripRecord[] = (target.pings ?? []).map((ping) => ({
    ...ping,
    comments: [...ping.comments],
  })) as unknown as TripRecord[];
  applyCollection(records, patch);
  for (const record of records) {
    if (!Array.isArray(record.comments)) {
      record.comments = [];
    }
  }
  if (records.length === 0) {
    delete target.pings;
    return;
  }

  target.pings = records as unknown as Trip["pings"];
}

// Applies per-item attachment manifest additions and removals.
function applyAttachmentsPatch(target: Trip, patch: CollectionPatch | undefined): void {
  if (patch === undefined) {
    return;
  }

  const records: TripRecord[] = (target.attachments ?? []).map((item) => ({
    ...item,
  })) as unknown as TripRecord[];
  applyCollection(records, patch);
  if (records.length === 0) {
    delete target.attachments;
    return;
  }

  target.attachments = records as unknown as Trip["attachments"];
}

// Applies per-item checklist edits, additions, removals, and reorders.
function applyChecklistPatch(target: Trip, patch: CollectionPatch | undefined): void {
  if (patch === undefined) {
    return;
  }

  const records: TripRecord[] = (target.checklist ?? []).map((item) => ({
    ...item,
  })) as unknown as TripRecord[];
  applyCollection(records, patch);
  if (records.length === 0) {
    delete target.checklist;
    return;
  }

  target.checklist = records as unknown as Trip["checklist"];
}

// Applies per-traveler additions, renames, removals and reorders.
function applyTravelersPatch(target: Trip, patch: CollectionPatch | undefined): void {
  if (patch === undefined) {
    return;
  }

  const records: TripRecord[] = (target.travelers ?? []).map((traveler) => ({
    ...traveler,
  })) as unknown as TripRecord[];
  applyCollection(records, patch);
  if (records.length === 0) {
    delete target.travelers;
    return;
  }

  target.travelers = records as unknown as Trip["travelers"];
}

// Applies per-proposal updates without clobbering unrelated concurrent proposals.
function applyProposalsPatch(
  target: Trip,
  patch: Record<string, TripProposal | null> | undefined,
): void {
  if (patch === undefined) {
    return;
  }

  const byId = new Map((target.proposals ?? []).map((proposal) => [proposal.id, proposal]));
  for (const [id, value] of Object.entries(patch)) {
    if (value === null) {
      byId.delete(id);
      continue;
    }

    byId.set(id, value);
  }

  if (byId.size === 0) {
    delete target.proposals;
    return;
  }

  target.proposals = [...byId.values()];
}

// Applies per-currency FX rate updates without overwriting unrelated currency entries.
function applyFxRatesPatch(target: Trip, patch: Record<string, unknown | null> | undefined): void {
  if (patch === undefined) {
    return;
  }

  const nextRates: Fields = {
    ...(target.fxRates as Record<string, unknown> | undefined),
  };
  for (const [currency, value] of Object.entries(patch)) {
    if (value === null) {
      delete nextRates[currency];
      continue;
    }

    nextRates[currency] = value;
  }

  if (Object.keys(nextRates).length === 0) {
    delete target.fxRates;
    return;
  }

  target.fxRates = nextRates as unknown as Trip["fxRates"];
}

// Applies a patch and returns a new valid trip with an unchanged revision.
// Throws when the result is invalid, in the same way on every device.
export function applyPatch(trip: Trip, patch: TripPatch): Trip {
  const next = structuredClone(trip);
  const cloned = structuredClone(patch);
  assignFields(next as unknown as Fields, cloned.fields);
  applyFxRatesPatch(next, cloned.fxRates);
  applyProposalsPatch(next, cloned.proposals);
  applyChecklistPatch(next, cloned.checklist);
  applyAttachmentsPatch(next, cloned.attachments);
  applyTravelersPatch(next, cloned.travelers);
  applyPingsPatch(next, cloned.pings);
  for (const collection of COLLECTIONS) {
    applyCollection(recordsOf(next, collection), cloned[collection]);
  }

  repairReferences(next);
  return validateTrip({ ...next, id: trip.id, revision: trip.revision });
}
