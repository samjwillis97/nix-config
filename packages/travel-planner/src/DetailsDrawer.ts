import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { COMMON_CURRENCIES, convertMinor, parseDecimalInput } from "./fx.ts";
import { checkDraftClashes } from "./gaps.ts";
import { costInput, formatCost, isValidTimeZone, parseCostMinor } from "./model.ts";
import { mergeSearchResults, searchLocalPlaces } from "./photon.ts";
import { searchRemotePlaces } from "./location.ts";
import { normalizeSoftTime, parseMapUrl } from "./recognize.ts";
import { COMMON_TIMEZONES, computeLegTiming } from "./timezones.ts";
import {
  buildFlightSearchLinks,
  buildHotelSearchLinks,
  deriveFlightSearchContext,
  deriveStaySearchContext,
} from "./travelLinks.ts";
import type {
  Action,
  Entry,
  ExpenseSplit,
  Id,
  Kind,
  Mode,
  Place,
  SplitMode,
  Trip,
} from "./types.ts";
import { diffEntrySpendFields, formatMoneyInput, parseMoneyMinor } from "./bundleCViews.ts";
import { Actions, EntryData, TripData } from "./ui.ts";
import {
  FoundPlaceSchema,
  KIND_LABELS,
  MODE_LABELS,
  PHOTON_SEARCH_ERROR,
  RemoteSearchStateSchema,
  SOFT_TIME_CHOICES,
  WEEKDAY_SHORT_LABELS,
} from "./uiShared.ts";
import { kindIconPrimitives, modeIconPrimitives, type IconPrimitive } from "./outline/icons.ts";
import { formatVaultBytes, MAX_VAULT_FILES_PER_ENTRY } from "./vault.ts";
import "./drawer.css";

// Sentinel values keep inbox, unset, and unsaved place states unambiguous.
const INBOX = "",
  NO_PARENT = "",
  NO_PLACE = "",
  NEW_PLACE = "__new__";
const NO_MODE = "",
  NO_SOFT_TIME = "",
  LOCAL_PREFIX = "place:";
const FX_RATE_ERROR = "Enter a positive conversion rate (e.g. 1.65).";
const FX_RATE_PRECISION = 6;
const TITLE_INPUT_REF_NAME = "DetailsDrawer.titleInput";
const PROPERTY_INPUT_REF_NAME = "DetailsDrawer.propertyInput";
const PROPERTY_SELECT_REF_NAME = "DetailsDrawer.propertySelect";
const PROPERTY_TEXTAREA_REF_NAME = "DetailsDrawer.propertyTextarea";
const TitleInputRef = Html.ref(TITLE_INPUT_REF_NAME, "input");
const PropertyInputRef = Html.ref(PROPERTY_INPUT_REF_NAME, "input");
const PropertySelectRef = Html.ref(PROPERTY_SELECT_REF_NAME, "select");
const PropertyTextareaRef = Html.ref(PROPERTY_TEXTAREA_REF_NAME, "textarea");
const TIMEZONE_DATALIST_ID = "wb-tz-list";
const TIMING_INVALID_MESSAGE = "Arrival appears before departure (check dates or time zones)";
const silent = () => Component.noop;

// Remember the trigger element so closing the drawer returns focus where the user left it.
let focusBeforeDrawer: HTMLElement | null = null;

function captureFocusBeforeOpen(): void {
  if (typeof document === "undefined" || typeof HTMLElement === "undefined") {
    return;
  }
  const active = document.activeElement;
  focusBeforeDrawer = active instanceof HTMLElement ? active : null;
}

function restoreFocusAfterClose(): void {
  const target = focusBeforeDrawer;
  focusBeforeDrawer = null;
  if (target === null || !target.isConnected) {
    return;
  }
  queueMicrotask(() => {
    if (target.isConnected) {
      target.focus({ preventScroll: true });
    }
  });
}

// Property group identifiers double as the model's revealed-property keys.
const PROPERTY_PARENT = "parent";
const PROPERTY_PLACE = "place";
const PROPERTY_DESTINATION = "destination";
const PROPERTY_MODE = "mode";
const PROPERTY_DATE = "date";
const PROPERTY_TIME = "time";
const PROPERTY_END_DATE = "endDate";
const PROPERTY_END_TIME = "endTime";
const PROPERTY_SOFT_TIME = "softTime";
const PROPERTY_DURATION = "durationMin";
const PROPERTY_ZONE = "zone";
const PROPERTY_NUMBER = "number";
const PROPERTY_COST = "cost";
const PROPERTY_STATUS = "status";
const PROPERTY_SOURCE = "source";
const PROPERTY_NOTE = "note";
const PROPERTY_KEYS = [
  PROPERTY_PLACE,
  PROPERTY_DESTINATION,
  PROPERTY_MODE,
  PROPERTY_DATE,
  PROPERTY_TIME,
  PROPERTY_END_DATE,
  PROPERTY_END_TIME,
  PROPERTY_SOFT_TIME,
  PROPERTY_DURATION,
  PROPERTY_ZONE,
  PROPERTY_NUMBER,
  PROPERTY_COST,
  PROPERTY_STATUS,
  PROPERTY_SOURCE,
  PROPERTY_NOTE,
  PROPERTY_PARENT,
] as const;
type PropertyKey = (typeof PROPERTY_KEYS)[number];
const MAX_ID_ATTEMPTS = 100,
  COORD_DECIMALS = 4;
const PHOTON_ERROR = PHOTON_SEARCH_ERROR,
  ZONE_HINT = "Try Europe/Paris or Asia/Tokyo.";
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/,
  POS_INT_RE = /^\d+$/;
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}
function hasNoteControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f) {
      return true;
    }
  }
  return false;
}
const LAT_RANGE = { min: -90, max: 90, label: "Latitude" } as const;
const LON_RANGE = { min: -180, max: 180, label: "Longitude" } as const;
const TIME_ERROR = "Enter a time like 8:35 AM or 14:00.";
const CLOCK_24_RE = /^(\d{1,2})(?::(\d{1,2}))?$/;
const CLOCK_MERIDIEM_RE = /^(\d{1,2})(?::(\d{1,2}))?\s*([ap])\.?m\.?$/i;
const MAX_HOURS_24 = 23;
const MAX_HOURS_12 = 12;
const MAX_MINUTES = 59;
const HOURS_PER_HALF_DAY = 12;
const DURATION_SANITY_MIN = 720;
const DURATION_SANITY_WARNING = "That's over 12 hours — double-check you didn't mean Cost.";
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const PLANNED_STATUS_LABEL = "Planned";
const IDEA_STATUS_LABEL = "Idea";
const TIME_FIELD_VALUES = ["time", "endTime"] as const;
type TimeField = (typeof TIME_FIELD_VALUES)[number];

const KIND_VALUES = ["note", "visit", "stay", "leg", "meal", "group"] as const;
const MODE_VALUES = ["walk", "cycle", "train", "drive", "flight", "ferry", "bus", "other"] as const;
const DRAWER_KIND_LABELS: Partial<Record<Kind, string>> = {
  leg: "Transit",
  group: "Options",
};

const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  "visit",
  "stay",
  "leg",
  "meal",
  "note",
  "group",
].map((value) => {
  const kind = value as Kind;
  return {
    value: kind,
    label: DRAWER_KIND_LABELS[kind] ?? KIND_LABELS[kind],
  };
});
const MODES: ReadonlyArray<{ value: Mode; label: string }> = [
  "walk",
  "cycle",
  "train",
  "drive",
  "flight",
  "ferry",
  "bus",
  "other",
].map((value) => {
  const mode = value as Mode;
  return { value: mode, label: MODE_LABELS[mode] };
});
const SOFT_TIMES = SOFT_TIME_CHOICES;

type PlaceSlot = "place" | "destination";
type PlaceField = "name" | "address" | "lat" | "lon" | "hoursNote" | "officialUrl" | "verifiedAt";
type StrEntryKey =
  | "placeId"
  | "toPlaceId"
  | "mode"
  | "number"
  | "date"
  | "time"
  | "softTime"
  | "zone"
  | "endDate"
  | "endTime"
  | "endZone"
  | "bookBy"
  | "cancelBy"
  | "source"
  | "note";
type TextField =
  | "title"
  | "note"
  | "date"
  | "time"
  | "softTime"
  | "durationMin"
  | "zone"
  | "endDate"
  | "endTime"
  | "endZone"
  | "bookBy"
  | "cancelBy"
  | "number"
  | "cost"
  | "source";

const PlaceResultSchema = FoundPlaceSchema;
const RemoteStateSchema = RemoteSearchStateSchema;
const PlaceDraftSchema = Schema.Struct({
  selection: Schema.String,
  newId: Schema.String,
  name: Schema.String,
  address: Schema.String,
  lat: Schema.String,
  lon: Schema.String,
  hoursNote: Schema.String,
  officialUrl: Schema.String,
  verifiedAt: Schema.String,
  closedDays: Schema.Array(Schema.Number),
  query: Schema.String,
  manualOpen: Schema.Boolean,
  editing: Schema.Boolean,
  remote: RemoteStateSchema,
});
type PlaceDraft = typeof PlaceDraftSchema.Type;

const KindSchema = Schema.Literals(KIND_VALUES);
const ModeSchema = Schema.Literals([...MODE_VALUES, NO_MODE] as const);
const SlotSchema = Schema.Literals(["place", "destination"] as const);
const PlaceFieldSchema = Schema.Literals([
  "name",
  "address",
  "lat",
  "lon",
  "hoursNote",
  "officialUrl",
  "verifiedAt",
] as const);
const TextFieldSchema = Schema.Literals([
  "title",
  "note",
  "date",
  "time",
  "softTime",
  "durationMin",
  "zone",
  "endDate",
  "endTime",
  "endZone",
  "bookBy",
  "cancelBy",
  "number",
  "cost",
  "source",
] as const);
const TimeFieldSchema = Schema.Literals(TIME_FIELD_VALUES);

const SplitEntryDraftSchema = Schema.Struct({
  travelerId: Schema.String,
  checked: Schema.Boolean,
  value: Schema.String,
});

const DrawerModelSchema = Schema.Struct({
  title: Schema.String,
  kind: KindSchema,
  dayId: Schema.String,
  parentId: Schema.String,
  isIdea: Schema.Boolean,
  place: PlaceDraftSchema,
  destination: PlaceDraftSchema,
  mode: ModeSchema,
  number: Schema.String,
  date: Schema.String,
  time: Schema.String,
  softTime: Schema.String,
  durationMin: Schema.String,
  zone: Schema.String,
  endDate: Schema.String,
  endTime: Schema.String,
  endZone: Schema.String,
  bookBy: Schema.String,
  cancelBy: Schema.String,
  cost: Schema.String,
  costCurrency: Schema.String,
  fxRateFixed: Schema.String,
  actualCost: Schema.String,
  paidBy: Schema.String,
  splitMode: Schema.String,
  splitEntries: Schema.Array(SplitEntryDraftSchema),
  booked: Schema.Boolean,
  done: Schema.Boolean,
  source: Schema.String,
  note: Schema.String,
  revealed: Schema.Array(Schema.String),
  errors: Schema.Record(Schema.String, Schema.String),
  parentNotice: Schema.String,
  confirmingDelete: Schema.Boolean,
});
type DrawerModel = typeof DrawerModelSchema.Type;

const DrawerMessage = UiSchema.TaggedEnum({
  UpdatedField: { key: TextFieldSchema, value: Schema.String },
  RevealedProperty: { key: Schema.String },
  UpdatedCostCurrency: { currency: Schema.String },
  UpdatedFxRateFixed: { value: Schema.String },
  UpdatedActualCost: { value: Schema.String },
  UpdatedPaidBy: { value: Schema.String },
  UpdatedSplitMode: { mode: Schema.String },
  ToggledSplitTraveler: { travelerId: Schema.String, checked: Schema.Boolean },
  UpdatedSplitValue: { travelerId: Schema.String, value: Schema.String },
  ClickedLockLiveRate: {},
  ClickedUseLiveRate: {},
  NormalizedTime: { key: TimeFieldSchema },
  UpdatedKind: { kind: KindSchema },
  UpdatedDay: { dayId: Schema.String },
  UpdatedParent: { parentId: Schema.String },
  UpdatedMode: { mode: ModeSchema },
  UpdatedIsIdea: { isIdea: Schema.Boolean },
  UpdatedBooked: { booked: Schema.Boolean },
  UpdatedDone: { done: Schema.Boolean },
  UpdatedPlaceQuery: { slot: SlotSchema, query: Schema.String },
  RequestedPhoton: { slot: SlotSchema },
  SucceededPhoton: {
    slot: SlotSchema,
    query: Schema.String,
    results: Schema.Array(PlaceResultSchema),
  },
  FailedPhoton: {
    slot: SlotSchema,
    query: Schema.String,
    message: Schema.String,
  },
  PickedPlaceResult: { slot: SlotSchema, result: PlaceResultSchema },
  AppliedMapUrl: {
    slot: SlotSchema,
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
  },
  SelectedPlaceId: { slot: SlotSchema, placeId: Schema.String },
  UpdatedPlaceField: {
    slot: SlotSchema,
    field: PlaceFieldSchema,
    value: Schema.String,
  },
  ToggledPlaceClosedDay: { slot: SlotSchema, day: Schema.Number },
  MarkedPlaceVerifiedToday: { slot: SlotSchema },
  ToggledManualPlace: { slot: SlotSchema },
  StartedEditingPlace: { slot: SlotSchema },
  StoppedEditingPlace: { slot: SlotSchema },
  ClearedPlace: { slot: SlotSchema },
  ClickedClose: {},
  ClickedDelete: {},
  CancelledDelete: {},
  ConfirmedDelete: {},
  ClickedShowQr: {},
  ClickedAttachFile: {},
  ClickedOpenAttachment: { id: Schema.String },
  ClickedRemoveAttachment: { id: Schema.String },
  SubmittedForm: {},
  ResetFromProps: {},
});

const VaultAttachmentMetaSchema = Schema.Struct({
  id: Schema.String,
  tripId: Schema.String,
  entryId: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  addedAt: Schema.String,
  addedBy: Schema.optional(Schema.String),
});

const DetailsDrawerEvents = UiSchema.TaggedEnum({
  Save: { actions: Actions },
  Close: {},
  OpenTicket: { refText: Schema.String, sourceUrl: Schema.String },
  AttachVaultFile: {},
  OpenVaultAttachment: { id: Schema.String },
  RemoveVaultAttachment: { id: Schema.String },
});

