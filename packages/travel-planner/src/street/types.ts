import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type * as Maplibre from "maplibre-gl";
import type { MapStop, ProjectedPin, ProjectedPinRole } from "../geo.ts";
import { DraftPingSchema, PeerCursorSchema } from "../presence.ts";
import type { Mode } from "../types.ts";
import { TripData } from "../ui.ts";

export interface GeoPoint {
  readonly type: "Point";
  readonly coordinates: [number, number];
}

export interface GeoLineString {
  readonly type: "LineString";
  readonly coordinates: [number, number][];
}

export interface GeoFeature<G, P = Record<string, unknown>> {
  readonly type: "Feature";
  readonly geometry: G;
  readonly properties: P;
}

export interface GeoFeatureCollection<G, P = Record<string, unknown>> {
  readonly type: "FeatureCollection";
  readonly features: GeoFeature<G, P>[];
}

export const LIGHT_STYLE_URL = "https://tiles.openfreemap.org/styles/liberty";
export const DARK_STYLE_URL = "https://tiles.openfreemap.org/styles/dark";
export const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
export const OPENFREEMAP_URL = "https://openfreemap.org/";
export const OPENMAPTILES_URL = "https://openmaptiles.org/";
export const HERE_ATTRIBUTION_URL = "https://www.here.com/";
export const GOOGLE_DIRECTIONS_URL = "https://www.google.com/maps/dir/?api=1&destination=";
export const EARTH_RADIUS_METERS = 6_371_000;
export const HALF_WORLD_DEGREES = 180;
export const FULL_TURN_DEGREES = 360;
export const MAX_LATITUDE = 90;
// MapLibre center is [longitude, latitude] to match the world projection origin.
export const DEFAULT_CENTER: [number, number] = [0, 20];
export const DEFAULT_ZOOM = 2;
export const MAP_MIN_ZOOM = 1;
export const MAP_MAX_ZOOM = 19;
export const SCOPE_FIT_MAX_ZOOM = 15;
export const ALL_FIT_MAX_ZOOM = 14;
export const SCROLL_FOLLOW_MAX_ZOOM = 14;
export const STREET_ZOOM = 17;
export const SEARCH_ZOOM = 14;
export const FLY_DURATION_MS = 850;
export const FOCUS_DURATION_MS = 480;
export const ZOOM_BUTTON_DURATION_MS = 220;
export const ICON_SIZE = 32;
export const COMPACT_ICON_SIZE = 26;
export const COMPACT_MAP_WIDTH = 600;
export const SEARCH_ICON_SIZE = 24;
export const MARKER_SELECTED_Z = 1000;
export const MARKER_HOVERED_Z = 1050;
export const CLUSTER_MARKER_Z = 520;
export const MARKER_STOP_Z = 220;
export const MARKER_STAY_Z = 210;
export const MARKER_IDEA_Z = 140;
export const MARKER_GHOST_Z = 80;
export const INTERCITY_MODE_MATCH_KM = 60;
export const SEARCH_MARKER_Z = MARKER_SELECTED_Z + 200;
export const IDEA_LABEL_MIN_ZOOM = 11;
export const IDEA_LABEL_FLIP_MARGIN = 184;
export const POPUP_MAX_WIDTH = 304;
export const OVERVIEW_ZOOM_THRESHOLD = 7.5;
export const STAY_COLOCATED_METERS = 35;
export const STAY_COLOCATED_OFFSET: readonly [number, number] = [18, -14];
export const STAY_COLOCATED_OFFSET_COMPACT: readonly [number, number] = [15, -12];
export const POPUP_HORIZONTAL_MARGIN = 32;
export const POPUP_OFFSET_PX = 14;
export const POPUP_MIN_VISIBLE_HEIGHT = 96;
export const POPUP_DOCK_GAP = 8;
export const POPUP_COMPACT_HEIGHT = 460;
export const POPUP_COMPACT_TOP_RATIO = 0.2;
export const POPUP_COMPACT_BOTTOM_RATIO = 0.24;
export const POPUP_COMPACT_SIDE_PADDING = 12;
export const POPUP_COMPACT_SIDE_RATIO = 0.05;
export const POPUP_PAN_EPSILON_PX = 1;
// Parent search occupies 65px at the top; parent controls occupy 55px at bottom left.
export const RESERVED_TOP = 65;
export const RESERVED_BOTTOM = 55;
export const FIT_PADDING_LEFT = 40;
export const FIT_PADDING_TOP = RESERVED_TOP + 28;
export const FIT_PADDING_RIGHT = 64;
export const FIT_PADDING_BOTTOM = RESERVED_BOTTOM + 40;
export const MOBILE_FIT_BREAKPOINT = 800;
export const MOBILE_FIT_PADDING_BOTTOM = 300;
export const MOBILE_COMPACT_FIT_BREAKPOINT = 500;
export const MOBILE_COMPACT_FIT_PADDING_LEFT = 68;
export const MOBILE_COMPACT_FIT_PADDING_RIGHT = 68;
export const MAX_COMPACT_HORIZONTAL_FIT_PADDING_RATIO = 0.42;
export const MAX_VERTICAL_FIT_PADDING_RATIO = 0.42;
export const MAX_HORIZONTAL_FIT_PADDING_RATIO = 0.24;
export const DEFAULT_FIT_VIEWPORT_WIDTH = 1024;
export const DEFAULT_FIT_VIEWPORT_HEIGHT = 640;
export const POPUP_PADDING_TOP = RESERVED_TOP + 20;
export const POPUP_PADDING_BOTTOM = 84;
export const POPUP_PADDING_SIDE = 24;
export const NEARBY_THRESHOLD_METERS = 180;
export const FLIGHT_ARC_SEGMENTS = 18;
export const FLIGHT_ARC_BEND = 0.16;
export const COORD_EPSILON = 1e-6;
export const ROUTE_CASING_LIGHT = "#ffffff";
export const ROUTE_CASING_DARK = "#0f1115";
export const LABEL_HALO_LIGHT = "#ffffff";
export const LABEL_HALO_DARK = "#141820";
export const LABEL_TEXT_LIGHT = "#17181c";
export const LABEL_TEXT_DARK = "#f1efe9";
export const ROUTE_GHOST_COLOR = "#676b76";
export const DRIVE_COLOR_DARK = "#94a3b8";
export const DETOUR_COLOR_LIGHT = "#7c3aed";
export const DETOUR_COLOR_DARK = "#ff7757";
export const DETOUR_DASH_LENGTH = 5.2;
export const DETOUR_GAP_LENGTH = 3.6;
export const DETOUR_LINE_WIDTH = 2.8;
export const DETOUR_CASING_WIDTH = 5.2;
export const DETOUR_CASING_OPACITY = 0.82;
export const DETOUR_LINE_OPACITY = 0.95;
export const DETOUR_MARKER_BOX = 24;
export const DETOUR_MARKER_Z = MARKER_SELECTED_Z + 400; // keep above selected pins
export const DETOUR_KEY_DECIMALS = 5;
export const DETOUR_MAYBE_PREFIX = "Maybe: ";
export const DETOUR_NUMBERED_MAYBE_PREFIX = "Maybe ";
export const DETOUR_NUMBER_LABEL_SEPARATOR = ": ";
export const DETOUR_FALLBACK_LABEL = "Maybe";
export const DETOUR_MIN_WAYPOINTS = 2;
export const DETOUR_FIRST_STOP_NUMBER = 1;
export const DETOUR_WAYPOINT_KIND_STOP = "stop";
export const DETOUR_STOP_MARKER_KEY_PREFIX = "stop:";
export const DETOUR_LEGACY_MARKER_KEY = "legacy";
export const GHOST_DASH_ARRAY = "5 5";
export const LEG_HIT_WEIGHT = 18;
export const LEG_HIT_COLOR = "#000000";
export const LEG_ROUTE_ARROW = " → ";
export const LEG_ORIGIN_FALLBACK = "Start";
export const LEG_DESTINATION_FALLBACK = "End";
export const LEG_DISTANCE_SEPARATOR = " · ";
export const LEG_ESTIMATE_PREFIX = "~";
export const LEG_ESTIMATE_SUFFIX = " (straight-line est.)";
export const LEG_FIT_PADDING = 64;
export const LEG_ACTION_ZOOM = "Zoom";
export const LEG_ACTION_GOOGLE = "Google Maps";
export const LEG_ACTION_APPLE = "Apple Maps";
export const LEG_POPUP_CLASS = "street-popup street-popup--leg";
export const LEG_POPUP_SHELL_CLASS = "street-popup-shell street-popup-shell--leg";
export const POI_POPUP_SHELL_CLASS = "street-popup-shell street-popup-shell--poi";
export const PLACE_ACTION_GOOGLE = "Google Maps";
export const PLACE_ACTION_APPLE = "Apple Maps";
export const LEGEND_ID = "street-map-legend";
export const POI_PANEL_ID = "street-map-poi-panel";
export const LEGS_SOURCE_ID = "street-legs";
export const LEG_LABELS_SOURCE_ID = "street-leg-labels";
export const DETOUR_SOURCE_ID = "street-detour";
export const LEGS_CASING_LAYER = "legs-casing";
export const LEGS_LINE_LAYER = "legs-line";
export const LEGS_HIT_LAYER = "legs-hit";
export const LEGS_LABELS_LAYER = "legs-labels";
export const DETOUR_CASING_LAYER = "detour-casing";
export const DETOUR_LINE_LAYER = "detour-line";
export const LEG_INTERACTIVE_LAYERS = [LEGS_HIT_LAYER, LEGS_LABELS_LAYER];
export const LABEL_FONT = ["Noto Sans Regular"];
export const AMAZON_LABEL_FONT = ["Amazon Ember Medium", "Noto Sans Medium"];
export const DASHED_MODES: readonly Mode[] = [
  "walk",
  "cycle",
  "train",
  "bus",
  "ferry",
  "flight",
  "other",
];
export const LEGEND_MODES: readonly Mode[] = [
  "walk",
  "cycle",
  "train",
  "drive",
  "bus",
  "ferry",
  "flight",
];
export const MAP_LAYER_PROPERTY_LEG_ID = "legId";
export const MAP_LAYER_PROPERTY_DASH_KEY = "dashKey";
export const MAP_LAYER_PROPERTY_SORT_KEY = "sortKey";

