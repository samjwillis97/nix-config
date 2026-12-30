import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";
import { Html } from "effect/ui/html";
import type * as Maplibre from "maplibre-gl";
import { bindPinMenu } from "./pinMenu.ts";
import { computeDayLabels } from "./dayLabels.ts";
import type { LatLon, MapCameraState, ProjectedLeg, ProjectedPin } from "./geo.ts";
import { shouldFitMapCamera } from "./geo.ts";
import {
  peekCachedLocationStatus,
  probeLocationStatus,
  rememberBasemapPoiForSave,
  rewriteAwsMapUrlToProxy,
  type MapProvider,
} from "./location.ts";
import { AREA_PALETTE, DAY_PALETTE, legColor, legDash, modeLabel } from "./mapsLinks.ts";
import { kindIconPrimitives, modeIconPrimitives, type IconPrimitive } from "./outline/icons.ts";
import type { Mode, Trip } from "./types.ts";
import {
  alignLonToReference,
  arcLatLngs,
  boundsFromLatLons,
  boundsToLngLatBounds,
  fitPaddingForWidth,
  getCachedMapProjection,
  popupMaxWidthForCanvas,
  validCoordinates,
  worldPointToLatLng,
} from "./street/camera.ts";
import {
  detourCandidateKeyFor,
  detourLinePoints,
  detourStopMarkers,
  emptyLegCollection,
  emptyLegLabelCollection,
  extractProposalGhostPins,
  groupProjectedPins,
  legEndpoints,
  legPopupContentKeyFor,
  legSelectionTargetId,
  legVisualFeatures,
  pinIsNearby,
  projectedPinLabel,
  resolveDerivedLegModes,
  stayMarkerOffset,
} from "./street/geometry.ts";
import {
  CLUSTER_ANCHOR_MIN_OFFSET,
  CLUSTER_COLLISION_GAP,
  CLUSTER_EXPAND_MAX_ZOOM,
  buildOverviewCityClusters,
  layoutOverviewClusterOffsets,
  shouldShowOverviewClusters,
  type CityCluster,
} from "./street/clusters.ts";
import { fillPinDisc, markerZOffset, pinGroupLabel } from "./street/markers.ts";
import {
  buildLegPopupContent as buildLegPopupDom,
  buildPlacePopupContent as buildPlacePopupDom,
  buildPoiPopupContent as buildPoiPopupDom,
  placePopupKeyFor,
} from "./street/popups.ts";
import {
  POI_CATEGORIES,
  POI_DENSITY_LABELS,
  allPoiCategories,
  applyPoiStyleToMap,
  extractClickedBasemapPoi,
  interactiveBasemapPoiLayers,
  loadPoiPreferences,
  poiCategoryIconPrimitives,
  resolveEffectivePoiCategories,
  resolveSmartPoiContext,
  savePoiPreferences,
  type ClickedBasemapPoi,
  type PoiDensity,
  type PoiPreferences,
  type RenderedFeatureLike,
} from "./street/poi.ts";
import {
  INITIAL_TILE_HEALTH,
  currentFinish,
  dashArrayForLayer,
  legVisualStyle,
  pinOpacity,
  styleUrlForFinish,
  themePaletteForFinish,
  tileFailed,
  tileLoaded,
} from "./street/style.ts";
import {
  PEER_POINTER_SVG_PATH,
  computeEdgeIndicator,
  type DraftPingCoords,
  type PeerCursor,
} from "./presence.ts";
import {
  ALL_FIT_MAX_ZOOM,
  AMAZON_LABEL_FONT,
  CLUSTER_MARKER_Z,
  COMPACT_ICON_SIZE,
  COMPACT_MAP_WIDTH,
  COORD_EPSILON,
  DASHED_MODES,
  DEFAULT_CENTER,
  DEFAULT_ZOOM,
  DETOUR_CASING_LAYER,
  DETOUR_CASING_OPACITY,
  DETOUR_CASING_WIDTH,
  DETOUR_DASH_LENGTH,
  DETOUR_GAP_LENGTH,
  DETOUR_LINE_LAYER,
  DETOUR_LINE_OPACITY,
  DETOUR_LINE_WIDTH,
  DETOUR_MARKER_BOX,
  DETOUR_MARKER_Z,
  DETOUR_SOURCE_ID,
  FLY_DURATION_MS,
  FOCUS_DURATION_MS,
  GHOST_DASH_ARRAY,
  HERE_ATTRIBUTION_URL,
  ICON_SIZE,
  IDEA_LABEL_FLIP_MARGIN,
  IDEA_LABEL_MIN_ZOOM,
  LABEL_FONT,
  LEGEND_ID,
  LEGEND_MODES,
  LEGS_CASING_LAYER,
  LEGS_HIT_LAYER,
  LEGS_LABELS_LAYER,
  LEGS_LINE_LAYER,
  LEGS_SOURCE_ID,
  LEG_DISTANCE_SEPARATOR,
  LEG_FIT_PADDING,
  LEG_HIT_COLOR,
  LEG_HIT_WEIGHT,
  LEG_INTERACTIVE_LAYERS,
  LEG_LABELS_SOURCE_ID,
  LEG_POPUP_SHELL_CLASS,
  MAP_LAYER_PROPERTY_DASH_KEY,
  MAP_LAYER_PROPERTY_LEG_ID,
  MAP_LAYER_PROPERTY_SORT_KEY,
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
  MARKER_HOVERED_Z,
  MOBILE_COMPACT_FIT_BREAKPOINT,
  OPENFREEMAP_URL,
  OPENMAPTILES_URL,
  OSM_COPYRIGHT_URL,
  OVERVIEW_ZOOM_THRESHOLD,
  POI_PANEL_ID,
  POI_POPUP_SHELL_CLASS,
  POPUP_COMPACT_BOTTOM_RATIO,
  POPUP_COMPACT_HEIGHT,
  POPUP_COMPACT_SIDE_PADDING,
  POPUP_COMPACT_SIDE_RATIO,
  POPUP_COMPACT_TOP_RATIO,
  POPUP_DOCK_GAP,
  POPUP_MIN_VISIBLE_HEIGHT,
  POPUP_OFFSET_PX,
  POPUP_PADDING_BOTTOM,
  POPUP_PADDING_SIDE,
  POPUP_PADDING_TOP,
  POPUP_PAN_EPSILON_PX,
  PROPOSAL_MARKER_BOX,
  PROPOSAL_MARKER_Z,
  RESERVED_BOTTOM,
  RESERVED_TOP,
  SCOPE_FIT_MAX_ZOOM,
  SCROLL_FOLLOW_MAX_ZOOM,
  SEARCH_ICON_SIZE,
  SEARCH_MARKER_Z,
  SEARCH_ZOOM,
  STREET_ZOOM,
  ZOOM_BUTTON_DURATION_MS,
  StreetMapEvents,
  StreetMapMessage,
  StreetMapModel,
  StreetMapMountArgs,
  StreetMapProps,
  type DetourMarkerParts,
  type DetourMarkerRecord,
  type FitTarget,
  type GeoFeatureCollection,
  type GeoLineString,
  type MapLibreLib,
  type MarkerRecord,
  type ProjectedPinGroup,
  type ProposalMarkerRecord,
  type StreetDetour,
  type StreetDetourStopMarker,
  type StreetLegCollections,
  type StreetProposalGhostPin,
  type ViewBounds,
} from "./street/types.ts";

// Re-export pure helpers and schemas for consumers and tests.
export { GHOST_OPACITY, OUT_OF_SCOPE_OPACITY, TILE_ERROR_THRESHOLD } from "./street/types.ts";
export {
  alignLonToReference,
  arcLatLngs,
  directionsUrl,
  validCoordinates,
  worldPointToLatLng,
} from "./street/camera.ts";
export {
  INITIAL_TILE_HEALTH,
  legVisualStyle,
  pinOpacity,
  tileFailed,
  tileLoaded,
} from "./street/style.ts";
export {
  describeProjectedPin,
  describeStop,
  groupMapStops,
  groupProjectedPins,
  resolveDerivedLegModes,
  stayMarkerOffset,
} from "./street/geometry.ts";

let runtimePromise: Promise<MapLibreLib> | null = null;

// Load MapLibre, its CSS and the street styles together on first mount so views stay testable without a DOM.
function loadMapLibre(): Promise<MapLibreLib> {
  if (runtimePromise === null) {
    runtimePromise = Promise.all([
      import("maplibre-gl"),
      import("maplibre-gl/dist/maplibre-gl.css"),
      import("./street.css"),
    ])
      .then(([module]) => {
        const loaded = module as unknown as { default?: MapLibreLib };
        return loaded.default ?? (module as unknown as MapLibreLib);
      })
      .catch((error: unknown) => {
        runtimePromise = null;
        throw error;
      });
  }
  return runtimePromise;
}