// Explicit Photon search command; never fires on keystroke.
const SearchPhoton = Command.make(
  "DetailsDrawer.SearchPhoton",
  { args: { slot: SlotSchema, query: Schema.String } },
  ({ slot, query }) =>
    Effect.tryPromise({
      try: () => searchRemotePlaces(query),
      catch: (err) => (err instanceof Error ? err.message : PHOTON_ERROR),
    }).pipe(
      Effect.match({
        onSuccess: (results) =>
          DrawerMessage.SucceededPhoton({
            slot,
            query,
            results: results.map((r) => ({ ...r })),
          }),
        onFailure: (message) => DrawerMessage.FailedPhoton({ slot, query, message }),
      }),
    ),
);

function allocateFreshId(usedIds: Set<Id>): Id {
  for (let i = 0; i < MAX_ID_ATTEMPTS; i += 1) {
    const id = crypto.randomUUID();
    if (!usedIds.has(id)) {
      usedIds.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a unique place ID.");
}

function emptyPlaceDraft(newId: Id): PlaceDraft {
  return {
    selection: NO_PLACE,
    newId,
    name: "",
    address: "",
    lat: "",
    lon: "",
    hoursNote: "",
    officialUrl: "",
    verifiedAt: "",
    closedDays: [],
    query: "",
    manualOpen: false,
    editing: true,
    remote: RemoteStateSchema.Idle(),
  };
}

function draftFromPlace(place: Place, newId: Id): PlaceDraft {
  return {
    selection: place.id,
    newId,
    name: place.name,
    address: place.address ?? "",
    lat: place.lat === undefined ? "" : String(place.lat),
    lon: place.lon === undefined ? "" : String(place.lon),
    hoursNote: place.hoursNote ?? "",
    officialUrl: place.officialUrl ?? "",
    verifiedAt: place.verifiedAt ?? "",
    closedDays: place.closedDays ? [...place.closedDays] : [],
    query: "",
    manualOpen: false,
    editing: false,
    remote: RemoteStateSchema.Idle(),
  };
}

function localTodayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function sameNumberSet(a: readonly number[], b: readonly number[]): boolean {
  const sa = [...new Set(a)].sort((x, y) => x - y);
  const sb = [...new Set(b)].sort((x, y) => x - y);
  if (sa.length !== sb.length) {
    return false;
  }
  return sa.every((value, idx) => value === sb[idx]);
}

// Build initial drawer state from incoming trip and entry props.
function initialModel(trip: Trip, entry: Entry): DrawerModel {
  const usedIds = new Set<Id>([
    trip.id,
    entry.id,
    ...trip.days.map((d) => d.id),
    ...trip.entries.map((e) => e.id),
    ...trip.places.map((p) => p.id),
  ]);
  const makePlace = (placeId: Id | undefined): PlaceDraft => {
    const newId = allocateFreshId(usedIds);
    const place = placeId === undefined ? undefined : trip.places.find((p) => p.id === placeId);
    return place === undefined ? emptyPlaceDraft(newId) : draftFromPlace(place, newId);
  };
  return {
    title: entry.title,
    kind: entry.kind,
    dayId: entry.dayId ?? INBOX,
    parentId: entry.parentId ?? NO_PARENT,
    isIdea: entry.isIdea === true,
    place: makePlace(entry.placeId),
    destination: makePlace(entry.toPlaceId),
    mode: entry.mode ?? NO_MODE,
    number: entry.number ?? "",
    date: entry.date ?? "",
    time: entry.time ?? "",
    softTime:
      entry.softTime !== undefined && entry.softTime !== ""
        ? normalizeSoftTime(entry.softTime)
        : NO_SOFT_TIME,
    durationMin: entry.durationMin === undefined ? "" : String(entry.durationMin),
    zone: entry.zone ?? "",
    endDate: entry.endDate ?? "",
    endTime: entry.endTime ?? "",
    endZone: entry.endZone ?? "",
    bookBy: entry.bookBy ?? "",
    cancelBy: entry.cancelBy ?? "",
    cost:
      entry.costMinor === undefined
        ? ""
        : costInput(entry.costMinor, entry.costCurrency ?? trip.currency),
    costCurrency: entry.costCurrency ?? trip.currency,
    fxRateFixed: entry.fxRateFixed === undefined ? "" : String(entry.fxRateFixed),
    actualCost: formatMoneyInput(entry.actualCostMinor, entry.costCurrency ?? trip.currency),
    paidBy: entry.paidBy ?? "",
    splitMode: entry.splitMode ?? "equal",
    splitEntries: (() => {
      const existingSplits = new Map(
        (entry.splitAmong ?? []).map((split) => [split.travelerId, split]),
      );
      const hasExplicitSplits = existingSplits.size > 0;
      const mode = entry.splitMode ?? "equal";
      const currency = entry.costCurrency ?? trip.currency;
      return (trip.travelers ?? []).map((traveler) => {
        const split = existingSplits.get(traveler.id);
        return {
          travelerId: traveler.id,
          checked: hasExplicitSplits ? split !== undefined : true,
          value:
            split === undefined
              ? ""
              : mode === "exact"
                ? formatMoneyInput(split.amountMinor, currency)
                : mode === "percent" && split.percent !== undefined
                  ? String(split.percent)
                  : "",
        };
      });
    })(),
    booked: entry.booked === true,
    done: entry.done === true,
    source: entry.source ?? "",
    note: entry.note ?? "",
    revealed: [],
    errors: {},
    parentNotice: "",
    confirmingDelete: false,
  };
}

// Ordered property groups available for each entry kind, used for layout and the add-property bar.
function relevantPropertyGroups(kind: Kind): readonly PropertyKey[] {
  const groups: PropertyKey[] = [PROPERTY_PLACE];
  if (kind === "leg") {
    groups.push(PROPERTY_DESTINATION, PROPERTY_MODE);
  }
  if (kind !== "note") {
    groups.push(PROPERTY_DATE, PROPERTY_TIME);
  }
  if (kind === "leg" || kind === "stay") {
    groups.push(PROPERTY_END_DATE, PROPERTY_END_TIME);
  }
  if (kind !== "note") {
    groups.push(PROPERTY_SOFT_TIME, PROPERTY_DURATION, PROPERTY_ZONE);
  }
  if (kind === "leg") {
    groups.push(PROPERTY_NUMBER);
  }
  groups.push(PROPERTY_COST, PROPERTY_STATUS, PROPERTY_SOURCE, PROPERTY_NOTE, PROPERTY_PARENT);
  return groups;
}

// Core properties are shown even when blank because they define the entry kind.
function isCoreProperty(kind: Kind, key: PropertyKey): boolean {
  switch (key) {
    case PROPERTY_PLACE:
      return kind === "leg" || kind === "stay" || kind === "visit" || kind === "meal";
    case PROPERTY_DESTINATION:
    case PROPERTY_MODE:
      return kind === "leg";
    case PROPERTY_DATE:
      return kind === "leg" || kind === "stay" || kind === "visit" || kind === "meal";
    case PROPERTY_TIME:
      return kind === "leg" || kind === "visit" || kind === "meal";
    case PROPERTY_END_DATE:
      return kind === "leg" || kind === "stay";
    case PROPERTY_END_TIME:
      return kind === "leg";
    case PROPERTY_COST:
      return kind === "stay" || kind === "visit";
    default:
      return false;
  }
}

function isPlaceDraftPopulated(draft: PlaceDraft): boolean {
  return (
    draft.selection !== NO_PLACE ||
    draft.name.trim() !== "" ||
    draft.address.trim() !== "" ||
    draft.lat.trim() !== "" ||
    draft.lon.trim() !== "" ||
    draft.query.trim() !== ""
  );
}

// A property counts as populated when the entry already carries a meaningful value for it.
function isPopulatedProperty(trip: Trip, model: DrawerModel, key: PropertyKey): boolean {
  switch (key) {
    case PROPERTY_PARENT:
      return model.parentId !== NO_PARENT || model.parentNotice !== "";
    case PROPERTY_PLACE:
      return isPlaceDraftPopulated(model.place);
    case PROPERTY_DESTINATION:
      return isPlaceDraftPopulated(model.destination);
    case PROPERTY_MODE:
      return model.mode !== NO_MODE;
    case PROPERTY_DATE:
      return model.date.trim() !== "";
    case PROPERTY_TIME:
      return model.time.trim() !== "";
    case PROPERTY_END_DATE:
      return model.endDate.trim() !== "";
    case PROPERTY_END_TIME:
      return model.endTime.trim() !== "";
    case PROPERTY_SOFT_TIME:
      return model.softTime !== NO_SOFT_TIME;
    case PROPERTY_DURATION:
      return model.durationMin.trim() !== "";
    case PROPERTY_ZONE:
      return model.zone.trim() !== "" || model.endZone.trim() !== "";
    case PROPERTY_NUMBER:
      return model.number.trim() !== "";
    case PROPERTY_COST:
      return (
        model.cost.trim() !== "" ||
        model.costCurrency !== trip.currency ||
        model.fxRateFixed.trim() !== ""
      );
    case PROPERTY_STATUS:
      return model.isIdea || model.booked || model.done;
    case PROPERTY_SOURCE:
      return model.source.trim() !== "";
    case PROPERTY_NOTE:
      return model.note.trim() !== "";
    default:
      return false;
  }
}

function propertyChipLabel(kind: Kind, key: PropertyKey): string {
  switch (key) {
    case PROPERTY_PLACE:
      return "Map / Source link";
    case PROPERTY_DESTINATION:
      return "Destination";
    case PROPERTY_MODE:
      return "Mode";
    case PROPERTY_DATE:
      return "Date";
    case PROPERTY_TIME:
      return kind === "stay" ? "Check-in time" : "Time";
    case PROPERTY_END_DATE:
      return "Check-out date";
    case PROPERTY_END_TIME:
      return "Check-out time";
    case PROPERTY_SOFT_TIME:
      return "Soft time";
    case PROPERTY_DURATION:
      return "Duration";
    case PROPERTY_ZONE:
      return "Time zone";
    case PROPERTY_NUMBER:
      return "Transport #";
    case PROPERTY_COST:
      return "Cost & currency";
    case PROPERTY_STATUS:
      return "Booked";
    case PROPERTY_SOURCE:
      return "Confirmation / Ref";
    case PROPERTY_NOTE:
      return "Notes";
    case PROPERTY_PARENT:
      return "Sub-item of";
    default:
      return key;
  }
}

// Focus the primary control of a freshly revealed property group.
function focusPropertyCommand(key: string) {
  switch (key) {
    case PROPERTY_PARENT:
    case PROPERTY_SOFT_TIME:
      return HtmlCommand.focus(PropertySelectRef.at(key), silent);
    case PROPERTY_NOTE:
      return HtmlCommand.focus(PropertyTextareaRef.at(key), silent);
    default:
      return HtmlCommand.focus(PropertyInputRef.at(key), silent);
  }
}

function isSelfOrDescendant(entries: readonly Entry[], ancestorId: Id, candidateId: Id): boolean {
  const byId = new Map<Id, Entry>(entries.map((item) => [item.id, item]));
  const seen = new Set<Id>();
  let current = byId.get(candidateId);
  while (current !== undefined) {
    if (current.id === ancestorId) {
      return true;
    }
    if (seen.has(current.id)) {
      return false;
    }
    seen.add(current.id);
    current = current.parentId === undefined ? undefined : byId.get(current.parentId);
  }
  return false;
}

function eligibleParents(trip: Trip, entryId: Id, dayId: string): Entry[] {
  return trip.entries.filter(
    (item) =>
      (item.dayId ?? INBOX) === dayId &&
      item.id !== entryId &&
      !isSelfOrDescendant(trip.entries, entryId, item.id),
  );
}

const trimOpt = (v: string): string | undefined => (v.trim() === "" ? undefined : v.trim());
const placeErrKeys = (slot: PlaceSlot) => [
  `${slot}.selection`,
  `${slot}.name`,
  `${slot}.address`,
  `${slot}.lat`,
  `${slot}.lon`,
];

function isValidIsoDate(value: string): boolean {
  if (!DATE_RE.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value;
}

function parseCoordinate(
  raw: string,
  range: typeof LAT_RANGE | typeof LON_RANGE,
): { value?: number; error?: string } {
  const t = raw.trim();
  if (t === "") {
    return {};
  }
  const n = Number(t);
  if (!DEC_RE.test(t) || !Number.isFinite(n) || n < range.min || n > range.max) {
    return {
      error: `${range.label} must be between ${range.min} and ${range.max}.`,
    };
  }
  return { value: n };
}

function parseDuration(raw: string): { value?: number; error?: string } {
  const t = raw.trim();
  if (t === "") {
    return {};
  }
  const n = Number(t);
  if (!POS_INT_RE.test(t) || !Number.isSafeInteger(n) || n < 1) {
    return { error: "Duration must be a positive whole number of minutes." };
  }
  return { value: n };
}

function padClockPart(value: number): string {
  return String(value).padStart(2, "0");
}

// Accepts tolerant clock strings such as "8:35 AM", "2pm", "14:00" and "10".
function parseTimeText(raw: string): { value?: string; error?: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return {};
  }
  const meridiem = CLOCK_MERIDIEM_RE.exec(trimmed);
  if (meridiem !== null) {
    const hourRaw = Number(meridiem[1]);
    const minuteRaw = meridiem[2] === undefined ? 0 : Number(meridiem[2]);
    if (hourRaw < 1 || hourRaw > MAX_HOURS_12 || minuteRaw > MAX_MINUTES) {
      return { error: TIME_ERROR };
    }
    let hour = hourRaw % HOURS_PER_HALF_DAY;
    if (meridiem[3].toLowerCase() === "p") {
      hour += HOURS_PER_HALF_DAY;
    }
    return { value: `${padClockPart(hour)}:${padClockPart(minuteRaw)}` };
  }
  const clock = CLOCK_24_RE.exec(trimmed);
  if (clock === null) {
    return { error: TIME_ERROR };
  }
  const hour = Number(clock[1]);
  const minute = clock[2] === undefined ? 0 : Number(clock[2]);
  if (hour > MAX_HOURS_24 || minute > MAX_MINUTES) {
    return { error: TIME_ERROR };
  }
  return { value: `${padClockPart(hour)}:${padClockPart(minute)}` };
}

function parseTimeField(
  raw: string,
  key: TimeField,
  errors: Record<string, string>,
): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return undefined;
  }
  const parsed = parseTimeText(trimmed);
  if (parsed.error !== undefined) {
    errors[key] = parsed.error;
    return undefined;
  }
  return parsed.value;
}

