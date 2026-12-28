import type {
  Action,
  Batch,
  ChecklistCategory,
  ChecklistItem,
  ChoiceVote,
  Day,
  DayKind,
  Entry,
  ExpenseSplit,
  FxRate,
  Id,
  Kind,
  MapPing,
  MapPingComment,
  Mode,
  Place,
  ProposalSource,
  SplitMode,
  Traveler,
  Trip,
  TripAttachment,
  TripFieldCard,
  TripProposal,
} from "./types.ts";
import { convertMinor, currencyDigits, formatMoney } from "./fx.ts";
import {
  ALLOWED_VAULT_MIME_TYPES,
  MAX_VAULT_FILES_PER_ENTRY,
  MAX_VAULT_FILE_BYTES,
} from "./vault.ts";

const DEFAULT_TITLE = "Untitled trip";
const DEFAULT_CURRENCY = "USD";
const INITIAL_REVISION = 1;
const MAX_ID_LENGTH = 200;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const CURRENCY_PATTERN = /^[A-Z]{3}$/;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
};
const CONTROL_PATTERN = { test: hasControlChar };
const DAY_KINDS: readonly DayKind[] = ["day", "bucket"];
const KINDS: readonly Kind[] = ["note", "visit", "stay", "leg", "meal", "group"];
const MODES: readonly Mode[] = [
  "walk",
  "cycle",
  "drive",
  "train",
  "flight",
  "ferry",
  "bus",
  "other",
];
const FX_SOURCES = ["manual", "live"] as const;
const FX_SOURCE_SET = new Set<string>(FX_SOURCES);
const DAY_KIND_SET = new Set<string>(DAY_KINDS);
const KIND_SET = new Set<string>(KINDS);
const MODE_SET = new Set<string>(MODES);
const FXRATE_KEYS = ["rate", "source", "updatedAt"] as const;
const FIELD_CARD_CATEGORIES = ["allergy", "dietary", "medical", "emergency"] as const;
const FIELD_CARD_CATEGORY_SET = new Set<string>(FIELD_CARD_CATEGORIES);
const FIELD_CARD_KEYS = ["category", "headline", "detail"] as const;
const CHECKLIST_CATEGORIES: readonly ChecklistCategory[] = ["booking", "prep", "packing"];
const CHECKLIST_CATEGORY_SET = new Set<string>(CHECKLIST_CATEGORIES);
const CHECKLIST_ITEM_KEYS = [
  "id",
  "text",
  "category",
  "done",
  "dueDate",
  "entryId",
  "url",
  "quantity",
  "note",
] as const;
const CHECKLIST_ITEM_EDIT_KEYS = [
  "text",
  "category",
  "done",
  "dueDate",
  "entryId",
  "url",
  "quantity",
  "note",
] as const;
const PROPOSAL_SOURCE_KEYS = ["label", "url"] as const;
const TRAVELER_KEYS = ["id", "name"] as const;
const SPLIT_MODES: readonly SplitMode[] = ["equal", "exact", "percent"];
const SPLIT_MODE_SET = new Set<string>(SPLIT_MODES);
const EXPENSE_SPLIT_KEYS = ["travelerId", "amountMinor", "percent"] as const;
const CHOICE_VOTES: readonly ChoiceVote[] = ["up", "veto"];
const CHOICE_VOTE_SET = new Set<string>(CHOICE_VOTES);

const TRIP_KEYS = [
  "id",
  "revision",
  "title",
  "currency",
  "startDate",
  "source",
  "window",
  "fxRates",
  "fieldCard",
  "proposals",
  "checklist",
  "attachments",
  "travelers",
  "pings",
  "days",
  "entries",
  "places",
] as const;
const MAP_PING_COMMENT_KEYS = ["id", "author", "text", "createdAt"] as const;
const MAP_PING_KEYS = [
  "id",
  "title",
  "desc",
  "lat",
  "lon",
  "author",
  "createdAt",
  "elevatedEntryId",
  "comments",
] as const;
const MAP_PING_EDIT_KEYS = ["title", "desc", "lat", "lon", "author", "elevatedEntryId"] as const;
const ATTACHMENT_KEYS = [
  "id",
  "entryId",
  "name",
  "mimeType",
  "sizeBytes",
  "addedAt",
  "addedBy",
] as const;
const ALLOWED_ATTACHMENT_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_VAULT_MIME_TYPES);
const PROPOSAL_KEYS = [
  "id",
  "authorLabel",
  "title",
  "rationale",
  "targetDayId",
  "createdAt",
  "verifiedAt",
  "sources",
  "actions",
] as const;
const FORBIDDEN_PROPOSAL_OPS = new Set<string>(["proposal.add", "proposal.dismiss"]);
const DAY_KEYS = ["id", "title", "date", "note", "kind", "flex"] as const;
const PLACE_KEYS = [
  "id",
  "name",
  "address",
  "lat",
  "lon",
  "hoursNote",
  "officialUrl",
  "verifiedAt",
  "closedDays",
] as const;
const ENTRY_KEYS = [
  "id",
  "kind",
  "title",
  "note",
  "dayId",
  "parentId",
  "placeId",
  "toPlaceId",
  "mode",
  "date",
  "time",
  "zone",
  "endDate",
  "endTime",
  "endZone",
  "number",
  "booked",
  "done",
  "isIdea",
  "costMinor",
  "costCurrency",
  "fxRateFixed",
  "actualCostMinor",
  "paidBy",
  "splitMode",
  "splitAmong",
  "votes",
  "source",
  "activeOptionId",
  "durationMin",
  "softTime",
  "bookBy",
  "cancelBy",
] as const;
const ENTRY_EDIT_KEYS = [
  "kind",
  "title",
  "note",
  "placeId",
  "toPlaceId",
  "mode",
  "date",
  "time",
  "zone",
  "endDate",
  "endTime",
  "endZone",
  "number",
  "booked",
  "done",
  "isIdea",
  "costMinor",
  "costCurrency",
  "fxRateFixed",
  "actualCostMinor",
  "paidBy",
  "splitMode",
  "splitAmong",
  "votes",
  "source",
  "activeOptionId",
  "durationMin",
  "softTime",
  "bookBy",
  "cancelBy",
] as const;
const TRIP_EDIT_KEYS = [
  "title",
  "currency",
  "startDate",
  "source",
  "window",
  "fxRates",
  "fieldCard",
  "travelers",
] as const;

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertObject(value: unknown, path: string, allowed: readonly string[]): UnknownRecord {
  if (!isRecord(value)) {
    throw new Error(`${path} must be an object`);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new Error(`Unknown field "${key}" at ${path}`);
    }
  }
  return value;
}

function assertRequired(record: UnknownRecord, keys: readonly string[], path: string): void {
  for (const key of keys) {
    if (!Object.hasOwn(record, key) || record[key] === undefined) {
      throw new Error(`Missing required field "${key}" at ${path}`);
    }
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function readRequiredString(value: unknown, path: string): string {
  if (!isNonEmptyString(value)) {
    throw new Error(`${path} must be a non-empty string`);
  }
  return value;
}

function readOptionalString(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${path} must be a string`);
  }
  return value;
}

function readId(value: unknown, path: string): Id {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_ID_LENGTH ||
    !ID_PATTERN.test(value)
  ) {
    throw new Error(`Invalid ID at ${path}: expected a non-empty safe identifier`);
  }
  return value;
}

function readOptionalId(value: unknown, path: string): Id | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  return readId(value, path);
}

function readCurrency(value: unknown, path: string): string {
  if (typeof value !== "string" || !CURRENCY_PATTERN.test(value)) {
    throw new Error(`${path} must be a three-letter uppercase currency code`);
  }
  return value;
}

function readRevision(value: unknown, path: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer`);
  }
  return value;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return leap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) {
    return 30;
  }
  return 31;
}

function parseDate(value: string): { year: number; month: number; day: number } | undefined {
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return undefined;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) {
    return undefined;
  }
  return { year, month, day };
}

function isValidDate(value: unknown): value is string {
  return typeof value === "string" && parseDate(value) !== undefined;
}

function readDateOption(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (!isValidDate(value)) {
    throw new Error(`${path} must be a valid calendar date in YYYY-MM-DD form`);
  }
  return value;
}

function readTimeOption(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !TIME_PATTERN.test(value)) {
    throw new Error(`${path} must be a valid time in HH:mm form`);
  }
  return value;
}

function readZoneOption(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (!isNonEmptyString(value)) {
    throw new Error(`${path} must be a non-empty zone string`);
  }
  if (CONTROL_PATTERN.test(value)) {
    throw new Error(`${path} contains control characters`);
  }
  return value;
}

function readBooleanOption(value: unknown, path: string): boolean | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "boolean") {
    throw new Error(`${path} must be a boolean`);
  }
  return value;
}

function readCostOption(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer amount in minor units`);
  }
  return value;
}

function readCostCurrencyOption(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !CURRENCY_PATTERN.test(value)) {
    throw new Error(`${path} must be a three-letter uppercase currency code`);
  }
  return value;
}

function readFxRateFixedOption(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${path} must be a positive finite number`);
  }
  return value;
}

function readTravelersOption(value: unknown, path: string): Traveler[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${path} must be an array of { id, name } travelers`);
  }
  if (value.length === 0) {
    return undefined;
  }
  const seenIds = new Set<Id>();
  return value.map((raw, index) => {
    const itemPath = `${path}[${index}]`;
    const record = assertObject(raw, itemPath, TRAVELER_KEYS);
    assertRequired(record, ["id", "name"], itemPath);
    const id = readId(record.id, `${itemPath}.id`);
    if (seenIds.has(id)) {
      throw new Error(`Duplicate traveler ID "${id}" at ${itemPath}.id`);
    }
    seenIds.add(id);
    const name = readRequiredString(record.name, `${itemPath}.name`).trim();
    return { id, name };
  });
}

function readSplitModeOption(value: unknown, path: string): SplitMode | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !SPLIT_MODE_SET.has(value)) {
    throw new Error(`${path} must be one of ${SPLIT_MODES.join(", ")}`);
  }
  return value as SplitMode;
}

function readPercentOption(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`${path} must be a finite number between 0 and 100`);
  }
  return value;
}

function readSplitAmongOption(value: unknown, path: string): ExpenseSplit[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${path} must be an array of expense splits`);
  }
  if (value.length === 0) {
    return undefined;
  }
  const seenTravelers = new Set<Id>();
  return value.map((raw, index) => {
    const itemPath = `${path}[${index}]`;
    const record = assertObject(raw, itemPath, EXPENSE_SPLIT_KEYS);
    assertRequired(record, ["travelerId"], itemPath);
    const travelerId = readId(record.travelerId, `${itemPath}.travelerId`);
    if (seenTravelers.has(travelerId)) {
      throw new Error(`Duplicate travelerId "${travelerId}" at ${itemPath}.travelerId`);
    }
    seenTravelers.add(travelerId);
    const amountMinor = readCostOption(record.amountMinor, `${itemPath}.amountMinor`);
    const percent = readPercentOption(record.percent, `${itemPath}.percent`);
    return {
      travelerId,
      ...(amountMinor === undefined ? {} : { amountMinor }),
      ...(percent === undefined ? {} : { percent }),
    };
  });
}

