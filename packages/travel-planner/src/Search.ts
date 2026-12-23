import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import type { Day, Trip } from "./types.ts";
import { TripData } from "./ui.ts";
import { dayDate } from "./model.ts";
import {
  mergeSearchResults,
  photonAttributionUrl,
  searchLocalPlaces,
  searchPhoton,
} from "./photon.ts";
import "./search.css";

// Photon is a remote fallback. Local trip places are searched on every keystroke.
const PLACEHOLDER = "Find a place…";
const LIST_ID = "wb-place-search-results";
const OPTION_REF = "PlaceSearch.option";
const INPUT_REF = "PlaceSearch.input";
const BACK_REF = "PlaceSearch.back";
const COORD_DECIMALS = 4;
const KEY_ARROW_DOWN = "ArrowDown";
const KEY_ARROW_UP = "ArrowUp";
const KEY_ENTER = "Enter";
const KEY_ESCAPE = "Escape";
const SEARCH_KEYS = new Set([
  KEY_ARROW_DOWN,
  KEY_ARROW_UP,
  KEY_ENTER,
  KEY_ESCAPE,
]);
const PHOTON_FAILURE_FALLBACK = "Photon search failed.";
const NOTEBOOK_DAY_ID = "";
const NO_DAY_ID = "";
const BUCKET_DAY_KIND = "bucket";
const BUCKET_LABEL_PREFIX = "Bucket · ";
const DEFAULT_BUCKET_TITLE = "Ideas";
const DEFAULT_BIAS_ZOOM = 13;
const MIN_BIAS_ZOOM = 1;
const MAX_BIAS_ZOOM = 18;
const MIN_LAT = -90;
const MAX_LAT = 90;
const MIN_LON = -180;
const MAX_LON = 180;
const BIAS_HINT_MAP = "Biased near map view";
const BIAS_HINT_TRIP = "Biased near your trip";
const LOADING_NEARBY_PREFIX = "Searching nearby for ";
const LOADING_REMOTE_PREFIX = "Searching Photon for ";
const EMPTY_LOADED_MESSAGE = "No places found — try adding the city name.";
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const SHORT_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  timeZone: "UTC",
});

const OriginSchema = Schema.Literals(["local", "remote"]);
const PlaceResultSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  address: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  origin: OriginSchema,
});
type PlaceResult = typeof PlaceResultSchema.Type;

const PlaceSearchBiasSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  zoom: Schema.Number,
});
type PlaceSearchBias = typeof PlaceSearchBiasSchema.Type;

const ResolvedBiasSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  zoom: Schema.Number,
  source: Schema.Literals(["map", "trip"]),
});
type ResolvedBias = typeof ResolvedBiasSchema.Type;

const RemoteStateSchema = UiSchema.TaggedEnum({
  Idle: {},
  Loading: { query: Schema.String },
  Loaded: {
    query: Schema.String,
    results: Schema.Array(PlaceResultSchema),
  },
  Failed: { query: Schema.String, message: Schema.String },
});
type RemoteState = typeof RemoteStateSchema.Type;

const PlaceSearchModelSchema = Schema.Struct({
  query: Schema.String,
  open: Schema.Boolean,
  active: Schema.Number,
  remote: RemoteStateSchema,
  selected: Schema.NullOr(PlaceResultSchema),
  targetDayId: Schema.String,
});
type PlaceSearchModel = typeof PlaceSearchModelSchema.Type;

const PlaceSearchMessage = UiSchema.TaggedEnum({
  UpdatedQuery: { query: Schema.String },
  FocusedInput: {},
  LeftSearch: {},
  PressedKey: { key: Schema.String },
  SubmittedSearch: {},
  SucceededRemoteSearch: {
    query: Schema.String,
    results: Schema.Array(PlaceResultSchema),
  },
  FailedRemoteSearch: { query: Schema.String, message: Schema.String },
  PickedResult: { result: PlaceResultSchema },
  HoveredResult: { index: Schema.Number },
  PickedTargetDay: { dayId: Schema.String },
  ClickedClear: {},
  ClickedBackToResults: {},
  ClickedSaveIdea: {},
  ClickedAddToDay: {},
  ClickedEditDetails: {},
  Dismissed: {},
  ResetForTrip: {},
});

export const PlaceSearchEvents = UiSchema.TaggedEnum({
  Clear: {},
  Focus: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
  },
  Add: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
  },
  QuickSave: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
    dayId: Schema.String,
  },
});

