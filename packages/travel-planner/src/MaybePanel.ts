import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import type {
  BranchAnchorDay,
  BranchMode,
  DetourSlot,
  RouteBranchPreview,
  RouteBranchStop,
} from "./detour.ts";
import { listBranchAnchorDays, suggestRejoinDayId } from "./detour.ts";
import { searchPhoton } from "./photon.ts";
import type { Trip } from "./types.ts";
import type { UndoGraph } from "./undoTree.ts";
import "./maybe.css";

const HEADER_TITLE = "Try a maybe city";
const HEADER_SUBTITLE =
  "Preview how a stop fits on the map before changing your plan.";
const SEARCH_PLACEHOLDER = "Search a city…";
const SEARCH_LABEL = "Search a city";
const SEARCH_BUTTON_LABEL = "Search";
const SEARCH_LOADING_MESSAGE = "Searching cities…";
const SEARCH_EMPTY_MESSAGE =
  "No cities found. Try another spelling or enter coordinates manually.";
const SEARCH_FAILURE_FALLBACK =
  "Could not search cities. Check your connection and try again.";
const MANUAL_TOGGLE_LABEL = "Enter coordinates manually";
const MANUAL_BUTTON_LABEL = "Preview on map";
const CUSTOM_CITY_ERROR = "Enter a city name and valid latitude/longitude.";
const CLEAR_LABEL = "Clear";
const NIGHTS_LABEL = "Nights";
const NIGHTS_SINGULAR = "night";
const NIGHTS_PLURAL = "nights";
const HELPER_LINE =
  "Saves your current plan automatically so you can switch back anytime.";
const SAVED_OPTIONS_LABEL = "Saved options";
const HISTORY_LINK_LABEL = "Full version history →";
const NO_SLOTS_WITH_CANDIDATE = "No insertion points between trip cities yet.";
const NO_SLOTS_HINT = "Pick a city above to see ranked insertion points.";
const CLOSE_ICON_PATH = "M4 4l8 8M12 4l-8 8";
const MESSAGE_SEPARATOR = " · ";

const TAB_ADD_STOP = "add-stop";
const TAB_BRANCH = "branch";
const TAB_ADD_STOP_LABEL = "Add a stop";
const TAB_BRANCH_LABEL = "Alt route branch";
const TABS_LABEL = "Maybe panel mode";

const BRANCH_MODE_REPLACE_START: BranchMode = "replace-start";
const BRANCH_MODE_SPLICE: BranchMode = "splice";
const BRANCH_MODE_REPLACE_END: BranchMode = "replace-end";
const DEFAULT_BRANCH_MODE: BranchMode = BRANCH_MODE_REPLACE_START;
const BRANCH_MODE_OPTIONS: readonly {
  readonly mode: BranchMode;
  readonly label: string;
}[] = [
  { mode: BRANCH_MODE_REPLACE_START, label: "New start → rejoin" },
  { mode: BRANCH_MODE_SPLICE, label: "Replace middle" },
  { mode: BRANCH_MODE_REPLACE_END, label: "New ending" },
];
const BRANCH_MODE_GROUP_LABEL = "Route branch mode";
const BRANCH_MODE_SECTION_TITLE = "Branch shape";
const BRANCH_STOPS_TITLE = "Branch stops";
const BRANCH_STOPS_EMPTY_HINT =
  "Pick cities above to build an ordered branch (2 nights each).";
const BRANCH_CLEAR_STOPS_LABEL = "Clear stops";
const BRANCH_ANCHORS_LABEL = "Branch anchors";
const LEAVE_AFTER_LABEL = "Leave after";
const REJOIN_AT_LABEL = "Rejoin at";
const ANCHOR_PLACEHOLDER_LABEL = "Choose day…";
const DEFAULT_BRANCH_NIGHTS = 2;
const EMPTY_DAY_ID = "";
const STOP_MOVE_UP_LABEL = "↑";
const STOP_MOVE_DOWN_LABEL = "↓";
const STOP_REMOVE_LABEL = "×";
const STOP_MOVE_UP_ARIA = "Move Up";
const STOP_MOVE_DOWN_ARIA = "Move Down";
const STOP_REMOVE_ARIA = "Remove";
const BRANCH_COMPARE_REMOVES = "Removes:";
const BRANCH_COMPARE_ADDS = "Adds:";
const BRANCH_COMPARE_NET = "Net:";
const BRANCH_COMPARE_BUTTON_LABEL = "Fork as route branch";
const BRANCH_PREVIEW_MISSING_HINT =
  "Choose valid leave-after and rejoin days to preview this branch.";
const DAY_SINGULAR = "day";
const DAY_PLURAL = "days";
const STOP_SINGULAR = "stop";
const STOP_PLURAL = "stops";
const KM_UNIT = "km";
const TRAIN_UNIT = "train";
const APPROXIMATE_PREFIX = "~";
const FORK_HELPER_LINE =
  "Saves your current plan automatically so you can switch back anytime.";

const MIN_NIGHTS = 1;
const MAX_NIGHTS = 4;
const DEFAULT_NIGHTS = 1;
const NIGHT_OPTIONS = [1, 2, 3, 4] as const;
const MINUTES_PER_HOUR = 60;
const HOURS_ROUNDING_FACTOR = 10;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;
const PRESET_MATCH_TOLERANCE = 0.0001;

type CityPreset = {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
};

const CITY_PRESETS: readonly CityPreset[] = [
  { name: "Berlin", lat: 52.52, lon: 13.405 },
  { name: "Amsterdam", lat: 52.3676, lon: 4.9041 },
  { name: "Prague", lat: 50.0755, lon: 14.4378 },
  { name: "Zürich", lat: 47.3769, lon: 8.5417 },
  { name: "Venice", lat: 45.4408, lon: 12.3155 },
];

const INTEGER_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

const TripData = Schema.declare<Trip>(
  (value): value is Trip =>
    typeof value === "object" &&
    value !== null &&
    "days" in value &&
    Array.isArray((value as { days?: unknown }).days),
);

const GraphData = Schema.declare<UndoGraph>(
  (value): value is UndoGraph =>
    typeof value === "object" &&
    value !== null &&
    "headId" in value &&
    "nodes" in value &&
    "branches" in value,
);

const DetourSlotsData = Schema.declare<DetourSlot[]>(
  (value): value is DetourSlot[] => Array.isArray(value),
);

const RouteBranchPreviewData = Schema.declare<RouteBranchPreview>(
  (value): value is RouteBranchPreview =>
    typeof value === "object" &&
    value !== null &&
    "polyline" in value &&
    "removedDays" in value,
);

const CandidateData = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  nights: Schema.Number,
});

const MaybePanelProps = Schema.Struct({
  trip: TripData,
  graph: Schema.NullOr(GraphData),
  activeDetourSlots: DetourSlotsData,
  activeDetourIndex: Schema.Number,
  candidate: Schema.NullOr(CandidateData),
  routeBranchPreview: Schema.NullOr(RouteBranchPreviewData),
  busy: Schema.Boolean,
  error: Schema.String,
});

const BranchModeSchema = Schema.Literals([
  "replace-start",
  "splice",
  "replace-end",
]);

const BranchStopSchema = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  nights: Schema.Number,
});