export const OUT_OF_SCOPE_OPACITY = 0.24;
export const GHOST_OPACITY = 0.52;
export const TILE_ERROR_THRESHOLD = 3;

export interface LegEntryLinks {
  readonly entryId?: string;
  readonly fromEntryId?: string;
  readonly toEntryId?: string;
}

export interface PinProximity {
  readonly nearby?: boolean;
}

export interface StreetThemePalette {
  readonly casingColor: string;
  readonly labelHaloColor: string;
  readonly labelTextColor: string;
  readonly detourColor: string;
}

export interface ViewBounds {
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
}

export interface StreetLegProperties {
  readonly legId: string;
  readonly mode: Mode;
  readonly color: string;
  readonly opacity: number;
  readonly weight: number;
  readonly dashKey: string;
  readonly showCasing: number;
  readonly active: number;
  readonly hovered: number;
}

export interface StreetLegLabelProperties {
  readonly legId: string;
  readonly label: string;
  readonly opacity: number;
  readonly sortKey: number;
}

export type StreetLegCollection = GeoFeatureCollection<GeoLineString, StreetLegProperties>;
export type StreetLegLabelCollection = GeoFeatureCollection<GeoPoint, StreetLegLabelProperties>;

export interface StreetLegCollections {
  readonly legs: StreetLegCollection;
  readonly labels: StreetLegLabelCollection;
}