const SearchPhoton = Command.make(
  "PlaceSearch.SearchPhoton",
  {
    args: {
      query: Schema.String,
      bias: Schema.optional(PlaceSearchBiasSchema),
    },
  },
  ({ query, bias }) =>
    Effect.tryPromise({
      try: () => searchPhoton(query, undefined, bias),
      catch: (error) =>
        error instanceof Error ? error.message : PHOTON_FAILURE_FALLBACK,
    }).pipe(
      Effect.match({
        onSuccess: (results) =>
          PlaceSearchMessage.SucceededRemoteSearch({
            query,
            results: results.map((result) => ({ ...result })),
          }),
        onFailure: (message) =>
          PlaceSearchMessage.FailedRemoteSearch({ query, message }),
      }),
    ),
);

function clampZoom(zoom: number | undefined): number {
  if (zoom === undefined || !Number.isFinite(zoom)) {
    return DEFAULT_BIAS_ZOOM;
  }
  const rounded = Math.round(zoom);
  return Math.min(MAX_BIAS_ZOOM, Math.max(MIN_BIAS_ZOOM, rounded));
}

function coordinateBias(
  lat: number | undefined,
  lon: number | undefined,
): { lat: number; lon: number } | null {
  if (
    lat === undefined ||
    lon === undefined ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon)
  ) {
    return null;
  }
  if (lat < MIN_LAT || lat > MAX_LAT || lon < MIN_LON || lon > MAX_LON) {
    return null;
  }
  return { lat, lon };
}

function biasFromProps(props: {
  readonly mapLat?: number;
  readonly mapLon?: number;
  readonly mapZoom?: number;
  readonly bias?: PlaceSearchBias;
}): ResolvedBias | null {
  if (props.bias !== undefined) {
    const coords = coordinateBias(props.bias.lat, props.bias.lon);
    if (coords !== null) {
      return {
        lat: coords.lat,
        lon: coords.lon,
        zoom: clampZoom(props.bias.zoom),
        source: "map",
      };
    }
  }
  const mapCoords = coordinateBias(props.mapLat, props.mapLon);
  if (mapCoords !== null) {
    return {
      lat: mapCoords.lat,
      lon: mapCoords.lon,
      zoom: clampZoom(props.mapZoom),
      source: "map",
    };
  }
  return null;
}

// Prefer the map view center, then fall back to the trip's first located place.
function resolveBias(
  trip: Trip,
  props: {
    readonly mapLat?: number;
    readonly mapLon?: number;
    readonly mapZoom?: number;
    readonly bias?: PlaceSearchBias;
  },
): ResolvedBias | null {
  const fromMap = biasFromProps(props);
  if (fromMap !== null) {
    return fromMap;
  }
  for (const candidate of trip.places) {
    const coords = coordinateBias(candidate.lat, candidate.lon);
    if (coords === null) {
      continue;
    }
    return {
      lat: coords.lat,
      lon: coords.lon,
      zoom: DEFAULT_BIAS_ZOOM,
      source: "trip",
    };
  }
  return null;
}

function photonBiasArg(bias: ResolvedBias | null): PlaceSearchBias | undefined {
  if (bias === null) {
    return undefined;
  }
  return { lat: bias.lat, lon: bias.lon, zoom: bias.zoom };
}

function photonCommand(query: string, bias: ResolvedBias | null) {
  const biasArg = photonBiasArg(bias);
  return biasArg === undefined
    ? SearchPhoton.make({ query })
    : SearchPhoton.make({ query, bias: biasArg });
}

const OptionRef = Html.ref(OPTION_REF, "li");
const InputRef = Html.ref(INPUT_REF, "input");
const BackRef = Html.ref(BACK_REF, "button");
const silent = () => Component.noop;

function emptyModel(): PlaceSearchModel {
  return {
    query: "",
    open: false,
    active: -1,
    remote: RemoteStateSchema.Idle(),
    selected: null,
    targetDayId: NO_DAY_ID,
  };
}

function optionId(index: number): string {
  return `wb-place-search-option-${index}`;
}