export const MaybePanelEvents = UiSchema.TaggedEnum({
  Close: {},
  PreviewDetour: {
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
    nights: Schema.Number,
  },
  SelectDetourSlot: { index: Schema.Number },
  ClearDetour: {},
  ApplyDetourAsBranch: {
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
    nights: Schema.Number,
    afterDayId: Schema.String,
  },
  PreviewRouteBranch: {
    mode: Schema.Literals(["replace-start", "splice", "replace-end"]),
    stops: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        lat: Schema.Number,
        lon: Schema.Number,
        nights: Schema.Number,
      }),
    ),
    fromDayId: Schema.String,
    rejoinDayId: Schema.String,
  },
  ApplyRouteBranch: {
    mode: Schema.Literals(["replace-start", "splice", "replace-end"]),
    stops: Schema.Array(
      Schema.Struct({
        name: Schema.String,
        lat: Schema.Number,
        lon: Schema.Number,
        nights: Schema.Number,
      }),
    ),
    fromDayId: Schema.String,
    rejoinDayId: Schema.String,
  },
  SwitchBranch: { nodeId: Schema.String },
  OpenHistory: {},
});

const SearchResultSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
});
type SearchResult = typeof SearchResultSchema.Type;

const SearchBiasSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
});
type SearchBias = typeof SearchBiasSchema.Type;

const SearchStateSchema = UiSchema.TaggedEnum({
  Idle: {},
  Loading: { query: Schema.String },
  Loaded: {
    query: Schema.String,
    results: Schema.Array(SearchResultSchema),
  },
  Failed: { query: Schema.String, message: Schema.String },
});

const MaybeModelSchema = Schema.Struct({
  query: Schema.String,
  search: SearchStateSchema,
  manualOpen: Schema.Boolean,
  customName: Schema.String,
  customLat: Schema.String,
  customLon: Schema.String,
  customError: Schema.String,
  nights: Schema.Number,
  tab: Schema.Literals(["add-stop", "branch"]),
  branchMode: BranchModeSchema,
  branchStops: Schema.Array(BranchStopSchema),
  branchFromDayId: Schema.String,
  branchRejoinDayId: Schema.String,
  branchRejoinManual: Schema.Boolean,
});
type MaybeModel = typeof MaybeModelSchema.Type;
type Candidate = typeof CandidateData.Type;

const MaybeMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { value: Schema.String },
  SubmittedSearch: {},
  SucceededSearch: {
    query: Schema.String,
    results: Schema.Array(SearchResultSchema),
  },
  FailedSearch: { query: Schema.String, message: Schema.String },
  PickedResult: { result: SearchResultSchema },
  ClickedPreset: {
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
  },
  ClickedNights: { nights: Schema.Number },
  ToggledManual: {},
  UpdatedCustomName: { value: Schema.String },
  UpdatedCustomLat: { value: Schema.String },
  UpdatedCustomLon: { value: Schema.String },
  SubmittedManual: {},
  ClickedClearDetour: {},
  ClickedDetourSlot: { index: Schema.Number },
  ClickedApplyDetour: { index: Schema.Number },
  ClickedBranch: { nodeId: Schema.String },
  ClickedOpenHistory: {},
  SyncedCandidateNights: { nights: Schema.Number },
  ClickedClose: {},
  ResetForTrip: {},
  ClickedTab: { tab: Schema.Literals(["add-stop", "branch"]) },
  ClickedBranchMode: { mode: BranchModeSchema },
  ClickedBranchStopNights: { index: Schema.Number, nights: Schema.Number },
  ClickedBranchMoveUp: { index: Schema.Number },
  ClickedBranchMoveDown: { index: Schema.Number },
  ClickedBranchRemove: { index: Schema.Number },
  ClickedBranchClearStops: {},
  UpdatedBranchFromDay: { dayId: Schema.String },
  UpdatedBranchRejoinDay: { dayId: Schema.String },
  ClickedApplyRouteBranch: {},
});

// One explicit city lookup; the caller decides when to send it.
const SearchCities = Command.make(
  "MaybePanel.SearchCities",
  {
    args: {
      query: Schema.String,
      bias: Schema.optional(SearchBiasSchema),
    },
  },
  ({ query, bias }) =>
    Effect.tryPromise({
      try: () => searchPhoton(query, undefined, bias),
      catch: (error) =>
        error instanceof Error ? error.message : SEARCH_FAILURE_FALLBACK,
    }).pipe(
      Effect.match({
        onSuccess: (results) =>
          MaybeMessage.SucceededSearch({
            query,
            results: results.map((result) => ({
              id: result.id,
              name: result.name,
              address: result.address,
              lat: result.lat,
              lon: result.lon,
            })),
          }),
        onFailure: (message) => MaybeMessage.FailedSearch({ query, message }),
      }),
    ),
);

function normalizeNights(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_NIGHTS;
  }
  return Math.min(MAX_NIGHTS, Math.max(MIN_NIGHTS, Math.round(value)));
}

function initialModel(candidate: Candidate | null): MaybeModel {
  return {
    query: "",
    search: SearchStateSchema.Idle(),
    manualOpen: false,
    customName: "",
    customLat: "",
    customLon: "",
    customError: "",
    nights:
      candidate === null ? DEFAULT_NIGHTS : normalizeNights(candidate.nights),
    tab: TAB_ADD_STOP,
    branchMode: DEFAULT_BRANCH_MODE,
    branchStops: [],
    branchFromDayId: EMPTY_DAY_ID,
    branchRejoinDayId: EMPTY_DAY_ID,
    branchRejoinManual: false,
  };
}

function sameCandidate(
  left: Candidate | null,
  right: Candidate | null,
): boolean {
  if (left === right) {
    return true;
  }
  if (left === null || right === null) {
    return false;
  }
  return (
    left.name === right.name &&
    left.lat === right.lat &&
    left.lon === right.lon &&
    left.nights === right.nights
  );
}

function validCoordinates(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= MIN_LAT &&
    lat <= MAX_LAT &&
    lon >= MIN_LON &&
    lon <= MAX_LON
  );
}

// Bias remote city results toward the trip's first located place when present.
function tripBias(trip: Trip): SearchBias | undefined {
  for (const place of trip.places) {
    const lat = place.lat;
    const lon = place.lon;
    if (
      typeof lat !== "number" ||
      typeof lon !== "number" ||
      !validCoordinates(lat, lon)
    ) {
      continue;
    }
    return { lat, lon };
  }
  return undefined;
}

function searchCommand(query: string, bias: SearchBias | undefined) {
  return bias === undefined
    ? SearchCities.make({ query })
    : SearchCities.make({ query, bias });
}

function parseFiniteNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return undefined;
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return undefined;
  }
  return value;
}

function formatSignedKm(km: number): string {
  const safe = Number.isFinite(km) ? km : 0;
  const rounded = Math.round(safe) || 0;
  if (rounded < 0) {
    return `−${INTEGER_FORMAT.format(Math.abs(rounded))}`;
  }
  return `+${INTEGER_FORMAT.format(rounded)}`;
}

function formatUnsignedHours(minutes: number): string {
  const safeMinutes = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
  const hours =
    Math.round((safeMinutes / MINUTES_PER_HOUR) * HOURS_ROUNDING_FACTOR) /
    HOURS_ROUNDING_FACTOR;
  return Number.isInteger(hours) ? `${hours}h` : `${hours.toFixed(1)}h`;
}