export type MapLibreLib = typeof import("maplibre-gl");

export interface DetourMarkerRecord {
  readonly key: string;
  readonly marker: Maplibre.Marker;
  readonly element: HTMLElement;
  readonly label: HTMLSpanElement;
  readonly delta: HTMLSpanElement;
  lat: number;
  lon: number;
}

export interface DetourMarkerParts {
  readonly element: HTMLElement;
  readonly label: HTMLSpanElement;
  readonly delta: HTMLSpanElement;
}

export interface StreetDetourStopMarker {
  readonly key: string;
  readonly lat: number;
  readonly lon: number;
  readonly label: string;
  readonly delta: string;
}

export interface StreetProposalGhostPin {
  readonly key: string;
  readonly proposalId: string;
  readonly placeId: string;
  readonly authorLabel: string;
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly label: string;
}

export interface ProposalMarkerRecord {
  readonly key: string;
  readonly marker: Maplibre.Marker;
  readonly element: HTMLElement;
  readonly label: HTMLSpanElement;
  lat: number;
  lon: number;
}

export const PROPOSAL_MARKER_BOX = 26;
export const PROPOSAL_MARKER_Z = 1450; // strictly above detour/selected/stop/stay/idea pins and below popups (1500)

export interface MapFitPadding {
  readonly topLeft: readonly [number, number];
  readonly bottomRight: readonly [number, number];
}