const StreetMapMount = Mount.makeStream(
  "StreetMap",
  { args: StreetMapMountArgs },
  (node: HTMLElement, initialArgs, changes) =>
    Stream.callback<StreetMapMessage>((queue) =>
      Effect.gen(function* () {
        const loaded = yield* Effect.tryPromise(() => loadMapLibre()).pipe(
          Effect.orElseSucceed(() => null),
        );
        if (loaded === null) {
          Queue.offerUnsafe(queue, StreetMapMessage.Offline());
          return;
        }
        const Api: MapLibreLib = loaded;
        const doc = node.ownerDocument;
        const win = doc.defaultView;
        let disposed = false;
        let offlineEmitted = false;
        let tileHealth = INITIAL_TILE_HEALTH;
        let styleLoaded = false;
        const cachedStatus = peekCachedLocationStatus();
        let activeProvider: MapProvider =
          cachedStatus?.enabled === true ? "amazon-location" : "openfreemap";
        let activeStyleUrl = styleUrlForFinish(currentFinish(doc), activeProvider);
        let routeLayersInstalled = false;
        let lastZoomIn = initialArgs.zoomIn;
        let lastZoomOut = initialArgs.zoomOut;
        let lastFit = initialArgs.fit;
        let lastFitFocus = initialArgs.fitFocus;
        let lastResumeFollow = initialArgs.resumeFollow ?? 0;
        let cameraState: MapCameraState | null = null;
        let pins: ProjectedPin[] = [];
        let pinGroups: ProjectedPinGroup[] = [];
        let clusters: CityCluster[] = [];
        let clustersActive = false;
        let lastClusterLayoutKey = "";
        let entryModeById = new Map<string, Mode>();
        let visibleLegs: readonly ProjectedLeg[] = [];
        let legCollections: StreetLegCollections = {
          legs: emptyLegCollection(),
          labels: emptyLegLabelCollection(),
        };
        let currentDetour: StreetDetour | null = null;
        let lastDetourKey = "";
        let detourBounds: ViewBounds | null = null;
        let detourMarkers: DetourMarkerRecord[] = [];
        let proposalMarkers: ProposalMarkerRecord[] = [];
        let pingMarkers: Array<{
          key: string;
          marker: Maplibre.Marker;
          element: HTMLButtonElement;
          lat: number;
          lon: number;
          signature: string;
        }> = [];
        let currentTrip: Trip = initialArgs.trip;
        let currentActivePingId = initialArgs.activePingId ?? "";
        let currentDraftPing: DraftPingCoords | null = initialArgs.draftPing ?? null;
        let lastAnchorKey = "";
        let draftPingMarker: {
          marker: Maplibre.Marker;
          element: HTMLDivElement;
          lat: number;
          lon: number;
        } | null = null;
        let currentPeers: readonly PeerCursor[] = initialArgs.peers ?? [];
        let currentFollowingId = initialArgs.followingClientId ?? "";
        let lastFollowedKey = "";
        let lastCursorEmitAt = 0;
        const peerLayer = doc.createElement("div");
        peerLayer.className = "wb-peer-layer";
        peerLayer.setAttribute("aria-hidden", "false");
        node.append(peerLayer);
        const peerElements = new Map<
          string,
          {
            cursor: HTMLDivElement;
            tag: HTMLSpanElement;
            whisper: HTMLDivElement;
            edge: HTMLButtonElement;
            edgeAvatar: HTMLSpanElement;
            edgeText: HTMLSpanElement;
            signature: string;
          }
        >();
        let currentPingMode = initialArgs.pingMode === true;
        const markerRecords = new Map<string, MarkerRecord>();
        interface ClusterMarkerRecord {
          readonly marker: Maplibre.Marker;
          readonly element: HTMLButtonElement;
          readonly anchorMarker: Maplibre.Marker;
          readonly anchorElement: HTMLSpanElement;
          readonly dot: HTMLSpanElement;
          readonly city: HTMLSpanElement;
          readonly range: HTMLSpanElement;
          readonly stayDot: HTMLSpanElement;
          cluster: CityCluster;
          renderedSignature: string;
          lastOffsetX: number;
          lastOffsetY: number;
        }
        const clusterMarkers = new Map<string, ClusterMarkerRecord>();
        let allBounds: ViewBounds | null = null;
        let scopeBounds: ViewBounds | null = null;
        let lastPinSize = 0;
        let popup: Maplibre.Popup | null = null;
        let popupOpen = false;
        let popupKey = "";
        let popupLatLngKey = "";
        let legPopup: Maplibre.Popup | null = null;
        let legPopupOpen = false;
        let legPopupContentKey = "";
        let legPopupSelectedId = "";
        let poiPopup: Maplibre.Popup | null = null;
        let poiPopupOpen = false;
        let activeLegId = "";
        let hoveredLegId = "";
        let hoveringLeg = false;
        let hoveringPoi = false;
        let lastPoiHoverCheckAt = 0;
        let currentPoiPrefs: PoiPreferences = {
          mode: initialArgs.poiMode,
          density: initialArgs.poiDensity,
          categories: { ...initialArgs.poiCategories },
        };
        let lastPoiSignature = "";
        let currentScrollDayId = initialArgs.scrollDayId ?? "";
        let lastScrollDayId = currentScrollDayId;
        let hoveredEntryId = initialArgs.hoveredEntryId ?? "";
        let scrollFollowPaused = false;
        let lastPopupPinId = "";
        let lastSelectedId = "";
        let lastScopeId = "";
        let lastLegendOpen = initialArgs.legendOpen === true;
        let lastPoiPanelOpen = initialArgs.poiPanelOpen === true;
        let suppressedPopupSelection = "";
        let pendingFitTarget: FitTarget = "all";
        let lastFitTarget: FitTarget = "all";
        let cameraDirty = false;
        let reFitOnStyleLoad = false;
        let resizeFitTimer: ReturnType<typeof setTimeout> | null = null;
        let amazonRecoveryTimer: ReturnType<typeof setTimeout> | null = null;
        let pendingSearchFly: LatLon | null = null;
        let popupPanFrame = 0;
        let pendingPopupClamp = false;
        let searchMarker: Maplibre.Marker | null = null;
        let searchMarkerElement: HTMLElement | null = null;
        let searchLabelElement: HTMLSpanElement | null = null;
        let searchCoords: LatLon | null = null;
        let searchCoordKey = "";
        let searchLabel = "";
        let observer: ResizeObserver | null = null;
        let themeObserver: MutationObserver | null = null;

        const offer = (message: StreetMapMessage): void => {
          if (!disposed) {
            Queue.offerUnsafe(queue, message);
          }
        };
        const emitOffline = (): void => {
          if (disposed || offlineEmitted) {
            return;
          }
          offlineEmitted = true;
          offer(StreetMapMessage.Offline());
        };
        const reducedMotion = (): boolean =>
          win?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;
        const hasUsableSize = (): boolean => node.clientWidth > 0 && node.clientHeight > 0;

        if (win?.navigator?.onLine === false) {
          emitOffline();
          return;
        }

        let map: Maplibre.Map;
        try {
          map = new Api.Map({
            container: node,
            style: activeStyleUrl,
            transformRequest: (url) => ({
              url: rewriteAwsMapUrlToProxy(url),
            }),
            center: DEFAULT_CENTER,
            zoom: DEFAULT_ZOOM,
            minZoom: MAP_MIN_ZOOM,
            maxZoom: MAP_MAX_ZOOM,
            maxPitch: 0,
            attributionControl: false,
            maplibreLogo: false,
            dragRotate: false,
            pitchWithRotate: false,
            touchPitch: false,
            boxZoom: false,
            scrollZoom: true,
            dragPan: true,
            touchZoomRotate: true,
            doubleClickZoom: true,
            keyboard: true,
            renderWorldCopies: true,
            maxTileCacheZoomLevels: 8,
            fadeDuration: 160,
          });
          map.addControl(new Api.ScaleControl({ maxWidth: 96, unit: "metric" }), "bottom-right");
        } catch {
          emitOffline();
          return;
        }

        if (activeProvider === "amazon-location") {
          offer(StreetMapMessage.MapProviderChanged({ provider: activeProvider }));
        } else if (cachedStatus === null) {
          // Probe in the background so initial MapLibre mount never blocks on a network RTT.
          void probeLocationStatus().then((status) => {
            if (
              disposed ||
              offlineEmitted ||
              !status.enabled ||
              activeProvider === "amazon-location"
            ) {
              return;
            }
            activeProvider = "amazon-location";
            activeStyleUrl = styleUrlForFinish(currentFinish(doc), "amazon-location");
            tileHealth = INITIAL_TILE_HEALTH;
            styleLoaded = false;
            routeLayersInstalled = false;
            reFitOnStyleLoad = true;
            offer(StreetMapMessage.MapProviderChanged({ provider: "amazon-location" }));
            try {
              map.setStyle(activeStyleUrl, { diff: false });
            } catch {
              reFitOnStyleLoad = false;
              fallbackToOpenFreeMap();
            }
          });
        }

        const AMAZON_TILE_ERROR_THRESHOLD = 8;
        const AMAZON_RECOVERY_DELAY_MS = 60_000;

        const clearAmazonRecoveryTimer = (): void => {
          if (amazonRecoveryTimer !== null) {
            clearTimeout(amazonRecoveryTimer);
            amazonRecoveryTimer = null;
          }
        };

        const scheduleAmazonRecovery = (): void => {
          if (disposed || amazonRecoveryTimer !== null) {
            return;
          }
          amazonRecoveryTimer = setTimeout(() => {
            amazonRecoveryTimer = null;
            if (disposed || offlineEmitted || activeProvider !== "openfreemap") {
              return;
            }
            void fetch("/api/location/status", {
              headers: { accept: "application/json" },
            })
              .then(async (response) => {
                if (!response.ok) {
                  return;
                }
                const payload = (await response.json()) as { enabled?: unknown };
                if (
                  disposed ||
                  offlineEmitted ||
                  payload.enabled !== true ||
                  activeProvider === "amazon-location"
                ) {
                  return;
                }
                activeProvider = "amazon-location";
                activeStyleUrl = styleUrlForFinish(currentFinish(doc), "amazon-location");
                tileHealth = INITIAL_TILE_HEALTH;
                styleLoaded = false;
                routeLayersInstalled = false;
                offer(StreetMapMessage.MapProviderChanged({ provider: "amazon-location" }));
                try {
                  map.setStyle(activeStyleUrl, { diff: false });
                } catch {
                  fallbackToOpenFreeMap(false);
                }
              })
              .catch(() => {
                // Stay on OpenFreeMap if status probe fails.
              });
          }, AMAZON_RECOVERY_DELAY_MS);
        };

        // Degrade gracefully from Amazon Location (e.g. daily budget reached) to
        // OpenFreeMap before falling back all the way to the offline SVG atlas.
        const fallbackToOpenFreeMap = (allowRecovery = true): boolean => {
          if (disposed || activeProvider !== "amazon-location") {
            return false;
          }
          activeProvider = "openfreemap";
          activeStyleUrl = styleUrlForFinish(currentFinish(doc), "openfreemap");
          tileHealth = INITIAL_TILE_HEALTH;
          styleLoaded = false;
          routeLayersInstalled = false;
          offer(StreetMapMessage.MapProviderChanged({ provider: "openfreemap" }));
          if (allowRecovery) {
            scheduleAmazonRecovery();
          } else {
            clearAmazonRecoveryTimer();
          }
          try {
            map.setStyle(activeStyleUrl, { diff: false });
            return true;
          } catch {
            return false;
          }
        };

        const handleMapError = (event: Maplibre.ErrorEvent): void => {
          if (disposed) {
            return;
          }
          const error = event.error as (Error & { url?: string; status?: number }) | undefined;
          const message = error?.message ?? "";
          const url = error?.url ?? "";
          const status = typeof error?.status === "number" ? error.status : 0;
          // Ignore optional glyph errors, cancelled zoom/pan requests, and single missing tiles.
          if (
            /glyph/i.test(message) ||
            url.includes("/fonts/") ||
            url.includes("/glyphs/") ||
            error?.name === "AbortError" ||
            /\babort/i.test(message) ||
            status === 404
          ) {
            return;
          }
          // Daily budget cap or proxy unavailable -> fall back cleanly without tight retry loops.
          if (activeProvider === "amazon-location" && status === 503) {
            fallbackToOpenFreeMap(false);
            return;
          }
          if (
            !styleLoaded &&
            (url.includes("/styles/") ||
              /style/i.test(message) ||
              /Failed to fetch|NetworkError|AJAXError/i.test(message))
          ) {
            if (!fallbackToOpenFreeMap(status !== 503)) {
              emitOffline();
            }
            return;
          }
          const threshold =
            activeProvider === "amazon-location" ? AMAZON_TILE_ERROR_THRESHOLD : undefined;
          const outcome = tileFailed(tileHealth, threshold);
          tileHealth = outcome.state;
          if (outcome.offline) {
            if (!fallbackToOpenFreeMap(true)) {
              emitOffline();
            }
          }
        };
        const syncPoiStyling = (force = false): void => {
          if (disposed || !styleLoaded) {
            return;
          }
          const finish = currentFinish(doc);
          const smartContext = resolveSmartPoiContext(currentTrip, lastScopeId, lastSelectedId);
          const effective = resolveEffectivePoiCategories(currentPoiPrefs, smartContext);
          const signature = JSON.stringify([
            activeProvider,
            finish,
            currentPoiPrefs.density,
            effective,
          ]);
          if (!force && signature === lastPoiSignature) {
            return;
          }
          lastPoiSignature = signature;
          applyPoiStyleToMap(map, effective, currentPoiPrefs.density, finish, activeProvider);
        };

        const handleMapLoad = (): void => {
          styleLoaded = true;
          tileHealth = tileLoaded();
          installRouteLayers();
          syncPoiStyling(true);
        };
        const handleStyleLoad = (): void => {
          styleLoaded = true;
          boostDarkOverviewBasemap();
          installRouteLayers();
          syncPoiStyling(true);
          if (reFitOnStyleLoad) {
            reFitOnStyleLoad = false;
            refitCurrentTarget(false);
          }
        };
        const handleStyleImageMissing = (event: { id: string }): void => {
          if (disposed || event.id === "" || map.hasImage(event.id)) {
            return;
          }
          // Register a transparent pixel for optional basemap sprites (e.g. circle-11) to avoid console warnings.
          map.addImage(event.id, {
            width: 1,
            height: 1,
            data: new Uint8Array([0, 0, 0, 0]),
          });
        };
        const handleIdle = (): void => {
          tileHealth = tileLoaded();
        };

        const addLineLayer = (
          layerId: string,
          filter: Maplibre.FilterSpecification,
          dash?: number[],
        ): void => {
          if (map.getLayer(layerId) !== undefined) {
            return;
          }
          const paint: Record<string, unknown> = {
            "line-color": ["get", "color"],
            "line-opacity": ["get", "opacity"],
            "line-width": [
              "+",
              ["get", "weight"],
              ["case", ["==", ["get", "active"], 1], 1.8, ["==", ["get", "hovered"], 1], 1, 0],
            ],
          };
          if (dash !== undefined) {
            paint["line-dasharray"] = dash;
          }
          map.addLayer({
            id: layerId,
            type: "line",
            source: LEGS_SOURCE_ID,
            filter,
            layout: {
              "line-cap": "round",
              "line-join": "round",
            },
            paint,
          } as unknown as Maplibre.LineLayerSpecification);
        };

        function installRouteLayers(): void {
          if (disposed) {
            return;
          }
          const palette = themePaletteForFinish(currentFinish(doc));
          try {
            if (map.getSource(LEGS_SOURCE_ID) === undefined) {
              map.addSource(LEGS_SOURCE_ID, {
                type: "geojson",
                data: legCollections.legs,
              });
            }
            if (map.getSource(LEG_LABELS_SOURCE_ID) === undefined) {
              map.addSource(LEG_LABELS_SOURCE_ID, {
                type: "geojson",
                data: legCollections.labels,
              });
            }
            if (map.getSource(DETOUR_SOURCE_ID) === undefined) {
              map.addSource(DETOUR_SOURCE_ID, {
                type: "geojson",
                data: buildDetourCollection(),
              });
            }
            if (map.getLayer(LEGS_CASING_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_CASING_LAYER,
                type: "line",
                source: LEGS_SOURCE_ID,
                filter: ["==", ["get", "showCasing"], 1],
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.casingColor,
                  "line-opacity": 0.86,
                  "line-width": [
                    "+",
                    ["get", "weight"],
                    [
                      "case",
                      ["==", ["get", "active"], 1],
                      5,
                      ["==", ["get", "hovered"], 1],
                      4,
                      3.2,
                    ],
                  ],
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            addLineLayer(LEGS_LINE_LAYER, ["==", ["get", MAP_LAYER_PROPERTY_DASH_KEY], "solid"]);
            for (const mode of DASHED_MODES) {
              const dash = legDash(mode) ?? "6 6";
              const baseStyle = legVisualStyle({
                mode,
                ghost: false,
                inScope: true,
              });
              addLineLayer(
                `${LEGS_LINE_LAYER}-${mode}`,
                ["==", ["get", MAP_LAYER_PROPERTY_DASH_KEY], mode],
                dashArrayForLayer(dash, baseStyle.weight),
              );
            }
            addLineLayer(
              `${LEGS_LINE_LAYER}-ghost`,
              ["==", ["get", MAP_LAYER_PROPERTY_DASH_KEY], "ghost"],
              dashArrayForLayer(GHOST_DASH_ARRAY, 2),
            );
            if (map.getLayer(DETOUR_CASING_LAYER) === undefined) {
              map.addLayer({
                id: DETOUR_CASING_LAYER,
                type: "line",
                source: DETOUR_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.casingColor,
                  "line-opacity": DETOUR_CASING_OPACITY,
                  "line-width": DETOUR_CASING_WIDTH,
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(DETOUR_LINE_LAYER) === undefined) {
              map.addLayer({
                id: DETOUR_LINE_LAYER,
                type: "line",
                source: DETOUR_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": palette.detourColor,
                  "line-opacity": DETOUR_LINE_OPACITY,
                  "line-width": DETOUR_LINE_WIDTH,
                  "line-dasharray": [
                    DETOUR_DASH_LENGTH / DETOUR_LINE_WIDTH,
                    DETOUR_GAP_LENGTH / DETOUR_LINE_WIDTH,
                  ],
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(LEGS_HIT_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_HIT_LAYER,
                type: "line",
                source: LEGS_SOURCE_ID,
                layout: {
                  "line-cap": "round",
                  "line-join": "round",
                },
                paint: {
                  "line-color": LEG_HIT_COLOR,
                  "line-opacity": 0,
                  "line-width": LEG_HIT_WEIGHT,
                },
              } as unknown as Maplibre.LineLayerSpecification);
            }
            if (map.getLayer(LEGS_LABELS_LAYER) === undefined) {
              map.addLayer({
                id: LEGS_LABELS_LAYER,
                type: "symbol",
                source: LEG_LABELS_SOURCE_ID,
                minzoom: 5.5,
                layout: {
                  "text-field": ["get", "label"],
                  "text-font":
                    activeProvider === "amazon-location" ? AMAZON_LABEL_FONT : LABEL_FONT,
                  "text-size": 11.5,
                  "text-allow-overlap": false,
                  "text-overlap": "never",
                  "text-ignore-placement": false,
                  "text-optional": true,
                  "text-padding": 10,
                  "text-max-width": 12,
                  "symbol-sort-key": ["get", MAP_LAYER_PROPERTY_SORT_KEY],
                },
                paint: {
                  "text-color": palette.labelTextColor,
                  "text-halo-color": palette.labelHaloColor,
                  "text-halo-width": 2.5,
                  "text-halo-blur": 0,
                  "text-opacity": ["get", "opacity"],
                },
              } as unknown as Maplibre.SymbolLayerSpecification);
            }
            routeLayersInstalled = true;
            publishLegData();
            publishDetourData();
          } catch {
            emitOffline();
          }
        }

        function buildDetourCollection(): GeoFeatureCollection<GeoLineString> {
          if (currentDetour === null) {
            return { type: "FeatureCollection", features: [] };
          }
          const points = detourLinePoints(currentDetour, map.getCenter().lng);
          if (points === null) {
            return { type: "FeatureCollection", features: [] };
          }
          return {
            type: "FeatureCollection",
            features: [
              {
                type: "Feature",
                geometry: {
                  type: "LineString",
                  coordinates: points.map((point): [number, number] => [point.lon, point.lat]),
                },
                properties: {},
              },
            ],
          };
        }

        function publishDetourData(): void {
          if (!routeLayersInstalled) {
            return;
          }
          const detourSource = map.getSource(DETOUR_SOURCE_ID) as
            | Maplibre.GeoJSONSource
            | undefined;
          if (detourSource !== undefined) {
            detourSource.setData(buildDetourCollection());
          }
        }

        // Slightly lift land, boundary, and label contrast on OpenFreeMap Dark so continents stay legible at overview zoom.
        function boostDarkOverviewBasemap(): void {
          if (disposed || currentFinish(doc) !== "dark") {
            return;
          }
          try {
            const style = map.getStyle();
            for (const layer of style?.layers ?? []) {
              const id = layer.id;
              if (layer.type === "background") {
                map.setPaintProperty(id, "background-color", "#141820");
              } else if (layer.type === "fill" && id === "water") {
                map.setPaintProperty(id, "fill-color", "#0c111a");
              } else if (layer.type === "line" && /boundary/i.test(id)) {
                map.setPaintProperty(id, "line-color", "#435066");
                map.setPaintProperty(id, "line-opacity", 0.72);
              } else if (layer.type === "line" && /rail/i.test(id)) {
                map.setPaintProperty(id, "line-color", "#1c2330");
                map.setPaintProperty(id, "line-opacity", 0.24);
              } else if (
                layer.type === "symbol" &&
                /label_country|label_city|place_country|place_city|continent/i.test(id)
              ) {
                map.setPaintProperty(id, "text-color", "#d8dfeb");
                map.setPaintProperty(id, "text-halo-color", "#0e1118");
                map.setPaintProperty(id, "text-halo-width", 1.5);
              }
            }
          } catch {
            /* optional basemap style tweak */
          }
        }

        const isScrollFollowActive = (): boolean =>
          lastScopeId === "" &&
          currentScrollDayId !== "" &&
          !scrollFollowPaused &&
          currentDetour === null;

        const publishLegData = (): void => {
          legCollections = legVisualFeatures(
            visibleLegs,
            activeLegId,
            hoveredLegId,
            currentFinish(doc),
            isScrollFollowActive() ? currentScrollDayId : "",
          );
          if (!routeLayersInstalled) {
            return;
          }
          const legSource = map.getSource(LEGS_SOURCE_ID) as Maplibre.GeoJSONSource | undefined;
          if (legSource !== undefined) {
            legSource.setData(legCollections.legs);
          }
          const labelSource = map.getSource(LEG_LABELS_SOURCE_ID) as
            | Maplibre.GeoJSONSource
            | undefined;
          if (labelSource !== undefined) {
            labelSource.setData(legCollections.labels);
          }
        };

        const updateZoomClass = (): void => {
          const zoom = map.getZoom();
          node.classList.toggle("street-map--zoomed-out", zoom < IDEA_LABEL_MIN_ZOOM);
          node.classList.toggle("street-map--overview", zoom < OVERVIEW_ZOOM_THRESHOLD);
        };

        const clearClusterMarkers = (): void => {
          for (const record of clusterMarkers.values()) {
            record.marker.remove();
            record.anchorMarker.remove();
          }
          clusterMarkers.clear();
          lastClusterLayoutKey = "";
        };

        const estimateClusterPillSize = (
          cluster: CityCluster,
        ): { width: number; height: number } => {
          const textLen =
            cluster.city.length + (cluster.stopRange !== "" ? cluster.stopRange.length + 1 : 0);
          const stayExtra = cluster.stayCount > 0 ? 10 : 0;
          return {
            width: Math.max(48, Math.round(32 + textLen * 6.2 + stayExtra)),
            height: 22,
          };
        };

        const relayoutClusterOffsets = (force = false): void => {
          if (!clustersActive || clusterMarkers.size === 0 || !hasUsableSize()) {
            return;
          }
          const zoomBucket = Math.round(map.getZoom() * 20);
          const referenceLon = map.getCenter().lng;
          const items = clusters
            .map((cluster) => {
              const record = clusterMarkers.get(cluster.id);
              if (record === undefined) {
                return null;
              }
              const alignedLon = alignLonToReference(cluster.lon, referenceLon);
              const projected = map.project([alignedLon, cluster.lat]);
              const estimated = estimateClusterPillSize(cluster);
              const width =
                record.element.offsetWidth > 0 ? record.element.offsetWidth : estimated.width;
              const height =
                record.element.offsetHeight > 0 ? record.element.offsetHeight : estimated.height;
              return { id: cluster.id, x: projected.x, y: projected.y, width, height };
            })
            .filter((item): item is NonNullable<typeof item> => item !== null);
          const isCompactMobile = node.clientWidth <= MOBILE_COMPACT_FIT_BREAKPOINT;
          const layoutKey = isCompactMobile
            ? `${zoomBucket}|w${node.clientWidth}|${items.map((item) => `${item.id}:${Math.round(item.x / 8)}:${item.width}x${item.height}`).join(",")}`
            : `${zoomBucket}|${items.map((item) => `${item.id}:${item.width}x${item.height}`).join(",")}`;
          if (!force && layoutKey === lastClusterLayoutKey) {
            return;
          }
          lastClusterLayoutKey = layoutKey;
          const offsets = layoutOverviewClusterOffsets(
            items,
            CLUSTER_COLLISION_GAP,
            isCompactMobile ? { minX: 8, maxX: Math.max(8, node.clientWidth - 8) } : undefined,
          );
          for (const { id, dx, dy } of offsets) {
            const record = clusterMarkers.get(id);
            if (record === undefined) {
              continue;
            }
            if (record.lastOffsetX !== dx || record.lastOffsetY !== dy) {
              record.marker.setOffset([dx, dy]);
              record.lastOffsetX = dx;
              record.lastOffsetY = dy;
            }
            const displaced = Math.hypot(dx, dy) > CLUSTER_ANCHOR_MIN_OFFSET;
            record.anchorElement.hidden = !displaced;
          }
        };

        const resolveVisibleMapPadding = (
          base: { top: number; left: number; bottom: number; right: number } = {
            top: POPUP_PADDING_TOP,
            left: POPUP_PADDING_SIDE,
            bottom: POPUP_PADDING_BOTTOM,
            right: POPUP_PADDING_SIDE,
          },
        ): { top: number; left: number; bottom: number; right: number } => {
          let { top, left, bottom, right } = base;
          const mapRect = node.getBoundingClientRect();
          if (mapRect.width <= 0 || mapRect.height <= 0) {
            return { top, left, bottom, right };
          }
          const isMobileSheet = node.clientWidth <= 800;
          // Account for the floating Itinerary/workspace drawer (in any tab, not just .wb-doc-pane)
          // and any open left drawer (e.g. MaybePanel) so zoomed locations never land behind them.
          const overlays = doc.querySelectorAll<HTMLElement>(
            ".wb-workspace:not(.is-peek), .wb-maybe",
          );
          for (const overlay of overlays) {
            const overlayRect = overlay.getBoundingClientRect();
            if (overlayRect.width <= 0 || overlayRect.height <= 0) {
              continue;
            }
            if (isMobileSheet && overlayRect.height > 80 && overlayRect.top < mapRect.bottom) {
              const overlapBottom = Math.round(mapRect.bottom - overlayRect.top);
              bottom = Math.max(
                bottom,
                Math.min(Math.round(mapRect.height * 0.56), overlapBottom + 20),
              );
            } else if (
              !isMobileSheet &&
              overlayRect.height > 120 &&
              overlayRect.right > mapRect.left &&
              overlayRect.left < mapRect.right
            ) {
              const overlapLeft = Math.round(overlayRect.right - mapRect.left);
              left = Math.max(left, Math.min(Math.round(mapRect.width * 0.62), overlapLeft + 28));
            }
          }
          if (!isMobileSheet) {
            top = Math.max(top, 84);
          }
          return { top, left, bottom, right };
        };

        const visibleViewportCenter = (): Maplibre.LngLatLike | undefined => {
          if (!hasUsableSize()) {
            return undefined;
          }
          const pad = resolveVisibleMapPadding();
          const x = pad.left + Math.max(0, node.clientWidth - pad.left - pad.right) / 2;
          const y = pad.top + Math.max(0, node.clientHeight - pad.top - pad.bottom) / 2;
          return map.unproject([x, y]);
        };

        const resolveGlassPadding = (
          base: ReturnType<typeof fitPaddingForWidth>,
        ): { top: number; left: number; bottom: number; right: number } =>
          resolveVisibleMapPadding({
            top: base.topLeft[1],
            left: base.topLeft[0],
            bottom: base.bottomRight[1],
            right: base.bottomRight[0],
          });

        const fitToClusterBounds = (cluster: CityCluster): void => {
          if (disposed || !hasUsableSize()) {
            return;
          }
          pauseScrollFollow();
          cameraDirty = true;
          const padding = resolveGlassPadding(
            fitPaddingForWidth(node.clientWidth, node.clientHeight),
          );
          pendingPopupClamp = true;
          map.fitBounds(cluster.bounds, {
            padding,
            maxZoom: CLUSTER_EXPAND_MAX_ZOOM,
            duration: reducedMotion() ? 0 : FOCUS_DURATION_MS,
          });
        };

        const applyClusterElementState = (
          record: ClusterMarkerRecord,
          cluster: CityCluster,
        ): void => {
          const hovered = hoveredEntryId !== "" && cluster.entryIds.includes(hoveredEntryId);
          const signature = JSON.stringify([
            cluster.label,
            cluster.color,
            cluster.stayCount > 0,
            hovered,
          ]);
          if (record.renderedSignature === signature) {
            return;
          }
          record.renderedSignature = signature;
          record.dot.style.backgroundColor = cluster.color;
          record.anchorElement.style.backgroundColor = cluster.color;
          record.city.textContent = cluster.city;
          record.range.textContent = cluster.stopRange;
          record.range.hidden = cluster.stopRange === "";
          record.stayDot.hidden = cluster.stayCount === 0;
          record.element.classList.toggle("street-cluster-pill--hovered", hovered);
          record.element.style.zIndex = String(hovered ? MARKER_HOVERED_Z : CLUSTER_MARKER_Z);
          const stayNote =
            cluster.stayCount > 0
              ? `, ${cluster.stayCount} ${cluster.stayCount === 1 ? "stay" : "stays"}`
              : "";
          const ariaLabel =
            cluster.stopRange !== ""
              ? `${cluster.city}, stops ${cluster.stopRange}${stayNote}. Zoom to explore.`
              : `${cluster.city}${stayNote}. Zoom to explore.`;
          record.element.setAttribute("aria-label", ariaLabel);
          record.element.setAttribute("title", cluster.label);
        };

        const syncClusterMarkers = (): void => {
          const nextIds = new Set(clusters.map((cluster) => cluster.id));
          for (const [id, record] of clusterMarkers) {
            if (!nextIds.has(id)) {
              record.marker.remove();
              record.anchorMarker.remove();
              clusterMarkers.delete(id);
            }
          }
          const referenceLon = map.getCenter().lng;
          for (const cluster of clusters) {
            const alignedLon = alignLonToReference(cluster.lon, referenceLon);
            const existing = clusterMarkers.get(cluster.id);
            if (existing !== undefined) {
              existing.cluster = cluster;
              const current = existing.marker.getLngLat();
              if (
                Math.abs(current.lat - cluster.lat) > COORD_EPSILON ||
                Math.abs(current.lng - alignedLon) > COORD_EPSILON
              ) {
                existing.marker.setLngLat([alignedLon, cluster.lat]);
                existing.anchorMarker.setLngLat([alignedLon, cluster.lat]);
              }
              applyClusterElementState(existing, cluster);
              continue;
            }
            const anchorElement = doc.createElement("span");
            anchorElement.className = "street-cluster-anchor";
            anchorElement.style.zIndex = String(CLUSTER_MARKER_Z - 1);
            anchorElement.style.backgroundColor = cluster.color;
            anchorElement.setAttribute("aria-hidden", "true");
            anchorElement.hidden = true;
            const anchorMarker = new Api.Marker({
              element: anchorElement,
              anchor: "center",
              subpixelPositioning: true,
            })
              .setLngLat([alignedLon, cluster.lat])
              .addTo(map);
            const element = doc.createElement("button");
            element.type = "button";
            element.className = "street-cluster-marker street-cluster-pill";
            element.style.zIndex = String(CLUSTER_MARKER_Z);
            const dot = doc.createElement("span");
            dot.className = "street-cluster-pill__dot";
            dot.setAttribute("aria-hidden", "true");
            const city = doc.createElement("span");
            city.className = "street-cluster-pill__city";
            const range = doc.createElement("span");
            range.className = "street-cluster-pill__range";
            const stayDot = doc.createElement("span");
            stayDot.className = "street-cluster-pill__stay-dot";
            stayDot.setAttribute("aria-hidden", "true");
            element.append(dot, city, range, stayDot);
            const marker = new Api.Marker({
              element,
              anchor: "center",
              subpixelPositioning: true,
            })
              .setLngLat([alignedLon, cluster.lat])
              .addTo(map);
            const record: ClusterMarkerRecord = {
              marker,
              element,
              anchorMarker,
              anchorElement,
              dot,
              city,
              range,
              stayDot,
              cluster,
              renderedSignature: "",
              lastOffsetX: Number.NaN,
              lastOffsetY: Number.NaN,
            };
            element.addEventListener("click", (event) => {
              event.stopPropagation();
              fitToClusterBounds(record.cluster);
            });
            applyClusterElementState(record, cluster);
            clusterMarkers.set(cluster.id, record);
          }
          relayoutClusterOffsets();
        };

        const updateClusterMode = (): void => {
          const nextActive =
            currentDetour === null &&
            shouldShowOverviewClusters(lastScopeId, map.getZoom(), pins.length, clusters.length);
          clustersActive = nextActive;
          node.classList.toggle("street-map--clustered", nextActive);
          if (nextActive) {
            syncClusterMarkers();
          } else if (clusterMarkers.size > 0) {
            clearClusterMarkers();
          }
        };

        const refreshMarkerHoverAndScrollState = (): void => {
          const focusedScope = lastScopeId !== "";
          const compact = node.clientWidth > 0 && node.clientWidth <= COMPACT_MAP_WIDTH;
          const pinSize = compact ? COMPACT_ICON_SIZE : ICON_SIZE;
          for (const record of markerRecords.values()) {
            const offset = stayMarkerOffset(record.group, pinGroups, compact);
            applyMarkerElementState(record, record.group, pinSize, focusedScope, offset);
          }
          if (clustersActive) {
            for (const record of clusterMarkers.values()) {
              applyClusterElementState(record, record.cluster);
            }
          }
        };

        const pauseScrollFollow = (): void => {
          if (scrollFollowPaused || currentScrollDayId === "" || lastScopeId !== "") {
            return;
          }
          scrollFollowPaused = true;
          offer(StreetMapMessage.SetScrollFollowPaused({ paused: true }));
          publishLegData();
          refreshMarkerHoverAndScrollState();
        };

        const scrollDayBounds = (dayId: string): ViewBounds | null => {
          if (dayId === "") {
            return null;
          }
          const primaryPins = pins.filter(
            (pin) => pin.dayId === dayId && (pin.role === "stop" || pin.role === "stay"),
          );
          const sourcePins =
            primaryPins.length > 0 ? primaryPins : pins.filter((pin) => pin.dayId === dayId);
          if (sourcePins.length === 0) {
            return null;
          }
          const referenceLon = map.getCenter().lng;
          const points = sourcePins.map((pin) => {
            const pt = worldPointToLatLng({ x: pin.x, y: pin.y });
            return { lat: pt[0], lon: alignLonToReference(pt[1], referenceLon) };
          });
          return boundsFromLatLons(points);
        };

        const fitToScrollDay = (dayId: string, animate: boolean): boolean => {
          if (disposed || !hasUsableSize()) {
            return false;
          }
          const bounds = scrollDayBounds(dayId);
          if (bounds === null) {
            return false;
          }
          const padding = resolveGlassPadding(
            fitPaddingForWidth(node.clientWidth, node.clientHeight),
          );
          pendingPopupClamp = true;
          map.fitBounds(boundsToLngLatBounds(bounds), {
            padding,
            maxZoom: SCROLL_FOLLOW_MAX_ZOOM,
            duration: animate && !reducedMotion() ? FOCUS_DURATION_MS : 0,
          });
          updateClusterMode();
          return true;
        };

        const updateIdeaLabelDirections = (): void => {
          const containerWidth = node.clientWidth;
          if (containerWidth <= 0) {
            return;
          }
          for (const record of markerRecords.values()) {
            if (record.group.role !== "idea") {
              continue;
            }
            const projected = map.project([record.group.lon, record.group.lat]);
            record.element.classList.toggle(
              "street-marker--label-left",
              projected.x > containerWidth - IDEA_LABEL_FLIP_MARGIN,
            );
          }
        };

        const refitCurrentTarget = (animate: boolean): void => {
          const target = pendingFitTarget !== "none" ? pendingFitTarget : lastFitTarget;
          if (target === "detour" && detourBounds !== null) {
            fitToBounds(detourBounds, animate, "detour");
          } else if (target === "focus" && scopeBounds !== null) {
            fitToBounds(scopeBounds, animate, "focus");
          } else if (allBounds !== null) {
            fitToBounds(allBounds, animate, "all");
          }
        };

        const featureLegId = (event: Maplibre.MapLayerMouseEvent): string => {
          const feature = event.features?.[0];
          const legId = feature?.properties?.[MAP_LAYER_PROPERTY_LEG_ID];
          return typeof legId === "string" ? legId : "";
        };

        const syncPopupMaxWidths = (): void => {
          const maxWidth = `${popupMaxWidthForCanvas(node.clientWidth)}px`;
          if (popup !== null) {
            popup.setMaxWidth(maxWidth);
          }
          if (legPopup !== null) {
            legPopup.setMaxWidth(maxWidth);
          }
          if (poiPopup !== null) {
            poiPopup.setMaxWidth(maxWidth);
          }
        };

        const closePoiPopup = (): void => {
          if (poiPopup !== null && poiPopupOpen) {
            poiPopup.remove();
          }
          poiPopupOpen = false;
        };

        const openPoiPopup = (poi: ClickedBasemapPoi): void => {
          if (disposed) {
            return;
          }
          if (popupOpen) {
            closePopupProgrammatically();
          }
          if (legPopupOpen) {
            closeLegPopup();
          }
          if (lastLegendOpen) {
            offer(StreetMapMessage.CloseLegend());
          }
          if (lastPoiPanelOpen) {
            offer(StreetMapMessage.ClosePoiPanel());
          }
          const maxWidth = `${popupMaxWidthForCanvas(node.clientWidth)}px`;
          if (poiPopup === null) {
            poiPopup = new Api.Popup({
              closeButton: false,
              closeOnClick: false,
              closeOnMove: false,
              focusAfterOpen: false,
              maxWidth,
              className: POI_POPUP_SHELL_CLASS,
              offset: POPUP_OFFSET_PX,
            });
          } else {
            poiPopup.setMaxWidth(maxWidth);
          }
          const defaultDayId = lastScopeId !== "" ? lastScopeId : currentScrollDayId;
          const content = buildPoiPopupDom(doc, currentTrip, poi, defaultDayId, {
            onClose: closePoiPopup,
            onSaveIdea: (clicked) => {
              rememberBasemapPoiForSave(clicked);
              closePoiPopup();
              offer(
                StreetMapMessage.QuickSavePoi({
                  lat: clicked.lat,
                  lon: clicked.lon,
                  name: clicked.name,
                  address: "",
                  dayId: "",
                }),
              );
            },
            onAddToDay: (clicked, dayId) => {
              rememberBasemapPoiForSave(clicked);
              closePoiPopup();
              offer(
                StreetMapMessage.QuickSavePoi({
                  lat: clicked.lat,
                  lon: clicked.lon,
                  name: clicked.name,
                  address: "",
                  dayId,
                }),
              );
            },
            onEditDetails: (clicked) => {
              rememberBasemapPoiForSave(clicked);
              closePoiPopup();
              offer(
                StreetMapMessage.AddPoiDetails({
                  lat: clicked.lat,
                  lon: clicked.lon,
                  name: clicked.name,
                  address: "",
                }),
              );
            },
            onSelectExisting: (entryId) => {
              closePoiPopup();
              suppressedPopupSelection = "";
              offer(StreetMapMessage.Select({ id: entryId }));
            },
          });
          const alignedLon = alignLonToReference(poi.lon, map.getCenter().lng);
          poiPopup.setLngLat([alignedLon, poi.lat]).setDOMContent(content);
          if (!poiPopupOpen) {
            poiPopupOpen = true;
            poiPopup.addTo(map);
          }
          schedulePopupPan();
        };

        const openLegPopup = (leg: ProjectedLeg, anchor?: Maplibre.LngLatLike): void => {
          if (disposed) {
            return;
          }
          if (popupOpen) {
            closePopupProgrammatically();
          }
          if (poiPopupOpen) {
            closePoiPopup();
          }
          if (lastLegendOpen) {
            offer(StreetMapMessage.CloseLegend());
          }
          if (lastPoiPanelOpen) {
            offer(StreetMapMessage.ClosePoiPanel());
          }
          const targetId = legSelectionTargetId(leg);
          legPopupSelectedId = targetId;
          suppressedPopupSelection = targetId;
          lastSelectedId = targetId;
          offer(StreetMapMessage.Select({ id: targetId }));
          const maxWidth = `${popupMaxWidthForCanvas(node.clientWidth)}px`;
          if (legPopup === null) {
            legPopup = new Api.Popup({
              closeButton: false,
              closeOnClick: false,
              closeOnMove: false,
              focusAfterOpen: false,
              maxWidth,
              className: LEG_POPUP_SHELL_CLASS,
              offset: POPUP_OFFSET_PX,
            });
          } else {
            legPopup.setMaxWidth(maxWidth);
          }
          const position = anchor ?? legMidpointLatLng(leg);
          legPopup.setLngLat(position).setDOMContent(buildLegPopupContent(leg));
          legPopupContentKey = legPopupContentKeyFor(leg);
          activeLegId = leg.id;
          if (!legPopupOpen) {
            legPopupOpen = true;
            legPopup.addTo(map);
          }
          refreshLegHighlights();
          schedulePopupPan();
        };

        const handleLegLayerClick = (event: Maplibre.MapLayerMouseEvent): void => {
          const legId = featureLegId(event);
          if (legId === "") {
            return;
          }
          const leg = visibleLegs.find((candidate) => candidate.id === legId);
          if (leg !== undefined) {
            openLegPopup(leg, event.lngLat);
          }
        };
        const handleLegLayerMove = (event: Maplibre.MapLayerMouseEvent): void => {
          const legId = featureLegId(event);
          if (legId !== "") {
            setHoveredLeg(legId);
          }
        };
        const handleLegLayerLeave = (): void => {
          clearHoveredLeg(hoveredLegId);
        };
        const handleLegLayerEnter = (): void => {
          hoveringLeg = true;
          if (!disposed) {
            map.getCanvas().style.cursor = "pointer";
          }
        };
        const handleLegLayerExit = (): void => {
          hoveringLeg = false;
          if (!disposed) {
            map.getCanvas().style.cursor = hoveringPoi ? "pointer" : "";
          }
        };

        const setHoveredLeg = (id: string): void => {
          if (hoveredLegId === id) {
            return;
          }
          hoveredLegId = id;
          refreshLegHighlights();
        };
        const clearHoveredLeg = (id: string): void => {
          if (hoveredLegId !== id) {
            return;
          }
          hoveredLegId = "";
          refreshLegHighlights();
        };
        const refreshLegHighlights = (): void => {
          publishLegData();
        };

        const dismiss = () => offer(StreetMapMessage.Select({ id: "" }));
        const handleMapClick = (event: Maplibre.MapMouseEvent): void => {
          const target = event.originalEvent?.target;
          if (
            target instanceof Element &&
            target.closest(
              ".street-marker, .street-cluster-marker, .street-ping-marker, .maplibregl-marker, .maplibregl-popup, .maplibregl-ctrl, button, a",
            ) !== null
          ) {
            return;
          }
          if (currentPingMode) {
            const coords = validCoordinates(event.lngLat.lat, event.lngLat.lng);
            if (coords) {
              offer(StreetMapMessage.DropPing(coords));
            }
            return;
          }
          const hitLayers = [LEGS_HIT_LAYER, LEGS_LABELS_LAYER].filter(
            (layerId) => map.getLayer(layerId) !== undefined,
          );
          if (hitLayers.length > 0) {
            const features = map.queryRenderedFeatures(event.point, {
              layers: hitLayers,
            });
            if (features.length > 0) {
              return;
            }
          }
          const poiLayers =
            styleLoaded && currentPoiPrefs.density > 0
              ? interactiveBasemapPoiLayers(map, activeProvider)
              : [];
          if (poiLayers.length > 0) {
            const pad = 7;
            const poiFeatures = map.queryRenderedFeatures(
              [
                [event.point.x - pad, event.point.y - pad],
                [event.point.x + pad, event.point.y + pad],
              ],
              { layers: poiLayers },
            );
            const fallback = validCoordinates(event.lngLat.lat, event.lngLat.lng);
            if (fallback !== null && poiFeatures.length > 0) {
              const clickedPoi = extractClickedBasemapPoi(
                poiFeatures as unknown as ReadonlyArray<RenderedFeatureLike>,
                fallback,
                currentTrip,
                currentFinish(doc),
              );
              if (clickedPoi !== null) {
                openPoiPopup(clickedPoi);
                return;
              }
            }
          }
          closePoiPopup();
          closeLegPopup();
          dismiss();
        };

        const syncCenterDataset = (): void => {
          const center = map.getCenter();
          node.dataset.centerLat = center.lat.toFixed(6);
          node.dataset.centerLon = center.lng.toFixed(6);
        };

        const handleMapMoveEnd = (): void => {
          syncCenterDataset();
          updateZoomClass();
          updateClusterMode();
          updateIdeaLabelDirections();
          repositionDetourMarkers();
          repositionProposalMarkers();
          repositionPingMarkers();
          renderPeers();
          updateAnchor(false);
          if (pendingPopupClamp) {
            pendingPopupClamp = false;
            schedulePopupPan();
          }
        };
        const handleMapMove = (): void => {
          if (currentPeers.length > 0) {
            renderPeers();
          }
          if (currentDraftPing !== null || currentActivePingId !== "") {
            updateAnchor(false);
          }
        };
        const handleMapMouseMove = (event: Maplibre.MapMouseEvent): void => {
          const now = Date.now();
          if (now - lastPoiHoverCheckAt >= 60) {
            lastPoiHoverCheckAt = now;
            if (!currentPingMode && !hoveringLeg && styleLoaded) {
              const poiLayers =
                currentPoiPrefs.density > 0 ? interactiveBasemapPoiLayers(map, activeProvider) : [];
              const overPoi =
                poiLayers.length > 0 &&
                map.queryRenderedFeatures(event.point, { layers: poiLayers }).length > 0;
              if (overPoi !== hoveringPoi) {
                hoveringPoi = overPoi;
                map.getCanvas().style.cursor = overPoi ? "pointer" : "";
              }
            } else if (hoveringPoi) {
              hoveringPoi = false;
              if (!hoveringLeg) {
                map.getCanvas().style.cursor = "";
              }
            }
          }
          if (now - lastCursorEmitAt < 50) {
            return;
          }
          lastCursorEmitAt = now;
          const coords = validCoordinates(event.lngLat.lat, event.lngLat.lng);
          if (coords) {
            offer(StreetMapMessage.CursorMove(coords));
          }
        };
        const handleUserCameraInput = (event: { originalEvent?: Event }): void => {
          if (event.originalEvent !== undefined) {
            cameraDirty = true;
            pauseScrollFollow();
            if (currentFollowingId !== "") {
              offer(StreetMapMessage.UserPan());
            }
          }
        };
        const handleMapZoomEnd = (): void => {
          updateClusterMode();
          relayoutClusterOffsets();
          // Re-clamp popups after zoom gestures and fit animations settle.
          if (popupOpen || legPopupOpen || poiPopupOpen) {
            schedulePopupPan();
          }
        };
        const handleZoom = (): void => {
          updateZoomClass();
          updateClusterMode();
          relayoutClusterOffsets();
        };

        map.on("error", handleMapError);
        map.on("load", handleMapLoad);
        map.on("style.load", handleStyleLoad);
        map.on("styleimagemissing", handleStyleImageMissing);
        map.on("idle", handleIdle);
        map.on("click", handleMapClick);
        map.on("zoom", handleZoom);
        map.on("zoomend", handleMapZoomEnd);
        map.on("move", handleMapMove);
        map.on("moveend", handleMapMoveEnd);
        map.on("mousemove", handleMapMouseMove);
        map.on("dragstart", handleUserCameraInput);
        map.on("zoomstart", handleUserCameraInput);
        map.on("click", LEG_INTERACTIVE_LAYERS, handleLegLayerClick);
        map.on("mousemove", LEG_INTERACTIVE_LAYERS, handleLegLayerMove);
        map.on("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerLeave);
        map.on("mouseenter", LEG_INTERACTIVE_LAYERS, handleLegLayerEnter);
        map.on("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerExit);

        const handleWebglContextLost = (event: Event): void => {
          event.preventDefault();
          emitOffline();
        };
        map.getCanvas().addEventListener("webglcontextlost", handleWebglContextLost);

        // Theme switches swap between light and dark vector styles for the active provider.
        const handleThemeMutation = (): void => {
          if (disposed) {
            return;
          }
          const nextUrl = styleUrlForFinish(currentFinish(doc), activeProvider);
          if (nextUrl === activeStyleUrl) {
            return;
          }
          activeStyleUrl = nextUrl;
          styleLoaded = false;
          routeLayersInstalled = false;
          reFitOnStyleLoad = true;
          try {
            map.setStyle(nextUrl, { diff: false });
          } catch {
            reFitOnStyleLoad = false;
            if (!fallbackToOpenFreeMap()) {
              emitOffline();
            }
          }
        };
        if (typeof MutationObserver !== "undefined") {
          themeObserver = new MutationObserver(handleThemeMutation);
          themeObserver.observe(doc.documentElement, {
            attributes: true,
            attributeFilter: ["data-finish"],
          });
        }

        const onResize = (): void => {
          if (disposed || !hasUsableSize()) {
            return;
          }
          map.resize();
          syncPopupMaxWidths();
          updateIdeaLabelDirections();
          if (pendingFitTarget !== "none") {
            refitCurrentTarget(false);
          } else {
            if (resizeFitTimer !== null) {
              clearTimeout(resizeFitTimer);
            }
            resizeFitTimer = setTimeout(() => {
              resizeFitTimer = null;
              if (disposed || !hasUsableSize()) {
                return;
              }
              if (!cameraDirty || cameraState?.flights === true) {
                refitCurrentTarget(false);
              }
              updateIdeaLabelDirections();
            }, 100);
          }
          if (pendingSearchFly !== null) {
            flyToSearch(pendingSearchFly);
          }
          updateZoomClass();
          relayoutClusterOffsets();
          repositionSearchMarker();
          updateAnchor(false);
          schedulePopupPan();
        };
        const abort = new AbortController();
        bindPinMenu(
          node,
          abort.signal,
          ({ x, y }) => {
            const location = map.unproject([x, y]);
            const coords = validCoordinates(location.lat, location.lng);
            if (coords) {
              offer(StreetMapMessage.Locate(coords));
            }
          },
          ({ x, y }) => {
            const location = map.unproject([x, y]);
            const coords = validCoordinates(location.lat, location.lng);
            if (coords) {
              offer(StreetMapMessage.DropPing(coords));
            }
          },
        );
        // Escape closes the selected visit along with the native popup.
        doc.addEventListener(
          "keydown",
          (event) => {
            if (event.key !== "Escape" || doc.querySelector("dialog[open]") !== null) {
              return;
            }
            if (poiPopupOpen) {
              closePoiPopup();
              return;
            }
            if (legPopupOpen) {
              closeLegPopup();
              return;
            }
            if (popupOpen || lastSelectedId !== "") {
              closePopupFromUser();
            }
          },
          { signal: abort.signal },
        );
        if (typeof ResizeObserver === "undefined") {
          win?.addEventListener("resize", onResize, { signal: abort.signal });
        } else {
          observer = new ResizeObserver(onResize);
          observer.observe(node);
        }

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            disposed = true;
            observer?.disconnect();
            observer = null;
            themeObserver?.disconnect();
            themeObserver = null;
            abort.abort();
            map.off("error", handleMapError);
            map.off("load", handleMapLoad);
            map.off("style.load", handleStyleLoad);
            map.off("styleimagemissing", handleStyleImageMissing);
            map.off("idle", handleIdle);
            map.off("click", handleMapClick);
            map.off("zoom", handleZoom);
            map.off("zoomend", handleMapZoomEnd);
            map.off("move", handleMapMove);
            map.off("moveend", handleMapMoveEnd);
            map.off("mousemove", handleMapMouseMove);
            peerLayer.remove();
            map.off("dragstart", handleUserCameraInput);
            map.off("zoomstart", handleUserCameraInput);
            if (resizeFitTimer !== null) {
              clearTimeout(resizeFitTimer);
              resizeFitTimer = null;
            }
            clearAmazonRecoveryTimer();
            map.off("click", LEG_INTERACTIVE_LAYERS, handleLegLayerClick);
            map.off("mousemove", LEG_INTERACTIVE_LAYERS, handleLegLayerMove);
            map.off("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerLeave);
            map.off("mouseenter", LEG_INTERACTIVE_LAYERS, handleLegLayerEnter);
            map.off("mouseleave", LEG_INTERACTIVE_LAYERS, handleLegLayerExit);
            map.getCanvas().removeEventListener("webglcontextlost", handleWebglContextLost);
            if (popupPanFrame && win) {
              win.cancelAnimationFrame(popupPanFrame);
              popupPanFrame = 0;
            }
            for (const record of markerRecords.values()) {
              record.marker.remove();
            }
            markerRecords.clear();
            clearClusterMarkers();
            removeDetourMarkers();
            removeProposalMarkers();
            removePingMarkers();
            removeDraftPingMarker();
            if (searchMarker !== null) {
              searchMarker.remove();
              searchMarker = null;
              searchMarkerElement = null;
              searchLabelElement = null;
            }
            if (poiPopup !== null) {
              poiPopup.remove();
              poiPopup = null;
            }
            poiPopupOpen = false;
            if (legPopup !== null) {
              legPopup.remove();
              legPopup = null;
            }
            legPopupOpen = false;
            legPopupContentKey = "";
            activeLegId = "";
            hoveredLegId = "";
            if (popup !== null) {
              popup.remove();
              popup = null;
            }
            popupOpen = false;
            map.remove();
          }),
        );

        function fitToBounds(bounds: ViewBounds | null, animate: boolean, target: FitTarget): void {
          if (disposed) {
            return;
          }
          if (!hasUsableSize()) {
            pendingFitTarget = target;
            if (target !== "none") {
              lastFitTarget = target;
            }
            return;
          }
          pendingFitTarget = "none";
          if (target !== "none") {
            lastFitTarget = target;
          }
          cameraDirty = false;
          pendingPopupClamp = true;
          if (bounds === null) {
            map.jumpTo({ center: DEFAULT_CENTER, zoom: DEFAULT_ZOOM });
            return;
          }
          const padding = resolveGlassPadding(
            fitPaddingForWidth(node.clientWidth, node.clientHeight),
          );
          const maxZoom =
            target === "focus" || target === "detour" ? SCOPE_FIT_MAX_ZOOM : ALL_FIT_MAX_ZOOM;
          const duration = target === "detour" ? FLY_DURATION_MS : FOCUS_DURATION_MS;
          // Extra top headroom clears the search dock and Maybe-city readout pill.
          const topPad =
            target === "detour"
              ? Math.max(padding.top, Math.min(148, Math.round(node.clientHeight * 0.28)))
              : padding.top;
          // Account for any overlapping left drawer (e.g. MaybePanel) during detour previews.
          let leftPad = padding.left;
          if (target === "detour") {
            const drawer = doc.querySelector(".wb-maybe");
            if (drawer !== null) {
              const mapRect = node.getBoundingClientRect();
              const drawerRect = drawer.getBoundingClientRect();
              if (
                drawerRect.width > 0 &&
                drawerRect.right > mapRect.left &&
                drawerRect.left < mapRect.right
              ) {
                const overlap = Math.round(drawerRect.right - mapRect.left);
                leftPad = Math.max(
                  leftPad,
                  Math.min(Math.round(mapRect.width * 0.52), overlap + 24),
                );
              }
            }
          }
          map.fitBounds(boundsToLngLatBounds(bounds), {
            padding: {
              top: topPad,
              left: leftPad,
              bottom: padding.bottom,
              right: padding.right,
            },
            maxZoom,
            duration: animate && !reducedMotion() ? duration : 0,
          });
          repositionSearchMarker();
          repositionDetourMarkers();
        }

        function closePopupProgrammatically(): void {
          if (!popupOpen) {
            return;
          }
          if (popup !== null) {
            popup.remove();
          }
          popupOpen = false;
          popupKey = "";
          popupLatLngKey = "";
        }

        function closePopupFromUser(): void {
          closePopupProgrammatically();
          if (lastSelectedId !== "") {
            lastSelectedId = "";
            offer(StreetMapMessage.Select({ id: "" }));
          }
        }

        function zoomToStreet(pin: ProjectedPin): void {
          const coords = validCoordinates(pin.lat, pin.lon);
          if (coords === null) {
            return;
          }
          const targetLon = alignLonToReference(coords.lon, map.getCenter().lng);
          pendingPopupClamp = true;
          map.flyTo({
            center: [targetLon, coords.lat],
            zoom: STREET_ZOOM,
            padding: resolveVisibleMapPadding(),
            duration: reducedMotion() ? 0 : FLY_DURATION_MS,
          });
        }

        function legMidpointLatLng(leg: ProjectedLeg): [number, number] {
          const fromLatLng = worldPointToLatLng({
            x: leg.fromX,
            y: leg.fromY,
          });
          const toLatLng = worldPointToLatLng({ x: leg.toX, y: leg.toY });
          if (leg.mode === "flight") {
            const arc = arcLatLngs(fromLatLng, toLatLng);
            const mid = arc[Math.floor(arc.length / 2)] ?? fromLatLng;
            return [mid[1], mid[0]];
          }
          const centerLon = map.getCenter().lng;
          const fromLon = alignLonToReference(fromLatLng[1], centerLon);
          const toLon = alignLonToReference(toLatLng[1], fromLon);
          return [(fromLon + toLon) / 2, (fromLatLng[0] + toLatLng[0]) / 2];
        }

        function buildLegPopupContent(leg: ProjectedLeg): HTMLElement {
          return buildLegPopupDom(doc, leg, closeLegPopup, zoomToLeg);
        }

        function zoomToLeg(leg: ProjectedLeg): void {
          const { from, to } = legEndpoints(leg);
          const centerLon = map.getCenter().lng;
          const fromLon = alignLonToReference(from.lon, centerLon);
          const toLon = alignLonToReference(to.lon, fromLon);
          closeLegPopup();
          const bounds: ViewBounds = {
            south: Math.min(from.lat, to.lat),
            north: Math.max(from.lat, to.lat),
            west: Math.min(fromLon, toLon),
            east: Math.max(fromLon, toLon),
          };
          if (!hasUsableSize()) {
            pendingFitTarget = "focus";
            return;
          }
          pendingPopupClamp = true;
          map.fitBounds(boundsToLngLatBounds(bounds), {
            padding: resolveVisibleMapPadding({
              top: LEG_FIT_PADDING,
              left: LEG_FIT_PADDING,
              bottom: LEG_FIT_PADDING,
              right: LEG_FIT_PADDING,
            }),
            maxZoom: SCOPE_FIT_MAX_ZOOM,
            duration: reducedMotion() ? 0 : FOCUS_DURATION_MS,
          });
        }

        function closeLegPopup(): void {
          if (legPopup !== null && legPopupOpen) {
            legPopup.remove();
          }
          legPopupOpen = false;
          legPopupContentKey = "";
          legPopupSelectedId = "";
          suppressedPopupSelection = "";
          activeLegId = "";
          refreshLegHighlights();
        }

        function syncLegPopup(nextLegs: readonly ProjectedLeg[]): void {
          if (!legPopupOpen) {
            return;
          }
          const activeLeg = nextLegs.find((leg) => leg.id === activeLegId);
          if (activeLeg === undefined) {
            closeLegPopup();
            return;
          }
          const contentKey = legPopupContentKeyFor(activeLeg);
          if (contentKey === legPopupContentKey || legPopup === null) {
            return;
          }
          legPopup
            .setLngLat(legMidpointLatLng(activeLeg))
            .setDOMContent(buildLegPopupContent(activeLeg));
          legPopupContentKey = contentKey;
          schedulePopupPan();
        }

        function buildPopupContent(
          trip: Trip,
          pin: ProjectedPin,
          group: ProjectedPinGroup | undefined,
          selectedId: string,
        ): HTMLElement {
          return buildPlacePopupDom(
            doc,
            trip,
            pin,
            group,
            selectedId,
            closePopupFromUser,
            zoomToStreet,
          );
        }

        function popupKeyFor(
          trip: Trip,
          pin: ProjectedPin,
          group: ProjectedPinGroup | undefined,
          selectedId: string,
        ): string {
          return placePopupKeyFor(trip, pin, group, selectedId);
        }
        // Pan just enough to keep the whole popup inside the visible map pane.
        function clampPopupIntoView(): void {
          popupPanFrame = 0;
          if (disposed || (!popupOpen && !legPopupOpen && !poiPopupOpen)) {
            return;
          }
          const popupElement =
            poiPopupOpen && poiPopup !== null
              ? poiPopup.getElement()
              : legPopupOpen && legPopup !== null
                ? legPopup.getElement()
                : popup !== null
                  ? popup.getElement()
                  : undefined;
          if (popupElement === undefined) {
            return;
          }
          if (map.isMoving()) {
            pendingPopupClamp = true;
            return;
          }
          const mapRect = node.getBoundingClientRect();
          if (mapRect.width <= 0 || mapRect.height <= 0) {
            return;
          }
          const compact = mapRect.height < POPUP_COMPACT_HEIGHT;
          const compactSidePad = Math.min(
            POPUP_COMPACT_SIDE_PADDING,
            mapRect.width * POPUP_COMPACT_SIDE_RATIO,
          );
          const sidePad =
            mapRect.width <= 480
              ? Math.max(8, compactSidePad)
              : compact
                ? compactSidePad
                : POPUP_PADDING_SIDE;
          // Keep the readout clear of the sticky search dock at the top and map switches at the bottom.
          const dockTopPad = RESERVED_TOP + POPUP_DOCK_GAP;
          const dockBottomPad = RESERVED_BOTTOM + POPUP_DOCK_GAP;
          const topPad = compact
            ? Math.min(
                POPUP_PADDING_TOP,
                Math.max(dockTopPad, mapRect.height * POPUP_COMPACT_TOP_RATIO),
              )
            : POPUP_PADDING_TOP;
          const bottomPad = compact
            ? Math.min(
                POPUP_PADDING_BOTTOM,
                Math.max(dockBottomPad, mapRect.height * POPUP_COMPACT_BOTTOM_RATIO),
              )
            : POPUP_PADDING_BOTTOM;
          const visiblePad = resolveVisibleMapPadding({
            top: topPad,
            left: sidePad,
            bottom: bottomPad,
            right: sidePad,
          });
          const effectiveTopPad = visiblePad.top;
          const effectiveLeftPad = visiblePad.left;
          const effectiveBottomPad = visiblePad.bottom;
          const effectiveRightPad = visiblePad.right;
          const availableHeight = Math.max(
            POPUP_MIN_VISIBLE_HEIGHT,
            mapRect.height - effectiveTopPad - effectiveBottomPad,
          );
          const popupContent = popupElement.querySelector<HTMLElement>(".street-popup");
          if (popupContent !== null) {
            popupContent.style.maxHeight = `${Math.floor(availableHeight)}px`;
          }
          const rect = popupElement.getBoundingClientRect();
          const availableWidth = mapRect.width - effectiveLeftPad - effectiveRightPad;
          const fitSlotHeight = mapRect.height - effectiveTopPad - effectiveBottomPad;
          const canFitHorizontally = rect.width <= availableWidth + POPUP_PAN_EPSILON_PX;
          const canFitVertically = rect.height <= fitSlotHeight + POPUP_PAN_EPSILON_PX;
          let dx = 0;
          let dy = 0;
          // MapLibre panBy shifts the camera center by the offset, so negate screen-space popup shifts.
          if (canFitHorizontally) {
            if (rect.left < mapRect.left + effectiveLeftPad) {
              dx = mapRect.left + effectiveLeftPad - rect.left;
            } else if (rect.right > mapRect.right - effectiveRightPad) {
              dx = mapRect.right - effectiveRightPad - rect.right;
            }
          }
          if (canFitVertically) {
            if (rect.top < mapRect.top + effectiveTopPad) {
              dy = mapRect.top + effectiveTopPad - rect.top;
            } else if (rect.bottom > mapRect.bottom - effectiveBottomPad) {
              dy = mapRect.bottom - effectiveBottomPad - rect.bottom;
            }
          }
          if (Math.abs(dx) >= POPUP_PAN_EPSILON_PX || Math.abs(dy) >= POPUP_PAN_EPSILON_PX) {
            map.panBy([-Math.round(dx), -Math.round(dy)], {
              duration: reducedMotion() ? 0 : FOCUS_DURATION_MS,
            });
          }
        }

        function schedulePopupPan(): void {
          if (!win) {
            clampPopupIntoView();
            return;
          }
          if (popupPanFrame) {
            win.cancelAnimationFrame(popupPanFrame);
          }
          popupPanFrame = win.requestAnimationFrame(clampPopupIntoView);
        }

        function syncPopup(trip: Trip, selectedId: string): void {
          lastSelectedId = selectedId;
          const selectedPin =
            selectedId === ""
              ? undefined
              : pins.find((pin) => pin.id === selectedId || pin.visitIds.includes(selectedId));
          const legSelectionSettled = legPopupOpen && selectedId === legPopupSelectedId;
          if (
            selectedPin === undefined ||
            selectedId === suppressedPopupSelection ||
            legSelectionSettled
          ) {
            if (popupOpen) {
              closePopupProgrammatically();
            }
            lastPopupPinId = "";
            popupKey = "";
            popupLatLngKey = "";
            return;
          }
          if (suppressedPopupSelection !== "") {
            suppressedPopupSelection = "";
          }
          if (legPopupOpen) {
            closeLegPopup();
          }
          if (poiPopupOpen) {
            closePoiPopup();
          }
          const group = pinGroups.find((candidate) =>
            candidate.pins.some((pin) => pin.id === selectedPin.id),
          );
          const key = popupKeyFor(trip, selectedPin, group, selectedId);
          const latlng = worldPointToLatLng({
            x: selectedPin.x,
            y: selectedPin.y,
          });
          const lngLat: [number, number] = [latlng[1], latlng[0]];
          const latlngKey = `${latlng[0].toFixed(5)}:${latlng[1].toFixed(5)}`;
          const pinChanged = lastPopupPinId !== selectedPin.id;
          lastPopupPinId = selectedPin.id;

          if (popup === null) {
            popup = new Api.Popup({
              closeButton: false,
              closeOnClick: false,
              closeOnMove: false,
              focusAfterOpen: false,
              maxWidth: `${popupMaxWidthForCanvas(node.clientWidth)}px`,
              className: "street-popup-shell",
              offset: POPUP_OFFSET_PX,
            });
          } else {
            syncPopupMaxWidths();
          }

          if (!popupOpen) {
            if (lastLegendOpen) {
              offer(StreetMapMessage.CloseLegend());
            }
            if (lastPoiPanelOpen) {
              offer(StreetMapMessage.ClosePoiPanel());
            }
            popup
              .setLngLat(lngLat)
              .setDOMContent(buildPopupContent(trip, selectedPin, group, selectedId))
              .addTo(map);
            popupOpen = true;
            popupKey = key;
            popupLatLngKey = latlngKey;
            schedulePopupPan();
            return;
          }
          const contentChanged = key !== popupKey;
          const locationChanged = latlngKey !== popupLatLngKey;
          if (contentChanged) {
            popup.setDOMContent(buildPopupContent(trip, selectedPin, group, selectedId));
            popupKey = key;
          }
          if (locationChanged || pinChanged) {
            popup.setLngLat(lngLat);
            popupLatLngKey = latlngKey;
          }
          if (contentChanged || locationChanged || pinChanged) {
            schedulePopupPan();
          }
        }

        // Diffs visible legs and publishes them to native MapLibre GeoJSON sources.
        function syncLegs(nextLegs: readonly ProjectedLeg[]): void {
          visibleLegs = nextLegs;
          publishLegData();
          syncLegPopup(nextLegs);
        }

        function removeProposalMarkers(): void {
          for (const record of proposalMarkers) {
            record.marker.remove();
          }
          proposalMarkers = [];
        }

        function createProposalMarkerElement(): {
          element: HTMLElement;
          label: HTMLSpanElement;
        } {
          const element = doc.createElement("div");
          element.className = "street-proposal-marker";
          element.style.width = `${PROPOSAL_MARKER_BOX}px`;
          element.style.height = `${PROPOSAL_MARKER_BOX}px`;
          element.style.zIndex = String(PROPOSAL_MARKER_Z);
          element.setAttribute("role", "note");
          element.tabIndex = 0;
          const pin = doc.createElement("span");
          pin.className = "street-proposal-pin";
          pin.setAttribute("aria-hidden", "true");
          pin.textContent = "+";
          const label = doc.createElement("span");
          label.className = "street-proposal-label";
          element.append(pin, label);
          return { element, label };
        }

        function syncProposalMarkers(trip: Trip, scopeId: string): void {
          const specs: StreetProposalGhostPin[] = extractProposalGhostPins(trip, scopeId);
          if (specs.length === 0) {
            removeProposalMarkers();
            return;
          }
          const existing = new Map<string, ProposalMarkerRecord>();
          for (const record of proposalMarkers) {
            existing.set(record.key, record);
          }
          const nextRecords: ProposalMarkerRecord[] = [];
          const referenceLon = map.getCenter().lng;
          for (const spec of specs) {
            const alignedLon = alignLonToReference(spec.lon, referenceLon);
            let record = existing.get(spec.key);
            if (record === undefined) {
              const parts = createProposalMarkerElement();
              const marker = new Api.Marker({
                element: parts.element,
                anchor: "center",
                subpixelPositioning: true,
                opacity: 1,
              })
                .setLngLat([alignedLon, spec.lat])
                .addTo(map);
              record = {
                key: spec.key,
                marker,
                element: parts.element,
                label: parts.label,
                lat: spec.lat,
                lon: spec.lon,
              };
            } else {
              existing.delete(spec.key);
              record.marker.setLngLat([alignedLon, spec.lat]);
              record.lat = spec.lat;
              record.lon = spec.lon;
            }
            record.label.textContent = spec.name;
            record.element.setAttribute("title", spec.label);
            record.element.setAttribute("aria-label", spec.label);
            record.element.setAttribute("data-proposal-id", spec.proposalId);
            nextRecords.push(record);
          }
          for (const stale of existing.values()) {
            stale.marker.remove();
          }
          proposalMarkers = nextRecords;
        }

        function removePingMarkers(): void {
          for (const record of pingMarkers) {
            record.marker.remove();
          }
          pingMarkers = [];
        }

        function removeDraftPingMarker(): void {
          if (draftPingMarker !== null) {
            draftPingMarker.marker.remove();
            draftPingMarker = null;
          }
        }

        function syncDraftPingMarker(draft: DraftPingCoords | null): void {
          if (draft === null) {
            removeDraftPingMarker();
            return;
          }
          const coords = validCoordinates(draft.lat, draft.lon);
          if (coords === null) {
            removeDraftPingMarker();
            return;
          }
          const alignedLon = alignLonToReference(coords.lon, map.getCenter().lng);
          if (draftPingMarker === null) {
            const el = doc.createElement("div");
            el.className = "street-ping-marker is-draft";
            el.setAttribute("aria-hidden", "true");
            const pulse = doc.createElement("span");
            pulse.className = "street-ping-marker__pulse";
            const dot = doc.createElement("span");
            dot.className = "street-ping-marker__dot";
            el.append(pulse, dot);
            const marker = new Api.Marker({
              element: el,
              anchor: "center",
              opacity: 1,
            })
              .setLngLat([alignedLon, coords.lat])
              .addTo(map);
            draftPingMarker = { marker, element: el, lat: coords.lat, lon: coords.lon };
          } else {
            draftPingMarker.lat = coords.lat;
            draftPingMarker.lon = coords.lon;
            draftPingMarker.marker.setLngLat([alignedLon, coords.lat]);
          }
        }

        function resolveAnchorTarget(): {
          lat: number;
          lon: number;
          kind: "draft" | "ping";
          key: string;
        } | null {
          if (currentDraftPing !== null) {
            const coords = validCoordinates(currentDraftPing.lat, currentDraftPing.lon);
            if (coords !== null) {
              return {
                lat: coords.lat,
                lon: coords.lon,
                kind: "draft",
                key: `draft:${coords.lat.toFixed(5)}:${coords.lon.toFixed(5)}`,
              };
            }
          }
          if (currentActivePingId !== "") {
            const ping = (currentTrip.pings ?? []).find((item) => item.id === currentActivePingId);
            if (ping !== undefined) {
              const coords = validCoordinates(ping.lat, ping.lon);
              if (coords !== null) {
                return {
                  lat: coords.lat,
                  lon: coords.lon,
                  kind: "ping",
                  key: `ping:${ping.id}`,
                };
              }
            }
          }
          return null;
        }

        function updateAnchor(allowAutoPan: boolean): void {
          if (disposed) {
            return;
          }
          const target = resolveAnchorTarget();
          if (target === null) {
            lastAnchorKey = "";
            if (node.dataset.anchorKind !== undefined) {
              delete node.dataset.anchorX;
              delete node.dataset.anchorY;
              delete node.dataset.anchorKind;
              node.dispatchEvent(
                new CustomEvent("wb-anchor-change", { bubbles: true, detail: null }),
              );
            }
            return;
          }

          const referenceLon = map.getCenter().lng;
          const alignedLon = alignLonToReference(target.lon, referenceLon);
          const projected = map.project([alignedLon, target.lat]);

          const isNewTarget = target.key !== lastAnchorKey;
          lastAnchorKey = target.key;

          if (allowAutoPan && isNewTarget && target.kind === "ping") {
            const width = node.clientWidth;
            const height = node.clientHeight;
            const workspaceEl = node.closest(".wb-glass-canvas")?.querySelector(".wb-workspace");
            const isMobile = width <= 800;
            const leftSafe =
              !isMobile && workspaceEl instanceof HTMLElement
                ? Math.max(
                    24,
                    workspaceEl.getBoundingClientRect().right -
                      node.getBoundingClientRect().left +
                      20,
                  )
                : 24;
            const topSafe = isMobile ? 76 : 96;
            const rightSafe = 28;
            const bottomSafe = isMobile ? 120 : 96;
            const offscreen =
              projected.x < leftSafe ||
              projected.x > width - rightSafe ||
              projected.y < topSafe ||
              projected.y > height - bottomSafe;
            if (offscreen && width > 0 && height > 0) {
              const offsetX = !isMobile && leftSafe > 60 ? Math.round(leftSafe / 2) : 0;
              map.easeTo({
                center: [alignedLon, target.lat],
                offset: [offsetX, 0],
                duration: 420,
              });
            }
          }

          const x = Math.round(projected.x * 10) / 10;
          const y = Math.round(projected.y * 10) / 10;
          node.dataset.anchorX = String(x);
          node.dataset.anchorY = String(y);
          node.dataset.anchorKind = target.kind;
          node.dispatchEvent(
            new CustomEvent("wb-anchor-change", {
              bubbles: true,
              detail: { x, y, kind: target.kind },
            }),
          );
        }

        function syncPingMarkers(trip: Trip, activePingId: string): void {
          const pings = trip.pings ?? [];
          if (pings.length === 0) {
            removePingMarkers();
            return;
          }
          const existing = new Map(pingMarkers.map((record) => [record.key, record]));
          const nextRecords: typeof pingMarkers = [];
          const referenceLon = map.getCenter().lng;
          for (const ping of pings) {
            const coords = validCoordinates(ping.lat, ping.lon);
            if (coords === null) {
              continue;
            }
            const alignedLon = alignLonToReference(coords.lon, referenceLon);
            const elevated = ping.elevatedEntryId !== undefined;
            const open = ping.id === activePingId;
            const count = ping.comments.length;
            const signature = `${ping.title}|${count}|${elevated ? 1 : 0}|${open ? 1 : 0}`;
            let record = existing.get(ping.id);
            if (record === undefined) {
              const element = doc.createElement("button");
              element.type = "button";
              element.className = "street-ping-marker";
              element.setAttribute("data-ping-id", ping.id);
              element.addEventListener("click", (event) => {
                event.stopPropagation();
                offer(StreetMapMessage.SelectPing({ id: ping.id }));
              });
              const marker = new Api.Marker({
                element,
                anchor: "center",
                subpixelPositioning: true,
                opacity: 1,
              })
                .setLngLat([alignedLon, coords.lat])
                .addTo(map);
              record = {
                key: ping.id,
                marker,
                element,
                lat: coords.lat,
                lon: coords.lon,
                signature: "",
              };
            } else {
              existing.delete(ping.id);
              record.marker.setLngLat([alignedLon, coords.lat]);
              record.lat = coords.lat;
              record.lon = coords.lon;
            }
            if (record.signature !== signature) {
              record.signature = signature;
              record.element.classList.toggle("is-elevated", elevated);
              record.element.classList.toggle("is-open", open);
              record.element.setAttribute("aria-pressed", open ? "true" : "false");
              record.element.setAttribute(
                "aria-label",
                elevated
                  ? `Map ping (elevated): ${ping.title}`
                  : count > 0
                    ? `Map ping: ${ping.title} (${count} ${count === 1 ? "comment" : "comments"})`
                    : `Map ping: ${ping.title}`,
              );
              record.element.setAttribute("title", ping.title);
              record.element.replaceChildren();
              const dot = doc.createElement("span");
              dot.className = "street-ping-marker__dot";
              dot.setAttribute("aria-hidden", "true");
              record.element.append(dot);
              if (elevated) {
                const check = doc.createElement("span");
                check.className = "street-ping-marker__check";
                check.textContent = "✓";
                record.element.append(check);
              } else if (count > 0) {
                const badge = doc.createElement("span");
                badge.className = "street-ping-marker__cnt";
                badge.textContent = String(count);
                record.element.append(badge);
              }
              const lbl = doc.createElement("span");
              lbl.className = "street-ping-marker__lbl";
              lbl.textContent = ping.title;
              record.element.append(lbl);
            }
            nextRecords.push(record);
          }
          for (const stale of existing.values()) {
            stale.marker.remove();
          }
          pingMarkers = nextRecords;
        }

        function renderPeers(): void {
          if (disposed) {
            return;
          }
          const activeIds = new Set<string>();
          const referenceLon = map.getCenter().lng;
          const width = node.clientWidth;
          const height = node.clientHeight;
          for (const peer of currentPeers) {
            activeIds.add(peer.clientId);
            const coords = validCoordinates(peer.lat, peer.lon);
            if (!coords) {
              continue;
            }
            const alignedLon = alignLonToReference(coords.lon, referenceLon);
            const projected = map.project([alignedLon, coords.lat]);
            const sig = `${peer.name}|${peer.color}|${peer.whisperText ?? ""}`;
            let rec = peerElements.get(peer.clientId);
            if (!rec) {
              const cursor = doc.createElement("div");
              cursor.className = "wb-peer-cursor";
              cursor.dataset.peerId = peer.clientId;
              const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
              svg.setAttribute("class", "wb-peer-pointer");
              svg.setAttribute("viewBox", "0 0 24 24");
              svg.setAttribute("width", "22");
              svg.setAttribute("height", "22");
              svg.setAttribute("aria-hidden", "true");
              const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
              path.setAttribute("d", PEER_POINTER_SVG_PATH);
              path.setAttribute("stroke", "#ffffff");
              path.setAttribute("stroke-width", "1.8");
              path.setAttribute("stroke-linejoin", "round");
              svg.append(path);
              const tag = doc.createElement("span");
              tag.className = "wb-peer-tag";
              const whisper = doc.createElement("div");
              whisper.className = "wb-peer-whisper";
              cursor.append(svg, tag, whisper);

              const edge = doc.createElement("button");
              edge.type = "button";
              edge.className = "wb-peer-edge-indicator";
              edge.dataset.peerId = peer.clientId;
              const edgeAvatar = doc.createElement("span");
              edgeAvatar.className = "wb-peer-edge-avatar";
              const edgeText = doc.createElement("span");
              edgeText.className = "wb-peer-edge-text";
              edge.append(edgeAvatar, edgeText);
              edge.addEventListener("click", (ev) => {
                ev.stopPropagation();
                offer(StreetMapMessage.FocusPeer({ clientId: peer.clientId }));
              });

              peerLayer.append(cursor, edge);
              rec = { cursor, tag, whisper, edge, edgeAvatar, edgeText, signature: "" };
              peerElements.set(peer.clientId, rec);
            }
            if (rec.signature !== sig) {
              rec.signature = sig;
              rec.cursor.style.setProperty("--peer-color", peer.color);
              rec.edge.style.setProperty("--peer-color", peer.color);
              const pointerPath = rec.cursor.querySelector("path");
              pointerPath?.setAttribute("fill", peer.color);
              rec.tag.textContent = peer.name;
              rec.edgeAvatar.textContent = (peer.name[0] ?? "?").toUpperCase();
              if (peer.whisperText && peer.whisperText.trim() !== "") {
                rec.whisper.textContent = peer.whisperText;
                rec.whisper.classList.add("is-visible");
              } else {
                rec.whisper.textContent = "";
                rec.whisper.classList.remove("is-visible");
              }
            }
            const edgePlacement = computeEdgeIndicator(projected.x, projected.y, width, height);
            if (edgePlacement === null) {
              rec.cursor.classList.remove("is-offscreen");
              rec.cursor.style.transform = `translate3d(${projected.x.toFixed(1)}px, ${projected.y.toFixed(1)}px, 0)`;
              rec.edge.classList.remove("is-visible");
            } else {
              rec.cursor.classList.add("is-offscreen");
              rec.edgeText.textContent = `${edgePlacement.arrow} ${peer.name}`;
              rec.edge.style.left = `${edgePlacement.x.toFixed(1)}px`;
              rec.edge.style.top = `${edgePlacement.y.toFixed(1)}px`;
              rec.edge.classList.add("is-visible");
            }
          }
          for (const [id, rec] of peerElements.entries()) {
            if (!activeIds.has(id)) {
              rec.cursor.remove();
              rec.edge.remove();
              peerElements.delete(id);
            }
          }
        }

        function repositionPingMarkers(): void {
          const referenceLon = map.getCenter().lng;
          if (draftPingMarker !== null) {
            const aligned = alignLonToReference(draftPingMarker.lon, referenceLon);
            const current = draftPingMarker.marker.getLngLat();
            if (
              Math.abs(current.lng - aligned) > COORD_EPSILON ||
              Math.abs(current.lat - draftPingMarker.lat) > COORD_EPSILON
            ) {
              draftPingMarker.marker.setLngLat([aligned, draftPingMarker.lat]);
            }
          }
          if (pingMarkers.length === 0) {
            return;
          }
          for (const record of pingMarkers) {
            const aligned = alignLonToReference(record.lon, referenceLon);
            const current = record.marker.getLngLat();
            if (
              Math.abs(current.lng - aligned) > COORD_EPSILON ||
              Math.abs(current.lat - record.lat) > COORD_EPSILON
            ) {
              record.marker.setLngLat([aligned, record.lat]);
            }
          }
        }

        function repositionProposalMarkers(): void {
          if (proposalMarkers.length === 0) {
            return;
          }
          const referenceLon = map.getCenter().lng;
          for (const record of proposalMarkers) {
            const aligned = alignLonToReference(record.lon, referenceLon);
            const current = record.marker.getLngLat();
            if (
              Math.abs(current.lng - aligned) > COORD_EPSILON ||
              Math.abs(current.lat - record.lat) > COORD_EPSILON
            ) {
              record.marker.setLngLat([aligned, record.lat]);
            }
          }
        }

        function removeDetourMarkers(): void {
          for (const record of detourMarkers) {
            record.marker.remove();
          }
          detourMarkers = [];
        }

        function createDetourMarkerElement(): DetourMarkerParts {
          const element = doc.createElement("div");
          element.className = "street-detour-marker";
          element.style.width = `${DETOUR_MARKER_BOX}px`;
          element.style.height = `${DETOUR_MARKER_BOX}px`;
          element.style.zIndex = String(DETOUR_MARKER_Z);
          element.setAttribute("role", "note");
          const pin = doc.createElement("span");
          pin.className = "street-detour-pin";
          pin.setAttribute("aria-hidden", "true");
          const readout = doc.createElement("span");
          readout.className = "street-detour-readout";
          const label = doc.createElement("span");
          label.className = "street-detour-label";
          const delta = doc.createElement("span");
          delta.className = "street-detour-delta";
          readout.append(label, delta);
          element.append(pin, readout);
          return { element, label, delta };
        }

        function applyDetourMarkerContent(
          record: DetourMarkerRecord,
          spec: StreetDetourStopMarker,
        ): void {
          record.label.textContent = spec.label;
          record.delta.textContent = spec.delta;
          record.delta.hidden = spec.delta === "";
          record.element.setAttribute(
            "aria-label",
            spec.delta === "" ? spec.label : `${spec.label}${LEG_DISTANCE_SEPARATOR}${spec.delta}`,
          );
        }

        function updateDetourMarkers(detour: StreetDetour): void {
          const specs = detourStopMarkers(detour);
          const existing = new Map<string, DetourMarkerRecord>();
          for (const record of detourMarkers) {
            existing.set(record.key, record);
          }
          const nextRecords: DetourMarkerRecord[] = [];
          const referenceLon = map.getCenter().lng;
          for (const spec of specs) {
            const alignedLon = alignLonToReference(spec.lon, referenceLon);
            let record = existing.get(spec.key);
            if (record === undefined) {
              const parts = createDetourMarkerElement();
              const marker = new Api.Marker({
                element: parts.element,
                anchor: "center",
                subpixelPositioning: true,
                opacity: 1,
              })
                .setLngLat([alignedLon, spec.lat])
                .addTo(map);
              record = {
                key: spec.key,
                marker,
                element: parts.element,
                label: parts.label,
                delta: parts.delta,
                lat: spec.lat,
                lon: spec.lon,
              };
            } else {
              existing.delete(spec.key);
              record.marker.setLngLat([alignedLon, spec.lat]);
              record.lat = spec.lat;
              record.lon = spec.lon;
            }
            applyDetourMarkerContent(record, spec);
            nextRecords.push(record);
          }
          for (const stale of existing.values()) {
            stale.marker.remove();
          }
          detourMarkers = nextRecords;
        }

        function repositionDetourMarkers(): void {
          if (detourMarkers.length === 0) {
            return;
          }
          const referenceLon = map.getCenter().lng;
          for (const record of detourMarkers) {
            const aligned = alignLonToReference(record.lon, referenceLon);
            const current = record.marker.getLngLat();
            if (
              Math.abs(current.lng - aligned) > COORD_EPSILON ||
              Math.abs(current.lat - record.lat) > COORD_EPSILON
            ) {
              record.marker.setLngLat([aligned, record.lat]);
            }
          }
        }

        // Renders the ephemeral detour ghost and reports whether a new candidate just appeared.
        function syncDetour(nextDetour: StreetDetour | null): boolean {
          const key = detourCandidateKeyFor(nextDetour);
          const newCandidate = nextDetour !== null && key !== lastDetourKey;
          lastDetourKey = key;
          currentDetour = nextDetour;
          if (nextDetour === null) {
            removeDetourMarkers();
            detourBounds = null;
            publishDetourData();
            return false;
          }
          const points = detourLinePoints(nextDetour, map.getCenter().lng);
          detourBounds = points === null ? null : boundsFromLatLons(points);
          if (points === null) {
            removeDetourMarkers();
            publishDetourData();
            return false;
          }
          updateDetourMarkers(nextDetour);
          publishDetourData();
          return newCandidate && detourBounds !== null;
        }

        function applyMarkerElementState(
          record: MarkerRecord,
          group: ProjectedPinGroup,
          pinSize: number,
          focusedScope: boolean,
          offset: readonly [number, number],
        ): void {
          const active = group.selectedId !== null;
          const hovered =
            hoveredEntryId !== "" &&
            (group.visitIds.includes(hoveredEntryId) ||
              group.pins.some((pin) => pin.entryId === hoveredEntryId));
          const scrollDimmed =
            isScrollFollowActive() &&
            !active &&
            !hovered &&
            group.inScope &&
            !group.pins.some((pin) => pin.dayId === currentScrollDayId);
          const coLocatedStay = group.role === "stay" && (offset[0] !== 0 || offset[1] !== 0);
          const label = pinGroupLabel(group);
          const primaryPin = group.primaryPin;
          const entryMode = entryModeById.get(primaryPin.entryId);
          const ideaLabel = group.role === "idea" ? projectedPinLabel(primaryPin) : "";
          const labelPinned =
            group.role === "idea" &&
            ideaLabel !== "" &&
            (pinIsNearby(primaryPin) || (group.inScope && focusedScope) || active || hovered);
          const signature = JSON.stringify([
            group.role,
            group.number ?? null,
            group.inScope,
            active,
            hovered,
            scrollDimmed,
            coLocatedStay,
            offset[0],
            offset[1],
            label,
            labelPinned,
            pinSize,
            primaryPin.color ?? null,
            primaryPin.kind ?? null,
            entryMode ?? null,
          ]);
          if (record.renderedSignature === signature) {
            return;
          }
          record.renderedSignature = signature;
          fillPinDisc(doc, record.disc, group, entryMode);
          record.disc.classList.toggle("street-pin--hovered", hovered);
          record.marker.setOffset([offset[0], offset[1]]);
          record.element.style.zIndex = String(
            hovered && !active ? MARKER_HOVERED_Z : markerZOffset(group, coLocatedStay),
          );
          record.element.style.width = `${pinSize}px`;
          record.element.style.height = `${pinSize}px`;
          if (group.role === "idea") {
            if (record.label.textContent !== ideaLabel) {
              record.label.textContent = ideaLabel;
            }
            if (record.label.parentElement !== record.element) {
              record.element.appendChild(record.label);
            }
          } else if (record.label.parentElement !== null) {
            record.label.remove();
          }
          record.element.setAttribute("aria-label", label);
          record.element.setAttribute("title", label);
          record.element.setAttribute("aria-pressed", active ? "true" : "false");
          record.element.setAttribute("data-role", group.role);
          record.element.setAttribute("data-in-scope", group.inScope ? "true" : "false");
          record.element.classList.toggle("street-marker--selected", active);
          record.element.classList.toggle("street-marker--hovered", hovered);
          record.element.classList.toggle("street-marker--scroll-dimmed", scrollDimmed);
          record.element.classList.toggle("street-marker--out-of-scope", !group.inScope);
          record.element.classList.toggle("street-marker--stay", group.role === "stay");
          record.element.classList.toggle("street-marker--stay-colocated", coLocatedStay);
          record.element.classList.toggle("street-marker--idea", group.role === "idea");
          record.element.classList.toggle("street-marker--idea-labeled", labelPinned);
          record.element.classList.toggle("street-marker--ghost", group.role === "option-inactive");
          const baseOpacity = pinOpacity({ role: group.role, inScope: group.inScope });
          record.element.style.opacity = String(
            scrollDimmed ? Math.min(baseOpacity, 0.36) : baseOpacity,
          );
          const containerWidth = node.clientWidth;
          if (group.role === "idea" && containerWidth > 0) {
            const projected = map.project([group.lon, group.lat]);
            record.element.classList.toggle(
              "street-marker--label-left",
              projected.x > containerWidth - IDEA_LABEL_FLIP_MARGIN,
            );
          }
        }

        // Diffs markers in place by pin.id so title/meta/scope/number updates never recreate DOM nodes.
        function syncMarkers(
          nextPins: readonly ProjectedPin[],
          selectedId: string,
          scopeId: string,
        ): void {
          pinGroups = groupProjectedPins(nextPins, selectedId);
          const focusedScope = scopeId !== "";
          const compact = node.clientWidth > 0 && node.clientWidth <= COMPACT_MAP_WIDTH;
          const pinSize = compact ? COMPACT_ICON_SIZE : ICON_SIZE;
          const sizeChanged = pinSize !== lastPinSize;
          if (sizeChanged) {
            lastPinSize = pinSize;
            node.style.setProperty("--street-pin-size", `${pinSize - 2}px`);
          }

          const nextKeys = new Set(pinGroups.map((group) => group.key));
          for (const [key, record] of markerRecords) {
            if (!nextKeys.has(key)) {
              record.marker.remove();
              markerRecords.delete(key);
            }
          }

          for (const group of pinGroups) {
            const offset = stayMarkerOffset(group, pinGroups, compact);
            const existing = markerRecords.get(group.key);
            if (existing !== undefined) {
              existing.group = group;
              const current = existing.marker.getLngLat();
              if (
                Math.abs(current.lat - group.lat) > COORD_EPSILON ||
                Math.abs(current.lng - group.lon) > COORD_EPSILON
              ) {
                existing.marker.setLngLat([group.lon, group.lat]);
              }
              if (sizeChanged) {
                existing.element.style.width = `${pinSize}px`;
                existing.element.style.height = `${pinSize}px`;
                existing.renderedSignature = "";
              }
              applyMarkerElementState(existing, group, pinSize, focusedScope, offset);
              continue;
            }

            const element = doc.createElement("div");
            element.className = "street-marker";
            element.style.width = `${pinSize}px`;
            element.style.height = `${pinSize}px`;
            element.tabIndex = 0;
            const disc = doc.createElement("span");
            disc.setAttribute("aria-hidden", "true");
            fillPinDisc(doc, disc, group, entryModeById.get(group.primaryPin.entryId));
            const labelEl = doc.createElement("span");
            labelEl.className = "street-pin-label";
            labelEl.setAttribute("aria-hidden", "true");
            element.appendChild(disc);
            const marker = new Api.Marker({
              element,
              anchor: "center",
              offset: [offset[0], offset[1]],
              subpixelPositioning: true,
            })
              .setLngLat([group.lon, group.lat])
              .addTo(map);
            const record: MarkerRecord = {
              marker,
              element,
              disc,
              label: labelEl,
              group,
              renderedSignature: "",
            };
            const activate = (): void => {
              suppressedPopupSelection = "";
              offer(StreetMapMessage.Select({ id: record.group.targetId }));
            };
            marker.on("click", activate);
            element.addEventListener("keydown", (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                activate();
              }
            });
            applyMarkerElementState(record, group, pinSize, focusedScope, offset);
            markerRecords.set(group.key, record);
          }
        }

        function setSearchTooltip(label: string): void {
          if (searchLabelElement === null || searchMarkerElement === null) {
            return;
          }
          searchLabelElement.textContent = label;
          searchMarkerElement.classList.toggle("street-search-marker--labeled", label !== "");
        }

        function repositionSearchMarker(): void {
          if (searchMarker === null || searchCoords === null) {
            return;
          }
          const aligned = alignLonToReference(searchCoords.lon, map.getCenter().lng);
          const current = searchMarker.getLngLat();
          if (Math.abs(current.lng - aligned) > COORD_EPSILON) {
            searchMarker.setLngLat([aligned, searchCoords.lat]);
          }
        }

        function flyToSearch(coords: LatLon): void {
          if (!hasUsableSize()) {
            pendingSearchFly = coords;
            return;
          }
          pendingSearchFly = null;
          const aligned = alignLonToReference(coords.lon, map.getCenter().lng);
          pendingPopupClamp = true;
          map.flyTo({
            center: [aligned, coords.lat],
            zoom: Math.max(map.getZoom(), SEARCH_ZOOM),
            padding: resolveVisibleMapPadding(),
            duration: reducedMotion() ? 0 : FLY_DURATION_MS,
          });
        }

        function cancelSearch(): void {
          pendingSearchFly = null;
          if (searchMarker !== null) {
            searchMarker.remove();
            searchMarker = null;
          }
          searchMarkerElement = null;
          searchLabelElement = null;
          searchCoords = null;
          searchCoordKey = "";
          searchLabel = "";
        }

        function syncSearch(lat: number | null, lon: number | null, label: string): void {
          const coords = validCoordinates(lat, lon);
          if (coords === null) {
            cancelSearch();
            return;
          }
          const trimmed = label.trim();
          const coordKey = `${coords.lat.toFixed(6)}:${coords.lon.toFixed(6)}`;
          if (searchMarker !== null && searchCoordKey === coordKey) {
            searchCoords = coords;
            if (trimmed !== searchLabel) {
              searchLabel = trimmed;
              setSearchTooltip(trimmed);
            }
            repositionSearchMarker();
            return;
          }
          const coordsChanged = searchMarker === null || searchCoordKey !== coordKey;
          searchCoords = coords;
          searchCoordKey = coordKey;
          const aligned = alignLonToReference(coords.lon, map.getCenter().lng);
          if (searchMarker === null) {
            const element = doc.createElement("div");
            element.className = "street-search-marker";
            element.style.width = `${SEARCH_ICON_SIZE}px`;
            element.style.height = `${SEARCH_ICON_SIZE}px`;
            element.style.zIndex = String(SEARCH_MARKER_Z);
            const pin = doc.createElement("span");
            pin.className = "street-search-pin";
            pin.setAttribute("aria-hidden", "true");
            const labelEl = doc.createElement("span");
            labelEl.className = "street-search-label";
            labelEl.setAttribute("aria-hidden", "true");
            element.append(pin, labelEl);
            searchMarkerElement = element;
            searchLabelElement = labelEl;
            searchMarker = new Api.Marker({
              element,
              anchor: "center",
              subpixelPositioning: true,
              opacity: 1,
            })
              .setLngLat([aligned, coords.lat])
              .addTo(map);
          } else {
            searchMarker.setLngLat([aligned, coords.lat]);
          }
          searchLabel = trimmed;
          setSearchTooltip(trimmed);
          if (coordsChanged) {
            flyToSearch(coords);
          }
        }

        function apply(args: typeof StreetMapMountArgs.Type): void {
          if (disposed) {
            return;
          }
          const previousScopeId = lastScopeId;
          const legendOpened = args.legendOpen === true && !lastLegendOpen;
          lastLegendOpen = args.legendOpen === true;
          const poiPanelOpened = args.poiPanelOpen === true && !lastPoiPanelOpen;
          lastPoiPanelOpen = args.poiPanelOpen === true;
          currentPoiPrefs = {
            mode: args.poiMode,
            density: args.poiDensity,
            categories: { ...args.poiCategories },
          };
          const nextScrollDayId = args.scrollDayId ?? "";
          const scrollDayChanged = nextScrollDayId !== lastScrollDayId;
          currentScrollDayId = nextScrollDayId;
          lastScrollDayId = nextScrollDayId;
          const nextHoveredEntryId = args.hoveredEntryId ?? "";
          hoveredEntryId = nextHoveredEntryId;
          const nextResumeFollow = args.resumeFollow ?? 0;
          const resumeRequested = nextResumeFollow !== lastResumeFollow;
          if (resumeRequested) {
            lastResumeFollow = nextResumeFollow;
            scrollFollowPaused = false;
          }
          const scopeChanged = args.scopeId !== lastScopeId;
          const scopeCleared = scopeChanged && args.scopeId === "" && previousScopeId !== "";
          const selectionCleared = args.selectedId === "" && lastSelectedId !== "";
          lastScopeId = args.scopeId;
          if (scopeChanged && scrollFollowPaused) {
            scrollFollowPaused = false;
            offer(StreetMapMessage.SetScrollFollowPaused({ paused: false }));
          }
          if ((legendOpened || poiPanelOpened) && (popupOpen || legPopupOpen || poiPopupOpen)) {
            closePopupProgrammatically();
            closeLegPopup();
            closePoiPopup();
            suppressedPopupSelection = args.selectedId;
            if (lastSelectedId !== "") {
              lastSelectedId = "";
              offer(StreetMapMessage.Select({ id: "" }));
            }
          }
          if (scopeCleared) {
            closePopupProgrammatically();
            closeLegPopup();
            closePoiPopup();
            if (args.selectedId !== "") {
              suppressedPopupSelection = args.selectedId;
            }
          } else if (scopeChanged && args.scopeId !== "") {
            suppressedPopupSelection = "";
          }
          if (selectionCleared) {
            closePopupProgrammatically();
            closeLegPopup();
          }
          if (args.zoomIn !== lastZoomIn) {
            lastZoomIn = args.zoomIn;
            pendingPopupClamp = true;
            const around = visibleViewportCenter();
            map.easeTo({
              zoom: Math.min(MAP_MAX_ZOOM, map.getZoom() + 1),
              ...(around !== undefined ? { around } : {}),
              duration: reducedMotion() ? 0 : ZOOM_BUTTON_DURATION_MS,
            });
          }
          if (args.zoomOut !== lastZoomOut) {
            lastZoomOut = args.zoomOut;
            pendingPopupClamp = true;
            const around = visibleViewportCenter();
            map.easeTo({
              zoom: Math.max(MAP_MIN_ZOOM, map.getZoom() - 1),
              ...(around !== undefined ? { around } : {}),
              duration: reducedMotion() ? 0 : ZOOM_BUTTON_DURATION_MS,
            });
          }

          const projection = getCachedMapProjection(args.trip, args.scopeId, args.flights);
          pins = projection.pins;
          clusters =
            args.scopeId === ""
              ? buildOverviewCityClusters(args.trip, projection.pins, computeDayLabels(args.trip))
              : [];
          entryModeById = new Map<string, Mode>();
          for (const entry of args.trip.entries) {
            if (entry.mode !== undefined) {
              entryModeById.set(entry.id, entry.mode);
            }
          }

          const nextAllPoints: LatLon[] = [];
          const nextScopePoints: LatLon[] = [];
          for (const pin of projection.pins) {
            const pt = worldPointToLatLng({ x: pin.x, y: pin.y });
            const point: LatLon = { lat: pt[0], lon: pt[1] };
            nextAllPoints.push(point);
            if (pin.inScope) {
              nextScopePoints.push(point);
            }
          }
          for (const leg of projection.legs) {
            const fromPt = worldPointToLatLng({ x: leg.fromX, y: leg.fromY });
            const toPt = worldPointToLatLng({ x: leg.toX, y: leg.toY });
            const fromPoint: LatLon = { lat: fromPt[0], lon: fromPt[1] };
            const toPoint: LatLon = { lat: toPt[0], lon: toPt[1] };
            nextAllPoints.push(fromPoint, toPoint);
            if (leg.inScope) {
              nextScopePoints.push(fromPoint, toPoint);
            }
          }
          allBounds = boundsFromLatLons(nextAllPoints);
          scopeBounds = boundsFromLatLons(nextScopePoints);

          // Drop derived generic links when an explicit mode leg connects the same endpoints.
          const explicitLegPairs = new Set<string>();
          for (const leg of projection.legs) {
            if (!leg.id.startsWith("link:") && leg.fromPlaceId && leg.toPlaceId) {
              explicitLegPairs.add(`${leg.fromPlaceId}->${leg.toPlaceId}`);
            }
          }
          const visibleLegsNext = resolveDerivedLegModes(
            projection.legs.filter((leg) => {
              if (!leg.id.startsWith("link:") || !leg.fromPlaceId || !leg.toPlaceId) {
                return true;
              }
              return !explicitLegPairs.has(`${leg.fromPlaceId}->${leg.toPlaceId}`);
            }),
            args.trip,
          );
          syncLegs(visibleLegsNext);
          const detourFitRequested = syncDetour(args.detour ?? null);
          syncMarkers(projection.pins, args.selectedId, args.scopeId);
          syncProposalMarkers(args.trip, args.scopeId);
          currentTrip = args.trip;
          currentPingMode = args.pingMode === true;
          currentActivePingId = args.activePingId ?? "";
          currentDraftPing = args.draftPing ?? null;
          node.classList.toggle("is-ping-mode", currentPingMode);
          syncPingMarkers(args.trip, currentActivePingId);
          syncDraftPingMarker(currentDraftPing);
          updateAnchor(true);
          currentPeers = args.peers ?? [];
          currentFollowingId = args.followingClientId ?? "";
          renderPeers();
          if (currentFollowingId !== "") {
            const targetPeer = currentPeers.find((peer) => peer.clientId === currentFollowingId);
            if (targetPeer) {
              const followKey = `${targetPeer.clientId}:${targetPeer.lat.toFixed(5)}:${targetPeer.lon.toFixed(5)}`;
              if (followKey !== lastFollowedKey) {
                lastFollowedKey = followKey;
                const alignedLon = alignLonToReference(targetPeer.lon, map.getCenter().lng);
                map.easeTo({
                  center: [alignedLon, targetPeer.lat],
                  padding: resolveVisibleMapPadding(),
                  duration: 320,
                });
              }
            }
          } else {
            lastFollowedKey = "";
          }
          syncCenterDataset();

          // Always close open popups when changing focus day/scope so stale cards never linger.
          if (scopeChanged) {
            closePopupProgrammatically();
            closeLegPopup();
            closePoiPopup();
            suppressedPopupSelection = args.selectedId;
            lastPopupPinId = "";
            popupKey = "";
            popupLatLngKey = "";
          }

          syncPopup(args.trip, args.selectedId);
          syncPoiStyling(false);
          updateZoomClass();

          const nextCamera: MapCameraState = {
            hasLocations: projection.bounds !== null,
            flights: args.flights,
          };
          const fitRequested = args.fit !== lastFit;
          const fitFocusRequested = args.fitFocus !== lastFitFocus;
          const flightsChanged = cameraState !== null && cameraState.flights !== nextCamera.flights;
          if (fitRequested) {
            lastFit = args.fit;
          }
          if (fitFocusRequested) {
            lastFitFocus = args.fitFocus;
          }

          if (detourFitRequested && detourBounds !== null) {
            fitToBounds(detourBounds, true, "detour");
          } else if (fitFocusRequested && scopeBounds !== null) {
            fitToBounds(scopeBounds, true, "focus");
          } else if (resumeRequested && args.scopeId === "" && nextScrollDayId !== "") {
            fitToScrollDay(nextScrollDayId, true);
          } else if (scopeChanged) {
            if (args.scopeId !== "" && scopeBounds !== null) {
              fitToBounds(scopeBounds, true, "focus");
            } else if (args.scopeId === "" && allBounds !== null) {
              fitToBounds(allBounds, true, "all");
            } else if (shouldFitMapCamera(cameraState, nextCamera) || fitRequested) {
              fitToBounds(allBounds, fitRequested || flightsChanged, "all");
            }
          } else if (fitRequested) {
            pauseScrollFollow();
            fitToBounds(allBounds, true, "all");
          } else if (shouldFitMapCamera(cameraState, nextCamera)) {
            if (
              cameraState === null &&
              args.scopeId === "" &&
              nextScrollDayId !== "" &&
              !scrollFollowPaused &&
              currentDetour === null &&
              fitToScrollDay(nextScrollDayId, false)
            ) {
              lastFitTarget = "all";
            } else {
              fitToBounds(allBounds, flightsChanged, "all");
            }
          } else if (
            scrollDayChanged &&
            args.scopeId === "" &&
            nextScrollDayId !== "" &&
            !scrollFollowPaused &&
            currentDetour === null
          ) {
            fitToScrollDay(nextScrollDayId, true);
          }
          cameraState = nextCamera;
          updateClusterMode();

          syncSearch(args.lat, args.lon, args.label);
        }

        apply(initialArgs);
        yield* Stream.runForEach(changes, (args) => Effect.sync(() => apply(args)));
      }),
    ),
);

const POI_DETAIL_LEVELS: readonly PoiDensity[] = [0, 1, 2, 3];

export const StreetMap = Html.component({
  name: "StreetMap",
  props: StreetMapProps,
  model: StreetMapModel,
  message: StreetMapMessage,
  events: StreetMapEvents,
}).make({
  init: () => {
    const poiPrefs = loadPoiPreferences();
    return {
      zoomIn: 0,
      zoomOut: 0,
      fit: 0,
      fitFocus: 0,
      legendOpen: false,
      poiPanelOpen: false,
      poiMode: poiPrefs.mode,
      poiDensity: poiPrefs.density,
      poiCategories: poiPrefs.categories,
      scrollFollowPaused: false,
      resumeFollow: 0,
      provider: "openfreemap" as const,
    };
  },
  update: {
    Select: ($, { id }) => $.emit(StreetMapEvents.Select({ id })),
    Locate: ($, { lat, lon }) => $.emit(StreetMapEvents.Locate({ lat, lon })),
    QuickSavePoi: ($, { lat, lon, name, address, dayId }) =>
      $.emit(StreetMapEvents.QuickSave({ lat, lon, name, address, dayId })),
    AddPoiDetails: ($, { lat, lon, name, address }) =>
      $.emit(StreetMapEvents.Add({ lat, lon, name, address })),
    DropPing: ($, { lat, lon }) => $.emit(StreetMapEvents.DropPing({ lat, lon })),
    SelectPing: ($, { id }) => $.emit(StreetMapEvents.SelectPing({ id })),
    CursorMove: ($, { lat, lon }) => $.emit(StreetMapEvents.CursorMove({ lat, lon })),
    UserPan: ($) => $.emit(StreetMapEvents.UserPan()),
    FocusPeer: ($, { clientId }) => $.emit(StreetMapEvents.FocusPeer({ clientId })),
    Offline: ($) => $.emit(StreetMapEvents.Offline()),
    MapProviderChanged: ($, { provider }) => $.set({ ...$.model, provider }),
    ClickedZoomIn: ($) => $.evolve({ zoomIn: (value) => value + 1 }),
    ClickedZoomOut: ($) => $.evolve({ zoomOut: (value) => value + 1 }),
    ClickedFit: ($) => $.evolve({ fit: (value) => value + 1 }),
    ClickedFitFocus: ($) => $.evolve({ fitFocus: (value) => value + 1 }),
    ClickedToggleLegend: ($) =>
      $.set({ ...$.model, legendOpen: !$.model.legendOpen, poiPanelOpen: false }),
    CloseLegend: ($) => $.evolve({ legendOpen: () => false }),
    ClickedTogglePoiPanel: ($) =>
      $.set({ ...$.model, poiPanelOpen: !$.model.poiPanelOpen, legendOpen: false }),
    ClosePoiPanel: ($) => $.evolve({ poiPanelOpen: () => false }),
    SetPoiMode: ($, { mode }) => {
      const next = { ...$.model, poiMode: mode };
      savePoiPreferences({
        mode: next.poiMode,
        density: next.poiDensity,
        categories: next.poiCategories,
      });
      return $.set(next);
    },
    SetPoiDensity: ($, { density }) => {
      const next = { ...$.model, poiDensity: density };
      savePoiPreferences({
        mode: next.poiMode,
        density: next.poiDensity,
        categories: next.poiCategories,
      });
      return $.set(next);
    },
    SetPoiCategories: ($, { categories }) => {
      const hasAnyEnabled = POI_CATEGORIES.some((meta) => categories[meta.id]);
      const next = {
        ...$.model,
        poiMode: "custom" as const,
        poiDensity: hasAnyEnabled && $.model.poiDensity === 0 ? (2 as const) : $.model.poiDensity,
        poiCategories: categories,
      };
      savePoiPreferences({
        mode: next.poiMode,
        density: next.poiDensity,
        categories: next.poiCategories,
      });
      return $.set(next);
    },
    SetScrollFollowPaused: ($, { paused }) => $.evolve({ scrollFollowPaused: () => paused }),
    ClickedFollowScroll: ($) =>
      $.evolve({
        scrollFollowPaused: () => false,
        resumeFollow: (value) => value + 1,
      }),
  },
  view: (h, model) => {
    const trip = h.props.trip;
    const scopeId = h.props.scopeId;
    const projection = getCachedMapProjection(trip, scopeId, h.props.flights);
    const showFitFocus = scopeId !== "" && projection.scopeBounds !== null;
    const isEmpty = projection.pins.length === 0;
    const scrollDayId = h.props.scrollDayId ?? "";
    const showFollowPill = model.scrollFollowPaused && scopeId === "" && scrollDayId !== "";
    const title = trip.title.trim();
    const mapLabel = title === "" ? "Street map" : `Street map for ${title}`;
    const control = (
      label: string,
      key: string,
      message: StreetMapMessage,
      paths: readonly string[],
      extraClass?: string,
    ) =>
      h.button
        .key(key)
        .attr("type", "button")
        .class("street-control", extraClass)
        .attr("aria-label", label)
        .attr("title", label)
        .on("click", message)
        .children(
          h.svg
            .attrs({
              width: "16",
              height: "16",
              viewBox: "0 0 16 16",
              "aria-hidden": "true",
              fill: "none",
              stroke: "currentColor",
              "stroke-width": "1.6",
              "stroke-linecap": "round",
              "stroke-linejoin": "round",
            })
            .children(paths.map((d) => h.path.attr("d", d))),
        );
    const legendDaySwatches = DAY_PALETTE.map((color, index) =>
      h.span
        .key(`legend-day-${index}`)
        .class("street-legend__day-dot")
        .style({ backgroundColor: color })
        .children(String(index + 1)),
    );
    const legendIdeaSwatches = AREA_PALETTE.map((color, index) =>
      h.span
        .key(`legend-area-${index}`)
        .class("street-legend__idea-dot")
        .style({ borderColor: color })
        .children(""),
    );
    const renderMonoIcon = (
      primitives: readonly IconPrimitive[],
      size: string,
      extraClass?: string,
    ) =>
      h.svg
        .class(extraClass)
        .attrs({
          width: size,
          height: size,
          viewBox: "0 0 16 16",
          "aria-hidden": "true",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.5",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
        })
        .children(
          primitives.map((item) => {
            if (item.tag === "circle") {
              return h.circle.attrs(item.attrs);
            }
            if (item.tag === "rect") {
              return h.rect.attrs(item.attrs);
            }
            return h.path.attrs(item.attrs);
          }),
        );
    const legendLines = LEGEND_MODES.map((mode) => {
      const dash = legDash(mode);
      const attrs: Record<string, string> = {
        x1: "2",
        y1: "5",
        x2: "26",
        y2: "5",
        stroke: legColor(mode),
        "stroke-width": "2.4",
        "stroke-linecap": "round",
      };
      if (dash !== undefined) {
        attrs["stroke-dasharray"] = dash;
      }
      return h.li
        .key(`legend-mode-${mode}`)
        .class("street-legend__line-row")
        .children(
          h.svg
            .class("street-legend__line", `street-legend__line--${mode}`)
            .attrs({
              width: "28",
              height: "10",
              viewBox: "0 0 28 10",
              "aria-hidden": "true",
            })
            .children(h.line.attrs(attrs)),
          renderMonoIcon(modeIconPrimitives(mode), "12", "street-legend__mode-icon"),
          h.span.children(modeLabel(mode)),
        );
    });
    const legendCard = model.legendOpen
      ? h.div
          .class("street-map__legend-card")
          .attr("id", LEGEND_ID)
          .attrs({ role: "group", "aria-label": "Map legend" })
          .children(
            h.div.class("street-legend__title").children("Map legend"),
            h.div
              .class("street-legend__section")
              .children(
                h.div.class("street-legend__heading").children("Day stops"),
                h.div.class("street-legend__swatches").children(legendDaySwatches),
              ),
            h.div
              .class("street-legend__section")
              .children(
                h.div.class("street-legend__heading").children("Loose ideas"),
                h.div.class("street-legend__swatches").children(legendIdeaSwatches),
              ),
            h.div.class("street-legend__section").children(
              h.div.class("street-legend__heading").children("Stays"),
              h.div.class("street-legend__swatches").children(
                h.span
                  .class("street-legend__stay-dot")
                  .attr("aria-hidden", "true")
                  .children(renderMonoIcon(kindIconPrimitives("stay"), "12")),
              ),
            ),
            h.ul.class("street-legend__lines").children(legendLines),
          )
      : null;
    const smartPoiContext = resolveSmartPoiContext(trip, scopeId, h.props.selectedId);
    const effectivePoiCategories = resolveEffectivePoiCategories(
      {
        mode: model.poiMode,
        density: model.poiDensity,
        categories: model.poiCategories,
      },
      smartPoiContext,
    );
    const allCategoriesSelected =
      model.poiDensity > 0 &&
      POI_CATEGORIES.every((category) => effectivePoiCategories[category.id]);
    const anyCategorySelected =
      model.poiDensity > 0 &&
      POI_CATEGORIES.some((category) => effectivePoiCategories[category.id]);
    const poiCard = model.poiPanelOpen
      ? h.div
          .class("street-map__poi-card")
          .attr("id", POI_PANEL_ID)
          .attrs({ role: "group", "aria-label": "Map places filter" })
          .children(
            h.div.class("street-poi__head").children(
              h.span.class("street-legend__title").children("Map places"),
              h.button
                .key("poi-smart-mode")
                .attr("type", "button")
                .class("street-poi__smart-btn", model.poiMode === "smart" && "is-active")
                .attr("aria-pressed", model.poiMode === "smart" ? "true" : "false")
                .attr(
                  "title",
                  model.poiMode === "smart"
                    ? "Automatically adjusts places to match your itinerary"
                    : "Switch back to automatic itinerary-aware places",
                )
                .on(
                  "click",
                  StreetMapMessage.SetPoiMode({
                    mode: model.poiMode === "smart" ? "custom" : "smart",
                  }),
                )
                .children("Auto"),
            ),
            h.p
              .class("street-poi__hint")
              .children(
                model.poiDensity === 0
                  ? "Map places hidden"
                  : model.poiMode === "smart"
                    ? (smartPoiContext.reasons[0] ?? "Auto: matching your trip")
                    : "Custom filter",
              ),
            h.div.class("street-poi__detail-row").children(
              h.span.class("street-poi__slider-title").children("Detail"),
              h.div
                .class("street-poi__segments")
                .attrs({ role: "group", "aria-label": "Map place detail" })
                .children(
                  POI_DETAIL_LEVELS.map((level) =>
                    h.button
                      .key(`poi-detail-${level}`)
                      .attr("type", "button")
                      .class("street-poi__seg", model.poiDensity === level && "is-active")
                      .attr("aria-pressed", model.poiDensity === level ? "true" : "false")
                      .on("click", StreetMapMessage.SetPoiDensity({ density: level }))
                      .children(POI_DENSITY_LABELS[level]),
                  ),
                ),
            ),
            h.div.class("street-poi__cats-head").children(
              h.span.class("street-poi__slider-title").children("Categories"),
              h.div.class("street-poi__bulk").children(
                h.button
                  .key("poi-cat-all")
                  .attr("type", "button")
                  .class("street-poi__bulk-btn")
                  .attr("aria-label", "Show all place categories")
                  .attr("disabled", allCategoriesSelected ? "" : undefined)
                  .on(
                    "click",
                    StreetMapMessage.SetPoiCategories({ categories: allPoiCategories(true) }),
                  )
                  .children("All"),
                h.span.class("street-poi__bulk-sep").attr("aria-hidden", "true").children("·"),
                h.button
                  .key("poi-cat-clear")
                  .attr("type", "button")
                  .class("street-poi__bulk-btn")
                  .attr("aria-label", "Clear all place categories")
                  .attr("disabled", !anyCategorySelected ? "" : undefined)
                  .on(
                    "click",
                    StreetMapMessage.SetPoiCategories({ categories: allPoiCategories(false) }),
                  )
                  .children("Clear"),
              ),
            ),
            h.div
              .class("street-poi__cats", model.poiDensity === 0 && "is-muted")
              .attrs({ role: "group", "aria-label": "Place categories" })
              .children(
                POI_CATEGORIES.map((category) => {
                  const active = model.poiDensity > 0 && effectivePoiCategories[category.id];
                  const nextCategories = {
                    ...effectivePoiCategories,
                    [category.id]: !active,
                  };
                  return h.button
                    .key(`poi-cat-${category.id}`)
                    .attr("type", "button")
                    .class("street-poi__cat", active && "is-active")
                    .attr("aria-pressed", active ? "true" : "false")
                    .attr("title", category.label)
                    .style({
                      "--poi-cat-light": category.lightColor,
                      "--poi-cat-dark": category.darkColor,
                    })
                    .on("click", StreetMapMessage.SetPoiCategories({ categories: nextCategories }))
                    .children(
                      renderMonoIcon(
                        poiCategoryIconPrimitives(category.id),
                        "13",
                        "street-poi__icon",
                      ),
                      h.span.class("street-poi__cat-label").children(category.shortLabel),
                    );
                }),
              ),
          )
      : null;
    const poiToggle = h.button
      .key("poi-toggle")
      .attr("type", "button")
      .class(
        "street-control",
        "street-map__poi-toggle",
        model.poiPanelOpen && "is-open",
        model.poiDensity === 0 && "is-off",
      )
      .attr("aria-label", model.poiPanelOpen ? "Hide map places filter" : "Show map places filter")
      .attr("aria-expanded", model.poiPanelOpen ? "true" : "false")
      .attr("aria-controls", POI_PANEL_ID)
      .attr(
        "title",
        `Map places (${POI_DENSITY_LABELS[model.poiDensity]}${model.poiMode === "smart" ? " · Auto" : ""})`,
      )
      .on("click", StreetMapMessage.ClickedTogglePoiPanel())
      .children(
        h.svg
          .attrs({
            width: "15",
            height: "15",
            viewBox: "0 0 16 16",
            "aria-hidden": "true",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
          .children(
            h.path.attr("d", "M8 14s4.5-4.1 4.5-7.6a4.5 4.5 0 1 0-9 0C3.5 9.9 8 14 8 14z"),
            h.circle.attrs({ cx: "8", cy: "6.4", r: "1.6" }),
          ),
        h.span.class("street-map__poi-toggle-label").children("Places"),
      );
    const legendToggle = h.button
      .key("legend-toggle")
      .attr("type", "button")
      .class("street-control", "street-map__legend-toggle")
      .attr("aria-label", model.legendOpen ? "Hide map legend" : "Show map legend")
      .attr("aria-expanded", model.legendOpen ? "true" : "false")
      .attr("aria-controls", LEGEND_ID)
      .attr("title", "Map legend")
      .on("click", StreetMapMessage.ClickedToggleLegend())
      .children(
        h.svg
          .attrs({
            width: "16",
            height: "16",
            viewBox: "0 0 16 16",
            "aria-hidden": "true",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": "1.6",
            "stroke-linecap": "round",
            "stroke-linejoin": "round",
          })
          .children(
            h.path.attr("d", "M3 4.2h1M6.4 4.2h6.6"),
            h.path.attr("d", "M3 8h1M6.4 8h6.6"),
            h.path.attr("d", "M3 11.8h1M6.4 11.8h6.6"),
          ),
      );
    return h.div.class("street-map").children(
      h.div
        .class("street-map__canvas")
        .attrs({ role: "region", "aria-label": mapLabel })
        .onMount(
          StreetMapMount({
            trip,
            selectedId: h.props.selectedId,
            scopeId,
            flights: h.props.flights,
            lat: h.props.lat,
            lon: h.props.lon,
            label: h.props.label,
            detour: h.props.detour ?? null,
            scrollDayId,
            hoveredEntryId: h.props.hoveredEntryId ?? "",
            resumeFollow: model.resumeFollow,
            zoomIn: model.zoomIn,
            zoomOut: model.zoomOut,
            fit: model.fit,
            fitFocus: model.fitFocus,
            legendOpen: model.legendOpen,
            poiPanelOpen: model.poiPanelOpen,
            poiMode: model.poiMode,
            poiDensity: model.poiDensity,
            poiCategories: model.poiCategories,
            pingMode: h.props.pingMode === true,
            activePingId: h.props.activePingId ?? "",
            draftPing: h.props.draftPing ?? null,
            peers: h.props.peers ?? [],
            followingClientId: h.props.followingClientId ?? "",
          }),
        ),
      h.div
        .class("street-map__empty-hint", !isEmpty && "is-hidden")
        .attr("aria-hidden", isEmpty ? "false" : "true")
        .children("Search a place or type @city in your outline to pin stops"),
      showFollowPill
        ? h.button
            .key("follow-scroll")
            .attr("type", "button")
            .class("street-follow-pill")
            .attr("aria-label", "Resume following scrolled day on map")
            .on("click", StreetMapMessage.ClickedFollowScroll())
            .children(
              h.span.class("street-follow-pill__dot").attr("aria-hidden", "true").children(""),
              "Follow scroll",
            )
        : null,
      h.div
        .class("street-map__legend")
        .children(
          poiCard,
          legendCard,
          h.div.class("street-map__dock-buttons").children(legendToggle, poiToggle),
        ),
      h.div
        .class("street-map__actions")
        .attrs({ role: "group", "aria-label": "Map controls" })
        .children(
          control("Zoom in", "zoom-in", StreetMapMessage.ClickedZoomIn(), ["M8 3v10", "M3 8h10"]),
          control("Zoom out", "zoom-out", StreetMapMessage.ClickedZoomOut(), ["M3 8h10"]),
          showFitFocus
            ? control(
                "Fit focus on map",
                "fit-focus",
                StreetMapMessage.ClickedFitFocus(),
                ["M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11", "M8 5.5v5", "M5.5 8h5"],
                "street-control--focus",
              )
            : null,
          control("Fit trip on map", "fit", StreetMapMessage.ClickedFit(), [
            "M2 6V2h4",
            "M10 2h4v4",
            "M14 10v4h-4",
            "M6 14H2v-4",
          ]),
        ),
      h.div
        .class("street-map__attribution")
        .children(
          ...(model.provider === "amazon-location"
            ? [
                h.span("© "),
                h.a
                  .attr("href", HERE_ATTRIBUTION_URL)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .children("HERE"),
              ]
            : [
                h.span("© "),
                h.a
                  .attr("href", OSM_COPYRIGHT_URL)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .children(
                    h.span.class("street-map__attr-long").children("OpenStreetMap contributors"),
                    h.span.class("street-map__attr-short").children("OSM"),
                  ),
                h.span(" · "),
                h.a
                  .attr("href", OPENFREEMAP_URL)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .children("OpenFreeMap"),
                h.span(" · "),
                h.a
                  .attr("href", OPENMAPTILES_URL)
                  .attr("target", "_blank")
                  .attr("rel", "noopener noreferrer")
                  .children("OpenMapTiles"),
              ]),
        ),
    );
  },
});
