import { Effect, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, UiSchema, View } from "effect/ui";
import { Html } from "effect/ui/html";
import { searchRemotePlaces } from "../location.ts";
import type { Entry, Id, Trip } from "../types.ts";
import { Actions, EntryData, TripData } from "../ui.ts";
import { FoundPlaceSchema, PHOTON_SEARCH_ERROR, RemoteSearchStateSchema } from "../uiShared.ts";
import {
  POINTER_DRAG_THRESHOLD_PX,
  collectArcPillDropCandidates,
  collectPointerDropCandidates,
  computeAutoScrollDelta,
  resolvePointerDropTarget,
  sameDropTarget,
  shouldIgnorePointerDrag,
  type PointerDropTarget,
} from "./pointerDrag.ts";

// Named constants for zone keys, keyboard grammar, and display formatting.
export const INBOX_ZONE = "inbox";
export const OPTION_ZONE_PREFIX = "option:";
export const AFTER_ZONE_PREFIX = "after:";
export const DAY_IDEAS_ZONE_PREFIX = "day-ideas:";
export const CAPTURE_SOURCE_PREFIX = "capture:";
export const ENTRY_SOURCE_PREFIX = "entry:";
export const NO_DAY_VALUE = "";
export const BUCKET_KIND = "bucket";
export const GROUP_KIND = "group";
export const NOTE_KIND = "note";
export const VISIT_KIND = "visit";
export const DEFAULT_DAY_TITLE = "Untitled day";
export const DEFAULT_BUCKET_TITLE = "Ideas";
export const DEFAULT_GROUP_TITLE = "Compare options";
export const DEFAULT_OPTION_TITLE = "Option";
export const DAY_IDEAS_LABEL = "Day ideas";
export const DAY_IDEAS_CAPTURE_PLACEHOLDER = "Add idea to this day…";
export const LEG_TIMING_INVALID_LABEL = "Check arrival time";
export const LEG_TIMING_SEPARATOR = " · ";
export const FACT_SEPARATOR = " · ";
export const INLINE_TIME_LOADED_PREFIX = "Loaded ";
export const INLINE_TIME_LOADED_SUFFIX = " — click to adjust";
export const INLINE_DATE_RANGE_SEPARATOR = "–";
export const INLINE_CHIP_SEPARATOR = " · ";
export const NO_SLASH_INDEX = -1;
export const SLASH_MENU_LABEL = "Commands";
export const SLASH_EMPTY_LABEL = "No commands match";
export { SOFT_TIME_OPTIONS } from "../uiShared.ts";
const PHOTON_FAILURE_FALLBACK = PHOTON_SEARCH_ERROR;
export const MAX_ID_ATTEMPTS = 100;
export const MINUTES_PER_HOUR = 60;
export const COORD_DECIMALS = 4;
export const MOVE_UP = -1;
export const MOVE_DOWN = 1;

// Drag-and-drop vocabulary shared by map-to-outline reveal and pointer/HTML5 drag targets.
export const DRAG_TYPE = "application/x-waybook-entry";
export const DROP_EFFECT_MOVE = "move";
export const DROP_ZONE_ROW = "row";
export const DROP_ZONE_DAY = "day";
export const DROP_ZONE_DAY_IDEAS = "dayIdeas";
export const DROP_ZONE_LOOSE = "loose";
export const DROP_ZONE_GROUP = "group";
export const DROP_POSITION_BEFORE = "before";
export const DROP_POSITION_AFTER = "after";
export const DROP_POSITION_ON = "on";
export const LOOSE_DROP_TARGET_ID = "loose";
export const SCROLL_BEHAVIOR_SMOOTH = "smooth";
export const SCROLL_BLOCK_CENTER = "center";

const DROP_ZONES = [
  DROP_ZONE_ROW,
  DROP_ZONE_DAY,
  DROP_ZONE_DAY_IDEAS,
  DROP_ZONE_LOOSE,
  DROP_ZONE_GROUP,
] as const;
const DROP_POSITIONS = [DROP_POSITION_BEFORE, DROP_POSITION_AFTER, DROP_POSITION_ON] as const;

export type DropZone = (typeof DROP_ZONES)[number];
export type DropPosition = (typeof DROP_POSITIONS)[number];
export type IdeaMode = "idea" | "scheduled" | "unchanged";

export const KEY_ENTER = "Enter";
export const KEY_ESCAPE = "Escape";
export const KEY_TAB = "Tab";
export const KEY_ARROW_UP = "ArrowUp";
export const KEY_ARROW_DOWN = "ArrowDown";
export const KEY_BACKSPACE = "Backspace";

