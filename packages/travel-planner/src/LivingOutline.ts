import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { reconcilePlaceIdFromText, tokenizeMentions } from "./mentions.ts";
import {
  buildLiveHighlightRuns,
  buildLivingLineDisplay,
  initialEditableLineText,
  reconcileLivingLineEdit,
} from "./livingLine.ts";
import {
  activeOptionOf,
  costInput,
  dayDate,
  daySummary,
  formatCost,
  isActiveEntry,
  parseCostMinor,
  resolveEntryCost,
  tripBudget,
  warnings,
} from "./model.ts";
import { formatMoney } from "./fx.ts";
import {
  mergeSearchResults,
  photonAttributionUrl,
  searchLocalPlaces,
  searchPhoton,
} from "./photon.ts";
import type { FoundPlace } from "./photon.ts";
import {
  detectAtQuery,
  normalizeSoftTime,
  parseMapUrl,
  recognizeSuggestions,
} from "./recognize.ts";
import type { AtQuery, ParsedMapUrl, Suggestion } from "./recognize.ts";
import { parseInlineCost, parseSmartInput } from "./smartTime.ts";
import type { SmartParseResult, SmartToken } from "./smartTime.ts";
import { timelineGaps, checkDraftClashes } from "./gaps.ts";
import { computeDayLabels, isTransitDay } from "./dayLabels.ts";
import type { DayDisplayLabel } from "./dayLabels.ts";
import { computeLegTiming } from "./timezones.ts";
import type { FlightDurationInfo } from "./timezones.ts";
import { detectSlashQuery, filterCommands } from "./commands.ts";
import type {
  Action,
  Day,
  Entry,
  Id,
  Kind,
  Mode,
  Place,
  Trip,
} from "./types.ts";
import { Actions, EntryData, TripData } from "./ui.ts";
import "./outline.css";

// Named constants for zone keys, keyboard grammar, and display formatting.
const INBOX_ZONE = "inbox";
const OPTION_ZONE_PREFIX = "option:";
const AFTER_ZONE_PREFIX = "after:";
const DAY_IDEAS_ZONE_PREFIX = "day-ideas:";
const CAPTURE_SOURCE_PREFIX = "capture:";
const ENTRY_SOURCE_PREFIX = "entry:";
const NO_DAY_VALUE = "";
const BUCKET_KIND = "bucket";
const GROUP_KIND = "group";
const NOTE_KIND = "note";
const VISIT_KIND = "visit";
const DEFAULT_DAY_TITLE = "Untitled day";
const DEFAULT_BUCKET_TITLE = "Ideas";
const DEFAULT_GROUP_TITLE = "Compare options";
const DEFAULT_OPTION_TITLE = "Option";
const DAY_IDEAS_LABEL = "Day ideas";
const DAY_IDEAS_CAPTURE_PLACEHOLDER = "Add idea to this day…";
const LEG_TIMING_INVALID_LABEL = "Check arrival time";
const LEG_TIMING_SEPARATOR = " · ";
const FACT_SEPARATOR = " · ";
const INLINE_TIME_LOADED_PREFIX = "Loaded ";
const INLINE_TIME_LOADED_SUFFIX = " — click to adjust";
const INLINE_MENTION_LOADED_PREFIX = "Place loaded: ";
const INLINE_DATE_RANGE_SEPARATOR = "–";
const INLINE_CHIP_SEPARATOR = " · ";
const NO_SLASH_INDEX = -1;
const SLASH_MENU_LABEL = "Commands";
const SLASH_EMPTY_LABEL = "No commands match";
const PHOTON_FAILURE_FALLBACK = "Photon search failed.";
const MAX_ID_ATTEMPTS = 100;
const MINUTES_PER_HOUR = 60;
const COORD_DECIMALS = 4;
const MOVE_UP = -1;
const MOVE_DOWN = 1;
const SOFT_TIME_OPTIONS = [
  "",
  "morning",
  "afternoon",
  "evening",
  "night",
] as const;

// Drag-and-drop vocabulary shared by map-to-outline reveal and HTML5 drag targets.
const DRAG_TYPE = "application/x-waybook-entry";
const DROP_EFFECT_MOVE = "move";
const EFFECT_ALLOWED_MOVE = "move";
const DROP_ZONE_ROW = "row";
const DROP_ZONE_DAY = "day";
const DROP_ZONE_DAY_IDEAS = "dayIdeas";
const DROP_ZONE_LOOSE = "loose";
const DROP_ZONE_GROUP = "group";
const DROP_POSITION_BEFORE = "before";
const DROP_POSITION_AFTER = "after";
const DROP_POSITION_ON = "on";
const LOOSE_DROP_TARGET_ID = "loose";
const SCROLL_BEHAVIOR_SMOOTH = "smooth";
const SCROLL_BLOCK_CENTER = "center";

const DROP_ZONES = [
  DROP_ZONE_ROW,
  DROP_ZONE_DAY,
  DROP_ZONE_DAY_IDEAS,
  DROP_ZONE_LOOSE,
  DROP_ZONE_GROUP,
] as const;
const DROP_POSITIONS = [
  DROP_POSITION_BEFORE,
  DROP_POSITION_AFTER,
  DROP_POSITION_ON,
] as const;

type DropZone = (typeof DROP_ZONES)[number];
type DropPosition = (typeof DROP_POSITIONS)[number];
type IdeaMode = "idea" | "scheduled" | "unchanged";

// Calm emoji vocabulary replaces color-coded dots and kind-tinted borders.
const KIND_EMOJI: Record<Kind, string> = {
  visit: "📍",
  meal: "🍽️",
  stay: "🏨",
  leg: "🧭",
  note: "📝",
  group: "🔀",
};
const MODE_EMOJI: Record<Mode, string> = {
  walk: "🚶",
  cycle: "🚲",
  drive: "🚗",
  train: "🚆",
  flight: "✈️",
  ferry: "⛴️",
  bus: "🚌",
  other: "🧭",
};
const BUCKET_EMOJI = "💡";
const INBOX_EMOJI = "📥";
const DATE_EMOJI = "📅";
const WARNING_EMOJI = "⚠️";
const LOCK_EMOJI = "🔒";

const KEY_ENTER = "Enter";
const KEY_ESCAPE = "Escape";
const KEY_TAB = "Tab";
const KEY_ARROW_UP = "ArrowUp";
const KEY_ARROW_DOWN = "ArrowDown";
const KEY_BACKSPACE = "Backspace";

// Row action rail and inline action strip vocabulary.
const MORE_ACTIONS_LABEL = "More actions";
const MORE_ACTIONS_GLYPH = "⋯";
const ACTIONS_ID_PREFIX = "wb-actions-";
const ACTION_MOVE_TO_LABEL = "Move to…";
const ACTION_EDIT_DETAILS_LABEL = "Edit details…";
const ACTION_SCHEDULE_LABEL = "Schedule";
const ACTION_MAKE_IDEA_LABEL = "Make idea";
const ACTION_MARK_BOOKED_LABEL = "Mark booked";
const ACTION_UNMARK_BOOKED_LABEL = "Unmark booked";
const ACTION_DELETE_LABEL = "Delete";
const ACTION_CANCEL_LABEL = "Cancel";
const MISSING_FX_RATE_PREFIX = "Missing ";
const MISSING_FX_RATE_SUFFIX = " rate";
const AT_QUERY_CLAUSE_BREAK_PATTERN =
  /(?:\s+(?:at|for|on|by|tomorrow|today|tonight|next)\b|\s+[~≈]|\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\b)/i;
const GAP_FILTER_ALL = "all";
const GAP_FILTER_GAPS = "gaps";
const GAP_FILTER_UNBOOKED = "unbooked";
type GapFilterValue =
  | typeof GAP_FILTER_ALL
  | typeof GAP_FILTER_GAPS
  | typeof GAP_FILTER_UNBOOKED;
const DEFAULT_STAY_TITLE = "Stay";
const DEFAULT_LEG_TITLE = "Leg";

// Timeline gap kinds, labels, hints, and one-tap resolutions.
const GAP_KIND_MISSING_STAY = "missing-stay";
const GAP_KIND_MISSING_LEG = "missing-leg";
const GAP_KIND_UNBOOKED_STAY = "unbooked-stay";
const GAP_KIND_UNBOOKED_LEG = "unbooked-leg";
const GAP_KIND_TIME_OVERLAP = "time-overlap";
const GAP_KIND_BOOKED_CLASH = "booked-clash";
const GAP_KIND_EMPTY_DAY = "empty-day";
const GAP_ACTION_ADD_STAY = "add-stay";
const GAP_ACTION_ADD_LEG = "add-leg";
const GAP_ACTION_MARK_BOOKED = "mark-booked";
const GAP_ACTION_NONE = "";
type GapQuickAction =
  | typeof GAP_ACTION_ADD_STAY
  | typeof GAP_ACTION_ADD_LEG
  | typeof GAP_ACTION_MARK_BOOKED;
const GAP_ACTION_LABELS: Record<GapQuickAction, string> = {
  [GAP_ACTION_ADD_STAY]: "Add stay",
  [GAP_ACTION_ADD_LEG]: "Add leg",
  [GAP_ACTION_MARK_BOOKED]: "Mark booked",
};
const GAP_KIND_LABELS: Record<string, string> = {
  [GAP_KIND_MISSING_STAY]: "No accommodation planned",
  [GAP_KIND_MISSING_LEG]: "No transport planned",
  [GAP_KIND_UNBOOKED_STAY]: "Stay not booked yet",
  [GAP_KIND_UNBOOKED_LEG]: "Transport not booked yet",
  [GAP_KIND_TIME_OVERLAP]: "Overlapping schedule",
  [GAP_KIND_BOOKED_CLASH]: "Clashes with booked item",
};
const GAP_KIND_HINTS: Record<string, string> = {
  [GAP_KIND_MISSING_STAY]: "Add where you will sleep this night.",
  [GAP_KIND_MISSING_LEG]: "Add how you will get between stops.",
  [GAP_KIND_UNBOOKED_STAY]: "Mark the stay booked once confirmed.",
  [GAP_KIND_UNBOOKED_LEG]: "Mark the transport booked once confirmed.",
  [GAP_KIND_TIME_OVERLAP]: "Two timed stops overlap — adjust one when ready.",
  [GAP_KIND_BOOKED_CLASH]: "An idea overlaps something already booked.",
};
const GAP_KIND_ACTIONS: Record<string, GapQuickAction | ""> = {
  [GAP_KIND_MISSING_STAY]: GAP_ACTION_ADD_STAY,
  [GAP_KIND_MISSING_LEG]: GAP_ACTION_ADD_LEG,
  [GAP_KIND_UNBOOKED_STAY]: GAP_ACTION_MARK_BOOKED,
  [GAP_KIND_UNBOOKED_LEG]: GAP_ACTION_MARK_BOOKED,
  [GAP_KIND_TIME_OVERLAP]: GAP_ACTION_NONE,
  [GAP_KIND_BOOKED_CLASH]: GAP_ACTION_NONE,
};
const DISPLAYED_GAP_KINDS: ReadonlySet<string> = new Set([
  GAP_KIND_MISSING_STAY,
  GAP_KIND_MISSING_LEG,
  GAP_KIND_UNBOOKED_STAY,
  GAP_KIND_UNBOOKED_LEG,
  GAP_KIND_TIME_OVERLAP,
  GAP_KIND_BOOKED_CLASH,
]);
const REAL_GAP_KINDS: ReadonlySet<string> = new Set([
  GAP_KIND_MISSING_STAY,
  GAP_KIND_MISSING_LEG,
  GAP_KIND_TIME_OVERLAP,
  GAP_KIND_BOOKED_CLASH,
  GAP_KIND_EMPTY_DAY,
]);
const GAP_SUMMARY_SEPARATOR = " · ";
const CLASH_BADGE_PREFIX = "Clashes with booked ";
const CLASH_BADGE_FALLBACK = "Clashes with booked item";

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

// Schemas for local component state, remote Photon lookups, and host events.
const FoundPlaceSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  origin: Schema.Literals(["local", "remote"]),
});

const PendingPlaceSchema = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
});
type PendingPlace = typeof PendingPlaceSchema.Type;

const RemoteStateSchema = UiSchema.TaggedEnum({
  Idle: {},
  Loading: { query: Schema.String },
  Loaded: {
    query: Schema.String,
    results: Schema.Array(FoundPlaceSchema),
  },
  Failed: { query: Schema.String, message: Schema.String },
});

const AtStateSchema = Schema.Struct({
  source: Schema.String,
  query: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  activeIndex: Schema.Number,
  remote: RemoteStateSchema,
});
type AtState = typeof AtStateSchema.Type;

const CaptureDraftSchema = Schema.Struct({
  text: Schema.String,
  cursor: Schema.Number,
  placeId: Schema.String,
  pendingPlace: Schema.NullOr(PendingPlaceSchema),
  time: Schema.String,
  softTime: Schema.String,
  durationMin: Schema.NullOr(Schema.Number),
  costMinor: Schema.NullOr(Schema.Number),
  costCurrency: Schema.optional(Schema.String),
  booked: Schema.Boolean,
  asGroup: Schema.Boolean,
  dismissed: Schema.Array(Schema.String),
  dismissedTokenKeys: Schema.optional(Schema.Array(Schema.String)),
});
type CaptureDraft = typeof CaptureDraftSchema.Type;

const EditingDaySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
});

const PendingDayCommitSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
});

const EditingEntrySchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  note: Schema.String,
  cursor: Schema.Number,
});

const PendingEntryCommitSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  note: Schema.String,
});
type PendingEntryCommit = typeof PendingEntryCommitSchema.Type;

const DayPopoverSchema = Schema.Struct({
  dayId: Schema.String,
  date: Schema.String,
  flex: Schema.String,
  note: Schema.String,
});

const TimePopoverSchema = Schema.Struct({
  entryId: Schema.String,
  time: Schema.String,
  softTime: Schema.String,
  duration: Schema.String,
  error: Schema.String,
});

const CostPopoverSchema = Schema.Struct({
  entryId: Schema.String,
  raw: Schema.String,
  error: Schema.String,
});

const InlinePopoverSchema = UiSchema.TaggedEnum({
  None: {},
  Day: { data: DayPopoverSchema },
  Time: { data: TimePopoverSchema },
  Cost: { data: CostPopoverSchema },
});

const DropHoverSchema = Schema.Struct({
  zone: Schema.Literals(["row", "day", "dayIdeas", "loose", "group"]),
  targetId: Schema.String,
  position: Schema.Literals(["before", "after", "on"]),
});

const LivingOutlineModelSchema = Schema.Struct({
  collapsedDayIds: Schema.Array(Schema.String),
  collapsedDayIdeaIds: Schema.Array(Schema.String),
  openEmptyIdeaDayIds: Schema.Array(Schema.String),
  inboxExpanded: Schema.Boolean,
  editingDay: Schema.NullOr(EditingDaySchema),
  editingEntry: Schema.NullOr(EditingEntrySchema),
  pendingDayCommit: Schema.NullOr(PendingDayCommitSchema),
  pendingEntryCommit: Schema.NullOr(PendingEntryCommitSchema),
  confirmDeleteDayId: Schema.String,
  confirmDeleteEntryId: Schema.String,
  openOptionGroupId: Schema.String,
  siblingAfterEntryId: Schema.String,
  openActionsEntryId: Schema.String,
  expandedGapDayIds: Schema.Array(Schema.String),
  popover: InlinePopoverSchema,
  drafts: Schema.Record(Schema.String, CaptureDraftSchema),
  at: Schema.NullOr(AtStateSchema),
  dropHover: Schema.NullOr(DropHoverSchema),
  pendingRevealId: Schema.String,
  slashIndex: Schema.Number,
  slashDismissed: Schema.Boolean,
});
export type LivingOutlineModel = typeof LivingOutlineModelSchema.Type;

export const LivingOutlineProps = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  scopeId: Schema.String,
  gapFilter: Schema.optional(Schema.Literals(["all", "gaps", "unbooked"])),
});

export const LivingOutlineEvents = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Scope: { id: Schema.String },
  Inspect: { entry: EntryData },
  Commit: { actions: Actions },
  RunCommand: { id: Schema.String },
});

const LivingOutlineMessage = UiSchema.TaggedEnum({
  ResetForTrip: {},
  ClearedStaleRefs: {},
  BlurredDayTitle: {},
  LeftDayHead: { dayId: Schema.String },
  ClickedJumpDay: { dayId: Schema.String },
  ClickedToggleDay: { dayId: Schema.String },
  ClickedToggleDayIdeas: { dayId: Schema.String },
  ClickedScope: { id: Schema.String },
  ClickedOpenInboxCapture: {},

  RevealSelected: { id: Schema.String },
  ScopeChanged: {},

  StartedEditDayTitle: { dayId: Schema.String, title: Schema.String },
  UpdatedEditDayTitle: { title: Schema.String },
  CommittedEditDayTitle: {},
  CanceledEditDayTitle: {},

  OpenedDayPopover: { dayId: Schema.String },
  UpdatedDayPopover: {
    field: Schema.Literals(["date", "flex", "note"]),
    value: Schema.String,
  },
  SubmittedDayPopover: {},

  ClickedMoveDay: { dayId: Schema.String, direction: Schema.Number },
  RequestedDeleteDay: { dayId: Schema.String },
  CanceledDeleteDay: {},
  ConfirmedDeleteDay: { dayId: Schema.String },

  ClickedAddDay: {},
  ClickedAddBucket: {},
  ClickedAddGroup: { dayId: Schema.String },

  ClickedSelectEntry: { id: Schema.String },
  ClickedToggleEntryActions: { id: Schema.String },
  ClosedEntryActions: {},
  ClickedToggleDayGaps: { dayId: Schema.String },
  ClickedGapQuickAction: {
    dayId: Schema.String,
    action: Schema.Literals([
      GAP_ACTION_ADD_STAY,
      GAP_ACTION_ADD_LEG,
      GAP_ACTION_MARK_BOOKED,
    ]),
    entryId: Schema.String,
  },
  StartedEditEntry: {
    id: Schema.String,
    cursor: Schema.optional(Schema.Number),
  },
  UpdatedEntryTitle: {
    id: Schema.String,
    title: Schema.String,
    cursor: Schema.Number,
  },
  UpdatedEntryNote: { id: Schema.String, note: Schema.String },
  CommittedEntryTitle: { id: Schema.String, openSiblingAfter: Schema.Boolean },
  CommittedEntryNote: { id: Schema.String },
  CanceledEditEntry: {},
  LeftEntryRow: { id: Schema.String },
  PressedEntryTitleKey: {
    id: Schema.String,
    key: Schema.String,
    shift: Schema.Boolean,
    alt: Schema.Boolean,
  },

  ClickedSelectOption: { groupId: Schema.String, optionId: Schema.String },
  ClickedOpenOptionCapture: { groupId: Schema.String },
  ClickedToggleBooked: { id: Schema.String },
  ClickedClearPlace: { id: Schema.String },
  ChangedMoveEntry: { id: Schema.String, dayId: Schema.String },
  MovedToDayIdeas: { id: Schema.String, dayId: Schema.String },
  ScheduledEntry: { id: Schema.String, dayId: Schema.String },
  MovedToLoose: { id: Schema.String },
  MadeEntryIdea: { id: Schema.String },
  DraggedOverDropTarget: {
    zone: Schema.Literals(["row", "day", "dayIdeas", "loose", "group"]),
    targetId: Schema.String,
    position: Schema.Literals(["before", "after", "on"]),
  },
  DragLeftDropTarget: {
    zone: Schema.Literals(["row", "day", "dayIdeas", "loose", "group"]),
    targetId: Schema.String,
  },
  DroppedOnTarget: {
    id: Schema.String,
    zone: Schema.Literals(["row", "day", "dayIdeas", "loose", "group"]),
    targetId: Schema.String,
    position: Schema.Literals(["before", "after", "on"]),
  },
  DragEnded: {},
  ClickedInspect: { entry: EntryData },
  ClickedReorderEntry: { id: Schema.String, direction: Schema.Number },
  ClickedIndentEntry: { id: Schema.String },
  ClickedOutdentEntry: { id: Schema.String },
  RequestedDeleteEntry: { id: Schema.String },
  CanceledDeleteEntry: {},
  ConfirmedDeleteEntry: { id: Schema.String },

  OpenedTimePopover: { entryId: Schema.String },
  UpdatedTimePopover: {
    field: Schema.Literals(["time", "softTime", "duration"]),
    value: Schema.String,
  },
  SubmittedTimePopover: {},
  OpenedCostPopover: { entryId: Schema.String },
  UpdatedCostPopover: { raw: Schema.String },
  SubmittedCostPopover: {},
  ClosedPopover: {},

  UpdatedCapture: {
    zone: Schema.String,
    text: Schema.String,
    cursor: Schema.Number,
  },
  PressedCaptureKey: { zone: Schema.String, key: Schema.String },
  HoveredSlashOption: { index: Schema.Number },
  PickedSlashCommand: { zone: Schema.String, id: Schema.String },
  SubmittedCapture: { zone: Schema.String },
  ToggledCaptureSmartToken: { zone: Schema.String, key: Schema.String },
  ClearedCapturePlace: { zone: Schema.String },
  AppliedCaptureSuggestion: {
    zone: Schema.String,
    kind: Schema.Literals([
      "time",
      "softTime",
      "duration",
      "cost",
      "booked",
      "hedge",
    ]),
    value: Schema.String,
  },
  AppliedEntrySuggestion: {
    entryId: Schema.String,
    kind: Schema.Literals([
      "time",
      "softTime",
      "duration",
      "cost",
      "booked",
      "hedge",
    ]),
    value: Schema.String,
  },
  AppliedMapUrlToCapture: { zone: Schema.String },
  AppliedMapUrlToEntry: { entryId: Schema.String },

  HoveredAtOption: { index: Schema.Number },
  PickedAtOption: { source: Schema.String, result: FoundPlaceSchema },
  RequestedPhotonSearch: { source: Schema.String },
  SucceededPhoton: {
    query: Schema.String,
    results: Schema.Array(FoundPlaceSchema),
  },
  FailedPhoton: { query: Schema.String, message: Schema.String },
  ClosedAtMenu: { source: Schema.String },
});

type LivingOutlineMessageValue = typeof LivingOutlineMessage.Type;

// A captured click outside an open action strip closes it without touching component state.
const CloseActionsOnOutsideClick = Mount.makeStream(
  "LivingOutline.CloseActionsOnOutsideClick",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>((queue) =>
      Effect.gen(function* () {
        const row = node.closest(".wb-out__row");
        if (row === null) {
          return;
        }
        const doc = node.ownerDocument;
        const abort = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()));
        const close = () => {
          Queue.offerUnsafe(queue, LivingOutlineMessage.ClosedEntryActions());
        };
        doc.addEventListener(
          "pointerdown",
          (event) => {
            const target = event.target;
            if (target instanceof Node && row.contains(target)) {
              return;
            }
            close();
          },
          { capture: true, signal: abort.signal },
        );
        doc.addEventListener(
          "keydown",
          (event) => {
            if (event.key === KEY_ESCAPE) {
              close();
            }
          },
          { capture: true, signal: abort.signal },
        );
      }),
    ),
);

// Keeps the mirrored highlight backdrop inside the same horizontal scroll offset as its input.
const SyncLiveBackdropScroll = Mount.makeStream(
  "LivingOutline.SyncLiveBackdropScroll",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        const backdrop = node.querySelector<HTMLElement>(
          ".wb-out__live-backdrop",
        );
        const input = node.querySelector<HTMLInputElement>("input");
        if (backdrop === null || input === null) {
          return;
        }
        const sync = () => {
          const offset = input.scrollLeft;
          backdrop.style.transform =
            offset > 0 ? `translateX(-${offset}px)` : "";
        };
        const events = ["scroll", "input", "keyup", "focus"] as const;
        for (const event of events) {
          input.addEventListener(event, sync, { passive: true });
        }
        sync();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            for (const event of events) {
              input.removeEventListener(event, sync);
            }
            backdrop.style.transform = "";
          }),
        );
      }),
    ),
);

const SearchPhoton = Command.make(
  "LivingOutline.SearchPhoton",
  { args: { query: Schema.String } },
  ({ query }) =>
    Effect.tryPromise({
      try: () => searchPhoton(query),
      catch: (error) =>
        error instanceof Error ? error.message : PHOTON_FAILURE_FALLBACK,
    }).pipe(
      Effect.match({
        onSuccess: (results) =>
          LivingOutlineMessage.SucceededPhoton({
            query,
            results: results.map((item) => ({ ...item })),
          }),
        onFailure: (message) =>
          LivingOutlineMessage.FailedPhoton({ query, message }),
      }),
    ),
);

const SectionRef = Html.ref("LivingOutline.section", "section");
const EntryRowRef = Html.ref("LivingOutline.entryRow", "div");
const DayTitleInputRef = Html.ref("LivingOutline.dayTitle", "input");
const EntryTitleInputRef = Html.ref("LivingOutline.entryTitle", "input");
const CaptureInputRef = Html.ref("LivingOutline.capture", "input");
const PopoverInputRef = Html.ref("LivingOutline.popoverInput", "input");
const silent = () => Component.noop;

function emptyDraft(): CaptureDraft {
  return {
    text: "",
    cursor: 0,
    placeId: "",
    pendingPlace: null,
    time: "",
    softTime: "",
    durationMin: null,
    costMinor: null,
    costCurrency: "",
    booked: false,
    asGroup: false,
    dismissed: [],
    dismissedTokenKeys: [],
  };
}