// Mobile layouts overlay a bottom sheet on the map, so fit bounds reserves extra bottom space.

export interface StopGroup {
  readonly number: number;
  readonly lat: number;
  readonly lon: number;
  readonly stops: readonly MapStop[];
  readonly selected: MapStop | null;
  readonly targetId: string;
}

export interface ProjectedPinGroup {
  readonly key: string;
  readonly role: ProjectedPinRole;
  readonly inScope: boolean;
  readonly number?: number;
  readonly lat: number;
  readonly lon: number;
  readonly primaryPin: ProjectedPin;
  readonly pins: readonly ProjectedPin[];
  readonly visitIds: readonly string[];
  readonly selectedId: string | null;
  readonly targetId: string;
}

export interface LegVisualStyle {
  readonly mode: Mode;
  readonly ghost: boolean;
  readonly inScope: boolean;
  readonly color: string;
  readonly dashArray: string | null;
  readonly weight: number;
  readonly opacity: number;
  readonly curved: boolean;
  readonly showCasing: boolean;
  readonly className: string;
}

export interface StopDetails {
  readonly kicker: string;
  readonly title: string;
  readonly visit: string;
  readonly note: string;
  readonly address: string;
  readonly meta: string;
  readonly directions: string;
}

export interface TileHealthState {
  readonly errors: number;
  readonly reported: boolean;
}

export interface TileErrorOutcome {
  readonly state: TileHealthState;
  readonly offline: boolean;
}

export type FitTarget = "none" | "all" | "focus" | "detour";

const StreetDetourWaypointSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  kind: Schema.Literals(["anchor", "stop"]),
});
export type StreetDetourWaypoint = typeof StreetDetourWaypointSchema.Type;

const StreetDetourSchema = Schema.Struct({
  fromLat: Schema.Number,
  fromLon: Schema.Number,
  toLat: Schema.Number,
  toLon: Schema.Number,
  lat: Schema.Number,
  lon: Schema.Number,
  label: Schema.String,
  delta: Schema.String,
  waypoints: Schema.optional(Schema.Array(StreetDetourWaypointSchema)),
});
export type StreetDetour = typeof StreetDetourSchema.Type;

export const StreetMapProps = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  scopeId: Schema.String,
  flights: Schema.Boolean,
  lat: Schema.NullOr(Schema.Number),
  lon: Schema.NullOr(Schema.Number),
  label: Schema.String,
  detour: Schema.optional(Schema.NullOr(StreetDetourSchema)),
  scrollDayId: Schema.optional(Schema.String),
  hoveredEntryId: Schema.optional(Schema.String),
  pingMode: Schema.optional(Schema.Boolean),
  activePingId: Schema.optional(Schema.String),
  draftPing: Schema.optional(Schema.NullOr(DraftPingSchema)),
  peers: Schema.optional(Schema.Array(PeerCursorSchema)),
  followingClientId: Schema.optional(Schema.String),
});

export const StreetMapEvents = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  QuickSave: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
    dayId: Schema.String,
  },
  Add: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
  },
  DropPing: { lat: Schema.Number, lon: Schema.Number },
  SelectPing: { id: Schema.String },
  CursorMove: { lat: Schema.Number, lon: Schema.Number },
  UserPan: {},
  FocusPeer: { clientId: Schema.String },
  Offline: {},
});