function formatSignedTrainHours(minutes: number): string {
  const safe = Number.isFinite(minutes) ? minutes : 0;
  const roundedTenths =
    Math.round((safe / MINUTES_PER_HOUR) * HOURS_ROUNDING_FACTOR) || 0;
  if (roundedTenths < 0) {
    return `−${formatUnsignedHours(Math.abs(safe))}`;
  }
  return `+${formatUnsignedHours(safe)}`;
}

function formatUnsignedKm(km: number): string {
  const safe = Number.isFinite(km) ? Math.max(0, km) : 0;
  return INTEGER_FORMAT.format(Math.round(safe));
}

function formatSignedDays(days: number): string {
  const rounded = Math.round(Number.isFinite(days) ? days : 0) || 0;
  if (rounded < 0) {
    return `−${INTEGER_FORMAT.format(Math.abs(rounded))}`;
  }
  return `+${INTEGER_FORMAT.format(rounded)}`;
}

function formatCountUnit(
  count: number,
  singular: string,
  plural: string,
): string {
  const safeCount = Number.isFinite(count) ? Math.round(count) : 0;
  return `${INTEGER_FORMAT.format(safeCount)} ${
    safeCount === 1 ? singular : plural
  }`;
}

function formatSignedDaysUnit(days: number): string {
  const rounded = Math.round(Number.isFinite(days) ? days : 0) || 0;
  return `${formatSignedDays(rounded)} ${
    Math.abs(rounded) === 1 ? DAY_SINGULAR : DAY_PLURAL
  }`;
}

function branchAnchorDays(trip: Trip): BranchAnchorDay[] {
  const all = listBranchAnchorDays(trip);
  const nonTransit = all.filter((anchor) => !anchor.isTransit);
  if (nonTransit.length > 0) {
    return nonTransit;
  }
  return all;
}

function defaultFromDayId(trip: Trip): string {
  const anchors = branchAnchorDays(trip);
  if (anchors.length === 0) {
    return EMPTY_DAY_ID;
  }
  return anchors[0].dayId;
}

function resolveBranchRejoinDayId(
  trip: Trip,
  stops: readonly RouteBranchStop[],
  currentDayId: string,
  manual: boolean,
): string {
  if (manual) {
    return currentDayId;
  }
  const suggested = suggestRejoinDayId(trip, stops);
  if (suggested === undefined) {
    return currentDayId;
  }
  return suggested;
}

// Keep anchor selections valid and auto-pick the rejoin day unless overridden.
function withResolvedBranchAnchors(model: MaybeModel, trip: Trip): MaybeModel {
  const fromDayId =
    model.branchFromDayId !== EMPTY_DAY_ID
      ? model.branchFromDayId
      : defaultFromDayId(trip);
  const rejoinDayId = resolveBranchRejoinDayId(
    trip,
    model.branchStops,
    model.branchRejoinDayId,
    model.branchRejoinManual,
  );
  return {
    ...model,
    branchFromDayId: fromDayId,
    branchRejoinDayId: rejoinDayId,
  };
}

function appendBranchStopModel(
  model: MaybeModel,
  trip: Trip,
  name: string,
  lat: number,
  lon: number,
): MaybeModel {
  const branchStops: RouteBranchStop[] = [
    ...model.branchStops,
    { name, lat, lon, nights: DEFAULT_BRANCH_NIGHTS },
  ];
  return withResolvedBranchAnchors({ ...model, branchStops }, trip);
}

function branchPreviewEvent(model: MaybeModel) {
  return MaybePanelEvents.PreviewRouteBranch({
    mode: model.branchMode,
    stops: model.branchStops.map((stop) => ({ ...stop })),
    fromDayId: model.branchFromDayId,
    rejoinDayId: model.branchRejoinDayId,
  });
}

function branchAnchorLabel(anchor: BranchAnchorDay): string {
  const title = anchor.title.trim();
  if (title !== "") {
    return title;
  }
  return anchor.label;
}

function isPresetInStops(
  preset: CityPreset,
  stops: readonly RouteBranchStop[],
): boolean {
  return stops.some(
    (stop) =>
      stop.name.trim().toLowerCase() === preset.name.trim().toLowerCase() &&
      Math.abs(stop.lat - preset.lat) <= PRESET_MATCH_TOLERANCE &&
      Math.abs(stop.lon - preset.lon) <= PRESET_MATCH_TOLERANCE,
  );
}

function isPresetActive(
  preset: CityPreset,
  candidate: Candidate | null,
): boolean {
  if (candidate === null) {
    return false;
  }
  return (
    candidate.name.trim().toLowerCase() === preset.name.trim().toLowerCase() &&
    Math.abs(candidate.lat - preset.lat) <= PRESET_MATCH_TOLERANCE &&
    Math.abs(candidate.lon - preset.lon) <= PRESET_MATCH_TOLERANCE
  );
}

function findActiveSlot(
  slots: readonly DetourSlot[],
  index: number,
): DetourSlot | undefined {
  if (!Number.isInteger(index) || index < 0 || index >= slots.length) {
    return undefined;
  }
  return slots[index];
}

function activeBranchName(graph: UndoGraph): string {
  const head = graph.nodes[graph.headId];
  if (head !== undefined) {
    return head.branch;
  }
  for (const [branch, headId] of Object.entries(graph.branches)) {
    if (headId === graph.headId) {
      return branch;
    }
  }
  return graph.mainBranch;
}