function readVotesOption(value: unknown, path: string): Record<string, ChoiceVote> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${path} must be an object mapping voters to "up" or "veto"`);
  }
  const result: Record<string, ChoiceVote> = {};
  for (const [rawVoter, rawVote] of Object.entries(value)) {
    const voter = rawVoter.trim();
    if (voter.length === 0) {
      throw new Error(`${path} voter keys must be non-empty strings`);
    }
    if (Object.hasOwn(result, voter)) {
      throw new Error(`Duplicate voter "${voter}" at ${path}`);
    }
    if (typeof rawVote !== "string" || !CHOICE_VOTE_SET.has(rawVote)) {
      throw new Error(`${path}.${voter} must be one of ${CHOICE_VOTES.join(", ")}`);
    }
    result[voter] = rawVote as ChoiceVote;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readFxRate(value: unknown, path: string): FxRate {
  const record = assertObject(value, path, FXRATE_KEYS);
  assertRequired(record, ["rate", "source", "updatedAt"], path);
  if (typeof record.rate !== "number" || !Number.isFinite(record.rate) || record.rate <= 0) {
    throw new Error(`${path}.rate must be a positive finite number`);
  }
  if (typeof record.source !== "string" || !FX_SOURCE_SET.has(record.source)) {
    throw new Error(`${path}.source must be one of ${FX_SOURCES.join(", ")}`);
  }
  if (typeof record.updatedAt !== "string") {
    throw new Error(`${path}.updatedAt must be a string`);
  }
  return {
    rate: record.rate,
    source: record.source as FxRate["source"],
    updatedAt: record.updatedAt,
  };
}

function readFxRatesOption(value: unknown, path: string): Record<string, FxRate> | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    throw new Error(`${path} must be an object mapping currency codes to rates`);
  }
  const result: Record<string, FxRate> = {};
  for (const [code, rawRate] of Object.entries(value)) {
    if (!CURRENCY_PATTERN.test(code)) {
      throw new Error(`${path} keys must be three-letter uppercase currency codes`);
    }
    result[code] = readFxRate(rawRate, `${path}.${code}`);
  }
  return result;
}

function readKind(value: unknown, path: string): Kind {
  if (typeof value !== "string" || !KIND_SET.has(value)) {
    throw new Error(`${path} must be one of ${KINDS.join(", ")}`);
  }
  return value as Kind;
}

function readDayKindOption(value: unknown, path: string): DayKind | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !DAY_KIND_SET.has(value)) {
    throw new Error(`${path} must be one of ${DAY_KINDS.join(", ")}`);
  }
  return value as DayKind;
}

function readDurationOption(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${path} must be a non-negative integer number of minutes`);
  }
  return value;
}

function readModeOption(value: unknown, path: string): Mode | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value !== "string" || !MODE_SET.has(value)) {
    throw new Error(`${path} must be one of ${MODES.join(", ")}`);
  }
  return value as Mode;
}

function readCoordinate(
  value: unknown,
  path: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${path} must be a finite coordinate between ${min} and ${max}`);
  }
  return value;
}

function readOptionalUrl(value: unknown, path: string): string | undefined {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (!isNonEmptyString(value)) {
    throw new Error(`${path} must be a non-empty URL string`);
  }
  if (CONTROL_PATTERN.test(value)) {
    throw new Error(`${path} contains control characters`);
  }
  return value;
}

function readRequiredUrl(value: unknown, path: string): string {
  const text = readRequiredString(value, path);
  if (CONTROL_PATTERN.test(text)) {
    throw new Error(`${path} contains control characters`);
  }
  return text;
}

function readClosedDaysOption(value: unknown, path: string): number[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${path} must be an array of weekday indices (0=Sun..6=Sat)`);
  }
  const days = new Set<number>();
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (typeof item !== "number" || !Number.isInteger(item) || item < 0 || item > 6) {
      throw new Error(`${path}[${index}] must be an integer weekday index from 0 (Sun) to 6 (Sat)`);
    }
    days.add(item);
  }
  if (days.size === 0) {
    return undefined;
  }
  return [...days].sort((left, right) => left - right);
}

function readProposalSourcesOption(value: unknown, path: string): ProposalSource[] | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    throw new Error(`${path} must be an array of { label, url } sources`);
  }
  if (value.length === 0) {
    return undefined;
  }
  return value.map((raw, index) => {
    const itemPath = `${path}[${index}]`;
    const record = assertObject(raw, itemPath, PROPOSAL_SOURCE_KEYS);
    assertRequired(record, ["label", "url"], itemPath);
    return {
      label: readRequiredString(record.label, `${itemPath}.label`),
      url: readRequiredUrl(record.url, `${itemPath}.url`),
    };
  });
}

function readChecklistCategory(value: unknown, path: string): ChecklistCategory {
  if (typeof value !== "string" || !CHECKLIST_CATEGORY_SET.has(value)) {
    throw new Error(`${path} must be one of ${CHECKLIST_CATEGORIES.join(", ")}`);
  }
  return value as ChecklistCategory;
}