const MapProviderSchema = Schema.Literals(["amazon-location", "openfreemap"]);
const PoiDensitySchema = Schema.Literals([0, 1, 2, 3]);
const PoiModeSchema = Schema.Literals(["smart", "custom"]);
const PoiCategoriesSchema = Schema.Struct({
  sights: Schema.Boolean,
  food: Schema.Boolean,
  cafes: Schema.Boolean,
  nightlife: Schema.Boolean,
  stays: Schema.Boolean,
  parks: Schema.Boolean,
  transit: Schema.Boolean,
  shops: Schema.Boolean,
  essentials: Schema.Boolean,
});

export const StreetMapMessage = UiSchema.TaggedEnum({
  Select: { id: Schema.String },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  QuickSavePoi: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
    dayId: Schema.String,
  },
  AddPoiDetails: {
    lat: Schema.Number,
    lon: Schema.Number,
    name: Schema.String,
    address: Schema.String,
  },
  DropPing: { lat: Schema.Number, lon: Schema.Number },
  SelectPing: { id: Schema.String },
  CursorMove: { lat: Schema.Number, lon: Schema.Number },
  UserPan: {},
  FocusPeer: { clientId: Schema.String },
  Offline: {},
  MapProviderChanged: { provider: MapProviderSchema },
  ClickedZoomIn: {},
  ClickedZoomOut: {},
  ClickedFit: {},
  ClickedFitFocus: {},
  ClickedToggleLegend: {},
  CloseLegend: {},
  ClickedTogglePoiPanel: {},
  ClosePoiPanel: {},
  SetPoiMode: { mode: PoiModeSchema },
  SetPoiDensity: { density: PoiDensitySchema },
  SetPoiCategories: { categories: PoiCategoriesSchema },
  SetScrollFollowPaused: { paused: Schema.Boolean },
  ClickedFollowScroll: {},
});
export type StreetMapMessage = typeof StreetMapMessage.Type;

export const StreetMapModel = Schema.Struct({
  zoomIn: Schema.Number,
  zoomOut: Schema.Number,
  fit: Schema.Number,
  fitFocus: Schema.Number,
  legendOpen: Schema.Boolean,
  poiPanelOpen: Schema.Boolean,
  poiMode: PoiModeSchema,
  poiDensity: PoiDensitySchema,
  poiCategories: PoiCategoriesSchema,
  scrollFollowPaused: Schema.Boolean,
  resumeFollow: Schema.Number,
  provider: MapProviderSchema,
});

export const StreetMapMountArgs = Schema.Struct({
  trip: TripData,
  selectedId: Schema.String,
  scopeId: Schema.String,
  flights: Schema.Boolean,
  lat: Schema.NullOr(Schema.Number),
  lon: Schema.NullOr(Schema.Number),
  label: Schema.String,
  detour: Schema.optional(Schema.NullOr(StreetDetourSchema)),
  scrollDayId: Schema.optional(Schema.String),
  hoveredEntryId: Schema.optional(Schema.String),
  resumeFollow: Schema.optional(Schema.Number),
  zoomIn: Schema.Number,
  zoomOut: Schema.Number,
  fit: Schema.Number,
  fitFocus: Schema.Number,
  legendOpen: Schema.optional(Schema.Boolean),
  poiPanelOpen: Schema.optional(Schema.Boolean),
  poiMode: PoiModeSchema,
  poiDensity: PoiDensitySchema,
  poiCategories: PoiCategoriesSchema,
  pingMode: Schema.optional(Schema.Boolean),
  activePingId: Schema.optional(Schema.String),
  draftPing: Schema.optional(Schema.NullOr(DraftPingSchema)),
  peers: Schema.optional(Schema.Array(PeerCursorSchema)),
  followingClientId: Schema.optional(Schema.String),
});

export type PopupIcon = "close" | "street" | "external";

export const POPUP_ICON_PATHS: Record<PopupIcon, readonly string[]> = {
  close: ["M3.5 3.5l9 9", "M12.5 3.5l-9 9"],
  street: ["M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9", "M10.4 10.4L14 14"],
  external: ["M9 3h4v4", "M13 3L7.5 8.5", "M11 9.5V13H3V5h3.5"],
};

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

export interface MarkerRecord {
  readonly marker: Maplibre.Marker;
  readonly element: HTMLElement;
  readonly disc: HTMLElement;
  readonly label: HTMLSpanElement;
  group: ProjectedPinGroup;
  renderedSignature: string;
}