// Row action rail and inline action strip vocabulary.
export const MORE_ACTIONS_LABEL = "More actions";
export const MORE_ACTIONS_GLYPH = "⋯";
export const ACTIONS_ID_PREFIX = "wb-actions-";
export const ACTION_MOVE_TO_LABEL = "Move to…";
export const ACTION_EDIT_DETAILS_LABEL = "Edit details…";
export const ACTION_SCHEDULE_LABEL = "Schedule";
export const ACTION_MAKE_IDEA_LABEL = "Make idea";
export const ACTION_MARK_BOOKED_LABEL = "Mark booked";
export const ACTION_UNMARK_BOOKED_LABEL = "Unmark booked";
export const ACTION_DELETE_LABEL = "Delete";
export const ACTION_CANCEL_LABEL = "Cancel";
export const MISSING_FX_RATE_PREFIX = "Add ";
export const MISSING_FX_RATE_SUFFIX = " rate";
export const LOOSE_COLLAPSE_THRESHOLD = 6;
export const AT_QUERY_CLAUSE_BREAK_PATTERN =
  /(?:\s+(?:at|for|on|by|tomorrow|today|tonight|next)\b|\s+[~≈]|\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)\b)/i;
export const GAP_FILTER_ALL = "all";
export const GAP_FILTER_GAPS = "gaps";
export const GAP_FILTER_UNBOOKED = "unbooked";
export type GapFilterValue =
  | typeof GAP_FILTER_ALL
  | typeof GAP_FILTER_GAPS
  | typeof GAP_FILTER_UNBOOKED;
export const DEFAULT_STAY_TITLE = "Stay";
export const DEFAULT_LEG_TITLE = "Leg";

// Timeline gap kinds, labels, hints, and one-tap resolutions.
export const GAP_KIND_MISSING_STAY = "missing-stay";
export const GAP_KIND_MISSING_LEG = "missing-leg";
const GAP_KIND_UNBOOKED_STAY = "unbooked-stay";
const GAP_KIND_UNBOOKED_LEG = "unbooked-leg";
export const GAP_KIND_UNLOCATED_PLACE = "unlocated-place";
const GAP_KIND_TIME_OVERLAP = "time-overlap";
const GAP_KIND_BOOKED_CLASH = "booked-clash";
export const GAP_KIND_EMPTY_DAY = "empty-day";
export const GAP_ACTION_ADD_STAY = "add-stay";
export const GAP_ACTION_ADD_LEG = "add-leg";
export const GAP_ACTION_MARK_BOOKED = "mark-booked";
export const GAP_ACTION_LOCATE_PLACES = "locate-places";
const GAP_ACTION_NONE = "";
export type GapQuickAction =
  | typeof GAP_ACTION_ADD_STAY
  | typeof GAP_ACTION_ADD_LEG
  | typeof GAP_ACTION_MARK_BOOKED
  | typeof GAP_ACTION_LOCATE_PLACES;
export const GAP_ACTION_LABELS: Record<GapQuickAction, string> = {
  [GAP_ACTION_ADD_STAY]: "Add stay",
  [GAP_ACTION_ADD_LEG]: "Add leg",
  [GAP_ACTION_MARK_BOOKED]: "Mark booked",
  [GAP_ACTION_LOCATE_PLACES]: "Locate on map",
};
export const GAP_KIND_LABELS: Record<string, string> = {
  [GAP_KIND_MISSING_STAY]: "No accommodation planned",
  [GAP_KIND_MISSING_LEG]: "No transport planned",
  [GAP_KIND_UNBOOKED_STAY]: "Stay not booked yet",
  [GAP_KIND_UNBOOKED_LEG]: "Transport not booked yet",
  [GAP_KIND_UNLOCATED_PLACE]: "Places not on map",
  [GAP_KIND_TIME_OVERLAP]: "Overlapping schedule",
  [GAP_KIND_BOOKED_CLASH]: "Clashes with booked item",
};
export const GAP_KIND_HINTS: Record<string, string> = {
  [GAP_KIND_MISSING_STAY]: "Add where you will sleep this night.",
  [GAP_KIND_MISSING_LEG]: "Add how you will get between stops.",
  [GAP_KIND_UNBOOKED_STAY]: "Mark the stay booked once confirmed.",
  [GAP_KIND_UNBOOKED_LEG]: "Mark the transport booked once confirmed.",
  [GAP_KIND_UNLOCATED_PLACE]: "Find coordinates automatically from city search.",
  [GAP_KIND_TIME_OVERLAP]: "Two timed stops overlap — adjust one when ready.",
  [GAP_KIND_BOOKED_CLASH]: "An idea overlaps something already booked.",
};
export const GAP_KIND_ACTIONS: Record<string, GapQuickAction | ""> = {
  [GAP_KIND_MISSING_STAY]: GAP_ACTION_ADD_STAY,
  [GAP_KIND_MISSING_LEG]: GAP_ACTION_ADD_LEG,
  [GAP_KIND_UNBOOKED_STAY]: GAP_ACTION_MARK_BOOKED,
  [GAP_KIND_UNBOOKED_LEG]: GAP_ACTION_MARK_BOOKED,
  [GAP_KIND_UNLOCATED_PLACE]: GAP_ACTION_LOCATE_PLACES,
  [GAP_KIND_TIME_OVERLAP]: GAP_ACTION_NONE,
  [GAP_KIND_BOOKED_CLASH]: GAP_ACTION_NONE,
};
export const DISPLAYED_GAP_KINDS: ReadonlySet<string> = new Set([
  GAP_KIND_MISSING_STAY,
  GAP_KIND_MISSING_LEG,
  GAP_KIND_UNBOOKED_STAY,
  GAP_KIND_UNBOOKED_LEG,
  GAP_KIND_UNLOCATED_PLACE,
  GAP_KIND_TIME_OVERLAP,
  GAP_KIND_BOOKED_CLASH,
]);
export const REAL_GAP_KINDS: ReadonlySet<string> = new Set([
  GAP_KIND_MISSING_STAY,
  GAP_KIND_MISSING_LEG,
  GAP_KIND_TIME_OVERLAP,
  GAP_KIND_BOOKED_CLASH,
  GAP_KIND_EMPTY_DAY,
]);
export const GAP_SUMMARY_SEPARATOR = " · ";
export const CLASH_BADGE_PREFIX = "Clashes with booked ";
export const CLASH_BADGE_FALLBACK = "Clashes with booked item";