function isTimeField(key: TextField): key is TimeField {
  return key === "time" || key === "endTime";
}

function normalizeTimeFields(model: DrawerModel): DrawerModel {
  const next = { ...model };
  for (const key of TIME_FIELD_VALUES) {
    const raw = next[key].trim();
    if (raw === "") {
      next[key] = "";
      continue;
    }
    const parsed = parseTimeText(raw);
    if (parsed.value !== undefined) {
      next[key] = parsed.value;
    }
  }
  return next;
}

function nextDayIso(dateIso: string): string | undefined {
  if (!isValidIsoDate(dateIso)) {
    return undefined;
  }
  const start = Date.parse(`${dateIso}T00:00:00Z`);
  if (!Number.isFinite(start)) {
    return undefined;
  }
  return new Date(start + MS_PER_DAY).toISOString().slice(0, 10);
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches === true
  );
}

function nightsBetween(checkIn: string, checkOut: string): number | undefined {
  if (!isValidIsoDate(checkIn) || !isValidIsoDate(checkOut)) {
    return undefined;
  }
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return undefined;
  }
  return Math.round((end - start) / MS_PER_DAY);
}

function parsePositiveRate(raw: string): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return {};
  }
  const numeric = parseDecimalInput(trimmed);
  if (numeric === null || numeric <= 0) {
    return { error: FX_RATE_ERROR };
  }
  return { value: numeric };
}

function formatRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) {
    return "";
  }
  return String(Number(rate.toPrecision(FX_RATE_PRECISION)));
}

function currencyChoices(trip: Trip, selected: string): string[] {
  const choices = [...COMMON_CURRENCIES];
  for (const code of [trip.currency, selected]) {
    if (!choices.includes(code)) {
      choices.push(code);
    }
  }
  return choices;
}

interface DraftCostResolution {
  mode: "same" | "fixed" | "dynamic" | "missing" | "invalid";
  rate: number | null;
  baseMinor: number | null;
  fixedRateText: string;
}

// Resolve the drawer's in-progress cost into trip.currency for live previews.
function resolveDraftCost(
  trip: Trip,
  costCurrency: string,
  nativeMinor: number | undefined,
  fxRateFixedRaw: string,
): DraftCostResolution {
  const rawFixedRate = fxRateFixedRaw.trim();
  const fixedRateText =
    rawFixedRate.includes(",") && !rawFixedRate.includes(".")
      ? rawFixedRate.replace(",", ".")
      : rawFixedRate;
  if (costCurrency === trip.currency) {
    return {
      mode: "same",
      rate: 1,
      baseMinor: nativeMinor ?? null,
      fixedRateText,
    };
  }
  const fixed = parsePositiveRate(fxRateFixedRaw);
  if (fixed.error !== undefined) {
    return { mode: "invalid", rate: null, baseMinor: null, fixedRateText };
  }
  let mode: "fixed" | "dynamic";
  let rate: number;
  if (fixed.value !== undefined) {
    mode = "fixed";
    rate = fixed.value;
  } else {
    const live = trip.fxRates?.[costCurrency];
    if (live === undefined) {
      return { mode: "missing", rate: null, baseMinor: null, fixedRateText };
    }
    mode = "dynamic";
    rate = live.rate;
  }
  if (nativeMinor === undefined) {
    return { mode, rate, baseMinor: null, fixedRateText };
  }
  try {
    return {
      mode,
      rate,
      baseMinor: convertMinor(nativeMinor, costCurrency, trip.currency, rate),
      fixedRateText,
    };
  } catch {
    return { mode: "invalid", rate: null, baseMinor: null, fixedRateText };
  }
}

function fxPreviewText(trip: Trip, costCurrency: string, resolved: DraftCostResolution): string {
  if (resolved.mode === "invalid") {
    return "Enter a valid fixed rate to convert this cost.";
  }
  if (resolved.mode === "missing" || resolved.rate === null) {
    return `No rate set for ${costCurrency} — add in Trip settings or lock one below`;
  }
  const rateLabel = resolved.mode === "fixed" ? resolved.fixedRateText : formatRate(resolved.rate);
  const detail = resolved.mode === "fixed" ? `fixed ${rateLabel}` : `live rate ${rateLabel}`;
  if (resolved.baseMinor !== null) {
    return `≈ ${formatCost(trip, resolved.baseMinor)} · ${detail}`;
  }
  return `1 ${costCurrency} = ${rateLabel} ${trip.currency} · ${detail}`;
}

function stayNightlyHint(trip: Trip, model: DrawerModel): string {
  const nights = nightsBetween(model.date, model.endDate);
  if (nights === undefined) {
    return "";
  }
  const nightLabel = nights === 1 ? "night" : "nights";
  const costCurrency = model.costCurrency === "" ? trip.currency : model.costCurrency;
  const parsedCost = parseCostMinor(model.cost, costCurrency);
  if (parsedCost.error !== undefined || parsedCost.value === undefined) {
    return `${nights} ${nightLabel}`;
  }
  const resolved = resolveDraftCost(trip, costCurrency, parsedCost.value, model.fxRateFixed);
  if (resolved.baseMinor === null) {
    return `${nights} ${nightLabel}`;
  }
  try {
    const nightlyMinor = Math.round(resolved.baseMinor / nights);
    return `${nights} ${nightLabel} · ${formatCost(trip, nightlyMinor)}/night`;
  } catch {
    return `${nights} ${nightLabel}`;
  }
}

function dropErrors(
  errors: Readonly<Record<string, string>>,
  keys: readonly string[],
): Record<string, string> {
  if (!keys.some((k) => Object.hasOwn(errors, k))) {
    return { ...errors };
  }
  const next = { ...errors };
  for (const k of keys) {
    delete next[k];
  }
  return next;
}