function formatCoords(lat: number, lon: number): string {
  const latitude = `${Math.abs(lat).toFixed(COORD_DECIMALS)}°${lat >= 0 ? "N" : "S"}`;
  const longitude = `${Math.abs(lon).toFixed(COORD_DECIMALS)}°${lon >= 0 ? "E" : "W"}`;
  return `${latitude}  ${longitude}`;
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

function dayName(trip: Trip, day: Day, index: number): string {
  const date = formatShortDate(dayDate(trip, day.id));
  const title = day.title.trim() || `Day ${index + 1}`;
  return [title, date].filter((part) => part !== "").join(" · ");
}

function isBucketDay(day: Day): boolean {
  return day.kind === BUCKET_DAY_KIND;
}

function bucketLabel(day: Day): string {
  const title = day.title.trim() || DEFAULT_BUCKET_TITLE;
  return `${BUCKET_LABEL_PREFIX}${title}`;
}

function dayOptionLabel(trip: Trip, day: Day, index: number): string {
  if (isBucketDay(day)) {
    return bucketLabel(day);
  }
  return `${index + 1}. ${dayName(trip, day, index)}`;
}

function dayTargetLabel(trip: Trip, day: Day, index: number): string {
  if (isBucketDay(day)) {
    return bucketLabel(day);
  }
  return dayName(trip, day, index);
}

// Resolves the focused scope to a real day or bucket in the trip.
function scopeTargetDayId(trip: Trip, scopeId: string | undefined): string {
  if (scopeId === undefined || scopeId === NO_DAY_ID) {
    return NO_DAY_ID;
  }
  const matchesDay = trip.days.some((day) => day.id === scopeId);
  return matchesDay ? scopeId : NO_DAY_ID;
}

// Opens a place preview and defaults its destination to the focused scope.
function previewModel(
  model: PlaceSearchModel,
  result: PlaceResult,
  trip: Trip,
  scopeId: string | undefined,
): PlaceSearchModel {
  const targetDayId =
    model.targetDayId === NO_DAY_ID
      ? scopeTargetDayId(trip, scopeId)
      : model.targetDayId;
  return {
    ...model,
    open: false,
    active: -1,
    selected: result,
    targetDayId,
  };
}

function localResults(trip: Trip, query: string): PlaceResult[] {
  return searchLocalPlaces(trip.places, query).map((place) => ({ ...place }));
}

function remoteResults(model: PlaceSearchModel): ReadonlyArray<PlaceResult> {
  if (model.remote._tag !== "Loaded") {
    return [];
  }
  return model.remote.query === model.query.trim() ? model.remote.results : [];
}

function visibleResults(
  model: PlaceSearchModel,
  trip: Trip,
  online = true,
): ReadonlyArray<PlaceResult> {
  return mergeSearchResults(
    localResults(trip, model.query),
    online ? remoteResults(model) : [],
  );
}

function isLoading(model: PlaceSearchModel, online: boolean): boolean {
  return (
    online &&
    model.remote._tag === "Loading" &&
    model.remote.query === model.query.trim()
  );
}

function isLoaded(model: PlaceSearchModel, online: boolean): boolean {
  return (
    online &&
    model.remote._tag === "Loaded" &&
    model.remote.query === model.query.trim()
  );
}

function remoteError(model: PlaceSearchModel, online: boolean): string | null {
  return online &&
    model.remote._tag === "Failed" &&
    model.remote.query === model.query.trim()
    ? model.remote.message
    : null;
}

function backToResultsModel(
  model: PlaceSearchModel,
  results: ReadonlyArray<PlaceResult>,
): PlaceSearchModel {
  const selected = model.selected;
  const index =
    selected === null
      ? -1
      : results.findIndex(
          (result) =>
            result.id === selected.id &&
            result.lat === selected.lat &&
            result.lon === selected.lon,
        );
  return {
    ...model,
    open: model.query.trim() !== "",
    active: index,
    selected: null,
  };
}

const PlaceSearchDefinition = Html.component({
  name: "PlaceSearch",
  props: Schema.Struct({
    trip: TripData,
    dismiss: Schema.optional(Schema.Number),
    online: Schema.optional(Schema.Boolean),
    busy: Schema.optional(Schema.Boolean),
    scopeId: Schema.optional(Schema.String),
    mapLat: Schema.optional(Schema.Number),
    mapLon: Schema.optional(Schema.Number),
    mapZoom: Schema.optional(Schema.Number),
    bias: Schema.optional(PlaceSearchBiasSchema),
  }),
  model: PlaceSearchModelSchema,
  message: PlaceSearchMessage,
  events: PlaceSearchEvents,
}).make({
  init: () => emptyModel(),
  onPropsChange: (props, previous) => {
    if (props.trip.id !== previous.trip.id) {
      return PlaceSearchMessage.ResetForTrip();
    }
    if ((props.dismiss ?? 0) !== (previous.dismiss ?? 0)) {
      return PlaceSearchMessage.Dismissed();
    }
    return undefined;
  },
  update: {
    UpdatedQuery: ($, { query }) =>
      $.set({
        ...$.model,
        query,
        open: query.trim() !== "",
        active: -1,
        remote: RemoteStateSchema.Idle(),
        selected: null,
      }).emit(PlaceSearchEvents.Clear()),
    FocusedInput: ($) => {
      const model = $.model;
      if (model.open || model.selected !== null || model.query.trim() === "") {
        return model;
      }
      return $.set({ ...model, open: true, active: -1 });
    },
    LeftSearch: ($) => {
      const model = $.model;
      if (!model.open && model.active === -1) {
        return model;
      }
      return $.set({ ...model, open: false, active: -1 });
    },
    PressedKey: ($, { key }) => {
      const model = $.model;
      const online = $.props.online !== false;
      if (key === KEY_ESCAPE) {
        if (model.selected !== null) {
          const results = visibleResults(model, $.props.trip, online);
          return $.set(backToResultsModel(model, results))
            .emit(PlaceSearchEvents.Clear())
            .run(HtmlCommand.focus(InputRef, silent));
        }
        if (model.open) {
          return $.set({ ...model, open: false, active: -1 });
        }
        if (model.query !== "") {
          return $.set(emptyModel());
        }
        return model;
      }
      if (model.selected !== null) {
        return model;
      }
      if (key === KEY_ARROW_DOWN || key === KEY_ARROW_UP) {
        const results = visibleResults(model, $.props.trip, online);
        if (results.length === 0) {
          return model.open
            ? model
            : $.set({
                ...model,
                open: model.query.trim() !== "",
                active: -1,
              });
        }
        const current =
          model.active >= 0 && model.active < results.length
            ? model.active
            : key === KEY_ARROW_DOWN
              ? -1
              : 0;
        const step = key === KEY_ARROW_DOWN ? 1 : -1;
        const nextIndex = (current + step + results.length) % results.length;
        return $.set({ ...model, open: true, active: nextIndex }).run(
          HtmlCommand.scrollIntoView(
            OptionRef.at(optionId(nextIndex)),
            silent,
            { block: "nearest", inline: "nearest" },
          ),
        );
      }
      if (key === KEY_ENTER) {
        if (model.open) {
          const results = visibleResults(model, $.props.trip, online);
          if (model.active >= 0 && model.active < results.length) {
            const result = results[model.active];
            if (result !== undefined) {
              return $.set(
                previewModel(model, result, $.props.trip, $.props.scopeId),
              )
                .emit(
                  PlaceSearchEvents.Focus({
                    lat: result.lat,
                    lon: result.lon,
                    name: result.name,
                    address: result.address,
                  }),
                )
                .run(HtmlCommand.focus(BackRef, silent));
            }
          }
        }
        const query = model.query.trim();
        if (query === "") {
          return $.set({ ...model, open: false, active: -1 });
        }
        if (!online) {
          return $.set({ ...model, open: true, active: -1 });
        }
        if (model.remote._tag === "Loading" && model.remote.query === query) {
          return model;
        }
        return $.set({
          ...model,
          open: true,
          active: -1,
          selected: null,
          remote: RemoteStateSchema.Loading({ query }),
        }).run(photonCommand(query, resolveBias($.props.trip, $.props)));
      }
      return model;
    },
    SubmittedSearch: ($) => {
      const model = $.model;
      const query = model.query.trim();
      if (query === "") {
        return $.set({ ...model, open: false, active: -1 });
      }
      if ($.props.online === false) {
        return $.set({ ...model, open: true, active: -1 });
      }
      if (model.remote._tag === "Loading" && model.remote.query === query) {
        return model;
      }
      return $.set({
        ...model,
        open: true,
        active: -1,
        selected: null,
        remote: RemoteStateSchema.Loading({ query }),
      }).run(photonCommand(query, resolveBias($.props.trip, $.props)));
    },
    SucceededRemoteSearch: ($, { query, results }) => {
      const model = $.model;
      if (
        model.query.trim() !== query ||
        model.remote._tag !== "Loading" ||
        model.remote.query !== query
      ) {
        return model;
      }
      return $.set({
        ...model,
        remote: RemoteStateSchema.Loaded({ query, results }),
      });
    },
    FailedRemoteSearch: ($, { query, message }) => {
      const model = $.model;
      if (
        model.query.trim() !== query ||
        model.remote._tag !== "Loading" ||
        model.remote.query !== query
      ) {
        return model;
      }
      return $.set({
        ...model,
        remote: RemoteStateSchema.Failed({ query, message }),
      });
    },
    PickedResult: ($, { result }) =>
      $.set(previewModel($.model, result, $.props.trip, $.props.scopeId))
        .emit(
          PlaceSearchEvents.Focus({
            lat: result.lat,
            lon: result.lon,
            name: result.name,
            address: result.address,
          }),
        )
        .run(HtmlCommand.focus(BackRef, silent)),
    HoveredResult: ($, { index }) => {
      const model = $.model;
      if (
        !model.open ||
        model.selected !== null ||
        model.active === index ||
        index < 0
      ) {
        return model;
      }
      const count = visibleResults(
        model,
        $.props.trip,
        $.props.online !== false,
      ).length;
      if (index >= count) {
        return model;
      }
      return $.set({ ...model, active: index });
    },
    PickedTargetDay: ($, { dayId }) =>
      $.set({ ...$.model, targetDayId: dayId }),
    ClickedClear: ($) =>
      $.set(emptyModel())
        .emit(PlaceSearchEvents.Clear())
        .run(HtmlCommand.focus(InputRef, silent)),
    ClickedBackToResults: ($) => {
      const model = $.model;
      if (model.selected === null) {
        return model;
      }
      const results = visibleResults(
        model,
        $.props.trip,
        $.props.online !== false,
      );
      return $.set(backToResultsModel(model, results))
        .emit(PlaceSearchEvents.Clear())
        .run(HtmlCommand.focus(InputRef, silent));
    },
    ClickedSaveIdea: ($) => {
      const model = $.model;
      const result = model.selected;
      if (result === null || $.props.busy === true) {
        return model;
      }
      return $.set({
        ...model,
        open: false,
        active: -1,
        selected: null,
      }).emit(
        PlaceSearchEvents.QuickSave({
          lat: result.lat,
          lon: result.lon,
          name: result.name,
          address: result.address,
          dayId: NOTEBOOK_DAY_ID,
        }),
      );
    },
    ClickedAddToDay: ($) => {
      const model = $.model;
      const result = model.selected;
      const dayId = model.targetDayId;
      if (
        result === null ||
        $.props.busy === true ||
        dayId === NO_DAY_ID ||
        !$.props.trip.days.some((day) => day.id === dayId)
      ) {
        return model;
      }
      return $.set({
        ...model,
        open: false,
        active: -1,
        selected: null,
      }).emit(
        PlaceSearchEvents.QuickSave({
          lat: result.lat,
          lon: result.lon,
          name: result.name,
          address: result.address,
          dayId,
        }),
      );
    },
    ClickedEditDetails: ($) => {
      const model = $.model;
      const result = model.selected;
      if (result === null || $.props.busy === true) {
        return model;
      }
      const results = visibleResults(
        model,
        $.props.trip,
        $.props.online !== false,
      );
      return $.set(backToResultsModel(model, results)).emit(
        PlaceSearchEvents.Add({
          lat: result.lat,
          lon: result.lon,
          name: result.name,
          address: result.address,
        }),
      );
    },
    Dismissed: ($) =>
      $.set({
        ...$.model,
        open: false,
        active: -1,
        selected: null,
      }),
    ResetForTrip: ($) => $.set(emptyModel()),
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const online = h.props.online !== false;
    const busy = h.props.busy === true;
    const bias = resolveBias(trip, h.props);
    const query = model.query;
    const queryTrimmed = query.trim();
    const local = localResults(trip, query);
    const photonResults = online ? remoteResults(model) : [];
    const results = mergeSearchResults(local, photonResults);
    const loading = isLoading(model, online);
    const loaded = isLoaded(model, online);
    const error = remoteError(model, online);
    const selected = model.selected;
    const showPanel = queryTrimmed !== "";
    const panelVisible = showPanel && model.open && selected === null;
    const activeResult =
      panelVisible && model.active >= 0 && model.active < results.length
        ? results[model.active]
        : undefined;
    const targetDayIndex = trip.days.findIndex(
      (day) => day.id === model.targetDayId,
    );
    const targetDay =
      targetDayIndex >= 0 ? trip.days[targetDayIndex] : undefined;
    const targetDayName =
      targetDay !== undefined
        ? dayTargetLabel(trip, targetDay, targetDayIndex)
        : undefined;

    const pinIcon = h.svg
      .attrs({
        width: "16",
        height: "16",
        viewBox: "0 0 20 20",
        "aria-hidden": "true",
      })
      .children(
        h.path.attrs({
          d: "M10 2.5c-2.9 0-5.2 2.2-5.2 5 0 3.7 5.2 9.5 5.2 9.5s5.2-5.8 5.2-9.5c0-2.8-2.3-5-5.2-5Z",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linejoin": "round",
        }),
        h.circle.attrs({
          cx: "10",
          cy: "7.5",
          r: "1.7",
          fill: "currentColor",
        }),
      );
    const searchIcon = h.svg
      .attrs({
        width: "18",
        height: "18",
        viewBox: "0 0 20 20",
        "aria-hidden": "true",
      })
      .children(
        h.circle.attrs({
          cx: "8.5",
          cy: "8.5",
          r: "5.25",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.7",
        }),
        h.path.attrs({
          d: "m12.5 12.5 4 4",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.7",
          "stroke-linecap": "round",
        }),
      );
    const clearIcon = h.svg
      .attrs({
        width: "15",
        height: "15",
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
      })
      .children(
        h.path.attrs({
          d: "m3.5 3.5 9 9m0-9-9 9",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
        }),
      );
    const backIcon = h.svg
      .attrs({
        width: "14",
        height: "14",
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
      })
      .children(
        h.path.attrs({
          d: "M9.5 3.5 5 8l4.5 4.5",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.6",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        }),
      );
    const addIcon = h.svg
      .attrs({
        width: "15",
        height: "15",
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
      })
      .children(
        h.path.attrs({
          d: "M8 3v10M3 8h10",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.7",
          "stroke-linecap": "round",
        }),
      );

    const submitButton = h.button
      .attr("type", "submit")
      .class("wb-search__submit")
      .disabled(queryTrimmed === "" || !online)
      .attr(
        "title",
        online
          ? "Search Photon online"
          : "Offline — searching saved places only",
      )
      .attr(
        "aria-label",
        !online
          ? "Online search unavailable offline"
          : queryTrimmed === ""
            ? "Search places online with Photon"
            : `Search Photon online for ${queryTrimmed}`,
      )
      .children(
        loading
          ? h.span.class("wb-search__spinner").attr("aria-hidden", "true")
          : searchIcon,
      );

    const clearButton =
      query !== ""
        ? h.button
            .attr("type", "button")
            .class("wb-search__clear")
            .attr("aria-label", "Clear search")
            .attr("title", "Clear search")
            .on("click", PlaceSearchMessage.ClickedClear())
            .children(clearIcon)
        : null;

    const input = h.input
      .attr("type", "search")
      .attr("name", "place-search")
      .class("wb-search__input")
      .ref(InputRef)
      .attr("placeholder", PLACEHOLDER)
      .attr("aria-label", "Search places")
      .attr("role", "combobox")
      .attr("aria-autocomplete", "list")
      .attr("aria-haspopup", "listbox")
      .attr("aria-controls", LIST_ID)
      .attr("aria-expanded", panelVisible ? "true" : "false")
      .attr(
        "aria-activedescendant",
        activeResult !== undefined ? optionId(model.active) : undefined,
      )
      .attr("autocomplete", "off")
      .attr("autocapitalize", "off")
      .attr("spellcheck", "false")
      .attr("enterkeyhint", "search")
      .value(model.query)
      .on("input", ({ value }) =>
        PlaceSearchMessage.UpdatedQuery({ query: value }),
      )
      .on("focus", PlaceSearchMessage.FocusedInput())
      .on(
        "keydown",
        ({ key, composing, ctrl, alt, meta, shift }) => {
          if (
            composing ||
            ctrl ||
            alt ||
            meta ||
            shift ||
            !SEARCH_KEYS.has(key)
          ) {
            return undefined;
          }
          return PlaceSearchMessage.PressedKey({ key });
        },
        { preventDefault: true },
      );

    const form = h.form
      .class("wb-search__bar")
      .attr("role", "search")
      .attr("aria-label", "Find places")
      .on("submit", PlaceSearchMessage.SubmittedSearch())
      .children(submitButton, input, clearButton);

    const options = results.map((result, index) => {
      const isActive = index === model.active;
      return h.li
        .key(result.id)
        .attr("id", optionId(index))
        .attr("role", "option")
        .attr("aria-selected", isActive ? "true" : "false")
        .attr("data-origin", result.origin)
        .class("wb-search__option", isActive && "is-active")
        .ref(OptionRef.at(optionId(index)))
        .on("click", PlaceSearchMessage.PickedResult({ result }))
        .on("mousedown", () => undefined, { preventDefault: "always" })
        .on("pointerdown", () => undefined, { preventDefault: "always" })
        .on("pointerenter", ({ pointerType }) =>
          pointerType === "mouse"
            ? PlaceSearchMessage.HoveredResult({ index })
            : undefined,
        )
        .children(
          h.button
            .attr("type", "button")
            .attr("tabindex", "-1")
            .class("wb-search__option-btn")
            .children(
              h.span
                .class("wb-search__pin")
                .attr("aria-hidden", "true")
                .children(pinIcon),
              h.span
                .class("wb-search__text")
                .children(
                  h.span.class("wb-search__name").children(result.name),
                  result.address !== "" &&
                    h.span.class("wb-search__address").children(result.address),
                ),
              h.span
                .class("wb-search__origin")
                .children(result.origin === "local" ? "Saved" : "Photon"),
            ),
        );
    });

    const noResults =
      !loading && error === null && results.length === 0
        ? h.p
            .class("wb-search__empty")
            .attr("role", "status")
            .children(
              online
                ? loaded
                  ? EMPTY_LOADED_MESSAGE
                  : `No saved places match “${queryTrimmed}”. Press Enter to search Photon online.`
                : `No saved places match “${queryTrimmed}”.`,
            )
        : null;
    const localOnlyHint =
      online && !loading && error === null && !loaded && local.length > 0
        ? h.p
            .class("wb-search__hint")
            .children(
              `Press Enter to search Photon online for “${queryTrimmed}”.`,
            )
        : null;
    const noOnlineMatches =
      online &&
      !loading &&
      error === null &&
      loaded &&
      photonResults.length === 0 &&
      local.length > 0
        ? h.p
            .class("wb-search__hint")
            .attr("role", "status")
            .children("No online Photon matches.")
        : null;
    const loadingRow = loading
      ? h.p
          .class("wb-search__loading")
          .attr("role", "status")
          .children(
            h.span.class("wb-search__mini-spin").attr("aria-hidden", "true"),
            `${bias !== null ? LOADING_NEARBY_PREFIX : LOADING_REMOTE_PREFIX}“${queryTrimmed}”…`,
          )
      : null;
    const biasHint =
      bias !== null && showPanel
        ? h.p
            .class("wb-search__bias")
            .children(bias.source === "map" ? BIAS_HINT_MAP : BIAS_HINT_TRIP)
        : null;
    const errorRow =
      error !== null
        ? h.p.class("wb-search__error").attr("role", "alert").children(error)
        : null;

    const panel = showPanel
      ? h.div
          .class(
            "wb-search__panel",
            !panelVisible && "wb-search__panel--hidden",
          )
          .attr("aria-hidden", panelVisible ? undefined : "true")
          .attr("inert", panelVisible ? undefined : "")
          .children(
            h.ul
              .class("wb-search__results")
              .attrs({
                id: LIST_ID,
                role: "listbox",
                "aria-label": "Place results",
              })
              .children(options),
            biasHint,
            loadingRow,
            errorRow,
            noResults,
            localOnlyHint,
            noOnlineMatches,
            h.div
              .class("wb-search__footer")
              .children(
                online
                  ? h.span
                      .class("wb-search__footer-note")
                      .children(
                        "Online search: ",
                        h.a
                          .attr("href", photonAttributionUrl())
                          .attr("target", "_blank")
                          .attr("rel", "noreferrer noopener")
                          .attr("title", "Open Photon in a new tab")
                          .children("Photon"),
                        " · OpenStreetMap contributors",
                      )
                  : h.span
                      .class("wb-search__footer-note")
                      .children("Offline · Saved places only"),
              ),
          )
      : null;

    const daySelect = h.select
      .class("wb-search__day-select")
      .attr("aria-label", "Choose a day to add this place")
      .attr(
        "title",
        targetDayName !== undefined ? targetDayName : "Choose a day",
      )
      .value(targetDay !== undefined ? targetDay.id : NO_DAY_ID)
      .disabled(busy || trip.days.length === 0)
      .on("change", ({ value }) =>
        PlaceSearchMessage.PickedTargetDay({ dayId: value }),
      )
      .children(
        h.option
          .attr("value", NO_DAY_ID)
          .children(trip.days.length === 0 ? "No days yet" : "Choose day…"),
        trip.days.map((day, index) =>
          h.option
            .key(day.id)
            .attr("value", day.id)
            .children(dayOptionLabel(trip, day, index)),
        ),
      );

    const addDayButton = h.button
      .attr("type", "button")
      .class("wb-search__add", "wb-search__add-day")
      .disabled(busy || targetDay === undefined)
      .attr(
        "title",
        targetDayName !== undefined
          ? `Add to ${targetDayName}`
          : "Choose a day to add this place",
      )
      .on("click", PlaceSearchMessage.ClickedAddToDay())
      .children(
        addIcon,
        h.span
          .class("wb-search__add-label")
          .children(
            targetDayName !== undefined
              ? `Add to ${targetDayName}`
              : "Add to day",
          ),
      );

    const preview =
      selected !== null
        ? h.div
            .class("wb-search__preview")
            .attr("role", "region")
            .attr("aria-label", "Selected place preview")
            .on(
              "keydown",
              ({ key, composing, ctrl, alt, meta }) =>
                key === KEY_ESCAPE && !composing && !ctrl && !alt && !meta
                  ? PlaceSearchMessage.ClickedBackToResults()
                  : undefined,
              { preventDefault: true },
            )
            .children(
              h.div
                .class("wb-search__preview-head")
                .children(
                  h.button
                    .attr("type", "button")
                    .class("wb-search__back")
                    .ref(BackRef)
                    .attr("title", "Back to results")
                    .on("click", PlaceSearchMessage.ClickedBackToResults())
                    .children(backIcon, "Back to results"),
                  h.p
                    .class("wb-search__preview-kicker")
                    .children(
                      selected.origin === "local"
                        ? "Preview · Saved place"
                        : "Preview · Photon result",
                    ),
                ),
              h.div
                .class("wb-search__preview-top")
                .children(
                  h.span
                    .class("wb-search__preview-pin")
                    .attr("aria-hidden", "true")
                    .children(pinIcon),
                  h.div
                    .class("wb-search__preview-body")
                    .children(
                      h.p
                        .class("wb-search__preview-name")
                        .children(selected.name),
                      selected.address !== "" &&
                        h.p
                          .class("wb-search__preview-address")
                          .children(selected.address),
                      h.p
                        .class("wb-search__preview-coords")
                        .children(formatCoords(selected.lat, selected.lon)),
                    ),
                ),
              h.div
                .class("wb-search__preview-actions")
                .children(
                  h.div
                    .class("wb-search__quick-actions")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("wb-search__add")
                        .disabled(busy)
                        .attr("title", "Save to Notebook")
                        .on("click", PlaceSearchMessage.ClickedSaveIdea())
                        .children(addIcon, "Save idea"),
                      h.div
                        .class("wb-search__day")
                        .children(daySelect, addDayButton),
                    ),
                  h.div
                    .class("wb-search__preview-more")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("wb-search__edit")
                        .disabled(busy)
                        .on("click", PlaceSearchMessage.ClickedEditDetails())
                        .children("Edit details"),
                      h.span
                        .class("wb-search__preview-note")
                        .children("Opens full editor"),
                    ),
                ),
            )
        : null;

    return h.div
      .class(
        "wb-search",
        panelVisible && "wb-search--open",
        selected !== null && "wb-search--selected",
        busy && "wb-search--busy",
      )
      .attr("data-open", panelVisible ? "true" : "false")
      .attr("aria-busy", loading || busy ? "true" : "false")
      .on("focusout", ({ within }) =>
        within ? undefined : PlaceSearchMessage.LeftSearch(),
      )
      .children(form, preview, panel);
  },
});

export const PlaceSearch = PlaceSearchDefinition;