export const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
export const TIME_PATTERN = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const PendingPlaceSchema = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
});
export type PendingPlace = typeof PendingPlaceSchema.Type;

export const RemoteStateSchema = RemoteSearchStateSchema;

const AtStateSchema = Schema.Struct({
  source: Schema.String,
  query: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
  activeIndex: Schema.Number,
  remote: RemoteStateSchema,
});
export type AtState = typeof AtStateSchema.Type;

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
  captureKind: Schema.optional(Schema.Literals(["visit", "stay", "meal", "leg", "note"])),
  dismissed: Schema.Array(Schema.String),
  dismissedTokenKeys: Schema.optional(Schema.Array(Schema.String)),
});
export type CaptureDraft = typeof CaptureDraftSchema.Type;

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
export type PendingEntryCommit = typeof PendingEntryCommitSchema.Type;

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

export const TRANSIT_MODE_OPTIONS = [
  "walk",
  "cycle",
  "drive",
  "train",
  "flight",
  "ferry",
  "bus",
] as const;

export const TRANSIT_MODE_LABELS: Record<(typeof TRANSIT_MODE_OPTIONS)[number] | "other", string> =
  {
    walk: "Walk",
    cycle: "Cycle",
    drive: "Drive",
    train: "Train",
    flight: "Flight",
    ferry: "Ferry",
    bus: "Bus",
    other: "Other",
  };

const StayPopoverSchema = Schema.Struct({
  entryId: Schema.String,
  date: Schema.String,
  endDate: Schema.String,
  booked: Schema.Boolean,
  error: Schema.String,
});

const TransitPopoverSchema = Schema.Struct({
  entryId: Schema.String,
  mode: Schema.String,
  time: Schema.String,
  endTime: Schema.String,
  number: Schema.String,
  booked: Schema.Boolean,
  error: Schema.String,
});

export const InlinePopoverSchema = UiSchema.TaggedEnum({
  None: {},
  Day: { data: DayPopoverSchema },
  Time: { data: TimePopoverSchema },
  Cost: { data: CostPopoverSchema },
  Stay: { data: StayPopoverSchema },
  Transit: { data: TransitPopoverSchema },
});

const DropHoverSchema = Schema.Struct({
  zone: Schema.Literals(["row", "day", "dayIdeas", "loose", "group"]),
  targetId: Schema.String,
  position: Schema.Literals(["before", "after", "on"]),
});