function emptyModel(): LivingOutlineModel {
  return {
    collapsedDayIds: [],
    collapsedDayIdeaIds: [],
    openEmptyIdeaDayIds: [],
    inboxExpanded: false,
    editingDay: null,
    editingEntry: null,
    pendingDayCommit: null,
    pendingEntryCommit: null,
    confirmDeleteDayId: "",
    confirmDeleteEntryId: "",
    openOptionGroupId: "",
    siblingAfterEntryId: "",
    openActionsEntryId: "",
    expandedGapDayIds: [],
    popover: InlinePopoverSchema.None(),
    drafts: {},
    at: null,
    dropHover: null,
    pendingRevealId: "",
    slashIndex: NO_SLASH_INDEX,
    slashDismissed: false,
  };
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

function allocateId(forbidden: Set<Id>): Id {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
      const id = cryptoApi.randomUUID();
      if (!forbidden.has(id)) {
        forbidden.add(id);
        return id;
      }
    }
  }
  for (let attempt = 0; attempt < MAX_ID_ATTEMPTS; attempt += 1) {
    const id = `wb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    if (!forbidden.has(id)) {
      forbidden.add(id);
      return id;
    }
  }
  throw new Error("Could not allocate a unique identifier");
}

function formatShortDate(value: string): string {
  if (value === "") {
    return "";
  }
  const match = DATE_PATTERN.exec(value);
  if (!match) {
    return value;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return value;
  }
  return SHORT_DATE_FORMAT.format(date);
}

function formatDuration(minutes: number): string {
  if (minutes <= 0) {
    return "";
  }
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  const rest = minutes % MINUTES_PER_HOUR;
  if (hours > 0 && rest > 0) {
    return `${hours}h ${rest}m`;
  }
  if (hours > 0) {
    return `${hours}h`;
  }
  return `${rest}m`;
}

// Describes the structured value loaded from an inline smart token for its tooltip.
function inlineSmartLoadedLabel(token: SmartToken): string {
  const parts: string[] = [];
  if (token.date !== undefined) {
    parts.push(token.date);
  }
  if (token.time !== undefined) {
    parts.push(
      token.endTime !== undefined
        ? `${token.time}${INLINE_DATE_RANGE_SEPARATOR}${token.endTime}`
        : token.time,
    );
  }
  if (token.durationMin !== undefined) {
    parts.push(`~${formatDuration(token.durationMin)}`);
  }
  return parts.length > 0 ? parts.join(INLINE_CHIP_SEPARATOR) : token.label;
}

interface EditingLineChip {
  key: string;
  start: number;
  label: string;
  title: string;
  ambiguous: boolean;
}

// Builds calm live chips for mentions and smart tokens while an entry line is being edited.
function editingLineChipsFor(
  text: string,
  places: ReadonlyArray<Place>,
  referenceDate: Date,
): EditingLineChip[] {
  const chips: EditingLineChip[] = [];
  for (const run of tokenizeMentions(text, places)) {
    if (run.kind !== "mention") {
      continue;
    }
    chips.push({
      key: `m:${run.start}:${run.end}`,
      start: run.start,
      label: `@${run.label}`,
      title: `${INLINE_MENTION_LOADED_PREFIX}@${run.label}`,
      ambiguous: false,
    });
  }
  const parsed = parseSmartInput(text, referenceDate);
  for (const token of parsed.tokens) {
    chips.push({
      key: `s:${token.key}`,
      start: token.start,
      label: token.label,
      title: `${INLINE_TIME_LOADED_PREFIX}${inlineSmartLoadedLabel(token)}`,
      ambiguous: token.confidence === "ambiguous",
    });
  }
  chips.sort((left, right) => {
    return left.start - right.start;
  });
  return chips;
}

function formatCoords(lat: number, lon: number): string {
  const latLabel = `${Math.abs(lat).toFixed(COORD_DECIMALS)}°${lat >= 0 ? "N" : "S"}`;
  const lonLabel = `${Math.abs(lon).toFixed(COORD_DECIMALS)}°${lon >= 0 ? "E" : "W"}`;
  return `${latLabel}, ${lonLabel}`;
}

// Maps a pointer click in a rendered title line to its caret offset in the editable text.
function caretOffsetAtPoint(clientX: number, clientY: number): number | null {
  if (typeof document === "undefined") {
    return null;
  }
  const doc = document as Document & {
    caretPositionFromPoint?: (
      x: number,
      y: number,
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  let node: Node | null = null;
  let offset = 0;
  if (typeof doc.caretPositionFromPoint === "function") {
    const position = doc.caretPositionFromPoint(clientX, clientY);
    if (position !== null) {
      node = position.offsetNode;
      offset = position.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === "function") {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range !== null) {
      node = range.startContainer;
      offset = range.startOffset;
    }
  }
  if (node === null) {
    return null;
  }
  const root = node.parentElement?.closest(".wb-out__title-text") ?? null;
  if (root === null) {
    return null;
  }
  const range = doc.createRange();
  range.selectNodeContents(root);
  try {
    range.setEnd(node, offset);
  } catch {
    return null;
  }
  return range.toString().length;
}

// Render an entry's cost pill with native amount, converted base, and FX status.
function entryCostPillLabel(trip: Trip, entry: Entry): string {
  const resolved = resolveEntryCost(trip, entry);
  if (resolved.mode === "same") {
    return formatCost(trip, resolved.baseMinor ?? resolved.nativeMinor);
  }
  const native = formatMoney(resolved.nativeMinor, resolved.currency);
  if (resolved.mode === "missing" || resolved.baseMinor === null) {
    return `${native} ${WARNING_EMOJI} ${resolved.currency}`;
  }
  const converted = `${native} → ${formatCost(trip, resolved.baseMinor)}`;
  if (resolved.mode === "fixed") {
    return `${converted} ${LOCK_EMOJI}`;
  }
  return converted;
}

// Render a capture draft's cost in its native currency until it is saved.
function draftCostLabel(trip: Trip, draft: CaptureDraft): string {
  if (draft.costMinor === null) {
    return "";
  }
  const currency =
    draft.costCurrency !== undefined && draft.costCurrency !== ""
      ? draft.costCurrency
      : trip.currency;
  if (currency === trip.currency) {
    return formatCost(trip, draft.costMinor);
  }
  return formatMoney(draft.costMinor, currency);
}

function dayLabelFor(
  dayLabels: Map<string, DayDisplayLabel>,
  day: Day,
): DayDisplayLabel {
  const existing = dayLabels.get(day.id);
  if (existing !== undefined) {
    return existing;
  }
  const fallbackTitle = day.title.trim();
  const fallback = fallbackTitle !== "" ? fallbackTitle : DEFAULT_DAY_TITLE;
  return {
    dayId: day.id,
    kind: isBucketDay(day) ? "bucket" : "day",
    dayNumber: null,
    shortLabel: fallback,
    chipLabel: fallback,
  };
}

// Builds the inline duration/zone summary for a leg entry from its computed timing.
function legTimingLabel(entry: Entry, timing: FlightDurationInfo): string {
  if (timing.invalidOrder) {
    return LEG_TIMING_INVALID_LABEL;
  }
  const parts: string[] = [timing.formatted];
  if (timing.dayShiftLabel !== "") {
    parts.push(timing.dayShiftLabel);
  }
  const showZones = entry.mode === "flight" || entry.zone !== entry.endZone;
  if (showZones) {
    parts.push(`${timing.departureZoneLabel} → ${timing.arrivalZoneLabel}`);
  }
  return parts.join(LEG_TIMING_SEPARATOR);
}

// Removes a "/" command token from a capture draft while keeping the rest of the text intact.
function stripSlashToken(
  text: string,
  slash: { start: number; end: number },
): string {
  const before = text.slice(0, slash.start);
  const after = text.slice(slash.end);
  return `${before}${after}`.replace(/\s{2,}/g, " ").trim();
}

function draftWithSlashRemoved(
  model: LivingOutlineModel,
  zone: string,
  slash: { start: number; end: number },
): LivingOutlineModel {
  const draft = draftOf(model, zone);
  const nextText = stripSlashToken(draft.text, slash);
  const nextDraft: CaptureDraft = {
    ...draft,
    text: nextText,
    cursor: nextText.length,
  };
  return setDraft(
    {
      ...model,
      slashIndex: NO_SLASH_INDEX,
      slashDismissed: false,
    },
    zone,
    nextDraft,
  );
}

function draftOf(model: LivingOutlineModel, zone: string): CaptureDraft {
  return model.drafts[zone] ?? emptyDraft();
}

function setDraft(
  model: LivingOutlineModel,
  zone: string,
  draft: CaptureDraft,
): LivingOutlineModel {
  return {
    ...model,
    drafts: {
      ...model.drafts,
      [zone]: draft,
    },
  };
}

function removeDraft(
  model: LivingOutlineModel,
  zone: string,
): LivingOutlineModel {
  if (!(zone in model.drafts)) {
    return model;
  }
  const next = { ...model.drafts };
  delete next[zone];
  return { ...model, drafts: next };
}

function findEntry(trip: Trip, id: string): Entry | undefined {
  return trip.entries.find((entry) => entry.id === id);
}

function findDay(trip: Trip, id: string): Day | undefined {
  return trip.days.find((day) => day.id === id);
}

function findPlace(trip: Trip, id: string | undefined): Place | undefined {
  if (id === undefined) {
    return undefined;
  }
  return trip.places.find((place) => place.id === id);
}

function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_KIND;
}

function siblingsOf(
  trip: Trip,
  dayId: Id | undefined,
  parentId: Id | undefined,
): Entry[] {
  return trip.entries.filter(
    (entry) =>
      (entry.dayId ?? undefined) === (dayId ?? undefined) &&
      (entry.parentId ?? undefined) === (parentId ?? undefined),
  );
}

function childrenOf(trip: Trip, parentId: Id): Entry[] {
  return trip.entries.filter((entry) => entry.parentId === parentId);
}

function descendantEntriesOf(trip: Trip, parentId: Id): Entry[] {
  const descendants: Entry[] = [];
  const pendingParents: Id[] = [parentId];
  while (pendingParents.length > 0) {
    const currentParent = pendingParents.pop()!;
    for (const entry of trip.entries) {
      if (entry.parentId !== currentParent) {
        continue;
      }
      descendants.push(entry);
      pendingParents.push(entry.id);
    }
  }
  return descendants;
}

function rootInboxEntries(trip: Trip): Entry[] {
  return siblingsOf(trip, undefined, undefined);
}

function rootDayEntries(trip: Trip, dayId: Id): Entry[] {
  return siblingsOf(trip, dayId, undefined);
}

function entryEmoji(entry: Entry): string {
  if (entry.kind === "leg" && entry.mode !== undefined) {
    return MODE_EMOJI[entry.mode];
  }
  return KIND_EMOJI[entry.kind];
}

function entryKindLabel(kind: Kind): string {
  switch (kind) {
    case "visit":
      return "Stop";
    case "meal":
      return "Meal";
    case "stay":
      return "Stay";
    case "leg":
      return "Leg";
    case "group":
      return "Options";
    default:
      return "Note";
  }
}

function stripAtToken(text: string, at: AtQuery): string {
  const before = text.slice(0, at.start);
  const after = text.slice(at.end);
  return `${before} ${after}`.replace(/\s{2,}/g, " ").trim();
}

function stripUrlOrCoords(text: string): string {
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
  return result.id.startsWith("place:")
    ? result.id.slice("place:".length)
    : null;
}

function atResultsFor(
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
  const remoteLoaded =
    at.remote._tag === "Loaded" && at.remote.query === trimmed;
  const remote = remoteLoaded ? at.remote.results : [];
  const loading = at.remote._tag === "Loading" && at.remote.query === trimmed;
  const error =
    at.remote._tag === "Failed" && at.remote.query === trimmed
      ? at.remote.message
      : null;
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

// Closes @ suggestions once the query turns into trailing prose or an unmatched completed mention.
function detectAtQueryForOutline(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  text: string,
  cursor: number,
): AtQuery | null {
  const detected = detectAtQuery(text, cursor);
  if (detected === null) {
    return null;
  }
  if (AT_QUERY_CLAUSE_BREAK_PATTERN.test(detected.query)) {
    return null;
  }
  const rawQuery = text.slice(detected.start + 1, detected.end);
  const completedMention = rawQuery !== rawQuery.trimEnd();
  if (
    completedMention &&
    !atQueryHasAnyMatch(trip, model, source, detected.query)
  ) {
    return null;
  }
  return detected;
}

function pickedAtResult(
  trip: Trip,
  at: AtState,
  source: string,
): FoundPlace | undefined {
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

function syncAtState(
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
    prev !== null &&
    prev.source === source &&
    prev.query.trim() === detected.query.trim();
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

function suggestionChipLabel(suggestion: Suggestion, currency: string): string {
  switch (suggestion.kind) {
    case "time":
      return `Set ${suggestion.value}`;
    case "softTime":
      return `Set ${suggestion.value}`;
    case "duration":
      return `~${formatDuration(suggestion.minutes)}`;
    case "cost": {
      const code = suggestion.currency ?? currency;
      const symbol =
        code === "EUR"
          ? "€"
          : code === "GBP"
            ? "£"
            : code === "JPY"
              ? "¥"
              : code === "USD"
                ? "$"
                : `${code} `;
      return `Add ${symbol}${suggestion.amount}`;
    }
    case "booked":
      return "Booked";
    case "hedge":
      return "Rainy option?";
  }
}

function suggestionChipValue(suggestion: Suggestion): string {
  switch (suggestion.kind) {
    case "time":
      return suggestion.value;
    case "softTime":
      return suggestion.value;
    case "duration":
      return String(suggestion.minutes);
    case "cost":
      return `${suggestion.currency ?? ""}|${suggestion.amount}`;
    case "booked":
      return "true";
    case "hedge":
      return suggestion.reason;
  }
}

function smartForDraft(draft: CaptureDraft): SmartParseResult {
  return parseSmartInput(
    draft.text,
    new Date(),
    new Set(draft.dismissedTokenKeys ?? []),
  );
}

// Rejects a legacy single-token cost suggestion when grouped inline digits parse differently.
function suggestionMatchesInlineCost(
  text: string,
  suggestion: Suggestion,
  fallbackCurrency: string,
): boolean {
  if (suggestion.kind !== "cost") {
    return true;
  }
  const inlineCost = parseInlineCost(text);
  if (inlineCost === null) {
    return true;
  }
  const currency = suggestion.currency ?? fallbackCurrency;
  if (currency !== inlineCost.costCurrency) {
    return false;
  }
  const parsed = parseCostMinor(suggestion.amount, currency);
  return parsed.value !== undefined && parsed.value === inlineCost.costMinor;
}

function filteredSuggestionsForDraft(
  draft: CaptureDraft,
  currency: string,
  smart: SmartParseResult,
): Suggestion[] {
  const all = recognizeSuggestions(draft.text, currency);
  const inlineCost = parseInlineCost(draft.text);
  return all.filter((suggestion) => {
    if (draft.dismissed.includes(suggestion.kind)) {
      return false;
    }
    // Suppress legacy recognizer duplicates for both active and user-dismissed smart tokens.
    if (suggestion.kind === "time") {
      if (smart.time !== undefined) {
        return false;
      }
      if (
        smart.tokens.some(
          (token) => token.dismissed && token.time === suggestion.value,
        )
      ) {
        return false;
      }
    }
    if (suggestion.kind === "duration") {
      if (smart.durationMin !== undefined) {
        return false;
      }
      if (
        smart.tokens.some(
          (token) =>
            token.dismissed && token.durationMin === suggestion.minutes,
        )
      ) {
        return false;
      }
    }
    if (
      suggestion.kind === "softTime" &&
      (smart.time !== undefined || smart.date !== undefined)
    ) {
      return false;
    }
    switch (suggestion.kind) {
      case "time":
        return draft.time !== suggestion.value;
      case "softTime":
        return normalizeSoftTime(draft.softTime) !== suggestion.value;
      case "duration":
        return draft.durationMin !== suggestion.minutes;
      case "cost": {
        // Inline currency costs already auto-apply on commit; avoid showing an opposite-polarity "Add $X" chip.
        if (inlineCost !== null && draft.costMinor === null) {
          return false;
        }
        if (!suggestionMatchesInlineCost(draft.text, suggestion, currency)) {
          return false;
        }
        const parsed = parseCostMinor(
          suggestion.amount,
          suggestion.currency ?? currency,
        );
        return parsed.value !== undefined && draft.costMinor !== parsed.value;
      }
      case "booked":
        return !draft.booked;
      case "hedge":
        return !draft.asGroup;
    }
  });
}

function filteredSuggestionsForEntry(
  trip: Trip,
  entry: Entry,
  text: string,
): Suggestion[] {
  const all = recognizeSuggestions(text, trip.currency);
  return all.filter((suggestion) => {
    switch (suggestion.kind) {
      case "time":
        return entry.time !== suggestion.value;
      case "softTime":
        return entry.softTime !== suggestion.value;
      case "duration":
        return entry.durationMin !== suggestion.minutes;
      case "cost": {
        if (!suggestionMatchesInlineCost(text, suggestion, trip.currency)) {
          return false;
        }
        const parsed = parseCostMinor(
          suggestion.amount,
          suggestion.currency ?? trip.currency,
        );
        return parsed.value !== undefined && entry.costMinor !== parsed.value;
      }
      case "booked":
        return entry.booked !== true;
      case "hedge": {
        const parent = entry.parentId
          ? findEntry(trip, entry.parentId)
          : undefined;
        return parent?.kind !== GROUP_KIND;
      }
    }
  });
}

function parseZoneTarget(
  trip: Trip,
  zone: string,
): {
  dayId?: Id;
  parentId?: Id;
  beforeId?: Id;
  isOption: boolean;
  isIdea?: boolean;
} | null {
  if (zone === INBOX_ZONE) {
    return { isOption: false };
  }
  if (zone.startsWith(DAY_IDEAS_ZONE_PREFIX)) {
    const dayId = zone.slice(DAY_IDEAS_ZONE_PREFIX.length);
    const day = findDay(trip, dayId);
    if (!day) {
      return null;
    }
    return { dayId: day.id, isOption: false, isIdea: true };
  }
  if (zone.startsWith(OPTION_ZONE_PREFIX)) {
    const groupId = zone.slice(OPTION_ZONE_PREFIX.length);
    const group = findEntry(trip, groupId);
    if (!group) {
      return null;
    }
    return { dayId: group.dayId, parentId: group.id, isOption: true };
  }
  if (zone.startsWith(AFTER_ZONE_PREFIX)) {
    const entryId = zone.slice(AFTER_ZONE_PREFIX.length);
    const anchor = findEntry(trip, entryId);
    if (!anchor) {
      return null;
    }
    const siblings = siblingsOf(trip, anchor.dayId, anchor.parentId);
    const index = siblings.findIndex((item) => item.id === anchor.id);
    const nextSibling = index >= 0 ? siblings[index + 1] : undefined;
    const parent = anchor.parentId
      ? findEntry(trip, anchor.parentId)
      : undefined;
    return {
      dayId: anchor.dayId,
      parentId: anchor.parentId,
      beforeId: nextSibling?.id,
      isOption: parent?.kind === GROUP_KIND,
      isIdea:
        anchor.parentId === undefined && anchor.isIdea === true
          ? true
          : undefined,
    };
  }
  const day = findDay(trip, zone);
  if (!day) {
    return null;
  }
  return { dayId: day.id, isOption: false };
}

// Normalized, UI-safe shapes for the pure gap/clash helpers in gaps.ts.
type NormalizedGap = {
  kind: string;
  dayId: Id;
  entryId: Id;
  entryIds: Id[];
  message: string;
  hint: string;
  action: GapQuickAction | "";
};

type NormalizedClash = {
  label: string;
  hint: string;
  entryId: Id;
};

const GAP_LIST_KEYS = ["gaps", "items", "results"] as const;
const CLASH_LIST_KEYS = ["clashes", "conflicts", "items", "results"] as const;
const GAP_MESSAGE_KEYS = [
  "message",
  "label",
  "summary",
  "title",
  "description",
  "text",
] as const;
const GAP_HINT_KEYS = [
  "hint",
  "detail",
  "details",
  "suggestion",
  "resolution",
] as const;
const CLASH_MESSAGE_KEYS = [
  "message",
  "label",
  "summary",
  "text",
  "title",
] as const;
const CLASH_BOOKED_KEYS = [
  "bookedTitle",
  "conflictTitle",
  "otherTitle",
  "withTitle",
  "entryTitle",
] as const;
const CLASH_NESTED_KEYS = [
  "booked",
  "conflict",
  "other",
  "entry",
  "with",
] as const;
const GAP_DAY_KEYS = ["dayId", "targetDayId"] as const;
const GAP_ENTRY_KEYS = [
  "fromEntryId",
  "toEntryId",
  "entryId",
  "targetEntryId",
  "bookingEntryId",
  "conflictEntryId",
] as const;
const GAP_ENTRY_NESTED_KEYS = [
  "entry",
  "targetEntry",
  "conflictEntry",
] as const;
const GAP_KIND_KEYS = ["kind", "type", "code", "gapKind"] as const;
const GAP_ACTION_KEYS = ["action", "quickAction", "resolutionAction"] as const;
const EMPTY_GAP_FALLBACK_MESSAGE = "Timeline gap";

type ReadTimelineGaps = (trip: Trip, dayId: Id) => unknown;
type ReadDraftClashes = (trip: Trip, candidate: unknown, dayId?: Id) => unknown;
const readTimelineGaps = timelineGaps as unknown as ReadTimelineGaps;
const readDraftClashes = checkDraftClashes as unknown as ReadDraftClashes;

function recordOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function textField(
  record: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return "";
}

function rawId(value: unknown): string {
  if (typeof value === "string") {
    return value.trim();
  }
  const nested = recordOf(value);
  return nested === null ? "" : textField(nested, ["id"]);
}

function nestedTitle(
  record: Record<string, unknown>,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
    const nested = recordOf(value);
    if (nested !== null) {
      const title = textField(nested, ["title", "name", "label"]);
      if (title !== "") {
        return title;
      }
    }
  }
  return "";
}

function rawItems(raw: unknown, listKeys: readonly string[]): unknown[] {
  if (Array.isArray(raw)) {
    return raw;
  }
  if (raw instanceof Map) {
    return Array.from(raw.values()).flatMap((value) =>
      rawItems(value, listKeys),
    );
  }
  const record = recordOf(raw);
  if (record === null) {
    return raw === undefined || raw === null ? [] : [raw];
  }
  for (const key of listKeys) {
    const nested = record[key];
    if (Array.isArray(nested)) {
      return nested;
    }
    if (nested instanceof Map) {
      return Array.from(nested.values()).flatMap((value) =>
        rawItems(value, listKeys),
      );
    }
  }
  return "kind" in record || "type" in record ? [record] : [];
}

function normalizedGapKind(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[_\s]+/g, "-");
}

function collectGapEntryIds(
  record: Record<string, unknown>,
  primaryEntryId: string,
): Id[] {
  const ids: Id[] = [];
  const add = (value: string) => {
    if (value !== "" && !ids.includes(value)) {
      ids.push(value);
    }
  };
  add(primaryEntryId);
  for (const key of GAP_ENTRY_KEYS) {
    add(textField(record, [key]));
  }
  add(rawId(record.entry));
  for (const key of GAP_ENTRY_NESTED_KEYS) {
    add(rawId(record[key]));
  }
  return ids;
}

function normalizedGapRecord(record: Record<string, unknown>): NormalizedGap {
  const kind = normalizedGapKind(textField(record, GAP_KIND_KEYS));
  const message =
    textField(record, GAP_MESSAGE_KEYS) ||
    GAP_KIND_LABELS[kind] ||
    EMPTY_GAP_FALLBACK_MESSAGE;
  const hint = textField(record, GAP_HINT_KEYS) || GAP_KIND_HINTS[kind] || "";
  const dayId = textField(record, GAP_DAY_KEYS) || rawId(record.day);
  let entryId = textField(record, GAP_ENTRY_KEYS) || rawId(record.entry);
  if (entryId === "") {
    for (const key of GAP_ENTRY_NESTED_KEYS) {
      entryId = rawId(record[key]);
      if (entryId !== "") {
        break;
      }
    }
  }
  const entryIds = collectGapEntryIds(record, entryId);
  const explicitAction = normalizedGapKind(textField(record, GAP_ACTION_KEYS));
  const action: GapQuickAction | "" =
    explicitAction === GAP_ACTION_ADD_STAY ||
    explicitAction === GAP_ACTION_ADD_LEG ||
    explicitAction === GAP_ACTION_MARK_BOOKED
      ? explicitAction
      : (GAP_KIND_ACTIONS[kind] ?? "");
  return { kind, dayId, entryId, entryIds, message, hint, action };
}

function normalizeGaps(raw: unknown): NormalizedGap[] {
  const gaps: NormalizedGap[] = [];
  for (const item of rawItems(raw, GAP_LIST_KEYS)) {
    if (typeof item === "string") {
      const message = item.trim();
      if (message !== "") {
        gaps.push({
          kind: "",
          dayId: "",
          entryId: "",
          entryIds: [],
          message,
          hint: "",
          action: "",
        });
      }
      continue;
    }
    const record = recordOf(item);
    if (record !== null) {
      gaps.push(normalizedGapRecord(record));
    }
  }
  return gaps;
}

function allGapsForDay(trip: Trip, dayId: Id): NormalizedGap[] {
  const raw = readTimelineGaps(trip, dayId);
  const gaps = normalizeGaps(raw).map((gap) => {
    if (gap.dayId !== "" || gap.entryId === "") {
      return gap;
    }
    const entry = findEntry(trip, gap.entryId);
    return entry?.dayId === undefined ? gap : { ...gap, dayId: entry.dayId };
  });
  const anyDayIds = gaps.some((gap) => gap.dayId !== "");
  if (!anyDayIds) {
    return gaps;
  }
  return gaps.filter((gap) => gap.dayId === dayId);
}

function gapsForDay(trip: Trip, dayId: Id): NormalizedGap[] {
  return allGapsForDay(trip, dayId).filter(
    (gap) => gap.kind === "" || DISPLAYED_GAP_KINDS.has(gap.kind),
  );
}

function gapMatchesFilter(gap: NormalizedGap, filter: GapFilterValue): boolean {
  if (filter === GAP_FILTER_GAPS) {
    return REAL_GAP_KINDS.has(gap.kind);
  }
  if (filter === GAP_FILTER_UNBOOKED) {
    return isUnbookedKind(gap.kind);
  }
  return true;
}

function gapFilterInfoForDay(
  trip: Trip,
  dayId: Id,
  filter: GapFilterValue,
): { matches: boolean; entryIds: Set<Id> } {
  if (filter === GAP_FILTER_ALL) {
    return { matches: true, entryIds: new Set<Id>() };
  }
  const matching = allGapsForDay(trip, dayId).filter((gap) =>
    gapMatchesFilter(gap, filter),
  );
  const entryIds = new Set<Id>();
  for (const gap of matching) {
    if (gap.entryId !== "") {
      entryIds.add(gap.entryId);
    }
    for (const entryId of gap.entryIds) {
      entryIds.add(entryId);
    }
  }
  return { matches: matching.length > 0, entryIds };
}

function normalizedClashLabel(explicit: string, bookedTitle: string): string {
  if (explicit === "") {
    return bookedTitle !== ""
      ? `${CLASH_BADGE_PREFIX}${bookedTitle}`
      : CLASH_BADGE_FALLBACK;
  }
  if (explicit.toLowerCase().startsWith("clash")) {
    return explicit;
  }
  if (bookedTitle !== "") {
    return `${CLASH_BADGE_PREFIX}${bookedTitle}`;
  }
  if (explicit.toLowerCase().includes("booked")) {
    return explicit;
  }
  return `${CLASH_BADGE_PREFIX}${explicit}`;
}

function normalizedClashRecord(
  record: Record<string, unknown>,
): NormalizedClash {
  const explicit = textField(record, CLASH_MESSAGE_KEYS);
  const bookedTitle =
    textField(record, CLASH_BOOKED_KEYS) ||
    nestedTitle(record, CLASH_NESTED_KEYS) ||
    textField(record, CLASH_MESSAGE_KEYS);
  const hint =
    textField(record, ["hint", "detail", "details"]) ||
    (explicit !== "" ? explicit : "");
  let entryId = textField(record, [
    "entryId",
    "targetEntryId",
    "conflictEntryId",
  ]);
  if (entryId === "") {
    for (const key of CLASH_NESTED_KEYS) {
      entryId = rawId(record[key]);
      if (entryId !== "") {
        break;
      }
    }
  }
  return {
    label: normalizedClashLabel(explicit, bookedTitle),
    hint,
    entryId,
  };
}

function normalizeClashes(raw: unknown): NormalizedClash[] {
  const clashes: NormalizedClash[] = [];
  for (const item of rawItems(raw, CLASH_LIST_KEYS)) {
    if (typeof item === "string") {
      const label = item.trim();
      if (label !== "") {
        clashes.push({
          label: normalizedClashLabel(label, ""),
          hint: label,
          entryId: "",
        });
      }
      continue;
    }
    const record = recordOf(item);
    if (record !== null) {
      clashes.push(normalizedClashRecord(record));
    }
  }
  return clashes;
}

function draftHasClashInput(
  draft: CaptureDraft,
  smart: SmartParseResult,
): boolean {
  return (
    draft.text.trim() !== "" ||
    draft.placeId !== "" ||
    draft.pendingPlace !== null ||
    draft.time !== "" ||
    draft.softTime !== "" ||
    draft.durationMin !== null ||
    smart.time !== undefined ||
    smart.date !== undefined
  );
}

function draftClashesFor(
  trip: Trip,
  zone: string,
  draft: CaptureDraft,
  smart: SmartParseResult,
): NormalizedClash[] {
  if (!draftHasClashInput(draft, smart)) {
    return [];
  }
  const target = parseZoneTarget(trip, zone);
  const dayId = target?.dayId;
  const targetDay = dayId !== undefined ? findDay(trip, dayId) : undefined;
  const placeName =
    draft.pendingPlace?.name ??
    findPlace(trip, draft.placeId !== "" ? draft.placeId : undefined)?.name ??
    "";
  const title = placeName !== "" ? placeName : draft.text.trim();
  const candidate = {
    ...draft,
    id: `${CAPTURE_SOURCE_PREFIX}${zone}`,
    title,
    kind: title === "" ? NOTE_KIND : VISIT_KIND,
    dayId: dayId ?? "",
    date:
      smart.date ??
      (targetDay !== undefined ? dayDate(trip, targetDay.id) : ""),
    time: draft.time !== "" ? draft.time : (smart.time ?? ""),
    durationMin: draft.durationMin ?? smart.durationMin,
    isIdea: target?.isIdea === true || zone.startsWith(DAY_IDEAS_ZONE_PREFIX),
    parentId: target?.parentId,
  };
  return normalizeClashes(readDraftClashes(trip, candidate, dayId));
}

function entryClashesFor(trip: Trip, entry: Entry): NormalizedClash[] {
  if (entry.isIdea !== true) {
    return [];
  }
  const day =
    entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
  const candidate = {
    ...entry,
    text: entry.title,
    date: entry.date ?? (day !== undefined ? dayDate(trip, day.id) : ""),
  };
  return normalizeClashes(readDraftClashes(trip, candidate, entry.dayId));
}

function isUnbookedKind(kind: string): boolean {
  return kind === "unbooked-stay" || kind === "unbooked-leg";
}

function gapSummary(gaps: NormalizedGap[]): string {
  if (gaps.length === 0) {
    return "";
  }
  const realGaps = gaps.filter((gap) => !isUnbookedKind(gap.kind));
  const unbooked = gaps.filter((gap) => isUnbookedKind(gap.kind));
  const parts: string[] = [];
  if (realGaps.length > 0) {
    parts.push(realGaps.length === 1 ? "1 gap" : `${realGaps.length} gaps`);
  }
  if (unbooked.length > 0) {
    parts.push(`${unbooked.length} unbooked`);
  }
  const lead = realGaps[0] ?? unbooked[0];
  return `${parts.join(" · ")}${GAP_SUMMARY_SEPARATOR}${lead.message}`;
}

function unbookedEntryIdForDay(trip: Trip, dayId: Id): Id {
  const candidate = trip.entries.find(
    (entry) =>
      entry.dayId === dayId &&
      entry.isIdea !== true &&
      entry.booked !== true &&
      (entry.kind === "stay" || entry.kind === "leg"),
  );
  return candidate?.id ?? "";
}

function buildCaptureActions(
  trip: Trip,
  zone: string,
  draft: CaptureDraft,
): Action[] | null {
  const target = parseZoneTarget(trip, zone);
  if (target === null) {
    return null;
  }
  const smart = smartForDraft(draft);
  const trimmed = draft.text.trim();
  const fallbackTitle =
    draft.pendingPlace?.name ??
    findPlace(trip, draft.placeId || undefined)?.name ??
    "";
  const title = trimmed !== "" ? trimmed : fallbackTitle;
  if (title === "") {
    return null;
  }

  const smartTime =
    draft.time === "" && smart.time !== undefined ? smart.time : undefined;
  const smartEndTime = smartTime !== undefined ? smart.endTime : undefined;
  const smartDurationMin =
    draft.durationMin === null && smart.durationMin !== undefined
      ? smart.durationMin
      : undefined;

  const inlineCost = parseInlineCost(title);
  let captureCostMinor: number | undefined;
  let captureCostCurrency: string | undefined;
  if (draft.costMinor !== null) {
    captureCostMinor = draft.costMinor;
    captureCostCurrency =
      draft.costCurrency !== undefined && draft.costCurrency !== ""
        ? draft.costCurrency
        : trip.currency;
  } else if (inlineCost !== null) {
    captureCostMinor = inlineCost.costMinor;
    captureCostCurrency = inlineCost.costCurrency;
  }

  const forbidden = usedIds(trip);
  const actions: Action[] = [];
  let placeId: Id | undefined =
    draft.placeId !== "" ? draft.placeId : undefined;

  if (placeId === undefined && draft.pendingPlace !== null) {
    const newPlaceId = allocateId(forbidden);
    const place: Place = {
      id: newPlaceId,
      name: draft.pendingPlace.name,
      lat: draft.pendingPlace.lat,
      lon: draft.pendingPlace.lon,
    };
    if (draft.pendingPlace.address !== "") {
      place.address = draft.pendingPlace.address;
    }
    actions.push({ op: "place.add", place });
    placeId = newPlaceId;
  }

  // Load a linked place from an inline @Place mention when no answer was picked from the menu.
  if (placeId === undefined) {
    placeId = reconcilePlaceIdFromText(title, trip.places);
  }

  // Promote to a visit when place, explicit timing, or smart timing is attached; otherwise keep a calm note.
  const promotedKind: Kind =
    placeId !== undefined ||
    draft.time !== "" ||
    smart.date !== undefined ||
    smartTime !== undefined ||
    draft.durationMin !== null ||
    smartDurationMin !== undefined
      ? VISIT_KIND
      : NOTE_KIND;

  if (draft.asGroup && !target.isOption) {
    const groupId = allocateId(forbidden);
    const firstOptionId = allocateId(forbidden);
    const group: Entry = {
      id: groupId,
      kind: GROUP_KIND,
      title,
      activeOptionId: firstOptionId,
    };
    if (target.dayId !== undefined) {
      group.dayId = target.dayId;
    }
    if (target.parentId !== undefined) {
      group.parentId = target.parentId;
    }
    if (target.isIdea === true && target.parentId === undefined) {
      group.isIdea = true;
    }
    const firstOption: Entry = {
      id: firstOptionId,
      kind: promotedKind,
      title,
      parentId: groupId,
    };
    if (target.dayId !== undefined) {
      firstOption.dayId = target.dayId;
    }
    if (placeId !== undefined) {
      firstOption.placeId = placeId;
    }
    if (smart.date !== undefined) {
      firstOption.date = smart.date;
    }
    if (draft.time !== "") {
      firstOption.time = draft.time;
    } else if (smartTime !== undefined) {
      firstOption.time = smartTime;
      if (smartEndTime !== undefined) {
        firstOption.endTime = smartEndTime;
      }
    }
    if (draft.softTime !== "") {
      firstOption.softTime = draft.softTime;
    }
    if (draft.durationMin !== null) {
      firstOption.durationMin = draft.durationMin;
    } else if (smartDurationMin !== undefined) {
      firstOption.durationMin = smartDurationMin;
    }
    if (captureCostMinor !== undefined) {
      firstOption.costMinor = captureCostMinor;
      if (captureCostCurrency !== undefined) {
        firstOption.costCurrency = captureCostCurrency;
      }
    }
    if (draft.booked) {
      firstOption.booked = true;
    }
    actions.push(
      target.beforeId !== undefined
        ? { op: "entry.add", entry: group, beforeId: target.beforeId }
        : { op: "entry.add", entry: group },
    );
    actions.push({ op: "entry.add", entry: firstOption });
    return actions;
  }

  const entry: Entry = {
    id: allocateId(forbidden),
    kind: promotedKind,
    title,
  };
  if (target.dayId !== undefined) {
    entry.dayId = target.dayId;
  }
  if (target.parentId !== undefined) {
    entry.parentId = target.parentId;
  }
  if (target.isIdea === true && target.parentId === undefined) {
    entry.isIdea = true;
  }
  if (placeId !== undefined) {
    entry.placeId = placeId;
  }
  if (smart.date !== undefined) {
    entry.date = smart.date;
  }
  if (draft.time !== "") {
    entry.time = draft.time;
  } else if (smartTime !== undefined) {
    entry.time = smartTime;
    if (smartEndTime !== undefined) {
      entry.endTime = smartEndTime;
    }
  }
  if (draft.softTime !== "") {
    entry.softTime = draft.softTime;
  }
  if (draft.durationMin !== null) {
    entry.durationMin = draft.durationMin;
  } else if (smartDurationMin !== undefined) {
    entry.durationMin = smartDurationMin;
  }
  if (captureCostMinor !== undefined) {
    entry.costMinor = captureCostMinor;
    if (captureCostCurrency !== undefined) {
      entry.costCurrency = captureCostCurrency;
    }
  }
  if (draft.booked) {
    entry.booked = true;
  }
  actions.push(
    target.beforeId !== undefined
      ? { op: "entry.add", entry, beforeId: target.beforeId }
      : { op: "entry.add", entry },
  );
  return actions;
}

// Day-root entries render scheduled and idea lists separately, so reordering follows that split.
function reorderableSiblingsOf(trip: Trip, entry: Entry): Entry[] {
  const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
  const day =
    entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
  const splitIdeaLists =
    day !== undefined && !isBucketDay(day) && entry.parentId === undefined;
  if (!splitIdeaLists) {
    return siblings;
  }
  const wantsIdea = entry.isIdea === true;
  return siblings.filter(
    (candidate) => (candidate.isIdea === true) === wantsIdea,
  );
}

function buildReorderEntryActions(
  trip: Trip,
  entry: Entry,
  direction: number,
): Action[] | null {
  const siblings = reorderableSiblingsOf(trip, entry);
  const index = siblings.findIndex((item) => item.id === entry.id);
  if (index === -1) {
    return null;
  }
  if (direction < 0) {
    if (index === 0) {
      return null;
    }
    const target = siblings[index - 1];
    return [
      {
        op: "entry.move",
        id: entry.id,
        dayId: entry.dayId,
        parentId: entry.parentId,
        beforeId: target.id,
      },
    ];
  }
  if (index >= siblings.length - 1) {
    return null;
  }
  const afterNext = siblings[index + 2];
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: entry.dayId,
      parentId: entry.parentId,
      beforeId: afterNext?.id,
    },
  ];
}

function buildIndentEntryActions(trip: Trip, entry: Entry): Action[] | null {
  const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
  const index = siblings.findIndex((item) => item.id === entry.id);
  if (index <= 0) {
    return null;
  }
  const prevSibling = siblings[index - 1];
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: prevSibling.dayId,
      parentId: prevSibling.id,
    },
  ];
}

function buildOutdentEntryActions(trip: Trip, entry: Entry): Action[] | null {
  if (entry.parentId === undefined) {
    return null;
  }
  const parent = findEntry(trip, entry.parentId);
  if (!parent) {
    return null;
  }
  const parentSiblings = siblingsOf(trip, parent.dayId, parent.parentId);
  const parentIndex = parentSiblings.findIndex((item) => item.id === parent.id);
  const afterParent =
    parentIndex >= 0 ? parentSiblings[parentIndex + 1] : undefined;
  return [
    {
      op: "entry.move",
      id: entry.id,
      dayId: parent.dayId,
      parentId: parent.parentId,
      beforeId: afterParent?.id,
    },
  ];
}

interface EntryDestination {
  dayId?: Id;
  parentId?: Id;
  beforeId?: Id;
  idea: IdeaMode;
  promoteNote: boolean;
  reorder?: boolean;
}

function isEntryWithin(trip: Trip, ancestorId: Id, candidateId: Id): boolean {
  if (ancestorId === candidateId) {
    return true;
  }
  return descendantEntriesOf(trip, ancestorId).some(
    (descendant) => descendant.id === candidateId,
  );
}

function siblingAfterId(
  trip: Trip,
  target: Entry,
  draggedId: Id,
): Id | undefined {
  const siblings = siblingsOf(trip, target.dayId, target.parentId);
  const index = siblings.findIndex((item) => item.id === target.id);
  if (index < 0) {
    return undefined;
  }
  for (let nextIndex = index + 1; nextIndex < siblings.length; nextIndex += 1) {
    const candidate = siblings[nextIndex];
    if (candidate.id !== draggedId) {
      return candidate.id;
    }
  }
  return undefined;
}

function buildEntryDestinationActions(
  trip: Trip,
  entry: Entry,
  destination: EntryDestination,
): Action[] | null {
  if (
    destination.dayId !== undefined &&
    findDay(trip, destination.dayId) === undefined
  ) {
    return null;
  }
  if (destination.parentId !== undefined) {
    const parent = findEntry(trip, destination.parentId);
    if (!parent) {
      return null;
    }
    if (isEntryWithin(trip, entry.id, parent.id)) {
      return null;
    }
    if ((parent.dayId ?? undefined) !== (destination.dayId ?? undefined)) {
      return null;
    }
  }
  if (destination.beforeId !== undefined) {
    if (destination.beforeId === entry.id) {
      return null;
    }
    const before = findEntry(trip, destination.beforeId);
    if (!before) {
      return null;
    }
    if (
      (before.dayId ?? undefined) !== (destination.dayId ?? undefined) ||
      (before.parentId ?? undefined) !== (destination.parentId ?? undefined)
    ) {
      return null;
    }
    if (isEntryWithin(trip, entry.id, before.id)) {
      return null;
    }
  }

  const actions: Action[] = [];
  const placementChanged =
    (entry.dayId ?? undefined) !== (destination.dayId ?? undefined) ||
    (entry.parentId ?? undefined) !== (destination.parentId ?? undefined) ||
    destination.beforeId !== undefined ||
    destination.reorder === true;
  if (placementChanged) {
    const moveAction: Extract<Action, { op: "entry.move" }> = {
      op: "entry.move",
      id: entry.id,
      dayId: destination.dayId,
      parentId: destination.parentId,
    };
    if (destination.beforeId !== undefined) {
      moveAction.beforeId = destination.beforeId;
    }
    actions.push(moveAction);
  }

  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {};
  let editChanged = false;
  if (destination.idea === "idea" && entry.isIdea !== true) {
    fields.isIdea = true;
    editChanged = true;
  }
  if (destination.idea === "scheduled" && entry.isIdea === true) {
    fields.isIdea = undefined;
    editChanged = true;
  }
  if (destination.promoteNote && entry.kind === NOTE_KIND) {
    fields.kind = VISIT_KIND;
    editChanged = true;
  }
  if (editChanged) {
    actions.push({ op: "entry.edit", id: entry.id, fields });
  }
  return actions.length > 0 ? actions : null;
}

function buildMoveEntryToDayIdeasActions(
  trip: Trip,
  entry: Entry,
  dayId: Id,
): Action[] | null {
  if (findDay(trip, dayId) === undefined) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId,
    parentId: undefined,
    idea: "idea",
    promoteNote: false,
  });
}

function buildScheduledEntryActions(
  trip: Trip,
  entry: Entry,
  dayId: Id,
): Action[] | null {
  const day = findDay(trip, dayId);
  if (day === undefined || isBucketDay(day)) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId: day.id,
    parentId: undefined,
    idea: "scheduled",
    promoteNote: true,
  });
}

function buildMoveEntryToLooseActions(
  trip: Trip,
  entry: Entry,
): Action[] | null {
  return buildEntryDestinationActions(trip, entry, {
    dayId: undefined,
    parentId: undefined,
    idea: "scheduled",
    promoteNote: false,
  });
}

function buildMakeEntryIdeaActions(trip: Trip, entry: Entry): Action[] | null {
  return buildEntryDestinationActions(trip, entry, {
    dayId: entry.dayId,
    parentId: undefined,
    idea: "idea",
    promoteNote: false,
  });
}

function buildDropActions(
  trip: Trip,
  entry: Entry,
  zone: DropZone,
  targetId: Id,
  position: DropPosition,
): Action[] | null {
  switch (zone) {
    case DROP_ZONE_ROW: {
      const target = findEntry(trip, targetId);
      if (target === undefined || target.id === entry.id) {
        return null;
      }
      const beforeId =
        position === DROP_POSITION_AFTER
          ? siblingAfterId(trip, target, entry.id)
          : target.id;
      if (beforeId === entry.id) {
        return null;
      }
      const targetDay =
        target.dayId !== undefined ? findDay(trip, target.dayId) : undefined;
      const bucketTarget = targetDay !== undefined && isBucketDay(targetDay);
      const idea: IdeaMode =
        target.parentId !== undefined
          ? "scheduled"
          : bucketTarget || target.isIdea === true
            ? "idea"
            : "scheduled";
      const promoteNote =
        target.dayId !== undefined &&
        target.parentId === undefined &&
        !bucketTarget &&
        target.isIdea !== true;
      return buildEntryDestinationActions(trip, entry, {
        dayId: target.dayId,
        parentId: target.parentId,
        beforeId,
        idea,
        promoteNote,
        reorder: true,
      });
    }
    case DROP_ZONE_DAY: {
      const day = findDay(trip, targetId);
      if (day === undefined) {
        return null;
      }
      const bucket = isBucketDay(day);
      return buildEntryDestinationActions(trip, entry, {
        dayId: day.id,
        parentId: undefined,
        idea: bucket ? "idea" : "scheduled",
        promoteNote: !bucket,
        reorder: true,
      });
    }
    case DROP_ZONE_DAY_IDEAS: {
      if (findDay(trip, targetId) === undefined) {
        return null;
      }
      return buildEntryDestinationActions(trip, entry, {
        dayId: targetId,
        parentId: undefined,
        idea: "idea",
        promoteNote: false,
        reorder: true,
      });
    }
    case DROP_ZONE_LOOSE:
      return buildEntryDestinationActions(trip, entry, {
        dayId: undefined,
        parentId: undefined,
        idea: "scheduled",
        promoteNote: false,
        reorder: true,
      });
    case DROP_ZONE_GROUP: {
      const group = findEntry(trip, targetId);
      if (
        group === undefined ||
        group.kind !== GROUP_KIND ||
        isEntryWithin(trip, entry.id, group.id)
      ) {
        return null;
      }
      return buildEntryDestinationActions(trip, entry, {
        dayId: group.dayId,
        parentId: group.id,
        idea: "scheduled",
        promoteNote: false,
        reorder: true,
      });
    }
  }
}

function buildMoveEntryToScopeActions(
  trip: Trip,
  entry: Entry,
  rawDayId: string,
): Action[] | null {
  const nextDayId = rawDayId === NO_DAY_VALUE ? undefined : rawDayId;
  if (
    (entry.dayId ?? undefined) === nextDayId &&
    entry.parentId === undefined
  ) {
    return null;
  }
  if (nextDayId === undefined) {
    return buildMoveEntryToLooseActions(trip, entry);
  }
  const targetDay = findDay(trip, nextDayId);
  if (targetDay === undefined) {
    return null;
  }
  return buildEntryDestinationActions(trip, entry, {
    dayId: nextDayId,
    parentId: undefined,
    idea: "unchanged",
    promoteNote: !isBucketDay(targetDay) && entry.kind === NOTE_KIND,
  });
}

function buildMoveDayActions(
  trip: Trip,
  dayId: Id,
  direction: number,
): Action[] | null {
  const index = trip.days.findIndex((day) => day.id === dayId);
  if (index === -1) {
    return null;
  }
  if (direction < 0) {
    if (index === 0) {
      return null;
    }
    return [{ op: "day.move", id: dayId, beforeId: trip.days[index - 1].id }];
  }
  if (index >= trip.days.length - 1) {
    return null;
  }
  const afterNext = trip.days[index + 2];
  return [{ op: "day.move", id: dayId, beforeId: afterNext?.id }];
}

function costDeltaForOption(
  trip: Trip,
  child: Entry,
  active: Entry | undefined,
): { label: string; isCheaper: boolean; isPricier: boolean } | null {
  if (active === undefined || child.id === active.id) {
    return null;
  }
  // Compare only when both options carry a cost, never treating an empty side as zero.
  if (child.costMinor === undefined || active.costMinor === undefined) {
    return null;
  }
  const childResolved = resolveEntryCost(trip, child);
  const activeResolved = resolveEntryCost(trip, active);
  if (childResolved.baseMinor === null) {
    return {
      label: `${MISSING_FX_RATE_PREFIX}${childResolved.currency}${MISSING_FX_RATE_SUFFIX}`,
      isCheaper: false,
      isPricier: false,
    };
  }
  if (activeResolved.baseMinor === null) {
    return {
      label: `${MISSING_FX_RATE_PREFIX}${activeResolved.currency}${MISSING_FX_RATE_SUFFIX}`,
      isCheaper: false,
      isPricier: false,
    };
  }
  const delta = childResolved.baseMinor - activeResolved.baseMinor;
  if (delta === 0) {
    return null;
  }
  const formatted = formatCost(trip, Math.abs(delta));
  return {
    label:
      delta > 0 ? `+${formatted} vs selected` : `-${formatted} vs selected`,
    isCheaper: delta < 0,
    isPricier: delta > 0,
  };
}

function resolveScope(
  trip: Trip,
  scopeId: string,
):
  | { kind: "all" }
  | { kind: "day"; day: Day }
  | { kind: "entry"; entry: Entry; day?: Day } {
  if (scopeId === "") {
    return { kind: "all" };
  }
  const day = findDay(trip, scopeId);
  if (day !== undefined) {
    return { kind: "day", day };
  }
  const entry = findEntry(trip, scopeId);
  if (entry !== undefined) {
    const parentDay = entry.dayId ? findDay(trip, entry.dayId) : undefined;
    return { kind: "entry", entry, day: parentDay };
  }
  return { kind: "all" };
}

function isEntryInScope(
  trip: Trip,
  scope: ReturnType<typeof resolveScope>,
  entry: Entry,
): boolean {
  if (scope.kind === "all") {
    return true;
  }
  if (scope.kind === "day") {
    return entry.dayId === scope.day.id;
  }
  let current: Entry | undefined = entry;
  const seen = new Set<Id>();
  while (current !== undefined && !seen.has(current.id)) {
    if (current.id === scope.entry.id) {
      return true;
    }
    seen.add(current.id);
    current =
      current.parentId !== undefined
        ? findEntry(trip, current.parentId)
        : undefined;
  }
  return false;
}

function applySuggestionToDraft(
  trip: Trip,
  draft: CaptureDraft,
  kind: Suggestion["kind"],
  value: string,
): CaptureDraft {
  const next: CaptureDraft = {
    ...draft,
    dismissed: draft.dismissed.includes(kind)
      ? draft.dismissed
      : [...draft.dismissed, kind],
  };
  switch (kind) {
    case "time":
      return { ...next, time: value };
    case "softTime":
      return { ...next, softTime: value };
    case "duration": {
      const minutes = Number(value);
      return Number.isSafeInteger(minutes) && minutes > 0
        ? { ...next, durationMin: minutes }
        : next;
    }
    case "cost": {
      const [currencyRaw, amountRaw = ""] = value.split("|");
      const currency = currencyRaw || trip.currency;
      const parsed = parseCostMinor(amountRaw, currency);
      return parsed.value !== undefined
        ? { ...next, costMinor: parsed.value, costCurrency: currency }
        : next;
    }
    case "booked":
      return { ...next, booked: true };
    case "hedge":
      return { ...next, asGroup: true };
  }
}

function buildEntrySuggestionActions(
  trip: Trip,
  entry: Entry,
  kind: Suggestion["kind"],
  value: string,
): Action[] | null {
  switch (kind) {
    case "time":
      return [
        {
          op: "entry.edit",
          id: entry.id,
          fields:
            entry.kind === NOTE_KIND
              ? { time: value, kind: VISIT_KIND }
              : { time: value },
        },
      ];
    case "softTime":
      return [{ op: "entry.edit", id: entry.id, fields: { softTime: value } }];
    case "duration": {
      const minutes = Number(value);
      if (!Number.isSafeInteger(minutes) || minutes <= 0) {
        return null;
      }
      return [
        { op: "entry.edit", id: entry.id, fields: { durationMin: minutes } },
      ];
    }
    case "cost": {
      const [currencyRaw, amountRaw = ""] = value.split("|");
      const currency = currencyRaw || trip.currency;
      const parsed = parseCostMinor(amountRaw, currency);
      if (parsed.value === undefined) {
        return null;
      }
      return [
        {
          op: "entry.edit",
          id: entry.id,
          fields: { costMinor: parsed.value, costCurrency: currency },
        },
      ];
    }
    case "booked":
      return [{ op: "entry.edit", id: entry.id, fields: { booked: true } }];
    case "hedge": {
      // Wrap an entry inside a new option group so the user can compare alternatives.
      const forbidden = usedIds(trip);
      const groupId = allocateId(forbidden);
      const altId = allocateId(forbidden);
      const siblings = siblingsOf(trip, entry.dayId, entry.parentId);
      const index = siblings.findIndex((item) => item.id === entry.id);
      const nextSibling = index >= 0 ? siblings[index + 1] : undefined;
      const group: Entry = {
        id: groupId,
        kind: GROUP_KIND,
        title: `${entry.title} options`,
        activeOptionId: entry.id,
      };
      if (entry.dayId !== undefined) {
        group.dayId = entry.dayId;
      }
      if (entry.parentId !== undefined) {
        group.parentId = entry.parentId;
      }
      const alternative: Entry = {
        id: altId,
        kind: NOTE_KIND,
        title: "Alternative plan",
        parentId: groupId,
      };
      if (entry.dayId !== undefined) {
        alternative.dayId = entry.dayId;
      }
      return [
        nextSibling !== undefined
          ? { op: "entry.add", entry: group, beforeId: nextSibling.id }
          : { op: "entry.add", entry: group },
        {
          op: "entry.move",
          id: entry.id,
          dayId: entry.dayId,
          parentId: groupId,
        },
        { op: "entry.add", entry: alternative },
      ];
    }
  }
}

// Reconciles a committed inline entry title with place, smart time, duration, and date fields.
function reconcileEntryTitleFields(
  trip: Trip,
  entry: Entry,
  title: string,
  referenceDate: Date,
): {
  fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">>;
  changed: boolean;
} {
  const trimmed = title.trim();
  if (trimmed === "") {
    return { fields: {}, changed: false };
  }
  const result = reconcileLivingLineEdit(entry, trimmed, trip.places, {
    referenceDate,
    inlinePlaceShown:
      initialEditableLineText(entry, trip.places) !== entry.title,
  });
  return { fields: result.fields, changed: result.changed };
}

function entryEditActionFromValues(
  trip: Trip,
  id: string,
  title: string,
  note: string,
): Action | null {
  const entry = findEntry(trip, id);
  if (entry === undefined) {
    return null;
  }
  const titleResult = reconcileEntryTitleFields(trip, entry, title, new Date());
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
    ...titleResult.fields,
  };
  let changed = titleResult.changed;
  const nextNote = note.trim();
  if (nextNote !== (entry.note ?? "").trim()) {
    fields.note = nextNote === "" ? undefined : nextNote;
    changed = true;
  }
  return changed ? { op: "entry.edit", id: entry.id, fields } : null;
}

function dayEditActionFromTitle(
  trip: Trip,
  id: string,
  title: string,
): Action | null {
  const day = findDay(trip, id);
  const nextTitle = title.trim();
  if (day === undefined || nextTitle === "" || nextTitle === day.title) {
    return null;
  }
  return { op: "day.edit", id: day.id, fields: { title: nextTitle } };
}

function buildPendingCommitActions(
  trip: Trip,
  model: LivingOutlineModel,
): Action[] {
  const actions: Action[] = [];
  const pendingEntry = model.pendingEntryCommit;

  // Flush an inline entry title/note edit captured when the input lost focus.
  if (pendingEntry !== null) {
    const action = entryEditActionFromValues(
      trip,
      pendingEntry.id,
      pendingEntry.title,
      pendingEntry.note,
    );
    if (action !== null) {
      actions.push(action);
    }
  }

  // Flush an inline day title edit captured when the input lost focus.
  const pendingDay = model.pendingDayCommit;
  if (pendingDay !== null) {
    const action = dayEditActionFromTitle(
      trip,
      pendingDay.id,
      pendingDay.title,
    );
    if (action !== null) {
      actions.push(action);
    }
  }

  return actions;
}

// Commits whichever inline title/note editor is still open (used when a title click skips blur).
function buildActiveEditActions(
  trip: Trip,
  model: LivingOutlineModel,
): Action[] {
  const actions: Action[] = [];
  if (model.editingEntry !== null) {
    const action = entryEditActionFromValues(
      trip,
      model.editingEntry.id,
      model.editingEntry.title,
      model.editingEntry.note,
    );
    if (action !== null) {
      actions.push(action);
    }
  }
  if (model.editingDay !== null) {
    const action = dayEditActionFromTitle(
      trip,
      model.editingDay.id,
      model.editingDay.title,
    );
    if (action !== null) {
      actions.push(action);
    }
  }
  return actions;
}

function modelAfterPendingFlush(model: LivingOutlineModel): LivingOutlineModel {
  const pendingDay = model.pendingDayCommit;
  return {
    ...model,
    pendingDayCommit: null,
    pendingEntryCommit: null,
    editingDay:
      pendingDay !== null && model.editingDay?.id === pendingDay.id
        ? null
        : model.editingDay,
  };
}

// Closes whichever row action strip is open without touching other model fields.
function modelWithActionsClosed(model: LivingOutlineModel): LivingOutlineModel {
  if (model.openActionsEntryId === "") {
    return model;
  }
  return { ...model, openActionsEntryId: "" };
}

function entryWithPendingEdit(
  entry: Entry,
  pending: PendingEntryCommit,
): Entry {
  const next: Entry = { ...entry };
  const nextTitle = pending.title.trim();
  if (nextTitle !== "" && nextTitle !== entry.title) {
    next.title = nextTitle;
  }
  const nextNote = pending.note.trim();
  if (nextNote !== (entry.note ?? "").trim()) {
    if (nextNote === "") {
      delete next.note;
    } else {
      next.note = nextNote;
    }
  }
  return next;
}

function dayMarginalia(
  trip: Trip,
  day: Day,
): { text: string; warnings: string[] } {
  if (isBucketDay(day)) {
    const count = trip.entries.filter(
      (entry) =>
        entry.dayId === day.id &&
        entry.kind !== GROUP_KIND &&
        isActiveEntry(trip, entry),
    ).length;
    return {
      text: count === 1 ? "1 item" : `${count} items`,
      warnings: [],
    };
  }
  const summary = daySummary(trip, day.id);
  let stopCount = 0;
  let noteCount = 0;
  for (const entry of trip.entries) {
    if (
      entry.dayId !== day.id ||
      entry.isIdea === true ||
      !isActiveEntry(trip, entry)
    ) {
      continue;
    }
    // Option-group containers are not stops themselves; their active option is counted below.
    if (entry.kind === GROUP_KIND) {
      continue;
    }
    if (entry.kind === NOTE_KIND) {
      noteCount += 1;
      continue;
    }
    stopCount += 1;
  }
  const parts: string[] = [];
  parts.push(stopCount === 1 ? "1 stop" : `${stopCount} stops`);
  if (noteCount > 0) {
    parts.push(noteCount === 1 ? "1 note" : `${noteCount} notes`);
  }
  if (summary.ideaCount > 0) {
    parts.push(
      summary.ideaCount === 1 ? "1 idea" : `${summary.ideaCount} ideas`,
    );
  }
  const dur = formatDuration(summary.durationMin);
  if (dur !== "") {
    parts.push(`~${dur}`);
  }
  const totalMinor = summary.bookedMinor + summary.plannedMinor;
  if (totalMinor > 0) {
    parts.push(formatCost(trip, totalMinor));
  }
  return { text: parts.join(" · "), warnings: summary.warnings };
}

function mapUrlChipLabel(parsed: ParsedMapUrl): string {
  if (parsed.label) {
    return `Pin ${parsed.label}`;
  }
  return `Pin ${formatCoords(parsed.lat, parsed.lon)}`;
}

const LivingOutlineDefinition = Html.component({
  name: "LivingOutline",
  props: LivingOutlineProps,
  model: LivingOutlineModelSchema,
  message: LivingOutlineMessage,
  events: LivingOutlineEvents,
}).make({
  init: () => emptyModel(),
  onPropsChange: (props, previous) => {
    if (props.trip.id !== previous.trip.id) {
      return LivingOutlineMessage.ResetForTrip();
    }
    if (props.selectedId !== previous.selectedId) {
      return props.selectedId === ""
        ? undefined
        : LivingOutlineMessage.RevealSelected({ id: props.selectedId });
    }
    if (
      props.trip.days !== previous.trip.days ||
      props.trip.entries !== previous.trip.entries
    ) {
      return LivingOutlineMessage.ClearedStaleRefs();
    }
    if (props.scopeId !== previous.scopeId) {
      return LivingOutlineMessage.ScopeChanged();
    }
    return undefined;
  },
  update: {
    ResetForTrip: ($) => $.set(emptyModel()),

    ClearedStaleRefs: ($) => {
      const trip = $.props.trip;
      const model = $.model;
      let changed = false;
      let collapsedDayIds = model.collapsedDayIds;
      let collapsedDayIdeaIds = model.collapsedDayIdeaIds;
      let openEmptyIdeaDayIds = model.openEmptyIdeaDayIds;
      let expandedGapDayIds = model.expandedGapDayIds;
      let dropHover = model.dropHover;
      let pendingRevealId = model.pendingRevealId;
      let openActionsEntryId = model.openActionsEntryId;
      const validDayIds = new Set(trip.days.map((day) => day.id));
      const validEntryIds = new Set(trip.entries.map((entry) => entry.id));

      const filteredCollapsed = collapsedDayIds.filter((id) =>
        validDayIds.has(id),
      );
      if (filteredCollapsed.length !== collapsedDayIds.length) {
        collapsedDayIds = filteredCollapsed;
        changed = true;
      }

      const filteredIdeaCollapsed = collapsedDayIdeaIds.filter((id) =>
        validDayIds.has(id),
      );
      if (filteredIdeaCollapsed.length !== collapsedDayIdeaIds.length) {
        collapsedDayIdeaIds = filteredIdeaCollapsed;
        changed = true;
      }

      const filteredOpenEmptyIdeas = openEmptyIdeaDayIds.filter((id) =>
        validDayIds.has(id),
      );
      if (filteredOpenEmptyIdeas.length !== openEmptyIdeaDayIds.length) {
        openEmptyIdeaDayIds = filteredOpenEmptyIdeas;
        changed = true;
      }

      const filteredGapDays = expandedGapDayIds.filter((id) =>
        validDayIds.has(id),
      );
      if (filteredGapDays.length !== expandedGapDayIds.length) {
        expandedGapDayIds = filteredGapDays;
        changed = true;
      }

      if (openActionsEntryId !== "" && !validEntryIds.has(openActionsEntryId)) {
        openActionsEntryId = "";
        changed = true;
      }

      if (dropHover !== null) {
        dropHover = null;
        changed = true;
      }

      if (pendingRevealId !== "" && !validEntryIds.has(pendingRevealId)) {
        pendingRevealId = "";
        changed = true;
      }

      let editingDay = model.editingDay;
      if (editingDay !== null && !validDayIds.has(editingDay.id)) {
        editingDay = null;
        changed = true;
      }

      let editingEntry = model.editingEntry;
      if (editingEntry !== null && !validEntryIds.has(editingEntry.id)) {
        editingEntry = null;
        changed = true;
      }

      let pendingEntryCommit = model.pendingEntryCommit;
      if (
        pendingEntryCommit !== null &&
        !validEntryIds.has(pendingEntryCommit.id)
      ) {
        pendingEntryCommit = null;
        changed = true;
      }

      let pendingDayCommit = model.pendingDayCommit;
      if (pendingDayCommit !== null && !validDayIds.has(pendingDayCommit.id)) {
        pendingDayCommit = null;
        changed = true;
      }

      let confirmDeleteDayId = model.confirmDeleteDayId;
      if (confirmDeleteDayId !== "" && !validDayIds.has(confirmDeleteDayId)) {
        confirmDeleteDayId = "";
        changed = true;
      }

      let confirmDeleteEntryId = model.confirmDeleteEntryId;
      if (
        confirmDeleteEntryId !== "" &&
        !validEntryIds.has(confirmDeleteEntryId)
      ) {
        confirmDeleteEntryId = "";
        changed = true;
      }

      let openOptionGroupId = model.openOptionGroupId;
      if (openOptionGroupId !== "" && !validEntryIds.has(openOptionGroupId)) {
        openOptionGroupId = "";
        changed = true;
      }

      let siblingAfterEntryId = model.siblingAfterEntryId;
      if (
        siblingAfterEntryId !== "" &&
        !validEntryIds.has(siblingAfterEntryId)
      ) {
        siblingAfterEntryId = "";
        changed = true;
      }

      if (!changed) {
        return model;
      }
      return $.set({
        ...model,
        collapsedDayIds,
        collapsedDayIdeaIds,
        openEmptyIdeaDayIds,
        expandedGapDayIds,
        dropHover,
        pendingRevealId,
        openActionsEntryId,
        editingDay,
        editingEntry,
        pendingDayCommit,
        pendingEntryCommit,
        confirmDeleteDayId,
        confirmDeleteEntryId,
        openOptionGroupId,
        siblingAfterEntryId,
      });
    },

    BlurredDayTitle: ($) => {
      const editing = $.model.editingDay;
      if (editing === null) {
        return $.model;
      }
      const day = findDay($.props.trip, editing.id);
      const trimmed = editing.title.trim();
      const cleared = $.set({
        ...$.model,
        editingDay: null,
        pendingDayCommit:
          $.model.pendingDayCommit?.id === editing.id
            ? null
            : $.model.pendingDayCommit,
      });
      if (!day || trimmed === "" || trimmed === day.title) {
        return cleared;
      }
      return cleared.emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.edit", id: day.id, fields: { title: trimmed } }],
        }),
      );
    },

    LeftDayHead: ($, { dayId }) => {
      const editing = $.model.editingDay;
      if (editing === null || editing.id !== dayId) {
        return $.model;
      }
      const pending = { id: editing.id, title: editing.title };
      const actions = buildPendingCommitActions($.props.trip, {
        ...$.model,
        pendingDayCommit: pending,
      });
      const nextModel = {
        ...modelAfterPendingFlush({
          ...$.model,
          pendingDayCommit: pending,
        }),
        editingDay: null,
      };
      const step = $.set(nextModel);
      return actions.length > 0
        ? step.emit(LivingOutlineEvents.Commit({ actions }))
        : step;
    },

    ClickedJumpDay: ($, { dayId }) => {
      const model = $.model;
      const scope = resolveScope($.props.trip, $.props.scopeId);
      const nextModel = model.collapsedDayIds.includes(dayId)
        ? {
            ...model,
            collapsedDayIds: model.collapsedDayIds.filter((id) => id !== dayId),
          }
        : model;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const flushed = {
        ...modelAfterPendingFlush(nextModel),
        collapsedDayIds: nextModel.collapsedDayIds,
      };
      if (
        scope.kind !== "all" &&
        (scope.kind !== "day" || scope.day.id !== dayId)
      ) {
        let step = $.set(flushed).emit(
          LivingOutlineEvents.Scope({ id: dayId }),
        );
        if (pendingActions.length > 0) {
          step = step.emit(
            LivingOutlineEvents.Commit({ actions: pendingActions }),
          );
        }
        return step;
      }
      let step = $.set(flushed);
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(
        HtmlCommand.scrollIntoView(SectionRef.at(dayId), silent, {
          block: "start",
          behavior: "smooth",
        }),
      );
    },

    ClickedToggleDay: ($, { dayId }) => {
      const collapsed = $.model.collapsedDayIds;
      const next = collapsed.includes(dayId)
        ? collapsed.filter((id) => id !== dayId)
        : [...collapsed, dayId];
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        collapsedDayIds: next,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClickedToggleDayIdeas: ($, { dayId }) => {
      const hasIdeas = $.props.trip.entries.some(
        (entry) =>
          entry.dayId === dayId &&
          entry.parentId === undefined &&
          entry.isIdea === true,
      );
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      if (!hasIdeas) {
        const open = $.model.openEmptyIdeaDayIds;
        const opening = !open.includes(dayId);
        const next = opening
          ? [...open, dayId]
          : open.filter((id) => id !== dayId);
        let step = $.set({
          ...modelAfterPendingFlush($.model),
          openEmptyIdeaDayIds: next,
        });
        if (pendingActions.length > 0) {
          step = step.emit(
            LivingOutlineEvents.Commit({ actions: pendingActions }),
          );
        }
        return opening
          ? step.run(
              HtmlCommand.focus(
                CaptureInputRef.at(`${DAY_IDEAS_ZONE_PREFIX}${dayId}`),
                silent,
              ),
            )
          : step;
      }
      const collapsed = $.model.collapsedDayIdeaIds;
      const next = collapsed.includes(dayId)
        ? collapsed.filter((id) => id !== dayId)
        : [...collapsed, dayId];
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        collapsedDayIdeaIds: next,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    RevealSelected: ($, { id }) => {
      const trip = $.props.trip;
      const entry = findEntry(trip, id);
      if (entry === undefined) {
        return $.model;
      }
      const dayId = entry.dayId;
      const collapsedDayIds =
        dayId !== undefined
          ? $.model.collapsedDayIds.filter((candidate) => candidate !== dayId)
          : $.model.collapsedDayIds;
      const collapsedDayIdeaIds =
        dayId !== undefined && entry.isIdea === true
          ? $.model.collapsedDayIdeaIds.filter(
              (candidate) => candidate !== dayId,
            )
          : $.model.collapsedDayIdeaIds;
      const inboxExpanded = dayId === undefined ? true : $.model.inboxExpanded;
      const scope = resolveScope(trip, $.props.scopeId);
      const nextModel: LivingOutlineModel = {
        ...$.model,
        collapsedDayIds,
        collapsedDayIdeaIds,
        inboxExpanded,
        pendingRevealId: "",
      };
      if (!isEntryInScope(trip, scope, entry)) {
        return $.set({ ...nextModel, pendingRevealId: id }).emit(
          LivingOutlineEvents.Scope({ id: "" }),
        );
      }
      return $.set(nextModel).run(
        HtmlCommand.scrollIntoView(EntryRowRef.at(entry.id), silent, {
          behavior: SCROLL_BEHAVIOR_SMOOTH,
          block: SCROLL_BLOCK_CENTER,
        }),
      );
    },

    ScopeChanged: ($) => {
      const pendingId = $.model.pendingRevealId;
      if (pendingId === "") {
        return $.model;
      }
      const trip = $.props.trip;
      const entry = findEntry(trip, pendingId);
      if (entry === undefined) {
        return $.set({ ...$.model, pendingRevealId: "" });
      }
      const dayId = entry.dayId;
      const nextModel: LivingOutlineModel = {
        ...$.model,
        collapsedDayIds:
          dayId !== undefined
            ? $.model.collapsedDayIds.filter((candidate) => candidate !== dayId)
            : $.model.collapsedDayIds,
        collapsedDayIdeaIds:
          dayId !== undefined && entry.isIdea === true
            ? $.model.collapsedDayIdeaIds.filter(
                (candidate) => candidate !== dayId,
              )
            : $.model.collapsedDayIdeaIds,
        inboxExpanded: dayId === undefined ? true : $.model.inboxExpanded,
        pendingRevealId: "",
      };
      return $.set(nextModel).run(
        HtmlCommand.scrollIntoView(EntryRowRef.at(entry.id), silent, {
          behavior: SCROLL_BEHAVIOR_SMOOTH,
          block: SCROLL_BLOCK_CENTER,
        }),
      );
    },

    ClickedScope: ($, { id }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set(modelAfterPendingFlush($.model)).emit(
        LivingOutlineEvents.Scope({ id }),
      );
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClickedOpenInboxCapture: ($) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        inboxExpanded: true,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(
        HtmlCommand.focus(CaptureInputRef.at(INBOX_ZONE), silent),
      );
    },

    StartedEditDayTitle: ($, { dayId, title }) => {
      const activeActions = buildActiveEditActions($.props.trip, $.model);
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const flushActions = [...activeActions, ...pendingActions];
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        editingDay: { id: dayId, title },
        editingEntry: null,
        popover: InlinePopoverSchema.None(),
      });
      if (flushActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: flushActions }));
      }
      return step.run(HtmlCommand.focus(DayTitleInputRef.at(dayId), silent));
    },

    UpdatedEditDayTitle: ($, { title }) => {
      if ($.model.editingDay === null) {
        return $.model;
      }
      return $.set({
        ...$.model,
        editingDay: { ...$.model.editingDay, title },
        pendingDayCommit:
          $.model.pendingDayCommit?.id === $.model.editingDay.id
            ? null
            : $.model.pendingDayCommit,
      });
    },

    CommittedEditDayTitle: ($) => {
      const editing = $.model.editingDay;
      if (editing === null) {
        return $.model;
      }
      const day = findDay($.props.trip, editing.id);
      const trimmed = editing.title.trim();
      const cleared = $.set({
        ...$.model,
        editingDay: null,
        pendingDayCommit:
          $.model.pendingDayCommit?.id === editing.id
            ? null
            : $.model.pendingDayCommit,
      });
      if (!day || trimmed === "" || trimmed === day.title) {
        return cleared;
      }
      return cleared.emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.edit", id: day.id, fields: { title: trimmed } }],
        }),
      );
    },

    CanceledEditDayTitle: ($) => {
      const editing = $.model.editingDay;
      return $.set({
        ...$.model,
        editingDay: null,
        pendingDayCommit:
          editing !== null && $.model.pendingDayCommit?.id === editing.id
            ? null
            : $.model.pendingDayCommit,
      });
    },

    OpenedDayPopover: ($, { dayId }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      if (
        $.model.popover._tag === "Day" &&
        $.model.popover.data.dayId === dayId
      ) {
        let step = $.set({
          ...modelAfterPendingFlush($.model),
          popover: InlinePopoverSchema.None(),
        });
        if (pendingActions.length > 0) {
          step = step.emit(
            LivingOutlineEvents.Commit({ actions: pendingActions }),
          );
        }
        return step;
      }
      const day = findDay($.props.trip, dayId);
      if (!day) {
        return $.model;
      }
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.Day({
          data: {
            dayId,
            date: day.date ?? "",
            flex: day.flex ?? "",
            note: day.note ?? "",
          },
        }),
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(
        HtmlCommand.focus(PopoverInputRef.at(`day:${dayId}`), silent),
      );
    },

    UpdatedDayPopover: ($, { field, value }) => {
      if ($.model.popover._tag !== "Day") {
        return $.model;
      }
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Day({
          data: { ...$.model.popover.data, [field]: value },
        }),
      });
    },

    SubmittedDayPopover: ($) => {
      if ($.model.popover._tag !== "Day") {
        return $.model;
      }
      const data = $.model.popover.data;
      const day = findDay($.props.trip, data.dayId);
      if (!day) {
        return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
      }
      const fields: Partial<Omit<Day, "id">> = {
        date: data.date.trim() || undefined,
        flex: data.flex.trim() || undefined,
        note: data.note.trim() || undefined,
      };
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      }).emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.edit", id: day.id, fields }, ...pendingActions],
        }),
      );
    },

    ClickedMoveDay: ($, { dayId, direction }) => {
      const actions = buildMoveDayActions($.props.trip, dayId, direction);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    RequestedDeleteDay: ($, { dayId }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        confirmDeleteDayId: dayId,
        confirmDeleteEntryId: "",
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    CanceledDeleteDay: ($) => $.set({ ...$.model, confirmDeleteDayId: "" }),

    ConfirmedDeleteDay: ($, { dayId }) =>
      $.set({ ...$.model, confirmDeleteDayId: "" }).emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "day.delete", id: dayId }],
        }),
      ),

    ClickedAddDay: ($) => {
      const forbidden = usedIds($.props.trip);
      const id = allocateId(forbidden);
      const nextNum =
        $.props.trip.days.filter((day) => !isBucketDay(day)).length + 1;
      const title = `Day ${nextNum}`;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        editingDay: { id, title },
      })
        .emit(
          LivingOutlineEvents.Commit({
            actions: [{ op: "day.add", day: { id, title } }, ...pendingActions],
          }),
        )
        .run(HtmlCommand.focus(DayTitleInputRef.at(id), silent));
    },

    ClickedAddBucket: ($) => {
      const forbidden = usedIds($.props.trip);
      const id = allocateId(forbidden);
      const title = DEFAULT_BUCKET_TITLE;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        editingDay: { id, title },
      })
        .emit(
          LivingOutlineEvents.Commit({
            actions: [
              { op: "day.add", day: { id, title, kind: BUCKET_KIND } },
              ...pendingActions,
            ],
          }),
        )
        .run(HtmlCommand.focus(DayTitleInputRef.at(id), silent));
    },

    ClickedAddGroup: ($, { dayId }) => {
      const forbidden = usedIds($.props.trip);
      const groupId = allocateId(forbidden);
      const resolvedDayId =
        dayId !== NO_DAY_VALUE && findDay($.props.trip, dayId) !== undefined
          ? dayId
          : undefined;
      const entry: Entry = {
        id: groupId,
        kind: GROUP_KIND,
        title: DEFAULT_GROUP_TITLE,
      };
      if (resolvedDayId !== undefined) {
        entry.dayId = resolvedDayId;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        editingEntry: {
          id: groupId,
          title: entry.title,
          note: "",
          cursor: entry.title.length,
        },
        openOptionGroupId: groupId,
      })
        .emit(LivingOutlineEvents.Select({ id: groupId }))
        .emit(
          LivingOutlineEvents.Commit({
            actions: [{ op: "entry.add", entry }, ...pendingActions],
          }),
        )
        .run(HtmlCommand.focus(EntryTitleInputRef.at(groupId), silent));
    },

    ClickedSelectEntry: ($, { id }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set(modelAfterPendingFlush($.model)).emit(
        LivingOutlineEvents.Select({ id }),
      );
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClickedToggleEntryActions: ($, { id }) => {
      if (findEntry($.props.trip, id) === undefined) {
        return $.model;
      }
      const nextOpen = $.model.openActionsEntryId === id ? "" : id;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        openActionsEntryId: nextOpen,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClosedEntryActions: ($) => {
      if ($.model.openActionsEntryId === "") {
        return $.model;
      }
      return $.set({ ...$.model, openActionsEntryId: "" });
    },

    ClickedToggleDayGaps: ($, { dayId }) => {
      if (findDay($.props.trip, dayId) === undefined) {
        return $.model;
      }
      const expanded = $.model.expandedGapDayIds;
      const nextExpanded = expanded.includes(dayId)
        ? expanded.filter((id) => id !== dayId)
        : [...expanded, dayId];
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        expandedGapDayIds: nextExpanded,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClickedGapQuickAction: ($, { dayId, action, entryId }) => {
      const trip = $.props.trip;
      const day = findDay(trip, dayId);
      if (day === undefined || isBucketDay(day)) {
        return $.model;
      }
      let actions: Action[] | null = null;
      if (action === GAP_ACTION_MARK_BOOKED) {
        const targetId =
          entryId !== "" && findEntry(trip, entryId) !== undefined
            ? entryId
            : unbookedEntryIdForDay(trip, day.id);
        if (targetId === "") {
          return $.model;
        }
        actions = [
          { op: "entry.edit", id: targetId, fields: { booked: true } },
        ];
      }
      if (action === GAP_ACTION_ADD_STAY || action === GAP_ACTION_ADD_LEG) {
        const forbidden = usedIds(trip);
        const entry: Entry = {
          id: allocateId(forbidden),
          kind: action === GAP_ACTION_ADD_STAY ? "stay" : "leg",
          title:
            action === GAP_ACTION_ADD_STAY
              ? DEFAULT_STAY_TITLE
              : DEFAULT_LEG_TITLE,
          dayId: day.id,
        };
        actions = [{ op: "entry.add", entry }];
      }
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions(trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    StartedEditEntry: ($, { id, cursor }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const activeActions = buildActiveEditActions($.props.trip, $.model);
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const flushActions = [...activeActions, ...pendingActions];
      const editableTitle = initialEditableLineText(entry, $.props.trip.places);
      const startCursor =
        cursor === undefined
          ? editableTitle.length
          : Math.max(0, Math.min(editableTitle.length, cursor));
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        editingDay: null,
        editingEntry: {
          id: entry.id,
          title: editableTitle,
          note: entry.note ?? "",
          cursor: startCursor,
        },
        confirmDeleteEntryId: "",
      }).emit(LivingOutlineEvents.Select({ id: entry.id }));
      if (flushActions.length > 0) {
        step = step.emit(LivingOutlineEvents.Commit({ actions: flushActions }));
      }
      return step
        .run(HtmlCommand.focus(EntryTitleInputRef.at(entry.id), silent))
        .run(
          HtmlCommand.select(EntryTitleInputRef.at(entry.id), silent, {
            start: startCursor,
          }),
        );
    },

    UpdatedEntryTitle: ($, { id, title, cursor }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const nextNote =
        $.model.editingEntry?.id === id
          ? $.model.editingEntry.note
          : (entry.note ?? "");
      const updated = syncAtState(
        $.props.trip,
        {
          ...$.model,
          editingEntry: { id, title, note: nextNote, cursor },
          pendingEntryCommit:
            $.model.pendingEntryCommit?.id === id
              ? null
              : $.model.pendingEntryCommit,
        },
        `${ENTRY_SOURCE_PREFIX}${id}`,
        title,
        cursor,
      );
      return $.set(updated);
    },

    UpdatedEntryNote: ($, { id, note }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const currentTitle =
        $.model.editingEntry?.id === id
          ? $.model.editingEntry.title
          : entry.title;
      const currentCursor =
        $.model.editingEntry?.id === id
          ? $.model.editingEntry.cursor
          : currentTitle.length;
      return $.set({
        ...$.model,
        editingEntry: { id, title: currentTitle, note, cursor: currentCursor },
        pendingEntryCommit:
          $.model.pendingEntryCommit?.id === id
            ? null
            : $.model.pendingEntryCommit,
      });
    },

    CommittedEntryTitle: ($, { id, openSiblingAfter }) => {
      const entry = findEntry($.props.trip, id);
      const editing = $.model.editingEntry;
      if (!entry) {
        return $.set({ ...$.model, editingEntry: null, at: null });
      }
      const nextTitle =
        editing !== null && editing.id === id
          ? editing.title.trim()
          : entry.title;
      const reconciled =
        nextTitle !== ""
          ? reconcileEntryTitleFields(
              $.props.trip,
              entry,
              nextTitle,
              new Date(),
            )
          : { fields: {}, changed: false };
      const shouldCommit = nextTitle !== "" && reconciled.changed;
      const clearPending =
        $.model.pendingEntryCommit?.id === id
          ? null
          : $.model.pendingEntryCommit;

      let nextModel: LivingOutlineModel = {
        ...$.model,
        editingEntry: openSiblingAfter ? null : $.model.editingEntry,
        pendingEntryCommit: clearPending,
        at:
          openSiblingAfter &&
          $.model.at?.source === `${ENTRY_SOURCE_PREFIX}${id}`
            ? null
            : $.model.at,
      };
      if (openSiblingAfter) {
        const zone = `${AFTER_ZONE_PREFIX}${id}`;
        nextModel = setDraft(
          { ...nextModel, siblingAfterEntryId: id },
          zone,
          emptyDraft(),
        );
      }

      if (!shouldCommit && !openSiblingAfter) {
        return clearPending === $.model.pendingEntryCommit
          ? $.model
          : $.set(nextModel);
      }
      const chain = $.set(nextModel);
      const withCommit = shouldCommit
        ? chain.emit(
            LivingOutlineEvents.Commit({
              actions: [{ op: "entry.edit", id, fields: reconciled.fields }],
            }),
          )
        : chain;

      if (openSiblingAfter) {
        return withCommit.run(
          HtmlCommand.focus(
            CaptureInputRef.at(`${AFTER_ZONE_PREFIX}${id}`),
            silent,
          ),
        );
      }
      return withCommit;
    },

    CommittedEntryNote: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      const editing = $.model.editingEntry;
      if (!entry || editing === null || editing.id !== id) {
        return $.model;
      }
      const trimmed = editing.note.trim();
      const previous = (entry.note ?? "").trim();
      const clearPending =
        $.model.pendingEntryCommit?.id === id
          ? null
          : $.model.pendingEntryCommit;
      if (trimmed === previous) {
        return clearPending === $.model.pendingEntryCommit
          ? $.model
          : $.set({ ...$.model, pendingEntryCommit: clearPending });
      }
      return $.set({ ...$.model, pendingEntryCommit: clearPending }).emit(
        LivingOutlineEvents.Commit({
          actions: [
            {
              op: "entry.edit",
              id,
              fields: { note: trimmed === "" ? undefined : trimmed },
            },
          ],
        }),
      );
    },

    CanceledEditEntry: ($) => {
      const editing = $.model.editingEntry;
      return $.set({
        ...$.model,
        editingEntry: null,
        pendingEntryCommit:
          editing !== null && $.model.pendingEntryCommit?.id === editing.id
            ? null
            : $.model.pendingEntryCommit,
        at:
          $.model.at?.source.startsWith(ENTRY_SOURCE_PREFIX) === true
            ? null
            : $.model.at,
      });
    },

    LeftEntryRow: ($, { id }) => {
      const source = `${ENTRY_SOURCE_PREFIX}${id}`;
      const editing = $.model.editingEntry;
      const closeAt = $.model.at?.source === source;
      const clearPending =
        $.model.pendingEntryCommit?.id === id
          ? null
          : $.model.pendingEntryCommit;
      if (editing === null || editing.id !== id) {
        if (!closeAt) {
          return clearPending === $.model.pendingEntryCommit
            ? $.model
            : $.set({ ...$.model, pendingEntryCommit: clearPending });
        }
        return $.set({
          ...$.model,
          pendingEntryCommit: clearPending,
          at: null,
        });
      }
      const entry = findEntry($.props.trip, id);
      const nextModel: LivingOutlineModel = {
        ...$.model,
        editingEntry: null,
        pendingEntryCommit: clearPending,
        at: closeAt ? null : $.model.at,
      };
      if (!entry) {
        return $.set(nextModel);
      }
      const titleResult = reconcileEntryTitleFields(
        $.props.trip,
        entry,
        editing.title,
        new Date(),
      );
      const nextNote = editing.note.trim();
      const prevNote = (entry.note ?? "").trim();
      const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
        ...titleResult.fields,
      };
      let changed = titleResult.changed;
      if (nextNote !== prevNote) {
        fields.note = nextNote === "" ? undefined : nextNote;
        changed = true;
      }
      if (!changed) {
        return $.set(nextModel);
      }
      return $.set(nextModel).emit(
        LivingOutlineEvents.Commit({
          actions: [{ op: "entry.edit", id, fields }],
        }),
      );
    },

    PressedEntryTitleKey: ($, { id, key, shift, alt }) => {
      const source = `${ENTRY_SOURCE_PREFIX}${id}`;
      const at = $.model.at;
      const atOpen = at !== null && at.source === source;

      if (key === KEY_ESCAPE) {
        if (atOpen) {
          return $.set({ ...$.model, at: null });
        }
        return $.set({
          ...$.model,
          editingEntry: null,
          pendingEntryCommit:
            $.model.pendingEntryCommit?.id === id
              ? null
              : $.model.pendingEntryCommit,
        });
      }

      if (atOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
        const { results } = atResultsFor($.props.trip, at, source);
        if (results.length === 0) {
          return $.model;
        }
        const step = key === KEY_ARROW_DOWN ? 1 : -1;
        const current =
          at.activeIndex >= 0 && at.activeIndex < results.length
            ? at.activeIndex
            : key === KEY_ARROW_DOWN
              ? -1
              : 0;
        const nextIndex = (current + step + results.length) % results.length;
        return $.set({ ...$.model, at: { ...at, activeIndex: nextIndex } });
      }

      if (key === KEY_ENTER) {
        if (atOpen) {
          const picked = pickedAtResult($.props.trip, at, source);
          if (picked !== undefined) {
            const outcome = resolvePickedAtOption(
              $.props.trip,
              $.model,
              source,
              picked,
            );
            const step = $.set(outcome.nextModel);
            const emitted = outcome.actions
              ? step.emit(
                  LivingOutlineEvents.Commit({ actions: outcome.actions }),
                )
              : step;
            return outcome.focusEntryId
              ? emitted.run(
                  HtmlCommand.focus(
                    EntryTitleInputRef.at(outcome.focusEntryId),
                    silent,
                  ),
                )
              : outcome.focusCaptureZone
                ? emitted.run(
                    HtmlCommand.focus(
                      CaptureInputRef.at(outcome.focusCaptureZone),
                      silent,
                    ),
                  )
                : emitted;
          }
        }
        // Commit title and spawn a sibling capture right below the row.
        const entry = findEntry($.props.trip, id);
        if (!entry) {
          return $.model;
        }
        const editing = $.model.editingEntry;
        const nextTitle =
          editing !== null && editing.id === id ? editing.title : entry.title;
        const nextNote =
          editing !== null && editing.id === id
            ? editing.note
            : (entry.note ?? "");
        const editAction = entryEditActionFromValues(
          $.props.trip,
          id,
          nextTitle,
          nextNote,
        );
        const zone = `${AFTER_ZONE_PREFIX}${id}`;
        const nextModel = setDraft(
          {
            ...$.model,
            editingEntry: null,
            pendingEntryCommit:
              $.model.pendingEntryCommit?.id === id
                ? null
                : $.model.pendingEntryCommit,
            siblingAfterEntryId: id,
            at: null,
          },
          zone,
          emptyDraft(),
        );
        const chain = $.set(nextModel);
        const withCommit =
          editAction !== null
            ? chain.emit(LivingOutlineEvents.Commit({ actions: [editAction] }))
            : chain;
        return withCommit.run(
          HtmlCommand.focus(CaptureInputRef.at(zone), silent),
        );
      }

      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }

      if (key === KEY_TAB) {
        const actions = shift
          ? buildOutdentEntryActions($.props.trip, entry)
          : buildIndentEntryActions($.props.trip, entry);
        if (actions === null) {
          return $.model;
        }
        return $.set(modelWithActionsClosed($.model)).emit(
          LivingOutlineEvents.Commit({ actions }),
        );
      }

      if (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)) {
        const direction = key === KEY_ARROW_UP ? MOVE_UP : MOVE_DOWN;
        const actions = buildReorderEntryActions(
          $.props.trip,
          entry,
          direction,
        );
        if (actions === null) {
          return $.model;
        }
        return $.set(modelWithActionsClosed($.model)).emit(
          LivingOutlineEvents.Commit({ actions }),
        );
      }

      return $.model;
    },

    ClickedSelectOption: ($, { groupId, optionId }) => {
      // Switching away from a booked option stays non-blocking; the host announces the undo notice.
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(modelWithActionsClosed(modelAfterPendingFlush($.model)))
        .emit(LivingOutlineEvents.Select({ id: optionId }))
        .emit(
          LivingOutlineEvents.Commit({
            actions: [
              {
                op: "entry.edit",
                id: groupId,
                fields: { activeOptionId: optionId },
              },
              ...pendingActions,
            ],
          }),
        );
    },

    ClickedOpenOptionCapture: ($, { groupId }) => {
      const zone = `${OPTION_ZONE_PREFIX}${groupId}`;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        openOptionGroupId: groupId,
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    },

    ClickedToggleBooked: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [
            {
              op: "entry.edit",
              id,
              fields: { booked: entry.booked === true ? false : true },
            },
            ...pendingActions,
          ],
        }),
      );
    },

    ClickedClearPlace: ($, { id }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [
            { op: "entry.edit", id, fields: { placeId: undefined } },
            ...pendingActions,
          ],
        }),
      );
    },

    ChangedMoveEntry: ($, { id, dayId }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildMoveEntryToScopeActions($.props.trip, entry, dayId);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    MovedToDayIdeas: ($, { id, dayId }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildMoveEntryToDayIdeasActions(
        $.props.trip,
        entry,
        dayId,
      );
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    ScheduledEntry: ($, { id, dayId }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const targetDayId = dayId === NO_DAY_VALUE ? entry.dayId : dayId;
      if (targetDayId === undefined) {
        return $.model;
      }
      const actions = buildScheduledEntryActions(
        $.props.trip,
        entry,
        targetDayId,
      );
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    MovedToLoose: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildMoveEntryToLooseActions($.props.trip, entry);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    MadeEntryIdea: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildMakeEntryIdeaActions($.props.trip, entry);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    DraggedOverDropTarget: ($, { zone, targetId, position }) => {
      const current = $.model.dropHover;
      if (
        current !== null &&
        current.zone === zone &&
        current.targetId === targetId &&
        current.position === position
      ) {
        return $.model;
      }
      return $.set({
        ...$.model,
        dropHover: { zone, targetId, position },
      });
    },

    DragLeftDropTarget: ($, { zone, targetId }) => {
      const current = $.model.dropHover;
      if (
        current === null ||
        current.zone !== zone ||
        current.targetId !== targetId
      ) {
        return $.model;
      }
      return $.set({ ...$.model, dropHover: null });
    },

    DroppedOnTarget: ($, { id, zone, targetId, position }) => {
      const trip = $.props.trip;
      const entry = findEntry(trip, id);
      const cleared = {
        ...modelAfterPendingFlush($.model),
        dropHover: null,
      };
      if (!entry) {
        return $.set(cleared);
      }
      const actions = buildDropActions(trip, entry, zone, targetId, position);
      if (actions === null) {
        return $.set(cleared);
      }
      const pendingActions = buildPendingCommitActions(trip, $.model);
      return $.set(cleared).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    DragEnded: ($) =>
      $.model.dropHover === null
        ? $.model
        : $.set({ ...$.model, dropHover: null }),

    ClickedInspect: ($, { entry }) => {
      const pending = $.model.pendingEntryCommit;
      const editing = $.model.editingEntry;
      const active: PendingEntryCommit | null =
        pending !== null && pending.id === entry.id
          ? pending
          : editing !== null && editing.id === entry.id
            ? { id: editing.id, title: editing.title, note: editing.note }
            : null;
      const inspected =
        active === null ? entry : entryWithPendingEdit(entry, active);
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const nextModel = {
        ...modelWithActionsClosed(modelAfterPendingFlush($.model)),
        editingEntry:
          $.model.editingEntry?.id === entry.id ? null : $.model.editingEntry,
      };
      let step = $.set(nextModel)
        .emit(LivingOutlineEvents.Select({ id: entry.id }))
        .emit(LivingOutlineEvents.Inspect({ entry: inspected }));
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    ClickedReorderEntry: ($, { id, direction }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildReorderEntryActions($.props.trip, entry, direction);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    ClickedIndentEntry: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildIndentEntryActions($.props.trip, entry);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    ClickedOutdentEntry: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      if (!entry) {
        return $.model;
      }
      const actions = buildOutdentEntryActions($.props.trip, entry);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    RequestedDeleteEntry: ($, { id }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        confirmDeleteEntryId: id,
        confirmDeleteDayId: "",
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    CanceledDeleteEntry: ($) => $.set({ ...$.model, confirmDeleteEntryId: "" }),

    ConfirmedDeleteEntry: ($, { id }) => {
      const entry = findEntry($.props.trip, id);
      const deleteActions: Action[] = [];
      // Deleting an option group removes its options too instead of orphaning them as plain notes.
      if (entry !== undefined && entry.kind === GROUP_KIND) {
        for (const descendant of descendantEntriesOf($.props.trip, id)) {
          deleteActions.push({ op: "entry.delete", id: descendant.id });
        }
      }
      deleteActions.push({ op: "entry.delete", id });
      return $.set({
        ...modelWithActionsClosed(modelAfterPendingFlush($.model)),
        confirmDeleteEntryId: "",
        editingEntry:
          $.model.editingEntry?.id === id ? null : $.model.editingEntry,
      }).emit(
        LivingOutlineEvents.Commit({
          actions: deleteActions,
        }),
      );
    },

    OpenedTimePopover: ($, { entryId }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      if (
        $.model.popover._tag === "Time" &&
        $.model.popover.data.entryId === entryId
      ) {
        let step = $.set({
          ...modelAfterPendingFlush($.model),
          popover: InlinePopoverSchema.None(),
        });
        if (pendingActions.length > 0) {
          step = step.emit(
            LivingOutlineEvents.Commit({ actions: pendingActions }),
          );
        }
        return step;
      }
      const entry = findEntry($.props.trip, entryId);
      if (!entry) {
        return $.model;
      }
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.Time({
          data: {
            entryId,
            time: entry.time ?? "",
            softTime:
              entry.softTime !== undefined && entry.softTime !== ""
                ? normalizeSoftTime(entry.softTime)
                : "",
            duration:
              entry.durationMin !== undefined ? String(entry.durationMin) : "",
            error: "",
          },
        }),
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(
        HtmlCommand.focus(PopoverInputRef.at(`time:${entryId}`), silent),
      );
    },

    UpdatedTimePopover: ($, { field, value }) => {
      if ($.model.popover._tag !== "Time") {
        return $.model;
      }
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Time({
          data: { ...$.model.popover.data, [field]: value, error: "" },
        }),
      });
    },

    SubmittedTimePopover: ($) => {
      if ($.model.popover._tag !== "Time") {
        return $.model;
      }
      const data = $.model.popover.data;
      const time = data.time.trim();
      if (time !== "" && !TIME_PATTERN.test(time)) {
        return $.set({
          ...$.model,
          popover: InlinePopoverSchema.Time({
            data: { ...data, error: "Use HH:mm format (e.g. 14:30)." },
          }),
        });
      }
      const durationRaw = data.duration.trim();
      let durationMin: number | undefined;
      if (durationRaw !== "") {
        const parsed = Number(durationRaw);
        if (!Number.isSafeInteger(parsed) || parsed < 0) {
          return $.set({
            ...$.model,
            popover: InlinePopoverSchema.Time({
              data: { ...data, error: "Duration must be whole minutes." },
            }),
          });
        }
        durationMin = parsed;
      }
      const entry = findEntry($.props.trip, data.entryId);
      if (!entry) {
        return $.set({ ...$.model, popover: InlinePopoverSchema.None() });
      }
      const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {
        time: time === "" ? undefined : time,
        softTime:
          data.softTime.trim() === "" ? undefined : data.softTime.trim(),
        durationMin,
      };
      if (time !== "" && entry.kind === NOTE_KIND) {
        fields.kind = VISIT_KIND;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      }).emit(
        LivingOutlineEvents.Commit({
          actions: [
            { op: "entry.edit", id: entry.id, fields },
            ...pendingActions,
          ],
        }),
      );
    },

    OpenedCostPopover: ($, { entryId }) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      if (
        $.model.popover._tag === "Cost" &&
        $.model.popover.data.entryId === entryId
      ) {
        let step = $.set({
          ...modelAfterPendingFlush($.model),
          popover: InlinePopoverSchema.None(),
        });
        if (pendingActions.length > 0) {
          step = step.emit(
            LivingOutlineEvents.Commit({ actions: pendingActions }),
          );
        }
        return step;
      }
      const entry = findEntry($.props.trip, entryId);
      if (!entry) {
        return $.model;
      }
      const raw =
        entry.costMinor !== undefined
          ? costInput(entry.costMinor, $.props.trip.currency)
          : "";
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.Cost({
          data: { entryId, raw, error: "" },
        }),
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(
        HtmlCommand.focus(PopoverInputRef.at(`cost:${entryId}`), silent),
      );
    },

    UpdatedCostPopover: ($, { raw }) => {
      if ($.model.popover._tag !== "Cost") {
        return $.model;
      }
      return $.set({
        ...$.model,
        popover: InlinePopoverSchema.Cost({
          data: { ...$.model.popover.data, raw, error: "" },
        }),
      });
    },

    SubmittedCostPopover: ($) => {
      if ($.model.popover._tag !== "Cost") {
        return $.model;
      }
      const data = $.model.popover.data;
      const parsed = parseCostMinor(data.raw, $.props.trip.currency);
      if (parsed.error !== undefined) {
        return $.set({
          ...$.model,
          popover: InlinePopoverSchema.Cost({
            data: { ...data, error: parsed.error },
          }),
        });
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      }).emit(
        LivingOutlineEvents.Commit({
          actions: [
            {
              op: "entry.edit",
              id: data.entryId,
              fields: { costMinor: parsed.value },
            },
            ...pendingActions,
          ],
        }),
      );
    },

    ClosedPopover: ($) => {
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set({
        ...modelAfterPendingFlush($.model),
        popover: InlinePopoverSchema.None(),
      });
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step;
    },

    UpdatedCapture: ($, { zone, text, cursor }) => {
      const current = draftOf($.model, zone);
      const nextDraft: CaptureDraft = { ...current, text, cursor };
      const withDraft: LivingOutlineModel = {
        ...setDraft($.model, zone, nextDraft),
        slashIndex: NO_SLASH_INDEX,
        slashDismissed: false,
      };
      const synced = syncAtState(
        $.props.trip,
        withDraft,
        `${CAPTURE_SOURCE_PREFIX}${zone}`,
        text,
        cursor,
      );
      return $.set(synced);
    },

    PressedCaptureKey: ($, { zone, key }) => {
      const source = `${CAPTURE_SOURCE_PREFIX}${zone}`;
      const at = $.model.at;
      const atOpen = at !== null && at.source === source;
      const draft = draftOf($.model, zone);
      const slash = $.model.slashDismissed
        ? null
        : detectSlashQuery(draft.text, draft.cursor);
      const slashCommands =
        slash !== null
          ? filterCommands(slash.query, { hasTrip: true, slashOnly: true })
          : [];
      const slashOpen = slash !== null && slashCommands.length > 0;

      if (key === KEY_ESCAPE) {
        if (atOpen) {
          return $.set({ ...$.model, at: null });
        }
        if (slash !== null) {
          return $.set({
            ...$.model,
            slashDismissed: true,
            slashIndex: NO_SLASH_INDEX,
          });
        }
        if (zone.startsWith(AFTER_ZONE_PREFIX)) {
          return $.set(
            removeDraft({ ...$.model, siblingAfterEntryId: "" }, zone),
          );
        }
        return $.model;
      }

      if (
        key === KEY_BACKSPACE &&
        draft.text === "" &&
        zone.startsWith(AFTER_ZONE_PREFIX)
      ) {
        const prevEntryId = zone.slice(AFTER_ZONE_PREFIX.length);
        const prevEntry = findEntry($.props.trip, prevEntryId);
        const cleared = removeDraft(
          { ...$.model, siblingAfterEntryId: "" },
          zone,
        );
        if (!prevEntry) {
          return $.set(cleared);
        }
        return $.set({
          ...cleared,
          editingEntry: {
            id: prevEntry.id,
            title: prevEntry.title,
            note: prevEntry.note ?? "",
            cursor: prevEntry.title.length,
          },
        }).run(HtmlCommand.focus(EntryTitleInputRef.at(prevEntry.id), silent));
      }

      if (atOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
        const { results } = atResultsFor($.props.trip, at, source);
        if (results.length === 0) {
          return $.model;
        }
        const step = key === KEY_ARROW_DOWN ? 1 : -1;
        const current =
          at.activeIndex >= 0 && at.activeIndex < results.length
            ? at.activeIndex
            : key === KEY_ARROW_DOWN
              ? -1
              : 0;
        const nextIndex = (current + step + results.length) % results.length;
        return $.set({ ...$.model, at: { ...at, activeIndex: nextIndex } });
      }

      if (slashOpen && (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP)) {
        const step = key === KEY_ARROW_DOWN ? 1 : -1;
        const current =
          $.model.slashIndex >= 0 && $.model.slashIndex < slashCommands.length
            ? $.model.slashIndex
            : key === KEY_ARROW_DOWN
              ? -1
              : 0;
        const nextIndex =
          (current + step + slashCommands.length) % slashCommands.length;
        return $.set({ ...$.model, slashIndex: nextIndex });
      }

      if (key === KEY_ENTER) {
        if (atOpen) {
          const picked = pickedAtResult($.props.trip, at, source);
          if (picked !== undefined) {
            const outcome = resolvePickedAtOption(
              $.props.trip,
              $.model,
              source,
              picked,
            );
            const pendingActions = buildPendingCommitActions(
              $.props.trip,
              $.model,
            );
            const flushed = modelAfterPendingFlush($.model);
            const nextModel = {
              ...outcome.nextModel,
              pendingEntryCommit: flushed.pendingEntryCommit,
              pendingDayCommit: flushed.pendingDayCommit,
              editingDay: flushed.editingDay,
            };
            const actions = outcome.actions
              ? [...outcome.actions, ...pendingActions]
              : pendingActions;
            const step = $.set(nextModel);
            const emitted =
              actions.length > 0
                ? step.emit(LivingOutlineEvents.Commit({ actions }))
                : step;
            return outcome.focusEntryId
              ? emitted.run(
                  HtmlCommand.focus(
                    EntryTitleInputRef.at(outcome.focusEntryId),
                    silent,
                  ),
                )
              : outcome.focusCaptureZone
                ? emitted.run(
                    HtmlCommand.focus(
                      CaptureInputRef.at(outcome.focusCaptureZone),
                      silent,
                    ),
                  )
                : emitted;
          }
        }
        if (slash !== null) {
          if (slashCommands.length === 0) {
            return $.model;
          }
          const activeIndex =
            $.model.slashIndex >= 0 && $.model.slashIndex < slashCommands.length
              ? $.model.slashIndex
              : 0;
          const picked = slashCommands[activeIndex];
          const nextModel = draftWithSlashRemoved($.model, zone, slash);
          return $.set(nextModel)
            .emit(LivingOutlineEvents.RunCommand({ id: picked.id }))
            .run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
        }
        const actions = buildCaptureActions($.props.trip, zone, draft);
        if (actions === null) {
          return $.model;
        }
        const pendingActions = buildPendingCommitActions($.props.trip, $.model);
        const cleared = setDraft(
          {
            ...modelAfterPendingFlush($.model),
            at: atOpen ? null : $.model.at,
            siblingAfterEntryId: zone.startsWith(AFTER_ZONE_PREFIX)
              ? ""
              : $.model.siblingAfterEntryId,
          },
          zone,
          emptyDraft(),
        );
        return $.set(cleared).emit(
          LivingOutlineEvents.Commit({
            actions: [...actions, ...pendingActions],
          }),
        );
      }

      return $.model;
    },

    HoveredSlashOption: ($, { index }) => {
      if ($.model.slashIndex === index) {
        return $.model;
      }
      return $.set({ ...$.model, slashIndex: index });
    },

    PickedSlashCommand: ($, { zone, id }) => {
      const draft = draftOf($.model, zone);
      const slash = detectSlashQuery(draft.text, draft.cursor);
      if (slash === null) {
        return $.model;
      }
      const nextModel = draftWithSlashRemoved($.model, zone, slash);
      return $.set(nextModel)
        .emit(LivingOutlineEvents.RunCommand({ id }))
        .run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    },

    SubmittedCapture: ($, { zone }) => {
      const draft = draftOf($.model, zone);
      const actions = buildCaptureActions($.props.trip, zone, draft);
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const cleared = setDraft(
        {
          ...modelAfterPendingFlush($.model),
          at:
            $.model.at?.source === `${CAPTURE_SOURCE_PREFIX}${zone}`
              ? null
              : $.model.at,
          siblingAfterEntryId: zone.startsWith(AFTER_ZONE_PREFIX)
            ? ""
            : $.model.siblingAfterEntryId,
        },
        zone,
        emptyDraft(),
      );
      return $.set(cleared).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    ToggledCaptureSmartToken: ($, { zone, key }) => {
      const draft = draftOf($.model, zone);
      const currentKeys = draft.dismissedTokenKeys ?? [];
      const nextKeys = currentKeys.includes(key)
        ? currentKeys.filter((candidate) => candidate !== key)
        : [...currentKeys, key];
      const next: CaptureDraft = { ...draft, dismissedTokenKeys: nextKeys };
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set(setDraft(modelAfterPendingFlush($.model), zone, next));
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    },

    ClearedCapturePlace: ($, { zone }) => {
      const draft = draftOf($.model, zone);
      return $.set(
        setDraft($.model, zone, {
          ...draft,
          placeId: "",
          pendingPlace: null,
        }),
      );
    },

    AppliedCaptureSuggestion: ($, { zone, kind, value }) => {
      const draft = draftOf($.model, zone);
      const next = applySuggestionToDraft($.props.trip, draft, kind, value);
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set(setDraft(modelAfterPendingFlush($.model), zone, next));
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    },

    AppliedEntrySuggestion: ($, { entryId, kind, value }) => {
      const entry = findEntry($.props.trip, entryId);
      if (!entry) {
        return $.model;
      }
      const actions = buildEntrySuggestionActions(
        $.props.trip,
        entry,
        kind,
        value,
      );
      if (actions === null) {
        return $.model;
      }
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set(
        modelWithActionsClosed(modelAfterPendingFlush($.model)),
      ).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    AppliedMapUrlToCapture: ($, { zone }) => {
      const draft = draftOf($.model, zone);
      const parsed = parseMapUrl(draft.text);
      if (parsed === null) {
        return $.model;
      }
      const label = parsed.label ?? formatCoords(parsed.lat, parsed.lon);
      const cleaned = stripUrlOrCoords(draft.text);
      const nextText = cleaned !== "" ? cleaned : label;
      const pendingPlace: PendingPlace = {
        name: label,
        address: "",
        lat: parsed.lat,
        lon: parsed.lon,
      };
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      let step = $.set(
        setDraft(modelAfterPendingFlush($.model), zone, {
          ...draft,
          text: nextText,
          cursor: nextText.length,
          placeId: "",
          pendingPlace,
        }),
      );
      if (pendingActions.length > 0) {
        step = step.emit(
          LivingOutlineEvents.Commit({ actions: pendingActions }),
        );
      }
      return step.run(HtmlCommand.focus(CaptureInputRef.at(zone), silent));
    },

    AppliedMapUrlToEntry: ($, { entryId }) => {
      const entry = findEntry($.props.trip, entryId);
      if (!entry) {
        return $.model;
      }
      const editingText =
        $.model.editingEntry?.id === entryId
          ? $.model.editingEntry.title
          : entry.title;
      const parsed = parseMapUrl(editingText);
      if (parsed === null) {
        return $.model;
      }
      const label = parsed.label ?? formatCoords(parsed.lat, parsed.lon);
      const cleaned = stripUrlOrCoords(editingText);
      const nextTitle = cleaned !== "" ? cleaned : label;
      const forbidden = usedIds($.props.trip);
      const placeId = allocateId(forbidden);
      const actions: Action[] = [
        {
          op: "place.add",
          place: {
            id: placeId,
            name: label,
            lat: parsed.lat,
            lon: parsed.lon,
          },
        },
        {
          op: "entry.edit",
          id: entry.id,
          fields: {
            title: nextTitle,
            placeId,
            kind: entry.kind === NOTE_KIND ? VISIT_KIND : entry.kind,
          },
        },
      ];
      const nextEditing =
        $.model.editingEntry?.id === entryId
          ? {
              ...$.model.editingEntry,
              title: nextTitle,
              cursor: nextTitle.length,
            }
          : $.model.editingEntry;
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      return $.set({
        ...modelAfterPendingFlush($.model),
        editingEntry: nextEditing,
      }).emit(
        LivingOutlineEvents.Commit({
          actions: [...actions, ...pendingActions],
        }),
      );
    },

    HoveredAtOption: ($, { index }) => {
      if ($.model.at === null || $.model.at.activeIndex === index) {
        return $.model;
      }
      return $.set({ ...$.model, at: { ...$.model.at, activeIndex: index } });
    },

    PickedAtOption: ($, { source, result }) => {
      const outcome = resolvePickedAtOption(
        $.props.trip,
        $.model,
        source,
        result,
      );
      const pendingActions = buildPendingCommitActions($.props.trip, $.model);
      const flushed = modelAfterPendingFlush($.model);
      const nextModel = {
        ...outcome.nextModel,
        pendingEntryCommit: flushed.pendingEntryCommit,
        pendingDayCommit: flushed.pendingDayCommit,
        editingDay: flushed.editingDay,
      };
      const step = $.set(nextModel);
      const actions = outcome.actions
        ? [...outcome.actions, ...pendingActions]
        : pendingActions;
      const emitted =
        actions.length > 0
          ? step.emit(LivingOutlineEvents.Commit({ actions }))
          : step;
      return outcome.focusEntryId
        ? emitted.run(
            HtmlCommand.focus(
              EntryTitleInputRef.at(outcome.focusEntryId),
              silent,
            ),
          )
        : outcome.focusCaptureZone
          ? emitted.run(
              HtmlCommand.focus(
                CaptureInputRef.at(outcome.focusCaptureZone),
                silent,
              ),
            )
          : emitted;
    },

    RequestedPhotonSearch: ($, { source }) => {
      const at = $.model.at;
      if (at === null || at.source !== source) {
        return $.model;
      }
      const query = at.query.trim();
      if (query === "") {
        return $.model;
      }
      if (at.remote._tag === "Loading" && at.remote.query === query) {
        return $.model;
      }
      return $.set({
        ...$.model,
        at: { ...at, remote: RemoteStateSchema.Loading({ query }) },
      }).run(SearchPhoton.make({ query }));
    },

    SucceededPhoton: ($, { query, results }) => {
      const at = $.model.at;
      if (
        at === null ||
        at.remote._tag !== "Loading" ||
        at.remote.query !== query
      ) {
        return $.model;
      }
      return $.set({
        ...$.model,
        at: {
          ...at,
          remote: RemoteStateSchema.Loaded({ query, results }),
        },
      });
    },

    FailedPhoton: ($, { query, message }) => {
      const at = $.model.at;
      if (
        at === null ||
        at.remote._tag !== "Loading" ||
        at.remote.query !== query
      ) {
        return $.model;
      }
      return $.set({
        ...$.model,
        at: {
          ...at,
          remote: RemoteStateSchema.Failed({ query, message }),
        },
      });
    },

    ClosedAtMenu: ($, { source }) => {
      if ($.model.at === null || $.model.at.source !== source) {
        return $.model;
      }
      return $.set({ ...$.model, at: null });
    },
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const selectedId = h.props.selectedId;
    const scope = resolveScope(trip, h.props.scopeId);
    const gapFilter: GapFilterValue = h.props.gapFilter ?? GAP_FILTER_ALL;
    const gapFilterActive = gapFilter !== GAP_FILTER_ALL;
    const gapFilterCache = new Map<
      Id,
      { matches: boolean; entryIds: Set<Id> }
    >();
    const gapInfoForDay = (dayId: Id) => {
      const cached = gapFilterCache.get(dayId);
      if (cached !== undefined) {
        return cached;
      }
      const info = gapFilterInfoForDay(trip, dayId, gapFilter);
      gapFilterCache.set(dayId, info);
      return info;
    };
    const entryMatchesGapFilter = (entry: Entry): boolean => {
      if (!gapFilterActive) {
        return true;
      }
      const dayId = entry.dayId;
      if (dayId === undefined) {
        return false;
      }
      const info = gapInfoForDay(dayId);
      if (!info.matches || info.entryIds.size === 0) {
        return false;
      }
      if (info.entryIds.has(entry.id)) {
        return true;
      }
      return descendantEntriesOf(trip, entry.id).some((child) =>
        info.entryIds.has(child.id),
      );
    };
    const dayMatchesGapFilter = (day: Day): boolean =>
      !gapFilterActive || gapInfoForDay(day.id).matches;
    const startedEditAtPointer = (entryId: Id, x: number, y: number) => {
      const cursor = caretOffsetAtPoint(x, y);
      if (cursor === null) {
        return LivingOutlineMessage.StartedEditEntry({ id: entryId });
      }
      return LivingOutlineMessage.StartedEditEntry({ id: entryId, cursor });
    };
    const budget = tripBudget(trip);
    const tripWarningList = warnings(trip);
    const dayLabels = computeDayLabels(trip);
    const normalDays = trip.days.filter((day) => !isBucketDay(day));
    const dayChoiceOptions = () =>
      normalDays.map((day) =>
        h.option
          .key(day.id)
          .attr("value", day.id)
          .children(dayLabelFor(dayLabels, day).chipLabel),
      );
    const dropPositionAt = (y: number, height: number): DropPosition =>
      height > 0 && y >= height / 2
        ? DROP_POSITION_AFTER
        : DROP_POSITION_BEFORE;

    const renderChevronIcon = () =>
      h.svg
        .attrs({
          width: "14",
          height: "14",
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
        })
        .class("wb-out__chevron-svg")
        .children(
          h.path.attrs({
            d: "M4 6l4 4 4-4",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          }),
        );

    const renderAtMenu = (source: string, inRow: boolean) => {
      const at = model.at;
      if (at === null || at.source !== source) {
        return null;
      }
      const { results, loading, loaded, error } = atResultsFor(
        trip,
        at,
        source,
      );
      const queryTrimmed = at.query.trim();

      return h.div
        .class("wb-out__at-menu", inRow && "wb-out__at-menu--row")
        .attr("role", "listbox")
        .attr("aria-label", "Place suggestions")
        .children(
          results.length > 0
            ? h.ul.class("wb-out__at-list").children(
                results.map((result, index) => {
                  const isActive = index === at.activeIndex;
                  return h.li
                    .key(result.id)
                    .attr("role", "option")
                    .attr("aria-selected", isActive ? "true" : "false")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("wb-out__at-option", isActive && "is-active")
                        // Keep focus in the input so focusout cannot remove the popup before click.
                        .on("pointerdown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on("mousedown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on(
                          "click",
                          LivingOutlineMessage.PickedAtOption({
                            source,
                            result,
                          }),
                        )
                        .on("pointerenter", ({ pointerType }) =>
                          pointerType === "mouse"
                            ? LivingOutlineMessage.HoveredAtOption({ index })
                            : undefined,
                        )
                        .children(
                          h.span
                            .class("wb-out__at-text")
                            .children(
                              h.span
                                .class("wb-out__at-name")
                                .children(result.name),
                              result.address !== "" &&
                                h.span
                                  .class("wb-out__at-addr")
                                  .children(result.address),
                            ),
                          h.span
                            .class("wb-out__at-origin")
                            .children(
                              result.origin === "local" ? "Saved" : "Photon",
                            ),
                        ),
                    );
                }),
              )
            : null,
          loading
            ? h.p
                .class("wb-out__at-status")
                .attr("role", "status")
                .children("Searching nearby…")
            : null,
          error !== null
            ? h.p
                .class("wb-out__at-error")
                .attr("role", "alert")
                .children(error)
            : null,
          !loading && error === null && results.length === 0
            ? h.p
                .class("wb-out__at-status")
                .children(
                  queryTrimmed === ""
                    ? "Type a place name (saved + online search)."
                    : loaded
                      ? `No nearby matches for “${queryTrimmed}”.`
                      : `No saved places match “${queryTrimmed}”.`,
                )
            : null,
          h.div.class("wb-out__at-foot").children(
            h.span.children(
              "via ",
              h.a
                .attr("href", photonAttributionUrl())
                .attr("target", "_blank")
                .attr("rel", "noreferrer noopener")
                .children("Photon"),
            ),
            queryTrimmed !== "" && !loading
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__at-search-btn")
                  .on("pointerdown", () => undefined, {
                    preventDefault: "always",
                  })
                  .on("mousedown", () => undefined, {
                    preventDefault: "always",
                  })
                  .on(
                    "click",
                    LivingOutlineMessage.RequestedPhotonSearch({ source }),
                  )
                  .children("Search Photon online")
              : null,
          ),
        );
    };

    const renderSmartTokenChip = (zone: string, token: SmartToken) =>
      h.button
        .key(`smart:${zone}:${token.key}`)
        .attr("type", "button")
        .class(
          "wb-out__smart-token",
          token.dismissed && "is-dismissed",
          token.confidence === "ambiguous" && "is-ambiguous",
        )
        .attr("aria-pressed", token.dismissed ? "false" : "true")
        .attr(
          "title",
          token.dismissed
            ? `Re-enable “${token.raw}”`
            : `Dismiss “${token.raw}”`,
        )
        .attr(
          "aria-label",
          token.dismissed
            ? `Re-enable smart token ${token.raw}`
            : `Dismiss smart token ${token.raw}`,
        )
        .on(
          "click",
          LivingOutlineMessage.ToggledCaptureSmartToken({
            zone,
            key: token.key,
          }),
        )
        .children(token.label);

    const renderCaptureRow = (
      zone: string,
      placeholder: string,
      extraClass?: string,
    ) => {
      const draft = draftOf(model, zone);
      const source = `${CAPTURE_SOURCE_PREFIX}${zone}`;
      const linkedPlace =
        draft.placeId !== "" ? findPlace(trip, draft.placeId) : undefined;
      const placeLabel = draft.pendingPlace?.name ?? linkedPlace?.name ?? "";
      const mapParsed = parseMapUrl(draft.text);
      const inlineCost = parseInlineCost(draft.text);
      const smart = smartForDraft(draft);
      const suggestions = filteredSuggestionsForDraft(
        draft,
        trip.currency,
        smart,
      );
      const draftClashes = draftClashesFor(trip, zone, draft, smart);
      const slash = detectSlashQuery(draft.text, draft.cursor);
      const slashMenuOpen = slash !== null && !model.slashDismissed;
      const slashCommands = slashMenuOpen
        ? filterCommands(slash.query, { hasTrip: true, slashOnly: true })
        : [];
      const slashHasCommands = slashCommands.length > 0;
      const activeSlashIndex = slashHasCommands
        ? model.slashIndex >= 0 && model.slashIndex < slashCommands.length
          ? model.slashIndex
          : 0
        : NO_SLASH_INDEX;

      const renderSlashMenu = () => {
        if (!slashMenuOpen) {
          return null;
        }
        return h.div
          .class("wb-out__slash-menu")
          .attr("role", "listbox")
          .attr("aria-label", SLASH_MENU_LABEL)
          .children(
            slashHasCommands
              ? h.ul.class("wb-out__slash-list").children(
                  slashCommands.map((command, index) => {
                    const isActive = index === activeSlashIndex;
                    return h.li
                      .key(`slash:${zone}:${command.id}`)
                      .attr("role", "option")
                      .attr("aria-selected", isActive ? "true" : "false")
                      .children(
                        h.button
                          .attr("type", "button")
                          .class(
                            "wb-out__slash-option",
                            isActive && "is-active",
                          )
                          // Keep focus in the input so focusout cannot remove the popup before click.
                          .on("pointerdown", () => undefined, {
                            preventDefault: "always",
                          })
                          .on("mousedown", () => undefined, {
                            preventDefault: "always",
                          })
                          .on(
                            "click",
                            LivingOutlineMessage.PickedSlashCommand({
                              zone,
                              id: command.id,
                            }),
                          )
                          .on("pointerenter", ({ pointerType }) =>
                            pointerType === "mouse"
                              ? LivingOutlineMessage.HoveredSlashOption({
                                  index,
                                })
                              : undefined,
                          )
                          .children(
                            h.span
                              .class("wb-out__slash-emoji")
                              .attr("aria-hidden", "true")
                              .children(command.emoji),
                            h.span
                              .class("wb-out__slash-text")
                              .children(
                                h.span
                                  .class("wb-out__slash-title")
                                  .children(command.title),
                                h.span
                                  .class("wb-out__slash-sub")
                                  .children(command.subtitle),
                              ),
                            command.shortcut !== undefined
                              ? h.span
                                  .class("wb-out__slash-shortcut")
                                  .children(command.shortcut)
                              : null,
                          ),
                      );
                  }),
                )
              : h.p.class("wb-out__slash-empty").children(SLASH_EMPTY_LABEL),
          );
      };

      // Mirrors @Place mentions and inline time tokens pixel-for-pixel behind the input caret.
      const renderLiveHighlightBackdrop = (text: string, extraClass?: string) =>
        h.span
          .class("wb-out__live-backdrop", extraClass)
          .attr("aria-hidden", "true")
          .children(
            buildLiveHighlightRuns(
              text,
              trip.places,
              undefined,
              draft.dismissedTokenKeys,
            ).map((run, idx) => {
              if (run.kind === "mention") {
                return h.mark
                  .key(`lm:${idx}`)
                  .class("wb-out__live-mention")
                  .children(`@${run.label}`);
              }
              if (run.kind === "smart") {
                return h.mark
                  .key(`ls:${idx}`)
                  .class("wb-out__live-smart")
                  .children(run.text);
              }
              return h.span.key(`lt:${idx}`).children(run.text);
            }),
          );

      return h.div
        .key(`cap:${zone}`)
        .class("wb-out__capture-wrap", extraClass)
        .on("focusout", ({ within }) =>
          within ? undefined : LivingOutlineMessage.ClosedAtMenu({ source }),
        )
        .children(
          h.div.class("wb-out__capture-row").children(
            h.span
              .class("wb-out__capture-plus")
              .attr("aria-hidden", "true")
              .children("+"),
            h.div
              .class("wb-out__live-field")
              .onMount(SyncLiveBackdropScroll())
              .children(
                renderLiveHighlightBackdrop(
                  draft.text,
                  "wb-out__live-backdrop--capture",
                ),
                h.input
                  .attr("type", "text")
                  .class("wb-out__capture-input", "wb-out__live-input")
                  .ref(CaptureInputRef.at(zone))
                  .attr("placeholder", placeholder)
                  .attr("aria-label", placeholder)
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false")
                  .value(draft.text)
                  .on("input", ({ value, selectionStart }) =>
                    LivingOutlineMessage.UpdatedCapture({
                      zone,
                      text: value,
                      cursor: selectionStart ?? value.length,
                    }),
                  )
                  .on(
                    "keydown",
                    ({ key, composing, ctrl, meta, alt, shift }) => {
                      if (composing || ctrl || meta || alt || shift) {
                        return undefined;
                      }
                      const atOpen =
                        model.at !== null && model.at.source === source;
                      if (
                        key === KEY_ENTER ||
                        key === KEY_ESCAPE ||
                        (key === KEY_BACKSPACE &&
                          draft.text === "" &&
                          zone.startsWith(AFTER_ZONE_PREFIX)) ||
                        ((atOpen || slashHasCommands) &&
                          (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP))
                      ) {
                        return LivingOutlineMessage.PressedCaptureKey({
                          zone,
                          key,
                        });
                      }
                      return undefined;
                    },
                    { preventDefault: true },
                  ),
              ),
            draft.text.trim() !== "" || placeLabel !== ""
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .on("click", LivingOutlineMessage.SubmittedCapture({ zone }))
                  .children("Add")
              : null,
          ),
          renderSlashMenu(),
          draftClashes.length > 0
            ? h.div.class("wb-out__clash-line").children(
                draftClashes.map((clash, idx) =>
                  h.span
                    .key(`draft-clash:${zone}:${idx}`)
                    .class("wb-out__clash-badge")
                    .attr("title", clash.hint !== "" ? clash.hint : clash.label)
                    .children(clash.label),
                ),
              )
            : null,
          smart.tokens.length > 0
            ? h.div
                .class("wb-out__smart-tokens")
                .children(
                  smart.tokens.map((token) =>
                    renderSmartTokenChip(zone, token),
                  ),
                )
            : null,
          placeLabel !== "" ||
            draft.time !== "" ||
            draft.softTime !== "" ||
            draft.durationMin !== null ||
            draft.costMinor !== null ||
            inlineCost !== null ||
            draft.booked ||
            draft.asGroup
            ? h.div.class("wb-out__capture-meta").children(
                placeLabel !== ""
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--place")
                      .children(
                        `@${placeLabel}`,
                        h.button
                          .attr("type", "button")
                          .class("wb-out__pill-x")
                          .attr("aria-label", `Remove ${placeLabel}`)
                          .on(
                            "click",
                            LivingOutlineMessage.ClearedCapturePlace({
                              zone,
                            }),
                          )
                          .children("×"),
                      )
                  : null,
                draft.time !== ""
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--time")
                      .children(draft.time)
                  : null,
                draft.softTime !== ""
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--soft-time")
                      .children(draft.softTime)
                  : null,
                draft.durationMin !== null
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--time")
                      .children(`~${formatDuration(draft.durationMin)}`)
                  : null,
                draft.costMinor !== null
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--cost")
                      .children(draftCostLabel(trip, draft))
                  : inlineCost !== null
                    ? h.span
                        .class("wb-out__pill", "wb-out__pill--cost")
                        .children(
                          formatMoney(
                            inlineCost.costMinor,
                            inlineCost.costCurrency,
                          ),
                        )
                    : null,
                draft.booked
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--booked")
                      .children("Booked")
                  : null,
                draft.asGroup
                  ? h.span
                      .class("wb-out__pill", "wb-out__pill--soft-time")
                      .children("Option group")
                  : null,
              )
            : null,
          mapParsed !== null || suggestions.length > 0
            ? h.div.class("wb-out__chips").children(
                mapParsed !== null
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__chip", "wb-out__chip--place")
                      .on(
                        "click",
                        LivingOutlineMessage.AppliedMapUrlToCapture({ zone }),
                      )
                      .children(mapUrlChipLabel(mapParsed))
                  : null,
                suggestions.map((suggestion) =>
                  h.button
                    .key(`sug:${zone}:${suggestion.kind}`)
                    .attr("type", "button")
                    .class(
                      "wb-out__chip",
                      suggestion.kind === "booked" && "wb-out__chip--booked",
                      suggestion.kind === "hedge" && "wb-out__chip--warn",
                    )
                    .on(
                      "click",
                      LivingOutlineMessage.AppliedCaptureSuggestion({
                        zone,
                        kind: suggestion.kind,
                        value: suggestionChipValue(suggestion),
                      }),
                    )
                    .children(suggestionChipLabel(suggestion, trip.currency)),
                ),
              )
            : null,
          renderAtMenu(source, false),
        );
    };

    const renderTimePopover = (entryId: string) => {
      if (
        model.popover._tag !== "Time" ||
        model.popover.data.entryId !== entryId
      ) {
        return null;
      }
      const data = model.popover.data;
      return h.form
        .class("wb-out__popover")
        .on("submit", LivingOutlineMessage.SubmittedTimePopover())
        .children(
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Time"),
            h.input
              .attr("type", "time")
              .class("wb-out__field-input")
              .ref(PopoverInputRef.at(`time:${entryId}`))
              .value(data.time)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedTimePopover({
                  field: "time",
                  value,
                }),
              ),
          ),
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Part of day"),
            h.select
              .class("wb-out__field-select")
              .value(data.softTime)
              .on("change", ({ value }) =>
                LivingOutlineMessage.UpdatedTimePopover({
                  field: "softTime",
                  value,
                }),
              )
              .children(
                SOFT_TIME_OPTIONS.map((opt) =>
                  h.option
                    .key(opt || "none")
                    .attr("value", opt)
                    .children(opt === "" ? "Any" : opt),
                ),
              ),
          ),
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Minutes"),
            h.input
              .attr("type", "number")
              .attr("min", "0")
              .attr("step", "1")
              .attr("placeholder", "90")
              .class("wb-out__field-input")
              .value(data.duration)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedTimePopover({
                  field: "duration",
                  value,
                }),
              ),
          ),
          h.div
            .class("wb-out__pop-actions")
            .children(
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on("click", LivingOutlineMessage.ClosedPopover())
                .children("Cancel"),
              h.button
                .attr("type", "submit")
                .class("wb-out__btn-primary")
                .children("Save"),
            ),
          data.error !== ""
            ? h.p
                .class("wb-out__error")
                .attr("role", "alert")
                .children(data.error)
            : null,
        );
    };

    const renderCostPopover = (entryId: string) => {
      if (
        model.popover._tag !== "Cost" ||
        model.popover.data.entryId !== entryId
      ) {
        return null;
      }
      const data = model.popover.data;
      return h.form
        .class("wb-out__popover")
        .on("submit", LivingOutlineMessage.SubmittedCostPopover())
        .children(
          h.label.class("wb-out__field").children(
            h.span
              .class("wb-out__field-label")
              .children(`Cost (${trip.currency})`),
            h.input
              .attr("type", "text")
              .attr("inputmode", "decimal")
              .attr("placeholder", "0.00")
              .class("wb-out__field-input")
              .ref(PopoverInputRef.at(`cost:${entryId}`))
              .value(data.raw)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedCostPopover({ raw: value }),
              ),
          ),
          h.div
            .class("wb-out__pop-actions")
            .children(
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on("click", LivingOutlineMessage.ClosedPopover())
                .children("Cancel"),
              h.button
                .attr("type", "submit")
                .class("wb-out__btn-primary")
                .children("Save"),
            ),
          data.error !== ""
            ? h.p
                .class("wb-out__error")
                .attr("role", "alert")
                .children(data.error)
            : null,
        );
    };

    const renderDayPopover = (dayId: string) => {
      if (model.popover._tag !== "Day" || model.popover.data.dayId !== dayId) {
        return null;
      }
      const data = model.popover.data;
      return h.form
        .class("wb-out__popover")
        .on("submit", LivingOutlineMessage.SubmittedDayPopover())
        .children(
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Date"),
            h.input
              .attr("type", "date")
              .class("wb-out__field-input")
              .ref(PopoverInputRef.at(`day:${dayId}`))
              .value(data.date)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedDayPopover({
                  field: "date",
                  value,
                }),
              ),
          ),
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Flex label"),
            h.input
              .attr("type", "text")
              .attr("placeholder", "3 nights")
              .class("wb-out__field-input")
              .value(data.flex)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedDayPopover({
                  field: "flex",
                  value,
                }),
              ),
          ),
          h.label.class("wb-out__field").children(
            h.span.class("wb-out__field-label").children("Note"),
            h.input
              .attr("type", "text")
              .attr("placeholder", "Day note…")
              .class("wb-out__field-input", "wb-out__field-input--wide")
              .value(data.note)
              .on("input", ({ value }) =>
                LivingOutlineMessage.UpdatedDayPopover({
                  field: "note",
                  value,
                }),
              ),
          ),
          h.div
            .class("wb-out__pop-actions")
            .children(
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on("click", LivingOutlineMessage.ClosedPopover())
                .children("Cancel"),
              h.button
                .attr("type", "submit")
                .class("wb-out__btn-primary")
                .children("Save"),
            ),
        );
    };

    // Inline old-school @Place mention tag; synthetic trailing tags get clean leading space.
    const renderInlineMention = (
      name: string,
      entryId: Id,
      isSynthetic = false,
    ) =>
      h.button
        .attr("type", "button")
        .class("wb-out__mention", isSynthetic && "wb-out__mention--synthetic")
        .attr("title", `Show ${name} on map`)
        .attr("aria-label", `Show ${name} on map`)
        .on("click", LivingOutlineMessage.ClickedSelectEntry({ id: entryId }))
        .children(`@${name}`);

    // Calm inline smart time/duration/date token: keeps the written line intact and opens time editing.
    const renderInlineSmartToken = (
      entryId: Id,
      token: SmartToken,
      text: string,
    ) => {
      const loadedTitle = `${INLINE_TIME_LOADED_PREFIX}${inlineSmartLoadedLabel(token)}${INLINE_TIME_LOADED_SUFFIX}`;
      return h.button
        .attr("type", "button")
        .class("wb-out__inline-time")
        .attr("title", loadedTitle)
        .attr("aria-label", loadedTitle)
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("click", LivingOutlineMessage.OpenedTimePopover({ entryId }))
        .children(text);
    };

    type OutlineNode = Html.Element<
      typeof LivingOutlineMessage.Type,
      never,
      Html.EventsOf<"div">,
      HTMLDivElement,
      "div"
    >;

    const renderEntryRow = (
      entry: Entry,
      options?: {
        inGroup?: Entry;
        isActiveOption?: boolean;
        delta?: {
          label: string;
          isCheaper: boolean;
          isPricier: boolean;
        } | null;
      },
    ): OutlineNode => {
      const isSelected = selectedId === entry.id;
      const isEditing = model.editingEntry?.id === entry.id;
      const isConfirmingDelete = model.confirmDeleteEntryId === entry.id;
      const isInactive =
        options?.inGroup !== undefined && options.isActiveOption === false;
      const entryDay =
        entry.dayId !== undefined ? findDay(trip, entry.dayId) : undefined;
      const isNormalDayRoot =
        entryDay !== undefined &&
        !isBucketDay(entryDay) &&
        entry.parentId === undefined;
      const isLooseRoot =
        entry.dayId === undefined && entry.parentId === undefined;
      const isDayIdea = isNormalDayRoot && entry.isIdea === true;
      const isScheduledDayRoot = isNormalDayRoot && entry.isIdea !== true;
      const dropHover = model.dropHover;
      const isDropBefore =
        dropHover !== null &&
        dropHover.zone === DROP_ZONE_ROW &&
        dropHover.targetId === entry.id &&
        dropHover.position === DROP_POSITION_BEFORE;
      const isDropAfter =
        dropHover !== null &&
        dropHover.zone === DROP_ZONE_ROW &&
        dropHover.targetId === entry.id &&
        dropHover.position === DROP_POSITION_AFTER;
      const source = `${ENTRY_SOURCE_PREFIX}${entry.id}`;
      const editingTitle = isEditing ? model.editingEntry!.title : entry.title;
      const editingNote = isEditing
        ? model.editingEntry!.note
        : (entry.note ?? "");
      const lineDisplay = buildLivingLineDisplay(entry, trip.places, undefined, {
        matchEntryFields: true,
      });
      const mapParsed = isEditing ? parseMapUrl(editingTitle) : null;
      const rowSuggestions = isEditing
        ? filteredSuggestionsForEntry(trip, entry, editingTitle)
        : [];
      const legHasTimingInput =
        entry.kind === "leg" &&
        (entry.time !== undefined ||
          entry.endTime !== undefined ||
          entry.zone !== undefined ||
          entry.endZone !== undefined ||
          entry.endDate !== undefined);
      const legTiming = legHasTimingInput
        ? computeLegTiming({
            date: entry.date,
            time: entry.time,
            zone: entry.zone,
            endDate: entry.endDate,
            endTime: entry.endTime,
            endZone: entry.endZone,
          })
        : null;
      const legTimingText =
        legTiming !== null &&
        (!legTiming.invalidOrder || entry.zone || entry.endZone)
          ? legTimingLabel(entry, legTiming)
          : "";
      const durationFact =
        entry.durationMin !== undefined &&
        entry.durationMin > 0 &&
        (entry.time === undefined || legTimingText === "")
          ? `~${formatDuration(entry.durationMin)}`
          : "";
      const timeFactParts: string[] = [];
      if (
        !lineDisplay.hasInlineTime &&
        entry.time !== undefined &&
        entry.time !== ""
      ) {
        timeFactParts.push(entry.time);
      }
      if (!lineDisplay.hasInlineDuration && durationFact !== "") {
        timeFactParts.push(durationFact);
      }
      const timeLabel = timeFactParts.join(FACT_SEPARATOR);
      const softTimeLabel =
        timeLabel === "" &&
        entry.time === undefined &&
        entry.softTime !== undefined &&
        entry.softTime !== ""
          ? normalizeSoftTime(entry.softTime)
          : "";
      const actionsOpen = model.openActionsEntryId === entry.id;
      const entryClashes =
        entry.isIdea === true ? entryClashesFor(trip, entry) : [];
      const siblings = reorderableSiblingsOf(trip, entry);
      const siblingIndex = siblings.findIndex((item) => item.id === entry.id);
      const canMoveUp = siblingIndex > 0;
      const canMoveDown =
        siblingIndex >= 0 && siblingIndex < siblings.length - 1;
      const hasFacts =
        timeLabel !== "" ||
        legTimingText !== "" ||
        softTimeLabel !== "" ||
        entry.costMinor !== undefined ||
        (options?.delta !== undefined && options.delta !== null) ||
        entry.booked === true ||
        entryClashes.length > 0;
      const children = childrenOf(trip, entry.id).filter(entryMatchesGapFilter);

      const dragHandle = h.span
        .class("wb-out__grip")
        .attr("aria-hidden", "true")
        .attr("title", "Drag to reorder or move")
        .draggable(
          { [DRAG_TYPE]: entry.id },
          { effectAllowed: EFFECT_ALLOWED_MOVE },
        )
        .on("dragend", LivingOutlineMessage.DragEnded())
        .children("⋮⋮");

      const bulletControl =
        options?.inGroup !== undefined
          ? h.button
              .attr("type", "button")
              .class("wb-out__radio", options.isActiveOption && "is-active")
              .attr("role", "radio")
              .attr("aria-checked", options.isActiveOption ? "true" : "false")
              .attr(
                "aria-label",
                options.isActiveOption
                  ? `Selected option: ${entry.title}`
                  : `Choose option: ${entry.title}`,
              )
              .on(
                "click",
                LivingOutlineMessage.ClickedSelectOption({
                  groupId: options.inGroup.id,
                  optionId: entry.id,
                }),
              )
              .children(
                h.span.class("wb-out__radio-ring").attr("aria-hidden", "true"),
              )
          : h.button
              .attr("type", "button")
              .class("wb-out__bullet")
              .attr("title", entryKindLabel(entry.kind))
              .attr(
                "aria-label",
                `${entryKindLabel(entry.kind)}: ${entry.title}`,
              )
              .on(
                "click",
                LivingOutlineMessage.ClickedSelectEntry({ id: entry.id }),
              )
              .children(
                h.span
                  .class("wb-out__emoji")
                  .attr("aria-hidden", "true")
                  .children(entryEmoji(entry)),
              );

      const moveSelect = h.select
        .class("wb-out__move-select")
        .attr("aria-label", ACTION_MOVE_TO_LABEL)
        .attr("title", ACTION_MOVE_TO_LABEL)
        .value(entry.dayId ?? NO_DAY_VALUE)
        .on("change", ({ value }) =>
          LivingOutlineMessage.ChangedMoveEntry({ id: entry.id, dayId: value }),
        )
        .children(
          h.option.attr("value", NO_DAY_VALUE).children("Loose thoughts"),
          trip.days.map((day) =>
            h.option
              .key(day.id)
              .attr("value", day.id)
              .children(dayLabelFor(dayLabels, day).chipLabel),
          ),
        );

      const actionStrip = actionsOpen
        ? h.div
            .class("wb-out__actions")
            .attr("id", `${ACTIONS_ID_PREFIX}${entry.id}`)
            .attr("role", "group")
            .attr("aria-label", `Actions for ${entry.title}`)
            .onMount(CloseActionsOnOutsideClick())
            .children(
              h.label
                .class("wb-out__action-field")
                .children(
                  h.span
                    .class("wb-out__action-label")
                    .children(ACTION_MOVE_TO_LABEL),
                  moveSelect,
                ),
              isLooseRoot && normalDays.length > 0
                ? h.select
                    .class("wb-out__move-select", "wb-out__lifecycle-select")
                    .attr("aria-label", "Schedule or make idea")
                    .attr("title", "Schedule into a day")
                    .value(NO_DAY_VALUE)
                    .on("change", ({ value }) =>
                      value === NO_DAY_VALUE
                        ? undefined
                        : LivingOutlineMessage.ScheduledEntry({
                            id: entry.id,
                            dayId: value,
                          }),
                    )
                    .children(
                      h.option
                        .attr("value", NO_DAY_VALUE)
                        .children("Schedule…"),
                      ...dayChoiceOptions(),
                    )
                : null,
              isDayIdea
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .attr("title", "Schedule this idea")
                    .on(
                      "click",
                      LivingOutlineMessage.ScheduledEntry({
                        id: entry.id,
                        dayId: entry.dayId ?? NO_DAY_VALUE,
                      }),
                    )
                    .children(ACTION_SCHEDULE_LABEL)
                : null,
              isScheduledDayRoot
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .attr("title", "Make this a day idea")
                    .on(
                      "click",
                      LivingOutlineMessage.MadeEntryIdea({ id: entry.id }),
                    )
                    .children(ACTION_MAKE_IDEA_LABEL)
                : null,
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .attr("aria-pressed", entry.booked === true ? "true" : "false")
                .on(
                  "click",
                  LivingOutlineMessage.ClickedToggleBooked({ id: entry.id }),
                )
                .children(
                  entry.booked === true
                    ? ACTION_UNMARK_BOOKED_LABEL
                    : ACTION_MARK_BOOKED_LABEL,
                ),
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on("click", LivingOutlineMessage.ClickedInspect({ entry }))
                .children(ACTION_EDIT_DETAILS_LABEL),
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .attr("title", "Move up (Alt+Up)")
                .attr("aria-label", "Move item up")
                .disabled(!canMoveUp)
                .on(
                  "click",
                  LivingOutlineMessage.ClickedReorderEntry({
                    id: entry.id,
                    direction: MOVE_UP,
                  }),
                )
                .children("↑"),
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .attr("title", "Move down (Alt+Down)")
                .attr("aria-label", "Move item down")
                .disabled(!canMoveDown)
                .on(
                  "click",
                  LivingOutlineMessage.ClickedReorderEntry({
                    id: entry.id,
                    direction: MOVE_DOWN,
                  }),
                )
                .children("↓"),
              isConfirmingDelete
                ? h.span.class("wb-out__confirm").children(
                    "Delete?",
                    h.button
                      .attr("type", "button")
                      .class("wb-out__ghost-btn")
                      .on("click", LivingOutlineMessage.CanceledDeleteEntry())
                      .children(ACTION_CANCEL_LABEL),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__btn-danger")
                      .on(
                        "click",
                        LivingOutlineMessage.ConfirmedDeleteEntry({
                          id: entry.id,
                        }),
                      )
                      .children(ACTION_DELETE_LABEL),
                  )
                : h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn", "wb-out__ghost-btn--danger")
                    .attr("aria-label", `Delete ${entry.title}`)
                    .on(
                      "click",
                      LivingOutlineMessage.RequestedDeleteEntry({
                        id: entry.id,
                      }),
                    )
                    .children(ACTION_DELETE_LABEL),
            )
        : null;

      const moreActionsButton = h.button
        .attr("type", "button")
        .class("wb-out__more-btn", actionsOpen && "is-open")
        .attr("aria-label", MORE_ACTIONS_LABEL)
        .attr("title", MORE_ACTIONS_LABEL)
        .attr("aria-expanded", actionsOpen ? "true" : "false")
        .attr("aria-controls", `${ACTIONS_ID_PREFIX}${entry.id}`)
        .on(
          "click",
          LivingOutlineMessage.ClickedToggleEntryActions({ id: entry.id }),
        )
        .children(MORE_ACTIONS_GLYPH);

      const titleEditingInput = h.input
        .attr("type", "text")
        .class("wb-out__title-input")
        .ref(EntryTitleInputRef.at(entry.id))
        .attr("aria-label", "Entry title")
        .attr("spellcheck", "false")
        .value(editingTitle)
        .on("input", ({ value, selectionStart }) =>
          LivingOutlineMessage.UpdatedEntryTitle({
            id: entry.id,
            title: value,
            cursor: selectionStart ?? value.length,
          }),
        )
        .on(
          "keydown",
          ({ key, composing, ctrl, meta, alt, shift }) => {
            if (composing || ctrl || meta) {
              return undefined;
            }
            const atOpen = model.at !== null && model.at.source === source;
            if (
              key === KEY_ENTER ||
              key === KEY_ESCAPE ||
              key === KEY_TAB ||
              (alt && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)) ||
              (atOpen && (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN))
            ) {
              return LivingOutlineMessage.PressedEntryTitleKey({
                id: entry.id,
                key,
                shift,
                alt,
              });
            }
            return undefined;
          },
          { preventDefault: true },
        );

      const titleEditingField = h.div
        .class("wb-out__live-field")
        .onMount(SyncLiveBackdropScroll())
        .children(
          h.span
            .class("wb-out__live-backdrop", "wb-out__live-backdrop--title")
            .attr("aria-hidden", "true")
            .children(
              buildLiveHighlightRuns(editingTitle, trip.places).map(
                (run, idx) => {
                  if (run.kind === "mention") {
                    return h.mark
                      .key(`elm:${idx}`)
                      .class("wb-out__live-mention")
                      .children(`@${run.label}`);
                  }
                  if (run.kind === "smart") {
                    return h.mark
                      .key(`els:${idx}`)
                      .class("wb-out__live-smart")
                      .children(run.text);
                  }
                  return h.span.key(`elt:${idx}`).children(run.text);
                },
              ),
            ),
          titleEditingInput,
        );

      const titleLine = isEditing
        ? h.div
            .class("wb-out__line", "wb-out__title-line")
            .children(titleEditingField)
        : h.div
            .class("wb-out__line", "wb-out__title-line")
            .attr("title", "Click to rename")
            .on("click", ({ x, y }) => startedEditAtPointer(entry.id, x, y))
            .children(
              h.span.class("wb-out__title-text").children(
                lineDisplay.runs.map((run, idx) => {
                  if (run.kind === "mention") {
                    const name = run.label.startsWith("@")
                      ? run.label.slice(1)
                      : run.label;
                    return renderInlineMention(name, entry.id).key(`m:${idx}`);
                  }
                  if (run.kind === "smart") {
                    return renderInlineSmartToken(
                      entry.id,
                      run.token,
                      run.text,
                    ).key(`s:${idx}`);
                  }
                  return h.button
                    .key(`t:${idx}`)
                    .attr("type", "button")
                    .class("wb-out__title-btn")
                    .attr("title", "Click to rename")
                    .on("mousedown", () => undefined, {
                      preventDefault: "always",
                    })
                    .on("click", ({ x, y }) =>
                      startedEditAtPointer(entry.id, x, y),
                    )
                    .children(run.text);
                }),
                lineDisplay.syntheticPlace !== null
                  ? renderInlineMention(
                      lineDisplay.syntheticPlace.name,
                      entry.id,
                      true,
                    )
                  : null,
              ),
            );

      const row = h.div
        .key(`row:${entry.id}`)
        .class(
          "wb-out__row",
          isSelected && "is-selected",
          isEditing && "is-editing",
          isInactive && "is-inactive",
          entry.done === true && "is-done",
          isDropBefore && "is-drop-before",
          isDropAfter && "is-drop-after",
        )
        .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
        .on(
          "keydown",
          ({ key, alt, shift, editable }) => {
            if (editable || !alt) {
              return undefined;
            }
            if (key !== KEY_ARROW_UP && key !== KEY_ARROW_DOWN) {
              return undefined;
            }
            return LivingOutlineMessage.PressedEntryTitleKey({
              id: entry.id,
              key,
              shift,
              alt,
            });
          },
          { preventDefault: true },
        )
        .on("dragenter", () =>
          LivingOutlineMessage.DraggedOverDropTarget({
            zone: DROP_ZONE_ROW,
            targetId: entry.id,
            position: DROP_POSITION_BEFORE,
          }),
        )
        .on("dragover", ({ y, height }) =>
          LivingOutlineMessage.DraggedOverDropTarget({
            zone: DROP_ZONE_ROW,
            targetId: entry.id,
            position: dropPositionAt(y, height),
          }),
        )
        .on("dragleave", () =>
          LivingOutlineMessage.DragLeftDropTarget({
            zone: DROP_ZONE_ROW,
            targetId: entry.id,
          }),
        )
        .on("drop", ({ data, y, height }) => {
          const draggedId = data[DRAG_TYPE];
          if (draggedId === undefined || draggedId === "") {
            return undefined;
          }
          return LivingOutlineMessage.DroppedOnTarget({
            id: draggedId,
            zone: DROP_ZONE_ROW,
            targetId: entry.id,
            position: dropPositionAt(y, height),
          });
        })
        .children(
          dragHandle,
          bulletControl,
          h.div.class("wb-out__main").children(
            isEditing
              ? h.div
                  .key(`edit-group:${entry.id}`)
                  .class("wb-out__edit-group")
                  .on("focusout", ({ within }) =>
                    within
                      ? undefined
                      : LivingOutlineMessage.LeftEntryRow({ id: entry.id }),
                  )
                  .children(
                    titleLine,
                    h.input
                      .attr("type", "text")
                      .class("wb-out__note-input")
                      .attr("placeholder", "Add a note…")
                      .attr("aria-label", "Entry note")
                      .value(editingNote)
                      .on("input", ({ value }) =>
                        LivingOutlineMessage.UpdatedEntryNote({
                          id: entry.id,
                          note: value,
                        }),
                      )
                      .on(
                        "keydown",
                        ({ key, composing, ctrl, meta, alt, shift }) => {
                          if (composing || ctrl || meta) {
                            return undefined;
                          }
                          if (key === KEY_ENTER) {
                            return LivingOutlineMessage.CommittedEntryNote({
                              id: entry.id,
                            });
                          }
                          if (key === KEY_ESCAPE) {
                            return LivingOutlineMessage.CanceledEditEntry();
                          }
                          if (
                            alt &&
                            (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN)
                          ) {
                            return LivingOutlineMessage.PressedEntryTitleKey({
                              id: entry.id,
                              key,
                              shift,
                              alt,
                            });
                          }
                          return undefined;
                        },
                        { preventDefault: true },
                      ),
                    renderAtMenu(source, true),
                  )
              : titleLine,
            !isEditing && entry.note !== undefined && entry.note.trim() !== ""
              ? h.p
                  .class("wb-out__note-text")
                  .children(
                    tokenizeMentions(entry.note, trip.places).map((run, idx) =>
                      run.kind === "mention"
                        ? renderInlineMention(
                            run.label.startsWith("@")
                              ? run.label.slice(1)
                              : run.label,
                            entry.id,
                          ).key(`nm:${idx}`)
                        : run.text,
                    ),
                  )
              : null,
            hasFacts
              ? h.div.class("wb-out__facts").children(
                  timeLabel !== ""
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__fact", "wb-out__fact--time")
                        .on("mousedown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on(
                          "click",
                          LivingOutlineMessage.OpenedTimePopover({
                            entryId: entry.id,
                          }),
                        )
                        .children(timeLabel)
                    : softTimeLabel !== ""
                      ? h.button
                          .attr("type", "button")
                          .class("wb-out__fact", "wb-out__fact--time")
                          .on("mousedown", () => undefined, {
                            preventDefault: "always",
                          })
                          .on(
                            "click",
                            LivingOutlineMessage.OpenedTimePopover({
                              entryId: entry.id,
                            }),
                          )
                          .children(softTimeLabel)
                      : null,
                  legTimingText !== ""
                    ? h.span
                        .class(
                          "wb-out__fact",
                          "wb-out__fact--timing",
                          legTiming?.invalidOrder === true && "is-warn",
                        )
                        .children(legTimingText)
                    : null,
                  entry.costMinor !== undefined
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__fact", "wb-out__fact--cost")
                        .on("mousedown", () => undefined, {
                          preventDefault: "always",
                        })
                        .on(
                          "click",
                          LivingOutlineMessage.OpenedCostPopover({
                            entryId: entry.id,
                          }),
                        )
                        .children(entryCostPillLabel(trip, entry))
                    : null,
                  options?.delta !== undefined && options.delta !== null
                    ? h.span
                        .class(
                          "wb-out__fact",
                          "wb-out__fact--delta",
                          options.delta.isCheaper && "is-cheaper",
                          options.delta.isPricier && "is-pricier",
                        )
                        .children(options.delta.label)
                    : null,
                  entry.booked === true
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__fact", "wb-out__fact--booked")
                        .attr("aria-pressed", "true")
                        .on(
                          "click",
                          LivingOutlineMessage.ClickedToggleBooked({
                            id: entry.id,
                          }),
                        )
                        .children("Booked")
                    : null,
                  entryClashes.map((clash, idx) =>
                    h.span
                      .key(`clash:${entry.id}:${idx}`)
                      .class("wb-out__clash-badge")
                      .attr(
                        "title",
                        clash.hint !== "" ? clash.hint : clash.label,
                      )
                      .children(clash.label),
                  ),
                )
              : null,
            actionStrip,
            mapParsed !== null || rowSuggestions.length > 0
              ? h.div.class("wb-out__chips", "wb-out__chips--row").children(
                  mapParsed !== null
                    ? h.button
                        .attr("type", "button")
                        .class("wb-out__chip", "wb-out__chip--place")
                        .on(
                          "click",
                          LivingOutlineMessage.AppliedMapUrlToEntry({
                            entryId: entry.id,
                          }),
                        )
                        .children(mapUrlChipLabel(mapParsed))
                    : null,
                  rowSuggestions.map((suggestion) =>
                    h.button
                      .key(`esug:${entry.id}:${suggestion.kind}`)
                      .attr("type", "button")
                      .class(
                        "wb-out__chip",
                        suggestion.kind === "booked" && "wb-out__chip--booked",
                        suggestion.kind === "hedge" && "wb-out__chip--warn",
                      )
                      .on(
                        "click",
                        LivingOutlineMessage.AppliedEntrySuggestion({
                          entryId: entry.id,
                          kind: suggestion.kind,
                          value: suggestionChipValue(suggestion),
                        }),
                      )
                      .children(suggestionChipLabel(suggestion, trip.currency)),
                  ),
                )
              : null,
            renderTimePopover(entry.id),
            renderCostPopover(entry.id),
          ),
          h.div.class("wb-out__row-rail").children(moreActionsButton),
        );

      const siblingCapture =
        !gapFilterActive && model.siblingAfterEntryId === entry.id
          ? renderCaptureRow(
              `${AFTER_ZONE_PREFIX}${entry.id}`,
              "Continue writing, @place, or paste a link…",
              "wb-out__sibling-capture",
            )
          : null;

      if (children.length === 0) {
        return h.div
          .key(`tree:${entry.id}`)
          .class("wb-out__tree")
          .ref(EntryRowRef.at(entry.id))
          .children(row, siblingCapture);
      }
      return h.div
        .key(`tree:${entry.id}`)
        .class("wb-out__tree")
        .ref(EntryRowRef.at(entry.id))
        .children(
          row,
          h.div
            .class("wb-out__children")
            .children(children.map((child) => renderEntryNode(child))),
          siblingCapture,
        );
    };

    const renderOptionGroup = (group: Entry): OutlineNode => {
      const isSelected = selectedId === group.id;
      const isEditing = model.editingEntry?.id === group.id;
      const isConfirmingDelete = model.confirmDeleteEntryId === group.id;
      const allOptions = childrenOf(trip, group.id);
      const options = allOptions.filter(entryMatchesGapFilter);
      const descendants = descendantEntriesOf(trip, group.id);
      const activeId = activeOptionOf(trip, group.id);
      const activeEntry = allOptions.find((opt) => opt.id === activeId);
      const optionZone = `${OPTION_ZONE_PREFIX}${group.id}`;
      const showOptionCapture =
        !gapFilterActive &&
        (model.openOptionGroupId === group.id ||
          options.length === 0 ||
          (model.drafts[optionZone]?.text ?? "") !== "");
      const dropHover = model.dropHover;
      const groupDropActive =
        dropHover !== null &&
        ((dropHover.zone === DROP_ZONE_GROUP &&
          dropHover.targetId === group.id) ||
          (dropHover.zone === DROP_ZONE_ROW &&
            options.some((option) => option.id === dropHover.targetId)));
      const groupDragHandle = h.span
        .class("wb-out__grip")
        .attr("aria-hidden", "true")
        .attr("title", "Drag to reorder or move")
        .draggable(
          { [DRAG_TYPE]: group.id },
          { effectAllowed: EFFECT_ALLOWED_MOVE },
        )
        .on("dragend", LivingOutlineMessage.DragEnded())
        .children("⋮⋮");

      return h.div
        .key(`group:${group.id}`)
        .ref(EntryRowRef.at(group.id))
        .class(
          "wb-out__group",
          isSelected && "is-selected",
          groupDropActive && "is-drop-target",
        )
        .attr("role", "radiogroup")
        .attr("aria-label", group.title)
        .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
        .on(
          "keydown",
          ({ key, alt, shift, editable }) => {
            if (editable || !alt) {
              return undefined;
            }
            if (key !== KEY_ARROW_UP && key !== KEY_ARROW_DOWN) {
              return undefined;
            }
            return LivingOutlineMessage.PressedEntryTitleKey({
              id: group.id,
              key,
              shift,
              alt,
            });
          },
          { preventDefault: true },
        )
        .on("dragenter", () =>
          LivingOutlineMessage.DraggedOverDropTarget({
            zone: DROP_ZONE_GROUP,
            targetId: group.id,
            position: DROP_POSITION_ON,
          }),
        )
        .on("dragleave", () =>
          LivingOutlineMessage.DragLeftDropTarget({
            zone: DROP_ZONE_GROUP,
            targetId: group.id,
          }),
        )
        .on("drop", ({ data }) => {
          const draggedId = data[DRAG_TYPE];
          if (draggedId === undefined || draggedId === "") {
            return undefined;
          }
          return LivingOutlineMessage.DroppedOnTarget({
            id: draggedId,
            zone: DROP_ZONE_GROUP,
            targetId: group.id,
            position: DROP_POSITION_ON,
          });
        })
        .on("focusout", ({ within }) =>
          within
            ? undefined
            : LivingOutlineMessage.LeftEntryRow({ id: group.id }),
        )
        .children(
          h.div.class("wb-out__group-head").children(
            h.div.class("wb-out__group-title-wrap").children(
              groupDragHandle,
              h.span
                .class("wb-out__group-tag")
                .children("🔀 OPTIONS · pick one"),
              isEditing
                ? h.input
                    .attr("type", "text")
                    .class("wb-out__group-title-input")
                    .ref(EntryTitleInputRef.at(group.id))
                    .attr("aria-label", "Option group title")
                    .value(model.editingEntry!.title)
                    .on("input", ({ value, selectionStart }) =>
                      LivingOutlineMessage.UpdatedEntryTitle({
                        id: group.id,
                        title: value,
                        cursor: selectionStart ?? value.length,
                      }),
                    )
                    .on(
                      "keydown",
                      ({ key, composing, ctrl, meta, alt, shift }) => {
                        if (composing || ctrl || meta) {
                          return undefined;
                        }
                        if (
                          key === KEY_ENTER ||
                          key === KEY_ESCAPE ||
                          (alt &&
                            (key === KEY_ARROW_UP || key === KEY_ARROW_DOWN))
                        ) {
                          return LivingOutlineMessage.PressedEntryTitleKey({
                            id: group.id,
                            key,
                            shift,
                            alt,
                          });
                        }
                        return undefined;
                      },
                      { preventDefault: true },
                    )
                : h.button
                    .attr("type", "button")
                    .class("wb-out__group-title-btn")
                    .attr("title", "Click to rename")
                    .on("mousedown", () => undefined, {
                      preventDefault: "always",
                    })
                    .on(
                      "click",
                      LivingOutlineMessage.StartedEditEntry({ id: group.id }),
                    )
                    .children(group.title),
            ),
            h.div.class("wb-out__group-actions").children(
              h.button
                .attr("type", "button")
                .class("wb-out__ghost-btn")
                .on(
                  "click",
                  LivingOutlineMessage.ClickedOpenOptionCapture({
                    groupId: group.id,
                  }),
                )
                .children("🔀 + Option"),
              h.button
                .attr("type", "button")
                .class(
                  "wb-out__ghost-btn",
                  h.props.scopeId === group.id && "is-active",
                )
                .on(
                  "click",
                  LivingOutlineMessage.ClickedScope({
                    id: h.props.scopeId === group.id ? "" : group.id,
                  }),
                )
                .children(h.props.scopeId === group.id ? "Unfocus" : "Focus"),
              isConfirmingDelete
                ? h.span.class("wb-out__confirm").children(
                    descendants.length > 0
                      ? `Delete group and ${descendants.length === 1 ? "1 option" : `${descendants.length} options`}?`
                      : "Delete group?",
                    h.button
                      .attr("type", "button")
                      .class("wb-out__ghost-btn")
                      .on("click", LivingOutlineMessage.CanceledDeleteEntry())
                      .children("Cancel"),
                    h.button
                      .attr("type", "button")
                      .class("wb-out__btn-danger")
                      .on(
                        "click",
                        LivingOutlineMessage.ConfirmedDeleteEntry({
                          id: group.id,
                        }),
                      )
                      .children("Delete"),
                  )
                : h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn", "wb-out__ghost-btn--danger")
                    .attr(
                      "aria-label",
                      `Delete option group ${group.title} and its options`,
                    )
                    .on(
                      "click",
                      LivingOutlineMessage.RequestedDeleteEntry({
                        id: group.id,
                      }),
                    )
                    .children("×"),
            ),
          ),
          h.div.class("wb-out__options").children(
            options.map((opt) =>
              renderEntryRow(opt, {
                inGroup: group,
                isActiveOption: opt.id === activeId,
                delta: costDeltaForOption(trip, opt, activeEntry),
              }),
            ),
            showOptionCapture
              ? renderCaptureRow(
                  optionZone,
                  `Add ${DEFAULT_OPTION_TITLE.toLowerCase()}…`,
                )
              : null,
          ),
          model.siblingAfterEntryId === group.id && !gapFilterActive
            ? renderCaptureRow(
                `${AFTER_ZONE_PREFIX}${group.id}`,
                "Continue writing, @place, or paste a link…",
                "wb-out__sibling-capture",
              )
            : null,
        );
    };

    const renderEntryNode = (entry: Entry): OutlineNode =>
      entry.kind === GROUP_KIND
        ? renderOptionGroup(entry)
        : renderEntryRow(entry);

    const renderDaySection = (day: Day, dayIdx: number) => {
      const bucket = isBucketDay(day);
      const collapsed = model.collapsedDayIds.includes(day.id);
      const isEditingTitle = model.editingDay?.id === day.id;
      const isHoisted = scope.kind === "day" && scope.day.id === day.id;
      const isConfirmingDelete = model.confirmDeleteDayId === day.id;
      const resolvedDate = bucket ? "" : dayDate(trip, day.id);
      const formattedDate = formatShortDate(resolvedDate);
      const dateBadgeText =
        formattedDate !== ""
          ? formattedDate
          : day.flex !== undefined && day.flex.trim() !== ""
            ? day.flex.trim()
            : bucket
              ? ""
              : "Undated";
      const marginalia = dayMarginalia(trip, day);
      const entries = rootDayEntries(trip, day.id).filter(
        entryMatchesGapFilter,
      );
      const dayLabel = dayLabelFor(dayLabels, day);
      const transitDay = !bucket && isTransitDay(trip, day);
      const scheduledEntries = bucket
        ? entries
        : entries.filter((entry) => entry.isIdea !== true);
      const ideaEntries = bucket
        ? []
        : entries.filter((entry) => entry.isIdea === true);
      const hasIdeas = ideaEntries.length > 0;
      // Empty idea trays rest as a tiny "+ idea" link; non-empty trays use the normal collapse toggle.
      const ideasCollapsed = hasIdeas
        ? model.collapsedDayIdeaIds.includes(day.id)
        : !model.openEmptyIdeaDayIds.includes(day.id);
      const dayIdeasZone = `${DAY_IDEAS_ZONE_PREFIX}${day.id}`;
      const dropHover = model.dropHover;
      const scheduleDropActive =
        dropHover !== null &&
        dropHover.zone === DROP_ZONE_DAY &&
        dropHover.targetId === day.id;
      const ideasDropActive =
        dropHover !== null &&
        ((dropHover.zone === DROP_ZONE_DAY_IDEAS &&
          dropHover.targetId === day.id) ||
          (dropHover.zone === DROP_ZONE_ROW &&
            ideaEntries.some((entry) => entry.id === dropHover.targetId)));
      const dayGaps = bucket
        ? []
        : gapFilterActive
          ? allGapsForDay(trip, day.id).filter(
              (gap) =>
                gapMatchesFilter(gap, gapFilter) &&
                (gap.kind === "" ||
                  DISPLAYED_GAP_KINDS.has(gap.kind) ||
                  gap.kind === GAP_KIND_EMPTY_DAY),
            )
          : gapsForDay(trip, day.id);
      const gapsExpanded = model.expandedGapDayIds.includes(day.id);
      const gapSummaryText = gapSummary(dayGaps);
      const hasRealGap = dayGaps.some((gap) => !isUnbookedKind(gap.kind));
      const gapsNode =
        dayGaps.length === 0
          ? null
          : h.div
              .class("wb-out__gaps", !hasRealGap && "wb-out__gaps--unbooked")
              .children(
                h.button
                  .attr("type", "button")
                  .class("wb-out__gap-toggle")
                  .attr("aria-expanded", gapsExpanded ? "true" : "false")
                  .attr(
                    "aria-label",
                    gapsExpanded
                      ? `Hide ${hasRealGap ? "gaps" : "unbooked items"} for ${day.title}`
                      : `Show ${hasRealGap ? "gaps" : "unbooked items"} for ${day.title}`,
                  )
                  .on(
                    "click",
                    LivingOutlineMessage.ClickedToggleDayGaps({
                      dayId: day.id,
                    }),
                  )
                  .children(
                    h.span
                      .class("wb-out__gap-chevron", gapsExpanded && "is-open")
                      .attr("aria-hidden", "true")
                      .children(renderChevronIcon()),
                    h.span
                      .class("wb-out__gap-mark")
                      .attr("aria-hidden", "true")
                      .children(hasRealGap ? WARNING_EMOJI : "⏳"),
                    h.span
                      .class("wb-out__gap-summary")
                      .children(gapSummaryText),
                  ),
                gapsExpanded
                  ? h.ul.class("wb-out__gap-list").children(
                      dayGaps.map((gap, idx) =>
                        h.li
                          .key(`gap:${day.id}:${idx}`)
                          .class("wb-out__gap-item")
                          .children(
                            h.span
                              .class("wb-out__gap-message")
                              .children(gap.message),
                            gap.hint !== ""
                              ? h.span
                                  .class("wb-out__gap-hint")
                                  .children(gap.hint)
                              : null,
                            gap.action !== ""
                              ? h.button
                                  .attr("type", "button")
                                  .class(
                                    "wb-out__ghost-btn",
                                    "wb-out__gap-action",
                                  )
                                  .on(
                                    "click",
                                    LivingOutlineMessage.ClickedGapQuickAction({
                                      dayId: day.id,
                                      action: gap.action,
                                      entryId: gap.entryId,
                                    }),
                                  )
                                  .children(GAP_ACTION_LABELS[gap.action])
                              : null,
                          ),
                      ),
                    )
                  : null,
              );

      return h.section
        .key(`day:${day.id}`)
        .ref(SectionRef.at(day.id))
        .class(
          "wb-out__section",
          bucket ? "wb-out__section--bucket" : "wb-out__section--day",
          transitDay && "wb-out__section--transit",
        )
        .attr("aria-label", day.title)
        .children(
          h.header
            .class("wb-out__section-head")
            .on("focusout", ({ within }) =>
              within
                ? undefined
                : LivingOutlineMessage.LeftDayHead({ dayId: day.id }),
            )
            .children(
              h.button
                .attr("type", "button")
                .class("wb-out__chevron", collapsed && "is-collapsed")
                .attr("aria-expanded", collapsed ? "false" : "true")
                .attr(
                  "aria-label",
                  collapsed ? `Expand ${day.title}` : `Collapse ${day.title}`,
                )
                .on(
                  "click",
                  LivingOutlineMessage.ClickedToggleDay({ dayId: day.id }),
                )
                .children(renderChevronIcon()),
              bucket
                ? h.span
                    .class("wb-out__emoji")
                    .attr("aria-hidden", "true")
                    .children(BUCKET_EMOJI)
                : resolvedDate !== ""
                  ? h.span
                      .class("wb-out__emoji")
                      .attr("aria-hidden", "true")
                      .children(DATE_EMOJI)
                  : null,
              h.span.class("wb-out__day-index").children(dayLabel.shortLabel),
              h.div.class("wb-out__section-head-main").children(
                isEditingTitle
                  ? h.input
                      .attr("type", "text")
                      .class("wb-out__section-title-input")
                      .ref(DayTitleInputRef.at(day.id))
                      .attr("aria-label", bucket ? "Bucket title" : "Day title")
                      .value(model.editingDay!.title)
                      .on("input", ({ value }) =>
                        LivingOutlineMessage.UpdatedEditDayTitle({
                          title: value,
                        }),
                      )
                      .on("blur", LivingOutlineMessage.BlurredDayTitle())
                      .on(
                        "keydown",
                        ({ key, composing }) => {
                          if (composing) {
                            return undefined;
                          }
                          if (key === KEY_ENTER) {
                            return LivingOutlineMessage.CommittedEditDayTitle();
                          }
                          if (key === KEY_ESCAPE) {
                            return LivingOutlineMessage.CanceledEditDayTitle();
                          }
                          return undefined;
                        },
                        { preventDefault: true },
                      )
                  : h.button
                      .attr("type", "button")
                      .class("wb-out__section-title-btn")
                      .attr("title", "Click to rename")
                      .on("mousedown", () => undefined, {
                        preventDefault: "always",
                      })
                      .on(
                        "click",
                        LivingOutlineMessage.StartedEditDayTitle({
                          dayId: day.id,
                          title: day.title,
                        }),
                      )
                      .children(
                        (() => {
                          const raw =
                            day.title.trim() ||
                            (bucket ? DEFAULT_BUCKET_TITLE : DEFAULT_DAY_TITLE);
                          const sep = dayLabel.chipLabel.indexOf(" · ");
                          if (sep >= 0) {
                            const stripped = dayLabel.chipLabel
                              .slice(sep + 3)
                              .trim();
                            if (stripped !== "") {
                              return stripped;
                            }
                          }
                          return raw;
                        })(),
                      ),
                dayLabel.dateRangeNote !== undefined
                  ? h.span
                      .class("wb-out__day-shift-note")
                      .attr("title", "Arrival date differs from departure date")
                      .children(dayLabel.dateRangeNote)
                  : null,
                dateBadgeText !== ""
                  ? h.button
                      .attr("type", "button")
                      .class(
                        "wb-out__date-badge",
                        formattedDate === "" && "wb-out__date-badge--flex",
                      )
                      .on(
                        "click",
                        LivingOutlineMessage.OpenedDayPopover({
                          dayId: day.id,
                        }),
                      )
                      .children(dateBadgeText)
                  : null,
                h.span
                  .class("wb-out__marginalia")
                  .attr(
                    "title",
                    marginalia.warnings.length > 0
                      ? marginalia.warnings.join("\n")
                      : undefined,
                  )
                  .children(
                    marginalia.text,
                    marginalia.warnings.length > 0
                      ? h.span
                          .class("wb-out__warn-mark")
                          .attr("aria-hidden", "true")
                          .attr(
                            "title",
                            `${marginalia.warnings.length} warnings`,
                          )
                          .children(WARNING_EMOJI)
                      : null,
                  ),
              ),
              h.div
                .class(
                  "wb-out__section-actions",
                  isConfirmingDelete && "is-open",
                )
                .children(
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn", isHoisted && "is-active")
                    .attr(
                      "title",
                      isHoisted ? "Show all trip" : "Focus this section",
                    )
                    .on(
                      "click",
                      LivingOutlineMessage.ClickedScope({
                        id: isHoisted ? "" : day.id,
                      }),
                    )
                    .children(isHoisted ? "Unfocus" : "Focus"),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .attr("title", "Edit date / flex / note")
                    .on(
                      "click",
                      LivingOutlineMessage.OpenedDayPopover({ dayId: day.id }),
                    )
                    .children("Date"),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .attr("title", "Add option group to compare alternatives")
                    .on(
                      "click",
                      LivingOutlineMessage.ClickedAddGroup({ dayId: day.id }),
                    )
                    .children("+ Compare"),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .disabled(dayIdx === 0)
                    .attr("aria-label", "Move section up")
                    .on(
                      "click",
                      LivingOutlineMessage.ClickedMoveDay({
                        dayId: day.id,
                        direction: MOVE_UP,
                      }),
                    )
                    .children("↑"),
                  h.button
                    .attr("type", "button")
                    .class("wb-out__ghost-btn")
                    .disabled(dayIdx >= trip.days.length - 1)
                    .attr("aria-label", "Move section down")
                    .on(
                      "click",
                      LivingOutlineMessage.ClickedMoveDay({
                        dayId: day.id,
                        direction: MOVE_DOWN,
                      }),
                    )
                    .children("↓"),
                  isConfirmingDelete
                    ? h.span.class("wb-out__confirm").children(
                        "Delete?",
                        h.button
                          .attr("type", "button")
                          .class("wb-out__ghost-btn")
                          .on("click", LivingOutlineMessage.CanceledDeleteDay())
                          .children("Cancel"),
                        h.button
                          .attr("type", "button")
                          .class("wb-out__btn-danger")
                          .on(
                            "click",
                            LivingOutlineMessage.ConfirmedDeleteDay({
                              dayId: day.id,
                            }),
                          )
                          .children("Delete"),
                      )
                    : h.button
                        .attr("type", "button")
                        .class("wb-out__ghost-btn", "wb-out__ghost-btn--danger")
                        .attr("aria-label", `Delete ${day.title}`)
                        .on(
                          "click",
                          LivingOutlineMessage.RequestedDeleteDay({
                            dayId: day.id,
                          }),
                        )
                        .children("×"),
                ),
            ),
          renderDayPopover(day.id),
          day.note !== undefined && day.note.trim() !== ""
            ? h.p.class("wb-out__day-note").children(day.note)
            : null,
          gapsNode,
          !collapsed
            ? h.div.class("wb-out__rows").children(
                h.div
                  .class(
                    "wb-out__schedule",
                    scheduleDropActive && "is-drop-target",
                  )
                  .dropTarget({
                    accepts: [DRAG_TYPE],
                    dropEffect: DROP_EFFECT_MOVE,
                  })
                  .on("dragenter", () =>
                    LivingOutlineMessage.DraggedOverDropTarget({
                      zone: DROP_ZONE_DAY,
                      targetId: day.id,
                      position: DROP_POSITION_ON,
                    }),
                  )
                  .on("dragleave", () =>
                    LivingOutlineMessage.DragLeftDropTarget({
                      zone: DROP_ZONE_DAY,
                      targetId: day.id,
                    }),
                  )
                  .on("drop", ({ data }) => {
                    const draggedId = data[DRAG_TYPE];
                    if (draggedId === undefined || draggedId === "") {
                      return undefined;
                    }
                    return LivingOutlineMessage.DroppedOnTarget({
                      id: draggedId,
                      zone: DROP_ZONE_DAY,
                      targetId: day.id,
                      position: DROP_POSITION_ON,
                    });
                  })
                  .children(
                    scheduledEntries.map((entry) => renderEntryNode(entry)),
                    !gapFilterActive
                      ? renderCaptureRow(
                          day.id,
                          "Add a thought, @place, or stop…",
                        )
                      : null,
                  ),
                bucket || (gapFilterActive && ideaEntries.length === 0)
                  ? null
                  : h.div
                      .class(
                        "wb-out__ideas",
                        !hasIdeas && ideasCollapsed && "wb-out__ideas--empty",
                        ideasDropActive && "is-drop-target",
                      )
                      .dropTarget({
                        accepts: [DRAG_TYPE],
                        dropEffect: DROP_EFFECT_MOVE,
                      })
                      .on("dragenter", () =>
                        LivingOutlineMessage.DraggedOverDropTarget({
                          zone: DROP_ZONE_DAY_IDEAS,
                          targetId: day.id,
                          position: DROP_POSITION_ON,
                        }),
                      )
                      .on("dragleave", () =>
                        LivingOutlineMessage.DragLeftDropTarget({
                          zone: DROP_ZONE_DAY_IDEAS,
                          targetId: day.id,
                        }),
                      )
                      .on("drop", ({ data }) => {
                        const draggedId = data[DRAG_TYPE];
                        if (draggedId === undefined || draggedId === "") {
                          return undefined;
                        }
                        return LivingOutlineMessage.DroppedOnTarget({
                          id: draggedId,
                          zone: DROP_ZONE_DAY_IDEAS,
                          targetId: day.id,
                          position: DROP_POSITION_ON,
                        });
                      })
                      .children(
                        ...(!hasIdeas && ideasCollapsed
                          ? [
                              h.button
                                .attr("type", "button")
                                .class("wb-out__ideas-add")
                                .on(
                                  "click",
                                  LivingOutlineMessage.ClickedToggleDayIdeas({
                                    dayId: day.id,
                                  }),
                                )
                                .children("+ idea"),
                            ]
                          : [
                              h.div.class("wb-out__ideas-head").children(
                                h.button
                                  .attr("type", "button")
                                  .class("wb-out__ideas-toggle")
                                  .attr(
                                    "aria-expanded",
                                    ideasCollapsed ? "false" : "true",
                                  )
                                  .on(
                                    "click",
                                    LivingOutlineMessage.ClickedToggleDayIdeas({
                                      dayId: day.id,
                                    }),
                                  )
                                  .children(
                                    h.span
                                      .class(
                                        "wb-out__ideas-chevron",
                                        ideasCollapsed && "is-collapsed",
                                      )
                                      .attr("aria-hidden", "true")
                                      .children(renderChevronIcon()),
                                    h.span
                                      .class(
                                        "wb-out__emoji",
                                        "wb-out__emoji--ideas",
                                      )
                                      .attr("aria-hidden", "true")
                                      .children(BUCKET_EMOJI),
                                    h.span
                                      .class("wb-out__ideas-label")
                                      .children(
                                        `${DAY_IDEAS_LABEL} · ${ideaEntries.length}`,
                                      ),
                                  ),
                              ),
                              !ideasCollapsed
                                ? h.div
                                    .class("wb-out__ideas-body")
                                    .children(
                                      ideaEntries.length > 0
                                        ? h.div
                                            .class(
                                              "wb-out__rows",
                                              "wb-out__rows--ideas",
                                            )
                                            .children(
                                              ideaEntries.map((entry) =>
                                                renderEntryNode(entry),
                                              ),
                                            )
                                        : null,
                                      !gapFilterActive
                                        ? renderCaptureRow(
                                            dayIdeasZone,
                                            DAY_IDEAS_CAPTURE_PLACEHOLDER,
                                            "wb-out__capture-wrap--idea",
                                          )
                                        : null,
                                    )
                                : null,
                            ]),
                      ),
              )
            : null,
        );
    };

    const inboxEntriesList = rootInboxEntries(trip);
    const looseDropActive =
      model.dropHover !== null &&
      ((model.dropHover.zone === DROP_ZONE_LOOSE &&
        model.dropHover.targetId === LOOSE_DROP_TARGET_ID) ||
        (model.dropHover.zone === DROP_ZONE_ROW &&
          inboxEntriesList.some(
            (entry) => entry.id === model.dropHover?.targetId,
          )));
    const showFullInbox =
      !gapFilterActive &&
      scope.kind === "all" &&
      (trip.days.length === 0 ||
        inboxEntriesList.length > 0 ||
        model.inboxExpanded);

    const renderInboxSection = () => {
      if (scope.kind !== "all") {
        return null;
      }
      if (!showFullInbox) {
        return null;
      }
      return h.section
        .key("inbox")
        .class(
          "wb-out__section",
          "wb-out__section--inbox",
          looseDropActive && "is-drop-target",
        )
        .attr("aria-label", "Loose thoughts")
        .dropTarget({ accepts: [DRAG_TYPE], dropEffect: DROP_EFFECT_MOVE })
        .on("dragenter", () =>
          LivingOutlineMessage.DraggedOverDropTarget({
            zone: DROP_ZONE_LOOSE,
            targetId: LOOSE_DROP_TARGET_ID,
            position: DROP_POSITION_ON,
          }),
        )
        .on("dragleave", () =>
          LivingOutlineMessage.DragLeftDropTarget({
            zone: DROP_ZONE_LOOSE,
            targetId: LOOSE_DROP_TARGET_ID,
          }),
        )
        .on("drop", ({ data }) => {
          const draggedId = data[DRAG_TYPE];
          if (draggedId === undefined || draggedId === "") {
            return undefined;
          }
          return LivingOutlineMessage.DroppedOnTarget({
            id: draggedId,
            zone: DROP_ZONE_LOOSE,
            targetId: LOOSE_DROP_TARGET_ID,
            position: DROP_POSITION_ON,
          });
        })
        .children(
          h.header
            .class("wb-out__section-head")
            .children(
              h.span
                .class("wb-out__emoji")
                .attr("aria-hidden", "true")
                .children(INBOX_EMOJI),
              h.div
                .class("wb-out__section-head-main")
                .children(
                  h.span
                    .class("wb-out__section-label")
                    .children("Loose thoughts"),
                  inboxEntriesList.length > 0
                    ? h.span
                        .class("wb-out__marginalia")
                        .children(
                          inboxEntriesList.length === 1
                            ? "1 item"
                            : `${inboxEntriesList.length} items`,
                        )
                    : null,
                ),
            ),
          h.div.class("wb-out__rows").children(
            inboxEntriesList.map((entry) => renderEntryNode(entry)),
            renderCaptureRow(
              INBOX_ZONE,
              "Jot a thought, @place, or paste a Maps link…",
            ),
          ),
        );
    };

    const windowLabel =
      trip.window !== undefined && trip.window.trim() !== ""
        ? trip.window.trim()
        : trip.startDate !== undefined
          ? `Starts ${formatShortDate(trip.startDate)}`
          : "";

    const scopeTitle =
      scope.kind === "day"
        ? scope.day.title
        : scope.kind === "entry"
          ? scope.entry.title
          : "";

    const topbar = h.div.class("wb-out__topbar").children(
      h.div.class("wb-out__summary-row").children(
        h.div.class("wb-out__summary").children(
          h.span
            .class("wb-out__budget-booked")
            .children(`Booked ${formatCost(trip, budget.bookedMinor)}`),
          h.span
            .class("wb-out__dot-sep")
            .attr("aria-hidden", "true")
            .children("·"),
          h.span
            .class("wb-out__budget-planned")
            .children(`Planned ${formatCost(trip, budget.plannedMinor)}`),
          budget.ideasMinor > 0
            ? h.span
                .class("wb-out__dot-sep")
                .attr("aria-hidden", "true")
                .children("·")
            : null,
          budget.ideasMinor > 0
            ? h.span
                .class("wb-out__budget-ideas")
                .children(`Ideas ${formatCost(trip, budget.ideasMinor)}`)
            : null,
          windowLabel !== ""
            ? h.span
                .class("wb-out__dot-sep")
                .attr("aria-hidden", "true")
                .children("·")
            : null,
          windowLabel !== ""
            ? h.span.class("wb-out__window").children(windowLabel)
            : null,
          tripWarningList.length > 0
            ? h.span
                .class("wb-out__warn-count")
                .attr("title", tripWarningList.join("\n"))
                .children(
                  tripWarningList.length === 1
                    ? "1 note"
                    : `${tripWarningList.length} notes`,
                )
            : null,
          budget.missingCurrencies.length > 0
            ? h.span
                .class("wb-out__fx-missing")
                .attr(
                  "title",
                  `No FX rate set for ${budget.missingCurrencies.join(", ")}. Add rates in Trip settings.`,
                )
                .children(
                  `${WARNING_EMOJI} Missing FX: ${budget.missingCurrencies.join(", ")}`,
                )
            : null,
        ),
        h.div
          .class("wb-out__top-actions")
          .children(
            scope.kind === "all" && !showFullInbox
              ? h.button
                  .attr("type", "button")
                  .class("wb-out__ghost-btn")
                  .on("click", LivingOutlineMessage.ClickedOpenInboxCapture())
                  .children("+ Loose thought")
              : null,
          ),
      ),
      scope.kind !== "all"
        ? h.nav
            .class("wb-out__breadcrumb")
            .attr("aria-label", "Scope breadcrumb")
            .children(
              h.div.class("wb-out__crumb-trail").children(
                h.button
                  .attr("type", "button")
                  .class("wb-out__crumb-link")
                  .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                  .children("All trip"),
                h.span.attr("aria-hidden", "true").children("/"),
                scope.kind === "entry" && scope.day !== undefined
                  ? h.button
                      .attr("type", "button")
                      .class("wb-out__crumb-link")
                      .on(
                        "click",
                        LivingOutlineMessage.ClickedScope({ id: scope.day.id }),
                      )
                      .children(scope.day.title)
                  : null,
                scope.kind === "entry" && scope.day !== undefined
                  ? h.span.attr("aria-hidden", "true").children("/")
                  : null,
                h.span.class("wb-out__crumb-current").children(scopeTitle),
              ),
              h.button
                .attr("type", "button")
                .class("wb-out__show-all")
                .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                .children("Show all"),
            )
        : null,
      trip.days.length > 1
        ? h.nav
            .class("wb-out__jumps")
            .attr("aria-label", "Jump to day")
            .children(
              trip.days.filter(dayMatchesGapFilter).map((day) => {
                const bucket = isBucketDay(day);
                const dayLabel = dayLabelFor(dayLabels, day);
                const active =
                  (scope.kind === "day" && scope.day.id === day.id) ||
                  (scope.kind === "entry" && scope.day?.id === day.id);
                return h.button
                  .key(`jump:${day.id}`)
                  .attr("type", "button")
                  .class("wb-out__jump", active && "is-active")
                  .on(
                    "click",
                    LivingOutlineMessage.ClickedJumpDay({ dayId: day.id }),
                  )
                  .children(
                    bucket
                      ? h.span
                          .class("wb-out__emoji", "wb-out__emoji--jump")
                          .attr("aria-hidden", "true")
                          .children(BUCKET_EMOJI)
                      : dayDate(trip, day.id) !== ""
                        ? h.span
                            .class("wb-out__emoji", "wb-out__emoji--jump")
                            .attr("aria-hidden", "true")
                            .children(DATE_EMOJI)
                        : null,
                    h.span.children(dayLabel.chipLabel),
                  );
              }),
            )
        : null,
    );

    const visibleDays =
      scope.kind === "all"
        ? trip.days.filter(dayMatchesGapFilter).map((day) =>
            renderDaySection(
              day,
              trip.days.findIndex((item) => item.id === day.id),
            ),
          )
        : scope.kind === "day"
          ? dayMatchesGapFilter(scope.day)
            ? [
                renderDaySection(
                  scope.day,
                  trip.days.findIndex((day) => day.id === scope.day.id),
                ),
              ]
            : []
          : [];

    const hoistedEntryView =
      scope.kind === "entry" && entryMatchesGapFilter(scope.entry)
        ? h.section
            .class("wb-out__section")
            .attr("aria-label", scope.entry.title)
            .children(renderEntryNode(scope.entry))
        : null;

    const filterEmptyView =
      gapFilterActive && visibleDays.length === 0 && hoistedEntryView === null
        ? h.section
            .class("wb-out__section", "wb-out__filter-empty")
            .attr("aria-live", "polite")
            .children(
              h.p
                .class("wb-out__filter-empty-title")
                .children(
                  scope.kind === "all"
                    ? gapFilter === "unbooked"
                      ? "No unbooked items in this trip"
                      : "No gaps in this trip"
                    : gapFilter === "unbooked"
                      ? "No unbooked items in this day"
                      : "No gaps in this day",
                ),
              scope.kind !== "all"
                ? h.button
                    .attr("type", "button")
                    .class("wb-out__show-all")
                    .on("click", LivingOutlineMessage.ClickedScope({ id: "" }))
                    .children("Show all")
                : null,
            )
        : null;

    const footerTargetDay =
      scope.kind === "day"
        ? scope.day
        : scope.kind === "entry" && scope.entry.dayId !== undefined
          ? findDay(trip, scope.entry.dayId)
          : trip.days[trip.days.length - 1];
    const footerDayTarget = footerTargetDay?.id ?? NO_DAY_VALUE;
    const footerCompareTitle =
      footerTargetDay !== undefined
        ? `Add option group to “${footerTargetDay.title}”`
        : "Add option group";

    const footer = h.footer.class("wb-out__footer").children(
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .on("click", LivingOutlineMessage.ClickedAddDay())
        .children("+ Day"),
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .on("click", LivingOutlineMessage.ClickedAddBucket())
        .children("+ Idea bucket"),
      h.button
        .attr("type", "button")
        .class("wb-out__footer-btn")
        .attr("title", footerCompareTitle)
        .on(
          "click",
          LivingOutlineMessage.ClickedAddGroup({ dayId: footerDayTarget }),
        )
        .children("+ Compare (here)"),
    );

    return h.div
      .class("wb-out")
      .children(
        topbar,
        h.div
          .class("wb-out__scroll")
          .children(
            h.div
              .class("wb-out__doc")
              .children(
                renderInboxSection(),
                visibleDays,
                hoistedEntryView,
                filterEmptyView,
                footer,
              ),
          ),
      );
  },
});

// Uses the tracked @token, or re-detects one from the field text after a focusout closed the menu.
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
function resolvePickedAtOption(
  trip: Trip,
  model: LivingOutlineModel,
  source: string,
  result: FoundPlace,
): {
  nextModel: LivingOutlineModel;
  actions?: Action[];
  focusCaptureZone?: string;
  focusEntryId?: Id;
} {
  if (source.startsWith(CAPTURE_SOURCE_PREFIX)) {
    const zone = source.slice(CAPTURE_SOURCE_PREFIX.length);
    const draft = draftOf(model, zone);
    const token = atQueryForPickedSource(
      trip,
      model,
      source,
      draft.text,
      draft.cursor,
    );
    const stripped =
      token !== null ? stripAtToken(draft.text, token) : draft.text.trim();
    const nextText = stripped !== "" ? stripped : result.name;
    const localId = placeIdFromFound(result);
    const nextDraft: CaptureDraft = {
      ...draft,
      text: nextText,
      cursor: nextText.length,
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
    };
  }

  if (source.startsWith(ENTRY_SOURCE_PREFIX)) {
    const entryId = source.slice(ENTRY_SOURCE_PREFIX.length);
    const entry = findEntry(trip, entryId);
    if (!entry) {
      return { nextModel: { ...model, at: null } };
    }
    const editingTitle =
      model.editingEntry?.id === entryId
        ? model.editingEntry.title
        : entry.title;
    const editingCursor =
      model.editingEntry?.id === entryId
        ? model.editingEntry.cursor
        : editingTitle.length;
    const token = atQueryForPickedSource(
      trip,
      model,
      source,
      editingTitle,
      editingCursor,
    );
    const stripped =
      token !== null ? stripAtToken(editingTitle, token) : editingTitle.trim();
    const nextTitle = stripped !== "" ? stripped : result.name;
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
        ? { ...model.editingEntry, title: nextTitle, cursor: nextTitle.length }
        : model.editingEntry;

    return {
      nextModel: { ...model, at: null, editingEntry: nextEditing },
      actions,
      focusEntryId: entry.id,
    };
  }

  return { nextModel: { ...model, at: null } };
}

export const LivingOutline = LivingOutlineDefinition;