function formatCoords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(COORD_DECIMALS)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(COORD_DECIMALS)}°${lon >= 0 ? "E" : "W"}`;
}

// Builds the unsaved entry shape used to spot clashes with booked stays and legs.
function draftEntryFromModel(entry: Entry, model: DrawerModel): Partial<Entry> {
  const date = model.date.trim();
  const endDate = model.endDate.trim();
  const placeId =
    model.place.selection === NO_PLACE || model.place.selection === NEW_PLACE
      ? undefined
      : model.place.selection;
  return {
    id: entry.id,
    kind: model.kind,
    title: model.title.trim() || entry.title,
    isIdea: model.isIdea,
    dayId: model.dayId === INBOX ? undefined : model.dayId,
    placeId,
    date: isValidIsoDate(date) ? date : undefined,
    time: parseTimeText(model.time).value,
    endDate: isValidIsoDate(endDate) ? endDate : undefined,
    endTime: parseTimeText(model.endTime).value,
    durationMin: parseDuration(model.durationMin).value,
  };
}

function previewCost(trip: Trip, raw: string, currency: string): string {
  const parsed = parseCostMinor(raw, currency);
  if (parsed.error !== undefined || parsed.value === undefined) {
    return "";
  }
  try {
    return formatCost(trip, parsed.value);
  } catch {
    return "";
  }
}

interface ResolvedPlace {
  placeId?: Id;
  add?: Extract<Action, { op: "place.add" }>;
  edit?: Extract<Action, { op: "place.edit" }>;
  editFields?: {
    name: string;
    address?: string;
    lat?: number;
    lon?: number;
    hoursNote?: string;
    officialUrl?: string;
    verifiedAt?: string;
    closedDays?: number[];
  };
}

function resolvePlaceDraft(
  trip: Trip,
  slot: PlaceSlot,
  draft: PlaceDraft,
  errors: Record<string, string>,
): ResolvedPlace {
  if (draft.selection === NO_PLACE) {
    return {};
  }
  const label = slot === "place" ? "Place" : "Destination";
  const name = draft.name.trim();
  if (name === "") {
    errors[`${slot}.name`] = `${label} name is required.`;
  }
  const address = trimOpt(draft.address);
  if (address !== undefined && hasControlChar(address)) {
    errors[`${slot}.address`] = `${label} address has invalid characters.`;
  }
  const latRes = parseCoordinate(draft.lat, LAT_RANGE),
    lonRes = parseCoordinate(draft.lon, LON_RANGE);
  if (latRes.error !== undefined) {
    errors[`${slot}.lat`] = latRes.error;
  }
  if (lonRes.error !== undefined) {
    errors[`${slot}.lon`] = lonRes.error;
  }
  const hoursNote = trimOpt(draft.hoursNote);
  if (hoursNote !== undefined && hasControlChar(hoursNote)) {
    errors[`${slot}.hoursNote`] = "Hours note has invalid characters.";
  }
  const officialUrl = trimOpt(draft.officialUrl);
  if (officialUrl !== undefined && hasControlChar(officialUrl)) {
    errors[`${slot}.officialUrl`] = "Official URL has invalid characters.";
  }
  const verifiedAt = trimOpt(draft.verifiedAt);
  if (verifiedAt !== undefined && !isValidIsoDate(verifiedAt)) {
    errors[`${slot}.verifiedAt`] = "Use YYYY-MM-DD format.";
  }
  const closedDays = [...new Set(draft.closedDays)]
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)
    .sort((a, b) => a - b);
  const lat = latRes.value,
    lon = lonRes.value;
  if (draft.selection === NEW_PLACE) {
    const place: Place = {
      id: draft.newId,
      name,
      ...(address !== undefined ? { address } : {}),
      ...(lat !== undefined ? { lat } : {}),
      ...(lon !== undefined ? { lon } : {}),
      ...(hoursNote !== undefined ? { hoursNote } : {}),
      ...(officialUrl !== undefined ? { officialUrl } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
      ...(closedDays.length > 0 ? { closedDays } : {}),
    };
    return { placeId: place.id, add: { op: "place.add", place } };
  }
  const orig = trip.places.find((item) => item.id === draft.selection);
  if (orig === undefined) {
    errors[`${slot}.selection`] = "Selected place no longer exists.";
    return {};
  }
  // Emit only changed fields; empty string clears optional strings on edit.
  const fields: Partial<Omit<Place, "id">> = {};
  if (name !== orig.name) {
    fields.name = name;
  }
  if (address !== orig.address) {
    fields.address = address ?? "";
  }
  if (lat !== orig.lat) {
    fields.lat = lat;
  }
  if (lon !== orig.lon) {
    fields.lon = lon;
  }
  if (hoursNote !== orig.hoursNote) {
    fields.hoursNote = hoursNote ?? "";
  }
  if (officialUrl !== orig.officialUrl) {
    fields.officialUrl = officialUrl ?? "";
  }
  if (verifiedAt !== orig.verifiedAt) {
    fields.verifiedAt = verifiedAt ?? "";
  }
  if (!sameNumberSet(closedDays, orig.closedDays ?? [])) {
    fields.closedDays = closedDays;
  }
  if (Object.keys(fields).length === 0) {
    return { placeId: orig.id };
  }
  return {
    placeId: orig.id,
    edit: { op: "place.edit", id: orig.id, fields },
    editFields: { name, address, lat, lon, hoursNote, officialUrl, verifiedAt, closedDays },
  };
}

// Validate drawer state and emit minimal Action[] batches accepted by propose().
function buildActions(
  trip: Trip,
  entry: Entry,
  m: DrawerModel,
): { actions: Action[]; errors: Record<string, string> } {
  const existing = trip.entries.find((item) => item.id === entry.id);
  const errors: Record<string, string> = {};
  const title = m.title.trim();
  if (title === "") {
    errors.title = "Title is required.";
  }
  const dayId = m.dayId === INBOX ? undefined : m.dayId;
  if (dayId !== undefined && !trip.days.some((d) => d.id === dayId)) {
    errors.dayId = "That day is no longer available.";
  }
  const parentId = m.parentId === NO_PARENT ? undefined : m.parentId;
  if (parentId !== undefined) {
    const parent = trip.entries.find((item) => item.id === parentId);
    if (parent === undefined) {
      errors.parentId = "That parent entry is no longer available.";
    } else if ((parent.dayId ?? INBOX) !== m.dayId) {
      errors.parentId = "Parent must belong to the same day.";
    } else if (parentId === entry.id || isSelfOrDescendant(trip.entries, entry.id, parentId)) {
      errors.parentId = "Cannot nest an entry under itself or a descendant.";
    }
  }

  const isLeg = m.kind === "leg",
    hasSchedule = m.kind !== "note",
    hasSpan = isLeg || m.kind === "stay";
  const primary = resolvePlaceDraft(trip, "place", m.place, errors);
  const dest = isLeg ? resolvePlaceDraft(trip, "destination", m.destination, errors) : undefined;
  const check = (
    raw: string,
    key: string,
    valid: (v: string) => boolean,
    msg: string,
  ): string | undefined => {
    const v = trimOpt(raw);
    if (v !== undefined && !valid(v)) {
      errors[key] = msg;
      return undefined;
    }
    return v;
  };
  const date = hasSchedule
    ? check(m.date, "date", isValidIsoDate, "Use YYYY-MM-DD format.")
    : undefined;
  const time = hasSchedule ? parseTimeField(m.time, "time", errors) : undefined;
  const softTime = hasSchedule ? trimOpt(m.softTime) : undefined;
  const dur = hasSchedule ? parseDuration(m.durationMin) : {};
  if (dur.error !== undefined) {
    errors.durationMin = dur.error;
  }
  const zone = hasSchedule
    ? check(m.zone, "zone", isValidTimeZone, `Invalid IANA time zone. ${ZONE_HINT}`)
    : undefined;
  const endDate = hasSpan
    ? check(m.endDate, "endDate", isValidIsoDate, "Use YYYY-MM-DD format.")
    : undefined;
  const endTime = hasSpan ? parseTimeField(m.endTime, "endTime", errors) : undefined;
  const endZone = hasSpan
    ? check(m.endZone, "endZone", isValidTimeZone, `Invalid IANA time zone. ${ZONE_HINT}`)
    : undefined;
  const bookBy = hasSchedule
    ? check(m.bookBy, "bookBy", isValidIsoDate, "Use YYYY-MM-DD format.")
    : undefined;
  const cancelBy = hasSchedule
    ? check(m.cancelBy, "cancelBy", isValidIsoDate, "Use YYYY-MM-DD format.")
    : undefined;
  const mode: Mode | undefined = isLeg && m.mode !== NO_MODE ? m.mode : undefined;
  const number = isLeg
    ? check(m.number, "number", (v) => !hasControlChar(v), "Service number has invalid characters.")
    : undefined;
  const costCurrency = m.costCurrency === "" ? trip.currency : m.costCurrency;
  const parsedCost = parseCostMinor(m.cost, costCurrency);
  if (parsedCost.error !== undefined) {
    errors.cost = parsedCost.error;
  }
  const costIsForeign = costCurrency !== trip.currency;
  const targetCostCurrency = costIsForeign ? costCurrency : undefined;
  let targetFxRateFixed: number | undefined;
  if (costIsForeign) {
    const fixed = parsePositiveRate(m.fxRateFixed);
    if (fixed.error !== undefined) {
      errors.fxRateFixed = fixed.error;
    } else {
      targetFxRateFixed = fixed.value;
    }
  }
  const parsedActualCost = parseMoneyMinor(m.actualCost, costCurrency);
  if (parsedActualCost.error !== undefined) {
    errors.actualCost = parsedActualCost.error;
  }
  const activeSplitMode: SplitMode | undefined =
    m.splitMode === "exact" || m.splitMode === "percent" || m.splitMode === "equal"
      ? m.splitMode
      : undefined;
  const checkedSplits = m.splitEntries.filter((row) => row.checked);
  const allTravelersChecked =
    m.splitEntries.length > 0 && checkedSplits.length === m.splitEntries.length;
  let targetSplitAmong: ExpenseSplit[] | undefined;
  if (checkedSplits.length > 0) {
    if (activeSplitMode === "exact") {
      const built: ExpenseSplit[] = [];
      for (const row of checkedSplits) {
        const parsedShare = parseMoneyMinor(row.value, costCurrency);
        if (parsedShare.error !== undefined) {
          errors.actualCost = parsedShare.error;
        }
        built.push({
          travelerId: row.travelerId,
          ...(parsedShare.value !== undefined ? { amountMinor: parsedShare.value } : {}),
        });
      }
      targetSplitAmong = built;
    } else if (activeSplitMode === "percent") {
      targetSplitAmong = checkedSplits.map((row) => {
        const pct = parseDecimalInput(row.value);
        return {
          travelerId: row.travelerId,
          ...(pct !== null && pct >= 0 && pct <= 100 ? { percent: pct } : {}),
        };
      });
    } else if (!allTravelersChecked || (existing?.splitAmong?.length ?? 0) > 0) {
      targetSplitAmong = checkedSplits.map((row) => ({ travelerId: row.travelerId }));
    }
  }
  const targetPaidBy = m.paidBy.trim() !== "" ? m.paidBy.trim() : undefined;
  const shouldStoreSplitMode =
    targetSplitAmong !== undefined ||
    targetPaidBy !== undefined ||
    activeSplitMode === "exact" ||
    activeSplitMode === "percent" ||
    existing?.splitMode !== undefined;
  const targetSplitMode = shouldStoreSplitMode ? activeSplitMode : undefined;
  const source = check(
    m.source,
    "source",
    (v) => !hasControlChar(v),
    "Source has invalid characters.",
  );
  const note = m.note.trim() === "" ? undefined : m.note;
  if (note !== undefined && hasNoteControlChar(note)) {
    errors.note = "Notes cannot contain control characters.";
  }

  // Deduplicate edits when both route slots target the same saved place.
  const placeActions: Action[] = [];
  const edited = new Map<
    Id,
    {
      name: string;
      address?: string;
      lat?: number;
      lon?: number;
      hoursNote?: string;
      officialUrl?: string;
      verifiedAt?: string;
      closedDays?: number[];
    }
  >();
  for (const { slot, res } of [
    { slot: "place" as const, res: primary },
    ...(dest ? [{ slot: "destination" as const, res: dest }] : []),
  ]) {
    if (res.add !== undefined) {
      placeActions.push(res.add);
    }
    if (res.edit !== undefined && res.editFields !== undefined) {
      const prior = edited.get(res.edit.id);
      if (prior === undefined) {
        edited.set(res.edit.id, res.editFields);
        placeActions.push(res.edit);
      } else if (
        prior.name !== res.editFields.name ||
        prior.address !== res.editFields.address ||
        prior.lat !== res.editFields.lat ||
        prior.lon !== res.editFields.lon
      ) {
        errors[`${slot}.selection`] = "Origin and destination edit the same place differently.";
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    return { actions: [], errors };
  }

  const strValues: Record<StrEntryKey, string | undefined> = {
    placeId: primary.placeId,
    toPlaceId: dest?.placeId,
    mode,
    number,
    date,
    time,
    softTime,
    zone,
    endDate,
    endTime,
    endZone,
    bookBy,
    cancelBy,
    source,
    note,
  };
  if (existing === undefined) {
    const next: Entry = { id: entry.id, kind: m.kind, title };
    for (const [k, v] of Object.entries(strValues) as Array<[StrEntryKey, string | undefined]>) {
      if (v !== undefined) {
        (next as unknown as Record<string, unknown>)[k] = v;
      }
    }
    if (dayId !== undefined) {
      next.dayId = dayId;
    }
    if (parentId !== undefined) {
      next.parentId = parentId;
    }
    if (dur.value !== undefined) {
      next.durationMin = dur.value;
    }
    if (parsedCost.value !== undefined) {
      next.costMinor = parsedCost.value;
    }
    if (targetCostCurrency !== undefined) {
      next.costCurrency = targetCostCurrency;
    }
    if (targetFxRateFixed !== undefined) {
      next.fxRateFixed = targetFxRateFixed;
    }
    if (parsedActualCost.value !== undefined) {
      next.actualCostMinor = parsedActualCost.value;
    }
    if (targetPaidBy !== undefined) {
      next.paidBy = targetPaidBy;
    }
    if (targetSplitMode !== undefined) {
      next.splitMode = targetSplitMode;
    }
    if (targetSplitAmong !== undefined) {
      next.splitAmong = targetSplitAmong;
    }
    if (m.booked) {
      next.booked = true;
    }
    if (m.done) {
      next.done = true;
    }
    if (m.isIdea) {
      next.isIdea = true;
    }
    return {
      actions: [...placeActions, { op: "entry.add", entry: next }],
      errors,
    };
  }

  // Minimal entry.edit diff: empty string clears optional strings; undefined clears numbers/booleans.
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {};
  let changed = false;
  if (m.kind !== existing.kind) {
    fields.kind = m.kind;
    changed = true;
  }
  if (title !== existing.title) {
    fields.title = title;
    changed = true;
  }
  for (const [k, v] of Object.entries(strValues) as Array<[StrEntryKey, string | undefined]>) {
    if (v !== existing[k]) {
      (fields as Record<string, unknown>)[k] = v ?? "";
      changed = true;
    }
  }
  if (dur.value !== existing.durationMin) {
    fields.durationMin = dur.value;
    changed = true;
  }
  if (parsedCost.value !== existing.costMinor) {
    fields.costMinor = parsedCost.value;
    changed = true;
  }
  const existingForeignCurrency =
    existing.costCurrency !== undefined && existing.costCurrency !== trip.currency
      ? existing.costCurrency
      : undefined;
  if (targetCostCurrency !== existingForeignCurrency) {
    fields.costCurrency = targetCostCurrency ?? "";
    changed = true;
  }
  if (targetFxRateFixed !== existing.fxRateFixed) {
    (fields as Record<string, unknown>).fxRateFixed = targetFxRateFixed ?? null;
    changed = true;
  }
  const spendDiff = diffEntrySpendFields(existing, {
    actualCostMinor: parsedActualCost.value,
    paidBy: targetPaidBy,
    splitMode: targetSplitMode,
    splitAmong: targetSplitAmong,
  });
  if (spendDiff.changed) {
    Object.assign(fields, spendDiff.fields);
    changed = true;
  }
  if (m.booked !== (existing.booked === true)) {
    fields.booked = m.booked ? true : undefined;
    changed = true;
  }
  if (m.done !== (existing.done === true)) {
    fields.done = m.done ? true : undefined;
    changed = true;
  }
  if (m.isIdea !== (existing.isIdea === true)) {
    fields.isIdea = m.isIdea ? true : undefined;
    changed = true;
  }
  const actions: Action[] = [...placeActions];
  if (changed) {
    actions.push({ op: "entry.edit", id: entry.id, fields });
  }
  if (dayId !== existing.dayId || parentId !== existing.parentId) {
    actions.push({ op: "entry.move", id: entry.id, dayId, parentId });
  }
  return { actions, errors };
}

const updateSlot = (
  m: DrawerModel,
  slot: PlaceSlot,
  fn: (d: PlaceDraft) => PlaceDraft,
): DrawerModel =>
  slot === "place" ? { ...m, place: fn(m.place) } : { ...m, destination: fn(m.destination) };

function updatePlaceField(
  m: DrawerModel,
  slot: PlaceSlot,
  field: PlaceField,
  value: string,
): DrawerModel {
  const other: PlaceSlot = slot === "place" ? "destination" : "place";
  const cur = m[slot];
  const next = updateSlot(m, slot, (d) => ({ ...d, [field]: value }));
  if (
    cur.selection !== NO_PLACE &&
    cur.selection !== NEW_PLACE &&
    m[other].selection === cur.selection
  ) {
    return updateSlot(next, other, (d) => ({ ...d, [field]: value }));
  }
  return next;
}

function updatePlaceClosedDay(m: DrawerModel, slot: PlaceSlot, day: number): DrawerModel {
  if (!Number.isInteger(day) || day < 0 || day > 6) {
    return m;
  }
  const other: PlaceSlot = slot === "place" ? "destination" : "place";
  const cur = m[slot];
  const exists = cur.closedDays.includes(day);
  const nextDays = exists
    ? cur.closedDays.filter((item) => item !== day)
    : [...cur.closedDays, day].sort((a, b) => a - b);
  const next = updateSlot(m, slot, (d) => ({ ...d, closedDays: nextDays }));
  if (
    cur.selection !== NO_PLACE &&
    cur.selection !== NEW_PLACE &&
    m[other].selection === cur.selection
  ) {
    return updateSlot(next, other, (d) => ({ ...d, closedDays: nextDays }));
  }
  return next;
}

function selectSavedPlace(
  trip: Trip,
  m: DrawerModel,
  slot: PlaceSlot,
  placeId: string,
): DrawerModel {
  const cur = m[slot];
  if (placeId === NO_PLACE) {
    return updateSlot(m, slot, () => emptyPlaceDraft(cur.newId));
  }
  const found = trip.places.find((p) => p.id === placeId);
  if (found === undefined) {
    return m;
  }
  const other = m[slot === "place" ? "destination" : "place"];
  return updateSlot(m, slot, () =>
    other.selection === placeId
      ? {
          ...draftFromPlace(found, cur.newId),
          name: other.name,
          address: other.address,
          lat: other.lat,
          lon: other.lon,
          hoursNote: other.hoursNote,
          officialUrl: other.officialUrl,
          verifiedAt: other.verifiedAt,
          closedDays: [...other.closedDays],
        }
      : draftFromPlace(found, cur.newId),
  );
}

export const DetailsDrawer = Html.component({
  name: "DetailsDrawer",
  props: Schema.Struct({
    trip: TripData,
    entry: EntryData,
    busy: Schema.Boolean,
    error: Schema.String,
    attachments: Schema.optional(Schema.Array(VaultAttachmentMetaSchema)),
    vaultBusy: Schema.optional(Schema.Boolean),
    vaultError: Schema.optional(Schema.String),
  }),
  model: DrawerModelSchema,
  message: DrawerMessage,
  events: DetailsDrawerEvents,
}).make({
  init: ($) => {
    captureFocusBeforeOpen();
    const model = $.set(initialModel($.props.trip, $.props.entry));
    return isCoarsePointer() ? model : model.run(HtmlCommand.focus(TitleInputRef, silent));
  },
  onPropsChange: (props, prev) =>
    props.entry.id !== prev.entry.id || props.trip.id !== prev.trip.id
      ? DrawerMessage.ResetFromProps()
      : undefined,
  subscriptions: () => [
    HtmlSubscription.keySequences([
      {
        key: "Escape",
        message: DrawerMessage.ClickedClose(),
        whileTyping: true,
      },
    ]),
  ],
  update: {
    UpdatedField: ($, { key, value }) => {
      if (key === "date" && $.model.kind === "stay" && $.model.endDate.trim() === "") {
        const nextDay = nextDayIso(value);
        if (nextDay !== undefined) {
          return $.evolve({
            date: value,
            endDate: nextDay,
            errors: dropErrors($.model.errors, ["date", "endDate"]),
          });
        }
      }
      return $.evolve({ [key]: value, errors: dropErrors($.model.errors, [key]) });
    },
    RevealedProperty: ($, { key }) => {
      if ($.model.revealed.includes(key)) {
        return $.model;
      }
      return $.set({ ...$.model, revealed: [...$.model.revealed, key] }).run(
        focusPropertyCommand(key),
      );
    },
    UpdatedCostCurrency: ($, { currency }) => {
      if (currency === $.model.costCurrency) {
        return $.model;
      }
      return $.evolve({
        costCurrency: currency,
        fxRateFixed: "",
        errors: dropErrors($.model.errors, ["costCurrency", "cost", "fxRateFixed"]),
      });
    },
    UpdatedFxRateFixed: ($, { value }) =>
      $.evolve({
        fxRateFixed: value,
        errors: dropErrors($.model.errors, ["fxRateFixed"]),
      }),
    UpdatedActualCost: ($, { value }) =>
      $.evolve({
        actualCost: value,
        errors: dropErrors($.model.errors, ["actualCost"]),
      }),
    UpdatedPaidBy: ($, { value }) => $.evolve({ paidBy: value }),
    UpdatedSplitMode: ($, { mode }) => $.evolve({ splitMode: mode }),
    ToggledSplitTraveler: ($, { travelerId, checked }) =>
      $.evolve({
        splitEntries: $.model.splitEntries.map((row) =>
          row.travelerId === travelerId ? { ...row, checked } : row,
        ),
      }),
    UpdatedSplitValue: ($, { travelerId, value }) =>
      $.evolve({
        splitEntries: $.model.splitEntries.map((row) =>
          row.travelerId === travelerId ? { ...row, value } : row,
        ),
      }),
    ClickedLockLiveRate: ($) => {
      const live = $.props.trip.fxRates?.[$.model.costCurrency];
      if (live === undefined) {
        return $.model;
      }
      return $.evolve({
        fxRateFixed: formatRate(live.rate),
        errors: dropErrors($.model.errors, ["fxRateFixed"]),
      });
    },
    ClickedUseLiveRate: ($) =>
      $.evolve({
        fxRateFixed: "",
        errors: dropErrors($.model.errors, ["fxRateFixed"]),
      }),
    NormalizedTime: ($, { key }) => {
      const raw = $.model[key].trim();
      if (raw === "") {
        return $.evolve({
          [key]: "",
          errors: dropErrors($.model.errors, [key]),
        });
      }
      const parsed = parseTimeText(raw);
      if (parsed.error !== undefined) {
        return $.set({
          ...$.model,
          errors: { ...$.model.errors, [key]: parsed.error },
        });
      }
      const value = parsed.value ?? "";
      return $.set({
        ...$.model,
        ...(key === "time" ? { time: value } : { endTime: value }),
        errors: dropErrors($.model.errors, [key]),
      });
    },
    UpdatedKind: ($, { kind }) => $.evolve({ kind, revealed: [], errors: {} }),
    UpdatedDay: ($, { dayId }) => {
      const parentId = $.model.parentId;
      const parent =
        parentId === NO_PARENT ? undefined : $.props.trip.entries.find((e) => e.id === parentId);
      const clears =
        parentId !== NO_PARENT && (parent === undefined || (parent.dayId ?? INBOX) !== dayId);
      return $.evolve({
        dayId,
        parentId: clears ? NO_PARENT : parentId,
        parentNotice: clears ? "Parent cleared: nested entries stay in the same day." : "",
        errors: dropErrors($.model.errors, ["dayId", "parentId"]),
      });
    },
    UpdatedParent: ($, { parentId }) =>
      $.evolve({
        parentId,
        parentNotice: "",
        errors: dropErrors($.model.errors, ["parentId"]),
      }),
    UpdatedMode: ($, { mode }) => $.evolve({ mode, errors: dropErrors($.model.errors, ["mode"]) }),
    UpdatedIsIdea: ($, { isIdea }) => $.evolve({ isIdea }),
    UpdatedBooked: ($, { booked }) => $.evolve({ booked }),
    UpdatedDone: ($, { done }) => $.evolve({ done }),
    UpdatedPlaceQuery: ($, { slot, query }) =>
      $.set(
        updateSlot($.model, slot, (d) => ({
          ...d,
          query,
          remote: RemoteStateSchema.Idle(),
        })),
      ),
    RequestedPhoton: ($, { slot }) => {
      const query = $.model[slot].query.trim();
      if (query === "" || $.props.busy) {
        return $.model;
      }
      return $.set(
        updateSlot($.model, slot, (d) => ({
          ...d,
          remote: RemoteStateSchema.Loading({ query }),
        })),
      ).run(SearchPhoton.make({ slot, query }));
    },
    SucceededPhoton: ($, { slot, query, results }) =>
      $.model[slot].query.trim() !== query
        ? $.model
        : $.set(
            updateSlot($.model, slot, (d) => ({
              ...d,
              remote: RemoteStateSchema.Loaded({ query, results }),
            })),
          ),
    FailedPhoton: ($, { slot, query, message }) =>
      $.model[slot].query.trim() !== query
        ? $.model
        : $.set(
            updateSlot($.model, slot, (d) => ({
              ...d,
              remote: RemoteStateSchema.Failed({ query, message }),
            })),
          ),
    PickedPlaceResult: ($, { slot, result }) => {
      if (result.origin === "local") {
        const placeId = result.id.startsWith(LOCAL_PREFIX)
          ? result.id.slice(LOCAL_PREFIX.length)
          : result.id;
        return $.set({
          ...selectSavedPlace($.props.trip, $.model, slot, placeId),
          errors: dropErrors($.model.errors, placeErrKeys(slot)),
        });
      }
      return $.set({
        ...updateSlot($.model, slot, (d) => ({
          ...d,
          selection: NEW_PLACE,
          name: result.name,
          address: result.address,
          lat: String(result.lat),
          lon: String(result.lon),
          query: "",
          manualOpen: false,
          editing: false,
          remote: RemoteStateSchema.Idle(),
        })),
        errors: dropErrors($.model.errors, placeErrKeys(slot)),
      });
    },
    AppliedMapUrl: ($, { slot, name, lat, lon }) =>
      $.set({
        ...updateSlot($.model, slot, (d) => ({
          ...d,
          selection: NEW_PLACE,
          name,
          address: "",
          lat: String(lat),
          lon: String(lon),
          query: "",
          manualOpen: true,
          editing: false,
          remote: RemoteStateSchema.Idle(),
        })),
        errors: dropErrors($.model.errors, placeErrKeys(slot)),
      }),
    SelectedPlaceId: ($, { slot, placeId }) =>
      $.set({
        ...selectSavedPlace($.props.trip, $.model, slot, placeId),
        errors: dropErrors($.model.errors, placeErrKeys(slot)),
      }),
    UpdatedPlaceField: ($, { slot, field, value }) =>
      $.set({
        ...updatePlaceField($.model, slot, field, value),
        errors: dropErrors($.model.errors, [`${slot}.${field}`]),
      }),
    ToggledPlaceClosedDay: ($, { slot, day }) => $.set(updatePlaceClosedDay($.model, slot, day)),
    MarkedPlaceVerifiedToday: ($, { slot }) =>
      $.set({
        ...updatePlaceField($.model, slot, "verifiedAt", localTodayIso()),
        errors: dropErrors($.model.errors, [`${slot}.verifiedAt`]),
      }),
    ToggledManualPlace: ($, { slot }) =>
      $.set(
        updateSlot($.model, slot, (d) => ({
          ...d,
          manualOpen: !d.manualOpen,
          selection: !d.manualOpen && d.selection === NO_PLACE ? NEW_PLACE : d.selection,
        })),
      ),
    StartedEditingPlace: ($, { slot }) =>
      $.set(
        updateSlot($.model, slot, (d) => ({
          ...d,
          editing: true,
        })),
      ).run(HtmlCommand.focus(PropertyInputRef.at(slot), silent)),
    StoppedEditingPlace: ($, { slot }) =>
      $.set(
        updateSlot($.model, slot, (d) => ({
          ...d,
          editing: false,
          query: "",
          remote: RemoteStateSchema.Idle(),
        })),
      ),
    ClearedPlace: ($, { slot }) =>
      $.set({
        ...updateSlot($.model, slot, (d) => emptyPlaceDraft(d.newId)),
        errors: dropErrors($.model.errors, placeErrKeys(slot)),
      }),
    ClickedClose: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      restoreFocusAfterClose();
      return $.emit(DetailsDrawerEvents.Close());
    },
    ClickedDelete: ($) => ($.props.busy ? $.model : $.evolve({ confirmingDelete: true })),
    CancelledDelete: ($) => $.evolve({ confirmingDelete: false }),
    ClickedShowQr: ($) =>
      $.emit(
        DetailsDrawerEvents.OpenTicket({
          refText: $.model.number.trim(),
          sourceUrl: $.model.source.trim(),
        }),
      ),
    ClickedAttachFile: ($) => $.emit(DetailsDrawerEvents.AttachVaultFile()),
    ClickedOpenAttachment: ($, { id }) => $.emit(DetailsDrawerEvents.OpenVaultAttachment({ id })),
    ClickedRemoveAttachment: ($, { id }) =>
      $.emit(DetailsDrawerEvents.RemoveVaultAttachment({ id })),
    ConfirmedDelete: ($) => {
      if ($.props.busy || !$.props.trip.entries.some((e) => e.id === $.props.entry.id)) {
        return $.model;
      }
      restoreFocusAfterClose();
      return $.emit(
        DetailsDrawerEvents.Save({
          actions: [{ op: "entry.delete", id: $.props.entry.id }],
        }),
      );
    },
    SubmittedForm: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      const normalized = normalizeTimeFields($.model);
      const { actions, errors } = buildActions($.props.trip, $.props.entry, normalized);
      if (Object.keys(errors).length > 0) {
        const hasErr = (slot: PlaceSlot) =>
          Object.keys(errors).some((k) => k.startsWith(`${slot}.`) && k !== `${slot}.selection`);
        return $.set({
          ...normalized,
          errors,
          place: hasErr("place") ? { ...normalized.place, manualOpen: true } : normalized.place,
          destination: hasErr("destination")
            ? { ...normalized.destination, manualOpen: true }
            : normalized.destination,
        });
      }
      if (actions.length === 0) {
        restoreFocusAfterClose();
        return $.set(normalized).emit(DetailsDrawerEvents.Close());
      }
      restoreFocusAfterClose();
      return $.set(normalized).emit(DetailsDrawerEvents.Save({ actions }));
    },
    ResetFromProps: ($) => {
      const model = $.set(initialModel($.props.trip, $.props.entry));
      return isCoarsePointer() ? model : model.run(HtmlCommand.focus(TitleInputRef, silent));
    },
  },
  view: (h, model) => {
    const { trip, entry, busy, error } = h.props;
    const isExisting = trip.entries.some((e) => e.id === entry.id);
    const kind = model.kind;
    const isLeg = kind === "leg",
      isStay = kind === "stay",
      hasSchedule = kind !== "note",
      hasSpan = isLeg || isStay;
    const relevantGroups = relevantPropertyGroups(kind);
    const isPropertyVisible = (key: PropertyKey): boolean => {
      if (!relevantGroups.includes(key)) {
        return false;
      }
      if (isCoreProperty(kind, key) || model.revealed.includes(key)) {
        return true;
      }
      return isPopulatedProperty(trip, model, key);
    };
    const showPlace = isPropertyVisible(PROPERTY_PLACE);
    const showDestination = isPropertyVisible(PROPERTY_DESTINATION);
    const showDate = isPropertyVisible(PROPERTY_DATE);
    const showTime = isPropertyVisible(PROPERTY_TIME);
    const showEndDate = isPropertyVisible(PROPERTY_END_DATE);
    const showEndTime = isPropertyVisible(PROPERTY_END_TIME);
    const showSoftTime = isPropertyVisible(PROPERTY_SOFT_TIME);
    const showDuration = isPropertyVisible(PROPERTY_DURATION);
    const showZone = isPropertyVisible(PROPERTY_ZONE);
    const showNumber = isPropertyVisible(PROPERTY_NUMBER);
    const showCost = isPropertyVisible(PROPERTY_COST);
    const showStatus = isPropertyVisible(PROPERTY_STATUS);
    const showSource = isPropertyVisible(PROPERTY_SOURCE);
    const showNote = isPropertyVisible(PROPERTY_NOTE);
    const showParent = isPropertyVisible(PROPERTY_PARENT);
    const addableProperties = relevantGroups.filter((key) => !isPropertyVisible(key));
    const legTiming = isLeg
      ? computeLegTiming({
          date: trimOpt(model.date),
          time: parseTimeText(model.time).value,
          zone: trimOpt(model.zone),
          endDate: trimOpt(model.endDate),
          endTime: parseTimeText(model.endTime).value,
          endZone: trimOpt(model.endZone),
        })
      : null;
    const parentOptions = eligibleParents(trip, entry.id, model.dayId);
    const days = trip.days.filter((d) => d.kind !== "bucket"),
      buckets = trip.days.filter((d) => d.kind === "bucket");
    const costCurrency = model.costCurrency === "" ? trip.currency : model.costCurrency;
    const costIsForeign = costCurrency !== trip.currency;
    const parsedDraftCost = parseCostMinor(model.cost, costCurrency);
    const nativeCost = parsedDraftCost.error === undefined ? parsedDraftCost.value : undefined;
    const resolvedDraftCost = resolveDraftCost(trip, costCurrency, nativeCost, model.fxRateFixed);
    const fxPreview = fxPreviewText(trip, costCurrency, resolvedDraftCost);
    const liveFxRate = trip.fxRates?.[costCurrency];
    const hasFixedRate = model.fxRateFixed.trim() !== "";
    const currencies = currencyChoices(trip, costCurrency);
    const costPreview = costIsForeign ? "" : previewCost(trip, model.cost, costCurrency);
    const nightlyHint = isStay ? stayNightlyHint(trip, model) : "";
    const staySearchLinks = isStay
      ? (() => {
          const baseCtx = deriveStaySearchContext(trip, model.dayId);
          return buildHotelSearchLinks({
            ...baseCtx,
            ...(trimOpt(model.date) !== undefined ? { checkIn: trimOpt(model.date) } : {}),
            ...(trimOpt(model.endDate) !== undefined ? { checkOut: trimOpt(model.endDate) } : {}),
          });
        })()
      : [];
    const legSearchLinks = isLeg
      ? (() => {
          const draftPlaceId =
            model.place.selection !== NO_PLACE && model.place.selection !== NEW_PLACE
              ? model.place.selection
              : entry.placeId;
          const draftToPlaceId =
            model.destination.selection !== NO_PLACE && model.destination.selection !== NEW_PLACE
              ? model.destination.selection
              : entry.toPlaceId;
          const draftEntry: Entry = {
            ...entry,
            title: model.title.trim() !== "" ? model.title : entry.title,
            ...(trimOpt(model.date) !== undefined ? { date: trimOpt(model.date) } : {}),
            ...(draftPlaceId !== undefined ? { placeId: draftPlaceId } : {}),
            ...(draftToPlaceId !== undefined ? { toPlaceId: draftToPlaceId } : {}),
          };
          const ctx = deriveFlightSearchContext(trip, model.dayId, draftEntry);
          return model.mode === "flight" || (ctx.from !== "" && ctx.to !== "")
            ? buildFlightSearchLinks(ctx)
            : [];
        })()
      : [];
    const parsedDuration = parseDuration(model.durationMin);
    const durationWarning =
      parsedDuration.value !== undefined && parsedDuration.value >= DURATION_SANITY_MIN
        ? DURATION_SANITY_WARNING
        : "";
    const zoneHint =
      model.zone.trim() !== "" && !isValidTimeZone(model.zone.trim()) ? ZONE_HINT : "";
    const endZoneHint =
      model.endZone.trim() !== "" && !isValidTimeZone(model.endZone.trim()) ? ZONE_HINT : "";
    const fid = (key: string) => h.id(key.replace(/[^a-zA-Z0-9_-]+/g, "-"));
    const inv = (key: string) => (model.errors[key] === undefined ? undefined : "true");
    const errEl = (key: string) =>
      model.errors[key] !== undefined &&
      h.p.class("wb-drawer__error").attr("role", "alert").children(model.errors[key]);
    const svgIcon = (d: string, extra = "") =>
      h.svg
        .class(`wb-drawer__icon${extra}`)
        .attrs({
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .children(h.path.attrs({ d }));

    const textInput = (
      key: TextField,
      label: string,
      opts: {
        type?: string;
        inputMode?: string;
        placeholder?: string;
        mono?: boolean;
        title?: boolean;
        hint?: string;
        warning?: string;
        calcHint?: string;
        autoFocus?: boolean;
        datalist?: string;
      } = {},
    ) => {
      const id = fid(key);
      const cls = [
        "wb-drawer__input",
        opts.title ? "wb-drawer__input--title" : "",
        opts.mono ? "wb-drawer__input--mono" : "",
      ]
        .filter(Boolean)
        .join(" ");
      const input = h.input
        .class(cls)
        .attrs({
          id,
          type: opts.type ?? "text",
          inputmode: opts.inputMode,
          placeholder: opts.placeholder,
          autocomplete: "off",
          "aria-invalid": inv(key),
          list: opts.datalist,
          autofocus: opts.autoFocus ? "" : undefined,
        })
        .value(model[key])
        .on("input", ({ value }) => DrawerMessage.UpdatedField({ key, value }));
      const fieldInput = isTimeField(key)
        ? input.on("blur", () => DrawerMessage.NormalizedTime({ key }))
        : input;
      const boundInput = opts.autoFocus
        ? fieldInput.ref(TitleInputRef)
        : fieldInput.ref(PropertyInputRef.at(key));
      return h.div
        .key(key)
        .class("wb-drawer__field")
        .children(
          h.label.class("wb-drawer__label").attr("for", id).children(label),
          boundInput,
          errEl(key),
          opts.warning !== undefined && opts.warning !== "" && model.errors[key] === undefined
            ? h.p
                .class("wb-drawer__hint wb-drawer__hint--warn")
                .attr("role", "status")
                .children(opts.warning)
            : null,
          opts.calcHint !== undefined && opts.calcHint !== ""
            ? h.p
                .class("wb-drawer__hint wb-drawer__hint--calc")
                .attr("role", "status")
                .children(opts.calcHint)
            : null,
          opts.hint && !model.errors[key] && h.p.class("wb-drawer__hint").children(opts.hint),
        );
    };

    const renderPlaceSlot = (slot: PlaceSlot, label: string) => {
      const d = model[slot],
        trimmed = d.query.trim();
      const local =
        trimmed === "" ? [] : searchLocalPlaces(trip.places, trimmed).map((p) => ({ ...p }));
      const remote =
        d.remote._tag === "Loaded" && d.remote.query === trimmed ? d.remote.results : [];
      const results = mergeSearchResults(local, remote);
      const urlHit = trimmed === "" ? null : parseMapUrl(trimmed);
      const loading = d.remote._tag === "Loading" && d.remote.query === trimmed;
      const remoteErr =
        d.remote._tag === "Failed" && d.remote.query === trimmed ? d.remote.message : "";
      const emptyRemote =
        d.remote._tag === "Loaded" && d.remote.query === trimmed && results.length === 0;
      const hasCoords =
        d.lat.trim() !== "" &&
        d.lon.trim() !== "" &&
        Number.isFinite(Number(d.lat)) &&
        Number.isFinite(Number(d.lon));
      const meta = [hasCoords ? formatCoords(Number(d.lat), Number(d.lon)) : "", d.address.trim()]
        .filter(Boolean)
        .join(" · ");
      const manualInput = (
        field: PlaceField,
        fieldLabel: string,
        placeholder: string,
        mono = false,
      ) =>
        h.div
          .key(field)
          .class("wb-drawer__field")
          .children(
            h.label
              .class("wb-drawer__label")
              .attr("for", fid(`${slot}-${field}`))
              .children(fieldLabel),
            h.input
              .class(mono ? "wb-drawer__input wb-drawer__input--mono" : "wb-drawer__input")
              .attrs({
                id: fid(`${slot}-${field}`),
                type: "text",
                inputmode: mono ? "decimal" : undefined,
                placeholder,
                "aria-invalid": inv(`${slot}.${field}`),
              })
              .value(d[field])
              .on("input", ({ value }) => DrawerMessage.UpdatedPlaceField({ slot, field, value })),
            errEl(`${slot}.${field}`),
          );

      const isLinked = d.selection !== NO_PLACE;
      const showPicker = !isLinked || d.editing;
      return h.div.class("wb-drawer__place-slot").children(
        h.div.class("wb-drawer__section-head").children(
          h.span.class("wb-drawer__label").children(label),
          h.button
            .attr("type", "button")
            .class("wb-drawer__text-btn")
            .on("click", DrawerMessage.ToggledManualPlace({ slot }))
            .children(d.manualOpen ? "Hide coordinates" : "Coordinates"),
        ),
        isLinked &&
          h.div
            .class("wb-drawer__linked-place")
            .children(
              h.div
                .class("wb-drawer__linked-info")
                .children(
                  h.p.class("wb-drawer__linked-name").children(d.name.trim() || "Untitled place"),
                  h.p.class("wb-drawer__linked-meta").children(meta || "No coordinates yet"),
                ),
              h.div
                .class("wb-drawer__linked-actions")
                .children(
                  d.editing
                    ? h.button
                        .attr("type", "button")
                        .class("wb-drawer__text-btn")
                        .on("click", DrawerMessage.StoppedEditingPlace({ slot }))
                        .children("Done")
                    : h.button
                        .attr("type", "button")
                        .class("wb-drawer__text-btn")
                        .on("click", DrawerMessage.StartedEditingPlace({ slot }))
                        .children("Change"),
                  h.button
                    .attr("type", "button")
                    .class("wb-drawer__text-btn")
                    .on("click", DrawerMessage.ClearedPlace({ slot }))
                    .children("Clear"),
                ),
            ),
        showPicker &&
          h.div.class("wb-drawer__geo-bar").children(
            h.div.class("wb-drawer__geo-input-wrap").children(
              h.input
                .class("wb-drawer__input wb-drawer__geo-input")
                .attrs({
                  id: fid(`${slot}-query`),
                  type: "search",
                  placeholder: "Search places or paste Maps URL…",
                  autocomplete: "off",
                  "aria-label": `Search ${label.toLowerCase()}`,
                })
                .value(d.query)
                .ref(PropertyInputRef.at(slot))
                .on("input", ({ value }) => DrawerMessage.UpdatedPlaceQuery({ slot, query: value }))
                .on("keydown", ({ key, ctrl, meta, composing }) =>
                  !composing && key === "Enter" && !ctrl && !meta
                    ? DrawerMessage.RequestedPhoton({ slot })
                    : undefined,
                ),
              h.button
                .attr("type", "button")
                .class("wb-drawer__geo-clear", d.query === "" && "wb-drawer__geo-clear--hidden")
                .attrs({
                  "aria-label": d.query === "" ? undefined : `Clear ${label.toLowerCase()} search`,
                  "aria-hidden": d.query === "" ? "true" : undefined,
                  title: d.query === "" ? undefined : "Clear search",
                  tabindex: d.query === "" ? "-1" : undefined,
                })
                .disabled(d.query === "")
                .on("click", DrawerMessage.UpdatedPlaceQuery({ slot, query: "" }))
                .children(svgIcon("M4 4l8 8M12 4l-8 8")),
            ),
            h.button
              .attr("type", "button")
              .class("wb-drawer__photon-btn")
              .disabled(busy || loading || trimmed === "")
              .on("click", DrawerMessage.RequestedPhoton({ slot }))
              .children(loading ? "Searching…" : "Search online"),
          ),
        showPicker &&
          urlHit !== null &&
          h.div.class("wb-drawer__url-hint").children(
            h.span.children(`Link found: ${formatCoords(urlHit.lat, urlHit.lon)}`),
            h.button
              .attr("type", "button")
              .class("wb-drawer__url-btn")
              .on(
                "click",
                DrawerMessage.AppliedMapUrl({
                  slot,
                  name: urlHit.label ?? (d.name.trim() || "Pinned place"),
                  lat: urlHit.lat,
                  lon: urlHit.lon,
                }),
              )
              .children("Use coords"),
          ),
        showPicker &&
          remoteErr !== "" &&
          h.p.class("wb-drawer__error").attr("role", "alert").children(remoteErr),
        showPicker &&
          emptyRemote &&
          h.p.class("wb-drawer__hint").children("No online matches for that query."),
        showPicker &&
          results.length > 0 &&
          h.ul
            .class("wb-drawer__results")
            .attrs({ role: "listbox", "aria-label": `${label} matches` })
            .children(
              results.map((result) =>
                h.li
                  .key(result.id)
                  .class("wb-drawer__result")
                  .children(
                    h.button
                      .attr("type", "button")
                      .class("wb-drawer__result-btn")
                      .on("click", DrawerMessage.PickedPlaceResult({ slot, result }))
                      .children(
                        h.span
                          .class("wb-drawer__result-text")
                          .children(
                            h.span.class("wb-drawer__result-name").children(result.name),
                            result.address !== "" &&
                              h.span.class("wb-drawer__result-addr").children(result.address),
                          ),
                        h.span
                          .class(
                            result.origin === "local"
                              ? "wb-drawer__result-tag wb-drawer__result-tag--local"
                              : "wb-drawer__result-tag",
                          )
                          .children(
                            result.origin === "local"
                              ? "Trip"
                              : result.id.startsWith("aws:")
                                ? "HERE"
                                : "Photon",
                          ),
                      ),
                  ),
              ),
            ),
        showPicker &&
          trip.places.length > 0 &&
          h.div.class("wb-drawer__place-foot").children(
            h.select
              .class("wb-drawer__select")
              .attrs({
                "aria-label": `Existing trip place for ${label.toLowerCase()}`,
              })
              .value(d.selection === NEW_PLACE ? NO_PLACE : d.selection)
              .on("change", ({ value }) => DrawerMessage.SelectedPlaceId({ slot, placeId: value }))
              .children(
                h.option.attr("value", NO_PLACE).children("Pick saved place…"),
                trip.places.map((p) => h.option.key(p.id).attr("value", p.id).children(p.name)),
              ),
          ),
        errEl(`${slot}.selection`),
        d.manualOpen &&
          h.div
            .class("wb-drawer__manual")
            .children(
              manualInput("name", "Place name", "e.g. Gare du Nord"),
              manualInput("address", "Address", "Optional street or neighborhood"),
              h.div
                .class("wb-drawer__row")
                .children(
                  manualInput("lat", "Latitude", "48.8566", true),
                  manualInput("lon", "Longitude", "2.3522", true),
                ),
            ),
        slot === "place" &&
          d.selection !== NO_PLACE &&
          (() => {
            const hasProvenance =
              d.hoursNote.trim() !== "" ||
              d.officialUrl.trim() !== "" ||
              d.verifiedAt.trim() !== "" ||
              d.closedDays.length > 0;
            const closedSummary =
              d.closedDays.length > 0
                ? `Closed ${d.closedDays.map((day) => WEEKDAY_SHORT_LABELS[day]).join(", ")}`
                : "";
            return h.details
              .class("wb-drawer__hours")
              .attr("open", hasProvenance ? "" : undefined)
              .children(
                h.summary
                  .class("wb-drawer__hours-summary")
                  .children(
                    h.span.children("Hours & verification"),
                    d.verifiedAt.trim() !== ""
                      ? h.span
                          .class("wb-drawer__verified-pill")
                          .children(`Verified ${d.verifiedAt.trim()}`)
                      : null,
                  ),
                h.div.class("wb-drawer__hours-body").children(
                  manualInput(
                    "hoursNote",
                    "Opening hours note",
                    "e.g. Tue–Sun 09:00–18:00; closed Mon",
                  ),
                  manualInput("officialUrl", "Official URL", "https://…"),
                  h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                    h.div.class("wb-drawer__field").children(
                      h.label
                        .class("wb-drawer__label")
                        .attr("for", fid(`${slot}-verifiedAt`))
                        .children("Verified on"),
                      h.input
                        .class("wb-drawer__input wb-drawer__input--mono")
                        .attrs({
                          id: fid(`${slot}-verifiedAt`),
                          type: "date",
                          "aria-invalid": inv(`${slot}.verifiedAt`),
                        })
                        .value(d.verifiedAt)
                        .on("input", ({ value }) =>
                          DrawerMessage.UpdatedPlaceField({ slot, field: "verifiedAt", value }),
                        ),
                      errEl(`${slot}.verifiedAt`),
                    ),
                    h.button
                      .attr("type", "button")
                      .class("wb-drawer__btn wb-drawer__verify-btn")
                      .on("click", DrawerMessage.MarkedPlaceVerifiedToday({ slot }))
                      .children("Mark verified today"),
                  ),
                  h.div.class("wb-drawer__field").children(
                    h.span
                      .class("wb-drawer__label")
                      .children(
                        closedSummary !== "" ? `Closed days · ${closedSummary}` : "Closed days",
                      ),
                    h.div
                      .class("wb-drawer__closed-days")
                      .attrs({ role: "group", "aria-label": "Closed weekdays" })
                      .children(
                        WEEKDAY_SHORT_LABELS.map((labelText, dayIdx) => {
                          const active = d.closedDays.includes(dayIdx);
                          return h.button
                            .key(`cd:${dayIdx}`)
                            .attr("type", "button")
                            .class("wb-drawer__day-pill", active && "is-active")
                            .attr("aria-pressed", active ? "true" : "false")
                            .on("click", DrawerMessage.ToggledPlaceClosedDay({ slot, day: dayIdx }))
                            .children(labelText);
                        }),
                      ),
                  ),
                ),
              );
          })(),
      );
    };

    const costField = h.div
      .key("cost")
      .class("wb-drawer__field")
      .children(
        h.label
          .class("wb-drawer__label")
          .attr("for", fid("cost"))
          .children(`Cost (${costCurrency})`),
        h.div.class("wb-drawer__money-row").children(
          h.input
            .class("wb-drawer__input wb-drawer__input--mono")
            .attrs({
              id: fid("cost"),
              type: "text",
              inputmode: "decimal",
              placeholder: "0.00",
              autocomplete: "off",
              "aria-invalid": inv("cost"),
            })
            .value(model.cost)
            .ref(PropertyInputRef.at(PROPERTY_COST))
            .on("input", ({ value }) => DrawerMessage.UpdatedField({ key: "cost", value })),
          h.select
            .class("wb-drawer__select wb-drawer__currency-select")
            .attrs({
              "aria-label": "Cost currency",
              title: "Cost currency",
            })
            .value(costCurrency)
            .on("change", ({ value }) => DrawerMessage.UpdatedCostCurrency({ currency: value }))
            .children(
              currencies.map((code) => h.option.key(code).attr("value", code).children(code)),
            ),
        ),
        errEl("cost"),
        costPreview !== "" && model.errors.cost === undefined
          ? h.p.class("wb-drawer__hint").children(`Shows as ${costPreview}`)
          : null,
        nightlyHint !== ""
          ? h.p
              .class("wb-drawer__hint wb-drawer__hint--calc")
              .attr("role", "status")
              .children(nightlyHint)
          : null,
      );

    const fxRow = costIsForeign
      ? h.div
          .key("fx")
          .class(
            "wb-drawer__fx-row",
            resolvedDraftCost.mode === "missing" && "wb-drawer__fx-row--missing",
          )
          .children(
            h.p.class("wb-drawer__fx-preview").attr("role", "status").children(fxPreview),
            h.div.class("wb-drawer__fx-controls").children(
              h.div.class("wb-drawer__field wb-drawer__fx-field").children(
                h.label
                  .class("wb-drawer__label")
                  .attr("for", fid("fxRateFixed"))
                  .children(`Fixed rate (1 ${costCurrency} = ? ${trip.currency})`),
                h.input
                  .class("wb-drawer__input wb-drawer__input--mono")
                  .attrs({
                    id: fid("fxRateFixed"),
                    type: "text",
                    inputmode: "decimal",
                    placeholder:
                      liveFxRate !== undefined ? `Live ${formatRate(liveFxRate.rate)}` : "Optional",
                    autocomplete: "off",
                    "aria-invalid": inv("fxRateFixed"),
                  })
                  .value(model.fxRateFixed)
                  .on("input", ({ value }) => DrawerMessage.UpdatedFxRateFixed({ value })),
                errEl("fxRateFixed"),
              ),
              hasFixedRate
                ? h.button
                    .attr("type", "button")
                    .class("wb-drawer__fx-toggle")
                    .on("click", DrawerMessage.ClickedUseLiveRate())
                    .children("Use live")
                : h.button
                    .attr("type", "button")
                    .class("wb-drawer__fx-toggle")
                    .disabled(liveFxRate === undefined)
                    .attr(
                      "title",
                      liveFxRate === undefined
                        ? `No live rate for ${costCurrency}`
                        : `Lock 1 ${costCurrency} = ${formatRate(liveFxRate.rate)} ${trip.currency}`,
                    )
                    .on("click", DrawerMessage.ClickedLockLiveRate())
                    .children("Lock live rate"),
            ),
          )
      : null;

    const renderMonoIcon = (primitives: readonly IconPrimitive[], size = "14") =>
      h.svg
        .attrs({
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .class("wb-kind-icon")
        .children(
          ...primitives.map((item) => {
            if (item.tag === "circle") {
              return h.circle.attrs(item.attrs);
            }
            if (item.tag === "rect") {
              return h.rect.attrs(item.attrs);
            }
            return h.path.attrs(item.attrs);
          }),
        );

    const modeField = h.div
      .key(PROPERTY_MODE)
      .class("wb-drawer__field")
      .children(
        h.span.class("wb-drawer__label").children("Mode"),
        h.div
          .class("wb-drawer__kinds", "wb-drawer__modes")
          .attrs({ role: "radiogroup", "aria-label": "Transport mode" })
          .children(
            MODES.map((m, idx) =>
              h.label
                .key(m.value)
                .class("wb-drawer__kind", "wb-drawer__mode-pill")
                .attr("data-mode", m.value)
                .children(
                  idx === 0
                    ? h.input
                        .attrs({
                          type: "radio",
                          name: fid("mode"),
                          value: m.value,
                        })
                        .ref(PropertyInputRef.at(PROPERTY_MODE))
                        .checked(model.mode === m.value)
                        .on("change", ({ checked }) =>
                          checked ? DrawerMessage.UpdatedMode({ mode: m.value }) : undefined,
                        )
                    : h.input
                        .attrs({
                          type: "radio",
                          name: fid("mode"),
                          value: m.value,
                        })
                        .checked(model.mode === m.value)
                        .on("change", ({ checked }) =>
                          checked ? DrawerMessage.UpdatedMode({ mode: m.value }) : undefined,
                        ),
                  h.span
                    .class("wb-drawer__kind-emoji")
                    .attr("aria-hidden", "true")
                    .children(renderMonoIcon(modeIconPrimitives(m.value), "14")),
                  h.span.children(m.label),
                ),
            ),
          ),
      );

    const softTimeField = h.div
      .key(PROPERTY_SOFT_TIME)
      .class("wb-drawer__field")
      .children(
        h.label.class("wb-drawer__label").attr("for", fid("softTime")).children("Window"),
        h.select
          .class("wb-drawer__select")
          .attr("id", fid("softTime"))
          .value(model.softTime)
          .on("change", ({ value }) => DrawerMessage.UpdatedField({ key: "softTime", value }))
          .ref(PropertySelectRef.at(PROPERTY_SOFT_TIME))
          .children(
            h.option.attr("value", NO_SOFT_TIME).children("Anytime"),
            SOFT_TIMES.map((s) => h.option.key(s.value).attr("value", s.value).children(s.label)),
          ),
      );

    const statusField = h.div
      .key(PROPERTY_STATUS)
      .class("wb-drawer__field")
      .children(
        h.span.class("wb-drawer__label").children("Status"),
        h.div.class("wb-drawer__toggles").children(
          h.label.class("wb-drawer__toggle wb-drawer__toggle--done").children(
            h.input
              .attr("type", "radio")
              .attr("name", fid("isIdea"))
              .checked(!model.isIdea)
              .on("change", ({ checked }) =>
                checked ? DrawerMessage.UpdatedIsIdea({ isIdea: false }) : undefined,
              ),
            h.span.class("wb-drawer__toggle-dot").attr("aria-hidden", "true"),
            h.span.children(PLANNED_STATUS_LABEL),
          ),
          h.label.class("wb-drawer__toggle wb-drawer__toggle--done").children(
            h.input
              .attr("type", "radio")
              .attr("name", fid("isIdea"))
              .checked(model.isIdea)
              .on("change", ({ checked }) =>
                checked ? DrawerMessage.UpdatedIsIdea({ isIdea: true }) : undefined,
              ),
            h.span.class("wb-drawer__toggle-dot").attr("aria-hidden", "true"),
            h.span.children(IDEA_STATUS_LABEL),
          ),
          h.label.class("wb-drawer__toggle wb-drawer__toggle--booked").children(
            h.input
              .attr("type", "checkbox")
              .checked(model.booked)
              .on("change", ({ checked }) => DrawerMessage.UpdatedBooked({ booked: checked }))
              .ref(PropertyInputRef.at(PROPERTY_STATUS)),
            h.span.class("wb-drawer__toggle-dot").attr("aria-hidden", "true"),
            h.span.children("Booked"),
          ),
          h.label.class("wb-drawer__toggle wb-drawer__toggle--done").children(
            h.input
              .attr("type", "checkbox")
              .checked(model.done)
              .on("change", ({ checked }) => DrawerMessage.UpdatedDone({ done: checked })),
            h.span.class("wb-drawer__toggle-dot").attr("aria-hidden", "true"),
            h.span.children("Visited"),
          ),
        ),
      );

    const noteField = h.div
      .key(PROPERTY_NOTE)
      .class("wb-drawer__field")
      .children(
        h.label.class("wb-drawer__label").attr("for", fid("note")).children("Notes"),
        h.textarea
          .class("wb-drawer__textarea")
          .attrs({
            id: fid("note"),
            rows: "3",
            placeholder: "Opening hours, tips, or what to order…",
            "aria-invalid": inv("note"),
          })
          .value(model.note)
          .ref(PropertyTextareaRef.at(PROPERTY_NOTE))
          .on("input", ({ value }) => DrawerMessage.UpdatedField({ key: "note", value })),
        errEl("note"),
      );

    const timingSummary =
      isLeg && legTiming !== null
        ? legTiming.invalidOrder
          ? h.p
              .class("wb-drawer__timing wb-drawer__timing--warn")
              .attr("role", "status")
              .children(TIMING_INVALID_MESSAGE)
          : h.p
              .class("wb-drawer__timing")
              .attr("role", "status")
              .children(
                `Elapsed: ${legTiming.formatted}${legTiming.dayShiftLabel !== "" ? ` · ${legTiming.dayShiftLabel}` : ""} · ${legTiming.departureZoneLabel} → ${legTiming.arrivalZoneLabel}`,
              )
        : null;

    const addPropertyBar =
      addableProperties.length > 0 &&
      h.div
        .key("add-property")
        .class("wb-drawer__add")
        .attrs({ role: "group", "aria-label": "Add property" })
        .children(
          h.span.class("wb-drawer__add-label").children("Add property"),
          h.div.class("wb-drawer__add-chips").children(
            addableProperties.map((key) =>
              h.button
                .key(key)
                .attr("type", "button")
                .class("wb-drawer__add-chip")
                .on("click", DrawerMessage.RevealedProperty({ key }))
                .children(`+ ${propertyChipLabel(kind, key)}`),
            ),
          ),
        );

    const timezoneDatalist = h.datalist
      .key("tz-list")
      .attrs({ id: TIMEZONE_DATALIST_ID })
      .children(COMMON_TIMEZONES.map((zone) => h.option.key(zone).attr("value", zone)));

    const dayField = h.div.class("wb-drawer__field").children(
      h.label.class("wb-drawer__label").attr("for", fid("dayId")).children("Placement"),
      h.select
        .class("wb-drawer__select")
        .attr("id", fid("dayId"))
        .value(model.dayId)
        .on("change", ({ value }) => DrawerMessage.UpdatedDay({ dayId: value }))
        .children(
          h.option.attr("value", INBOX).children("Inbox (unscheduled)"),
          days.map((d) =>
            h.option
              .key(d.id)
              .attr("value", d.id)
              .children(`${d.title}${d.date ? ` · ${d.date}` : ""}`),
          ),
          buckets.map((b) =>
            h.option.key(b.id).attr("value", b.id).children(`Bucket · ${b.title}`),
          ),
        ),
      errEl("dayId"),
    );

    const parentField = h.div
      .key(PROPERTY_PARENT)
      .class("wb-drawer__field")
      .children(
        h.label.class("wb-drawer__label").attr("for", fid("parentId")).children("Sub-item of"),
        h.select
          .class("wb-drawer__select")
          .attr("id", fid("parentId"))
          .value(model.parentId)
          .on("change", ({ value }) => DrawerMessage.UpdatedParent({ parentId: value }))
          .ref(PropertySelectRef.at(PROPERTY_PARENT))
          .children(
            h.option.attr("value", NO_PARENT).children("Top level"),
            parentOptions.map((c) =>
              h.option
                .key(c.id)
                .attr("value", c.id)
                .children(c.title || "Untitled"),
            ),
          ),
        errEl("parentId"),
        model.parentNotice !== "" && h.p.class("wb-drawer__hint").children(model.parentNotice),
      );

    const draftClashes = checkDraftClashes(trip, draftEntryFromModel(entry, model));
    const draftClashBanner =
      draftClashes.length > 0 &&
      h.div
        .class("wb-drawer__clash")
        .attrs({ role: "status", "aria-live": "polite" })
        .children(
          h.p
            .class("wb-drawer__clash-title")
            .children(
              draftClashes.length === 1
                ? "Heads up — overlaps an existing booking"
                : `Heads up — overlaps ${draftClashes.length} existing bookings`,
            ),
          h.ul
            .class("wb-drawer__clash-list")
            .children(draftClashes.map((gap) => h.li.key(gap.id).children(gap.message))),
          h.p
            .class("wb-drawer__clash-note")
            .children("You can still save — adjust dates or times if this matters."),
        );

    return h.aside
      .class("wb-drawer")
      .attrs({
        role: "complementary",
        "aria-label": isExisting ? "Entry details" : "New entry details",
      })
      .children(
        h.form
          .class("wb-drawer__form")
          .attr("novalidate", "")
          .attr("aria-busy", busy ? "true" : undefined)
          .attr("aria-keyshortcuts", "Escape Control+Enter Meta+Enter")
          .on("submit", DrawerMessage.SubmittedForm())
          .on("keydown", ({ key, ctrl, meta, composing }) =>
            !busy && !composing && key === "Enter" && (ctrl || meta)
              ? DrawerMessage.SubmittedForm()
              : undefined,
          )
          .children(
            h.div.class("wb-drawer__grabber").attr("aria-hidden", "true"),
            h.header
              .class("wb-drawer__head")
              .children(
                h.div
                  .class("wb-drawer__heading")
                  .children(
                    h.h2
                      .class("wb-drawer__title")
                      .children(isExisting ? "Edit entry" : "New entry"),
                    h.p.class("wb-drawer__subtitle").children(`${trip.title} · ${model.kind}`),
                  ),
                h.button
                  .attr("type", "button")
                  .class("wb-drawer__icon-btn")
                  .disabled(busy)
                  .attrs({ "aria-label": "Close drawer", title: "Close (Esc)" })
                  .on("click", DrawerMessage.ClickedClose())
                  .children(svgIcon("M4 4l8 8M12 4l-8 8")),
              ),
            error !== "" && h.p.class("wb-drawer__alert").attr("role", "alert").children(error),
            Object.keys(model.errors).length > 0 &&
              h.p
                .class("wb-drawer__alert wb-drawer__alert--warn")
                .attr("role", "status")
                .children("Fix the highlighted fields before saving."),
            draftClashBanner,
            h.div.class("wb-drawer__body").children(
              h.fieldset
                .class("wb-drawer__fields")
                .disabled(busy)
                .children(
                  h.div
                    .key("basics")
                    .class("wb-drawer__section wb-drawer__section--first")
                    .children(
                      textInput("title", "Title", {
                        placeholder: "What are you planning?",
                        title: true,
                        autoFocus: true,
                      }),
                      h.div
                        .class("wb-drawer__kinds")
                        .attrs({
                          role: "radiogroup",
                          "aria-label": "Entry kind",
                        })
                        .children(
                          KINDS.map((item) =>
                            h.label
                              .key(item.value)
                              .class("wb-drawer__kind")
                              .attr("data-kind", item.value)
                              .children(
                                h.input
                                  .attrs({
                                    type: "radio",
                                    name: fid("kind"),
                                    value: item.value,
                                  })
                                  .checked(model.kind === item.value)
                                  .on("change", ({ checked }) =>
                                    checked
                                      ? DrawerMessage.UpdatedKind({
                                          kind: item.value,
                                        })
                                      : undefined,
                                  ),
                                h.span
                                  .class("wb-drawer__kind-emoji")
                                  .attr("aria-hidden", "true")
                                  .children(renderMonoIcon(kindIconPrimitives(item.value), "14")),
                                h.span.children(item.label),
                              ),
                          ),
                        ),
                      showParent
                        ? h.div.class("wb-drawer__row").children(dayField, parentField)
                        : dayField,
                    ),
                  (showPlace || showDestination) &&
                    h.div
                      .key("places")
                      .class("wb-drawer__section")
                      .children(
                        h.p
                          .class("wb-drawer__section-label")
                          .children(isLeg ? "Route & places" : "Place"),
                        showPlace && renderPlaceSlot("place", isLeg ? "Origin" : "Linked place"),
                        showDestination && renderPlaceSlot("destination", "Destination"),
                      ),
                  isLeg &&
                    h.div
                      .key("transport")
                      .class("wb-drawer__section")
                      .children(
                        h.p.class("wb-drawer__section-label").children("Transport"),
                        modeField,
                        showNumber
                          ? textInput("number", "Service / Flight #", {
                              placeholder: "e.g. JL 123",
                              mono: true,
                            })
                          : null,
                        legSearchLinks.length > 0
                          ? h.div.class("wb-drawer__search-row").children(
                              h.span.class("wb-drawer__search-label").children("Search flights:"),
                              legSearchLinks.map((link) =>
                                h.a
                                  .key(`drawer-leg-search:${link.id}`)
                                  .class("wb-drawer__search-link")
                                  .attr("href", link.url)
                                  .attr("target", "_blank")
                                  .attr("rel", "noopener noreferrer")
                                  .attr("title", link.hint)
                                  .children(link.label, " ↗"),
                              ),
                            )
                          : null,
                      ),
                  hasSchedule &&
                    (showDate ||
                      showTime ||
                      showEndDate ||
                      showEndTime ||
                      showSoftTime ||
                      showDuration ||
                      showZone) &&
                    h.div
                      .key("schedule")
                      .class("wb-drawer__section")
                      .children(
                        h.p
                          .class("wb-drawer__section-label")
                          .children(
                            isStay ? "Check-in & stay" : isLeg ? "Departure & arrival" : "Schedule",
                          ),
                        (showDate || showTime || showSoftTime) &&
                          h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                            showDate &&
                              textInput("date", isStay ? "Check-in" : isLeg ? "Depart" : "Date", {
                                type: "date",
                                mono: true,
                              }),
                            showTime &&
                              textInput("time", "Time", {
                                placeholder: "e.g. 14:00",
                                mono: true,
                              }),
                            showSoftTime && softTimeField,
                          ),
                        (showEndDate || showEndTime) &&
                          h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                            showEndDate &&
                              textInput("endDate", isStay ? "Check-out" : "Arrive", {
                                type: "date",
                                mono: true,
                              }),
                            showEndTime &&
                              textInput("endTime", "End time", {
                                placeholder: "e.g. 14:00",
                                mono: true,
                              }),
                          ),
                        timingSummary,
                        isStay && staySearchLinks.length > 0
                          ? h.div.class("wb-drawer__search-row").children(
                              h.span.class("wb-drawer__search-label").children("Search stays:"),
                              staySearchLinks.map((link) =>
                                h.a
                                  .key(`drawer-stay-search:${link.id}`)
                                  .class("wb-drawer__search-link")
                                  .attr("href", link.url)
                                  .attr("target", "_blank")
                                  .attr("rel", "noopener noreferrer")
                                  .attr("title", link.hint)
                                  .children(link.label, " ↗"),
                              ),
                            )
                          : null,
                        (showZone || showDuration) &&
                          h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                            showZone &&
                              textInput("zone", "Time zone", {
                                placeholder: "Europe/Paris",
                                mono: true,
                                hint: zoneHint || "IANA zone (e.g. Asia/Tokyo)",
                                datalist: TIMEZONE_DATALIST_ID,
                              }),
                            showZone &&
                              hasSpan &&
                              textInput("endZone", "End zone", {
                                placeholder: "Europe/London",
                                mono: true,
                                hint: endZoneHint || undefined,
                                datalist: TIMEZONE_DATALIST_ID,
                              }),
                            showDuration &&
                              textInput("durationMin", "Duration (min)", {
                                inputMode: "numeric",
                                placeholder: "e.g. 90",
                                mono: true,
                                warning: durationWarning,
                              }),
                          ),
                        h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                          textInput("bookBy", "Book by", {
                            type: "date",
                            mono: true,
                          }),
                          textInput("cancelBy", "Cancel by", {
                            type: "date",
                            mono: true,
                          }),
                        ),
                      ),
                  showCost &&
                    h.div
                      .key("cost-section")
                      .class("wb-drawer__section")
                      .children(costField, fxRow),
                  (() => {
                    const travelers = trip.travelers ?? [];
                    const hasSpendState =
                      entry.actualCostMinor !== undefined ||
                      entry.paidBy !== undefined ||
                      (entry.splitAmong?.length ?? 0) > 0;
                    const splitMode =
                      model.splitMode === "exact" || model.splitMode === "percent"
                        ? model.splitMode
                        : "equal";
                    return h.details
                      .key(`spend-split:${entry.id}`)
                      .class("wb-bc-drawer-spend")
                      .attr("open", hasSpendState ? "" : undefined)
                      .children(
                        h.summary.children(
                          h.span.children("Spend & Split"),
                          h.span
                            .class("wb-bc-pill")
                            .children(
                              hasSpendState
                                ? "Active"
                                : travelers.length > 0
                                  ? `${travelers.length} travelers`
                                  : "Optional",
                            ),
                        ),
                        h.div.class("wb-bc-drawer-spend-body").children(
                          h.div.class("wb-drawer__row wb-drawer__row--auto").children(
                            h.div.class("wb-drawer__field").children(
                              h.label
                                .class("wb-drawer__label")
                                .attr("for", fid("actualCost"))
                                .children(`Actual spend (${costCurrency})`),
                              h.input
                                .class("wb-drawer__input wb-drawer__input--mono")
                                .attrs({
                                  id: fid("actualCost"),
                                  type: "text",
                                  inputmode: "decimal",
                                  placeholder: "e.g. 42.50",
                                })
                                .value(model.actualCost)
                                .on("input", ({ value }) =>
                                  DrawerMessage.UpdatedActualCost({ value }),
                                ),
                              errEl("actualCost"),
                            ),
                            h.div.class("wb-drawer__field").children(
                              h.label
                                .class("wb-drawer__label")
                                .attr("for", fid("paidBy"))
                                .children("Paid by"),
                              h.select
                                .class("wb-drawer__select")
                                .attr("id", fid("paidBy"))
                                .value(model.paidBy)
                                .on("change", ({ value }) => DrawerMessage.UpdatedPaidBy({ value }))
                                .children(
                                  h.option.attr("value", "").children("Unassigned"),
                                  travelers.map((t) =>
                                    h.option
                                      .key(`dpb:${t.id}`)
                                      .attr("value", t.id)
                                      .children(t.name),
                                  ),
                                ),
                            ),
                          ),
                          travelers.length > 0 &&
                            h.div.class("wb-drawer__field").children(
                              h.label
                                .class("wb-drawer__label")
                                .attr("for", fid("splitMode"))
                                .children("Split mode"),
                              h.select
                                .class("wb-drawer__select")
                                .attr("id", fid("splitMode"))
                                .value(splitMode)
                                .on("change", ({ value }) =>
                                  DrawerMessage.UpdatedSplitMode({ mode: value }),
                                )
                                .children(
                                  h.option.attr("value", "equal").children("Equal"),
                                  h.option.attr("value", "exact").children("Exact"),
                                  h.option.attr("value", "percent").children("Percent"),
                                ),
                            ),
                          travelers.length > 0 &&
                            h.div.class("wb-bc-split-list").children(
                              travelers.map((t) => {
                                const rowState = model.splitEntries.find(
                                  (item) => item.travelerId === t.id,
                                ) ?? { travelerId: t.id, checked: true, value: "" };
                                return h.div
                                  .key(`dsplit:${t.id}`)
                                  .class("wb-bc-split-item")
                                  .children(
                                    h.label.class("wb-bc-check").children(
                                      h.input
                                        .attr("type", "checkbox")
                                        .checked(rowState.checked)
                                        .on("change", ({ checked }) =>
                                          DrawerMessage.ToggledSplitTraveler({
                                            travelerId: t.id,
                                            checked,
                                          }),
                                        ),
                                      h.span.children(t.name),
                                    ),
                                    splitMode !== "equal" && rowState.checked
                                      ? h.input
                                          .attr("type", "text")
                                          .attr("inputmode", "decimal")
                                          .attr(
                                            "placeholder",
                                            splitMode === "percent" ? "%" : costCurrency,
                                          )
                                          .attr(
                                            "aria-label",
                                            `${t.name} ${splitMode === "percent" ? "percent" : "amount"}`,
                                          )
                                          .class("wb-bc-input wb-bc-input--mono")
                                          .value(rowState.value)
                                          .on("input", ({ value }) =>
                                            DrawerMessage.UpdatedSplitValue({
                                              travelerId: t.id,
                                              value,
                                            }),
                                          )
                                      : null,
                                  );
                              }),
                            ),
                        ),
                      );
                  })(),
                  showStatus &&
                    h.div.key("status-section").class("wb-drawer__section").children(statusField),
                  (showSource || showNote) &&
                    h.div
                      .key("ref-notes")
                      .class("wb-drawer__section")
                      .children(
                        showSource &&
                          textInput("source", "Confirmation / ref or source link", {
                            placeholder: "Confirmation code, link, or friend tip",
                          }),
                        showNote && noteField,
                      ),
                  (() => {
                    const attachments = h.props.attachments ?? [];
                    const vaultBusy = h.props.vaultBusy === true;
                    const vaultError = h.props.vaultError ?? "";
                    const hasQrValue = model.number.trim() !== "" || model.source.trim() !== "";
                    const atLimit = attachments.length >= MAX_VAULT_FILES_PER_ENTRY;
                    return h.div
                      .key("offline-vault")
                      .class("wb-drawer__section wb-drawer-vault")
                      .children(
                        h.div
                          .class("wb-drawer-vault__head")
                          .children(
                            h.p.class("wb-drawer__section-label").children("Offline tickets & QR"),
                            h.span
                              .class("wb-drawer-vault__caption")
                              .children("Stored offline · synced on shared trips"),
                          ),
                        h.div.class("wb-drawer-vault__actions").children(
                          hasQrValue &&
                            h.button
                              .attr("type", "button")
                              .class("wb-drawer__btn")
                              .on("click", DrawerMessage.ClickedShowQr())
                              .children("Show QR"),
                          isExisting &&
                            h.button
                              .attr("type", "button")
                              .class("wb-drawer__btn")
                              .disabled(vaultBusy || atLimit)
                              .on("click", DrawerMessage.ClickedAttachFile())
                              .children(
                                vaultBusy
                                  ? "Attaching…"
                                  : atLimit
                                    ? `Limit reached (${MAX_VAULT_FILES_PER_ENTRY})`
                                    : "Attach PDF or image",
                              ),
                        ),
                        !isExisting &&
                          h.p
                            .class("wb-drawer-vault__caption")
                            .children("Save this stop first to attach offline PDFs or images."),
                        vaultError !== "" &&
                          h.p
                            .class("wb-drawer-vault__error")
                            .attr("role", "alert")
                            .children(vaultError),
                        attachments.length > 0 &&
                          h.ul.class("wb-drawer-vault__list").children(
                            attachments.map((att) =>
                              h.li
                                .key(`dv:${att.id}`)
                                .class("wb-drawer-vault__item")
                                .children(
                                  h.div
                                    .class("wb-drawer-vault__meta")
                                    .children(
                                      h.span.class("wb-drawer-vault__name").children(att.name),
                                      h.span
                                        .class("wb-drawer-vault__size")
                                        .children(
                                          `${formatVaultBytes(att.sizeBytes)}${att.addedBy ? ` · ${att.addedBy}` : ""}`,
                                        ),
                                    ),
                                  h.div.class("wb-drawer-vault__item-actions").children(
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-drawer__btn")
                                      .disabled(vaultBusy)
                                      .on(
                                        "click",
                                        DrawerMessage.ClickedOpenAttachment({ id: att.id }),
                                      )
                                      .children("Open"),
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-drawer__text-btn wb-drawer__text-btn--danger")
                                      .disabled(vaultBusy)
                                      .on(
                                        "click",
                                        DrawerMessage.ClickedRemoveAttachment({ id: att.id }),
                                      )
                                      .children("Remove"),
                                  ),
                                ),
                            ),
                          ),
                      );
                  })(),
                  addPropertyBar,
                  timezoneDatalist,
                ),
            ),
            h.footer.class("wb-drawer__foot").children(
              model.confirmingDelete
                ? h.div
                    .class("wb-drawer__confirm")
                    .attr("role", "group")
                    .attrs({ "aria-label": "Confirm delete" })
                    .children(
                      h.p.class("wb-drawer__confirm-text").children("Delete this entry?"),
                      h.div.class("wb-drawer__confirm-actions").children(
                        h.button
                          .attr("type", "button")
                          .class("wb-drawer__btn")
                          .disabled(busy)
                          .on("click", DrawerMessage.CancelledDelete())
                          .children("Keep"),
                        h.button
                          .attr("type", "button")
                          .class("wb-drawer__btn wb-drawer__btn--danger")
                          .disabled(busy)
                          .on("click", DrawerMessage.ConfirmedDelete())
                          .children(busy ? "Deleting…" : "Delete"),
                      ),
                    )
                : [
                    isExisting &&
                      h.button
                        .attr("type", "button")
                        .class("wb-drawer__text-btn wb-drawer__text-btn--danger")
                        .disabled(busy)
                        .on("click", DrawerMessage.ClickedDelete())
                        .children("Delete"),
                    h.span.class("wb-drawer__spacer"),
                    h.button
                      .attr("type", "button")
                      .class("wb-drawer__btn")
                      .disabled(busy)
                      .on("click", DrawerMessage.ClickedClose())
                      .children("Cancel"),
                    h.button
                      .attr("type", "submit")
                      .class("wb-drawer__btn wb-drawer__btn--primary")
                      .disabled(busy)
                      .attr("title", "Save (Ctrl/Cmd + Enter)")
                      .children(busy ? "Saving…" : "Save"),
                  ],
            ),
          ),
      );
  },
});