const LivingOutlineModelSchema = Schema.Struct({
  collapsedDayIds: Schema.Array(Schema.String),
  collapsedDayIdeaIds: Schema.Array(Schema.String),
  collapsedGroupIds: Schema.Array(Schema.String),
  openEmptyIdeaDayIds: Schema.Array(Schema.String),
  inboxExpanded: Schema.Boolean,
  inboxToggled: Schema.optional(Schema.Boolean),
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

const LivingOutlineProps = Schema.Struct({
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
  OpenQuickImport: {
    dayId: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.Literals(["auto", "stay-options", "flight-options"])),
    groupId: Schema.optional(Schema.String),
  },
  AcceptProposal: { proposalId: Schema.String },
  PreviewProposal: { proposalId: Schema.String },
  TryProposalOnBranch: { proposalId: Schema.String },
  DismissProposal: { proposalId: Schema.String },
  OptimizeRoute: { dayId: Schema.String },
  LocateDayPlaces: { dayId: Schema.String },
  ActiveScrollDay: { dayId: Schema.String },
  HoverEntry: { entryId: Schema.String },
  OpenBudget: {},
  OpenFormula: { dayId: Schema.String },
  OpenDayJump: {},
  VoteOption: { entryId: Schema.String, vote: Schema.Literals(["up", "veto"]) },
});

export const LivingOutlineMessage = UiSchema.TaggedEnum({
  ResetForTrip: {},
  ClearedStaleRefs: {},
  BlurredDayTitle: {},
  LeftDayHead: { dayId: Schema.String },
  ClickedJumpDay: { dayId: Schema.String },
  ClickedToggleDay: { dayId: Schema.String },
  ClickedToggleDayIdeas: { dayId: Schema.String },
  ClickedScope: { id: Schema.String },
  ClickedOpenInboxCapture: {},
  ClickedToggleInbox: {},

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
      GAP_ACTION_LOCATE_PLACES,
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
  ClickedToggleGroup: { groupId: Schema.String },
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
  OpenedStayPopover: { entryId: Schema.String },
  UpdatedStayPopover: {
    field: Schema.Literals(["date", "endDate", "booked"]),
    value: Schema.String,
  },
  SubmittedStayPopover: {},
  OpenedTransitPopover: { entryId: Schema.String },
  UpdatedTransitPopover: {
    field: Schema.Literals(["mode", "time", "endTime", "number", "booked"]),
    value: Schema.String,
  },
  SubmittedTransitPopover: {},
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
  ClearedCaptureKind: { zone: Schema.String },
  AppliedCaptureSuggestion: {
    zone: Schema.String,
    kind: Schema.Literals(["time", "softTime", "duration", "cost", "booked", "hedge"]),
    value: Schema.String,
  },
  AppliedEntrySuggestion: {
    entryId: Schema.String,
    kind: Schema.Literals(["time", "softTime", "duration", "cost", "booked", "hedge"]),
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

  ClickedAcceptProposal: { proposalId: Schema.String },
  ClickedPreviewProposal: { proposalId: Schema.String },
  ClickedTryProposalOnBranch: { proposalId: Schema.String },
  ClickedDismissProposal: { proposalId: Schema.String },
  ClickedOptimizeRoute: { dayId: Schema.String },
  ClickedOpenQuickImport: {
    dayId: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.Literals(["auto", "stay-options", "flight-options"])),
    groupId: Schema.optional(Schema.String),
  },
  ActiveScrollDayChanged: { dayId: Schema.String },
  HoveredEntry: { entryId: Schema.String },
  ClickedOpenBudget: {},
  ClickedOpenFormula: { dayId: Schema.String },
  ClickedOpenDayJump: {},
  ClickedVoteOption: { entryId: Schema.String, vote: Schema.Literals(["up", "veto"]) },
});

export type LivingOutlineMessageValue = typeof LivingOutlineMessage.Type;

export const LivingOutlineComponent = Html.component({
  name: "LivingOutline",
  props: LivingOutlineProps,
  model: LivingOutlineModelSchema,
  message: LivingOutlineMessage,
  events: LivingOutlineEvents,
});

export const CloseDayMenuOnEscape = Mount.makeStream(
  "LivingOutline.CloseDayMenuOnEscape",
  {},
  (node: HTMLDetailsElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        const doc = node.ownerDocument;
        const abort = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()));
        doc.addEventListener(
          "keydown",
          (event) => {
            if (event.key === KEY_ESCAPE && node.open) {
              event.preventDefault();
              node.open = false;
            }
          },
          { capture: true, signal: abort.signal },
        );
        doc.addEventListener(
          "pointerdown",
          (event) => {
            if (!node.open) {
              return;
            }
            const target = event.target;
            if (target instanceof Node && node.contains(target)) {
              return;
            }
            node.open = false;
          },
          { capture: true, signal: abort.signal },
        );
      }),
    ),
);