export const MaybePanel = Html.component({
  name: "MaybePanel",
  props: MaybePanelProps,
  model: MaybeModelSchema,
  message: MaybeMessage,
  events: MaybePanelEvents,
}).make({
  init: ($) => initialModel($.props.candidate),
  onPropsChange: (props, previous) => {
    if (props.trip.id !== previous.trip.id) {
      return MaybeMessage.ResetForTrip();
    }
    if (
      !sameCandidate(props.candidate, previous.candidate) &&
      props.candidate !== null
    ) {
      return MaybeMessage.SyncedCandidateNights({
        nights: props.candidate.nights,
      });
    }
    return undefined;
  },
  subscriptions: () => [
    HtmlSubscription.keySequences([
      {
        key: "Escape",
        message: MaybeMessage.ClickedClose(),
        whileTyping: true,
      },
    ]),
  ],
  update: {
    UpdatedQuery: ($, { value }) =>
      $.set({
        ...$.model,
        query: value,
        search: SearchStateSchema.Idle(),
      }),
    SubmittedSearch: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      const query = $.model.query.trim();
      if (query === "") {
        return $.set({
          ...$.model,
          query: "",
          search: SearchStateSchema.Idle(),
        });
      }
      if ($.model.search._tag === "Loading" && $.model.search.query === query) {
        return $.model;
      }
      return $.set({
        ...$.model,
        query,
        search: SearchStateSchema.Loading({ query }),
      }).run(searchCommand(query, tripBias($.props.trip)));
    },
    SucceededSearch: ($, { query, results }) => {
      const model = $.model;
      if (
        model.query.trim() !== query ||
        model.search._tag !== "Loading" ||
        model.search.query !== query
      ) {
        return model;
      }
      return $.set({
        ...model,
        search: SearchStateSchema.Loaded({ query, results }),
      });
    },
    FailedSearch: ($, { query, message }) => {
      const model = $.model;
      if (
        model.query.trim() !== query ||
        model.search._tag !== "Loading" ||
        model.search.query !== query
      ) {
        return model;
      }
      return $.set({
        ...model,
        search: SearchStateSchema.Failed({ query, message }),
      });
    },
    PickedResult: ($, { result }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.tab === TAB_BRANCH) {
        const appended = appendBranchStopModel(
          $.model,
          $.props.trip,
          result.name,
          result.lat,
          result.lon,
        );
        const next = {
          ...appended,
          query: "",
          search: SearchStateSchema.Idle(),
        };
        return $.set(next).emit(branchPreviewEvent(next));
      }
      return $.set({
        ...$.model,
        query: result.name,
        search: SearchStateSchema.Idle(),
      }).emit(
        MaybePanelEvents.PreviewDetour({
          name: result.name,
          lat: result.lat,
          lon: result.lon,
          nights: normalizeNights($.model.nights),
        }),
      );
    },
    ClickedPreset: ($, { name, lat, lon }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.tab === TAB_BRANCH) {
        const appended = appendBranchStopModel(
          $.model,
          $.props.trip,
          name,
          lat,
          lon,
        );
        const next = {
          ...appended,
          query: "",
          search: SearchStateSchema.Idle(),
          customError: "",
        };
        return $.set(next).emit(branchPreviewEvent(next));
      }
      return $.set({ ...$.model, customError: "" }).emit(
        MaybePanelEvents.PreviewDetour({
          name,
          lat,
          lon,
          nights: normalizeNights($.model.nights),
        }),
      );
    },
    ClickedNights: ($, { nights }) => {
      if ($.props.busy) {
        return $.model;
      }
      const normalized = normalizeNights(nights);
      const candidate = $.props.candidate;
      if (candidate === null) {
        return $.set({ ...$.model, nights: normalized });
      }
      return $.set({ ...$.model, nights: normalized }).emit(
        MaybePanelEvents.PreviewDetour({
          name: candidate.name,
          lat: candidate.lat,
          lon: candidate.lon,
          nights: normalized,
        }),
      );
    },
    ToggledManual: ($) =>
      $.set({
        ...$.model,
        manualOpen: !$.model.manualOpen,
        customError: "",
      }),
    UpdatedCustomName: ($, { value }) =>
      $.evolve({ customName: value, customError: "" }),
    UpdatedCustomLat: ($, { value }) =>
      $.evolve({ customLat: value, customError: "" }),
    UpdatedCustomLon: ($, { value }) =>
      $.evolve({ customLon: value, customError: "" }),
    SubmittedManual: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      const name = $.model.customName.trim();
      const lat = parseFiniteNumber($.model.customLat);
      const lon = parseFiniteNumber($.model.customLon);
      const valid =
        name !== "" &&
        lat !== undefined &&
        lon !== undefined &&
        validCoordinates(lat, lon);
      if (!valid || lat === undefined || lon === undefined) {
        return $.evolve({ customError: CUSTOM_CITY_ERROR });
      }
      return $.set({ ...$.model, customError: "" }).emit(
        MaybePanelEvents.PreviewDetour({
          name,
          lat,
          lon,
          nights: normalizeNights($.model.nights),
        }),
      );
    },
    ClickedClearDetour: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      return $.emit(MaybePanelEvents.ClearDetour());
    },
    ClickedDetourSlot: ($, { index }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (findActiveSlot($.props.activeDetourSlots, index) === undefined) {
        return $.model;
      }
      return $.emit(MaybePanelEvents.SelectDetourSlot({ index }));
    },
    ClickedApplyDetour: ($, { index }) => {
      if ($.props.busy) {
        return $.model;
      }
      const slot = findActiveSlot($.props.activeDetourSlots, index);
      if (slot === undefined) {
        return $.model;
      }
      return $.emit(
        MaybePanelEvents.ApplyDetourAsBranch({
          name: slot.candidateName,
          lat: slot.candidateLat,
          lon: slot.candidateLon,
          nights: normalizeNights(slot.suggestedNights),
          afterDayId: slot.insertAfterDayId,
        }),
      );
    },
    ClickedTab: ($, { tab }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.tab === tab) {
        return $.model;
      }
      if (tab === TAB_ADD_STOP) {
        const next = {
          ...$.model,
          tab,
          query: "",
          search: SearchStateSchema.Idle(),
          customError: "",
        };
        return $.set(next).emit(MaybePanelEvents.ClearDetour());
      }
      const resolved = withResolvedBranchAnchors(
        {
          ...$.model,
          tab,
          query: "",
          search: SearchStateSchema.Idle(),
          customError: "",
        },
        $.props.trip,
      );
      if (resolved.branchStops.length === 0) {
        return $.set(resolved);
      }
      return $.set(resolved).emit(branchPreviewEvent(resolved));
    },
    ClickedBranchMode: ($, { mode }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.branchMode === mode) {
        return $.model;
      }
      const next = withResolvedBranchAnchors(
        { ...$.model, branchMode: mode },
        $.props.trip,
      );
      if (next.branchStops.length === 0) {
        return $.set(next);
      }
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedBranchStopNights: ($, { index, nights }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= $.model.branchStops.length
      ) {
        return $.model;
      }
      const normalized = normalizeNights(nights);
      const branchStops = $.model.branchStops.map((stop, stopIndex) =>
        stopIndex === index ? { ...stop, nights: normalized } : stop,
      );
      const next = withResolvedBranchAnchors(
        { ...$.model, branchStops },
        $.props.trip,
      );
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedBranchMoveUp: ($, { index }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (
        !Number.isInteger(index) ||
        index <= 0 ||
        index >= $.model.branchStops.length
      ) {
        return $.model;
      }
      const branchStops = [...$.model.branchStops];
      const previous = branchStops[index - 1];
      const current = branchStops[index];
      branchStops[index - 1] = current;
      branchStops[index] = previous;
      const next = withResolvedBranchAnchors(
        { ...$.model, branchStops },
        $.props.trip,
      );
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedBranchMoveDown: ($, { index }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= $.model.branchStops.length - 1
      ) {
        return $.model;
      }
      const branchStops = [...$.model.branchStops];
      const current = branchStops[index];
      const nextStop = branchStops[index + 1];
      branchStops[index] = nextStop;
      branchStops[index + 1] = current;
      const next = withResolvedBranchAnchors(
        { ...$.model, branchStops },
        $.props.trip,
      );
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedBranchRemove: ($, { index }) => {
      if ($.props.busy) {
        return $.model;
      }
      if (
        !Number.isInteger(index) ||
        index < 0 ||
        index >= $.model.branchStops.length
      ) {
        return $.model;
      }
      const branchStops = $.model.branchStops.filter(
        (_stop, stopIndex) => stopIndex !== index,
      );
      if (branchStops.length === 0) {
        const cleared = {
          ...$.model,
          branchStops: [],
          branchFromDayId: EMPTY_DAY_ID,
          branchRejoinDayId: EMPTY_DAY_ID,
          branchRejoinManual: false,
        };
        return $.set(cleared).emit(MaybePanelEvents.ClearDetour());
      }
      const next = withResolvedBranchAnchors(
        { ...$.model, branchStops },
        $.props.trip,
      );
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedBranchClearStops: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.branchStops.length === 0) {
        return $.model;
      }
      const cleared = {
        ...$.model,
        branchStops: [],
        branchFromDayId: EMPTY_DAY_ID,
        branchRejoinDayId: EMPTY_DAY_ID,
        branchRejoinManual: false,
      };
      return $.set(cleared).emit(MaybePanelEvents.ClearDetour());
    },
    UpdatedBranchFromDay: ($, { dayId }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.branchFromDayId === dayId) {
        return $.model;
      }
      const next = { ...$.model, branchFromDayId: dayId };
      if (next.branchStops.length === 0) {
        return $.set(next);
      }
      return $.set(next).emit(branchPreviewEvent(next));
    },
    UpdatedBranchRejoinDay: ($, { dayId }) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.model.branchRejoinManual && $.model.branchRejoinDayId === dayId) {
        return $.model;
      }
      const next = {
        ...$.model,
        branchRejoinDayId: dayId,
        branchRejoinManual: true,
      };
      if (next.branchStops.length === 0) {
        return $.set(next);
      }
      return $.set(next).emit(branchPreviewEvent(next));
    },
    ClickedApplyRouteBranch: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      if ($.props.routeBranchPreview === null) {
        return $.model;
      }
      if ($.model.branchStops.length === 0) {
        return $.model;
      }
      return $.emit(
        MaybePanelEvents.ApplyRouteBranch({
          mode: $.model.branchMode,
          stops: $.model.branchStops.map((stop) => ({ ...stop })),
          fromDayId: $.model.branchFromDayId,
          rejoinDayId: $.model.branchRejoinDayId,
        }),
      );
    },
    ClickedBranch: ($, { nodeId }) => {
      if ($.props.busy) {
        return $.model;
      }
      const graph = $.props.graph;
      if (graph === null) {
        return $.model;
      }
      const target = graph.nodes[nodeId];
      if (target === undefined || target.branch === activeBranchName(graph)) {
        return $.model;
      }
      return $.emit(MaybePanelEvents.SwitchBranch({ nodeId }));
    },
    ClickedOpenHistory: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      return $.emit(MaybePanelEvents.OpenHistory());
    },
    SyncedCandidateNights: ($, { nights }) =>
      $.set({ ...$.model, nights: normalizeNights(nights) }),
    ClickedClose: ($) => {
      if ($.props.busy) {
        return $.model;
      }
      return $.emit(MaybePanelEvents.Close());
    },
    ResetForTrip: ($) => $.set(initialModel($.props.candidate)),
  },
  view: (h, model) => {
    const {
      trip,
      graph,
      activeDetourSlots,
      activeDetourIndex,
      candidate,
      routeBranchPreview,
      busy,
      error,
    } = h.props;
    const isBranchTab = model.tab === TAB_BRANCH;
    const branchAnchors = branchAnchorDays(trip);
    const queryTrimmed = model.query.trim();
    const isSearching =
      model.search._tag === "Loading" && model.search.query === queryTrimmed;
    const searchFailure =
      model.search._tag === "Failed" && model.search.query === queryTrimmed
        ? model.search.message
        : "";
    const results =
      model.search._tag === "Loaded" && model.search.query === queryTrimmed
        ? model.search.results
        : [];
    const showEmptyResults =
      queryTrimmed !== "" &&
      model.search._tag === "Loaded" &&
      model.search.query === queryTrimmed &&
      results.length === 0;
    const fitName = (
      candidate?.name ??
      activeDetourSlots[0]?.candidateName ??
      ""
    ).trim();
    const slotsTitle =
      fitName === ""
        ? "Best places to fit a city"
        : `Best places to fit ${fitName}`;
    const canClear = candidate !== null || activeDetourSlots.length > 0;
    const customReady =
      !busy &&
      model.customName.trim() !== "" &&
      model.customLat.trim() !== "" &&
      model.customLon.trim() !== "";

    const closeIcon = h.svg
      .class("wb-maybe__icon")
      .attrs({
        viewBox: "0 0 16 16",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "1.6",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      })
      .children(h.path.attrs({ d: CLOSE_ICON_PATH }));

    const searchForm = h.form
      .class("wb-maybe__search-form")
      .attr("novalidate", "")
      .on("submit", MaybeMessage.SubmittedSearch())
      .children(
        h.input
          .class("wb-maybe__input")
          .attrs({
            type: "text",
            placeholder: SEARCH_PLACEHOLDER,
            autocomplete: "off",
            "aria-label": SEARCH_LABEL,
          })
          .value(model.query)
          .disabled(busy)
          .on("input", ({ value }) => MaybeMessage.UpdatedQuery({ value })),
        h.button
          .attr("type", "submit")
          .class("wb-maybe__btn wb-maybe__btn--primary")
          .disabled(busy || queryTrimmed === "" || isSearching)
          .children(SEARCH_BUTTON_LABEL),
      );

    const searchSection = h.section
      .class("wb-maybe__section", !isBranchTab && "wb-maybe__section--first")
      .attrs({ "aria-label": "City search" })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3.class("wb-maybe__section-title").children("Find a city"),
          ),
        searchForm,
        isSearching
          ? h.p
              .class("wb-maybe__search-status")
              .attr("role", "status")
              .children(SEARCH_LOADING_MESSAGE)
          : null,
        searchFailure !== ""
          ? h.p
              .class("wb-maybe__search-error")
              .attr("role", "alert")
              .children(searchFailure)
          : null,
        results.length > 0
          ? h.ul
              .class("wb-maybe__results")
              .attrs({ "aria-label": "City search results" })
              .children(
                results.map((result) =>
                  h.li.key(result.id).children(
                    h.button
                      .attr("type", "button")
                      .class("wb-maybe__result")
                      .disabled(busy)
                      .attr(
                        "title",
                        isBranchTab
                          ? `Add ${result.name} to the branch`
                          : `Preview ${result.name} on the map`,
                      )
                      .on("click", MaybeMessage.PickedResult({ result }))
                      .children(
                        h.span
                          .class("wb-maybe__result-name")
                          .children(result.name),
                        result.address !== ""
                          ? h.span
                              .class("wb-maybe__result-address")
                              .children(result.address)
                          : null,
                      ),
                  ),
                ),
              )
          : null,
        showEmptyResults
          ? h.p
              .class("wb-maybe__search-status")
              .attr("role", "status")
              .children(SEARCH_EMPTY_MESSAGE)
          : null,
      );

    const presetsSection = h.section
      .class("wb-maybe__section")
      .attrs({ "aria-label": "Quick city presets" })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3.class("wb-maybe__section-title").children("Quick presets"),
          ),
        h.div
          .class("wb-maybe__presets")
          .attrs({ role: "group", "aria-label": "Quick city presets" })
          .children(
            CITY_PRESETS.map((preset) => {
              const isActive = isBranchTab
                ? isPresetInStops(preset, model.branchStops)
                : isPresetActive(preset, candidate);
              return h.button
                .key(preset.name)
                .attr("type", "button")
                .class("wb-maybe__preset", isActive && "is-active")
                .disabled(busy)
                .attr("aria-pressed", isActive ? "true" : "false")
                .attr(
                  "title",
                  isBranchTab
                    ? `Add ${preset.name} to the branch`
                    : `Preview a stop in ${preset.name}`,
                )
                .on(
                  "click",
                  MaybeMessage.ClickedPreset({
                    name: preset.name,
                    lat: preset.lat,
                    lon: preset.lon,
                  }),
                )
                .children(preset.name);
            }),
          ),
        isBranchTab
          ? null
          : h.div.class("wb-maybe__nights").children(
              h.span.class("wb-maybe__label").children(NIGHTS_LABEL),
              h.div
                .class("wb-maybe__night-options")
                .attrs({ role: "group", "aria-label": "Detour nights" })
                .children(
                  NIGHT_OPTIONS.map((nights) => {
                    const isActive = model.nights === nights;
                    return h.button
                      .key(String(nights))
                      .attr("type", "button")
                      .class("wb-maybe__night", isActive && "is-active")
                      .disabled(busy)
                      .attr("aria-pressed", isActive ? "true" : "false")
                      .attr(
                        "aria-label",
                        `${nights} ${nights === 1 ? NIGHTS_SINGULAR : NIGHTS_PLURAL}`,
                      )
                      .on("click", MaybeMessage.ClickedNights({ nights }))
                      .children(String(nights));
                  }),
                ),
            ),
      );

    const manualSection = h.section
      .class("wb-maybe__section")
      .attrs({ "aria-label": "Manual coordinates" })
      .children(
        h.button
          .attr("type", "button")
          .class("wb-maybe__manual-toggle")
          .disabled(busy)
          .attr("aria-expanded", model.manualOpen ? "true" : "false")
          .attr("aria-label", MANUAL_TOGGLE_LABEL)
          .on("click", MaybeMessage.ToggledManual())
          .children(
            h.span
              .class("wb-maybe__chevron")
              .attr("aria-hidden", "true")
              .children("▾"),
            MANUAL_TOGGLE_LABEL,
          ),
        model.manualOpen
          ? h.form
              .class("wb-maybe__manual")
              .attr("novalidate", "")
              .on("submit", MaybeMessage.SubmittedManual())
              .children(
                h.input
                  .class("wb-maybe__input")
                  .attrs({
                    type: "text",
                    placeholder: "City name",
                    autocomplete: "off",
                    "aria-label": "City name",
                  })
                  .value(model.customName)
                  .disabled(busy)
                  .on("input", ({ value }) =>
                    MaybeMessage.UpdatedCustomName({ value }),
                  ),
                h.div.class("wb-maybe__manual-coords").children(
                  h.input
                    .class("wb-maybe__input")
                    .attrs({
                      type: "text",
                      inputmode: "decimal",
                      placeholder: "Latitude",
                      autocomplete: "off",
                      "aria-label": "Latitude",
                    })
                    .value(model.customLat)
                    .disabled(busy)
                    .on("input", ({ value }) =>
                      MaybeMessage.UpdatedCustomLat({ value }),
                    ),
                  h.input
                    .class("wb-maybe__input")
                    .attrs({
                      type: "text",
                      inputmode: "decimal",
                      placeholder: "Longitude",
                      autocomplete: "off",
                      "aria-label": "Longitude",
                    })
                    .value(model.customLon)
                    .disabled(busy)
                    .on("input", ({ value }) =>
                      MaybeMessage.UpdatedCustomLon({ value }),
                    ),
                ),
                h.button
                  .attr("type", "submit")
                  .class("wb-maybe__btn")
                  .disabled(!customReady)
                  .children(MANUAL_BUTTON_LABEL),
                model.customError !== ""
                  ? h.p
                      .class("wb-maybe__error-inline")
                      .attr("role", "alert")
                      .children(model.customError)
                  : null,
              )
          : null,
      );

    const slotsSection = h.section
      .class("wb-maybe__section")
      .attrs({ "aria-label": "Ranked insertion points" })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3
              .class(
                "wb-maybe__section-title",
                "wb-maybe__section-title--sentence",
              )
              .children(slotsTitle),
            canClear
              ? h.button
                  .attr("type", "button")
                  .class("wb-maybe__text-btn")
                  .disabled(busy)
                  .on("click", MaybeMessage.ClickedClearDetour())
                  .children(CLEAR_LABEL)
              : null,
          ),
        activeDetourSlots.length === 0
          ? h.p
              .class("wb-maybe__hint")
              .children(
                candidate !== null ? NO_SLOTS_WITH_CANDIDATE : NO_SLOTS_HINT,
              )
          : h.ol
              .class("wb-maybe__slots")
              .attrs({ "aria-label": "Ranked detour slots" })
              .children(
                activeDetourSlots.map((slot, index) => {
                  const isActive = index === activeDetourIndex;
                  return h.li
                    .key(slot.id)
                    .class("wb-maybe__slot", isActive && "is-active")
                    .children(
                      h.div.class("wb-maybe__slot-row").children(
                        h.button
                          .attr("type", "button")
                          .class("wb-maybe__slot-main")
                          .disabled(busy)
                          .attr("aria-pressed", isActive ? "true" : "false")
                          .attr("title", "Spotlight this option on the map")
                          .on(
                            "click",
                            MaybeMessage.ClickedDetourSlot({ index }),
                          )
                          .children(
                            h.span
                              .class("wb-maybe__slot-rank")
                              .children(String(index + 1)),
                            h.span
                              .class("wb-maybe__slot-body")
                              .children(
                                h.span
                                  .class("wb-maybe__slot-route")
                                  .children(
                                    `${slot.fromLabel} → ${slot.toLabel}`,
                                  ),
                                h.span
                                  .class("wb-maybe__slot-metrics")
                                  .children(
                                    `${formatSignedKm(slot.addedKm)} km${MESSAGE_SEPARATOR}${formatSignedTrainHours(slot.addedTrainMin)} train`,
                                  ),
                              ),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-maybe__slot-apply")
                          .disabled(busy)
                          .attr(
                            "title",
                            `Try ${slot.candidateName} here as an option`,
                          )
                          .on(
                            "click",
                            MaybeMessage.ClickedApplyDetour({ index }),
                          )
                          .children("Try as option"),
                      ),
                      slot.bookedAnchorWarnings.length > 0
                        ? h.ul
                            .class("wb-maybe__warnings")
                            .children(
                              slot.bookedAnchorWarnings.map(
                                (warning, warningIndex) =>
                                  h.li
                                    .key(`${slot.id}-warning-${warningIndex}`)
                                    .class("wb-maybe__warning")
                                    .children(warning),
                              ),
                            )
                        : null,
                    );
                }),
              ),
        activeDetourSlots.length > 0
          ? h.p.class("wb-maybe__hint").children(HELPER_LINE)
          : null,
      );

    const branchModeSection = h.section
      .class("wb-maybe__section wb-maybe__section--first")
      .attrs({ "aria-label": BRANCH_MODE_GROUP_LABEL })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3
              .class("wb-maybe__section-title")
              .children(BRANCH_MODE_SECTION_TITLE),
          ),
        h.div
          .class("wb-maybe__modes")
          .attrs({ role: "group", "aria-label": BRANCH_MODE_GROUP_LABEL })
          .children(
            BRANCH_MODE_OPTIONS.map((option) => {
              const isActive = model.branchMode === option.mode;
              return h.button
                .key(option.mode)
                .attr("type", "button")
                .class("wb-maybe__mode-pill", isActive && "is-active")
                .disabled(busy)
                .attr("aria-pressed", isActive ? "true" : "false")
                .on(
                  "click",
                  MaybeMessage.ClickedBranchMode({ mode: option.mode }),
                )
                .children(option.label);
            }),
          ),
      );

    const branchStopsSection = h.section
      .class("wb-maybe__section")
      .attrs({ "aria-label": BRANCH_STOPS_TITLE })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3.class("wb-maybe__section-title").children(BRANCH_STOPS_TITLE),
            model.branchStops.length > 0
              ? h.button
                  .attr("type", "button")
                  .class("wb-maybe__text-btn")
                  .disabled(busy)
                  .on("click", MaybeMessage.ClickedBranchClearStops())
                  .children(BRANCH_CLEAR_STOPS_LABEL)
              : null,
          ),
        model.branchStops.length === 0
          ? h.p.class("wb-maybe__hint").children(BRANCH_STOPS_EMPTY_HINT)
          : h.ol
              .class("wb-maybe__chain")
              .attrs({ "aria-label": BRANCH_STOPS_TITLE })
              .children(
                model.branchStops.map((stop, index) => {
                  const stopKey = `${index}-${stop.name}-${stop.lat}-${stop.lon}`;
                  return h.li
                    .key(stopKey)
                    .class("wb-maybe__stop-card")
                    .children(
                      h.div.class("wb-maybe__stop-head").children(
                        h.span
                          .class("wb-maybe__stop-name")
                          .children(`${index + 1}. ${stop.name}`),
                        h.div.class("wb-maybe__stop-actions").children(
                          h.button
                            .attr("type", "button")
                            .class("wb-maybe__stop-action")
                            .disabled(busy || index === 0)
                            .attrs({
                              "aria-label": `${STOP_MOVE_UP_ARIA} ${stop.name}`,
                              title: STOP_MOVE_UP_ARIA,
                            })
                            .on(
                              "click",
                              MaybeMessage.ClickedBranchMoveUp({ index }),
                            )
                            .children(STOP_MOVE_UP_LABEL),
                          h.button
                            .attr("type", "button")
                            .class("wb-maybe__stop-action")
                            .disabled(
                              busy || index === model.branchStops.length - 1,
                            )
                            .attrs({
                              "aria-label": `${STOP_MOVE_DOWN_ARIA} ${stop.name}`,
                              title: STOP_MOVE_DOWN_ARIA,
                            })
                            .on(
                              "click",
                              MaybeMessage.ClickedBranchMoveDown({ index }),
                            )
                            .children(STOP_MOVE_DOWN_LABEL),
                          h.button
                            .attr("type", "button")
                            .class(
                              "wb-maybe__stop-action",
                              "wb-maybe__stop-action--remove",
                            )
                            .disabled(busy)
                            .attrs({
                              "aria-label": `${STOP_REMOVE_ARIA} ${stop.name}`,
                              title: STOP_REMOVE_ARIA,
                            })
                            .on(
                              "click",
                              MaybeMessage.ClickedBranchRemove({ index }),
                            )
                            .children(STOP_REMOVE_LABEL),
                        ),
                      ),
                      h.div.class("wb-maybe__stop-nights").children(
                        h.span.class("wb-maybe__label").children(NIGHTS_LABEL),
                        h.div
                          .class("wb-maybe__night-options")
                          .attrs({
                            role: "group",
                            "aria-label": `Nights for ${stop.name}`,
                          })
                          .children(
                            NIGHT_OPTIONS.map((nights) => {
                              const isActive = stop.nights === nights;
                              return h.button
                                .key(String(nights))
                                .attr("type", "button")
                                .class(
                                  "wb-maybe__night",
                                  isActive && "is-active",
                                )
                                .disabled(busy)
                                .attr(
                                  "aria-pressed",
                                  isActive ? "true" : "false",
                                )
                                .attr(
                                  "aria-label",
                                  `${nights} ${
                                    nights === 1
                                      ? NIGHTS_SINGULAR
                                      : NIGHTS_PLURAL
                                  } in ${stop.name}`,
                                )
                                .on(
                                  "click",
                                  MaybeMessage.ClickedBranchStopNights({
                                    index,
                                    nights,
                                  }),
                                )
                                .children(String(nights));
                            }),
                          ),
                      ),
                    );
                }),
              ),
      );

    const showLeaveAfter =
      model.branchMode === BRANCH_MODE_SPLICE ||
      model.branchMode === BRANCH_MODE_REPLACE_END;
    const showRejoin =
      model.branchMode === BRANCH_MODE_REPLACE_START ||
      model.branchMode === BRANCH_MODE_SPLICE;

    const anchorsSection = h.section
      .class("wb-maybe__section")
      .attrs({ "aria-label": BRANCH_ANCHORS_LABEL })
      .children(
        h.div
          .class("wb-maybe__section-head")
          .children(
            h.h3
              .class("wb-maybe__section-title")
              .children(BRANCH_ANCHORS_LABEL),
          ),
        h.div.class("wb-maybe__anchors").children(
          showLeaveAfter
            ? h.label.class("wb-maybe__anchor").children(
                h.span.class("wb-maybe__label").children(LEAVE_AFTER_LABEL),
                h.select
                  .class("wb-maybe__select")
                  .attr("aria-label", LEAVE_AFTER_LABEL)
                  .value(model.branchFromDayId)
                  .disabled(busy)
                  .on("change", ({ value }) =>
                    MaybeMessage.UpdatedBranchFromDay({ dayId: value }),
                  )
                  .children(
                    h.option
                      .attr("value", EMPTY_DAY_ID)
                      .children(ANCHOR_PLACEHOLDER_LABEL),
                    branchAnchors.map((anchor) =>
                      h.option
                        .key(anchor.dayId)
                        .attr("value", anchor.dayId)
                        .children(branchAnchorLabel(anchor)),
                    ),
                  ),
              )
            : null,
          showRejoin
            ? h.label.class("wb-maybe__anchor").children(
                h.span.class("wb-maybe__label").children(REJOIN_AT_LABEL),
                h.select
                  .class("wb-maybe__select")
                  .attr("aria-label", REJOIN_AT_LABEL)
                  .value(model.branchRejoinDayId)
                  .disabled(busy)
                  .on("change", ({ value }) =>
                    MaybeMessage.UpdatedBranchRejoinDay({ dayId: value }),
                  )
                  .children(
                    h.option
                      .attr("value", EMPTY_DAY_ID)
                      .children(ANCHOR_PLACEHOLDER_LABEL),
                    branchAnchors.map((anchor) =>
                      h.option
                        .key(anchor.dayId)
                        .attr("value", anchor.dayId)
                        .children(branchAnchorLabel(anchor)),
                    ),
                  ),
              )
            : null,
        ),
      );

    const comparisonCard =
      routeBranchPreview === null
        ? model.branchStops.length > 0
          ? h.p.class("wb-maybe__hint").children(BRANCH_PREVIEW_MISSING_HINT)
          : null
        : h.section
            .class("wb-maybe__section")
            .attrs({ "aria-label": "Route branch comparison" })
            .children(
              h.div.class("wb-maybe__compare").children(
                h.p
                  .class("wb-maybe__compare-route")
                  .children(
                    `${routeBranchPreview.fromLabel} → ${routeBranchPreview.rejoinLabel}`,
                  ),
                routeBranchPreview.removedDays > 0
                  ? h.p
                      .class("wb-maybe__compare-line")
                      .children(
                        `${BRANCH_COMPARE_REMOVES} ${formatCountUnit(
                          routeBranchPreview.removedDays,
                          DAY_SINGULAR,
                          DAY_PLURAL,
                        )}${MESSAGE_SEPARATOR}${formatCountUnit(
                          routeBranchPreview.removedStops,
                          STOP_SINGULAR,
                          STOP_PLURAL,
                        )}${MESSAGE_SEPARATOR}${formatUnsignedKm(
                          routeBranchPreview.removedKm,
                        )} ${KM_UNIT}`,
                      )
                  : null,
                h.p
                  .class("wb-maybe__compare-line")
                  .children(
                    `${BRANCH_COMPARE_ADDS} ${formatCountUnit(
                      routeBranchPreview.addedDays,
                      DAY_SINGULAR,
                      DAY_PLURAL,
                    )}${MESSAGE_SEPARATOR}${formatUnsignedKm(
                      routeBranchPreview.addedKm,
                    )} ${KM_UNIT}`,
                  ),
                h.p
                  .class(
                    "wb-maybe__compare-line",
                    "wb-maybe__compare-line--net",
                  )
                  .children(
                    `${BRANCH_COMPARE_NET} ${formatSignedDaysUnit(
                      routeBranchPreview.netDays,
                    )}${MESSAGE_SEPARATOR}${formatSignedKm(
                      routeBranchPreview.netKm,
                    )} ${KM_UNIT}${MESSAGE_SEPARATOR}${APPROXIMATE_PREFIX}${formatSignedTrainHours(
                      routeBranchPreview.netTrainMin,
                    )} ${TRAIN_UNIT}`,
                  ),
                routeBranchPreview.bookedAnchorWarnings.length > 0
                  ? h.ul
                      .class("wb-maybe__warnings")
                      .attrs({ "aria-label": "Booked warnings" })
                      .children(
                        routeBranchPreview.bookedAnchorWarnings.map(
                          (warning, warningIndex) =>
                            h.li
                              .key(`branch-warning-${warningIndex}`)
                              .class("wb-maybe__warning")
                              .children(warning),
                        ),
                      )
                  : null,
                h.button
                  .attr("type", "button")
                  .class(
                    "wb-maybe__btn",
                    "wb-maybe__btn--primary",
                    "wb-maybe__compare-apply",
                  )
                  .disabled(busy || model.branchStops.length === 0)
                  .on("click", MaybeMessage.ClickedApplyRouteBranch())
                  .children(BRANCH_COMPARE_BUTTON_LABEL),
                h.p.class("wb-maybe__hint").children(FORK_HELPER_LINE),
              ),
            );

    const tabs = h.div
      .class("wb-maybe__tabs")
      .attrs({ role: "tablist", "aria-label": TABS_LABEL })
      .children(
        h.button
          .attr("type", "button")
          .attr("role", "tab")
          .class("wb-maybe__tab", !isBranchTab && "is-active")
          .attr("aria-selected", !isBranchTab ? "true" : "false")
          .disabled(busy)
          .on("click", MaybeMessage.ClickedTab({ tab: TAB_ADD_STOP }))
          .children(TAB_ADD_STOP_LABEL),
        h.button
          .attr("type", "button")
          .attr("role", "tab")
          .class("wb-maybe__tab", isBranchTab && "is-active")
          .attr("aria-selected", isBranchTab ? "true" : "false")
          .disabled(busy)
          .on("click", MaybeMessage.ClickedTab({ tab: TAB_BRANCH }))
          .children(TAB_BRANCH_LABEL),
      );

    const bodySections = isBranchTab
      ? [
          branchModeSection,
          searchSection,
          presetsSection,
          branchStopsSection,
          anchorsSection,
          comparisonCard,
        ]
      : [searchSection, presetsSection, manualSection, slotsSection];

    const branches = graph === null ? [] : Object.entries(graph.branches);
    const activeBranch = graph === null ? "" : activeBranchName(graph);
    const showSavedOptions = graph !== null && branches.length > 1;

    const optionsSection =
      graph === null
        ? null
        : h.section
            .class("wb-maybe__section wb-maybe__options")
            .attrs({ "aria-label": SAVED_OPTIONS_LABEL })
            .children(
              showSavedOptions
                ? h.div
                    .class("wb-maybe__section-head")
                    .children(
                      h.h3
                        .class("wb-maybe__section-title")
                        .children(SAVED_OPTIONS_LABEL),
                    )
                : null,
              showSavedOptions
                ? h.div
                    .class("wb-maybe__branches")
                    .attrs({
                      role: "group",
                      "aria-label": SAVED_OPTIONS_LABEL,
                    })
                    .children(
                      branches.map(([branch, branchHeadId]) => {
                        const isActive = branch === activeBranch;
                        return h.button
                          .key(branch)
                          .attr("type", "button")
                          .class("wb-maybe__branch", isActive && "is-active")
                          .disabled(busy)
                          .attr("aria-pressed", isActive ? "true" : "false")
                          .attr(
                            "title",
                            isActive ? "Current option" : `Switch to ${branch}`,
                          )
                          .on(
                            "click",
                            MaybeMessage.ClickedBranch({
                              nodeId: branchHeadId,
                            }),
                          )
                          .children(branch);
                      }),
                    )
                : null,
              h.button
                .attr("type", "button")
                .class("wb-maybe__history-link")
                .disabled(busy)
                .on("click", MaybeMessage.ClickedOpenHistory())
                .children(HISTORY_LINK_LABEL),
            );

    return h.div.class("wb-maybe-layer").children(
      h.div
        .class("wb-maybe__backdrop")
        .attr("aria-hidden", "true")
        .on("click", MaybeMessage.ClickedClose()),
      h.aside
        .class("wb-maybe", busy && "is-busy")
        .attrs({
          role: "complementary",
          "aria-label": "Try a maybe city",
          "aria-busy": busy ? "true" : "false",
        })
        .children(
          h.header.class("wb-maybe__head").children(
            h.div
              .class("wb-maybe__heading")
              .children(
                h.h2.class("wb-maybe__title").children(HEADER_TITLE),
                h.p.class("wb-maybe__subtitle").children(HEADER_SUBTITLE),
              ),
            h.button
              .attr("type", "button")
              .class("wb-maybe__icon-btn")
              .disabled(busy)
              .attrs({
                "aria-label": "Close maybe panel",
                title: "Close (Esc)",
              })
              .on("click", MaybeMessage.ClickedClose())
              .children(closeIcon),
          ),
          tabs,
          error !== ""
            ? h.p.class("wb-maybe__alert").attr("role", "alert").children(error)
            : null,
          h.div
            .class("wb-maybe__body")
            .children(...bodySections, optionsSection),
        ),
    );
  },
});