function readQuantityOption(value: unknown, path: string): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${path} must be a positive integer`);
  }
  return value;
}

function validatePingComment(raw: unknown, path: string): MapPingComment {
  const record = assertObject(raw, path, MAP_PING_COMMENT_KEYS);
  assertRequired(record, ["id", "text", "createdAt"], path);
  const author = readOptionalString(record.author, `${path}.author`);
  return {
    id: readId(record.id, `${path}.id`),
    ...(author === undefined ? {} : { author }),
    text: readRequiredString(record.text, `${path}.text`),
    createdAt: readTimestamp(record.createdAt, `${path}.createdAt`),
  };
}

function validatePing(raw: unknown, path: string): MapPing {
  const record = assertObject(raw, path, MAP_PING_KEYS);
  assertRequired(record, ["id", "title", "lat", "lon", "createdAt", "comments"], path);
  const lat = readCoordinate(record.lat, `${path}.lat`, -90, 90);
  const lon = readCoordinate(record.lon, `${path}.lon`, -180, 180);
  if (lat === undefined || lon === undefined) {
    throw new Error(`${path} requires finite lat and lon coordinates`);
  }
  if (!Array.isArray(record.comments)) {
    throw new Error(`${path}.comments must be an array`);
  }
  const comments = record.comments.map((comment, index) =>
    validatePingComment(comment, `${path}.comments[${index}]`),
  );
  const commentIds = new Set<Id>();
  for (const comment of comments) {
    if (commentIds.has(comment.id)) {
      throw new Error(`Duplicate ping comment ID "${comment.id}" in ${path}`);
    }
    commentIds.add(comment.id);
  }
  const desc = readOptionalString(record.desc, `${path}.desc`);
  const author = readOptionalString(record.author, `${path}.author`);
  const elevatedEntryId = readOptionalId(record.elevatedEntryId, `${path}.elevatedEntryId`);
  return {
    id: readId(record.id, `${path}.id`),
    title: readRequiredString(record.title, `${path}.title`),
    ...(desc === undefined ? {} : { desc }),
    lat,
    lon,
    ...(author === undefined ? {} : { author }),
    createdAt: readTimestamp(record.createdAt, `${path}.createdAt`),
    ...(elevatedEntryId === undefined ? {} : { elevatedEntryId }),
    comments,
  };
}

function editPing(trip: Trip | undefined, ping: MapPing, patch: unknown, path: string): MapPing {
  const record = assertObject(patch, `${path}.patch`, MAP_PING_EDIT_KEYS);
  const next: Record<string, unknown> = { ...ping, comments: [...ping.comments] };
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "title": {
        next.title = readRequiredString(value, `${path}.patch.title`);
        break;
      }
      case "desc": {
        applyOptionalOrDelete(next, "desc", readOptionalString(value, `${path}.patch.desc`));
        break;
      }
      case "author": {
        applyOptionalOrDelete(next, "author", readOptionalString(value, `${path}.patch.author`));
        break;
      }
      case "lat": {
        const lat = readCoordinate(value, `${path}.patch.lat`, -90, 90);
        if (lat === undefined) {
          throw new Error(`${path}.patch.lat must be a finite coordinate between -90 and 90`);
        }
        next.lat = lat;
        break;
      }
      case "lon": {
        const lon = readCoordinate(value, `${path}.patch.lon`, -180, 180);
        if (lon === undefined) {
          throw new Error(`${path}.patch.lon must be a finite coordinate between -180 and 180`);
        }
        next.lon = lon;
        break;
      }
      case "elevatedEntryId": {
        const elevatedEntryId = readOptionalId(value, `${path}.patch.elevatedEntryId`);
        if (
          trip !== undefined &&
          elevatedEntryId !== undefined &&
          !findEntry(trip, elevatedEntryId)
        ) {
          throw new Error(`Unknown entry "${elevatedEntryId}" in ${path}.patch.elevatedEntryId`);
        }
        applyOptionalOrDelete(next, "elevatedEntryId", elevatedEntryId);
        break;
      }
      default: {
        throw new Error(`Unexpected field "${key}" in ${path}.patch`);
      }
    }
  }
  return next as unknown as MapPing;
}

function validateChecklistItem(raw: unknown, path: string): ChecklistItem {
  const record = assertObject(raw, path, CHECKLIST_ITEM_KEYS);
  assertRequired(record, ["id", "text", "category", "done"], path);
  if (typeof record.done !== "boolean") {
    throw new Error(`${path}.done must be a boolean`);
  }
  const dueDate = readDateOption(record.dueDate, `${path}.dueDate`);
  const entryId = readOptionalId(record.entryId, `${path}.entryId`);
  const url = readOptionalUrl(record.url, `${path}.url`);
  const quantity = readQuantityOption(record.quantity, `${path}.quantity`);
  const note = readOptionalString(record.note, `${path}.note`);
  return {
    id: readId(record.id, `${path}.id`),
    text: readRequiredString(record.text, `${path}.text`),
    category: readChecklistCategory(record.category, `${path}.category`),
    done: record.done,
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(entryId === undefined ? {} : { entryId }),
    ...(url === undefined ? {} : { url }),
    ...(quantity === undefined ? {} : { quantity }),
    ...(note === undefined ? {} : { note }),
  };
}

function validatePlace(raw: unknown, path: string): Place {
  const record = assertObject(raw, path, PLACE_KEYS);
  assertRequired(record, ["id", "name"], path);
  const place: Place = {
    id: readId(record.id, `${path}.id`),
    name: readRequiredString(record.name, `${path}.name`),
  };
  const address = readOptionalString(record.address, `${path}.address`);
  const lat = readCoordinate(record.lat, `${path}.lat`, -90, 90);
  const lon = readCoordinate(record.lon, `${path}.lon`, -180, 180);
  const hoursNote = readOptionalString(record.hoursNote, `${path}.hoursNote`);
  const officialUrl = readOptionalUrl(record.officialUrl, `${path}.officialUrl`);
  const verifiedAt = readDateOption(record.verifiedAt, `${path}.verifiedAt`);
  const closedDays = readClosedDaysOption(record.closedDays, `${path}.closedDays`);
  if (address !== undefined) {
    place.address = address;
  }
  if (lat !== undefined) {
    place.lat = lat;
  }
  if (lon !== undefined) {
    place.lon = lon;
  }
  if (hoursNote !== undefined) {
    place.hoursNote = hoursNote;
  }
  if (officialUrl !== undefined) {
    place.officialUrl = officialUrl;
  }
  if (verifiedAt !== undefined) {
    place.verifiedAt = verifiedAt;
  }
  if (closedDays !== undefined) {
    place.closedDays = closedDays;
  }
  return place;
}

function validateDay(raw: unknown, path: string): Day {
  const record = assertObject(raw, path, DAY_KEYS);
  assertRequired(record, ["id", "title"], path);
  const day: Day = {
    id: readId(record.id, `${path}.id`),
    title: readRequiredString(record.title, `${path}.title`),
  };
  const date = readDateOption(record.date, `${path}.date`);
  const note = readOptionalString(record.note, `${path}.note`);
  const kind = readDayKindOption(record.kind, `${path}.kind`);
  const flex = readOptionalString(record.flex, `${path}.flex`);
  if (date !== undefined) {
    day.date = date;
  }
  if (note !== undefined) {
    day.note = note;
  }
  if (kind !== undefined) {
    day.kind = kind;
  }
  if (flex !== undefined) {
    day.flex = flex;
  }
  return day;
}

function validateEntry(raw: unknown, path: string): Entry {
  const record = assertObject(raw, path, ENTRY_KEYS);
  assertRequired(record, ["id", "kind", "title"], path);
  const entry: Entry = {
    id: readId(record.id, `${path}.id`),
    kind: readKind(record.kind, `${path}.kind`),
    title: readRequiredString(record.title, `${path}.title`),
  };
  const note = readOptionalString(record.note, `${path}.note`);
  const dayId = readOptionalId(record.dayId, `${path}.dayId`);
  const parentId = readOptionalId(record.parentId, `${path}.parentId`);
  const placeId = readOptionalId(record.placeId, `${path}.placeId`);
  const toPlaceId = readOptionalId(record.toPlaceId, `${path}.toPlaceId`);
  const mode = readModeOption(record.mode, `${path}.mode`);
  const date = readDateOption(record.date, `${path}.date`);
  const time = readTimeOption(record.time, `${path}.time`);
  const zone = readZoneOption(record.zone, `${path}.zone`);
  const endDate = readDateOption(record.endDate, `${path}.endDate`);
  const endTime = readTimeOption(record.endTime, `${path}.endTime`);
  const endZone = readZoneOption(record.endZone, `${path}.endZone`);
  const number = readOptionalString(record.number, `${path}.number`);
  const booked = readBooleanOption(record.booked, `${path}.booked`);
  const done = readBooleanOption(record.done, `${path}.done`);
  const isIdea = readBooleanOption(record.isIdea, `${path}.isIdea`);
  const costMinor = readCostOption(record.costMinor, `${path}.costMinor`);
  const costCurrency = readCostCurrencyOption(record.costCurrency, `${path}.costCurrency`);
  const fxRateFixed = readFxRateFixedOption(record.fxRateFixed, `${path}.fxRateFixed`);
  const actualCostMinor = readCostOption(record.actualCostMinor, `${path}.actualCostMinor`);
  const paidBy = readOptionalId(record.paidBy, `${path}.paidBy`);
  const splitMode = readSplitModeOption(record.splitMode, `${path}.splitMode`);
  const splitAmong = readSplitAmongOption(record.splitAmong, `${path}.splitAmong`);
  const votes = readVotesOption(record.votes, `${path}.votes`);
  const source = readOptionalString(record.source, `${path}.source`);
  const activeOptionId = readOptionalId(record.activeOptionId, `${path}.activeOptionId`);
  const durationMin = readDurationOption(record.durationMin, `${path}.durationMin`);
  const softTime = readOptionalString(record.softTime, `${path}.softTime`);
  const bookBy = readDateOption(record.bookBy, `${path}.bookBy`);
  const cancelBy = readDateOption(record.cancelBy, `${path}.cancelBy`);

  if (note !== undefined) {
    entry.note = note;
  }
  if (dayId !== undefined) {
    entry.dayId = dayId;
  }
  if (parentId !== undefined) {
    entry.parentId = parentId;
  }
  if (placeId !== undefined) {
    entry.placeId = placeId;
  }
  if (toPlaceId !== undefined) {
    entry.toPlaceId = toPlaceId;
  }
  if (mode !== undefined) {
    entry.mode = mode;
  }
  if (date !== undefined) {
    entry.date = date;
  }
  if (time !== undefined) {
    entry.time = time;
  }
  if (zone !== undefined) {
    entry.zone = zone;
  }
  if (endDate !== undefined) {
    entry.endDate = endDate;
  }
  if (endTime !== undefined) {
    entry.endTime = endTime;
  }
  if (endZone !== undefined) {
    entry.endZone = endZone;
  }
  if (number !== undefined) {
    entry.number = number;
  }
  if (booked !== undefined) {
    entry.booked = booked;
  }
  if (done !== undefined) {
    entry.done = done;
  }
  if (isIdea !== undefined) {
    entry.isIdea = isIdea;
  }
  if (costMinor !== undefined) {
    entry.costMinor = costMinor;
  }
  if (costCurrency !== undefined) {
    entry.costCurrency = costCurrency;
  }
  if (fxRateFixed !== undefined) {
    entry.fxRateFixed = fxRateFixed;
  }
  if (actualCostMinor !== undefined) {
    entry.actualCostMinor = actualCostMinor;
  }
  if (paidBy !== undefined) {
    entry.paidBy = paidBy;
  }
  if (splitMode !== undefined) {
    entry.splitMode = splitMode;
  }
  if (splitAmong !== undefined) {
    entry.splitAmong = splitAmong;
  }
  if (votes !== undefined) {
    entry.votes = votes;
  }
  if (source !== undefined) {
    entry.source = source;
  }
  if (activeOptionId !== undefined) {
    entry.activeOptionId = activeOptionId;
  }
  if (durationMin !== undefined) {
    entry.durationMin = durationMin;
  }
  if (softTime !== undefined) {
    entry.softTime = softTime;
  }
  if (bookBy !== undefined) {
    entry.bookBy = bookBy;
  }
  if (cancelBy !== undefined) {
    entry.cancelBy = cancelBy;
  }
  return entry;
}

function entryHasSamePlacement(left: Entry, right: Entry): boolean {
  return (
    (left.dayId ?? undefined) === (right.dayId ?? undefined) &&
    (left.parentId ?? undefined) === (right.parentId ?? undefined)
  );
}

function findEntry(trip: Trip, id: Id): Entry | undefined {
  return trip.entries.find((entry) => entry.id === id);
}

function assertEntryTree(trip: Trip, entryById: Map<Id, Entry>, placeIds: Set<Id>): void {
  for (const entry of trip.entries) {
    if (entry.dayId !== undefined && !trip.days.some((day) => day.id === entry.dayId)) {
      throw new Error(`Entry "${entry.id}" references unknown day "${entry.dayId}"`);
    }
    if (entry.parentId !== undefined) {
      const parent = entryById.get(entry.parentId);
      if (!parent) {
        throw new Error(`Entry "${entry.id}" references unknown parent "${entry.parentId}"`);
      }
      if ((parent.dayId ?? undefined) !== (entry.dayId ?? undefined)) {
        throw new Error(`Entry "${entry.id}" and parent "${entry.parentId}" must share dayId`);
      }
    }
    if (entry.placeId !== undefined && !placeIds.has(entry.placeId)) {
      throw new Error(`Entry "${entry.id}" references unknown place "${entry.placeId}"`);
    }
    if (entry.toPlaceId !== undefined && !placeIds.has(entry.toPlaceId)) {
      throw new Error(`Entry "${entry.id}" references unknown place "${entry.toPlaceId}"`);
    }
    const seen = new Set<Id>();
    let current: Entry | undefined = entry;
    while (current) {
      if (seen.has(current.id)) {
        throw new Error(`Entry hierarchy contains a cycle at "${current.id}"`);
      }
      seen.add(current.id);
      current = current.parentId !== undefined ? entryById.get(current.parentId) : undefined;
    }
  }
}

function readTimestamp(value: unknown, path: string): string {
  if (
    !isNonEmptyString(value) ||
    CONTROL_PATTERN.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new Error(`${path} must be a valid timestamp string`);
  }
  return value;
}

function validateProposalAction(rawAction: unknown, path: string): Action {
  if (!isRecord(rawAction)) {
    throw new Error(`${path} must be an object`);
  }
  if (typeof rawAction.op !== "string") {
    throw new Error(`${path}.op must be a string`);
  }
  if (FORBIDDEN_PROPOSAL_OPS.has(rawAction.op)) {
    throw new Error(`Proposal action "${rawAction.op}" is not allowed inside a proposal`);
  }

  switch (rawAction.op) {
    case "trip.edit": {
      const action = assertObject(rawAction, path, ["op", "fields"]);
      assertRequired(action, ["op", "fields"], path);
      editTrip(
        {
          id: "proposal-check",
          revision: 1,
          title: "Trip",
          currency: DEFAULT_CURRENCY,
          days: [],
          entries: [],
          places: [],
        },
        action.fields,
        path,
      );
      return structuredClone(action) as unknown as Action;
    }
    case "day.add": {
      const action = assertObject(rawAction, path, ["op", "day", "beforeId"]);
      assertRequired(action, ["op", "day"], path);
      validateDay(action.day, `${path}.day`);
      readOptionalId(action.beforeId, `${path}.beforeId`);
      return structuredClone(action) as unknown as Action;
    }
    case "day.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      readId(action.id, `${path}.id`);
      editDay({ id: action.id as Id, title: "Day" }, action.fields, path);
      return structuredClone(action) as unknown as Action;
    }
    case "day.move": {
      const action = assertObject(rawAction, path, ["op", "id", "beforeId"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      readOptionalId(action.beforeId, `${path}.beforeId`);
      return structuredClone(action) as unknown as Action;
    }
    case "day.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    case "entry.add": {
      const action = assertObject(rawAction, path, ["op", "entry", "beforeId"]);
      assertRequired(action, ["op", "entry"], path);
      validateEntry(action.entry, `${path}.entry`);
      readOptionalId(action.beforeId, `${path}.beforeId`);
      return structuredClone(action) as unknown as Action;
    }
    case "entry.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      readId(action.id, `${path}.id`);
      editEntry(
        undefined,
        { id: action.id as Id, kind: "note", title: "Entry" },
        action.fields,
        path,
      );
      return structuredClone(action) as unknown as Action;
    }
    case "entry.move": {
      const action = assertObject(rawAction, path, ["op", "id", "dayId", "parentId", "beforeId"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      readOptionalId(action.dayId, `${path}.dayId`);
      readOptionalId(action.parentId, `${path}.parentId`);
      readOptionalId(action.beforeId, `${path}.beforeId`);
      return structuredClone(action) as unknown as Action;
    }
    case "entry.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    case "place.add": {
      const action = assertObject(rawAction, path, ["op", "place"]);
      assertRequired(action, ["op", "place"], path);
      validatePlace(action.place, `${path}.place`);
      return structuredClone(action) as unknown as Action;
    }
    case "place.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      readId(action.id, `${path}.id`);
      editPlace({ id: action.id as Id, name: "Place" }, action.fields, path);
      return structuredClone(action) as unknown as Action;
    }
    case "place.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    case "checklist.add": {
      const action = assertObject(rawAction, path, ["op", "item"]);
      assertRequired(action, ["op", "item"], path);
      validateChecklistItem(action.item, `${path}.item`);
      return structuredClone(action) as unknown as Action;
    }
    case "checklist.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      readId(action.id, `${path}.id`);
      editChecklistItem(
        undefined,
        { id: action.id as Id, text: "Item", category: "prep", done: false },
        action.fields,
        path,
      );
      return structuredClone(action) as unknown as Action;
    }
    case "checklist.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    case "attachment.add": {
      const action = assertObject(rawAction, path, ["op", "attachment"]);
      assertRequired(action, ["op", "attachment"], path);
      validateAttachment(action.attachment, `${path}.attachment`);
      return structuredClone(action) as unknown as Action;
    }
    case "attachment.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    case "ping.add": {
      const action = assertObject(rawAction, path, ["op", "ping"]);
      assertRequired(action, ["op", "ping"], path);
      validatePing(action.ping, `${path}.ping`);
      return structuredClone(action) as unknown as Action;
    }
    case "ping.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "patch"]);
      assertRequired(action, ["op", "id", "patch"], path);
      readId(action.id, `${path}.id`);
      editPing(
        undefined,
        {
          id: action.id as Id,
          title: "Ping",
          lat: 0,
          lon: 0,
          createdAt: "2026-01-01T00:00:00.000Z",
          comments: [],
        },
        action.patch,
        path,
      );
      return structuredClone(action) as unknown as Action;
    }
    case "ping.comment": {
      const action = assertObject(rawAction, path, ["op", "id", "comment"]);
      assertRequired(action, ["op", "id", "comment"], path);
      readId(action.id, `${path}.id`);
      validatePingComment(action.comment, `${path}.comment`);
      return structuredClone(action) as unknown as Action;
    }
    case "ping.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      readId(action.id, `${path}.id`);
      return structuredClone(action) as unknown as Action;
    }
    default: {
      throw new Error(`Unknown action op "${rawAction.op}"`);
    }
  }
}

function validateProposal(raw: unknown, path: string): TripProposal {
  const record = assertObject(raw, path, PROPOSAL_KEYS);
  assertRequired(record, ["id", "authorLabel", "title", "createdAt", "actions"], path);
  if (!Array.isArray(record.actions) || record.actions.length === 0) {
    throw new Error(`${path}.actions must be a non-empty array`);
  }
  const proposal: TripProposal = {
    id: readId(record.id, `${path}.id`),
    authorLabel: readRequiredString(record.authorLabel, `${path}.authorLabel`),
    title: readRequiredString(record.title, `${path}.title`),
    createdAt: readTimestamp(record.createdAt, `${path}.createdAt`),
    actions: record.actions.map((action, index) =>
      validateProposalAction(action, `${path}.actions[${index}]`),
    ),
  };
  const rationale = readOptionalString(record.rationale, `${path}.rationale`);
  const targetDayId = readOptionalId(record.targetDayId, `${path}.targetDayId`);
  const verifiedAt = readDateOption(record.verifiedAt, `${path}.verifiedAt`);
  const sources = readProposalSourcesOption(record.sources, `${path}.sources`);
  if (rationale !== undefined) {
    proposal.rationale = rationale;
  }
  if (targetDayId !== undefined) {
    proposal.targetDayId = targetDayId;
  }
  if (verifiedAt !== undefined) {
    proposal.verifiedAt = verifiedAt;
  }
  if (sources !== undefined) {
    proposal.sources = sources;
  }
  return proposal;
}

function readFieldCardOption(value: unknown, path: string): TripFieldCard | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  const record = assertObject(value, path, FIELD_CARD_KEYS);
  assertRequired(record, ["category", "headline"], path);
  if (typeof record.category !== "string" || !FIELD_CARD_CATEGORY_SET.has(record.category)) {
    throw new Error(`${path}.category must be one of: ${FIELD_CARD_CATEGORIES.join(", ")}`);
  }
  const headline = readRequiredString(record.headline, `${path}.headline`).trim();
  const detail = readOptionalString(record.detail, `${path}.detail`)?.trim();
  const card: TripFieldCard = {
    category: record.category as TripFieldCard["category"],
    headline,
  };
  if (detail !== undefined && detail !== "") {
    card.detail = detail;
  }
  return card;
}

export function validateTrip(input: unknown): Trip {
  const record = assertObject(input, "trip", TRIP_KEYS);
  assertRequired(
    record,
    ["id", "revision", "title", "currency", "days", "entries", "places"],
    "trip",
  );
  if (!Array.isArray(record.days)) {
    throw new Error("trip.days must be an array");
  }
  if (!Array.isArray(record.entries)) {
    throw new Error("trip.entries must be an array");
  }
  if (!Array.isArray(record.places)) {
    throw new Error("trip.places must be an array");
  }

  const trip: Trip = {
    id: readId(record.id, "trip.id"),
    revision: readRevision(record.revision, "trip.revision"),
    title: readRequiredString(record.title, "trip.title"),
    currency: readCurrency(record.currency, "trip.currency"),
    days: record.days.map((day, index) => validateDay(day, `trip.days[${index}]`)),
    entries: record.entries.map((entry, index) => validateEntry(entry, `trip.entries[${index}]`)),
    places: record.places.map((place, index) => validatePlace(place, `trip.places[${index}]`)),
  };
  const startDate = readDateOption(record.startDate, "trip.startDate");
  const source = readOptionalString(record.source, "trip.source");
  const window = readOptionalString(record.window, "trip.window");
  const fxRates = readFxRatesOption(record.fxRates, "trip.fxRates");
  const fieldCard = readFieldCardOption(record.fieldCard, "trip.fieldCard");
  const travelers = readTravelersOption(record.travelers, "trip.travelers");
  if (startDate !== undefined) {
    trip.startDate = startDate;
  }
  if (source !== undefined) {
    trip.source = source;
  }
  if (window !== undefined) {
    trip.window = window;
  }
  if (fxRates !== undefined) {
    trip.fxRates = fxRates;
  }
  if (fieldCard !== undefined) {
    trip.fieldCard = fieldCard;
  }
  if (travelers !== undefined) {
    trip.travelers = travelers;
  }
  if (record.proposals !== undefined && record.proposals !== null) {
    if (!Array.isArray(record.proposals)) {
      throw new Error("trip.proposals must be an array");
    }
    const proposals = record.proposals.map((proposal, index) =>
      validateProposal(proposal, `trip.proposals[${index}]`),
    );
    const proposalIds = new Set<Id>();
    const dayIds = new Set<Id>(trip.days.map((day) => day.id));
    for (const proposal of proposals) {
      if (proposalIds.has(proposal.id)) {
        throw new Error(`Duplicate proposal ID "${proposal.id}" in trip`);
      }
      if (proposal.targetDayId !== undefined && !dayIds.has(proposal.targetDayId)) {
        throw new Error(
          `Proposal "${proposal.id}" references unknown targetDayId "${proposal.targetDayId}"`,
        );
      }
      proposalIds.add(proposal.id);
    }
    if (proposals.length > 0) {
      trip.proposals = proposals;
    }
  }

  const ids = new Set<Id>([trip.id]);
  for (const day of trip.days) {
    if (ids.has(day.id)) {
      throw new Error(`Duplicate ID "${day.id}" in trip`);
    }
    ids.add(day.id);
  }
  for (const entry of trip.entries) {
    if (ids.has(entry.id)) {
      throw new Error(`Duplicate ID "${entry.id}" in trip`);
    }
    ids.add(entry.id);
  }
  for (const place of trip.places) {
    if (ids.has(place.id)) {
      throw new Error(`Duplicate ID "${place.id}" in trip`);
    }
    ids.add(place.id);
  }

  const entryById = new Map(trip.entries.map((entry) => [entry.id, entry]));
  const placeIds = new Set(trip.places.map((place) => place.id));
  if (record.checklist !== undefined && record.checklist !== null) {
    if (!Array.isArray(record.checklist)) {
      throw new Error("trip.checklist must be an array");
    }
    const items = record.checklist.map((item, index) =>
      validateChecklistItem(item, `trip.checklist[${index}]`),
    );
    const checklistIds = new Set<Id>();
    for (const item of items) {
      if (checklistIds.has(item.id)) {
        throw new Error(`Duplicate checklist item ID "${item.id}" in trip`);
      }
      if (item.entryId !== undefined && !entryById.has(item.entryId)) {
        throw new Error(`Checklist item "${item.id}" references unknown entry "${item.entryId}"`);
      }
      checklistIds.add(item.id);
    }
    if (items.length > 0) {
      trip.checklist = items;
    }
  }
  if (record.attachments !== undefined && record.attachments !== null) {
    if (!Array.isArray(record.attachments)) {
      throw new Error("trip.attachments must be an array");
    }
    const items = record.attachments.map((item, index) =>
      validateAttachment(item, `trip.attachments[${index}]`),
    );
    const attachmentIds = new Set<Id>();
    const countsByEntry = new Map<Id, number>();
    for (const item of items) {
      if (attachmentIds.has(item.id)) {
        throw new Error(`Duplicate attachment ID "${item.id}" in trip`);
      }
      if (!entryById.has(item.entryId)) {
        throw new Error(`Attachment "${item.id}" references unknown entry "${item.entryId}"`);
      }
      const nextCount = (countsByEntry.get(item.entryId) ?? 0) + 1;
      if (nextCount > MAX_VAULT_FILES_PER_ENTRY) {
        throw new Error(
          `Entry "${item.entryId}" exceeds the maximum of ${MAX_VAULT_FILES_PER_ENTRY} attachments`,
        );
      }
      countsByEntry.set(item.entryId, nextCount);
      attachmentIds.add(item.id);
    }
    if (items.length > 0) {
      trip.attachments = items;
    }
  }
  if (record.pings !== undefined && record.pings !== null) {
    if (!Array.isArray(record.pings)) {
      throw new Error("trip.pings must be an array");
    }
    const pings = record.pings.map((ping, index) => validatePing(ping, `trip.pings[${index}]`));
    const pingIds = new Set<Id>();
    for (const ping of pings) {
      if (pingIds.has(ping.id)) {
        throw new Error(`Duplicate ping ID "${ping.id}" in trip`);
      }
      if (ping.elevatedEntryId !== undefined && !entryById.has(ping.elevatedEntryId)) {
        throw new Error(
          `Ping "${ping.id}" references unknown elevatedEntryId "${ping.elevatedEntryId}"`,
        );
      }
      pingIds.add(ping.id);
    }
    if (pings.length > 0) {
      trip.pings = pings;
    }
  }
  assertEntryTree(trip, entryById, placeIds);
  return trip;
}

function validateAttachment(raw: unknown, path: string): TripAttachment {
  const record = assertObject(raw, path, ATTACHMENT_KEYS);
  assertRequired(record, ["id", "entryId", "name", "mimeType", "sizeBytes", "addedAt"], path);
  const id = readId(record.id, `${path}.id`);
  const entryId = readId(record.entryId, `${path}.entryId`);
  const name = readRequiredString(record.name, `${path}.name`).slice(0, 200);
  if (hasControlChar(name)) {
    throw new Error(`${path}.name contains control characters`);
  }
  const rawMime = readRequiredString(record.mimeType, `${path}.mimeType`)
    .split(";", 1)[0]
    .trim()
    .toLowerCase();
  if (!ALLOWED_ATTACHMENT_MIME_SET.has(rawMime)) {
    throw new Error(
      `${path}.mimeType must be one of ${ALLOWED_VAULT_MIME_TYPES.join(", ")} (got "${rawMime}")`,
    );
  }
  if (
    typeof record.sizeBytes !== "number" ||
    !Number.isInteger(record.sizeBytes) ||
    record.sizeBytes <= 0 ||
    record.sizeBytes > MAX_VAULT_FILE_BYTES
  ) {
    throw new Error(`${path}.sizeBytes must be an integer between 1 and ${MAX_VAULT_FILE_BYTES}`);
  }
  const addedAt = readRequiredString(record.addedAt, `${path}.addedAt`);
  const addedBy =
    record.addedBy === undefined || record.addedBy === null || record.addedBy === ""
      ? undefined
      : readRequiredString(record.addedBy, `${path}.addedBy`);
  return {
    id,
    entryId,
    name,
    mimeType: rawMime,
    sizeBytes: record.sizeBytes,
    addedAt,
    ...(addedBy === undefined ? {} : { addedBy }),
  };
}

function allocateId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (!cryptoApi || typeof cryptoApi.randomUUID !== "function") {
    throw new Error("crypto.randomUUID is required to allocate IDs");
  }
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = cryptoApi.randomUUID();
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a fresh ID");
}

export function createTrip(title?: string): Trip {
  const resolvedTitle = title === undefined ? DEFAULT_TITLE : readRequiredString(title, "title");
  const forbidden = new Set<Id>();
  return {
    id: allocateId(forbidden),
    revision: INITIAL_REVISION,
    title: resolvedTitle,
    currency: DEFAULT_CURRENCY,
    days: [],
    entries: [],
    places: [],
  };
}

function cloneDay(day: Day, id: Id): Day {
  const copy: Day = { id, title: day.title };
  if (day.date !== undefined) {
    copy.date = day.date;
  }
  if (day.note !== undefined) {
    copy.note = day.note;
  }
  if (day.kind !== undefined) {
    copy.kind = day.kind;
  }
  if (day.flex !== undefined) {
    copy.flex = day.flex;
  }
  return copy;
}

function clonePlace(place: Place, id: Id): Place {
  const copy: Place = { id, name: place.name };
  if (place.address !== undefined) {
    copy.address = place.address;
  }
  if (place.lat !== undefined) {
    copy.lat = place.lat;
  }
  if (place.lon !== undefined) {
    copy.lon = place.lon;
  }
  if (place.hoursNote !== undefined) {
    copy.hoursNote = place.hoursNote;
  }
  if (place.officialUrl !== undefined) {
    copy.officialUrl = place.officialUrl;
  }
  if (place.verifiedAt !== undefined) {
    copy.verifiedAt = place.verifiedAt;
  }
  if (place.closedDays !== undefined) {
    copy.closedDays = [...place.closedDays];
  }
  return copy;
}

function remappedId(ids: Map<Id, Id>, id: Id): Id {
  const mapped = ids.get(id);
  if (mapped === undefined) {
    throw new Error(`Missing ID mapping for "${id}"`);
  }
  return mapped;
}

function cloneEntry(entry: Entry, ids: Map<Id, Id>): Entry {
  const copy: Entry = {
    id: remappedId(ids, entry.id),
    kind: entry.kind,
    title: entry.title,
  };
  if (entry.note !== undefined) {
    copy.note = entry.note;
  }
  if (entry.dayId !== undefined) {
    copy.dayId = remappedId(ids, entry.dayId);
  }
  if (entry.parentId !== undefined) {
    copy.parentId = remappedId(ids, entry.parentId);
  }
  if (entry.placeId !== undefined) {
    copy.placeId = remappedId(ids, entry.placeId);
  }
  if (entry.toPlaceId !== undefined) {
    copy.toPlaceId = remappedId(ids, entry.toPlaceId);
  }
  if (entry.mode !== undefined) {
    copy.mode = entry.mode;
  }
  if (entry.date !== undefined) {
    copy.date = entry.date;
  }
  if (entry.time !== undefined) {
    copy.time = entry.time;
  }
  if (entry.zone !== undefined) {
    copy.zone = entry.zone;
  }
  if (entry.endDate !== undefined) {
    copy.endDate = entry.endDate;
  }
  if (entry.endTime !== undefined) {
    copy.endTime = entry.endTime;
  }
  if (entry.endZone !== undefined) {
    copy.endZone = entry.endZone;
  }
  if (entry.number !== undefined) {
    copy.number = entry.number;
  }
  if (entry.booked !== undefined) {
    copy.booked = entry.booked;
  }
  if (entry.done !== undefined) {
    copy.done = entry.done;
  }
  if (entry.isIdea !== undefined) {
    copy.isIdea = entry.isIdea;
  }
  if (entry.costMinor !== undefined) {
    copy.costMinor = entry.costMinor;
  }
  if (entry.costCurrency !== undefined) {
    copy.costCurrency = entry.costCurrency;
  }
  if (entry.fxRateFixed !== undefined) {
    copy.fxRateFixed = entry.fxRateFixed;
  }
  if (entry.actualCostMinor !== undefined) {
    copy.actualCostMinor = entry.actualCostMinor;
  }
  if (entry.paidBy !== undefined) {
    copy.paidBy = entry.paidBy;
  }
  if (entry.splitMode !== undefined) {
    copy.splitMode = entry.splitMode;
  }
  if (entry.splitAmong !== undefined) {
    copy.splitAmong = entry.splitAmong.map((split) => ({ ...split }));
  }
  if (entry.votes !== undefined) {
    copy.votes = { ...entry.votes };
  }
  if (entry.source !== undefined) {
    copy.source = entry.source;
  }
  if (entry.activeOptionId !== undefined) {
    const activeOptionId = ids.get(entry.activeOptionId);
    if (activeOptionId !== undefined) {
      copy.activeOptionId = activeOptionId;
    }
  }
  if (entry.durationMin !== undefined) {
    copy.durationMin = entry.durationMin;
  }
  if (entry.softTime !== undefined) {
    copy.softTime = entry.softTime;
  }
  if (entry.bookBy !== undefined) {
    copy.bookBy = entry.bookBy;
  }
  if (entry.cancelBy !== undefined) {
    copy.cancelBy = entry.cancelBy;
  }
  return copy;
}

export function duplicateTrip(trip: Trip): Trip {
  const source = validateTrip(trip);
  const oldIds = new Set<Id>([source.id]);
  for (const day of source.days) {
    oldIds.add(day.id);
  }
  for (const entry of source.entries) {
    oldIds.add(entry.id);
  }
  for (const place of source.places) {
    oldIds.add(place.id);
  }

  const forbidden = new Set<Id>(oldIds);
  const idMap = new Map<Id, Id>();
  for (const oldId of oldIds) {
    idMap.set(oldId, allocateId(forbidden));
  }

  const copy: Trip = {
    id: remappedId(idMap, source.id),
    revision: INITIAL_REVISION,
    title: source.title,
    currency: source.currency,
    days: source.days.map((day) => cloneDay(day, remappedId(idMap, day.id))),
    entries: source.entries.map((entry) => cloneEntry(entry, idMap)),
    places: source.places.map((place) => clonePlace(place, remappedId(idMap, place.id))),
  };
  if (source.startDate !== undefined) {
    copy.startDate = source.startDate;
  }
  if (source.source !== undefined) {
    copy.source = source.source;
  }
  if (source.window !== undefined) {
    copy.window = source.window;
  }
  if (source.fxRates !== undefined) {
    const copyRates: Record<string, FxRate> = {};
    for (const [code, fxRate] of Object.entries(source.fxRates)) {
      copyRates[code] = {
        rate: fxRate.rate,
        source: fxRate.source,
        updatedAt: fxRate.updatedAt,
      };
    }
    copy.fxRates = copyRates;
  }
  if (source.fieldCard !== undefined) {
    copy.fieldCard = { ...source.fieldCard };
  }
  if (source.travelers !== undefined && source.travelers.length > 0) {
    copy.travelers = source.travelers.map((traveler) => ({ ...traveler }));
  }
  if (source.checklist !== undefined && source.checklist.length > 0) {
    const checklistForbidden = new Set<Id>(forbidden);
    copy.checklist = source.checklist.map((item) => {
      const id = allocateId(checklistForbidden);
      const entryId = item.entryId === undefined ? undefined : idMap.get(item.entryId);
      return {
        id,
        text: item.text,
        category: item.category,
        done: item.done,
        ...(item.dueDate === undefined ? {} : { dueDate: item.dueDate }),
        ...(entryId === undefined ? {} : { entryId }),
        ...(item.url === undefined ? {} : { url: item.url }),
        ...(item.quantity === undefined ? {} : { quantity: item.quantity }),
        ...(item.note === undefined ? {} : { note: item.note }),
      };
    });
  }
  if (source.pings !== undefined && source.pings.length > 0) {
    const pingForbidden = new Set<Id>(forbidden);
    copy.pings = source.pings.map((ping) => {
      const id = allocateId(pingForbidden);
      const elevatedEntryId =
        ping.elevatedEntryId === undefined ? undefined : idMap.get(ping.elevatedEntryId);
      return {
        id,
        title: ping.title,
        ...(ping.desc === undefined ? {} : { desc: ping.desc }),
        lat: ping.lat,
        lon: ping.lon,
        ...(ping.author === undefined ? {} : { author: ping.author }),
        createdAt: ping.createdAt,
        ...(elevatedEntryId === undefined ? {} : { elevatedEntryId }),
        comments: ping.comments.map((comment) => ({
          id: allocateId(pingForbidden),
          ...(comment.author === undefined ? {} : { author: comment.author }),
          text: comment.text,
          createdAt: comment.createdAt,
        })),
      };
    });
  }
  return validateTrip(copy);
}

function usedIds(trip: Trip): Set<Id> {
  const ids = new Set<Id>([trip.id]);
  for (const day of trip.days) {
    ids.add(day.id);
  }
  for (const entry of trip.entries) {
    ids.add(entry.id);
  }
  for (const place of trip.places) {
    ids.add(place.id);
  }
  return ids;
}

function assertFreshId(trip: Trip, id: Id): void {
  if (usedIds(trip).has(id)) {
    throw new Error(`Duplicate ID "${id}" in trip`);
  }
}

function removeById<T extends { id: Id }>(items: T[], id: Id, label: string): T {
  const index = items.findIndex((item) => item.id === id);
  if (index === -1) {
    throw new Error(`Unknown ${label} "${id}"`);
  }
  return items.splice(index, 1)[0];
}

function assertDayExists(trip: Trip, id: Id): void {
  if (!trip.days.some((day) => day.id === id)) {
    throw new Error(`Unknown day "${id}"`);
  }
}

function assertPlaceExists(trip: Trip, id: Id, field: string): void {
  if (!trip.places.some((place) => place.id === id)) {
    throw new Error(`Unknown place "${id}" in ${field}`);
  }
}

function applyOptionalOrDelete(target: object, key: string, value: unknown): void {
  const record = target as UnknownRecord;
  if (value === undefined) {
    delete record[key];
    return;
  }
  record[key] = value;
}

function isDescendantOrSelf(trip: Trip, rootId: Id, candidate: Entry): boolean {
  let current: Entry | undefined = candidate;
  const seen = new Set<Id>();
  while (current) {
    if (current.id === rootId) {
      return true;
    }
    if (seen.has(current.id)) {
      throw new Error(`Entry hierarchy contains a cycle at "${current.id}"`);
    }
    seen.add(current.id);
    current = current.parentId !== undefined ? findEntry(trip, current.parentId) : undefined;
  }
  return false;
}

function subtreeIds(trip: Trip, rootId: Id): Set<Id> {
  const ids = new Set<Id>([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of trip.entries) {
      if (entry.parentId !== undefined && ids.has(entry.parentId) && !ids.has(entry.id)) {
        ids.add(entry.id);
        changed = true;
      }
    }
  }
  return ids;
}

function insertDay(trip: Trip, day: Day, beforeId: Id | undefined): void {
  if (beforeId === undefined) {
    trip.days.push(day);
    return;
  }
  const index = trip.days.findIndex((candidate) => candidate.id === beforeId);
  if (index === -1) {
    throw new Error(`Unknown beforeId day "${beforeId}"`);
  }
  trip.days.splice(index, 0, day);
}

function insertEntry(trip: Trip, entry: Entry, beforeId: Id | undefined): void {
  if (beforeId !== undefined) {
    const before = findEntry(trip, beforeId);
    if (!before) {
      throw new Error(`Unknown beforeId entry "${beforeId}"`);
    }
    if (before.id === entry.id) {
      throw new Error("Entry beforeId cannot refer to itself");
    }
    if (!entryHasSamePlacement(before, entry)) {
      throw new Error(`Entry beforeId "${beforeId}" must be a sibling in the same day and parent`);
    }
    const index = trip.entries.findIndex((candidate) => candidate.id === beforeId);
    trip.entries.splice(index, 0, entry);
    return;
  }
  let lastSiblingIndex = -1;
  for (let index = 0; index < trip.entries.length; index += 1) {
    if (entryHasSamePlacement(trip.entries[index], entry)) {
      lastSiblingIndex = index;
    }
  }
  if (lastSiblingIndex === -1) {
    trip.entries.push(entry);
    return;
  }
  trip.entries.splice(lastSiblingIndex + 1, 0, entry);
}

function editTrip(trip: Trip, fields: unknown, path: string): void {
  const record = assertObject(fields, `${path}.fields`, TRIP_EDIT_KEYS);
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "title": {
        trip.title = readRequiredString(value, `${path}.fields.title`);
        break;
      }
      case "currency": {
        trip.currency = readCurrency(value, `${path}.fields.currency`);
        break;
      }
      case "startDate": {
        applyOptionalOrDelete(trip, "startDate", readDateOption(value, `${path}.fields.startDate`));
        break;
      }
      case "source": {
        applyOptionalOrDelete(trip, "source", readOptionalString(value, `${path}.fields.source`));
        break;
      }
      case "window": {
        applyOptionalOrDelete(trip, "window", readOptionalString(value, `${path}.fields.window`));
        break;
      }
      case "fxRates": {
        applyOptionalOrDelete(trip, "fxRates", readFxRatesOption(value, `${path}.fields.fxRates`));
        break;
      }
      case "fieldCard": {
        applyOptionalOrDelete(
          trip,
          "fieldCard",
          readFieldCardOption(value, `${path}.fields.fieldCard`),
        );
        break;
      }
      case "travelers": {
        applyOptionalOrDelete(
          trip,
          "travelers",
          readTravelersOption(value, `${path}.fields.travelers`),
        );
        break;
      }
      default: {
        throw new Error(`Unknown field "${key}" in ${path}.fields`);
      }
    }
  }
}

function editDay(day: Day, fields: unknown, path: string): void {
  const record = assertObject(
    fields,
    `${path}.fields`,
    DAY_KEYS.filter((key) => key !== "id"),
  );
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "title": {
        day.title = readRequiredString(value, `${path}.fields.title`);
        break;
      }
      case "date": {
        applyOptionalOrDelete(day, "date", readDateOption(value, `${path}.fields.date`));
        break;
      }
      case "note": {
        applyOptionalOrDelete(day, "note", readOptionalString(value, `${path}.fields.note`));
        break;
      }
      case "kind": {
        applyOptionalOrDelete(day, "kind", readDayKindOption(value, `${path}.fields.kind`));
        break;
      }
      case "flex": {
        applyOptionalOrDelete(day, "flex", readOptionalString(value, `${path}.fields.flex`));
        break;
      }
      default: {
        throw new Error(`Unknown field "${key}" in ${path}.fields`);
      }
    }
  }
}

function editEntry(trip: Trip | undefined, entry: Entry, fields: unknown, path: string): void {
  const record = assertObject(fields, `${path}.fields`, ENTRY_EDIT_KEYS);
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "kind": {
        entry.kind = readKind(value, `${path}.fields.kind`);
        break;
      }
      case "title": {
        entry.title = readRequiredString(value, `${path}.fields.title`);
        break;
      }
      case "note": {
        applyOptionalOrDelete(entry, "note", readOptionalString(value, `${path}.fields.note`));
        break;
      }
      case "placeId": {
        const placeId = readOptionalId(value, `${path}.fields.placeId`);
        if (trip !== undefined && placeId !== undefined) {
          assertPlaceExists(trip, placeId, `${path}.fields.placeId`);
        }
        applyOptionalOrDelete(entry, "placeId", placeId);
        break;
      }
      case "toPlaceId": {
        const toPlaceId = readOptionalId(value, `${path}.fields.toPlaceId`);
        if (trip !== undefined && toPlaceId !== undefined) {
          assertPlaceExists(trip, toPlaceId, `${path}.fields.toPlaceId`);
        }
        applyOptionalOrDelete(entry, "toPlaceId", toPlaceId);
        break;
      }
      case "mode": {
        applyOptionalOrDelete(entry, "mode", readModeOption(value, `${path}.fields.mode`));
        break;
      }
      case "date": {
        applyOptionalOrDelete(entry, "date", readDateOption(value, `${path}.fields.date`));
        break;
      }
      case "time": {
        applyOptionalOrDelete(entry, "time", readTimeOption(value, `${path}.fields.time`));
        break;
      }
      case "zone": {
        applyOptionalOrDelete(entry, "zone", readZoneOption(value, `${path}.fields.zone`));
        break;
      }
      case "endDate": {
        applyOptionalOrDelete(entry, "endDate", readDateOption(value, `${path}.fields.endDate`));
        break;
      }
      case "endTime": {
        applyOptionalOrDelete(entry, "endTime", readTimeOption(value, `${path}.fields.endTime`));
        break;
      }
      case "endZone": {
        applyOptionalOrDelete(entry, "endZone", readZoneOption(value, `${path}.fields.endZone`));
        break;
      }
      case "number": {
        applyOptionalOrDelete(entry, "number", readOptionalString(value, `${path}.fields.number`));
        break;
      }
      case "booked": {
        applyOptionalOrDelete(entry, "booked", readBooleanOption(value, `${path}.fields.booked`));
        break;
      }
      case "done": {
        applyOptionalOrDelete(entry, "done", readBooleanOption(value, `${path}.fields.done`));
        break;
      }
      case "isIdea": {
        applyOptionalOrDelete(entry, "isIdea", readBooleanOption(value, `${path}.fields.isIdea`));
        break;
      }
      case "costMinor": {
        applyOptionalOrDelete(
          entry,
          "costMinor",
          readCostOption(value, `${path}.fields.costMinor`),
        );
        break;
      }
      case "costCurrency": {
        applyOptionalOrDelete(
          entry,
          "costCurrency",
          readCostCurrencyOption(value, `${path}.fields.costCurrency`),
        );
        break;
      }
      case "fxRateFixed": {
        applyOptionalOrDelete(
          entry,
          "fxRateFixed",
          readFxRateFixedOption(value, `${path}.fields.fxRateFixed`),
        );
        break;
      }
      case "actualCostMinor": {
        applyOptionalOrDelete(
          entry,
          "actualCostMinor",
          readCostOption(value, `${path}.fields.actualCostMinor`),
        );
        break;
      }
      case "paidBy": {
        applyOptionalOrDelete(entry, "paidBy", readOptionalId(value, `${path}.fields.paidBy`));
        break;
      }
      case "splitMode": {
        applyOptionalOrDelete(
          entry,
          "splitMode",
          readSplitModeOption(value, `${path}.fields.splitMode`),
        );
        break;
      }
      case "splitAmong": {
        applyOptionalOrDelete(
          entry,
          "splitAmong",
          readSplitAmongOption(value, `${path}.fields.splitAmong`),
        );
        break;
      }
      case "votes": {
        applyOptionalOrDelete(entry, "votes", readVotesOption(value, `${path}.fields.votes`));
        break;
      }
      case "source": {
        applyOptionalOrDelete(entry, "source", readOptionalString(value, `${path}.fields.source`));
        break;
      }
      case "activeOptionId": {
        applyOptionalOrDelete(
          entry,
          "activeOptionId",
          readOptionalId(value, `${path}.fields.activeOptionId`),
        );
        break;
      }
      case "durationMin": {
        applyOptionalOrDelete(
          entry,
          "durationMin",
          readDurationOption(value, `${path}.fields.durationMin`),
        );
        break;
      }
      case "softTime": {
        applyOptionalOrDelete(
          entry,
          "softTime",
          readOptionalString(value, `${path}.fields.softTime`),
        );
        break;
      }
      case "bookBy": {
        applyOptionalOrDelete(entry, "bookBy", readDateOption(value, `${path}.fields.bookBy`));
        break;
      }
      case "cancelBy": {
        applyOptionalOrDelete(entry, "cancelBy", readDateOption(value, `${path}.fields.cancelBy`));
        break;
      }
      default: {
        throw new Error(`Unknown field "${key}" in ${path}.fields`);
      }
    }
  }
}

function editPlace(place: Place, fields: unknown, path: string): void {
  const record = assertObject(
    fields,
    `${path}.fields`,
    PLACE_KEYS.filter((key) => key !== "id"),
  );
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "name": {
        place.name = readRequiredString(value, `${path}.fields.name`);
        break;
      }
      case "address": {
        applyOptionalOrDelete(
          place,
          "address",
          readOptionalString(value, `${path}.fields.address`),
        );
        break;
      }
      case "lat": {
        applyOptionalOrDelete(place, "lat", readCoordinate(value, `${path}.fields.lat`, -90, 90));
        break;
      }
      case "lon": {
        applyOptionalOrDelete(place, "lon", readCoordinate(value, `${path}.fields.lon`, -180, 180));
        break;
      }
      case "hoursNote": {
        applyOptionalOrDelete(
          place,
          "hoursNote",
          readOptionalString(value, `${path}.fields.hoursNote`),
        );
        break;
      }
      case "officialUrl": {
        applyOptionalOrDelete(
          place,
          "officialUrl",
          readOptionalUrl(value, `${path}.fields.officialUrl`),
        );
        break;
      }
      case "verifiedAt": {
        applyOptionalOrDelete(
          place,
          "verifiedAt",
          readDateOption(value, `${path}.fields.verifiedAt`),
        );
        break;
      }
      case "closedDays": {
        applyOptionalOrDelete(
          place,
          "closedDays",
          readClosedDaysOption(value, `${path}.fields.closedDays`),
        );
        break;
      }
      default: {
        throw new Error(`Unknown field "${key}" in ${path}.fields`);
      }
    }
  }
}

function editChecklistItem(
  trip: Trip | undefined,
  item: ChecklistItem,
  fields: unknown,
  path: string,
): ChecklistItem {
  const record = assertObject(fields, `${path}.fields`, CHECKLIST_ITEM_EDIT_KEYS);
  const next: Record<string, unknown> = { ...item };
  for (const [key, value] of Object.entries(record)) {
    switch (key) {
      case "text": {
        next.text = readRequiredString(value, `${path}.fields.text`);
        break;
      }
      case "category": {
        next.category = readChecklistCategory(value, `${path}.fields.category`);
        break;
      }
      case "done": {
        if (typeof value !== "boolean") {
          throw new Error(`${path}.fields.done must be a boolean`);
        }
        next.done = value;
        break;
      }
      case "dueDate": {
        applyOptionalOrDelete(next, "dueDate", readDateOption(value, `${path}.fields.dueDate`));
        break;
      }
      case "entryId": {
        const entryId = readOptionalId(value, `${path}.fields.entryId`);
        if (trip !== undefined && entryId !== undefined && !findEntry(trip, entryId)) {
          throw new Error(`Unknown entry "${entryId}" in ${path}.fields.entryId`);
        }
        applyOptionalOrDelete(next, "entryId", entryId);
        break;
      }
      case "url": {
        applyOptionalOrDelete(next, "url", readOptionalUrl(value, `${path}.fields.url`));
        break;
      }
      case "quantity": {
        applyOptionalOrDelete(
          next,
          "quantity",
          readQuantityOption(value, `${path}.fields.quantity`),
        );
        break;
      }
      case "note": {
        applyOptionalOrDelete(next, "note", readOptionalString(value, `${path}.fields.note`));
        break;
      }
      default: {
        throw new Error(`Unknown field "${key}" in ${path}.fields`);
      }
    }
  }
  return next as unknown as ChecklistItem;
}

function addEntry(trip: Trip, raw: unknown, beforeId: Id | undefined, path: string): void {
  const entry = validateEntry(raw, `${path}.entry`);
  assertFreshId(trip, entry.id);
  if (entry.parentId !== undefined) {
    const parent = findEntry(trip, entry.parentId);
    if (!parent) {
      throw new Error(`Unknown parent entry "${entry.parentId}"`);
    }
    if (entry.dayId === undefined) {
      if (parent.dayId !== undefined) {
        entry.dayId = parent.dayId;
      }
    } else if (parent.dayId !== entry.dayId) {
      throw new Error(`Entry "${entry.id}" and parent "${entry.parentId}" must share dayId`);
    }
  }
  if (entry.dayId !== undefined) {
    assertDayExists(trip, entry.dayId);
  }
  if (entry.placeId !== undefined) {
    assertPlaceExists(trip, entry.placeId, "placeId");
  }
  if (entry.toPlaceId !== undefined) {
    assertPlaceExists(trip, entry.toPlaceId, "toPlaceId");
  }
  insertEntry(trip, entry, beforeId);
}

function moveEntry(trip: Trip, entry: Entry, action: UnknownRecord, path: string): void {
  const dayId = readOptionalId(action.dayId, `${path}.dayId`);
  const parentId = readOptionalId(action.parentId, `${path}.parentId`);
  const beforeId = readOptionalId(action.beforeId, `${path}.beforeId`);

  let targetDayId = dayId;
  let targetParentId = parentId;

  if (targetParentId !== undefined) {
    const parent = findEntry(trip, targetParentId);
    if (!parent) {
      throw new Error(`Unknown parent entry "${targetParentId}"`);
    }
    if (isDescendantOrSelf(trip, entry.id, parent)) {
      throw new Error(`Cannot move entry "${entry.id}" under itself or its descendant`);
    }
    const parentDayId = parent.dayId ?? undefined;
    if (dayId !== undefined && dayId !== parentDayId) {
      throw new Error(`Entry "${entry.id}" and parent "${targetParentId}" must share dayId`);
    }
    targetDayId = parentDayId;
  } else {
    targetParentId = undefined;
    if (targetDayId !== undefined) {
      assertDayExists(trip, targetDayId);
    }
  }

  if (beforeId !== undefined) {
    if (beforeId === entry.id) {
      throw new Error("Entry beforeId cannot refer to itself");
    }
    const before = findEntry(trip, beforeId);
    if (!before) {
      throw new Error(`Unknown beforeId entry "${beforeId}"`);
    }
    if (isDescendantOrSelf(trip, entry.id, before)) {
      throw new Error(`Cannot place entry "${entry.id}" before its descendant "${beforeId}"`);
    }
    const sameDay = (before.dayId ?? undefined) === (targetDayId ?? undefined);
    const sameParent = (before.parentId ?? undefined) === (targetParentId ?? undefined);
    if (!sameDay || !sameParent) {
      throw new Error(
        `beforeId entry "${beforeId}" must be a sibling in the destination day and parent`,
      );
    }
  }

  const movingIds = subtreeIds(trip, entry.id);
  const currentIndex = trip.entries.findIndex((candidate) => candidate.id === entry.id);
  trip.entries.splice(currentIndex, 1);

  for (const candidate of trip.entries) {
    if (!movingIds.has(candidate.id)) {
      continue;
    }
    applyOptionalOrDelete(candidate, "dayId", targetDayId);
  }
  applyOptionalOrDelete(entry, "dayId", targetDayId);
  applyOptionalOrDelete(entry, "parentId", targetParentId);

  if (beforeId !== undefined) {
    const beforeIndex = trip.entries.findIndex((candidate) => candidate.id === beforeId);
    trip.entries.splice(beforeIndex, 0, entry);
    return;
  }
  let lastSiblingIndex = -1;
  for (let index = 0; index < trip.entries.length; index += 1) {
    if (entryHasSamePlacement(trip.entries[index], entry)) {
      lastSiblingIndex = index;
    }
  }
  if (lastSiblingIndex === -1) {
    trip.entries.push(entry);
    return;
  }
  trip.entries.splice(lastSiblingIndex + 1, 0, entry);
}

function deleteEntry(trip: Trip, id: Id): void {
  const entry = removeById(trip.entries, id, "entry");
  for (const candidate of trip.entries) {
    if (candidate.parentId === id) {
      applyOptionalOrDelete(candidate, "parentId", entry.parentId);
    }
  }
  if (trip.checklist !== undefined) {
    trip.checklist = trip.checklist.map((item) => {
      if (item.entryId !== id) {
        return item;
      }
      const next = { ...item };
      delete (next as { entryId?: Id }).entryId;
      return next;
    });
  }
  if (trip.attachments !== undefined) {
    const remaining = trip.attachments.filter((item) => item.entryId !== id);
    if (remaining.length === 0) {
      delete trip.attachments;
    } else {
      trip.attachments = remaining;
    }
  }
  if (trip.pings !== undefined) {
    trip.pings = trip.pings.map((ping) => {
      if (ping.elevatedEntryId !== id) {
        return ping;
      }
      const next = { ...ping };
      delete next.elevatedEntryId;
      return next;
    });
  }
}

function applyAction(trip: Trip, rawAction: unknown, path: string): void {
  if (!isRecord(rawAction)) {
    throw new Error(`${path} must be an object`);
  }
  if (typeof rawAction.op !== "string") {
    throw new Error(`${path}.op must be a string`);
  }

  switch (rawAction.op) {
    case "trip.edit": {
      const action = assertObject(rawAction, path, ["op", "fields"]);
      assertRequired(action, ["op", "fields"], path);
      editTrip(trip, action.fields, path);
      return;
    }
    case "day.add": {
      const action = assertObject(rawAction, path, ["op", "day", "beforeId"]);
      assertRequired(action, ["op", "day"], path);
      const day = validateDay(action.day, `${path}.day`);
      assertFreshId(trip, day.id);
      const beforeId = readOptionalId(action.beforeId, `${path}.beforeId`);
      if (beforeId !== undefined && !trip.days.some((candidate) => candidate.id === beforeId)) {
        throw new Error(`Unknown beforeId day "${beforeId}"`);
      }
      insertDay(trip, day, beforeId);
      return;
    }
    case "day.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      const id = readId(action.id, `${path}.id`);
      const day = trip.days.find((candidate) => candidate.id === id);
      if (!day) {
        throw new Error(`Unknown day "${id}"`);
      }
      editDay(day, action.fields, path);
      return;
    }
    case "day.move": {
      const action = assertObject(rawAction, path, ["op", "id", "beforeId"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      const beforeId = readOptionalId(action.beforeId, `${path}.beforeId`);
      if (beforeId === id) {
        throw new Error("Day beforeId cannot refer to itself");
      }
      if (beforeId !== undefined && !trip.days.some((candidate) => candidate.id === beforeId)) {
        throw new Error(`Unknown beforeId day "${beforeId}"`);
      }
      const day = removeById(trip.days, id, "day");
      insertDay(trip, day, beforeId);
      return;
    }
    case "day.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      removeById(trip.days, id, "day");
      for (const entry of trip.entries) {
        if (entry.dayId === id) {
          applyOptionalOrDelete(entry, "dayId", undefined);
        }
      }
      if (trip.proposals !== undefined) {
        for (const proposal of trip.proposals) {
          if (proposal.targetDayId === id) {
            applyOptionalOrDelete(proposal, "targetDayId", undefined);
          }
        }
      }
      return;
    }
    case "entry.add": {
      const action = assertObject(rawAction, path, ["op", "entry", "beforeId"]);
      assertRequired(action, ["op", "entry"], path);
      const beforeId = readOptionalId(action.beforeId, `${path}.beforeId`);
      addEntry(trip, action.entry, beforeId, path);
      return;
    }
    case "entry.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      const id = readId(action.id, `${path}.id`);
      const entry = findEntry(trip, id);
      if (!entry) {
        throw new Error(`Unknown entry "${id}"`);
      }
      editEntry(trip, entry, action.fields, path);
      return;
    }
    case "entry.move": {
      const action = assertObject(rawAction, path, ["op", "id", "dayId", "parentId", "beforeId"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      const entry = findEntry(trip, id);
      if (!entry) {
        throw new Error(`Unknown entry "${id}"`);
      }
      moveEntry(trip, entry, action, path);
      return;
    }
    case "entry.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      deleteEntry(trip, id);
      return;
    }
    case "place.add": {
      const action = assertObject(rawAction, path, ["op", "place"]);
      assertRequired(action, ["op", "place"], path);
      const place = validatePlace(action.place, `${path}.place`);
      assertFreshId(trip, place.id);
      trip.places.push(place);
      return;
    }
    case "place.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      const id = readId(action.id, `${path}.id`);
      const place = trip.places.find((candidate) => candidate.id === id);
      if (!place) {
        throw new Error(`Unknown place "${id}"`);
      }
      editPlace(place, action.fields, path);
      return;
    }
    case "place.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      removeById(trip.places, id, "place");
      for (const entry of trip.entries) {
        if (entry.placeId === id) {
          applyOptionalOrDelete(entry, "placeId", undefined);
        }
        if (entry.toPlaceId === id) {
          applyOptionalOrDelete(entry, "toPlaceId", undefined);
        }
      }
      return;
    }
    case "proposal.add": {
      const action = assertObject(rawAction, path, ["op", "proposal"]);
      assertRequired(action, ["op", "proposal"], path);
      const proposal = validateProposal(action.proposal, `${path}.proposal`);
      if (trip.proposals?.some((candidate) => candidate.id === proposal.id)) {
        throw new Error(`Duplicate proposal ID "${proposal.id}" in trip`);
      }
      if (proposal.targetDayId !== undefined) {
        assertDayExists(trip, proposal.targetDayId);
      }
      // Test-apply nested actions against a clone of the current trip (without
      // proposals) so invalid or broken proposals are rejected up front.
      const trialTrip = structuredClone(trip);
      delete trialTrip.proposals;
      for (let index = 0; index < proposal.actions.length; index += 1) {
        applyAction(trialTrip, proposal.actions[index], `${path}.proposal.actions[${index}]`);
      }
      validateTrip(trialTrip);
      if (trip.proposals === undefined) {
        trip.proposals = [proposal];
      } else {
        trip.proposals.push(proposal);
      }
      return;
    }
    case "proposal.dismiss": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      if (trip.proposals === undefined) {
        throw new Error(`Unknown proposal "${id}"`);
      }
      removeById(trip.proposals, id, "proposal");
      if (trip.proposals.length === 0) {
        delete trip.proposals;
      }
      return;
    }
    case "checklist.add": {
      const action = assertObject(rawAction, path, ["op", "item"]);
      assertRequired(action, ["op", "item"], path);
      const item = validateChecklistItem(action.item, `${path}.item`);
      if (trip.checklist?.some((candidate) => candidate.id === item.id)) {
        throw new Error(`Duplicate checklist item ID "${item.id}" in trip`);
      }
      if (item.entryId !== undefined && !findEntry(trip, item.entryId)) {
        throw new Error(`Checklist item "${item.id}" references unknown entry "${item.entryId}"`);
      }
      trip.checklist = [...(trip.checklist ?? []), item];
      return;
    }
    case "checklist.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "fields"]);
      assertRequired(action, ["op", "id", "fields"], path);
      const id = readId(action.id, `${path}.id`);
      const index = trip.checklist?.findIndex((candidate) => candidate.id === id) ?? -1;
      if (index === -1 || trip.checklist === undefined) {
        throw new Error(`Unknown checklist item "${id}"`);
      }
      const updated = editChecklistItem(trip, trip.checklist[index], action.fields, path);
      const next = [...trip.checklist];
      next[index] = updated;
      trip.checklist = next;
      return;
    }
    case "checklist.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      if (trip.checklist === undefined) {
        throw new Error(`Unknown checklist item "${id}"`);
      }
      const next = trip.checklist.filter((candidate) => candidate.id !== id);
      if (next.length === trip.checklist.length) {
        throw new Error(`Unknown checklist item "${id}"`);
      }
      if (next.length === 0) {
        delete trip.checklist;
      } else {
        trip.checklist = next;
      }
      return;
    }
    case "attachment.add": {
      const action = assertObject(rawAction, path, ["op", "attachment"]);
      assertRequired(action, ["op", "attachment"], path);
      const attachment = validateAttachment(action.attachment, `${path}.attachment`);
      if (trip.attachments?.some((candidate) => candidate.id === attachment.id)) {
        throw new Error(`Duplicate attachment ID "${attachment.id}" in trip`);
      }
      if (!findEntry(trip, attachment.entryId)) {
        throw new Error(
          `Attachment "${attachment.id}" references unknown entry "${attachment.entryId}"`,
        );
      }
      const existingForEntry =
        trip.attachments?.filter((candidate) => candidate.entryId === attachment.entryId).length ??
        0;
      if (existingForEntry >= MAX_VAULT_FILES_PER_ENTRY) {
        throw new Error(
          `Entry "${attachment.entryId}" already has ${MAX_VAULT_FILES_PER_ENTRY} attachments`,
        );
      }
      trip.attachments = [...(trip.attachments ?? []), attachment];
      return;
    }
    case "attachment.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      if (trip.attachments === undefined) {
        throw new Error(`Unknown attachment "${id}"`);
      }
      const next = trip.attachments.filter((candidate) => candidate.id !== id);
      if (next.length === trip.attachments.length) {
        throw new Error(`Unknown attachment "${id}"`);
      }
      if (next.length === 0) {
        delete trip.attachments;
      } else {
        trip.attachments = next;
      }
      return;
    }
    case "ping.add": {
      const action = assertObject(rawAction, path, ["op", "ping"]);
      assertRequired(action, ["op", "ping"], path);
      const ping = validatePing(action.ping, `${path}.ping`);
      if (trip.pings?.some((candidate) => candidate.id === ping.id)) {
        throw new Error(`Duplicate ping ID "${ping.id}" in trip`);
      }
      if (ping.elevatedEntryId !== undefined && !findEntry(trip, ping.elevatedEntryId)) {
        throw new Error(
          `Ping "${ping.id}" references unknown elevatedEntryId "${ping.elevatedEntryId}"`,
        );
      }
      trip.pings = [...(trip.pings ?? []), ping];
      return;
    }
    case "ping.edit": {
      const action = assertObject(rawAction, path, ["op", "id", "patch"]);
      assertRequired(action, ["op", "id", "patch"], path);
      const id = readId(action.id, `${path}.id`);
      const index = trip.pings?.findIndex((candidate) => candidate.id === id) ?? -1;
      if (index === -1 || trip.pings === undefined) {
        throw new Error(`Unknown ping "${id}"`);
      }
      const updated = editPing(trip, trip.pings[index], action.patch, path);
      const next = [...trip.pings];
      next[index] = updated;
      trip.pings = next;
      return;
    }
    case "ping.comment": {
      const action = assertObject(rawAction, path, ["op", "id", "comment"]);
      assertRequired(action, ["op", "id", "comment"], path);
      const id = readId(action.id, `${path}.id`);
      const comment = validatePingComment(action.comment, `${path}.comment`);
      const index = trip.pings?.findIndex((candidate) => candidate.id === id) ?? -1;
      if (index === -1 || trip.pings === undefined) {
        throw new Error(`Unknown ping "${id}"`);
      }
      const current = trip.pings[index];
      if (current.comments.some((candidate) => candidate.id === comment.id)) {
        throw new Error(`Duplicate ping comment ID "${comment.id}" on ping "${id}"`);
      }
      const next = [...trip.pings];
      next[index] = {
        ...current,
        comments: [...current.comments, comment],
      };
      trip.pings = next;
      return;
    }
    case "ping.delete": {
      const action = assertObject(rawAction, path, ["op", "id"]);
      assertRequired(action, ["op", "id"], path);
      const id = readId(action.id, `${path}.id`);
      if (trip.pings === undefined) {
        throw new Error(`Unknown ping "${id}"`);
      }
      const next = trip.pings.filter((candidate) => candidate.id !== id);
      if (next.length === trip.pings.length) {
        throw new Error(`Unknown ping "${id}"`);
      }
      if (next.length === 0) {
        delete trip.pings;
      } else {
        trip.pings = next;
      }
      return;
    }
    default: {
      throw new Error(`Unknown action op "${rawAction.op}"`);
    }
  }
}

export function propose(trip: Trip, batch: Batch): Trip {
  const working = validateTrip(trip);
  const rawBatch = assertObject(batch, "batch", ["tripId", "revision", "actions"]);
  assertRequired(rawBatch, ["tripId", "revision", "actions"], "batch");
  if (typeof rawBatch.tripId !== "string" || rawBatch.tripId !== working.id) {
    throw new Error(
      `Batch tripId "${String(rawBatch.tripId)}" does not match trip ID "${working.id}"`,
    );
  }
  const revision = readRevision(rawBatch.revision, "batch.revision");
  if (revision !== working.revision) {
    throw new Error(`Stale revision: batch expects ${revision} but trip is at ${working.revision}`);
  }
  if (!Array.isArray(rawBatch.actions) || rawBatch.actions.length === 0) {
    throw new Error("Batch must contain at least one action");
  }
  if (working.revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error("Trip revision cannot be incremented further");
  }

  for (let index = 0; index < rawBatch.actions.length; index += 1) {
    applyAction(working, rawBatch.actions[index], `batch.actions[${index}]`);
  }
  working.revision += 1;
  return validateTrip(working);
}

function formatDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function dayDate(trip: Trip, dayId: string): string {
  const index = trip.days.findIndex((day) => day.id === dayId);
  if (index === -1) {
    return "";
  }
  const day = trip.days[index];
  if (day.date !== undefined) {
    return day.date;
  }
  if (trip.startDate === undefined) {
    return "";
  }
  const start = parseDate(trip.startDate);
  if (!start) {
    return "";
  }
  const date = new Date(0);
  date.setUTCHours(0, 0, 0, 0);
  date.setUTCFullYear(start.year, start.month - 1, start.day);
  date.setUTCDate(date.getUTCDate() + index);
  const year = date.getUTCFullYear();
  if (year < 0 || year > 9999) {
    return "";
  }
  return formatDate(year, date.getUTCMonth() + 1, date.getUTCDate());
}

export function isValidTimeZone(zone: string): boolean {
  if (typeof zone !== "string" || !isNonEmptyString(zone) || CONTROL_PATTERN.test(zone)) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export function activeOptionOf(trip: Trip, groupId: Id): Id | undefined {
  const group = findEntry(trip, groupId);
  if (!group) {
    return undefined;
  }
  const children = trip.entries.filter((entry) => entry.parentId === groupId);
  if (children.length === 0) {
    return undefined;
  }
  if (group.activeOptionId !== undefined) {
    const active = children.find((child) => child.id === group.activeOptionId);
    if (active) {
      return active.id;
    }
  }
  return children[0].id;
}

export function isActiveEntry(trip: Trip, entry: Entry): boolean {
  const seen = new Set<Id>();
  let current: Entry | undefined = entry;
  while (current !== undefined) {
    if (seen.has(current.id)) {
      return false;
    }
    seen.add(current.id);
    if (current.parentId === undefined) {
      return true;
    }
    const parent = findEntry(trip, current.parentId);
    if (!parent) {
      return true;
    }
    if (parent.kind === "group") {
      if (activeOptionOf(trip, parent.id) !== current.id) {
        return false;
      }
    }
    current = parent;
  }
  return true;
}

export interface ResolvedEntryCost {
  baseMinor: number | null;
  nativeMinor: number;
  currency: string;
  rate: number | null;
  mode: "same" | "fixed" | "dynamic" | "missing";
}

// Resolve an entry's native cost into trip.currency using a fixed, dynamic or absent rate.
export function resolveEntryCost(trip: Trip, entry: Entry): ResolvedEntryCost {
  const nativeMinor = entry.costMinor ?? 0;
  if (!entry.costCurrency || entry.costCurrency === trip.currency) {
    return {
      baseMinor: nativeMinor,
      nativeMinor,
      currency: trip.currency,
      rate: 1,
      mode: "same",
    };
  }
  if (entry.fxRateFixed !== undefined) {
    return {
      baseMinor: convertMinor(nativeMinor, entry.costCurrency, trip.currency, entry.fxRateFixed),
      nativeMinor,
      currency: entry.costCurrency,
      rate: entry.fxRateFixed,
      mode: "fixed",
    };
  }
  const dynamicRate = trip.fxRates?.[entry.costCurrency];
  if (dynamicRate !== undefined) {
    return {
      baseMinor: convertMinor(nativeMinor, entry.costCurrency, trip.currency, dynamicRate.rate),
      nativeMinor,
      currency: entry.costCurrency,
      rate: dynamicRate.rate,
      mode: "dynamic",
    };
  }
  return {
    baseMinor: null,
    nativeMinor,
    currency: entry.costCurrency,
    rate: null,
    mode: "missing",
  };
}

export function tripBudget(trip: Trip): {
  bookedMinor: number;
  plannedMinor: number;
  ideasMinor: number;
  missingCurrencies: string[];
  unconvertedCount: number;
} {
  let bookedMinor = 0;
  let plannedMinor = 0;
  let ideasMinor = 0;
  let unconvertedCount = 0;
  const missingCurrencies = new Set<string>();
  const dayById = new Map(trip.days.map((day) => [day.id, day]));
  for (const entry of trip.entries) {
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    const resolved = resolveEntryCost(trip, entry);
    if (resolved.baseMinor === null) {
      unconvertedCount += 1;
      missingCurrencies.add(resolved.currency);
      continue;
    }
    const cost = resolved.baseMinor;
    if (entry.isIdea === true) {
      ideasMinor += cost;
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    if (entry.dayId === undefined || day === undefined || day.kind === "bucket") {
      ideasMinor += cost;
      continue;
    }
    if (entry.booked === true) {
      bookedMinor += cost;
    } else {
      plannedMinor += cost;
    }
  }
  return {
    bookedMinor,
    plannedMinor,
    ideasMinor,
    missingCurrencies: [...missingCurrencies].sort(),
    unconvertedCount,
  };
}

export function daySummary(
  trip: Trip,
  dayId: Id,
): {
  stopCount: number;
  doneCount: number;
  durationMin: number;
  bookedMinor: number;
  plannedMinor: number;
  ideaCount: number;
  missingCurrencies: string[];
  warnings: string[];
} {
  let stopCount = 0;
  let doneCount = 0;
  let durationMin = 0;
  let bookedMinor = 0;
  let plannedMinor = 0;
  let ideaCount = 0;
  const missingCurrencies = new Set<string>();
  const result: string[] = [];
  for (const entry of trip.entries) {
    if (entry.dayId !== dayId || !isActiveEntry(trip, entry)) {
      continue;
    }
    if (entry.isIdea === true) {
      ideaCount += 1;
      continue;
    }
    stopCount += 1;
    if (entry.done === true) {
      doneCount += 1;
    }
    durationMin += entry.durationMin ?? 0;
    const resolved = resolveEntryCost(trip, entry);
    if (resolved.baseMinor === null) {
      missingCurrencies.add(resolved.currency);
    } else if (entry.booked === true) {
      bookedMinor += resolved.baseMinor;
    } else {
      plannedMinor += resolved.baseMinor;
    }
    const label = entry.booked ? `Booked entry "${entry.title}"` : `Entry "${entry.title}"`;
    result.push(...entryTimeWarnings(entry, label));
    result.push(...entryZoneWarnings(entry, label));
  }
  return {
    stopCount,
    doneCount,
    durationMin,
    bookedMinor,
    plannedMinor,
    ideaCount,
    missingCurrencies: [...missingCurrencies].sort(),
    warnings: result,
  };
}

function entryTimeWarnings(entry: Entry, label: string): string[] {
  const result: string[] = [];
  if (entry.endTime !== undefined && entry.time === undefined) {
    result.push(`${label} has an end time without a start time.`);
  }
  if (
    entry.date !== undefined &&
    entry.endDate === entry.date &&
    entry.time !== undefined &&
    entry.endTime !== undefined &&
    entry.endTime < entry.time
  ) {
    result.push(`${label} ends before it starts (${entry.endTime} < ${entry.time}).`);
  }
  return result;
}

function entryZoneWarnings(entry: Entry, label: string): string[] {
  const result: string[] = [];
  if (entry.zone !== undefined && !isValidTimeZone(entry.zone)) {
    result.push(`${label} has an invalid IANA time zone "${entry.zone}".`);
  }
  if (entry.endZone !== undefined && !isValidTimeZone(entry.endZone)) {
    result.push(`${label} has an invalid IANA end time zone "${entry.endZone}".`);
  }
  return result;
}

export function warnings(trip: Trip): string[] {
  const result: string[] = [];
  const dayById = new Map(trip.days.map((day) => [day.id, day]));
  for (const entry of trip.entries) {
    const label = entry.booked ? `Booked entry "${entry.title}"` : `Entry "${entry.title}"`;
    // Invalid zone metadata is reported even for inactive option branches.
    result.push(...entryZoneWarnings(entry, label));
    if (entry.isIdea === true) {
      continue;
    }
    if (!isActiveEntry(trip, entry)) {
      continue;
    }
    const day = entry.dayId !== undefined ? dayById.get(entry.dayId) : undefined;
    const scheduledDate = day && entry.dayId !== undefined ? dayDate(trip, entry.dayId) : "";
    const effectiveDate = entry.date ?? (scheduledDate || undefined);

    if (entry.date !== undefined && scheduledDate !== "" && entry.date !== scheduledDate) {
      result.push(`${label} is dated ${entry.date} but its day is dated ${scheduledDate}.`);
    }
    if (entry.endDate !== undefined && entry.date === undefined) {
      result.push(`${label} has an end date without a start date.`);
    }
    if (entry.date !== undefined && entry.endDate !== undefined && entry.endDate < entry.date) {
      result.push(`${label} ends before it starts (${entry.endDate} < ${entry.date}).`);
    }
    result.push(...entryTimeWarnings(entry, label));
    if (entry.booked && effectiveDate === undefined) {
      result.push(`Booked entry "${entry.title}" has no date.`);
    }
  }
  return result;
}

// Split decimal strings directly to avoid floating-point rounding during edits.
export function costInput(minor: number, currency: string): string {
  const digits = currencyDigits(currency);
  const raw = String(minor).padStart(digits + 1, "0");
  return digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw;
}

export function parseCostMinor(raw: string, currency: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {};
  }
  const digits = currencyDigits(currency);
  const [whole, fraction = ""] = trimmed.split(".");
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed) || fraction.length > digits) {
    return {
      error: `Enter a non-negative ${currency} amount with up to ${digits} decimal places.`,
    };
  }
  const value = Number(whole + fraction.padEnd(digits, "0"));
  if (!Number.isSafeInteger(value)) {
    return { error: "Amount is too large." };
  }
  return { value };
}

export function formatCost(trip: Trip, minor: number): string {
  return formatMoney(minor, trip.currency);
}