export const CloseActionsOnOutsideClick = Mount.makeStream(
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

export const ClosePopoverOnOutsideClick = Mount.makeStream(
  "LivingOutline.ClosePopoverOnOutsideClick",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>((queue) =>
      Effect.gen(function* () {
        const doc = node.ownerDocument;
        const popoverKey = node.dataset.popoverFor ?? "";
        const abort = new AbortController();
        yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()));
        const isToggleTarget = (target: EventTarget | null): boolean => {
          if (popoverKey === "" || !(target instanceof Element)) {
            return false;
          }
          return target.closest(`[data-popover-toggle="${popoverKey}"]`) !== null;
        };
        const close = () => {
          Queue.offerUnsafe(queue, LivingOutlineMessage.ClosedPopover());
        };
        doc.addEventListener(
          "pointerdown",
          (event) => {
            const target = event.target;
            if (target instanceof Node && node.contains(target)) {
              return;
            }
            if (isToggleTarget(target)) {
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
        doc.addEventListener(
          "focusin",
          (event) => {
            const target = event.target;
            if (target instanceof Node && node.contains(target)) {
              return;
            }
            if (isToggleTarget(target)) {
              return;
            }
            close();
          },
          { capture: true, signal: abort.signal },
        );
      }),
    ),
);

// Keeps horizontal jump-strip fade masks and nudge buttons in sync with scroll bounds.
export const SyncJumpsScroll = Mount.makeStream(
  "LivingOutline.SyncJumpsScroll",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        const scroller = node.querySelector<HTMLElement>(".wb-out__jumps");
        if (scroller === null) {
          return;
        }
        const prevBtn = node.querySelector<HTMLButtonElement>('[data-jump-nudge="prev"]');
        const nextBtn = node.querySelector<HTMLButtonElement>('[data-jump-nudge="next"]');
        const abort = new AbortController();
        const update = () => {
          const maxScroll = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
          const canLeft = maxScroll > 2 && scroller.scrollLeft > 2;
          const canRight = maxScroll > 2 && scroller.scrollLeft < maxScroll - 2;
          node.dataset.canScrollLeft = canLeft ? "true" : "false";
          node.dataset.canScrollRight = canRight ? "true" : "false";
          if (prevBtn !== null) {
            prevBtn.disabled = !canLeft;
          }
          if (nextBtn !== null) {
            nextBtn.disabled = !canRight;
          }
        };
        const scrollStep = (dir: -1 | 1) => {
          const amount = Math.max(180, Math.round(scroller.clientWidth * 0.65));
          scroller.scrollBy({ left: dir * amount, behavior: "smooth" });
        };
        scroller.addEventListener("scroll", update, { passive: true, signal: abort.signal });
        if (prevBtn !== null) {
          prevBtn.addEventListener("click", () => scrollStep(-1), { signal: abort.signal });
        }
        if (nextBtn !== null) {
          nextBtn.addEventListener("click", () => scrollStep(1), { signal: abort.signal });
        }
        let ro: ResizeObserver | null = null;
        if (typeof ResizeObserver === "function") {
          ro = new ResizeObserver(update);
          ro.observe(scroller);
          ro.observe(node);
        }
        update();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            abort.abort();
            ro?.disconnect();
          }),
        );
      }),
    ),
);

// Keeps the mirrored highlight backdrop inside the same horizontal scroll offset as its input.
export const SyncLiveBackdropScroll = Mount.makeStream(
  "LivingOutline.SyncLiveBackdropScroll",
  {},
  (node: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>(() =>
      Effect.gen(function* () {
        const backdrop = node.querySelector<HTMLElement>(".wb-out__live-backdrop");
        const input = node.querySelector<HTMLInputElement>("input");
        if (backdrop === null || input === null) {
          return;
        }
        let rafId: number | null = null;
        const applySync = () => {
          const offset = input.scrollLeft;
          backdrop.style.transform = offset > 0 ? `translateX(-${offset}px)` : "";
        };
        const scheduleSync = () => {
          applySync();
          if (rafId !== null) {
            return;
          }
          rafId = requestAnimationFrame(() => {
            rafId = null;
            applySync();
          });
        };
        const events = [
          "scroll",
          "input",
          "keydown",
          "keyup",
          "pointerup",
          "focus",
          "select",
        ] as const;
        for (const event of events) {
          input.addEventListener(event, scheduleSync, { passive: true });
        }
        let ro: ResizeObserver | null = null;
        if (typeof ResizeObserver === "function") {
          ro = new ResizeObserver(scheduleSync);
          ro.observe(input);
        }
        applySync();
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            if (rafId !== null) {
              cancelAnimationFrame(rafId);
            }
            for (const event of events) {
              input.removeEventListener(event, scheduleSync);
            }
            ro?.disconnect();
            backdrop.style.transform = "";
          }),
        );
      }),
    ),
);

// Smooth Pointer Events drag-to-reorder mounted on the outline root.
// Commits via DroppedOnTarget so Undo, History, and live E2EE sync all stay identical.
export const PointerDragController = Mount.makeStream(
  "LivingOutline.PointerDragController",
  {},
  (root: HTMLElement) =>
    Stream.callback<LivingOutlineMessageValue>((queue) =>
      Effect.gen(function* () {
        const doc = root.ownerDocument;
        const abort = new AbortController();

        let pending: {
          pointerId: number;
          draggedId: string;
          label: string;
          startX: number;
          startY: number;
          lastX: number;
          lastY: number;
          active: boolean;
          target: PointerDropTarget | null;
          ghost: HTMLDivElement | null;
          sourceEl: HTMLElement | null;
          rafId: number | null;
        } | null = null;

        const findScroller = (): HTMLElement | null => {
          const inner = root.querySelector<HTMLElement>(".wb-out__scroll");
          if (inner !== null && inner.scrollHeight > inner.clientHeight) {
            return inner;
          }
          const outer = root.closest<HTMLElement>(".wb-doc-pane");
          if (outer !== null && outer.scrollHeight > outer.clientHeight) {
            return outer;
          }
          return inner ?? outer;
        };

        const updateGhostPosition = (x: number, y: number) => {
          if (pending?.ghost === null || pending?.ghost === undefined) {
            return;
          }
          pending.ghost.style.transform = `translate3d(${Math.round(x + 14)}px, ${Math.round(y + 10)}px, 0)`;
        };

        const clearArcHover = () => {
          for (const el of doc.querySelectorAll<HTMLElement>("[data-arc-drop-day].is-drag-over")) {
            el.classList.remove("is-drag-over");
          }
        };

        const setArcHover = (target: PointerDropTarget | null) => {
          clearArcHover();
          if (target === null || target.isArcPill !== true) {
            return;
          }
          for (const el of doc.querySelectorAll<HTMLElement>("[data-arc-drop-day]")) {
            if (el.getAttribute("data-arc-drop-day") === target.targetId) {
              el.classList.add("is-drag-over");
              break;
            }
          }
        };

        const updateTarget = (x: number, y: number) => {
          if (pending === null || !pending.active) {
            return;
          }
          const arcCandidates = collectArcPillDropCandidates(doc);
          const outlineCandidates = collectPointerDropCandidates(root, pending.draggedId);
          const next = resolvePointerDropTarget(y, [...arcCandidates, ...outlineCandidates], x);
          if (!sameDropTarget(pending.target, next)) {
            pending.target = next;
            setArcHover(next);
            if (next !== null) {
              Queue.offerUnsafe(
                queue,
                LivingOutlineMessage.DraggedOverDropTarget({
                  zone: next.zone,
                  targetId: next.targetId,
                  position: next.position,
                }),
              );
            } else {
              Queue.offerUnsafe(queue, LivingOutlineMessage.DragEnded());
            }
          }
        };

        const stopAutoScroll = () => {
          if (pending !== null && pending.rafId !== null) {
            cancelAnimationFrame(pending.rafId);
            pending.rafId = null;
          }
        };

        const tickAutoScroll = () => {
          if (pending === null || !pending.active) {
            stopAutoScroll();
            return;
          }
          const scroller = findScroller();
          if (scroller !== null) {
            const rect = scroller.getBoundingClientRect();
            const delta = computeAutoScrollDelta(pending.lastY, rect.top, rect.bottom);
            if (delta !== 0) {
              const before = scroller.scrollTop;
              scroller.scrollTop += delta;
              if (scroller.scrollTop !== before) {
                updateTarget(pending.lastX, pending.lastY);
              }
            }
          }
          pending.rafId = requestAnimationFrame(tickAutoScroll);
        };

        const cleanup = () => {
          stopAutoScroll();
          clearArcHover();
          if (pending !== null) {
            pending.ghost?.remove();
            pending.sourceEl?.classList.remove("is-dragging");
          }
          root.classList.remove("is-pointer-dragging");
          pending = null;
        };

        const activateDrag = () => {
          if (pending === null || pending.active) {
            return;
          }
          pending.active = true;
          root.classList.add("is-pointer-dragging");
          for (const el of root.querySelectorAll<HTMLElement>("[data-entry-tree-id]")) {
            if (el.getAttribute("data-entry-tree-id") === pending.draggedId) {
              pending.sourceEl = el;
              el.classList.add("is-dragging");
              break;
            }
          }
          const ghost = doc.createElement("div");
          ghost.className = "wb-out__drag-ghost";
          ghost.setAttribute("aria-hidden", "true");
          ghost.textContent = pending.label || "Moving item…";
          doc.body.appendChild(ghost);
          pending.ghost = ghost;
          updateGhostPosition(pending.lastX, pending.lastY);
          updateTarget(pending.lastX, pending.lastY);
          pending.rafId = requestAnimationFrame(tickAutoScroll);
        };

        const onPointerDown = (event: PointerEvent) => {
          if (
            shouldIgnorePointerDrag(event) ||
            event.button !== 0 ||
            !(event.target instanceof Element)
          ) {
            return;
          }
          const grip = event.target.closest<HTMLElement>("[data-drag-entry-id]");
          if (grip === null || !root.contains(grip)) {
            return;
          }
          const draggedId = grip.getAttribute("data-drag-entry-id");
          if (draggedId === null || draggedId === "") {
            return;
          }
          event.preventDefault();
          cleanup();
          pending = {
            pointerId: event.pointerId,
            draggedId,
            label: grip.getAttribute("data-drag-label") ?? "",
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            active: false,
            target: null,
            ghost: null,
            sourceEl: null,
            rafId: null,
          };
        };

        const onPointerMove = (event: PointerEvent) => {
          if (pending === null || event.pointerId !== pending.pointerId) {
            return;
          }
          pending.lastX = event.clientX;
          pending.lastY = event.clientY;
          if (!pending.active) {
            const dist = Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY);
            if (dist < POINTER_DRAG_THRESHOLD_PX) {
              return;
            }
            activateDrag();
          }
          event.preventDefault();
          updateGhostPosition(event.clientX, event.clientY);
          updateTarget(event.clientX, event.clientY);
        };

        const finishDrag = (commit: boolean) => {
          if (pending === null) {
            return;
          }
          const current = pending;
          cleanup();
          if (!current.active) {
            return;
          }
          if (commit && current.target !== null) {
            Queue.offerUnsafe(
              queue,
              LivingOutlineMessage.DroppedOnTarget({
                id: current.draggedId,
                zone: current.target.zone,
                targetId: current.target.targetId,
                position: current.target.position,
              }),
            );
          } else {
            Queue.offerUnsafe(queue, LivingOutlineMessage.DragEnded());
          }
        };

        const onPointerUp = (event: PointerEvent) => {
          if (pending === null || event.pointerId !== pending.pointerId) {
            return;
          }
          finishDrag(true);
        };

        const onPointerCancel = (event: PointerEvent) => {
          if (pending === null || event.pointerId !== pending.pointerId) {
            return;
          }
          finishDrag(false);
        };

        const onKeyDown = (event: KeyboardEvent) => {
          if (pending !== null && event.key === KEY_ESCAPE) {
            event.preventDefault();
            event.stopPropagation();
            finishDrag(false);
          }
        };

        root.addEventListener("pointerdown", onPointerDown, { signal: abort.signal });
        doc.addEventListener("pointermove", onPointerMove, { signal: abort.signal });
        doc.addEventListener("pointerup", onPointerUp, { signal: abort.signal });
        doc.addEventListener("pointercancel", onPointerCancel, { signal: abort.signal });
        doc.addEventListener("keydown", onKeyDown, { capture: true, signal: abort.signal });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            cleanup();
            abort.abort();
          }),
        );
      }),
    ),
);

const SCROLL_DAY_DEBOUNCE_MS = 160;
const SCROLL_DAY_DESKTOP_MIN_WIDTH = 800;

const ScrollDayObserverArgs = Schema.Struct({
  scopeId: Schema.String,
});

// Tracks which day section the user is reading inside .wb-out__scroll after an actual scroll gesture.
// Never emits on initial mount so trips open on the full overview with city clusters.
export const ScrollDayObserver = Mount.makeStream(
  "LivingOutline.ScrollDayObserver",
  { args: ScrollDayObserverArgs },
  (scroller: HTMLElement, initialArgs, changes) =>
    Stream.callback<LivingOutlineMessageValue>((queue) =>
      Effect.gen(function* () {
        const win = scroller.ownerDocument.defaultView;
        if (win === null) {
          return;
        }
        const abort = new AbortController();
        let currentScopeId = initialArgs.scopeId;
        let lastEmittedDayId = "";
        let timerId: number | null = null;

        const clearTimer = () => {
          if (timerId !== null) {
            win.clearTimeout(timerId);
            timerId = null;
          }
        };

        const resolveVisibleDayId = (): string => {
          const sections = Array.from(scroller.querySelectorAll<HTMLElement>("[data-day-id]"));
          if (sections.length === 0) {
            return "";
          }
          const scrollerRect = scroller.getBoundingClientRect();
          const readingLine = scrollerRect.top + Math.min(scrollerRect.height * 0.28, 180);
          let fallbackAbove = "";
          for (const section of sections) {
            const dayId = section.dataset.dayId ?? "";
            if (dayId === "") {
              continue;
            }
            const rect = section.getBoundingClientRect();
            if (rect.top <= readingLine && rect.bottom > readingLine) {
              return dayId;
            }
            if (rect.top <= readingLine) {
              fallbackAbove = dayId;
            }
          }
          return fallbackAbove !== "" ? fallbackAbove : (sections[0]?.dataset.dayId ?? "");
        };

        const onScroll = () => {
          if (currentScopeId !== "" || win.innerWidth <= SCROLL_DAY_DESKTOP_MIN_WIDTH) {
            clearTimer();
            return;
          }
          clearTimer();
          timerId = win.setTimeout(() => {
            timerId = null;
            if (currentScopeId !== "" || win.innerWidth <= SCROLL_DAY_DESKTOP_MIN_WIDTH) {
              return;
            }
            const dayId = resolveVisibleDayId();
            if (dayId !== "" && dayId !== lastEmittedDayId) {
              lastEmittedDayId = dayId;
              Queue.offerUnsafe(queue, LivingOutlineMessage.ActiveScrollDayChanged({ dayId }));
            }
          }, SCROLL_DAY_DEBOUNCE_MS);
        };

        scroller.addEventListener("scroll", onScroll, { passive: true, signal: abort.signal });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            clearTimer();
            abort.abort();
          }),
        );
        yield* Stream.runForEach(changes, (nextArgs) =>
          Effect.sync(() => {
            if (nextArgs.scopeId !== currentScopeId) {
              currentScopeId = nextArgs.scopeId;
              lastEmittedDayId = "";
              clearTimer();
            }
          }),
        );
      }),
    ),
);

export const SearchPhoton = Command.make(
  "LivingOutline.SearchPhoton",
  { args: { query: Schema.String } },
  ({ query }) =>
    Effect.tryPromise({
      try: () => searchRemotePlaces(query),
      catch: (error) => (error instanceof Error ? error.message : PHOTON_FAILURE_FALLBACK),
    }).pipe(
      Effect.match({
        onSuccess: (results) =>
          LivingOutlineMessage.SucceededPhoton({
            query,
            results: results.map((item) => ({ ...item })),
          }),
        onFailure: (message) => LivingOutlineMessage.FailedPhoton({ query, message }),
      }),
    ),
);

export const SectionRef = Html.ref("LivingOutline.section", "section");
export const EntryRowRef = Html.ref("LivingOutline.entryRow", "div");
export const DayTitleInputRef = Html.ref("LivingOutline.dayTitle", "input");
export const EntryTitleInputRef = Html.ref("LivingOutline.entryTitle", "input");
export const CaptureInputRef = Html.ref("LivingOutline.capture", "input");
export const PopoverInputRef = Html.ref("LivingOutline.popoverInput", "input");
export const silent = () => Component.noop;

export function emptyDraft(): CaptureDraft {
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

export function emptyModel(): LivingOutlineModel {
  return {
    collapsedDayIds: [],
    collapsedDayIdeaIds: [],
    collapsedGroupIds: [],
    openEmptyIdeaDayIds: [],
    inboxExpanded: false,
    inboxToggled: undefined,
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

export type OutlineNode = Html.Element<
  LivingOutlineMessageValue,
  never,
  Html.EventsOf<"div">,
  HTMLDivElement,
  "div"
>;

export type OutlineFormNode = Html.Element<
  LivingOutlineMessageValue,
  never,
  Html.EventsOf<"form">,
  HTMLFormElement,
  "form"
>;

type OutlineOptionNode = Html.Element<
  LivingOutlineMessageValue,
  never,
  Html.EventsOf<"option">,
  HTMLOptionElement,
  "option"
>;

type OutlineBuilder = View.WithTags<
  LivingOutlineMessageValue,
  typeof LivingOutlineProps.Type,
  Html.Elements
>;

type OutlineScope =
  | { readonly kind: "all" }
  | { readonly kind: "day"; readonly day: import("../types.ts").Day }
  | {
      readonly kind: "entry";
      readonly entry: Entry;
      readonly day?: import("../types.ts").Day | undefined;
    };

type GapFilterInfo = {
  readonly matches: boolean;
  readonly entryIds: Set<Id>;
};

export interface OutlineViewState {
  readonly h: OutlineBuilder;
  readonly model: LivingOutlineModel;
  readonly trip: Trip;
  readonly selectedId: string;
  readonly scope: OutlineScope;
  readonly gapFilter: GapFilterValue;
  readonly gapFilterActive: boolean;
  readonly dayLabels: Map<string, import("../dayLabels.ts").DayDisplayLabel>;
  readonly dayCardVisuals: Map<Id, import("./display.ts").DayCardVisualMeta>;
  readonly normalDays: ReadonlyArray<import("../types.ts").Day>;
  readonly gapInfoForDay: (dayId: Id) => GapFilterInfo;
  readonly entryMatchesGapFilter: (entry: Entry) => boolean;
  readonly dayMatchesGapFilter: (day: import("../types.ts").Day) => boolean;
  readonly startedEditAtPointer: (entryId: Id, x: number, y: number) => LivingOutlineMessageValue;
  readonly dayChoiceOptions: () => OutlineOptionNode[];
  readonly dropPositionAt: (y: number, height: number) => DropPosition;
}
