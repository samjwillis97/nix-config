// Import local fonts and Field & Atlas tokens first so Vite bundles every asset.
import "../../design-system/foundations/typography.css";
import "./tokens.css";
import "./style.css";
import "./mobile.css";
import "./bundleA.css";
import "./bundleB.css";
import "./bundleC.css";
import "./print.css";
import { Effect } from "effect";
import { BrowserHost } from "effect/ui/html";
import { App, Message, type Event, type State } from "./App.ts";
import { createAgent, type Agent } from "./agent.ts";
import { exampleTrip } from "./example.ts";
import { locateUnlocatedPlaces } from "./geocode.ts";
import { defaultDayId } from "./dayLabels.ts";
import { savePlaceActions } from "./savePlace.ts";
import { parsePastedItinerary } from "./pasteImport.ts";
import type { PasteImportMode } from "./pasteImport.ts";
import { confirmActionsForAwsStorage, probeLocationStatus } from "./location.ts";
import { describeChanges } from "./changes.ts";
import { buildRouteBranchActions } from "./routeBranchApply.ts";
import { encode, openStore, type Store } from "./store.ts";
import { registerWaybookWebMcp } from "./webmcp.ts";
import type { WaybookToolMutation } from "./toolRegistry.ts";
import { fetchLiveFxRates, parseDecimalInput } from "./fx.ts";
import { previewDetour, previewRouteBranch } from "./detour.ts";
import type { RouteBranchInput, RouteBranchStop } from "./detour.ts";
import { activeOptionOf } from "./model.ts";
import { parseInlineCost, stripInlineCost } from "./smartTime.ts";
import {
  CURSOR_CHAT_EMPTY_IDLE_MS,
  CURSOR_CHAT_FADE_MS,
  CURSOR_CHAT_SUBMIT_IDLE_MS,
  CURSOR_CHAT_TYPED_IDLE_MS,
  computeAnchoredCardPlacement,
  computeCursorChatPlacement,
  createCursorChatFadeController,
  createWhisperThrottle,
} from "./presence.ts";
import { defaultLensConfig, loadKeptLens, parseLensCommandId, saveKeptLens } from "./lenses.ts";
import {
  buildDayArcItems,
  clampDayJumpIndex,
  filterDayArcItems,
  resolveDayJumpKeyIndex,
} from "./dayArc.ts";
import { attachDayArcDomController, type DayArcDomController } from "./dayArcDom.ts";
import {
  clearOfflineCityPack,
  downloadOfflineCityPack,
  getOfflineCityPackStatus,
  MAX_OFFLINE_BYTES,
} from "./offlineTiles.ts";
import {
  createSyncManager,
  defaultRelayUrlFromLocation,
  normalizeRelayUrl,
  type SyncDeviceSummary,
  type SyncEngineEvent,
} from "./syncEngine.ts";
import { decodeReadOnlySnapshot, encodeReadOnlySnapshot, isReadOnlyShareHash } from "./passport.ts";
import {
  VOTER_NAME_STORAGE_KEY,
  buildQuickExpenseAction,
  buildToggledVotes,
  buildTravelerAddAction,
  buildTravelerRemoveAction,
  downloadPassportPng,
  downloadPassportSvg,
  downloadSnapshotJson,
  formatRemoteHumanSyncNotice,
  parseMoneyMinor,
  parseShareLinkWithMode,
  readVoterName,
  resolveDefaultVoterName,
  shouldDefaultMobileToToday,
  shouldShowAddMeToSplit,
  writeVoterName,
  type ShareModalTab,
} from "./bundleCViews.ts";
import {
  detectDefaultDeviceName,
  formatHumanActorLabel,
  readDeviceIdentity,
  writeDeviceIdentity,
  type DeviceIdentity,
} from "./identity.ts";
import {
  countGpxWaypoints,
  countIcsEvents,
  exportTripToGpx,
  exportTripToIcs,
  sanitizeExportFilename,
} from "./exportFormats.ts";
import { detectTripCountries, FIELD_CARD_PRESETS } from "./countryGuide.ts";
import {
  computeBookingRadar,
  exportBookingRadarToIcs,
  generatePackingChecklist,
  generatePrepChecklist,
} from "./readiness.ts";
import {
  buildRouteOptimizationProposal,
  canOptimizeDay,
  optimizeDayRoute,
} from "./routeOptimizer.ts";
import type { ChecklistItem } from "./types.ts";
import {
  IndexedDbVaultBackend,
  deleteEncryptedAttachment,
  deleteTripVaultAttachments,
  deleteVaultAttachment,
  downloadEncryptedAttachment,
  getVaultAttachment,
  isPreviewableImageMime,
  listEntryAttachments,
  saveVaultAttachment,
  uploadEncryptedAttachment,
  type VaultAttachmentMeta,
} from "./vault.ts";
import type {
  Day,
  Entry,
  FxRate,
  Mode as TransportMode,
  Trip,
  TripAttachment,
  Batch,
  Action,
} from "./types.ts";
import type { UndoGraph } from "./undoTree.ts";

declare global {
  interface Window {
    waybook: Agent;
  }
}

const SAVED_NOTICE_MS = 4500;
const SAVED_TIMESTAMP = "Saved just now";
const TRIP_HASH_PREFIX = "#/trip/";
const BRIDGE_ORIGIN = "http://127.0.0.1:4181";
const BRIDGE_HEALTH_URL = `${BRIDGE_ORIGIN}/api/health`;
const BRIDGE_EVENTS_URL = `${BRIDGE_ORIGIN}/api/events`;
const BRIDGE_PREF_KEY = "waybook-bridge";
const BRIDGE_PREF_ON = "on";
const BRIDGE_PREF_OFF = "off";
const BRIDGE_PROBE_TIMEOUT_MS = 1500;
const BRIDGE_SYNC_DEBOUNCE_MS = 60;
const HTTP_JSON_CONTENT_TYPE = "application/json";
const FX_CODE_PATTERN = /^[A-Z]{3}$/;
const FX_SOURCE_LIVE = "live";
const FX_SOURCE_MANUAL = "manual";
const FX_SOURCE_NONE = "none";
const FX_RATE_PRECISION = 8;
const DIALOG_COMMANDS = "commands";
const DIALOG_MAYBE = "maybe";
const DIALOG_PASTE_IMPORT = "paste-import";
const QUICK_IMPORT_AUTHOR = "Quick import";
const COMMAND_PALETTE_KEY = "k";
const DEFAULT_DAY_TITLE_PREFIX = "Day ";
const DEFAULT_BUCKET_TITLE = "Ideas";
const DEFAULT_GROUP_TITLE = "Compare options";
const BUCKET_DAY_KIND = "bucket";
const DAY_NUMBER_OFFSET = 1;
const GROUP_ENTRY_KIND: Entry["kind"] = "group";
const FLIGHT_ENTRY_KIND: Entry["kind"] = "leg";
const FLIGHT_ENTRY_MODE: TransportMode = "flight";
const STAY_ENTRY_KIND: Entry["kind"] = "stay";
const NOTE_ENTRY_KIND: Entry["kind"] = "note";
const BRANCH_NAME_PREFIX = "Alt: ";
const BRANCH_NAME_FALLBACK = "Alt route";
const BRANCH_NAME_ARROW = " → ";
const BRANCH_NAME_MAX_STOPS = 3;
const BRANCH_NAME_OVERFLOW_PREFIX = " +";
const BRANCH_NAME_SUFFIX_START = 2;
const EMPTY_DAY_ID = "";
const COMMA_DECIMAL_DIGIT_PATTERN = /,\s*\d/;
const BRIDGE_HISTORY_PATH_PREFIX = "/api/trips/";
const BRIDGE_HISTORY_PATH_SUFFIX = "/history";
const AGENT_AUTHOR = "agent";
const AGENT_LABEL_FALLBACK = "agent";
const AGENT_EDIT_NOTICE_PREFIX = "Agent (";
const AGENT_EDIT_NOTICE_MIDDLE = "): “";
const AGENT_EDIT_NOTICE_SUFFIX = "”";
const UNDO_LAST_AGENT_NOTICE = "Undid last agent edit — still kept in History";
const AGENT_NOTICE_MS = 7000;
const BOOKED_SWAP_NOTICE_PREFIX = "Switched away from booked ";
const BOOKED_SWAP_NOTICE_SUFFIX = " — Undo to restore";
const MAP_PIN_MENU_SELECTOR = ".pin-menu";
const SHARE_NOTICE_JOINING = "Joining encrypted shared trip…";
const SYNC_LOCK_NAME = "waybook-sync";
const SYNC_STATUS_CHANNEL_NAME = "waybook-sync-status";
const SYNC_REVOKED_PEER_NOTICE = "Sharing was stopped for everyone. Your local copy is safe.";
const SYNC_REVOKED_SELF_NOTICE = "Stopped sharing for everyone. Your local copy is safe.";
const SYNC_LEFT_NOTICE = "Left shared trip. Your local copy is safe.";
const SYNC_ROTATED_NOTICE = "Rotated share link and wiped the old relay mailbox.";
const REMOTE_SYNC_NOTICE = "Synced change from peer";
const REMOTE_AGENT_SYNC_PREFIX = "Updated by ";
const SYNC_JOIN_OFFLINE_ERROR =
  "Can't join the encrypted shared trip while offline. Reconnect and open the invite link again.";
const SYNC_JOIN_NO_RELAY_ERROR =
  "No sync relay URL is available. Open this invite link from the hosted Waybook site or set one in Trip settings.";
const SYNC_JOIN_MISSING_TRIP_ERROR =
  "The shared trip could not be saved locally. Try opening the invite link again.";
const SYNC_RELAY_REQUIRED_ERROR =
  "Enter a sync relay URL such as wss://waybook.williscloud.org before enabling live sync.";
const SYNC_STATUS_POLL_MS = 750;
const EMPTY_TRIP_ID = "";
const SYNC_SETTINGS_FOCUS_SELECTOR = "[data-wb-sync-settings]";
const SYNC_SETTINGS_FOCUSABLE_SELECTOR = ".wb-sync-link button:not([disabled])";
const OFFLINE_MAP_SETTINGS_FOCUS_SELECTOR = "[data-wb-offline-map-settings]";
const EXPORT_SETTINGS_FOCUS_SELECTOR = "[data-wb-export-section]";
const OFFLINE_PROGRESS_THROTTLE_MS = 80;
const BERLIN_DETOUR = {
  name: "Berlin",
  lat: 52.52,
  lon: 13.405,
  nights: 2,
} as const;
const AMSTERDAM_DETOUR = {
  name: "Amsterdam",
  lat: 52.3676,
  lon: 4.9041,
  nights: 1,
} as const;
const container = document.querySelector<HTMLElement>("#app")!;
const file = document.querySelector<HTMLInputElement>("#backup")!;

type Mode = State["mode"];
type FxRow = State["fxRows"][number];
type BridgeTripPayload = { ok?: boolean; trips?: unknown };
type BridgeWritePayload = { ok?: boolean };

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function localTodayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatRateInput(rate: number): string {
  return String(Number(rate.toPrecision(FX_RATE_PRECISION)));
}

// Accepts comma-decimal user input while leaving partial keystrokes untouched.
function normalizeDecimalText(raw: string): string {
  if (!COMMA_DECIMAL_DIGIT_PATTERN.test(raw)) {
    return raw;
  }
  if (parseDecimalInput(raw) === null) {
    return raw;
  }
  return raw.replace(",", ".");
}

// Returns a calm notice when a commit switches away from a booked option.
function bookedOptionSwapNotice(trip: Trip, actions: readonly Action[]): string {
  for (const action of actions) {
    if (action.op !== "entry.edit" || action.fields.activeOptionId === undefined) {
      continue;
    }
    const nextActiveId = action.fields.activeOptionId;
    const previousActiveId = activeOptionOf(trip, action.id);
    if (previousActiveId === undefined || previousActiveId === nextActiveId) {
      continue;
    }
    const previous = trip.entries.find((entry) => entry.id === previousActiveId);
    if (previous?.booked !== true) {
      continue;
    }
    return `${BOOKED_SWAP_NOTICE_PREFIX}${previous.title.trim()}${BOOKED_SWAP_NOTICE_SUFFIX}`;
  }
  return "";
}

function collectUsedForeignCurrencies(trip: Trip, baseCurrency: string): Set<string> {
  const used = new Set<string>();
  for (const entry of trip.entries) {
    if (entry.costCurrency && entry.costCurrency !== baseCurrency) {
      used.add(entry.costCurrency);
    }
  }
  return used;
}

// Build the editable FX rows from saved rates, foreign entry costs and draft edits.
function buildFxRows(
  trip: Trip,
  baseCurrencyInput: string,
  previous: State["fxRows"] = [],
): State["fxRows"] {
  const base = baseCurrencyInput.trim().toUpperCase();
  const used = collectUsedForeignCurrencies(trip, base);
  const previousByCode = new Map(previous.map((row) => [row.code, row]));
  const codes: string[] = [];
  const addCode = (rawCode: string) => {
    const code = rawCode.trim().toUpperCase();
    if (code === "" || code === base || codes.includes(code)) {
      return;
    }
    codes.push(code);
  };
  for (const code of Object.keys(trip.fxRates ?? {})) {
    addCode(code);
  }
  for (const code of used) {
    addCode(code);
  }
  for (const row of previous) {
    addCode(row.code);
  }
  const rows: FxRow[] = [];
  for (const code of codes) {
    const prior = previousByCode.get(code);
    if (prior) {
      rows.push({ ...prior, used: used.has(code) });
      continue;
    }
    const saved = trip.fxRates?.[code];
    if (saved) {
      rows.push({
        code,
        value: formatRateInput(saved.rate),
        source: saved.source,
        updatedAt: saved.updatedAt,
        used: used.has(code),
      });
      continue;
    }
    rows.push({
      code,
      value: "",
      source: FX_SOURCE_NONE,
      updatedAt: "",
      used: used.has(code),
    });
  }
  return rows;
}

interface TripLocation {
  id: string;
  mode: Mode;
  scopeId: string;
}

function tripHash(id: string, mode: Mode, scopeId: string): string {
  if (id === "") {
    return "";
  }
  const params = new URLSearchParams();
  if (mode !== "plan") {
    params.set("mode", mode);
  }
  if (scopeId !== "") {
    params.set("scope", scopeId);
  }
  const query = params.toString();
  return `${TRIP_HASH_PREFIX}${encodeURIComponent(id)}${query === "" ? "" : `?${query}`}`;
}

function readTripLocation(): TripLocation {
  const empty: TripLocation = { id: "", mode: "plan", scopeId: "" };
  if (!location.hash.startsWith(TRIP_HASH_PREFIX)) {
    return empty;
  }
  const rest = location.hash.slice(TRIP_HASH_PREFIX.length);
  const separator = rest.indexOf("?");
  const rawId = separator >= 0 ? rest.slice(0, separator) : rest;
  let id: string;
  try {
    id = decodeURIComponent(rawId);
  } catch {
    return empty;
  }
  if (id === "") {
    return empty;
  }
  const params = new URLSearchParams(separator >= 0 ? rest.slice(separator + 1) : "");
  return {
    id,
    mode: params.get("mode") === "travel" ? "travel" : "plan",
    scopeId: params.get("scope") ?? "",
  };
}

function writeTripHash(hash: string) {
  if (location.hash === hash) {
    return;
  }
  history.replaceState(null, "", hash === "" ? `${location.pathname}${location.search}` : hash);
}

// Request durable storage when the browser supports it and report the result honestly.
async function requestStoragePersistence(): Promise<boolean | null> {
  try {
    const request = navigator.storage?.persist?.();
    if (request) {
      return await request;
    }
    return (await navigator.storage?.persisted?.()) ?? null;
  } catch {
    return null;
  }
}

const initialLocation = readTripLocation();

const closed = {
  dialog: "",
  draftTrip: null,
  entry: null,
  error: "",
  previewItems: [] as State["previewItems"],
  fxRows: [] as State["fxRows"],
  fxBusy: false,
  readinessStatus: "",
  budgetStatus: "",
  snapshotError: "",
  formulaTarget: null as State["formulaTarget"],
};

const initial: State = {
  ...closed,
  dismiss: 0,
  saved: "",
  savedAgentEdit: false,
  focus: null,
  online: navigator.onLine,
  street: navigator.onLine && localStorage.getItem("waybook-map") !== "atlas",
  mapOpen: false,
  mastMenuOpen: false,
  dayJumpOpen: false,
  dayJumpQuery: "",
  dayJumpActiveIndex: 0,
  mode: initialLocation.mode,
  railTab: initialLocation.mode === "travel" ? "today" : "days",
  sheetDetent: "default",
  ideaDraft: "",
  pingMode: false,
  activePingId: "",
  pingDraft: null,
  pingCommentDraft: "",
  mobileTab: initialLocation.mode === "travel" ? "today" : "plan",
  mobileOverflowOpen: false,
  mobileCaptureMode: null,
  mobileMapCardId: "",
  scopeId: initialLocation.scopeId,
  scrollDayId: "",
  hoveredEntryId: "",
  gapFilter: "all",
  trips: [],
  id: initialLocation.id,
  selectedId: "",
  busy: false,
  canUndo: false,
  flights: false,
  title: "",
  window: "",
  currency: "",
  startDate: "",
  json: "",
  pasteText: "",
  pasteTargetDayId: "",
  quickImportMode: "auto",
  quickImportGroupId: "",
  editingTitle: false,
  titleDraft: "",
  dark: matchMedia("(prefers-color-scheme: dark)").matches,
  storagePersisted: null,
  lastSavedAt: "",
  bridgeConnected: false,
  bridgeBusy: false,
  bridgeError: "",
  webmcpStatus: { supported: false, surface: "none", registeredCount: 0 },
  historyGraph: null,
  detourSlots: [],
  activeDetourIndex: 0,
  detourCandidate: null,
  routeBranchPreview: null,
  routeBranchDraft: null,
  previewProposalId: "",
  previewChecklist: [],
  lensPickerOpen: false,
  activeLens: null,
  lensTweakOpen: false,
  formulaTarget: null,
  formulaIncludeIdeas: false,
  formulaSplitPercent: 100,
  formulaDisplayCurrency: "",
  syncEnabled: false,
  syncState: "local",
  syncPeerCount: 0,
  syncPendingCount: 0,
  syncError: "",
  syncRelayUrl: "",
  syncShareLink: "",
  syncReadOnlyShareLink: "",
  syncRole: "editor",
  syncIsOwner: false,
  syncCoOwnerLink: "",
  syncSeenDevices: [],
  livePeers: [],
  followingClientId: "",
  whisperOpen: false,
  whisperDraft: "",
  whisperLocked: false,
  whisperFading: false,
  offlineMapStatus: null,
  offlineMapProgress: null,
  offlineMapBusy: false,
  offlineMapError: "",
  attachmentCounts: [],
  drawerAttachments: [],
  vaultBusy: false,
  vaultError: "",
  ticketModal: null,
  fieldGuideTab: "countries",
  fieldGuideCountryCode: "",
  fieldGuideSearch: "",
  fieldCardDraftCategory: "allergy",
  fieldCardDraftHeadline: "",
  fieldCardDraftDetail: "",
  fieldCardFullscreen: false,
  readinessTab: "radar",
  readinessDraftText: "",
  readinessStatus: "",
  budgetTab: "budget",
  budgetQuickExpense: {
    title: "",
    amount: "",
    currency: "",
    paidBy: "",
    splitEqually: true,
  },
  budgetNewTravelerName: "",
  budgetStatus: "",
  shareTab: "live",
  snapshotStripNotes: false,
  snapshotUrl: "",
  snapshotEncodedBytes: 0,
  snapshotTooLarge: false,
  snapshotError: "",
  passportTheme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
  readOnlySource: "",
  readOnlyTrip: null,
  identityPersonName: "",
  identityDeviceName: "",
  showJoinIdentityPrompt: false,
  joinIdentityNameDraft: "",
  joinIdentityDeviceDraft: "",
  joinIdentityAddToSplit: true,
};

function run(store: Store) {
  container.replaceChildren();
  // Every state change rewrites the hash, so read an invite/snapshot link before the first.
  const initialHash = window.location.hash;
  const initialSnapshotHash =
    initialHash.startsWith("#snapshot/") && isReadOnlyShareHash(initialHash) ? initialHash : null;
  const initialShareLink = parseShareLinkWithMode(initialHash);
  let currentIdentity: DeviceIdentity = readDeviceIdentity(
    window.localStorage,
    detectDefaultDeviceName(navigator.userAgent, navigator.platform),
  );
  const api = createAgent(store, {
    getDefaultAuthorLabel: () => formatHumanActorLabel(currentIdentity),
  });
  window.waybook = api;
  let state: State = {
    ...initial,
    identityPersonName: currentIdentity.personName,
    identityDeviceName: currentIdentity.deviceName,
  };
  let render = (_state: State) => {};
  let dayArcController: DayArcDomController | null = null;
  let readVersion = 0;
  let savedTimer: number | undefined;
  let dialogReturnFocus: HTMLElement | null = null;
  let lastFocusedElement: HTMLElement | null = null;
  const acknowledgedAgentHeads = new Map<string, string>();
  let lastLoadedLensTripId = "";
  let pendingAgentCheckTripId: string | null = null;
  let pendingShareJoinTripId: string | null = null;
  let preserveShareHash = false;
  let syncStatusTimer: number | undefined;
  let offlineMapAbort: AbortController | null = null;
  let offlineStatusVersion = 0;
  let vaultVersion = 0;
  const browserVault = new IndexedDbVaultBackend();
  const pendingAttachmentDownloads = new Map<string, Promise<Blob | null>>();
  const retryAttachmentAfter = new Map<string, number>();
  let lastReconciledTripId = "";
  let lastReconciledManifestKey = "";
  const ATTACHMENT_RETRY_COOLDOWN_MS = 30_000;
  const vaultFileInput = document.createElement("input");
  vaultFileInput.type = "file";
  vaultFileInput.accept = "application/pdf,image/*";
  vaultFileInput.multiple = true;
  vaultFileInput.style.display = "none";

  function buildAttachmentCounts(
    localItems: readonly VaultAttachmentMeta[],
    trip: Trip | undefined,
  ): Array<{ entryId: string; count: number }> {
    const seenIds = new Set<string>();
    const counts = new Map<string, number>();
    for (const item of localItems) {
      if (seenIds.has(item.id)) {
        continue;
      }
      seenIds.add(item.id);
      counts.set(item.entryId, (counts.get(item.entryId) ?? 0) + 1);
    }
    for (const att of trip?.attachments ?? []) {
      if (seenIds.has(att.id)) {
        continue;
      }
      seenIds.add(att.id);
      counts.set(att.entryId, (counts.get(att.entryId) ?? 0) + 1);
    }
    return Array.from(counts.entries()).map(([entryId, count]) => ({ entryId, count }));
  }

  function mergeEntryAttachments(
    tripId: string,
    entryId: string,
    localItems: readonly VaultAttachmentMeta[],
    trip: Trip | undefined,
  ): VaultAttachmentMeta[] {
    const byId = new Map<string, VaultAttachmentMeta>();
    for (const item of localItems) {
      byId.set(item.id, item);
    }
    for (const att of trip?.attachments ?? []) {
      if (att.entryId !== entryId || byId.has(att.id)) {
        continue;
      }
      byId.set(att.id, {
        id: att.id,
        tripId,
        entryId: att.entryId,
        name: att.name,
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        addedAt: att.addedAt,
        ...(att.addedBy === undefined ? {} : { addedBy: att.addedBy }),
      });
    }
    return Array.from(byId.values()).sort((a, b) => {
      const cmp = a.addedAt.localeCompare(b.addedAt);
      return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
    });
  }

  function attachmentManifestKey(trip: Trip): string {
    const items = trip.attachments;
    if (!items || items.length === 0) {
      return "";
    }
    return items.map((att) => `${att.id}:${att.entryId}`).join("|");
  }

  async function ensureAttachmentBlob(tripId: string, att: TripAttachment): Promise<Blob | null> {
    const existing = await getVaultAttachment(att.id, browserVault).catch(() => null);
    if (existing) {
      return existing.blob;
    }
    const key = `${tripId}:${att.id}`;
    const inFlight = pendingAttachmentDownloads.get(key);
    if (inFlight !== undefined) {
      return inFlight;
    }
    const task = (async (): Promise<Blob | null> => {
      try {
        const bytes = await browserSyncAttachments.downloadAttachment(tripId, att.id);
        if (!bytes || bytes.byteLength === 0) {
          retryAttachmentAfter.set(key, Date.now() + ATTACHMENT_RETRY_COOLDOWN_MS);
          return null;
        }
        const blob = new Blob([bytes], { type: att.mimeType });
        await saveVaultAttachment(
          tripId,
          att.entryId,
          {
            id: att.id,
            addedAt: att.addedAt,
            ...(att.addedBy === undefined ? {} : { addedBy: att.addedBy }),
            name: att.name,
            type: att.mimeType,
            size: att.sizeBytes,
            blob,
          },
          browserVault,
        );
        retryAttachmentAfter.delete(key);
        return blob;
      } catch (error) {
        retryAttachmentAfter.set(key, Date.now() + ATTACHMENT_RETRY_COOLDOWN_MS);
        throw error;
      } finally {
        pendingAttachmentDownloads.delete(key);
      }
    })();
    pendingAttachmentDownloads.set(key, task);
    return task;
  }

  async function reconcileSyncedAttachments(trip: Trip): Promise<void> {
    const tripId = trip.id;
    const manifest = trip.attachments ?? [];
    await refreshTripAttachmentCounts(tripId, trip);
    if (state.id === tripId && state.entry) {
      await refreshDrawerAttachments(tripId, state.entry.id, trip);
    }
    if (manifest.length === 0 || syncManager.getConfig(tripId) === null) {
      return;
    }
    const localItems = await browserVault.listByTrip(tripId).catch(() => []);
    const localIds = new Set(localItems.map((item) => item.id));
    const now = Date.now();
    let downloadedAny = false;
    for (const att of manifest) {
      if (localIds.has(att.id)) {
        continue;
      }
      const key = `${tripId}:${att.id}`;
      const retryAt = retryAttachmentAfter.get(key) ?? 0;
      if (retryAt > now || pendingAttachmentDownloads.has(key)) {
        continue;
      }
      const blob = await ensureAttachmentBlob(tripId, att).catch(() => null);
      if (blob) {
        downloadedAny = true;
      }
    }
    if (downloadedAny && state.id === tripId) {
      const latestTrip = current();
      await refreshTripAttachmentCounts(tripId, latestTrip);
      if (state.entry) {
        await refreshDrawerAttachments(tripId, state.entry.id, latestTrip);
      }
    }
  }

  function downloadTextFile(filename: string, content: string, mimeType: string): void {
    const blob = new Blob([content], { type: mimeType });
    const link = document.createElement("a");
    link.download = filename;
    link.href = URL.createObjectURL(blob);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function revokeTicketObjectUrls(modal: State["ticketModal"]): void {
    if (modal === null) {
      return;
    }
    for (const att of modal.attachments) {
      URL.revokeObjectURL(att.objectUrl);
    }
  }

  function closeTicketModal(): void {
    if (state.ticketModal === null) {
      return;
    }
    revokeTicketObjectUrls(state.ticketModal);
    set({ ticketModal: null });
  }

  async function refreshTripAttachmentCounts(tripId: string, tripOverride?: Trip): Promise<void> {
    if (tripId === "") {
      set({ attachmentCounts: [] });
      return;
    }
    const version = ++vaultVersion;
    const localItems = await browserVault.listByTrip(tripId).catch(() => []);
    if (state.id !== tripId || version !== vaultVersion) {
      return;
    }
    const trip = tripOverride ?? (current()?.id === tripId ? current() : undefined);
    set({ attachmentCounts: buildAttachmentCounts(localItems, trip) });
  }

  async function refreshDrawerAttachments(
    tripId: string,
    entryId: string,
    tripOverride?: Trip,
  ): Promise<void> {
    const localItems = await listEntryAttachments(tripId, entryId, browserVault).catch(() => []);
    if (state.id !== tripId || state.entry?.id !== entryId) {
      return;
    }
    const trip = tripOverride ?? (current()?.id === tripId ? current() : undefined);
    set({
      drawerAttachments: mergeEntryAttachments(tripId, entryId, localItems, trip),
      vaultError: "",
    });
  }

  async function openTicketModal(
    trip: Trip,
    entryId: string,
    refOverride?: string,
    urlOverride?: string,
  ): Promise<void> {
    const entry = trip.entries.find((e) => e.id === entryId);
    const title = entry?.title ?? state.entry?.title ?? "Ticket";
    const place = entry?.placeId ? trip.places.find((p) => p.id === entry.placeId) : undefined;
    const subtitle = [entry?.date, entry?.time, place?.name].filter(Boolean).join(" · ");
    const refText = (refOverride ?? entry?.number ?? "").trim();
    const sourceUrl = (urlOverride ?? entry?.source ?? "").trim();
    const localMetas =
      entry !== undefined
        ? await listEntryAttachments(trip.id, entry.id, browserVault).catch(() => [])
        : [];
    const metas = mergeEntryAttachments(trip.id, entryId, localMetas, trip);
    const attachments: Array<{
      id: string;
      name: string;
      mimeType: string;
      sizeBytes: number;
      objectUrl: string;
      previewable: boolean;
    }> = [];
    let downloadedAny = false;
    for (const meta of metas) {
      const record = await getVaultAttachment(meta.id, browserVault).catch(() => null);
      let blob: Blob | null = record?.blob ?? null;
      if (!blob) {
        const manifestAtt = trip.attachments?.find((a) => a.id === meta.id);
        if (manifestAtt) {
          blob = await ensureAttachmentBlob(trip.id, manifestAtt).catch(() => null);
          if (blob) {
            downloadedAny = true;
          }
        }
      }
      if (!blob) {
        continue;
      }
      attachments.push({
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        sizeBytes: meta.sizeBytes,
        objectUrl: URL.createObjectURL(blob),
        previewable: isPreviewableImageMime(meta.mimeType),
      });
    }
    if (downloadedAny && state.id === trip.id) {
      void refreshTripAttachmentCounts(trip.id, trip);
      if (state.entry?.id === entryId) {
        void refreshDrawerAttachments(trip.id, entryId, trip);
      }
    }
    if (state.id !== trip.id) {
      for (const att of attachments) {
        URL.revokeObjectURL(att.objectUrl);
      }
      return;
    }
    revokeTicketObjectUrls(state.ticketModal);
    set({
      ticketModal: {
        entryId,
        title,
        subtitle,
        refText,
        sourceUrl,
        qrMode: refText !== "" ? "ref" : "url",
        attachments,
      },
    });
  }

  function focusExportSettingsSection(): void {
    const focusTarget = () => {
      const section = container.querySelector<HTMLElement>(EXPORT_SETTINGS_FOCUS_SELECTOR);
      section?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };
    requestAnimationFrame(() => requestAnimationFrame(focusTarget));
  }

  function openReadinessDialog(tab: "radar" | "prep" | "packing" | "reality" = "radar"): void {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    set({
      ...closed,
      dialog: "readiness",
      mastMenuOpen: false,
      dayJumpOpen: false,
      dayJumpQuery: "",
      dayJumpActiveIndex: 0,
      mobileOverflowOpen: false,
      readinessTab: tab,
      readinessDraftText: "",
      readinessStatus: "",
    });
  }

  function mergeMissingChecklistItems(
    existing: readonly ChecklistItem[],
    generated: readonly ChecklistItem[],
  ): ChecklistItem[] {
    const seenIds = new Set(existing.map((item) => item.id));
    const seenKeys = new Set(
      existing.map((item) => `${item.category}:${item.text.trim().toLowerCase()}`),
    );
    return generated.filter((item) => {
      const key = `${item.category}:${item.text.trim().toLowerCase()}`;
      return !seenIds.has(item.id) && !seenKeys.has(key);
    });
  }

  async function applyChecklistBatch(
    trip: Trip,
    actions: Action[],
    notice: string,
    clearDraft = false,
  ): Promise<void> {
    if (actions.length === 0) {
      set({ readinessStatus: notice });
      return;
    }
    set({ busy: true, error: "" });
    try {
      await api.apply({ tripId: trip.id, revision: trip.revision, actions });
      const updated = await api.read(trip.id);
      set({
        busy: false,
        trips: state.trips.map((item) => (item.id === updated.id ? updated : item)),
        readinessStatus: notice,
        ...(clearDraft ? { readinessDraftText: "" } : {}),
      });
      await syncHistoryGraph(updated);
      notify(notice);
    } catch (err) {
      set({
        busy: false,
        readinessStatus: "",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleLocateUnlocatedPlaces(dayId?: string): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    const inReadiness = state.dialog === "readiness";
    set({
      busy: true,
      error: "",
      ...(inReadiness ? { readinessStatus: "Locating places on the map…" } : {}),
    });
    try {
      const targetDayId = dayId !== undefined && dayId !== "" ? dayId : undefined;
      const result = await locateUnlocatedPlaces(
        trip,
        targetDayId === undefined ? {} : { dayId: targetDayId },
      );
      if (result.located.length === 0) {
        const message =
          "Could not find map coordinates for those places — edit a place to drop a pin manually.";
        set({
          busy: false,
          ...(inReadiness ? { readinessStatus: message } : {}),
        });
        notify(message);
        return;
      }
      const actions: Action[] = result.located.map((patch) => ({
        op: "place.edit",
        id: patch.placeId,
        fields: {
          lat: patch.lat,
          lon: patch.lon,
          ...(patch.address !== undefined ? { address: patch.address } : {}),
        },
      }));
      await api.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions,
      });
      await refresh();
      markSaved();
      const locatedMsg =
        result.located.length === 1
          ? "Located 1 place on the map"
          : `Located ${result.located.length} places on the map`;
      const failedMsg =
        result.failed.length > 0 ? ` · ${result.failed.length} could not be matched` : "";
      const message = `${locatedMsg}${failedMsg}`;
      set({
        busy: false,
        ...(inReadiness ? { readinessStatus: message } : {}),
      });
      notify(message);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      set({
        busy: false,
        ...(inReadiness ? { readinessStatus: "" } : {}),
        error: message,
      });
    }
  }

  async function handleOptimizeDayRoute(dayId: string): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    const opt = optimizeDayRoute(trip, dayId);
    if (opt === null) {
      notify("Day order is already optimal");
      return;
    }
    const proposal = buildRouteOptimizationProposal(opt);
    set({ busy: true, error: "" });
    try {
      await api.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions: [{ op: "proposal.add", proposal }],
      });
      const updated = await api.read(trip.id);
      const isMobile =
        typeof window !== "undefined" && window.matchMedia?.("(max-width: 720px)")?.matches;
      set({
        busy: false,
        trips: state.trips.map((item) => (item.id === updated.id ? updated : item)),
        ...(isMobile ? { mobileTab: "agent" as const } : {}),
      });
      await syncHistoryGraph(updated);
      notify(`Suggested order for ${opt.dayTitle} — review below`);
      requestAnimationFrame(() => {
        const el = container.querySelector<HTMLElement>(`[data-proposal-id="${proposal.id}"]`);
        el?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      });
    } catch (err) {
      set({ busy: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  function openFieldGuideDialog(tab: "countries" | "card" = "countries"): void {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    const detected = detectTripCountries(trip);
    const savedCard = trip.fieldCard;
    set({
      ...closed,
      dialog: "field-guide",
      mobileOverflowOpen: false,
      fieldGuideTab: tab,
      fieldGuideCountryCode: detected[0]?.code ?? "",
      fieldGuideSearch: "",
      fieldCardDraftCategory: savedCard?.category ?? "allergy",
      fieldCardDraftHeadline: savedCard?.headline ?? "",
      fieldCardDraftDetail: savedCard?.detail ?? "",
      fieldCardFullscreen: false,
    });
  }

  async function saveFieldCardChange(
    trip: Trip,
    card: Trip["fieldCard"] | null,
    notice: string,
  ): Promise<void> {
    set({ busy: true, error: "" });
    try {
      const fields: Record<string, unknown> = {
        fieldCard: card === null ? undefined : card,
      };
      await api.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions: [
          { op: "trip.edit", fields: fields as Extract<Action, { op: "trip.edit" }>["fields"] },
        ],
      });
      await refresh();
      notify(notice);
    } catch (error) {
      fail(error);
    } finally {
      set({ busy: false });
    }
  }

  vaultFileInput.onchange = async () => {
    const files = Array.from(vaultFileInput.files ?? []);
    vaultFileInput.value = "";
    const trip = current();
    const entry = state.entry;
    if (files.length === 0 || !trip || !entry) {
      return;
    }
    set({ vaultBusy: true, vaultError: "" });
    try {
      const isSynced = syncManager.getConfig(trip.id) !== null;
      const actorLabel = formatHumanActorLabel(currentIdentity)?.trim() || undefined;
      const manifestActions: Action[] = [];
      let lastError = "";
      let syncWarning = "";
      let savedCount = 0;
      for (const f of files) {
        try {
          const saved = await saveVaultAttachment(
            trip.id,
            entry.id,
            {
              name: f.name,
              type: f.type,
              size: f.size,
              blob: f,
              ...(actorLabel ? { addedBy: actorLabel } : {}),
            },
            browserVault,
          );
          savedCount += 1;
          if (isSynced) {
            try {
              const bytes = new Uint8Array(await f.arrayBuffer());
              const uploaded = await browserSyncAttachments.uploadAttachment(
                trip.id,
                saved.id,
                bytes,
              );
              if (uploaded) {
                manifestActions.push({
                  op: "attachment.add",
                  attachment: {
                    id: saved.id,
                    entryId: entry.id,
                    name: saved.name,
                    mimeType: saved.mimeType,
                    sizeBytes: saved.sizeBytes,
                    addedAt: saved.addedAt,
                    ...(actorLabel ? { addedBy: actorLabel } : {}),
                  },
                });
              }
            } catch {
              syncWarning =
                "Saved offline on this device — could not upload to the shared trip right now.";
            }
          }
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
      }
      if (manifestActions.length > 0) {
        try {
          const latest = await api.read(trip.id);
          await api.apply({
            tripId: trip.id,
            revision: latest.revision,
            actions: manifestActions,
          });
          await refresh();
        } catch {
          syncWarning = "Saved offline on this device — could not share the file list right now.";
        }
      }
      const updatedTrip = current()?.id === trip.id ? current() : trip;
      await refreshDrawerAttachments(trip.id, entry.id, updatedTrip);
      await refreshTripAttachmentCounts(trip.id, updatedTrip);
      if (lastError !== "") {
        set({ vaultError: lastError });
      } else if (syncWarning !== "") {
        set({ vaultError: syncWarning });
      } else if (savedCount > 0) {
        notify(
          isSynced && manifestActions.length === savedCount
            ? `Saved & synced ${savedCount} ${savedCount === 1 ? "file" : "files"}`
            : `Saved ${savedCount} offline ${savedCount === 1 ? "file" : "files"} on this device`,
        );
      }
    } finally {
      set({ vaultBusy: false });
    }
  };
  let lastLoadedOfflineTripId = "";
  let initializedMobileTabTripId = "";
  const tabId = crypto.randomUUID();
  const revokingTripIds = new Set<string>();
  interface SharedSyncStatus {
    state: State["syncState"];
    peerCount: number;
    pendingCount: number;
    error: string;
    shareLink: string;
    updatedAt: number;
    leaderId: string;
  }
  type SyncChannelMessage =
    | { type: "status"; tripId: string; status: SharedSyncStatus }
    | { type: "disabled"; tripId: string }
    | { type: "revoked"; tripId: string }
    | { type: "request-status" }
    | { type: "leader-bye"; leaderId: string };
  const remoteSyncStatuses = new Map<string, SharedSyncStatus>();
  let syncStatusChannel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      syncStatusChannel = new BroadcastChannel(SYNC_STATUS_CHANNEL_NAME);
    } catch {
      syncStatusChannel = null;
    }
  }
  function postSyncChannel(message: SyncChannelMessage): void {
    try {
      syncStatusChannel?.postMessage(message);
    } catch {
      /* cross-tab channel is optional */
    }
  }

  const current = () => state.readOnlyTrip ?? state.trips.find((t) => t.id === state.id);

  document.addEventListener("focusin", (event) => {
    if (event.target instanceof HTMLElement && event.target !== document.body) {
      lastFocusedElement = event.target;
    }
  });

  // Remembers the control that opened a dialog so focus returns there on close.
  function captureDialogFocus() {
    if (dialogReturnFocus !== null && dialogReturnFocus.isConnected) {
      return;
    }
    const active = document.activeElement;
    const candidate =
      active instanceof HTMLElement && active !== document.body ? active : lastFocusedElement;
    if (candidate === null || !candidate.isConnected) {
      return;
    }
    dialogReturnFocus = candidate;
  }

  function restoreDialogFocus() {
    const target = dialogReturnFocus;
    dialogReturnFocus = null;
    if (target === null || !target.isConnected) {
      return;
    }
    target.focus({ preventScroll: true });
  }

  // Native pin-menu popovers live on document.body and must close with pane switches.
  function closeMapPopups() {
    for (const menu of document.querySelectorAll<HTMLElement>(MAP_PIN_MENU_SELECTOR)) {
      if (menu.matches(":popover-open")) {
        menu.hidePopover();
      }
    }
  }

  function set(patch: Partial<State>) {
    state = { ...state, ...patch };
    const trip = current();
    state = {
      ...state,
      canUndo: !!trip && api.canUndo(trip.id, trip.revision),
    };
    if (!preserveShareHash) {
      writeTripHash(tripHash(state.id, state.mode, state.scopeId));
    }
    document.documentElement.dataset.finish = state.dark ? "dark" : "light";
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta !== null) {
      themeMeta.setAttribute("content", state.dark ? "#141820" : "#eeeae1");
    }
    document.title = `${trip?.title || "Trips"} · Waybook`;
    render(state);
  }

  function clearSavedNotice() {
    window.clearTimeout(savedTimer);
    savedTimer = undefined;
    set({ saved: "", savedAgentEdit: false });
  }

  function notify(message: string) {
    window.clearTimeout(savedTimer);
    set({ saved: message, savedAgentEdit: false });
    savedTimer = window.setTimeout(clearSavedNotice, SAVED_NOTICE_MS);
  }

  // Announces an external agent edit with a one-click Undo for the latest agent node.
  function notifyAgentEdit(agentLabel: string, label: string) {
    const agent = agentLabel.trim() === "" ? AGENT_LABEL_FALLBACK : agentLabel.trim();
    const editLabel = label.trim();
    window.clearTimeout(savedTimer);
    set({
      saved: `${AGENT_EDIT_NOTICE_PREFIX}${agent}${AGENT_EDIT_NOTICE_MIDDLE}${editLabel}${AGENT_EDIT_NOTICE_SUFFIX}`,
      savedAgentEdit: true,
    });
    savedTimer = window.setTimeout(clearSavedNotice, AGENT_NOTICE_MS);
  }

  function markSaved() {
    set({ lastSavedAt: SAVED_TIMESTAMP });
  }

  function fail(reason: unknown) {
    set({ error: reason instanceof Error ? reason.message : String(reason) });
  }

  // Validates the bridge's history payload before accepting it as an undo graph.
  function isUndoGraph(value: unknown): value is UndoGraph {
    if (typeof value !== "object" || value === null) {
      return false;
    }
    const record = value as Record<string, unknown>;
    return (
      typeof record.tripId === "string" &&
      typeof record.headId === "string" &&
      typeof record.mainBranch === "string" &&
      typeof record.branches === "object" &&
      record.branches !== null &&
      typeof record.nodes === "object" &&
      record.nodes !== null
    );
  }

  // Reads the bridge's file-backed history graph so external MCP edits stay in sync.
  async function fetchBridgeHistory(tripId: string): Promise<UndoGraph | null> {
    const raw = await bridgeRequest<unknown>(
      `${BRIDGE_HISTORY_PATH_PREFIX}${encodeURIComponent(tripId)}${BRIDGE_HISTORY_PATH_SUFFIX}`,
    );
    if (typeof raw !== "object" || raw === null) {
      return null;
    }
    const record = raw as Record<string, unknown>;
    if (record.ok !== true) {
      return null;
    }
    return isUndoGraph(record.graph) ? record.graph : null;
  }

  type HistorySyncMode = "silent" | "announce-agent";

  // Reads the snapshot revision recorded at the graph head for merge ordering.
  function graphHeadRevision(graph: UndoGraph): number {
    const head = graph.nodes[graph.headId];
    if (head === undefined) {
      return -1;
    }
    return head.snapshot.revision;
  }

  // Loads the trip's append-only history graph without blocking the plan view.
  async function syncHistoryGraph(
    trip: Trip | null = current() ?? null,
    mode: HistorySyncMode = "silent",
  ) {
    if (!trip) {
      if (state.historyGraph !== null) {
        set({ historyGraph: null });
      }
      return;
    }
    try {
      const localGraph = await api.getHistoryGraph(trip.id);
      const bridgeGraph = state.bridgeConnected ? await fetchBridgeHistory(trip.id) : null;
      const graph =
        bridgeGraph !== null && graphHeadRevision(bridgeGraph) >= graphHeadRevision(localGraph)
          ? bridgeGraph
          : localGraph;
      if (current()?.id !== trip.id) {
        return;
      }
      set({ historyGraph: graph });
      const head = graph.nodes[graph.headId];
      if (mode !== "announce-agent") {
        if (pendingAgentCheckTripId !== trip.id) {
          acknowledgedAgentHeads.set(trip.id, graph.headId);
        }
        return;
      }
      const previousHeadId = acknowledgedAgentHeads.get(trip.id);
      acknowledgedAgentHeads.set(trip.id, graph.headId);
      if (head?.author === AGENT_AUTHOR && graph.headId !== previousHeadId) {
        notifyAgentEdit(head.authorLabel ?? AGENT_LABEL_FALLBACK, head.label);
      }
    } catch (error) {
      fail(error);
    } finally {
      if (mode === "announce-agent" && pendingAgentCheckTripId === trip.id) {
        pendingAgentCheckTripId = null;
      }
    }
  }

  // Restores the snapshot before the latest agent edit while keeping every node in History.
  async function undoLastAgentEdit() {
    const trip = current();
    if (!trip) {
      return;
    }
    await api.undoLastAgent(trip.id, trip.revision);
    set({
      selectedId: "",
      focus: null,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
    });
    await refresh();
    await syncHistoryGraph();
    notify(UNDO_LAST_AGENT_NOTICE);
  }

  function runAction(task: () => Promise<void>) {
    set({ busy: true, error: "" });
    void task()
      .catch(fail)
      .finally(() => set({ busy: false }));
  }

  function describeActionSummary(action: Action): { label: string; detail?: string } {
    switch (action.op) {
      case "entry.add":
        return { label: `Add “${action.entry.title}”`, detail: action.entry.kind };
      case "entry.edit":
        return { label: `Update entry`, detail: Object.keys(action.fields).join(", ") };
      case "entry.delete":
        return { label: "Remove entry", detail: "delete" };
      case "entry.move":
        return { label: "Move entry", detail: "reorder" };
      case "day.add":
        return { label: `Add day “${action.day.title}”`, detail: "day" };
      case "day.edit":
        return { label: `Update day`, detail: Object.keys(action.fields).join(", ") };
      case "day.delete":
        return { label: "Remove day", detail: "delete" };
      case "place.add":
        return { label: `Add place “${action.place.name}”`, detail: "place" };
      default:
        return { label: action.op };
    }
  }

  function buildDetourChecklist(slot: State["detourSlots"][number]): State["previewChecklist"] {
    const cityName = slot.candidateName.trim();
    return [
      {
        id: "detour:place-day",
        label: `Add ${cityName} detour day`,
        detail: `+${slot.suggestedNights}n`,
        checked: true,
      },
      {
        id: "detour:stay",
        label: `Add Stay in ${cityName}`,
        detail: "stay",
        checked: true,
      },
    ];
  }

  function buildDetourActionsForPreview(
    trip: Trip,
    slot: State["detourSlots"][number],
    includeStay: boolean,
  ): Action[] {
    const cityName = slot.candidateName.trim();
    const existingPlace = trip.places.find(
      (place) =>
        (typeof place.lat === "number" &&
          typeof place.lon === "number" &&
          Math.abs(place.lat - slot.candidateLat) < 0.01 &&
          Math.abs(place.lon - slot.candidateLon) < 0.01) ||
        place.name.trim().toLowerCase() === cityName.toLowerCase(),
    );
    const place = existingPlace ?? {
      id: crypto.randomUUID(),
      name: cityName,
      lat: slot.candidateLat,
      lon: slot.candidateLon,
    };
    const newDayId = crypto.randomUUID();
    const afterIndex = trip.days.findIndex((day) => day.id === slot.insertAfterDayId);
    const nextDay = afterIndex >= 0 ? trip.days[afterIndex + 1] : undefined;
    const actions: Action[] = [];
    if (existingPlace === undefined) {
      actions.push({ op: "place.add", place });
    }
    actions.push({
      op: "day.add",
      day: { id: newDayId, title: `${cityName} detour` },
      ...(nextDay ? { beforeId: nextDay.id } : {}),
    });
    if (includeStay) {
      actions.push({
        op: "entry.add",
        entry: {
          id: crypto.randomUUID(),
          kind: "stay",
          title: `Stay in ${cityName}`,
          dayId: newDayId,
          placeId: place.id,
        },
      });
    }
    return actions;
  }

  function clearPreviewState() {
    set({
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
      routeBranchDraft: null,
      previewProposalId: "",
      previewChecklist: [],
    });
  }

  function resolveSelectedPreviewActions(trip: Trip): {
    actions: Action[];
    label: string;
    fullProposalId?: string;
  } | null {
    const checkedIds = new Set(
      state.previewChecklist.filter((item) => item.checked).map((item) => item.id),
    );
    if (state.previewProposalId !== "") {
      const proposal = trip.proposals?.find(
        (candidate) => candidate.id === state.previewProposalId,
      );
      if (!proposal) {
        return null;
      }
      const selected = proposal.actions.filter((_, index) => checkedIds.has(`act:${index}`));
      if (selected.length === 0) {
        return null;
      }
      const isAll = selected.length === proposal.actions.length;
      return {
        actions: selected,
        label: proposal.title,
        ...(isAll ? { fullProposalId: proposal.id } : {}),
      };
    }
    if (state.routeBranchPreview !== null && state.routeBranchDraft !== null) {
      const allActions = buildRouteBranchActions(trip, state.routeBranchPreview, {
        mode: state.routeBranchDraft.mode,
        stops: state.routeBranchDraft.stops,
        fromDayId:
          state.routeBranchDraft.fromDayId === EMPTY_DAY_ID
            ? undefined
            : state.routeBranchDraft.fromDayId,
        rejoinDayId:
          state.routeBranchDraft.rejoinDayId === EMPTY_DAY_ID
            ? undefined
            : state.routeBranchDraft.rejoinDayId,
      });
      const selected = allActions.filter((_, index) => checkedIds.has(`rb:${index}`));
      if (selected.length === 0) {
        return null;
      }
      return {
        actions: selected,
        label: routeBranchNameForStops(state.routeBranchDraft.stops),
      };
    }
    const slot = state.detourSlots[state.activeDetourIndex] ?? null;
    if (slot !== null) {
      if (!checkedIds.has("detour:place-day") && state.previewChecklist.length > 0) {
        return null;
      }
      const includeStay = state.previewChecklist.length === 0 || checkedIds.has("detour:stay");
      return {
        actions: buildDetourActionsForPreview(trip, slot, includeStay),
        label: `${slot.candidateName.trim()} detour`,
      };
    }
    return null;
  }

  async function applyPreviewSelected() {
    const trip = current();
    if (!trip) {
      return;
    }
    const resolved = resolveSelectedPreviewActions(trip);
    if (resolved === null) {
      return;
    }
    if (resolved.fullProposalId !== undefined) {
      await api.acceptProposal(trip.id, trip.revision, resolved.fullProposalId);
    } else {
      const extraDismiss: Action[] =
        state.previewProposalId !== ""
          ? [{ op: "proposal.dismiss", id: state.previewProposalId }]
          : [];
      await api.apply({
        tripId: trip.id,
        revision: trip.revision,
        actions: [...resolved.actions, ...extraDismiss],
      });
    }
    clearPreviewState();
    await refresh();
    await syncHistoryGraph();
    markSaved();
    notify(`Applied “${resolved.label}” — Undo restores previous plan`);
  }

  async function keepPreviewAsMyCopy() {
    const trip = current();
    if (!trip) {
      return;
    }
    const resolved = resolveSelectedPreviewActions(trip);
    if (resolved === null) {
      return;
    }
    const copy = await api.duplicate(trip.id);
    const remappedActions =
      state.previewProposalId !== ""
        ? resolved.actions
        : state.routeBranchPreview !== null && state.routeBranchDraft !== null
          ? buildRouteBranchActions(copy, state.routeBranchPreview, {
              mode: state.routeBranchDraft.mode,
              stops: state.routeBranchDraft.stops,
              fromDayId:
                state.routeBranchDraft.fromDayId === EMPTY_DAY_ID
                  ? undefined
                  : state.routeBranchDraft.fromDayId,
              rejoinDayId:
                state.routeBranchDraft.rejoinDayId === EMPTY_DAY_ID
                  ? undefined
                  : state.routeBranchDraft.rejoinDayId,
            })
          : buildDetourActionsForPreview(
              copy,
              state.detourSlots[state.activeDetourIndex]!,
              state.previewChecklist.some((item) => item.id === "detour:stay" && item.checked),
            );
    if (remappedActions.length > 0) {
      try {
        await api.apply({
          tripId: copy.id,
          revision: copy.revision,
          actions: remappedActions,
        });
      } catch {
        // Fallback when duplicateTrip re-minted IDs for proposal/branch targets.
      }
    }
    clearPreviewState();
    set({ id: copy.id, railTab: "days", scopeId: "", dialog: "" });
    await refresh();
    await syncHistoryGraph();
    markSaved();
    notify(`Saved “${resolved.label}” as your own copy — original trip untouched`);
  }

  function startProposalPreview(proposalId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const proposal = trip.proposals?.find((candidate) => candidate.id === proposalId);
    if (!proposal) {
      return;
    }
    const checklist: State["previewChecklist"] = proposal.actions.map((action, index) => {
      const desc = describeActionSummary(action);
      return {
        id: `act:${index}`,
        label: desc.label,
        ...(desc.detail !== undefined ? { detail: desc.detail } : {}),
        checked: true,
      };
    });
    set({
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
      routeBranchDraft: null,
      previewProposalId: proposal.id,
      previewChecklist: checklist,
      railTab: "days",
      mode: "plan",
    });
  }

  // Recomputes ghost detour slots from the stored trip without mutating it.
  function chooseDetourCandidate(candidate: State["detourCandidate"]) {
    const trip = current();
    if (!trip || candidate === null) {
      clearPreviewState();
      return;
    }
    const slots = previewDetour(trip, candidate);
    set({
      detourCandidate: candidate,
      detourSlots: slots,
      activeDetourIndex: 0,
      routeBranchPreview: null,
      routeBranchDraft: null,
      previewProposalId: "",
      previewChecklist: slots[0] ? buildDetourChecklist(slots[0]) : [],
    });
  }

  // Computes a route branch preview without mutating the trip or its history.
  function previewRouteBranchInput(event: RouteBranchInput) {
    const trip = current();
    if (!trip) {
      return;
    }
    const preview = previewRouteBranch(trip, {
      mode: event.mode,
      stops: event.stops,
      fromDayId: event.fromDayId === EMPTY_DAY_ID ? undefined : event.fromDayId,
      rejoinDayId: event.rejoinDayId === EMPTY_DAY_ID ? undefined : event.rejoinDayId,
    });
    const plannedActions =
      preview !== null
        ? buildRouteBranchActions(trip, preview, {
            mode: event.mode,
            stops: event.stops,
            fromDayId: event.fromDayId === EMPTY_DAY_ID ? undefined : event.fromDayId,
            rejoinDayId: event.rejoinDayId === EMPTY_DAY_ID ? undefined : event.rejoinDayId,
          })
        : [];
    const checklist: State["previewChecklist"] = plannedActions.map((action, index) => {
      const desc = describeActionSummary(action);
      return {
        id: `rb:${index}`,
        label: desc.label,
        ...(desc.detail !== undefined ? { detail: desc.detail } : {}),
        checked: true,
      };
    });
    set({
      routeBranchPreview: preview,
      routeBranchDraft:
        preview !== null
          ? {
              mode: event.mode,
              stops: [...event.stops],
              fromDayId: event.fromDayId ?? EMPTY_DAY_ID,
              rejoinDayId: event.rejoinDayId ?? EMPTY_DAY_ID,
            }
          : null,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      previewProposalId: "",
      previewChecklist: checklist,
    });
  }

  // Discard stale reads if a store notification races a completed write.
  async function refresh() {
    const version = ++readVersion;
    const trips = await api.list();
    if (version !== readVersion) {
      return;
    }
    const nextTrip = trips.find((t) => t.id === state.id);
    const pendingShareJoin = pendingShareJoinTripId === state.id;
    const viewingSnapshot = state.readOnlySource === "snapshot" && state.readOnlyTrip !== null;
    const removed =
      state.id !== "" && nextTrip === undefined && !pendingShareJoin && !viewingSnapshot;
    const revisionChanged = current()?.revision !== nextTrip?.revision;
    const scopeValid =
      state.scopeId === "" ||
      state.scopeId === "inbox" ||
      Boolean(
        nextTrip &&
        (nextTrip.days.some((d) => d.id === state.scopeId) ||
          nextTrip.entries.some((e) => e.id === state.scopeId)),
      );
    set(
      removed
        ? {
            ...closed,
            trips,
            id: "",
            selectedId: "",
            scopeId: "",
            scrollDayId: "",
            hoveredEntryId: "",
            gapFilter: "all",
            saved: "",
            savedAgentEdit: false,
            lastSavedAt: "",
            historyGraph: null,
            detourSlots: [],
            activeDetourIndex: 0,
            detourCandidate: null,
            routeBranchPreview: null,
            offlineMapStatus: null,
            offlineMapProgress: null,
            offlineMapBusy: false,
            offlineMapError: "",
          }
        : {
            trips,
            scopeId: scopeValid ? state.scopeId : "",
            saved: revisionChanged ? "" : state.saved,
            savedAgentEdit: revisionChanged ? false : state.savedAgentEdit,
            lastSavedAt: revisionChanged ? "" : state.lastSavedAt,
          },
    );
    if (removed) {
      cancelOfflineDownload();
      lastLoadedOfflineTripId = "";
      initializedMobileTabTripId = "";
      lastReconciledTripId = "";
      lastReconciledManifestKey = "";
    } else if (nextTrip) {
      if (initializedMobileTabTripId !== nextTrip.id) {
        initializedMobileTabTripId = nextTrip.id;
        if (state.mode !== "travel") {
          const nextMobileTab = shouldDefaultMobileToToday(nextTrip, localTodayIso())
            ? "today"
            : "plan";
          set(
            nextMobileTab === "today" && window.innerWidth <= 800
              ? { mobileTab: nextMobileTab, mode: "travel" }
              : { mobileTab: nextMobileTab },
          );
        }
      }
      void syncHistoryGraph(nextTrip);
      if (lastLoadedLensTripId !== nextTrip.id) {
        lastLoadedLensTripId = nextTrip.id;
        set({
          activeLens: loadKeptLens(nextTrip.id),
          lensPickerOpen: false,
          lensTweakOpen: false,
          formulaTarget: null,
          formulaDisplayCurrency: nextTrip.currency,
        });
      }
      if (lastLoadedOfflineTripId !== nextTrip.id) {
        lastLoadedOfflineTripId = nextTrip.id;
        void refreshOfflineMapStatus(nextTrip.id);
      }
      const manifestKey = attachmentManifestKey(nextTrip);
      if (lastReconciledTripId !== nextTrip.id || lastReconciledManifestKey !== manifestKey) {
        lastReconciledTripId = nextTrip.id;
        lastReconciledManifestKey = manifestKey;
        void reconcileSyncedAttachments(nextTrip);
      }
    }
    updateSyncStateFromManager();
  }

  function snapshotStatusForTrip(tripId: string): SharedSyncStatus | null {
    const config = syncManager.getConfig(tripId);
    if (config === null) {
      return null;
    }
    const status = syncManager.getStatus(tripId);
    const shareLink = syncManager.getShareLink(tripId, window.location.origin) ?? "";
    if (status === null) {
      const prior = remoteSyncStatuses.get(tripId);
      if (prior !== undefined) {
        return { ...prior, shareLink };
      }
      return {
        state: navigator.onLine === false ? "offline" : "connecting",
        peerCount: 0,
        pendingCount: config.pending.length,
        error: "",
        shareLink,
        updatedAt: Date.now(),
        leaderId: tabId,
      };
    }
    return {
      state: status.state,
      peerCount: status.peerCount,
      pendingCount: status.pendingCount,
      error: status.error ?? "",
      shareLink,
      updatedAt: Date.now(),
      leaderId: tabId,
    };
  }

  function broadcastSyncStatus(tripId: string): void {
    if (!isSyncLeader) {
      return;
    }
    const snapshot = snapshotStatusForTrip(tripId);
    if (snapshot === null) {
      remoteSyncStatuses.delete(tripId);
      postSyncChannel({ type: "disabled", tripId });
      return;
    }
    remoteSyncStatuses.set(tripId, snapshot);
    postSyncChannel({ type: "status", tripId, status: snapshot });
  }

  function broadcastAllSyncStatuses(): void {
    if (!isSyncLeader) {
      return;
    }
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key !== null && key.startsWith("waybook-sync:")) {
        broadcastSyncStatus(key.slice("waybook-sync:".length));
      }
    }
  }

  function sameSeenDevices(
    left: readonly SyncDeviceSummary[],
    right: readonly SyncDeviceSummary[],
  ): boolean {
    if (left.length !== right.length) {
      return false;
    }
    for (let i = 0; i < left.length; i += 1) {
      if (
        left[i].clientId !== right[i].clientId ||
        left[i].label !== right[i].label ||
        left[i].author !== right[i].author ||
        left[i].isOwner !== right[i].isOwner ||
        left[i].lastSeenAt !== right[i].lastSeenAt
      ) {
        return false;
      }
    }
    return true;
  }

  // Builds the State patch that reflects the current trip's live sync configuration and status.
  function syncStatePatchForTrip(tripId: string): Partial<State> {
    if (tripId === EMPTY_TRIP_ID) {
      return {
        syncEnabled: false,
        syncState: "local",
        syncPeerCount: 0,
        syncPendingCount: 0,
        syncError: "",
        syncShareLink: "",
        syncReadOnlyShareLink: "",
        syncRole: "editor",
        syncIsOwner: false,
        syncCoOwnerLink: "",
        syncSeenDevices: [],
      };
    }
    const config = syncManager.getConfig(tripId);
    if (config === null) {
      remoteSyncStatuses.delete(tripId);
      return {
        syncEnabled: false,
        syncState: "local",
        syncPeerCount: 0,
        syncPendingCount: 0,
        syncError: "",
        syncShareLink: "",
        syncReadOnlyShareLink: "",
        syncRole: "editor",
        syncIsOwner: false,
        syncCoOwnerLink: "",
        syncSeenDevices: [],
      };
    }
    const shareLink = syncManager.getShareLink(tripId, window.location.origin) ?? "";
    const readOnlyShareLink =
      syncManager.getReadOnlyShareLink(tripId, window.location.origin) ?? "";
    const syncRole = syncManager.getRole(tripId);
    const syncIsOwner = syncManager.isTripOwner(tripId);
    const syncCoOwnerLink = syncIsOwner
      ? (syncManager.getCoOwnerLink(tripId, window.location.origin) ?? "")
      : "";
    const syncSeenDevices = syncManager.getSeenDevices(tripId);
    if (isSyncLeader) {
      const live = syncManager.getStatus(tripId);
      const prior = remoteSyncStatuses.get(tripId);
      const nextState =
        live?.state ?? prior?.state ?? (navigator.onLine === false ? "offline" : "connecting");
      return {
        syncEnabled: true,
        syncState: nextState,
        syncPeerCount: live?.peerCount ?? prior?.peerCount ?? 0,
        syncPendingCount: live?.pendingCount ?? config.pending.length,
        syncError: live?.error ?? "",
        syncShareLink: shareLink,
        syncReadOnlyShareLink: readOnlyShareLink,
        syncRole,
        syncIsOwner,
        syncCoOwnerLink,
        syncSeenDevices,
      };
    }
    const shared = remoteSyncStatuses.get(tripId);
    if (shared === undefined) {
      postSyncChannel({ type: "request-status" });
      return {
        syncEnabled: true,
        syncState: navigator.onLine === false ? "offline" : "connecting",
        syncPeerCount: 0,
        syncPendingCount: config.pending.length,
        syncError: "",
        syncShareLink: shareLink,
        syncReadOnlyShareLink: readOnlyShareLink,
        syncRole,
        syncIsOwner,
        syncCoOwnerLink,
        syncSeenDevices,
      };
    }
    return {
      syncEnabled: true,
      syncState: shared.state,
      syncPeerCount: shared.peerCount,
      syncPendingCount: shared.pendingCount,
      syncError: shared.error,
      syncShareLink: shared.shareLink || shareLink,
      syncReadOnlyShareLink: readOnlyShareLink,
      syncRole,
      syncIsOwner,
      syncCoOwnerLink,
      syncSeenDevices,
    };
  }

  // Pushes the manager's current status into State only when something changed.
  function updateSyncStateFromManager(): void {
    const trip = current();
    const patch = syncStatePatchForTrip(trip?.id ?? EMPTY_TRIP_ID);
    const changed =
      (patch.syncEnabled ?? false) !== state.syncEnabled ||
      (patch.syncState ?? "local") !== state.syncState ||
      (patch.syncPeerCount ?? 0) !== state.syncPeerCount ||
      (patch.syncPendingCount ?? 0) !== state.syncPendingCount ||
      (patch.syncError ?? "") !== state.syncError ||
      (patch.syncShareLink ?? "") !== state.syncShareLink ||
      (patch.syncIsOwner ?? false) !== state.syncIsOwner ||
      (patch.syncCoOwnerLink ?? "") !== state.syncCoOwnerLink ||
      !sameSeenDevices(patch.syncSeenDevices ?? [], state.syncSeenDevices);
    if (changed) {
      set(patch);
    }
  }

  // Refreshes the active trip and its history graph after remote or status changes.
  async function refreshAfterSyncChange(): Promise<void> {
    await refresh();
    const trip = current();
    if (trip) {
      await syncHistoryGraph(trip);
    }
    updateSyncStateFromManager();
  }

  // Shows a gentle notice and refreshes after the engine applies a remote batch.
  async function handleRemoteApplied(
    event: Extract<SyncEngineEvent, { type: "remote-applied" }>,
  ): Promise<void> {
    if (pendingShareJoinTripId !== null) {
      return;
    }
    await refreshAfterSyncChange();
    if (event.tripId !== state.id) {
      return;
    }
    if (event.author === AGENT_AUTHOR) {
      const rawLabel = event.authorLabel ?? "";
      const agent = rawLabel.trim() === "" ? AGENT_LABEL_FALLBACK : rawLabel.trim();
      notify(`${REMOTE_AGENT_SYNC_PREFIX}${agent}`);
      return;
    }
    notify(formatRemoteHumanSyncNotice(event.authorLabel, REMOTE_SYNC_NOTICE));
  }

  // Tracks the latest pointer/map coordinates for Figma-style cursor chat and anchored pings.
  let lastPointerLatLon: { lat: number; lon: number } | null = null;
  let lastPointerInMapPane: { x: number; y: number } | null = null;
  let pendingWhisperFocus = false;
  let ignoreNextWhisperBlur = false;
  let observedPingPopover: HTMLElement | null = null;
  let pingPopoverResizeObserver: ResizeObserver | null = null;
  let lastAnchorDetail: { x: number; y: number; kind: string } | null = null;

  function getWhisperCoords(): { lat: number; lon: number } {
    if (lastPointerLatLon !== null) {
      return lastPointerLatLon;
    }
    const mapEl = container.querySelector<HTMLElement>(".street-map, .journey-map");
    if (mapEl) {
      const dsLat = Number.parseFloat(mapEl.dataset.centerLat ?? "");
      const dsLon = Number.parseFloat(mapEl.dataset.centerLon ?? "");
      if (Number.isFinite(dsLat) && Number.isFinite(dsLon)) {
        return { lat: dsLat, lon: dsLon };
      }
    }
    const trip = current();
    const fallbackPlace = trip?.places.find(
      (place) => place.lat !== undefined && place.lon !== undefined,
    );
    if (
      fallbackPlace !== undefined &&
      fallbackPlace.lat !== undefined &&
      fallbackPlace.lon !== undefined
    ) {
      return { lat: fallbackPlace.lat, lon: fallbackPlace.lon };
    }
    return { lat: 0, lon: 0 };
  }

  const whisperThrottle = createWhisperThrottle(({ lat, lon, text }) => {
    const trip = current();
    if (!trip) {
      return;
    }
    syncManager.sendPresence(trip.id, {
      kind: "whisper",
      lat,
      lon,
      text,
    });
  }, 80);

  const cursorChatFade = createCursorChatFadeController({
    fadeMs: CURSOR_CHAT_FADE_MS,
    onStartFade() {
      if (state.whisperOpen && !state.whisperFading) {
        set({ whisperFading: true });
      }
    },
    onCancelFade() {
      if (state.whisperOpen && state.whisperFading) {
        set({ whisperFading: false });
      }
    },
    onClose() {
      closeWhisperAndClearPeers();
    },
  });

  function closeWhisperAndClearPeers(): void {
    cursorChatFade.cancel();
    pendingWhisperFocus = false;
    ignoreNextWhisperBlur = false;
    if (!state.whisperOpen) {
      return;
    }
    const input = container.querySelector<HTMLInputElement>(".wb-cursor-chat__input");
    const coords = getWhisperCoords();
    set({ whisperOpen: false, whisperDraft: "", whisperLocked: false, whisperFading: false });
    if (input && document.activeElement === input) {
      input.blur();
    }
    whisperThrottle.flushImmediate({ lat: coords.lat, lon: coords.lon, text: "" });
  }

  function openWhisper(): void {
    cursorChatFade.cancel();
    pendingWhisperFocus = true;
    ignoreNextWhisperBlur = false;
    set({ whisperOpen: true, whisperDraft: "", whisperLocked: false, whisperFading: false });
    cursorChatFade.scheduleIdle(CURSOR_CHAT_EMPTY_IDLE_MS);
    focusCursorChatInput();
    requestAnimationFrame(() => {
      positionCursorChat();
      focusCursorChatInput();
    });
  }

  function focusCursorChatInput(): void {
    const input = container.querySelector<HTMLInputElement>(".wb-cursor-chat__input");
    if (!input) {
      return;
    }
    if (document.activeElement !== input) {
      input.focus({ preventScroll: true });
    }
    if (document.activeElement === input) {
      pendingWhisperFocus = false;
    }
  }

  function computeMapPaneInsets(mapPane: HTMLElement): {
    top: number;
    right: number;
    bottom: number;
    left: number;
  } {
    const mapRect = mapPane.getBoundingClientRect();
    const isMobile = mapRect.width <= 800;
    if (isMobile) {
      return { top: 64, right: 10, bottom: 76, left: 10 };
    }
    const workspace = container.querySelector<HTMLElement>(".wb-workspace");
    let leftInset = 14;
    if (workspace) {
      const wsRect = workspace.getBoundingClientRect();
      if (wsRect.width > 0 && wsRect.right > mapRect.left) {
        leftInset = Math.max(14, Math.round(wsRect.right - mapRect.left + 12));
      }
    }
    return { top: 76, right: 14, bottom: 76, left: leftInset };
  }

  function positionCursorChat(): void {
    const chatEl = container.querySelector<HTMLElement>(".wb-cursor-chat");
    const mapPane = container.querySelector<HTMLElement>(".wb-map-pane");
    if (!chatEl || !mapPane) {
      return;
    }
    const mapRect = mapPane.getBoundingClientRect();
    if (mapRect.width <= 0 || mapRect.height <= 0) {
      return;
    }
    const insets = computeMapPaneInsets(mapPane);
    const defaultX = Math.round(insets.left + (mapRect.width - insets.left - insets.right) / 2);
    const defaultY = Math.round(insets.top + (mapRect.height - insets.top - insets.bottom) / 2);
    const pointer = lastPointerInMapPane ?? { x: defaultX, y: defaultY };
    const bubbleW = chatEl.offsetWidth || 156;
    const bubbleH = chatEl.offsetHeight || 36;
    const placement = computeCursorChatPlacement(
      pointer.x,
      pointer.y,
      bubbleW,
      bubbleH,
      mapRect.width,
      mapRect.height,
      { top: 72, right: 12, bottom: 72, left: 12 },
    );
    chatEl.style.transform = `translate3d(${placement.left}px, ${placement.top}px, 0)`;
  }

  function positionAnchoredPingPopover(
    explicit?: { x: number; y: number; kind: string } | null,
  ): void {
    const popover = container.querySelector<HTMLElement>(".wb-ping-popover");
    const mapPane = container.querySelector<HTMLElement>(".wb-map-pane");
    if (!popover || !mapPane) {
      if (observedPingPopover !== null) {
        pingPopoverResizeObserver?.disconnect();
        observedPingPopover = null;
      }
      return;
    }
    if (popover !== observedPingPopover && typeof ResizeObserver !== "undefined") {
      pingPopoverResizeObserver?.disconnect();
      observedPingPopover = popover;
      pingPopoverResizeObserver = new ResizeObserver(() => {
        positionAnchoredPingPopover();
      });
      pingPopoverResizeObserver.observe(popover);
    }

    const mapRect = mapPane.getBoundingClientRect();
    if (mapRect.width <= 0 || mapRect.height <= 0) {
      return;
    }

    let anchorX = Number.NaN;
    let anchorY = Number.NaN;
    if (explicit !== undefined && explicit !== null) {
      anchorX = explicit.x;
      anchorY = explicit.y;
      lastAnchorDetail = explicit;
    } else {
      const mapEl = mapPane.querySelector<HTMLElement>(".street-map, .journey-map");
      if (mapEl?.dataset.anchorX !== undefined && mapEl.dataset.anchorY !== undefined) {
        anchorX = Number.parseFloat(mapEl.dataset.anchorX);
        anchorY = Number.parseFloat(mapEl.dataset.anchorY);
      } else if (lastAnchorDetail !== null) {
        anchorX = lastAnchorDetail.x;
        anchorY = lastAnchorDetail.y;
      }
    }

    const insets = computeMapPaneInsets(mapPane);
    if (!Number.isFinite(anchorX) || !Number.isFinite(anchorY)) {
      anchorX = Math.round(insets.left + (mapRect.width - insets.left - insets.right) / 2);
      anchorY = Math.round(insets.top + (mapRect.height - insets.top - insets.bottom) / 2);
    }

    const cardW = popover.offsetWidth || Math.min(312, mapRect.width - 24);
    const cardH = popover.offsetHeight || 220;
    const placement = computeAnchoredCardPlacement(
      anchorX,
      anchorY,
      cardW,
      cardH,
      mapRect.width,
      mapRect.height,
      insets,
    );
    popover.style.transform = `translate3d(${placement.left}px, ${placement.top}px, 0)`;
    popover.dataset.placement = placement.placement;
    popover.style.setProperty("--wb-ping-arrow-x", `${placement.arrowOffsetX}px`);
  }

  // Reacts to status, error, presence, and remote-edit events from the sync engine.
  function handleSyncEngineEvent(event: SyncEngineEvent): void {
    if (event.type === "status") {
      broadcastSyncStatus(event.tripId);
      updateSyncStateFromManager();
      if (
        event.tripId === state.id &&
        event.status.role === "viewer" &&
        state.readOnlySource === ""
      ) {
        set({ readOnlySource: "share", syncRole: "viewer" });
      }
      return;
    }
    if (event.type === "presence") {
      if (event.tripId === state.id) {
        const stillPresent =
          state.followingClientId !== "" &&
          event.peers.some((peer) => peer.clientId === state.followingClientId);
        set({
          livePeers: event.peers.map((peer) => ({
            clientId: peer.clientId,
            name: peer.name,
            color: peer.color,
            lat: peer.lat,
            lon: peer.lon,
            ...(peer.whisperText !== undefined ? { whisperText: peer.whisperText } : {}),
            updatedAt: peer.updatedAt,
          })),
          ...(state.followingClientId !== "" && !stillPresent ? { followingClientId: "" } : {}),
        });
      }
      return;
    }
    if (event.type === "error") {
      broadcastSyncStatus(event.tripId);
      if (event.tripId === state.id || state.id === EMPTY_TRIP_ID) {
        set({ syncState: "error", syncError: event.message });
      }
      return;
    }
    void handleRemoteApplied(event).catch(fail);
  }

  // Handles permanent revocation pushed by the relay when another device stops sharing.
  function handleRoomRevoked(tripId: string): void {
    if (revokingTripIds.has(tripId)) {
      return;
    }
    remoteSyncStatuses.delete(tripId);
    syncManager.leaveSharedTrip(tripId);
    postSyncChannel({ type: "revoked", tripId });
    updateSyncStateFromManager();
    if (state.id === tripId) {
      notify(SYNC_REVOKED_PEER_NOTICE);
    }
  }

  // Handles a WebMCP mutation: refresh the UI and announce it. The sync engine
  // publishes the edit from the store.
  async function handleWebMcpMutation(event: WaybookToolMutation): Promise<void> {
    await refresh();
    const activeTrip = current();
    if (activeTrip && (event.tripId === undefined || event.tripId === activeTrip.id)) {
      if (event.toolName === "waybook_upload_attachment" && activeTrip.attachments) {
        for (const att of activeTrip.attachments) {
          const local = await getVaultAttachment(att.id, browserVault).catch(() => null);
          if (local) {
            const bytes = new Uint8Array(await local.blob.arrayBuffer());
            await browserSyncAttachments
              .uploadAttachment(activeTrip.id, att.id, bytes)
              .catch(() => undefined);
          }
        }
      }
      void refreshTripAttachmentCounts(activeTrip.id, activeTrip);
      if (state.entry) {
        void refreshDrawerAttachments(activeTrip.id, state.entry.id, activeTrip);
      }
    }
    if (event.tripId === undefined || event.tripId === state.id) {
      notifyAgentEdit(event.authorLabel, event.label ?? event.toolName);
    }
  }

  const syncManager = createSyncManager({
    store,
    agent: api,
    storage: window.localStorage,
    getLocalAuthorLabel: () => formatHumanActorLabel(currentIdentity),
    onEvent: handleSyncEngineEvent,
    onRevoked: handleRoomRevoked,
  });

  function createBrowserSyncAttachmentOps() {
    return {
      async uploadAttachment(
        tripId: string,
        attachmentId: string,
        bytes: Uint8Array,
      ): Promise<boolean> {
        const config = syncManager.getConfig(tripId);
        if (config === null) {
          return false;
        }
        await uploadEncryptedAttachment({
          relayUrl: config.relayUrl,
          shareKey: config.shareKey,
          attachmentId,
          bytes,
        });
        return true;
      },
      async downloadAttachment(
        tripId: string,
        attachmentId: string,
      ): Promise<Uint8Array<ArrayBuffer> | null> {
        const config = syncManager.getConfig(tripId);
        if (config === null) {
          return null;
        }
        return downloadEncryptedAttachment({
          relayUrl: config.relayUrl,
          shareKey: config.shareKey,
          attachmentId,
        });
      },
      async deleteAttachment(tripId: string, attachmentId: string): Promise<boolean> {
        const config = syncManager.getConfig(tripId);
        if (config === null) {
          return false;
        }
        await deleteEncryptedAttachment({
          relayUrl: config.relayUrl,
          shareKey: config.shareKey,
          attachmentId,
        });
        return true;
      },
    };
  }

  const browserSyncAttachments = createBrowserSyncAttachmentOps();

  // Makes this tab the only one that syncs. Tabs share the trip store and the
  // sync records, so the active tab leads and follower tabs render live status
  // broadcast over BroadcastChannel instead of getting stuck on "Syncing…".
  let isSyncLeader = false;
  let syncGeneration = 0;
  let leadPromise: Promise<void> | null = null;
  let releaseSyncLock: (() => void) | null = null;

  function cacheCurrentStatusesBeforeSuspend(): void {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key !== null && key.startsWith("waybook-sync:")) {
        const tripId = key.slice("waybook-sync:".length);
        const snap = snapshotStatusForTrip(tripId);
        if (snap !== null) {
          remoteSyncStatuses.set(tripId, snap);
        }
      }
    }
  }

  function stepDownSyncLeader(): void {
    if (isSyncLeader) {
      cacheCurrentStatusesBeforeSuspend();
    }
    syncGeneration += 1;
    isSyncLeader = false;
    const release = releaseSyncLock;
    releaseSyncLock = null;
    syncManager.suspend();
    release?.();
    postSyncChannel({ type: "request-status" });
    updateSyncStateFromManager();
  }

  async function leadSync(steal = true): Promise<void> {
    if (isSyncLeader) {
      return;
    }
    if (leadPromise !== null) {
      return leadPromise;
    }

    const attempt = (async () => {
      const thisGen = ++syncGeneration;
      if (navigator.locks !== undefined) {
        const acquired = await new Promise<boolean>((resolve) => {
          let settled = false;
          const finish = (value: boolean) => {
            if (!settled) {
              settled = true;
              resolve(value);
            }
          };
          const lockOptions: LockOptions = steal ? { steal: true } : { ifAvailable: true };
          navigator.locks
            .request(SYNC_LOCK_NAME, lockOptions, (lock) => {
              if (lock === null) {
                finish(false);
                return;
              }
              if (thisGen !== syncGeneration) {
                finish(false);
                return;
              }
              isSyncLeader = true;
              finish(true);
              return new Promise<void>((release) => {
                releaseSyncLock = release;
              });
            })
            .catch(() => {
              // Another tab stole the lock or aborted this attempt.
              if (thisGen === syncGeneration) {
                cacheCurrentStatusesBeforeSuspend();
                isSyncLeader = false;
                releaseSyncLock = null;
                syncManager.suspend();
                postSyncChannel({ type: "request-status" });
                updateSyncStateFromManager();
              }
              finish(false);
            });
        });
        if (!acquired || thisGen !== syncGeneration) {
          postSyncChannel({ type: "request-status" });
          updateSyncStateFromManager();
          return;
        }
      } else {
        isSyncLeader = true;
      }

      if (thisGen !== syncGeneration || !isSyncLeader) {
        return;
      }
      await syncManager.resumeAll();
      if (thisGen === syncGeneration && isSyncLeader) {
        broadcastAllSyncStatuses();
        updateSyncStateFromManager();
      }
    })();

    leadPromise = attempt;
    try {
      await attempt;
    } finally {
      if (leadPromise === attempt) {
        leadPromise = null;
      }
    }
  }

  if (syncStatusChannel !== null) {
    syncStatusChannel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as SyncChannelMessage | null;
      if (typeof data !== "object" || data === null) {
        return;
      }
      if (data.type === "request-status") {
        if (isSyncLeader) {
          broadcastAllSyncStatuses();
        }
        return;
      }
      if (data.type === "status") {
        remoteSyncStatuses.set(data.tripId, data.status);
        if (!isSyncLeader) {
          updateSyncStateFromManager();
        }
        return;
      }
      if (data.type === "disabled") {
        remoteSyncStatuses.delete(data.tripId);
        if (!isSyncLeader) {
          updateSyncStateFromManager();
        }
        return;
      }
      if (data.type === "revoked") {
        remoteSyncStatuses.delete(data.tripId);
        if (!isSyncLeader) {
          updateSyncStateFromManager();
          if (state.id === data.tripId) {
            notify(SYNC_REVOKED_PEER_NOTICE);
          }
        }
        return;
      }
      if (data.type === "leader-bye" && data.leaderId !== tabId) {
        if (!isSyncLeader) {
          void leadSync(false).catch(() => undefined);
        }
      }
    };
  }

  // Takes over syncing in the visible tab and replaces dead connections.
  function wakeSync(): void {
    if (document.visibilityState !== "visible") {
      return;
    }

    if (isSyncLeader) {
      syncManager.wake();
    } else {
      void leadSync(true).catch(() => undefined);
    }
  }

  // Rewrites the URL bar from a secret share fragment to the plain trip route.
  function replaceShareHash(tripId: string): void {
    const nextHash = tripHash(tripId, "plan", "");
    if (window.location.hash === nextHash) {
      return;
    }
    history.replaceState(null, "", nextHash);
  }

  // Opens a self-contained #snapshot/<payload> in memory without overwriting local trips.
  async function openSnapshotFromHash(hash: string): Promise<void> {
    preserveShareHash = true;
    set({
      ...closed,
      busy: true,
      mode: "plan",
      scopeId: "",
      scrollDayId: "",
      hoveredEntryId: "",
      selectedId: "",
      focus: null,
      mapOpen: false,
      saved: "",
      savedAgentEdit: false,
      readOnlySource: "snapshot",
      readOnlyTrip: null,
    });
    try {
      const snapshotTrip = await decodeReadOnlySnapshot(hash);
      set({
        id: snapshotTrip.id,
        readOnlySource: "snapshot",
        readOnlyTrip: snapshotTrip,
        busy: false,
        error: "",
      });
    } catch (error) {
      preserveShareHash = false;
      set({ readOnlySource: "", readOnlyTrip: null, busy: false });
      fail(error);
    }
  }

  // Joins a shared trip from a #share/<tripId>/<key>[?mode=view|?owner=<token>] link and opens it locally.
  // Preserves the secret #share fragment in the URL bar while offline or until saved.
  async function joinSharedTripFromHash(link: {
    tripId: string;
    key: string;
    readOnly?: boolean;
    writeToken?: string;
    ownerToken?: string;
  }): Promise<void> {
    const readOnly = link.readOnly === true;
    preserveShareHash = true;
    pendingShareJoinTripId = link.tripId;
    set({
      ...closed,
      id: link.tripId,
      mode: "plan",
      scopeId: "",
      scrollDayId: "",
      hoveredEntryId: "",
      selectedId: "",
      focus: null,
      mapOpen: false,
      saved: "",
      savedAgentEdit: false,
      readOnlySource: readOnly ? "share" : "",
      readOnlyTrip: null,
    });
    try {
      if (navigator.onLine === false) {
        throw new Error(SYNC_JOIN_OFFLINE_ERROR);
      }
      const savedConfig = syncManager.getConfig(link.tripId);
      const savedRelay = savedConfig?.relayUrl ?? "";
      const relayUrl =
        savedRelay !== "" ? savedRelay : defaultRelayUrlFromLocation(window.location);
      if (relayUrl === "") {
        throw new Error(SYNC_JOIN_NO_RELAY_ERROR);
      }
      await leadSync(true);
      await syncManager.joinSharedTrip({
        tripId: link.tripId,
        shareKey: link.key,
        relayUrl,
        ...(readOnly ? { readOnly: true } : {}),
        ...(!readOnly && link.writeToken !== undefined ? { writeToken: link.writeToken } : {}),
        ...(!readOnly && link.ownerToken !== undefined ? { ownerToken: link.ownerToken } : {}),
      });
      const resolvedReadOnly = readOnly || syncManager.getRole(link.tripId) === "viewer";
      pendingShareJoinTripId = null;
      await refresh();
      if (!state.trips.some((trip) => trip.id === link.tripId)) {
        throw new Error(SYNC_JOIN_MISSING_TRIP_ERROR);
      }
      if (resolvedReadOnly) {
        // Keep read-only view mode & URL fragment; edits are blocked locally & by the relay.
        set({
          readOnlySource: "share",
          readOnlyTrip: null,
          syncRole: "viewer",
          id: link.tripId,
          mode: "plan",
        });
        notify("Opened read-only shared trip");
      } else {
        preserveShareHash = false;
        replaceShareHash(link.tripId);
        open(link.tripId);
        if (currentIdentity.personName.trim() === "") {
          set({
            showJoinIdentityPrompt: true,
            joinIdentityNameDraft: "",
            joinIdentityDeviceDraft: currentIdentity.deviceName,
            joinIdentityAddToSplit: true,
          });
        }
        notify(SHARE_NOTICE_JOINING);
      }
      broadcastSyncStatus(link.tripId);
      updateSyncStateFromManager();
    } catch (error) {
      pendingShareJoinTripId = null;
      await refresh().catch(() => undefined);
      fail(error);
    }
  }

  // Scrolls the Share & Live Sync section into view without popping up touch keyboards.
  function focusSyncSettingsSection(): void {
    const coarse =
      typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)")?.matches === true;
    const focusTarget = () => {
      const section = container.querySelector<HTMLElement>(SYNC_SETTINGS_FOCUS_SELECTOR);
      if (section === null) {
        return;
      }
      section.scrollIntoView?.({ block: "nearest" });
      if (coarse) {
        return;
      }
      const target = section.querySelector<HTMLElement>(SYNC_SETTINGS_FOCUSABLE_SELECTOR);
      target?.focus({ preventScroll: true });
    };
    focusTarget();
    window.requestAnimationFrame(() => {
      focusTarget();
      window.requestAnimationFrame(focusTarget);
    });
  }

  function openShareDialog(initialTab?: ShareModalTab): void {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    const savedRelay = syncManager.getConfig(trip.id)?.relayUrl ?? "";
    const syncPatch = syncStatePatchForTrip(trip.id);
    const shareTab: ShareModalTab =
      initialTab ?? (state.readOnlySource === "snapshot" ? "passport" : "live");
    set({
      ...closed,
      dialog: "share",
      draftTrip: trip,
      shareTab,
      snapshotUrl: "",
      snapshotEncodedBytes: 0,
      snapshotTooLarge: false,
      snapshotError: "",
      passportTheme: state.dark ? "dark" : "light",
      identityPersonName: currentIdentity.personName,
      identityDeviceName: currentIdentity.deviceName,
      syncRelayUrl: savedRelay !== "" ? savedRelay : defaultRelayUrlFromLocation(window.location),
      ...syncPatch,
    });
    if (shareTab === "live" && state.readOnlySource !== "snapshot") {
      focusSyncSettingsSection();
    }
  }

  function openBudgetDialog(tab: "budget" | "split" = "budget"): void {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    set({
      ...closed,
      dialog: "budget",
      draftTrip: trip,
      budgetTab: tab,
      budgetQuickExpense: {
        title: "",
        amount: "",
        currency: trip.currency,
        paidBy: trip.travelers?.[0]?.id ?? "",
        splitEqually: true,
      },
      budgetNewTravelerName: "",
      budgetStatus: "",
    });
  }

  async function applyBudgetActions(actions: Action[], statusNotice: string): Promise<void> {
    const trip = current();
    if (!trip || state.readOnlySource !== "") {
      return;
    }
    await api.apply({ tripId: trip.id, revision: trip.revision, actions });
    await refresh();
    markSaved();
    set({ budgetStatus: statusNotice });
  }

  function openSettingsDialog(): void {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    const savedRelay = syncManager.getConfig(trip.id)?.relayUrl ?? "";
    const syncPatch = syncStatePatchForTrip(trip.id);
    set({
      ...closed,
      dialog: "settings",
      draftTrip: trip,
      title: trip.title,
      window: trip.window ?? "",
      currency: trip.currency,
      startDate: trip.startDate ?? "",
      fxRows: buildFxRows(trip, trip.currency),
      syncRelayUrl: savedRelay !== "" ? savedRelay : defaultRelayUrlFromLocation(window.location),
      ...syncPatch,
    });
    if (!state.offlineMapBusy) {
      void refreshOfflineMapStatus(trip.id);
    }
  }

  async function enableSyncForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    const relayUrl = normalizeRelayUrl(state.syncRelayUrl);
    if (relayUrl === "") {
      throw new Error(SYNC_RELAY_REQUIRED_ERROR);
    }
    await leadSync(true);
    const config = await syncManager.enableTripSync(trip, relayUrl);
    broadcastSyncStatus(trip.id);
    set({
      ...syncStatePatchForTrip(trip.id),
      syncRelayUrl: config.relayUrl,
      syncError: "",
    });
  }

  async function rotateSyncLinkForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    await leadSync(true);
    const config = await syncManager.rotateShareLink(trip.id, window.location.origin);
    broadcastSyncStatus(trip.id);
    set({
      ...syncStatePatchForTrip(trip.id),
      syncRelayUrl: config.relayUrl,
      syncError: "",
      error: "",
    });
    notify(SYNC_ROTATED_NOTICE);
  }

  async function stopSharingForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    revokingTripIds.add(trip.id);
    try {
      await leadSync(true);
      await syncManager.stopSharingForEveryone(trip.id);
      remoteSyncStatuses.delete(trip.id);
      postSyncChannel({ type: "revoked", tripId: trip.id });
      set({
        ...syncStatePatchForTrip(trip.id),
        error: "",
      });
      notify(SYNC_REVOKED_SELF_NOTICE);
    } finally {
      revokingTripIds.delete(trip.id);
    }
  }

  async function disableSyncForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    syncManager.leaveSharedTrip(trip.id);
    remoteSyncStatuses.delete(trip.id);
    postSyncChannel({ type: "disabled", tripId: trip.id });
    set({
      ...syncStatePatchForTrip(trip.id),
      error: "",
    });
    notify(SYNC_LEFT_NOTICE);
  }

  let bridgeEventSource: EventSource | null = null;
  let bridgeSyncing = false;
  let bridgeSyncPending = false;
  let bridgeSyncTimer: number | undefined;

  // Probe the optional localhost bridge without logging when it is not running.
  async function bridgeHealthy(): Promise<boolean> {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), BRIDGE_PROBE_TIMEOUT_MS);
    try {
      const response = await fetch(BRIDGE_HEALTH_URL, {
        signal: controller.signal,
        cache: "no-store",
      });
      if (!response.ok) {
        return false;
      }
      const payload: unknown = await response.json();
      if (typeof payload !== "object" || payload === null) {
        return false;
      }
      return (payload as { ok?: unknown }).ok === true;
    } catch {
      return false;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  async function bridgeRequest<T>(path: string, init?: RequestInit): Promise<T | null> {
    try {
      const response = await fetch(`${BRIDGE_ORIGIN}${path}`, init);
      if (!response.ok) {
        return null;
      }
      return (await response.json()) as T;
    } catch {
      return null;
    }
  }

  async function pushBridgeTrip(trip: Trip, expectedRevision: number | null): Promise<boolean> {
    const headers = { "Content-Type": HTTP_JSON_CONTENT_TYPE };
    if (expectedRevision === null) {
      const result = await bridgeRequest<BridgeWritePayload>("/api/trips", {
        method: "POST",
        headers,
        body: JSON.stringify({ trip }),
      });
      return result !== null;
    }
    const result = await bridgeRequest<BridgeWritePayload>(
      `/api/trips/${encodeURIComponent(trip.id)}`,
      {
        method: "PUT",
        headers,
        body: JSON.stringify({ trip, expectedRevision }),
      },
    );
    return result !== null;
  }

  // Reconcile IndexedDB and bridge files by revision, pushing local edits and
  // pulling agent edits without ever overwriting a newer revision.
  async function reconcileBridge(): Promise<void> {
    if (!state.bridgeConnected) {
      return;
    }
    if (bridgeSyncing) {
      bridgeSyncPending = true;
      return;
    }
    bridgeSyncing = true;
    let localChanged = false;
    try {
      const payload = await bridgeRequest<BridgeTripPayload>("/api/trips");
      if (!payload || !Array.isArray(payload.trips)) {
        return;
      }
      const remoteTrips = payload.trips as Trip[];
      let localTrips: Trip[];
      try {
        localTrips = await store.list();
      } catch {
        return;
      }
      const localById = new Map(localTrips.map((trip) => [trip.id, trip]));
      const remoteById = new Map(remoteTrips.map((trip) => [trip.id, trip]));
      for (const remote of remoteTrips) {
        const local = localById.get(remote.id);
        if (!local) {
          try {
            await store.put(remote, null);
            localChanged = true;
          } catch {
            /* race with another local write */
          }
          continue;
        }
        if (remote.revision > local.revision) {
          try {
            await store.put(remote, local.revision);
            localChanged = true;
          } catch {
            /* race with another local write */
          }
          continue;
        }
        if (local.revision > remote.revision) {
          await pushBridgeTrip(local, remote.revision);
        }
      }
      for (const local of localTrips) {
        if (remoteById.has(local.id)) {
          continue;
        }
        await pushBridgeTrip(local, null);
      }
    } catch {
      /* bridge failures stay silent while offline */
    } finally {
      bridgeSyncing = false;
      if (localChanged) {
        await refresh().catch(() => undefined);
      }
      if (bridgeSyncPending) {
        bridgeSyncPending = false;
        scheduleBridgeSync();
      }
    }
  }

  function scheduleBridgeSync(): void {
    if (!state.bridgeConnected) {
      return;
    }
    window.clearTimeout(bridgeSyncTimer);
    bridgeSyncTimer = window.setTimeout(() => {
      bridgeSyncTimer = undefined;
      void reconcileBridge();
    }, BRIDGE_SYNC_DEBOUNCE_MS);
  }

  function closeBridgeEvents(): void {
    if (bridgeEventSource !== null) {
      bridgeEventSource.close();
      bridgeEventSource = null;
    }
    window.clearTimeout(bridgeSyncTimer);
    bridgeSyncTimer = undefined;
  }

  function openBridgeEvents(): void {
    closeBridgeEvents();
    const source = new EventSource(BRIDGE_EVENTS_URL);
    bridgeEventSource = source;
    source.addEventListener("trip-changed", () => {
      if (bridgeEventSource !== source) {
        return;
      }
      scheduleBridgeSync();
      const trip = current();
      if (trip) {
        pendingAgentCheckTripId = trip.id;
        void syncHistoryGraph(trip, "announce-agent");
      }
    });
    source.onerror = () => {
      if (bridgeEventSource !== source) {
        return;
      }
      closeBridgeEvents();
      set({ bridgeConnected: false });
    };
  }

  async function connectBridge(): Promise<void> {
    set({ bridgeBusy: true, bridgeError: "" });
    const healthy = await bridgeHealthy();
    if (!healthy) {
      set({
        bridgeBusy: false,
        bridgeConnected: false,
        bridgeError: "No bridge on 127.0.0.1:4181 — run npm run bridge",
      });
      return;
    }
    try {
      localStorage.setItem(BRIDGE_PREF_KEY, BRIDGE_PREF_ON);
    } catch {
      /* storage preference is optional */
    }
    openBridgeEvents();
    set({ bridgeConnected: true, bridgeBusy: false, bridgeError: "" });
    await reconcileBridge();
  }

  function disconnectBridge(): void {
    try {
      localStorage.setItem(BRIDGE_PREF_KEY, BRIDGE_PREF_OFF);
    } catch {
      /* storage preference is optional */
    }
    closeBridgeEvents();
    set({ bridgeConnected: false, bridgeBusy: false, bridgeError: "" });
  }

  async function bootBridge(): Promise<void> {
    let preference: string | null = null;
    try {
      preference = localStorage.getItem(BRIDGE_PREF_KEY);
    } catch {
      preference = null;
    }
    if (preference !== BRIDGE_PREF_ON) {
      return;
    }
    const healthy = await bridgeHealthy();
    if (!healthy) {
      return;
    }
    openBridgeEvents();
    set({ bridgeConnected: true, bridgeError: "" });
    await reconcileBridge();
  }

  async function copyToClipboard(text: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(text);
      notify("Copied to clipboard");
      return;
    } catch {
      /* try the legacy fallback below */
    }
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.append(area);
      area.select();
      const copied = document.execCommand("copy");
      area.remove();
      if (copied) {
        notify("Copied to clipboard");
      }
    } catch {
      /* clipboard access is optional */
    }
  }

  async function refreshFxRates(): Promise<void> {
    const base = state.currency.trim().toUpperCase();
    if (!FX_CODE_PATTERN.test(base)) {
      fail(new Error("Enter a three-letter base currency (e.g. AUD) before refreshing FX rates."));
      return;
    }
    if (state.fxRows.length === 0) {
      return;
    }
    set({ fxBusy: true, error: "" });
    try {
      const codes = state.fxRows.map((row) => row.code);
      const live = await fetchLiveFxRates(base, codes);
      const updatedCount = Object.keys(live).length;
      if (updatedCount === 0) {
        throw new Error("No live FX rates returned for the selected currencies.");
      }
      const rows = state.fxRows.map((row) => {
        const fx = live[row.code];
        if (fx === undefined) {
          return row;
        }
        return {
          ...row,
          value: formatRateInput(fx.rate),
          source: fx.source,
          updatedAt: fx.updatedAt,
        };
      });
      set({ fxRows: rows, fxBusy: false });
    } catch (error) {
      set({ fxBusy: false });
      fail(error);
    }
  }

  function cancelOfflineDownload(): void {
    if (offlineMapAbort !== null) {
      offlineMapAbort.abort();
      offlineMapAbort = null;
    }
  }

  async function refreshOfflineMapStatus(tripId: string): Promise<void> {
    const version = ++offlineStatusVersion;
    if (tripId === "") {
      set({
        offlineMapStatus: null,
        offlineMapProgress: null,
        offlineMapError: "",
      });
      return;
    }
    const status = await getOfflineCityPackStatus(tripId).catch(() => null);
    if (version !== offlineStatusVersion || state.id !== tripId) {
      return;
    }
    set({ offlineMapStatus: status });
  }

  function focusOfflineMapSettingsSection(): void {
    const focusTarget = () => {
      const section = container.querySelector<HTMLElement>(OFFLINE_MAP_SETTINGS_FOCUS_SELECTOR);
      section?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    };
    requestAnimationFrame(() => requestAnimationFrame(focusTarget));
  }

  async function downloadOfflineMapForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip || state.offlineMapBusy) {
      return;
    }
    cancelOfflineDownload();
    const controller = new AbortController();
    offlineMapAbort = controller;
    let lastProgressUpdateAt = 0;
    let lastPhase = "style";
    set({
      offlineMapBusy: true,
      offlineMapError: "",
      offlineMapProgress: {
        phase: "style",
        completed: 0,
        total: 0,
        bytes: 0,
        maxBytes: MAX_OFFLINE_BYTES,
        cachedTiles: 0,
      },
    });
    try {
      const status = await downloadOfflineCityPack(trip, {
        signal: controller.signal,
        onProgress: (progress) => {
          if (offlineMapAbort !== controller || state.id !== trip.id) {
            return;
          }
          const now = Date.now();
          const phaseChanged = progress.phase !== lastPhase;
          const isFinal =
            progress.phase === "done" ||
            progress.phase === "aborted" ||
            progress.phase === "capped";
          if (
            !phaseChanged &&
            !isFinal &&
            now - lastProgressUpdateAt < OFFLINE_PROGRESS_THROTTLE_MS
          ) {
            return;
          }
          lastPhase = progress.phase;
          lastProgressUpdateAt = now;
          set({ offlineMapProgress: progress });
        },
      });
      if (offlineMapAbort === controller) {
        offlineMapAbort = null;
      }
      if (state.id !== trip.id) {
        return;
      }
      if (controller.signal.aborted && status.cachedTiles === 0) {
        await clearOfflineCityPack(trip.id).catch(() => undefined);
        set({
          offlineMapBusy: false,
          offlineMapProgress: null,
          offlineMapStatus: null,
          offlineMapError: "Download cancelled.",
        });
        return;
      }
      set({
        offlineMapBusy: false,
        offlineMapProgress: null,
        offlineMapStatus: status.cachedTiles > 0 ? status : null,
        offlineMapError: controller.signal.aborted
          ? "Download cancelled. Partial tiles kept offline."
          : status.cachedTiles === 0
            ? "No tiles could be downloaded right now. Check your connection and try again."
            : "",
      });
    } catch (error) {
      if (offlineMapAbort === controller) {
        offlineMapAbort = null;
      }
      if (state.id !== trip.id) {
        return;
      }
      set({
        offlineMapBusy: false,
        offlineMapProgress: null,
        offlineMapError:
          error instanceof Error ? error.message : "Could not download offline street tiles.",
      });
    }
  }

  async function removeOfflineMapForCurrentTrip(): Promise<void> {
    const trip = current();
    if (!trip) {
      return;
    }
    cancelOfflineDownload();
    await clearOfflineCityPack(trip.id).catch(() => undefined);
    if (state.id !== trip.id) {
      return;
    }
    set({
      offlineMapStatus: null,
      offlineMapProgress: null,
      offlineMapBusy: false,
      offlineMapError: "",
    });
  }

  function open(id: string) {
    preserveShareHash = false;
    cancelOfflineDownload();
    revokeTicketObjectUrls(state.ticketModal);
    lastLoadedOfflineTripId = id;
    const targetTrip = state.trips.find((t) => t.id === id);
    const nextMobileTab =
      targetTrip && shouldDefaultMobileToToday(targetTrip, localTodayIso()) ? "today" : "plan";
    initializedMobileTabTripId = targetTrip ? id : "";
    const nextMode: Mode =
      nextMobileTab === "today" && window.innerWidth <= 800 ? "travel" : "plan";
    set({
      ...closed,
      id,
      selectedId: "",
      scopeId: "",
      scrollDayId: "",
      hoveredEntryId: "",
      gapFilter: "all",
      pingMode: false,
      activePingId: "",
      pingDraft: null,
      pingCommentDraft: "",
      mode: nextMode,
      railTab: nextMode === "travel" ? "today" : "days",
      sheetDetent: "default",
      mobileTab: nextMobileTab,
      mastMenuOpen: false,
      dayJumpOpen: false,
      dayJumpQuery: "",
      dayJumpActiveIndex: 0,
      mobileOverflowOpen: false,
      mobileCaptureMode: null,
      mobileMapCardId: "",
      flights: false,
      focus: null,
      mapOpen: false,
      saved: "",
      savedAgentEdit: false,
      lastSavedAt: "",
      historyGraph: null,
      detourSlots: [],
      activeDetourIndex: 0,
      detourCandidate: null,
      routeBranchPreview: null,
      offlineMapStatus: null,
      offlineMapProgress: null,
      offlineMapBusy: false,
      offlineMapError: "",
      attachmentCounts: [],
      drawerAttachments: [],
      vaultBusy: false,
      vaultError: "",
      ticketModal: null,
      fieldCardFullscreen: false,
      showJoinIdentityPrompt: false,
    });
    window.scrollTo(0, 0);
    void syncHistoryGraph(targetTrip ?? null);
    void refreshOfflineMapStatus(id);
    if (targetTrip) {
      lastReconciledTripId = targetTrip.id;
      lastReconciledManifestKey = attachmentManifestKey(targetTrip);
      void reconcileSyncedAttachments(targetTrip);
    } else {
      lastReconciledTripId = "";
      lastReconciledManifestKey = "";
      void refreshTripAttachmentCounts(id);
    }
    updateSyncStateFromManager();
  }

  async function add(trip: Trip) {
    await refresh();
    open(trip.id);
    markSaved();
  }

  // Always bind a drawer or modal save to its opening revision.
  async function perform(event: Event, trip: Trip | undefined) {
    if (event._tag === "Create") {
      const created = await api.create();
      await add(created);
      if (window.innerWidth > 800) {
        set({ editingTitle: true, titleDraft: created.title });
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            const titleInput = container.querySelector<HTMLInputElement>(".wb-trip-title-input");
            if (titleInput !== null) {
              titleInput.focus({ preventScroll: true });
              titleInput.select();
              return;
            }
            const capture = container.querySelector<HTMLInputElement>(".wb-out__capture-input");
            capture?.focus({ preventScroll: true });
          });
        });
      } else {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => {
            const capture = container.querySelector<HTMLInputElement>(".wb-out__capture-input");
            capture?.focus({ preventScroll: true });
          });
        });
      }
      return;
    }
    if (event._tag === "Example") {
      const example = exampleTrip();
      await store.put(example, null);
      return add(example);
    }
    if (!trip) {
      return;
    }
    const draft = state.draftTrip ?? trip;
    let successNotice = "";
    const batch = (): Batch => {
      const value = JSON.parse(state.json);
      if (value.tripId !== trip.id || value.revision !== draft.revision) {
        throw Error("The proposal must target this trip and its opening revision.");
      }
      return value;
    };

    switch (event._tag) {
      case "QuickSave": {
        const destination = trip.days.find((day) => day.id === event.dayId)?.title ?? "Inbox";
        const actions = await confirmActionsForAwsStorage(savePlaceActions(trip, event));
        const result = await api.apply({
          tripId: trip.id,
          revision: trip.revision,
          actions,
        });
        await refresh();
        if (current()?.id === trip.id && current()?.revision === result.revision) {
          set({ focus: null, lastSavedAt: SAVED_TIMESTAMP });
          notify(`Saved ${event.name} to ${destination}`);
        }
        return;
      }
      case "Duplicate":
        return add(await api.duplicate(trip.id));
      case "ConfirmRemove":
        await deleteTripVaultAttachments(draft.id, browserVault).catch(() => undefined);
        await api.remove(draft.id, draft.revision);
        open("");
        break;
      case "Undo":
        await api.undo(trip.id, trip.revision);
        break;
      case "UndoLastAgent":
        await undoLastAgentEdit();
        return;
      case "Export": {
        const filename = sanitizeExportFilename(trip.title, "json");
        downloadTextFile(filename, await api.exportTrip(trip.id), "application/json");
        notify(`Exported ${filename}`);
        return;
      }
      case "ExportIcs": {
        const count = countIcsEvents(trip);
        if (count === 0) {
          notify("No scheduled dated events to export yet.");
          return;
        }
        const filename = sanitizeExportFilename(trip.title, "ics");
        downloadTextFile(filename, exportTripToIcs(trip), "text/calendar;charset=utf-8");
        notify(`Exported ${filename} (${count} events)`);
        return;
      }
      case "ExportGpx": {
        const count = countGpxWaypoints(trip);
        if (count === 0) {
          notify("No mapped places to export yet.");
          return;
        }
        const filename = sanitizeExportFilename(trip.title, "gpx");
        downloadTextFile(filename, exportTripToGpx(trip), "application/gpx+xml;charset=utf-8");
        notify(`Exported ${filename} (${count} waypoints)`);
        return;
      }
      case "PrintDossier": {
        window.print();
        return;
      }
      case "Preview": {
        const proposed = await api.preview(batch());
        set({ previewItems: describeChanges(draft, proposed) });
        return;
      }
      case "Apply": {
        const proposal = batch();
        await api.apply(proposal);
        break;
      }
      case "SaveSettings": {
        const currency = state.currency.trim().toUpperCase();
        if (!FX_CODE_PATTERN.test(currency)) {
          throw Error("Base currency must be a three-letter code, e.g. AUD.");
        }
        if (
          currency !== draft.currency &&
          draft.entries.some((e) => e.costMinor && !e.costCurrency)
        ) {
          throw Error(
            "Clear existing costs without a currency before changing the base currency. Waybook does not convert fares.",
          );
        }
        const today = todayIsoDate();
        const fxRates: Record<string, FxRate> = {};
        for (const row of state.fxRows) {
          const code = row.code.trim().toUpperCase();
          if (!FX_CODE_PATTERN.test(code) || code === currency) {
            continue;
          }
          const raw = row.value.trim();
          if (raw === "") {
            continue;
          }
          const rate = Number(normalizeDecimalText(raw));
          if (!Number.isFinite(rate) || rate <= 0) {
            throw Error(
              `FX rate for ${code} must be a positive number (1 ${code} = ? ${currency}).`,
            );
          }
          fxRates[code] = {
            rate,
            source: row.source === FX_SOURCE_LIVE ? "live" : "manual",
            updatedAt: row.updatedAt !== "" ? row.updatedAt : today,
          };
        }
        const actions: Action[] = [
          {
            op: "trip.edit",
            fields: {
              title: state.title.trim(),
              window: state.window.trim(),
              currency,
              startDate: state.startDate,
              fxRates: Object.keys(fxRates).length > 0 ? fxRates : undefined,
            },
          },
        ];
        await api.apply({
          tripId: draft.id,
          revision: draft.revision,
          actions,
        });
        break;
      }
      case "Commit":
      case "Save": {
        const target = event._tag === "Save" ? draft : trip;
        const actions = [...event.actions];
        // A dropped pin is only persisted when its new entry is saved.
        const placeId = state.entry?.placeId;
        if (placeId && !trip.places.some((p) => p.id === placeId) && event._tag === "Save") {
          const pinned = draft.places.find((p) => p.id === placeId);
          const edited = actions.find((a) => a.op === "place.edit" && a.id === placeId);
          if (
            pinned &&
            actions.some(
              (a) =>
                a.op === "entry.add" &&
                (a.entry.placeId === placeId || a.entry.toPlaceId === placeId),
            )
          ) {
            actions.unshift({ op: "place.add", place: pinned });
          } else if (edited) {
            actions.splice(actions.indexOf(edited), 1);
          }
        }
        const confirmedActions = await confirmActionsForAwsStorage(actions);
        await api.apply({
          tripId: target.id,
          revision: target.revision,
          actions: confirmedActions,
        });
        if (event._tag === "Commit") {
          successNotice = bookedOptionSwapNotice(trip, actions);
        }
        if (event._tag === "Save") {
          set({ selectedId: state.entry?.id ?? "", focus: null });
        }
        break;
      }
    }
    set(closed);
    restoreDialogFocus();
    await refresh();
    if (event._tag !== "ConfirmRemove") {
      markSaved();
    }
    if (successNotice !== "") {
      notify(successNotice);
    }
  }

  async function checkpointTrip(label: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const trimmed = label.trim();
    if (trimmed === "") {
      throw new Error("Checkpoint label is required.");
    }
    const graph = await api.checkpoint(trip.id, trimmed);
    if (current()?.id === trip.id) {
      set({ historyGraph: graph });
      notify(`Saved checkpoint “${trimmed}”`);
    }
  }

  async function forkTripBranch(name: string, fromNodeIdRaw: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const trimmed = name.trim();
    if (trimmed === "") {
      throw new Error("Branch name is required.");
    }
    const fromNodeId = fromNodeIdRaw.trim() === "" ? undefined : fromNodeIdRaw.trim();
    const graph = await api.forkBranch(trip.id, trimmed, fromNodeId);
    if (current()?.id === trip.id) {
      set({ historyGraph: graph });
      notify(`Forked branch “${trimmed}”`);
    }
  }

  async function acceptProposalById(proposalId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const author =
      trip.proposals?.find((proposal) => proposal.id === proposalId)?.authorLabel ?? "agent";
    await api.acceptProposal(trip.id, trip.revision, proposalId);
    await refresh();
    await syncHistoryGraph();
    notify(`Accepted suggestion from ${author}`);
  }

  async function tryProposalOnBranchById(proposalId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const result = await api.tryProposalOnBranch(trip.id, trip.revision, proposalId);
    await refresh();
    await syncHistoryGraph();
    notify(`Exploring suggestion on branch “${result.branchName}”`);
  }

  async function dismissProposalById(proposalId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    await api.dismissProposal(trip.id, trip.revision, proposalId);
    await refresh();
    await syncHistoryGraph();
    notify("Dismissed suggestion");
  }

  async function checkoutTripNode(nodeId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const graph = state.historyGraph ?? (await api.getHistoryGraph(trip.id));
    const target = graph.nodes[nodeId];
    const label = target?.label ?? "earlier version";
    await api.checkout(trip.id, trip.revision, nodeId);
    set({
      selectedId: "",
      focus: null,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
    });
    await refresh();
    await syncHistoryGraph();
    notify(`Restored “${label}” — previous branch kept`);
  }

  // Forks a branch named after the detour city and inserts a day + stay right
  // after the chosen slot's anchor day; the original branch stays untouched.
  async function applyDetourAsBranch(params: {
    name: string;
    lat: number;
    lon: number;
    nights: number;
    afterDayId: string;
  }) {
    const trip = current();
    if (!trip) {
      return;
    }
    const candidate = {
      name: params.name,
      lat: params.lat,
      lon: params.lon,
      nights: params.nights,
    };
    const freshSlots = previewDetour(trip, candidate);
    const slot =
      freshSlots.find((item) => item.insertAfterDayId === params.afterDayId) ??
      state.detourSlots.find((item) => item.insertAfterDayId === params.afterDayId) ??
      freshSlots[0];
    if (slot === undefined) {
      throw new Error("This trip has no insertion slot for a detour yet.");
    }
    const graph = state.historyGraph ?? (await api.getHistoryGraph(trip.id));
    const cityName = slot.candidateName.trim();
    const baseName = `With ${cityName}`;
    let branchName = baseName;
    let suffix = 2;
    while (Object.hasOwn(graph.branches, branchName)) {
      branchName = `${baseName} ${suffix}`;
      suffix += 1;
    }
    await api.forkBranch(trip.id, branchName);
    const existingPlace = trip.places.find(
      (place) =>
        (typeof place.lat === "number" &&
          typeof place.lon === "number" &&
          Math.abs(place.lat - slot.candidateLat) < 0.01 &&
          Math.abs(place.lon - slot.candidateLon) < 0.01) ||
        place.name.trim().toLowerCase() === cityName.toLowerCase(),
    );
    const place = existingPlace ?? {
      id: crypto.randomUUID(),
      name: cityName,
      lat: slot.candidateLat,
      lon: slot.candidateLon,
    };
    const newDayId = crypto.randomUUID();
    const afterIndex = trip.days.findIndex((day) => day.id === slot.insertAfterDayId);
    const nextDay = afterIndex >= 0 ? trip.days[afterIndex + 1] : undefined;
    const actions: Action[] = [];
    if (existingPlace === undefined) {
      actions.push({ op: "place.add", place });
    }
    actions.push({
      op: "day.add",
      day: {
        id: newDayId,
        title: `${cityName} detour`,
      },
      ...(nextDay ? { beforeId: nextDay.id } : {}),
    });
    actions.push({
      op: "entry.add",
      entry: {
        id: crypto.randomUUID(),
        kind: "stay",
        title: `Stay in ${cityName}`,
        dayId: newDayId,
        placeId: place.id,
      },
    });
    const confirmedDetourActions = await confirmActionsForAwsStorage(actions);
    await api.apply({
      tripId: trip.id,
      revision: trip.revision,
      actions: confirmedDetourActions,
    });
    set({
      ...closed,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
      routeBranchDraft: null,
      previewProposalId: "",
      previewChecklist: [],
    });
    await refresh();
    await syncHistoryGraph();
    notify(`Forked “${branchName}” with ${cityName} — original branch kept intact`);
  }

  // Builds a concise branch label from the ordered stop names.
  function routeBranchNameForStops(stops: readonly RouteBranchStop[]): string {
    const names = stops.map((stop) => stop.name.trim()).filter((name) => name !== "");
    if (names.length === 0) {
      return BRANCH_NAME_FALLBACK;
    }
    const visible = names.slice(0, BRANCH_NAME_MAX_STOPS);
    if (names.length <= BRANCH_NAME_MAX_STOPS) {
      return `${BRANCH_NAME_PREFIX}${visible.join(BRANCH_NAME_ARROW)}`;
    }
    const overflow = names.length - visible.length;
    return `${BRANCH_NAME_PREFIX}${visible.join(BRANCH_NAME_ARROW)}${BRANCH_NAME_OVERFLOW_PREFIX}${overflow}`;
  }

  // Forks a fresh branch once and atomically swaps removed city days for the branch stops.
  async function applyRouteBranch(event: RouteBranchInput) {
    const trip = current();
    const preview = state.routeBranchPreview;
    if (!trip || preview === null) {
      return;
    }
    const graph = state.historyGraph ?? (await api.getHistoryGraph(trip.id));
    const baseName = routeBranchNameForStops(event.stops);
    let branchName = baseName;
    let suffix = BRANCH_NAME_SUFFIX_START;
    while (Object.hasOwn(graph.branches, branchName)) {
      branchName = `${baseName} ${suffix}`;
      suffix += 1;
    }
    const actions = buildRouteBranchActions(trip, preview, {
      mode: event.mode,
      stops: event.stops,
      fromDayId: event.fromDayId === EMPTY_DAY_ID ? undefined : event.fromDayId,
      rejoinDayId: event.rejoinDayId === EMPTY_DAY_ID ? undefined : event.rejoinDayId,
    });
    await api.forkBranch(trip.id, branchName);
    const confirmedBranchActions = await confirmActionsForAwsStorage(actions);
    await api.apply({
      tripId: trip.id,
      revision: trip.revision,
      actions: confirmedBranchActions,
    });
    set({
      ...closed,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
      routeBranchDraft: null,
      previewProposalId: "",
      previewChecklist: [],
    });
    await refresh();
    await syncHistoryGraph();
    notify(`Forked "${branchName}" — original branch kept intact`);
  }

  // Resolves the day commands act on: focused or selected scheduled day, else first scheduled day.
  function commandTargetDayId(trip: Trip): string | undefined {
    const scopedEntry = trip.entries.find((entry) => entry.id === state.scopeId);
    const focusedDayId = scopedEntry?.dayId ?? state.scopeId;
    const focusedDay = trip.days.find(
      (day) => day.id === focusedDayId && day.kind !== BUCKET_DAY_KIND,
    );
    if (focusedDay !== undefined) {
      return focusedDay.id;
    }
    const selectedEntry = trip.entries.find((entry) => entry.id === state.selectedId);
    const selectedDay = trip.days.find(
      (day) => day.id === selectedEntry?.dayId && day.kind !== BUCKET_DAY_KIND,
    );
    if (selectedDay !== undefined) {
      return selectedDay.id;
    }
    return trip.days.find((day) => day.kind !== BUCKET_DAY_KIND)?.id;
  }

  function appendCommandDay(kind: "day" | "bucket") {
    const trip = current();
    if (!trip) {
      return;
    }
    const day: Day =
      kind === "bucket"
        ? {
            id: crypto.randomUUID(),
            title: DEFAULT_BUCKET_TITLE,
            kind: "bucket",
          }
        : {
            id: crypto.randomUUID(),
            title: `${DEFAULT_DAY_TITLE_PREFIX}${
              trip.days.filter((item) => item.kind !== BUCKET_DAY_KIND).length + DAY_NUMBER_OFFSET
            }`,
          };
    receive(Message.Commit({ actions: [{ op: "day.add", day }] }));
  }

  function addCompareGroup() {
    const trip = current();
    if (!trip) {
      return;
    }
    const entry: Entry = {
      id: crypto.randomUUID(),
      kind: GROUP_ENTRY_KIND,
      title: DEFAULT_GROUP_TITLE,
    };
    const dayId = commandTargetDayId(trip);
    if (dayId !== undefined) {
      entry.dayId = dayId;
    }
    receive(Message.Commit({ actions: [{ op: "entry.add", entry }] }));
  }

  function openNewEntryDraft(kind: Entry["kind"], mode?: TransportMode) {
    const trip = current();
    if (!trip) {
      return;
    }
    const dayId = commandTargetDayId(trip);
    const entry: Entry = {
      id: crypto.randomUUID(),
      kind,
      title: "",
    };
    if (dayId !== undefined) {
      entry.dayId = dayId;
    }
    if (mode !== undefined) {
      entry.mode = mode;
    }
    captureDialogFocus();
    set({ ...closed, dialog: "editor", entry, draftTrip: trip });
  }

  function focusSelector(selector: string, selectAll = false) {
    window.requestAnimationFrame(() => {
      const target = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
      if (target === null) {
        return;
      }
      target.focus({ preventScroll: true });
      if (selectAll && "select" in target) {
        target.select();
      }
    });
  }

  function openPasteImportDialog(options?: {
    dayId?: string;
    mode?: PasteImportMode;
    groupId?: string;
  }) {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    const group =
      options?.groupId !== undefined && options.groupId !== ""
        ? trip.entries.find(
            (candidate) => candidate.id === options.groupId && candidate.kind === "group",
          )
        : undefined;
    const requestedDayId = options?.dayId ?? group?.dayId ?? "";
    const resolvedDay =
      requestedDayId !== ""
        ? trip.days.find((day) => day.id === requestedDayId)
        : trip.days.find((day) => day.id === state.scopeId);
    set({
      ...closed,
      dialog: DIALOG_PASTE_IMPORT,
      pasteText: "",
      pasteTargetDayId: resolvedDay?.id ?? "",
      quickImportMode: options?.mode ?? "auto",
      quickImportGroupId: group?.id ?? "",
      editingTitle: false,
    });
    focusSelector(".wb-paste-textarea");
  }

  async function submitPasteImport() {
    const trip = current();
    if (!trip) {
      return;
    }
    const activeGroup =
      state.quickImportGroupId !== ""
        ? trip.entries.find(
            (candidate) => candidate.id === state.quickImportGroupId && candidate.kind === "group",
          )
        : undefined;
    const parsed = parsePastedItinerary(state.pasteText, trip, {
      ...(state.pasteTargetDayId !== "" ? { targetDayId: state.pasteTargetDayId } : {}),
      mode: state.quickImportMode,
      ...(activeGroup !== undefined ? { targetGroupId: activeGroup.id } : {}),
    });
    if (parsed.actions.length === 0) {
      throw new Error(
        parsed.warnings[0] ?? "Paste at least one itinerary item, booking, or map link.",
      );
    }
    await api.proposeSuggestion(trip.id, trip.revision, {
      authorLabel: QUICK_IMPORT_AUTHOR,
      title: parsed.title,
      rationale: parsed.rationale,
      ...(parsed.targetDayId !== undefined ? { targetDayId: parsed.targetDayId } : {}),
      actions: parsed.actions,
    });
    set({
      ...closed,
      pasteText: "",
      pasteTargetDayId: "",
      quickImportMode: "auto",
      quickImportGroupId: "",
    });
    restoreDialogFocus();
    await refresh();
    await syncHistoryGraph();
    markSaved();
    notify(`Created suggestion card: “${parsed.title}”`);
  }

  async function commitInlineTitleEdit() {
    const trip = current();
    if (!state.editingTitle) {
      return;
    }
    const nextTitle = state.titleDraft.trim();
    set({ editingTitle: false, titleDraft: "" });
    if (!trip || nextTitle === "" || nextTitle === trip.title) {
      return;
    }
    await api.apply({
      tripId: trip.id,
      revision: trip.revision,
      actions: [{ op: "trip.edit", fields: { title: nextTitle } }],
    });
    await refresh();
    markSaved();
  }

  function openHistoryPanel() {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    set({ ...closed, dialog: "history" });
    void syncHistoryGraph(trip);
  }

  function scheduleMapResize() {
    window.requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
  }

  // Opens the lightweight maybe panel and hydrates the history graph when missing.
  function openMaybePanel() {
    const trip = current();
    if (!trip) {
      return;
    }
    captureDialogFocus();
    set({
      ...closed,
      dialog: DIALOG_MAYBE,
      railTab: "remixes",
      mode: "plan",
      ...(window.innerWidth <= 800 ? { mobileTab: "plan" as const, mapOpen: false } : {}),
      sheetDetent: state.sheetDetent === "peek" ? "default" : state.sheetDetent,
    });
    if (state.historyGraph === null) {
      void syncHistoryGraph(trip);
    }
  }

  function openDetourPreview(candidate: {
    name: string;
    lat: number;
    lon: number;
    nights: number;
  }) {
    const trip = current();
    if (!trip) {
      return;
    }
    openMaybePanel();
    chooseDetourCandidate({ ...candidate });
  }

  function runDetourCommand(candidate: { name: string; lat: number; lon: number; nights: number }) {
    if (current()) {
      openDetourPreview(candidate);
      return;
    }
    set({ busy: true, error: "" });
    void perform(Message.Example(), undefined)
      .then(() => openDetourPreview(candidate))
      .catch(fail)
      .finally(() => set({ busy: false }));
  }

  // Runs one registry command for both the palette and slash-command callers.
  function runCommand(id: string) {
    const fromPalette = state.dialog === DIALOG_COMMANDS;
    if (fromPalette) {
      set({ dialog: "" });
    }
    executeCommand(id);
    if (fromPalette && state.dialog === "") {
      restoreDialogFocus();
    }
  }

  function executeCommand(id: string) {
    const lensPreset = parseLensCommandId(id);
    if (lensPreset !== null) {
      const trip = current();
      if (!trip) {
        return;
      }
      set({
        activeLens: defaultLensConfig(lensPreset, trip.currency),
        lensPickerOpen: false,
        lensTweakOpen: lensPreset === "search" || lensPreset === "split",
        railTab: "days",
        mode: "plan",
      });
      return;
    }
    switch (id) {
      case "add-day":
        appendCommandDay("day");
        return;
      case "add-bucket":
        appendCommandDay("bucket");
        return;
      case "add-compare":
        addCompareGroup();
        return;
      case "add-flight":
        openNewEntryDraft(FLIGHT_ENTRY_KIND, FLIGHT_ENTRY_MODE);
        return;
      case "add-stay":
        openNewEntryDraft(STAY_ENTRY_KIND);
        return;
      case "add-note":
        openNewEntryDraft(NOTE_ENTRY_KIND);
        return;
      case "paste-import":
        openPasteImportDialog();
        return;
      case "focus-show-all":
        receive(Message.Scope({ id: "" }));
        return;
      case "mode-plan":
        receive(Message.SetMode({ mode: "plan" }));
        return;
      case "mode-travel":
        receive(Message.SetMode({ mode: "travel" }));
        return;
      case "open-history":
      case "save-checkpoint":
        openHistoryPanel();
        return;
      case "open-maybe":
        openMaybePanel();
        return;
      case "try-berlin":
        runDetourCommand(BERLIN_DETOUR);
        return;
      case "try-amsterdam":
        runDetourCommand(AMSTERDAM_DETOUR);
        return;
      case "open-settings":
        receive(Message.Settings());
        return;
      case "open-field-guide":
        openFieldGuideDialog("countries");
        return;
      case "open-readiness":
        openReadinessDialog("radar");
        return;
      case "open-budget":
        openBudgetDialog("budget");
        return;
      case "open-share":
        openShareDialog();
        return;
      case "open-passport":
        openShareDialog("passport");
        return;
      case "optimize-route": {
        const trip = current();
        if (!trip) {
          return;
        }
        const preferredIds = [state.scopeId, state.scrollDayId].filter((id) => id !== "");
        const preferredDay = preferredIds.find((id) => canOptimizeDay(trip, id));
        const firstOptimal = trip.days.find(
          (day) => day.kind !== "bucket" && optimizeDayRoute(trip, day.id) !== null,
        )?.id;
        const firstEligible = trip.days.find(
          (day) => day.kind !== "bucket" && canOptimizeDay(trip, day.id),
        )?.id;
        const targetDayId = preferredDay ?? firstOptimal ?? firstEligible;
        if (!targetDayId) {
          notify("No day has two flexible mapped stops to reorder");
          return;
        }
        void handleOptimizeDayRoute(targetDayId);
        return;
      }
      case "open-agent":
        receive(Message.Agent());
        return;
      case "export-ics":
        receive(Message.ExportIcs());
        return;
      case "export-gpx":
        receive(Message.ExportGpx());
        return;
      case "print-dossier":
        receive(Message.PrintDossier());
        return;
      case "export-json":
        receive(Message.Export());
        return;
      case "toggle-theme":
        receive(Message.Theme());
        return;
      case "toggle-map-mode":
        receive(Message.MapMode());
        return;
      case "toggle-flights":
        receive(Message.Flights());
        return;
      default:
        return;
    }
  }

  function toggleCommandPalette() {
    if (state.dialog === DIALOG_COMMANDS) {
      set({ dialog: "" });
      restoreDialogFocus();
      return;
    }
    if (state.busy) {
      return;
    }
    captureDialogFocus();
    set({
      ...closed,
      dialog: DIALOG_COMMANDS,
      detourCandidate: null,
      detourSlots: [],
      activeDetourIndex: 0,
      routeBranchPreview: null,
    });
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (event.altKey || event.isComposing) {
      return;
    }
    if (event.key === "Escape") {
      if (state.whisperOpen) {
        event.preventDefault();
        closeWhisperAndClearPeers();
        return;
      }
      if (state.followingClientId !== "") {
        event.preventDefault();
        set({ followingClientId: "" });
        return;
      }
      if (state.pingDraft !== null) {
        event.preventDefault();
        set({ pingDraft: null });
        return;
      }
      if (state.pingMode) {
        event.preventDefault();
        set({ pingMode: false });
        return;
      }
      if (state.activePingId !== "") {
        event.preventDefault();
        set({ activePingId: "", pingCommentDraft: "" });
        return;
      }
      if (state.mastMenuOpen) {
        event.preventDefault();
        set({ mastMenuOpen: false });
        return;
      }
      if (state.dayJumpOpen) {
        event.preventDefault();
        set({ dayJumpOpen: false, dayJumpQuery: "", dayJumpActiveIndex: 0 });
        return;
      }
      if (state.fieldCardFullscreen) {
        event.preventDefault();
        set({ fieldCardFullscreen: false });
        return;
      }
      if (state.ticketModal !== null) {
        event.preventDefault();
        closeTicketModal();
        return;
      }
      if (state.formulaTarget !== null) {
        event.preventDefault();
        set({ formulaTarget: null });
        return;
      }
      if (state.lensPickerOpen) {
        event.preventDefault();
        set({ lensPickerOpen: false });
        return;
      }
      if (
        state.detourSlots.length > 0 ||
        state.routeBranchPreview !== null ||
        state.previewProposalId !== ""
      ) {
        event.preventDefault();
        clearPreviewState();
        return;
      }
      if (
        state.dialog === "field-guide" ||
        state.dialog === "readiness" ||
        state.dialog === "budget"
      ) {
        event.preventDefault();
        set(closed);
        restoreDialogFocus();
        return;
      }
    }
    if (event.key === "/" && !event.metaKey && !event.ctrlKey) {
      const target = event.target;
      const inEditable =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT");
      if (!inEditable && state.dialog === "" && state.id !== EMPTY_TRIP_ID) {
        event.preventDefault();
        openWhisper();
        return;
      }
    }
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== COMMAND_PALETTE_KEY) {
      return;
    }
    event.preventDefault();
    toggleCommandPalette();
  }

  async function submitMobileCaptureAdd(actions: readonly Action[]) {
    const trip = current();
    if (!trip || actions.length === 0) {
      return;
    }
    const notice = bookedOptionSwapNotice(trip, actions) || "Added to trip";
    await api.apply({
      tripId: trip.id,
      revision: trip.revision,
      actions: [...actions],
    });
    set({ mobileCaptureMode: null });
    await refresh();
    markSaved();
    notify(notice);
  }

  async function submitMobileCapturePaste(text: string, targetDayId: string) {
    const trip = current();
    if (!trip) {
      return;
    }
    const parsed = parsePastedItinerary(text, trip, {
      ...(targetDayId !== "" ? { targetDayId } : {}),
      mode: "auto",
    });
    if (parsed.actions.length === 0) {
      throw new Error(
        parsed.warnings[0] ?? "Paste at least one itinerary item, booking, or map link.",
      );
    }
    await api.proposeSuggestion(trip.id, trip.revision, {
      authorLabel: QUICK_IMPORT_AUTHOR,
      title: parsed.title,
      rationale: parsed.rationale,
      ...(parsed.targetDayId !== undefined ? { targetDayId: parsed.targetDayId } : {}),
      actions: parsed.actions,
    });
    set({ mobileCaptureMode: null });
    await refresh();
    await syncHistoryGraph();
    markSaved();
    notify(`Created suggestion card: “${parsed.title}”`);
  }

  function scrollOutlineToDay(dayId: string) {
    if (dayId === "") {
      return;
    }
    const attempt = (triesLeft: number) => {
      const target = container.querySelector<HTMLElement>(`[data-day-id="${CSS.escape(dayId)}"]`);
      if (target !== null) {
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
      }
      if (triesLeft > 0) {
        window.requestAnimationFrame(() => attempt(triesLeft - 1));
      }
    };
    window.requestAnimationFrame(() => attempt(6));
  }

  function receive(event: Event) {
    const trip = current();
    if (event._tag === "Select") {
      set({
        dismiss: state.dismiss + 1,
        saved: "",
        focus: null,
        selectedId: event.id,
        flights: state.flights || trip?.entries.find((e) => e.id === event.id)?.mode === "flight",
      });
      return;
    }
    if (state.busy) {
      return;
    }
    // Block mutating actions cleanly when viewing a read-only snapshot or shared trip.
    if (state.readOnlySource !== "") {
      switch (event._tag) {
        case "Commit":
        case "Save":
        case "ConfirmDropPing":
        case "SubmitPingComment":
        case "DeletePing":
        case "ElevatePingToIdea":
        case "SaveSettings":
        case "Remove":
        case "ConfirmRemove":
        case "Undo":
        case "UndoLastAgent":
        case "Apply":
        case "AcceptProposal":
        case "TryProposalOnBranch":
        case "DismissProposal":
        case "OptimizeRoute":
        case "LocateUnlocatedPlaces":
        case "QuickSave":
        case "Add":
        case "StartTitleEdit":
        case "CommitTitleEdit":
        case "MobileCaptureAdd":
        case "MobileCapturePaste":
        case "BudgetSubmitQuickExpense":
        case "BudgetUpdateActualCost":
        case "BudgetAddTraveler":
        case "BudgetRemoveTraveler":
        case "VoteOption":
        case "EnableSync":
        case "RotateSyncLink":
        case "StopSharingForEveryone":
        case "ReadinessAddItem":
        case "ReadinessToggleItem":
        case "ReadinessDeleteItem":
        case "ReadinessGeneratePrep":
        case "ReadinessGeneratePacking":
          notify("Read-only view — save a copy to edit");
          return;
        default:
          break;
      }
    }
    switch (event._tag) {
      case "Clear":
        if (state.focus) {
          set({ focus: null });
        }
        return;
      case "Focus":
        set({
          focus: event,
          selectedId: "",
          mapOpen: window.innerWidth <= 800 ? true : state.mapOpen,
          mobileTab: window.innerWidth <= 800 ? "map" : state.mobileTab,
        });
        if (window.innerWidth <= 800) {
          scheduleMapResize();
        }
        return;
      case "SetMode":
        closeMapPopups();
        set({
          mode: event.mode,
          railTab: event.mode === "travel" ? "today" : "days",
          sheetDetent: state.sheetDetent === "peek" ? "default" : state.sheetDetent,
          ...(state.dialog === DIALOG_MAYBE ? { dialog: "" } : {}),
          mobileTab:
            window.innerWidth <= 800
              ? event.mode === "travel"
                ? "today"
                : "plan"
              : state.mobileTab,
          focus: null,
          scrollDayId:
            event.mode === "plan"
              ? state.scrollDayId
              : window.innerWidth > 800 && state.scopeId === "" && trip !== undefined
                ? defaultDayId(trip)
                : "",
          hoveredEntryId: "",
          mapOpen: event.mode === "travel" ? false : state.mapOpen,
          dismiss: state.dismiss + 1,
        });
        return;
      case "SetRailTab": {
        closeMapPopups();
        const nextDetent = state.sheetDetent === "peek" ? "default" : state.sheetDetent;
        if (event.tab === "remixes") {
          openMaybePanel();
          return;
        }
        const nextMode: Mode = event.tab === "today" ? "travel" : "plan";
        set({
          railTab: event.tab,
          mode: nextMode,
          sheetDetent: nextDetent,
          mastMenuOpen: false,
          ...(state.dialog === DIALOG_MAYBE
            ? {
                dialog: "",
                detourCandidate: null,
                detourSlots: [],
                activeDetourIndex: 0,
                routeBranchPreview: null,
              }
            : {}),
          mobileTab: event.tab === "today" ? "today" : "plan",
          scrollDayId:
            event.tab === "today" &&
            window.innerWidth > 800 &&
            state.scopeId === "" &&
            trip !== undefined
              ? defaultDayId(trip)
              : state.scrollDayId,
          hoveredEntryId: "",
          dismiss: state.dismiss + 1,
        });
        return;
      }
      case "SetSheetDetent":
        set({ sheetDetent: event.detent });
        return;
      case "IdeaDraft":
        set({ ideaDraft: event.value });
        return;
      case "AddQuickIdea": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const raw = state.ideaDraft.trim();
        if (raw === "") {
          return;
        }
        const inlineCost = parseInlineCost(raw);
        let title = raw;
        let costMinor: number | undefined;
        let costCurrency: string | undefined;
        if (inlineCost !== null) {
          costMinor = inlineCost.costMinor;
          costCurrency = inlineCost.costCurrency;
          const stripped = stripInlineCost(raw, inlineCost);
          if (stripped !== "") {
            title = stripped;
          }
        }
        const entry: Entry = {
          id: `idea-${crypto.randomUUID().slice(0, 8)}`,
          kind: "visit",
          title,
          isIdea: true,
          ...(costMinor !== undefined ? { costMinor, costCurrency } : {}),
        };
        set({ ideaDraft: "", busy: true, error: "" });
        void (async () => {
          try {
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions: [{ op: "entry.add", entry }],
            });
            await refresh();
            markSaved();
            notify("Added idea");
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "ScheduleIdeaToDay": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const entry = trip.entries.find((item) => item.id === event.entryId);
        const day = trip.days.find((item) => item.id === event.dayId);
        if (!entry || !day) {
          return;
        }
        set({ busy: true, error: "" });
        void (async () => {
          try {
            const actions: Action[] = [
              { op: "entry.move", id: entry.id, dayId: day.id, parentId: undefined },
            ];
            if (day.kind !== "bucket" && entry.isIdea === true) {
              actions.push({ op: "entry.edit", id: entry.id, fields: { isIdea: undefined } });
            }
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions,
            });
            await refresh();
            markSaved();
            notify(`Scheduled to ${day.title || "day"}`);
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "TogglePingMode": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const enabling = !state.pingMode;
        const onMobile = window.innerWidth <= 800;
        set({
          pingMode: enabling,
          pingDraft: null,
          ...(state.pingMode ? {} : { activePingId: "", pingCommentDraft: "" }),
          ...(enabling && onMobile ? { mobileTab: "map" as const, mapOpen: true } : {}),
        });
        if (enabling && onMobile) {
          scheduleMapResize();
        }
        return;
      }
      case "StartDropPing": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        set({
          pingMode: false,
          activePingId: "",
          pingCommentDraft: "",
          pingDraft: { lat: event.lat, lon: event.lon, title: "", desc: "" },
        });
        requestAnimationFrame(() => {
          positionAnchoredPingPopover();
          container.querySelector<HTMLInputElement>(".wb-ping-popover__input")?.focus({
            preventScroll: true,
          });
        });
        return;
      }
      case "StartDropPingAtCenter": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const mapEl = document.querySelector<HTMLElement>(".street-map, .journey-map");
        const dsLat = mapEl ? Number.parseFloat(mapEl.dataset.centerLat ?? "") : Number.NaN;
        const dsLon = mapEl ? Number.parseFloat(mapEl.dataset.centerLon ?? "") : Number.NaN;
        let lat = dsLat;
        let lon = dsLon;
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          const located = trip.places.filter(
            (place) => typeof place.lat === "number" && typeof place.lon === "number",
          );
          if (located.length > 0) {
            lat = located.reduce((sum, place) => sum + (place.lat ?? 0), 0) / located.length;
            lon = located.reduce((sum, place) => sum + (place.lon ?? 0), 0) / located.length;
          } else {
            lat = 48.8566;
            lon = 2.3522;
          }
        }
        const onMobile = window.innerWidth <= 800;
        set({
          pingMode: false,
          activePingId: "",
          pingCommentDraft: "",
          pingDraft: { lat, lon, title: "", desc: "" },
          ...(onMobile ? { mobileTab: "map" as const, mapOpen: true } : {}),
        });
        if (onMobile) {
          scheduleMapResize();
        }
        requestAnimationFrame(() => {
          positionAnchoredPingPopover();
          container.querySelector<HTMLInputElement>(".wb-ping-popover__input")?.focus({
            preventScroll: true,
          });
        });
        return;
      }
      case "PingDraftTitle": {
        if (state.pingDraft === null) {
          return;
        }
        set({ pingDraft: { ...state.pingDraft, title: event.value } });
        return;
      }
      case "PingDraftDesc": {
        if (state.pingDraft === null) {
          return;
        }
        set({ pingDraft: { ...state.pingDraft, desc: event.value } });
        return;
      }
      case "CancelDropPing": {
        set({ pingDraft: null });
        return;
      }
      case "ConfirmDropPing": {
        if (!trip || state.readOnlyTrip !== null || state.pingDraft === null) {
          return;
        }
        const title = state.pingDraft.title.trim();
        if (title === "") {
          return;
        }
        const desc = state.pingDraft.desc.trim();
        const author = state.identityPersonName.trim() || undefined;
        const pingId = `ping-${crypto.randomUUID().slice(0, 8)}`;
        const ping = {
          id: pingId,
          title,
          ...(desc === "" ? {} : { desc }),
          lat: state.pingDraft.lat,
          lon: state.pingDraft.lon,
          ...(author === undefined ? {} : { author }),
          createdAt: new Date().toISOString(),
          comments: [],
        };
        set({ pingDraft: null, pingMode: false, busy: true, error: "" });
        void (async () => {
          try {
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions: [{ op: "ping.add", ping }],
            });
            await refresh();
            set({ activePingId: pingId, pingCommentDraft: "", railTab: "pings" });
            markSaved();
            notify(`Dropped ping “${title}”`);
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "SelectPing": {
        const onMobile = window.innerWidth <= 800;
        set({
          activePingId: event.id,
          pingCommentDraft: "",
          pingDraft: null,
          pingMode: false,
          ...(onMobile ? { mobileTab: "map" as const, mapOpen: true } : {}),
        });
        if (onMobile) {
          scheduleMapResize();
        }
        return;
      }
      case "ClosePing": {
        set({ activePingId: "", pingCommentDraft: "" });
        return;
      }
      case "PingCommentDraft": {
        set({ pingCommentDraft: event.value });
        return;
      }
      case "SubmitPingComment": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const text = state.pingCommentDraft.trim();
        if (text === "") {
          return;
        }
        const author = state.identityPersonName.trim() || "You";
        const comment = {
          id: `cmt-${crypto.randomUUID().slice(0, 8)}`,
          author,
          text,
          createdAt: new Date().toISOString(),
        };
        set({ pingCommentDraft: "", busy: true, error: "" });
        void (async () => {
          try {
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions: [{ op: "ping.comment", id: event.id, comment }],
            });
            await refresh();
            markSaved();
            notify("Posted comment");
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "DeletePing": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const existing = trip.pings?.find((item) => item.id === event.id);
        if (!existing) {
          return;
        }
        set({ busy: true, error: "" });
        void (async () => {
          try {
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions: [{ op: "ping.delete", id: existing.id }],
            });
            await refresh();
            set({ activePingId: "", pingCommentDraft: "" });
            markSaved();
            notify(`Deleted ping “${existing.title}”`);
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "ElevatePingToIdea": {
        if (!trip || state.readOnlyTrip !== null) {
          return;
        }
        const ping = trip.pings?.find((item) => item.id === event.id);
        if (!ping || ping.elevatedEntryId !== undefined) {
          return;
        }
        const placeId = `plc-${crypto.randomUUID().slice(0, 8)}`;
        const entryId = `idea-${crypto.randomUUID().slice(0, 8)}`;
        const place = {
          id: placeId,
          name: ping.title,
          lat: ping.lat,
          lon: ping.lon,
        };
        const entry: Entry = {
          id: entryId,
          kind: "visit",
          title: ping.title,
          ...(ping.desc === undefined ? {} : { note: ping.desc }),
          placeId,
          isIdea: true,
        };
        set({ busy: true, error: "" });
        void (async () => {
          try {
            await api.apply({
              tripId: trip.id,
              revision: trip.revision,
              actions: [
                { op: "place.add", place },
                { op: "entry.add", entry },
                { op: "ping.edit", id: ping.id, patch: { elevatedEntryId: entryId } },
              ],
            });
            await refresh();
            markSaved();
            notify(`Elevated “${ping.title}” to Idea`);
          } catch (err) {
            fail(err);
          } finally {
            set({ busy: false });
          }
        })();
        return;
      }
      case "ViewElevatedIdea": {
        set({
          railTab: "ideas",
          mode: "plan",
          ...(window.innerWidth <= 800 ? { mobileTab: "plan" as const, mapOpen: false } : {}),
          activePingId: "",
          pingCommentDraft: "",
          selectedId: event.entryId,
        });
        return;
      }
      case "CursorMove": {
        lastPointerLatLon = { lat: event.lat, lon: event.lon };
        if (trip) {
          if (
            state.whisperOpen &&
            !state.whisperLocked &&
            !state.whisperFading &&
            state.whisperDraft.trim() !== ""
          ) {
            whisperThrottle.push({
              lat: event.lat,
              lon: event.lon,
              text: state.whisperDraft.trim().slice(0, 180),
            });
          } else {
            syncManager.sendPresence(trip.id, {
              kind: "cursor",
              lat: event.lat,
              lon: event.lon,
            });
          }
        }
        return;
      }
      case "UserPan": {
        if (state.followingClientId !== "") {
          set({ followingClientId: "" });
        }
        return;
      }
      case "ToggleFollowPeer": {
        set({
          followingClientId: state.followingClientId === event.clientId ? "" : event.clientId,
        });
        return;
      }
      case "StopFollowing": {
        set({ followingClientId: "" });
        return;
      }
      case "ToggleWhisper": {
        ignoreNextWhisperBlur = false;
        if (event.open) {
          openWhisper();
        } else {
          closeWhisperAndClearPeers();
        }
        return;
      }
      case "WhisperDraft": {
        const text = event.value.trim().slice(0, 180);
        set({ whisperDraft: event.value, whisperLocked: false, whisperFading: false });
        const coords = getWhisperCoords();
        whisperThrottle.push({ lat: coords.lat, lon: coords.lon, text });
        cursorChatFade.scheduleIdle(
          text !== "" ? CURSOR_CHAT_TYPED_IDLE_MS : CURSOR_CHAT_EMPTY_IDLE_MS,
        );
        requestAnimationFrame(() => {
          positionCursorChat();
        });
        return;
      }
      case "WhisperBlur": {
        if (
          !state.whisperOpen ||
          state.whisperLocked ||
          pendingWhisperFocus ||
          ignoreNextWhisperBlur
        ) {
          return;
        }
        closeWhisperAndClearPeers();
        return;
      }
      case "SubmitWhisper": {
        const text = state.whisperDraft.trim().slice(0, 180);
        if (text === "") {
          closeWhisperAndClearPeers();
          return;
        }
        const coords = getWhisperCoords();
        whisperThrottle.flushImmediate({ lat: coords.lat, lon: coords.lon, text });
        set({ whisperLocked: true, whisperFading: false });
        container.querySelector<HTMLInputElement>(".wb-cursor-chat__input")?.blur();
        cursorChatFade.scheduleIdle(CURSOR_CHAT_SUBMIT_IDLE_MS);
        return;
      }
      case "MobileTab": {
        closeMapPopups();
        initializedMobileTabTripId = state.id;
        const nextMode: Mode =
          event.tab === "today" ? "travel" : event.tab === "plan" ? "plan" : state.mode;
        set({
          mobileTab: event.tab,
          mode: nextMode,
          ...(event.tab === "today"
            ? { railTab: "today" as const }
            : event.tab === "plan" && state.railTab === "today"
              ? { railTab: "days" as const }
              : {}),
          mastMenuOpen: false,
          mobileOverflowOpen: false,
          mobileCaptureMode: null,
          mapOpen: event.tab === "map",
          focus: event.tab === "map" ? state.focus : null,
          hoveredEntryId: "",
          dismiss: state.dismiss + 1,
        });
        if (event.tab === "map") {
          scheduleMapResize();
        }
        return;
      }
      case "ToggleMastMenu":
        set({
          mastMenuOpen: event.open,
          ...(event.open ? { dayJumpOpen: false, dayJumpQuery: "", dayJumpActiveIndex: 0 } : {}),
        });
        return;
      case "ToggleDayJump": {
        if (!event.open) {
          set({ dayJumpOpen: false, dayJumpQuery: "", dayJumpActiveIndex: 0 });
          return;
        }
        const items = trip ? buildDayArcItems(trip) : [];
        const activeId = state.scopeId !== "" ? state.scopeId : state.scrollDayId;
        const activeIdx =
          activeId !== ""
            ? Math.max(
                0,
                items.findIndex((item) => item.dayId === activeId),
              )
            : 0;
        set({
          dayJumpOpen: true,
          dayJumpQuery: "",
          dayJumpActiveIndex: activeIdx,
          mastMenuOpen: false,
          lensPickerOpen: false,
          formulaTarget: null,
        });
        dayArcController?.focusJumpInput();
        return;
      }
      case "DayJumpQuery":
        set({ dayJumpQuery: event.value, dayJumpActiveIndex: 0 });
        return;
      case "DayJumpKey": {
        if (event.key === "Escape") {
          set({ dayJumpOpen: false, dayJumpQuery: "", dayJumpActiveIndex: 0 });
          return;
        }
        if (!trip) {
          return;
        }
        const filtered = filterDayArcItems(buildDayArcItems(trip), state.dayJumpQuery);
        if (event.key === "Enter") {
          if (filtered.length === 0) {
            return;
          }
          const picked = filtered[clampDayJumpIndex(state.dayJumpActiveIndex, filtered.length)];
          if (!picked) {
            return;
          }
          set({
            scopeId: picked.dayId,
            scrollDayId: "",
            dayJumpOpen: false,
            dayJumpQuery: "",
            dayJumpActiveIndex: 0,
            ...(state.railTab === "remixes"
              ? {
                  railTab: "days" as const,
                  dialog: "",
                  detourCandidate: null,
                  detourSlots: [],
                  activeDetourIndex: 0,
                  routeBranchPreview: null,
                }
              : {}),
          });
          scrollOutlineToDay(picked.dayId);
          window.requestAnimationFrame(() => dayArcController?.centerActive(true));
          return;
        }
        const nextIdx = resolveDayJumpKeyIndex(
          state.dayJumpActiveIndex,
          event.key,
          filtered.length,
        );
        if (nextIdx !== null) {
          set({ dayJumpActiveIndex: nextIdx });
          window.requestAnimationFrame(() => dayArcController?.scrollJumpActiveIntoView());
        }
        return;
      }
      case "SelectDayJump":
        set({
          scopeId: event.dayId,
          scrollDayId: "",
          dayJumpOpen: false,
          dayJumpQuery: "",
          dayJumpActiveIndex: 0,
          ...(state.railTab === "remixes" && event.dayId !== ""
            ? {
                railTab: "days" as const,
                dialog: "",
                detourCandidate: null,
                detourSlots: [],
                activeDetourIndex: 0,
                routeBranchPreview: null,
              }
            : {}),
        });
        if (event.dayId !== "") {
          scrollOutlineToDay(event.dayId);
        }
        window.requestAnimationFrame(() => dayArcController?.centerActive(true));
        return;
      case "MastMenuAction": {
        const fromReadiness = state.dialog === "readiness";
        set(fromReadiness ? { ...closed, mastMenuOpen: false } : { mastMenuOpen: false });
        if (fromReadiness) {
          restoreDialogFocus();
        }
        switch (event.action) {
          case "maybe":
            openMaybePanel();
            return;
          case "import":
            openPasteImportDialog();
            return;
          case "budget":
            openBudgetDialog("budget");
            return;
          case "gaps":
            set({
              gapFilter: fromReadiness || state.gapFilter !== "gaps" ? "gaps" : "all",
              ...(window.innerWidth <= 800
                ? { mobileTab: "plan" as const, mode: "plan" as const, mapOpen: false }
                : {}),
            });
            return;
          case "unbooked":
            set({
              gapFilter: fromReadiness || state.gapFilter !== "unbooked" ? "unbooked" : "all",
              ...(window.innerWidth <= 800
                ? { mobileTab: "plan" as const, mode: "plan" as const, mapOpen: false }
                : {}),
            });
            return;
          case "settings":
            openSettingsDialog();
            return;
        }
      }
      case "MobileToggleOverflow":
        set({ mobileOverflowOpen: event.open, ...(event.open ? { mastMenuOpen: false } : {}) });
        return;
      case "MobileOverflowAction": {
        set({ mobileOverflowOpen: false });
        switch (event.action) {
          case "budget":
            openBudgetDialog("budget");
            return;
          case "maybe":
            openMaybePanel();
            return;
          case "import":
            openPasteImportDialog();
            return;
          case "share":
            if (trip) {
              openShareDialog();
            }
            return;
          case "gaps":
            set({
              gapFilter: state.gapFilter === "gaps" ? "all" : "gaps",
              mobileTab: "plan",
              mode: "plan",
              mapOpen: false,
            });
            return;
          case "unbooked":
            set({
              gapFilter: state.gapFilter === "unbooked" ? "all" : "unbooked",
              mobileTab: "plan",
              mode: "plan",
              mapOpen: false,
            });
            return;
          case "offline":
            if (trip) {
              openSettingsDialog();
              if (!state.offlineMapBusy) {
                void refreshOfflineMapStatus(trip.id);
              }
              focusOfflineMapSettingsSection();
            }
            return;
          case "export":
            if (trip) {
              openSettingsDialog();
              focusExportSettingsSection();
            }
            return;
          case "readiness":
            openReadinessDialog("radar");
            return;
          case "field-guide":
            openFieldGuideDialog("countries");
            return;
          case "history":
            openHistoryPanel();
            return;
          case "theme":
            set({ dark: !state.dark });
            return;
          case "settings":
            if (trip) {
              openSettingsDialog();
            }
            return;
        }
      }
      case "MobileOpenCapture":
        set({ mobileCaptureMode: event.mode, mobileOverflowOpen: false });
        return;
      case "MobileCloseCapture":
        set({ mobileCaptureMode: null });
        return;
      case "MobileCaptureAdd":
        runAction(() => submitMobileCaptureAdd(event.actions));
        return;
      case "MobileCapturePaste":
        runAction(() => submitMobileCapturePaste(event.text, event.targetDayId));
        return;
      case "MobileSelectMapCard":
        if (event.kind === "cluster") {
          set({
            mobileMapCardId: event.cardId,
            ...(event.dayId !== "" ? { scopeId: event.dayId, scrollDayId: "" } : {}),
            focus: null,
          });
          return;
        }
        set({
          mobileMapCardId: event.cardId,
          ...(event.entryId !== ""
            ? {
                selectedId: event.entryId,
                focus: null,
                flights:
                  state.flights ||
                  trip?.entries.find((e) => e.id === event.entryId)?.mode === "flight",
              }
            : {}),
        });
        return;
      case "MobileOpenMapCard":
        if (event.kind === "cluster") {
          closeMapPopups();
          set({
            mobileMapCardId: event.cardId,
            mobileTab: "plan",
            mode: "plan",
            mapOpen: false,
            scopeId: "",
            scrollDayId: "",
          });
          scrollOutlineToDay(event.dayId);
          return;
        }
        if (trip && event.entryId !== "") {
          const entry = trip.entries.find((item) => item.id === event.entryId);
          if (entry !== undefined) {
            captureDialogFocus();
            set({
              ...closed,
              selectedId: entry.id,
              dialog: "editor",
              entry,
              draftTrip: trip,
            });
          }
        }
        return;
      case "MobileInspectProposalOnMap": {
        const proposal = trip?.proposals?.find((item) => item.id === event.proposalId);
        const targetDayValid =
          proposal?.targetDayId !== undefined &&
          Boolean(trip?.days.some((day) => day.id === proposal.targetDayId));
        closeMapPopups();
        set({
          mobileTab: "map",
          mapOpen: true,
          mobileOverflowOpen: false,
          scopeId:
            targetDayValid && proposal?.targetDayId !== undefined ? proposal.targetDayId : "",
          scrollDayId: "",
          selectedId: "",
          focus: null,
        });
        scheduleMapResize();
        return;
      }
      case "MobileOpenSyncFromAgent": {
        if (!trip) {
          return;
        }
        const savedRelay = syncManager.getConfig(trip.id)?.relayUrl ?? "";
        const fallbackRelay =
          savedRelay !== ""
            ? savedRelay
            : state.syncRelayUrl !== ""
              ? state.syncRelayUrl
              : defaultRelayUrlFromLocation(window.location);
        if (normalizeRelayUrl(fallbackRelay) !== "") {
          set({ syncRelayUrl: fallbackRelay });
          runAction(() => enableSyncForCurrentTrip());
          return;
        }
        openShareDialog();
        return;
      }
      case "SetGapFilter":
        set({ gapFilter: event.filter });
        return;
      case "Scope":
        set({
          scopeId: event.id,
          scrollDayId: "",
          dayJumpOpen: false,
          dayJumpQuery: "",
          dayJumpActiveIndex: 0,
          ...(state.railTab === "remixes" && event.id !== ""
            ? {
                railTab: "days" as const,
                dialog: "",
                detourCandidate: null,
                detourSlots: [],
                activeDetourIndex: 0,
                routeBranchPreview: null,
              }
            : {}),
        });
        window.requestAnimationFrame(() => dayArcController?.centerActive(true));
        return;
      case "ActiveScrollDay":
        if (state.scopeId !== "" || state.mode !== "plan" || window.innerWidth <= 800) {
          return;
        }
        if (state.scrollDayId !== event.dayId) {
          set({ scrollDayId: event.dayId });
          window.requestAnimationFrame(() => dayArcController?.centerActive(false));
        }
        return;
      case "HoverEntry":
        if (state.hoveredEntryId !== event.entryId) {
          set({ hoveredEntryId: event.entryId });
        }
        return;
      case "OpenOfflineMapSettings":
        if (trip) {
          openSettingsDialog();
          if (!state.offlineMapBusy) {
            void refreshOfflineMapStatus(trip.id);
          }
          focusOfflineMapSettingsSection();
        }
        return;
      case "DownloadOfflineMap":
        void downloadOfflineMapForCurrentTrip();
        return;
      case "CancelOfflineMap":
        cancelOfflineDownload();
        return;
      case "RemoveOfflineMap":
        void removeOfflineMapForCurrentTrip();
        return;
      case "MapMode":
        localStorage.setItem("waybook-map", state.street ? "atlas" : "street");
        set({
          street: !state.street,
          focus: null,
          error: "",
          dismiss: state.dismiss + 1,
        });
        return;
      case "SwitchPane": {
        if (!state.mapOpen) {
          set({ mapOpen: true, mobileTab: window.innerWidth <= 800 ? "map" : state.mobileTab });
          if (window.innerWidth <= 800) {
            scheduleMapResize();
          }
          return;
        }
        closeMapPopups();
        set({
          mapOpen: false,
          mobileTab: window.innerWidth <= 800 ? "plan" : state.mobileTab,
          selectedId: "",
          focus: null,
          dismiss: state.dismiss + 1,
        });
        return;
      }
      case "Offline":
        set({
          street: false,
          dismiss: state.dismiss + 1,
          focus: null,
          error: "Street tiles unavailable. Using the local atlas.",
        });
        return;
      case "Theme":
        set({ dark: !state.dark });
        return;
      case "Flights":
        set({ flights: !state.flights });
        return;
      case "Library":
        open("");
        return;
      case "Maybe":
        openMaybePanel();
        return;
      case "UndoLastAgent":
        runAction(() => undoLastAgentEdit());
        return;
      case "History":
        if (state.mastMenuOpen) {
          set({ mastMenuOpen: false });
        }
        openHistoryPanel();
        return;
      case "Commands":
        if (state.mastMenuOpen) {
          set({ mastMenuOpen: false });
        }
        toggleCommandPalette();
        return;
      case "CloseCommands":
        if (state.dialog === DIALOG_COMMANDS) {
          set({ dialog: "" });
          restoreDialogFocus();
        }
        return;
      case "RunCommand":
        runCommand(event.id);
        return;
      case "OpenPasteImport":
        openPasteImportDialog();
        return;
      case "OpenQuickImport":
        openPasteImportDialog({
          ...(event.dayId !== undefined ? { dayId: event.dayId } : {}),
          ...(event.mode !== undefined ? { mode: event.mode } : {}),
          ...(event.groupId !== undefined ? { groupId: event.groupId } : {}),
        });
        return;
      case "QuickImportMode":
        set({ quickImportMode: event.mode, error: "" });
        return;
      case "ClearQuickImportGroup":
        set({ quickImportGroupId: "", error: "" });
        return;
      case "PasteText":
        set({ pasteText: event.value, error: "" });
        return;
      case "PasteTargetDay":
        set({ pasteTargetDayId: event.dayId, error: "" });
        return;
      case "SubmitPasteImport":
        runAction(() => submitPasteImport());
        return;
      case "StartTitleEdit":
        if (trip && state.readOnlySource === "") {
          set({ editingTitle: true, titleDraft: trip.title });
          focusSelector(".wb-trip-title-input", true);
        }
        return;
      case "TitleDraft":
        set({ titleDraft: event.value });
        return;
      case "CancelTitleEdit":
        set({ editingTitle: false, titleDraft: "" });
        return;
      case "CommitTitleEdit":
        runAction(() => commitInlineTitleEdit());
        return;
      case "DetourCandidate":
        chooseDetourCandidate({
          name: event.name,
          lat: event.lat,
          lon: event.lon,
          nights: event.nights,
        });
        return;
      case "PreviewRouteBranch":
        previewRouteBranchInput({
          mode: event.mode,
          stops: event.stops,
          fromDayId: event.fromDayId,
          rejoinDayId: event.rejoinDayId,
        });
        return;
      case "ApplyRouteBranch":
        runAction(() =>
          applyRouteBranch({
            mode: event.mode,
            stops: event.stops,
            fromDayId: event.fromDayId,
            rejoinDayId: event.rejoinDayId,
          }),
        );
        return;
      case "DetourSlot":
        if (
          Number.isInteger(event.index) &&
          event.index >= 0 &&
          event.index < state.detourSlots.length
        ) {
          const nextSlot = state.detourSlots[event.index];
          set({
            activeDetourIndex: event.index,
            previewChecklist: nextSlot ? buildDetourChecklist(nextSlot) : [],
          });
        }
        return;
      case "ClearDetour":
        chooseDetourCandidate(null);
        return;
      case "Checkpoint":
        runAction(() => checkpointTrip(event.label));
        return;
      case "Fork":
        runAction(() => forkTripBranch(event.name, event.fromNodeId));
        return;
      case "Checkout":
        runAction(() => checkoutTripNode(event.nodeId));
        return;
      case "SwitchBranch":
        runAction(() => checkoutTripNode(event.nodeId));
        return;
      case "AcceptProposal":
        runAction(() => acceptProposalById(event.proposalId));
        return;
      case "PreviewProposal":
        startProposalPreview(event.proposalId);
        return;
      case "TryProposalOnBranch":
        runAction(() => tryProposalOnBranchById(event.proposalId));
        return;
      case "DismissProposal":
        runAction(() => dismissProposalById(event.proposalId));
        return;
      case "TogglePreviewItem":
        set({
          previewChecklist: state.previewChecklist.map((item) =>
            item.id === event.id ? { ...item, checked: event.checked } : item,
          ),
        });
        return;
      case "ApplyPreviewSelected":
        runAction(() => applyPreviewSelected());
        return;
      case "KeepPreviewAsCopy":
        runAction(() => keepPreviewAsMyCopy());
        return;
      case "ExitPreview":
        clearPreviewState();
        return;
      case "ToggleLensPicker":
        set({ lensPickerOpen: event.open, ...(event.open ? { formulaTarget: null } : {}) });
        return;
      case "OpenLens":
        if (trip) {
          set({
            activeLens: defaultLensConfig(event.preset, trip.currency),
            lensPickerOpen: false,
            lensTweakOpen: event.preset === "search" || event.preset === "split",
          });
        }
        return;
      case "UpdateLens":
        if (state.activeLens !== null) {
          const nextLens = {
            ...state.activeLens,
            ...(event.keyword !== undefined ? { keyword: event.keyword } : {}),
            ...(event.maxCostMinor !== undefined ? { maxCostMinor: event.maxCostMinor } : {}),
            ...(event.maxDistanceKm !== undefined ? { maxDistanceKm: event.maxDistanceKm } : {}),
            ...(event.splitRatio !== undefined ? { splitRatio: event.splitRatio } : {}),
          };
          set({ activeLens: nextLens });
          if (trip && nextLens.kept) {
            saveKeptLens(trip.id, nextLens);
          }
        }
        return;
      case "ToggleLensTweak":
        set({ lensTweakOpen: !state.lensTweakOpen });
        return;
      case "ToggleKeepLens":
        if (trip && state.activeLens !== null) {
          const nextKept = !state.activeLens.kept;
          const nextLens = { ...state.activeLens, kept: nextKept };
          set({ activeLens: nextLens });
          saveKeptLens(trip.id, nextKept ? nextLens : null);
          notify(nextKept ? "Lens pinned for this trip" : "Lens unpinned");
        }
        return;
      case "DismissLens":
        if (trip && state.activeLens?.kept) {
          saveKeptLens(trip.id, null);
        }
        set({ activeLens: null, lensTweakOpen: false, lensPickerOpen: false });
        return;
      case "OpenFormula":
        set({
          lensPickerOpen: false,
          formulaTarget: {
            scope: event.scope,
            ...(event.dayId !== undefined ? { dayId: event.dayId } : {}),
          },
          formulaDisplayCurrency:
            state.formulaDisplayCurrency !== ""
              ? state.formulaDisplayCurrency
              : (trip?.currency ?? ""),
        });
        return;
      case "CloseFormula":
        set({ formulaTarget: null });
        return;
      case "SetFormulaIncludeIdeas":
        set({ formulaIncludeIdeas: event.checked });
        return;
      case "SetFormulaSplitPercent":
        set({ formulaSplitPercent: event.percent });
        return;
      case "SetFormulaDisplayCurrency":
        set({ formulaDisplayCurrency: event.currency });
        return;
      case "OptimizeRoute":
        void handleOptimizeDayRoute(event.dayId);
        return;
      case "LocateUnlocatedPlaces":
        void handleLocateUnlocatedPlaces(event.dayId);
        return;
      case "OpenReadiness":
        if (state.mastMenuOpen) {
          set({ mastMenuOpen: false });
        }
        openReadinessDialog(event.tab ?? "radar");
        return;
      case "OpenBudget":
        openBudgetDialog(event.tab ?? "budget");
        return;
      case "BudgetTab":
        set({ budgetTab: event.tab, budgetStatus: "" });
        return;
      case "BudgetQuickExpenseChange":
        set({
          budgetQuickExpense: {
            title: event.title ?? state.budgetQuickExpense.title,
            amount: event.amount ?? state.budgetQuickExpense.amount,
            currency: event.currency ?? state.budgetQuickExpense.currency,
            paidBy: event.paidBy ?? state.budgetQuickExpense.paidBy,
            splitEqually: event.splitEqually ?? state.budgetQuickExpense.splitEqually,
          },
          budgetStatus: "",
        });
        return;
      case "BudgetSubmitQuickExpense": {
        if (!trip) {
          return;
        }
        const built = buildQuickExpenseAction(trip, state.budgetQuickExpense, state.scopeId);
        if (built.error !== undefined || built.action === undefined) {
          set({ budgetStatus: built.error ?? "Check expense fields." });
          return;
        }
        const action = built.action;
        runAction(async () => {
          await applyBudgetActions([action], "Added expense");
          set({
            budgetQuickExpense: {
              ...state.budgetQuickExpense,
              title: "",
              amount: "",
            },
          });
        });
        return;
      }
      case "BudgetUpdateActualCost": {
        if (!trip) {
          return;
        }
        const existing = trip.entries.find((e) => e.id === event.entryId);
        if (!existing) {
          return;
        }
        const entryCurrency = existing.costCurrency ?? trip.currency;
        const parsed = parseMoneyMinor(event.rawAmount, entryCurrency);
        if (parsed.error !== undefined) {
          set({ budgetStatus: parsed.error });
          return;
        }
        if (parsed.value === existing.actualCostMinor) {
          return;
        }
        runAction(() =>
          applyBudgetActions(
            [
              {
                op: "entry.edit",
                id: existing.id,
                fields: {
                  actualCostMinor: parsed.value ?? null,
                } as Partial<Omit<Entry, "id" | "dayId" | "parentId">>,
              },
            ],
            parsed.value === undefined ? "Cleared actual spend" : "Updated actual spend",
          ),
        );
        return;
      }
      case "BudgetNewTravelerName":
        set({ budgetNewTravelerName: event.value, budgetStatus: "" });
        return;
      case "BudgetAddTraveler": {
        if (!trip) {
          return;
        }
        const built = buildTravelerAddAction(trip, state.budgetNewTravelerName);
        if (built.error !== undefined || built.action === undefined) {
          set({ budgetStatus: built.error ?? "Enter a traveler name." });
          return;
        }
        const action = built.action;
        runAction(async () => {
          await applyBudgetActions([action], "Added traveler");
          set({ budgetNewTravelerName: "" });
        });
        return;
      }
      case "BudgetRemoveTraveler": {
        if (!trip) {
          return;
        }
        runAction(() =>
          applyBudgetActions(
            [buildTravelerRemoveAction(trip, event.travelerId)],
            "Removed traveler",
          ),
        );
        return;
      }
      case "VoteOption": {
        if (!trip) {
          return;
        }
        const existing = trip.entries.find((e) => e.id === event.entryId);
        if (!existing) {
          return;
        }
        let voterName = readVoterName();
        if (voterName === "") {
          const fallback = resolveDefaultVoterName(trip, "");
          const entered = window.prompt("Your name for option votes:", fallback);
          if (entered === null || entered.trim() === "") {
            return;
          }
          voterName = writeVoterName(entered);
        }
        const nextVotes = buildToggledVotes(existing.votes, voterName, event.vote);
        runAction(async () => {
          await api.apply({
            tripId: trip.id,
            revision: trip.revision,
            actions: [
              {
                op: "entry.edit",
                id: existing.id,
                fields: { votes: nextVotes },
              },
            ],
          });
          await refresh();
          markSaved();
        });
        return;
      }
      case "ShareTab":
        set({ shareTab: event.tab, snapshotError: "" });
        return;
      case "SnapshotStripNotes":
        set({
          snapshotStripNotes: event.checked,
          snapshotUrl: "",
          snapshotEncodedBytes: 0,
          snapshotTooLarge: false,
          snapshotError: "",
        });
        return;
      case "GenerateSnapshotLink": {
        if (!trip) {
          return;
        }
        runAction(async () => {
          const encoded = await encodeReadOnlySnapshot(trip, {
            stripNotes: state.snapshotStripNotes,
          });
          const fullUrl = `${window.location.origin}${window.location.pathname}${window.location.search}${encoded.hash}`;
          set({
            snapshotUrl: encoded.tooLargeForUrl ? "" : fullUrl,
            snapshotEncodedBytes: encoded.encodedBytes,
            snapshotTooLarge: encoded.tooLargeForUrl,
            snapshotError: "",
          });
        });
        return;
      }
      case "DownloadSnapshotJson": {
        if (!trip) {
          return;
        }
        downloadSnapshotJson(trip, state.snapshotStripNotes);
        notify("Downloaded read-only JSON snapshot");
        return;
      }
      case "PassportTheme":
        set({ passportTheme: event.theme });
        return;
      case "DownloadPassportSvg": {
        if (!trip) {
          return;
        }
        downloadPassportSvg(trip, state.passportTheme);
        notify("Downloaded Waybook Passport SVG");
        return;
      }
      case "DownloadPassportPng": {
        if (!trip) {
          return;
        }
        runAction(async () => {
          await downloadPassportPng(trip, state.passportTheme);
          notify("Downloaded Waybook Passport PNG");
        });
        return;
      }
      case "SaveReadOnlyCopy": {
        if (!trip) {
          return;
        }
        runAction(async () => {
          const imported = await api.importTrip(encode(trip));
          preserveShareHash = false;
          set({ readOnlySource: "", readOnlyTrip: null });
          await add(imported);
          notify(`Saved copy "${imported.title}" to Waybook`);
        });
        return;
      }
      case "ExitReadOnly": {
        preserveShareHash = false;
        set({
          ...closed,
          id: "",
          readOnlySource: "",
          readOnlyTrip: null,
          showJoinIdentityPrompt: false,
          scopeId: "",
          selectedId: "",
        });
        return;
      }
      case "IdentityPersonName": {
        currentIdentity = writeDeviceIdentity(
          window.localStorage,
          { personName: event.value, deviceName: currentIdentity.deviceName },
          VOTER_NAME_STORAGE_KEY,
        );
        set({ identityPersonName: event.value });
        return;
      }
      case "IdentityDeviceName": {
        currentIdentity = writeDeviceIdentity(
          window.localStorage,
          { personName: currentIdentity.personName, deviceName: event.value },
          VOTER_NAME_STORAGE_KEY,
        );
        set({ identityDeviceName: event.value });
        return;
      }
      case "JoinIdentityName":
        set({ joinIdentityNameDraft: event.value });
        return;
      case "JoinIdentityDevice":
        set({ joinIdentityDeviceDraft: event.value });
        return;
      case "JoinIdentityAddToSplit":
        set({ joinIdentityAddToSplit: event.checked });
        return;
      case "DismissJoinIdentity":
        set({ showJoinIdentityPrompt: false });
        return;
      case "SaveJoinIdentity": {
        const nextIdentity = writeDeviceIdentity(
          window.localStorage,
          {
            personName: state.joinIdentityNameDraft,
            deviceName: state.joinIdentityDeviceDraft,
          },
          VOTER_NAME_STORAGE_KEY,
        );
        if (nextIdentity.personName === "") {
          return;
        }
        currentIdentity = nextIdentity;
        const shouldAddTraveler =
          trip !== undefined &&
          state.readOnlySource === "" &&
          state.joinIdentityAddToSplit &&
          shouldShowAddMeToSplit(trip, nextIdentity.personName);
        set({
          identityPersonName: nextIdentity.personName,
          identityDeviceName: nextIdentity.deviceName,
          showJoinIdentityPrompt: false,
        });
        if (shouldAddTraveler && trip) {
          const added = buildTravelerAddAction(trip, nextIdentity.personName);
          if (added.action !== undefined) {
            const addAction = added.action;
            runAction(async () => {
              await api.apply({
                tripId: trip.id,
                revision: trip.revision,
                actions: [addAction],
              });
              await refresh();
              markSaved();
              notify(
                `Saved as ${formatHumanActorLabel(nextIdentity) ?? nextIdentity.personName} and added to Group Split`,
              );
            });
            return;
          }
        }
        notify(`Edits show as ${formatHumanActorLabel(nextIdentity) ?? nextIdentity.personName}`);
        return;
      }
      case "ReadinessTab":
        set({ readinessTab: event.tab, readinessDraftText: "", readinessStatus: "" });
        return;
      case "ReadinessDraft":
        set({ readinessDraftText: event.value });
        return;
      case "ReadinessAddItem": {
        if (!trip) {
          return;
        }
        const text = state.readinessDraftText.trim();
        if (text === "") {
          return;
        }
        const item: ChecklistItem = {
          id: crypto.randomUUID(),
          text,
          category: event.category,
          done: false,
        };
        void applyChecklistBatch(
          trip,
          [{ op: "checklist.add", item }],
          event.category === "packing" ? "Added to packing list" : "Added prep task",
          true,
        );
        return;
      }
      case "ReadinessToggleItem": {
        if (!trip) {
          return;
        }
        void applyChecklistBatch(
          trip,
          [{ op: "checklist.edit", id: event.id, fields: { done: event.done } }],
          event.done ? "Marked done" : "Marked open",
        );
        return;
      }
      case "ReadinessDeleteItem": {
        if (!trip) {
          return;
        }
        void applyChecklistBatch(trip, [{ op: "checklist.delete", id: event.id }], "Removed item");
        return;
      }
      case "ReadinessGeneratePrep": {
        if (!trip) {
          return;
        }
        const missing = mergeMissingChecklistItems(
          trip.checklist ?? [],
          generatePrepChecklist(trip, localTodayIso()),
        );
        void applyChecklistBatch(
          trip,
          missing.map((item) => ({ op: "checklist.add" as const, item })),
          missing.length > 0
            ? `Added ${missing.length} starter prep ${missing.length === 1 ? "task" : "tasks"}`
            : "Starter prep checklist already added",
        );
        return;
      }
      case "ReadinessGeneratePacking": {
        if (!trip) {
          return;
        }
        const missing = mergeMissingChecklistItems(
          trip.checklist ?? [],
          generatePackingChecklist(trip),
        );
        void applyChecklistBatch(
          trip,
          missing.map((item) => ({ op: "checklist.add" as const, item })),
          missing.length > 0
            ? `Added ${missing.length} packing ${missing.length === 1 ? "item" : "items"}`
            : "Starter packing list already added",
        );
        return;
      }
      case "ReadinessExportIcs": {
        if (!trip) {
          return;
        }
        const radar = computeBookingRadar(trip, localTodayIso());
        const datedCount = radar.filter((item) => item.dueDate !== undefined).length;
        if (datedCount === 0) {
          set({ readinessStatus: "No dated booking deadlines to export" });
          return;
        }
        const ics = exportBookingRadarToIcs(trip, radar);
        const filename = sanitizeExportFilename(`${trip.title} booking radar`, "ics");
        downloadTextFile(filename, ics, "text/calendar;charset=utf-8");
        const exportNotice = `Exported ${datedCount} booking alarm${datedCount === 1 ? "" : "s"}`;
        set({ readinessStatus: exportNotice });
        notify(exportNotice);
        return;
      }
      case "ReadinessJumpToEntry": {
        if (!trip) {
          return;
        }
        const target = trip.entries.find((item) => item.id === event.entryId);
        if (!target) {
          return;
        }
        set({
          ...closed,
          selectedId: target.id,
          dialog: "editor",
          entry: target,
          draftTrip: trip,
        });
        return;
      }
      case "ApplyDetourAsBranch":
        runAction(() =>
          applyDetourAsBranch({
            name: event.name,
            lat: event.lat,
            lon: event.lon,
            nights: event.nights,
            afterDayId: event.afterDayId,
          }),
        );
        return;
      case "Open":
        open(event.id);
        return;
      case "Close":
        if (state.dialog === DIALOG_MAYBE) {
          set({
            ...closed,
            railTab: state.mode === "travel" ? "today" : "days",
            detourCandidate: null,
            detourSlots: [],
            activeDetourIndex: 0,
            routeBranchPreview: null,
          });
          restoreDialogFocus();
          return;
        }
        set(closed);
        restoreDialogFocus();
        return;
      case "ToggleBridge":
        if (state.bridgeConnected) {
          disconnectBridge();
        } else {
          void connectBridge();
        }
        return;
      case "Copy":
        void copyToClipboard(event.text);
        return;
      case "RefreshFx":
        void refreshFxRates();
        return;
      case "FxRate": {
        const normalizedValue = normalizeDecimalText(event.value);
        const hasValue = normalizedValue.trim() !== "";
        const today = todayIsoDate();
        set({
          fxRows: state.fxRows.map((row) =>
            row.code === event.code
              ? {
                  ...row,
                  value: normalizedValue,
                  source: hasValue ? FX_SOURCE_MANUAL : FX_SOURCE_NONE,
                  updatedAt: hasValue ? today : "",
                }
              : row,
          ),
          error: "",
        });
        return;
      }
      case "FxAdd": {
        const code = event.code.trim().toUpperCase();
        if (
          !FX_CODE_PATTERN.test(code) ||
          code === state.currency.trim().toUpperCase() ||
          state.fxRows.some((row) => row.code === code)
        ) {
          return;
        }
        set({
          fxRows: [
            ...state.fxRows,
            {
              code,
              value: "",
              source: FX_SOURCE_NONE,
              updatedAt: "",
              used: false,
            },
          ],
          error: "",
        });
        return;
      }
      case "Draft": {
        if (event.key === "currency" && state.draftTrip) {
          set({
            currency: event.value,
            fxRows: buildFxRows(state.draftTrip, event.value, state.fxRows),
            previewItems: [],
            error: "",
          });
          return;
        }
        set({ [event.key]: event.value, previewItems: [], error: "" });
        return;
      }
      case "Import":
        file.click();
        return;
      case "Remove":
        set({ dialog: "delete" });
        return;
      case "Settings":
        if (trip) {
          set({ formulaTarget: null });
          openSettingsDialog();
        }
        return;
      case "SyncSettings":
        if (trip) {
          openShareDialog();
        }
        return;
      case "SyncRelayUrl":
        set({ syncRelayUrl: event.url, error: "" });
        return;
      case "EnableSync":
        runAction(() => enableSyncForCurrentTrip());
        return;
      case "RotateSyncLink":
        runAction(() => rotateSyncLinkForCurrentTrip());
        return;
      case "StopSharingForEveryone":
        runAction(() => stopSharingForCurrentTrip());
        return;
      case "DisableSync":
        runAction(() => disableSyncForCurrentTrip());
        return;
      case "Agent":
        if (trip) {
          captureDialogFocus();
          const sample: Batch = {
            tripId: trip.id,
            revision: trip.revision,
            actions: [
              {
                op: "entry.add",
                entry: {
                  id: crypto.randomUUID(),
                  title: "Check local transport options",
                  kind: "note",
                },
              },
            ],
          };
          set({
            ...closed,
            mastMenuOpen: false,
            dialog: "agent",
            draftTrip: trip,
            json: JSON.stringify(sample, null, 2),
          });
        }
        return;
      case "OpenFieldGuide":
        openFieldGuideDialog(event.tab ?? "countries");
        return;
      case "FieldGuideTab":
        set({ fieldGuideTab: event.tab });
        return;
      case "FieldGuideCountry":
        set({ fieldGuideCountryCode: event.code });
        return;
      case "FieldGuideSearch":
        set({ fieldGuideSearch: event.value });
        return;
      case "FieldCardApplyPreset": {
        const preset = FIELD_CARD_PRESETS.find((item) => item.id === event.presetId);
        if (preset) {
          set({
            fieldCardDraftCategory: preset.category,
            fieldCardDraftHeadline: preset.headline,
            fieldCardDraftDetail: preset.detail,
          });
        }
        return;
      }
      case "FieldCardCategory":
        set({ fieldCardDraftCategory: event.category });
        return;
      case "FieldCardHeadline":
        set({ fieldCardDraftHeadline: event.value });
        return;
      case "FieldCardDetail":
        set({ fieldCardDraftDetail: event.value });
        return;
      case "SaveFieldCard": {
        if (!trip) {
          return;
        }
        const headline = state.fieldCardDraftHeadline.trim();
        if (headline === "") {
          return;
        }
        const detail = state.fieldCardDraftDetail.trim();
        const card = {
          category: state.fieldCardDraftCategory,
          headline,
          ...(detail !== "" ? { detail } : {}),
        };
        void saveFieldCardChange(trip, card, "Saved safety card");
        return;
      }
      case "ClearFieldCard": {
        if (!trip) {
          return;
        }
        set({
          fieldCardDraftHeadline: "",
          fieldCardDraftDetail: "",
        });
        void saveFieldCardChange(trip, null, "Cleared safety card");
        return;
      }
      case "ShowFieldCardFullscreen":
        set({ fieldCardFullscreen: true });
        return;
      case "CloseFieldCardFullscreen":
        set({ fieldCardFullscreen: false });
        return;
      case "OpenTicket":
        if (trip) {
          void openTicketModal(trip, event.entryId);
        }
        return;
      case "OpenTicketFromDrawer":
        if (trip && state.entry) {
          void openTicketModal(trip, state.entry.id, event.refText, event.sourceUrl);
        }
        return;
      case "SwitchTicketQrMode":
        if (state.ticketModal) {
          set({ ticketModal: { ...state.ticketModal, qrMode: event.mode } });
        }
        return;
      case "CloseTicket":
        closeTicketModal();
        return;
      case "AttachVaultFile":
        vaultFileInput.click();
        return;
      case "OpenVaultAttachment": {
        void (async () => {
          const record = await getVaultAttachment(event.id, browserVault).catch(() => null);
          let blob: Blob | null = record?.blob ?? null;
          if (!blob && trip) {
            const manifestAtt = trip.attachments?.find((a) => a.id === event.id);
            if (manifestAtt) {
              set({ vaultBusy: true, vaultError: "" });
              try {
                blob = await ensureAttachmentBlob(trip.id, manifestAtt);
                if (blob) {
                  const latestTrip = current()?.id === trip.id ? current() : trip;
                  void refreshTripAttachmentCounts(trip.id, latestTrip);
                  if (state.entry) {
                    void refreshDrawerAttachments(trip.id, state.entry.id, latestTrip);
                  }
                } else {
                  set({
                    vaultError:
                      "Could not download this attachment yet. Check your connection and try again.",
                  });
                }
              } catch (error) {
                set({
                  vaultError:
                    error instanceof Error ? error.message : "Could not download this attachment.",
                });
              } finally {
                set({ vaultBusy: false });
              }
            }
          }
          if (!blob) {
            return;
          }
          const url = URL.createObjectURL(blob);
          window.open(url, "_blank", "noopener,noreferrer");
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        })();
        return;
      }
      case "RemoveVaultAttachment": {
        if (!trip) {
          return;
        }
        const entryId = state.entry?.id ?? state.ticketModal?.entryId;
        set({ vaultBusy: true, vaultError: "" });
        void (async () => {
          try {
            await deleteVaultAttachment(event.id, browserVault);
            const inManifest = trip.attachments?.some((a) => a.id === event.id) === true;
            if (inManifest) {
              const latest = await api.read(trip.id);
              if (latest.attachments?.some((a) => a.id === event.id)) {
                await api.apply({
                  tripId: trip.id,
                  revision: latest.revision,
                  actions: [{ op: "attachment.delete", id: event.id }],
                });
              }
              await browserSyncAttachments
                .deleteAttachment(trip.id, event.id)
                .catch(() => undefined);
              await refresh();
            }
            const updatedTrip = current()?.id === trip.id ? current() : trip;
            if (state.entry) {
              await refreshDrawerAttachments(trip.id, state.entry.id, updatedTrip);
            }
            await refreshTripAttachmentCounts(trip.id, updatedTrip);
            if (state.ticketModal && entryId !== undefined && updatedTrip) {
              await openTicketModal(
                updatedTrip,
                state.ticketModal.entryId,
                state.ticketModal.refText,
                state.ticketModal.sourceUrl,
              );
            }
          } catch (error) {
            set({ vaultError: error instanceof Error ? error.message : String(error) });
          } finally {
            set({ vaultBusy: false });
          }
        })();
        return;
      }
      case "Edit":
        if (trip) {
          captureDialogFocus();
          set({
            ...closed,
            dialog: "editor",
            entry: event.entry,
            draftTrip: trip,
            drawerAttachments: [],
            vaultError: "",
          });
          void refreshDrawerAttachments(trip.id, event.entry.id);
        }
        return;
      case "Add":
      case "Locate":
        if (trip) {
          captureDialogFocus();
          const existing = trip.places.find(
            (p) =>
              p.lat === event.lat &&
              p.lon === event.lon &&
              (event._tag === "Locate" || p.name === event.name),
          );
          const place = existing ?? {
            id: crypto.randomUUID(),
            name: event._tag === "Add" ? event.name : "Map pin",
            address: event._tag === "Add" ? event.address : undefined,
            lat: event.lat,
            lon: event.lon,
          };
          const targetDayId = trip.days.some((d) => d.id === state.scopeId)
            ? state.scopeId
            : undefined;
          set({
            ...closed,
            focus: null,
            dialog: "editor",
            draftTrip: existing ? trip : { ...trip, places: [...trip.places, place] },
            entry: {
              id: crypto.randomUUID(),
              kind: "visit",
              title: event._tag === "Add" ? place.name : "",
              placeId: place.id,
              ...(targetDayId ? { dayId: targetDayId } : {}),
            },
          });
        }
        return;
    }
    set({ busy: true, error: "" });
    void perform(event, trip)
      .catch(fail)
      .finally(() => set({ busy: false }));
  }

  function applyLocationHash() {
    const hash = window.location.hash;
    if (hash.startsWith("#snapshot/") && isReadOnlyShareHash(hash)) {
      void openSnapshotFromHash(hash);
      return;
    }
    const shareLink = parseShareLinkWithMode(hash);
    if (shareLink !== null) {
      void joinSharedTripFromHash(shareLink);
      return;
    }
    const next = readTripLocation();
    if (next.id === "" || !state.trips.some((t) => t.id === next.id)) {
      if (state.id !== "") {
        open("");
      }
      return;
    }
    if (state.id !== next.id) {
      open(next.id);
    }
    const trip = current();
    const scopeValid =
      next.scopeId === "" ||
      next.scopeId === "inbox" ||
      Boolean(
        trip &&
        (trip.days.some((d) => d.id === next.scopeId) ||
          trip.entries.some((e) => e.id === next.scopeId)),
      );
    set({
      mode: next.mode,
      scopeId: scopeValid ? next.scopeId : "",
      scrollDayId: "",
      hoveredEntryId: "",
    });
  }

  file.onchange = async () => {
    const [backup] = file.files ?? [];
    file.value = "";
    if (!backup) {
      return;
    }
    set({ busy: true });
    try {
      const imported = await api.importTrip(await backup.text());
      await add(imported);
      notify(`Imported "${imported.title}" as a separate copy`);
    } catch (error) {
      fail(error);
    } finally {
      set({ busy: false });
    }
  };

  // Register browser-native WebMCP tools for in-tab agents; edits refresh the UI and offer Undo.
  const webmcp = registerWaybookWebMcp({
    store,
    vault: browserVault,
    getOwnerName: () => currentIdentity.personName.trim() || undefined,
    onMutation: (event: WaybookToolMutation) => {
      void handleWebMcpMutation(event).catch(fail);
    },
  });
  set({ webmcpStatus: webmcp.status });
  window.addEventListener("beforeunload", () => {
    revokeTicketObjectUrls(state.ticketModal);
    webmcp.unregister();
    if (isSyncLeader) {
      postSyncChannel({ type: "leader-bye", leaderId: tabId });
      stepDownSyncLeader();
    } else {
      syncManager.suspend();
    }
    syncStatusChannel?.close();
    if (syncStatusTimer !== undefined) {
      window.clearInterval(syncStatusTimer);
      syncStatusTimer = undefined;
    }
  });
  window.addEventListener("pagehide", () => {
    if (isSyncLeader) {
      postSyncChannel({ type: "leader-bye", leaderId: tabId });
      stepDownSyncLeader();
    }
  });

  Effect.runFork(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* BrowserHost.mountEffect(App, state, container, {
          onEmit: receive,
        });
        render = root.setProps;
        dayArcController = attachDayArcDomController(container, () =>
          state.scopeId !== "" ? state.scopeId : state.scrollDayId,
        );
        window.addEventListener("hashchange", applyLocationHash);
        window.addEventListener("keydown", handleGlobalKeydown);
        window.addEventListener("resize", () => {
          positionAnchoredPingPopover();
          if (state.whisperOpen) {
            positionCursorChat();
          }
        });
        container.addEventListener(
          "pointermove",
          (event) => {
            const mapPane = container.querySelector<HTMLElement>(".wb-map-pane");
            if (!mapPane) {
              return;
            }
            const rect = mapPane.getBoundingClientRect();
            const inside =
              event.clientX >= rect.left &&
              event.clientX <= rect.right &&
              event.clientY >= rect.top &&
              event.clientY <= rect.bottom;
            if (!inside) {
              return;
            }
            lastPointerInMapPane = {
              x: event.clientX - rect.left,
              y: event.clientY - rect.top,
            };
            if (state.whisperOpen) {
              positionCursorChat();
              if (
                !state.whisperLocked &&
                !state.whisperFading &&
                state.whisperDraft.trim() !== ""
              ) {
                const coords = getWhisperCoords();
                whisperThrottle.push({
                  lat: coords.lat,
                  lon: coords.lon,
                  text: state.whisperDraft.trim().slice(0, 180),
                });
              }
            }
          },
          { passive: true },
        );
        container.addEventListener("wb-anchor-change", (event) => {
          const detail = (event as CustomEvent<{ x: number; y: number; kind: string } | null>)
            .detail;
          if (detail === null) {
            lastAnchorDetail = null;
            return;
          }
          positionAnchoredPingPopover(detail);
        });
        const mapOverlayObserver = new MutationObserver(() => {
          if (container.querySelector(".wb-ping-popover") !== null) {
            positionAnchoredPingPopover();
          }
          if (state.whisperOpen && container.querySelector(".wb-cursor-chat") !== null) {
            positionCursorChat();
            if (pendingWhisperFocus) {
              focusCursorChatInput();
            }
          }
        });
        mapOverlayObserver.observe(container, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-anchor-x", "data-anchor-y", "data-anchor-kind"],
        });
        document.addEventListener(
          "pointerdown",
          (event) => {
            const target = event.target;
            if (state.whisperOpen) {
              if (target instanceof Element && target.closest(".wb-dock-chat-btn") !== null) {
                ignoreNextWhisperBlur = true;
              } else if (
                !(target instanceof Element) ||
                target.closest(".wb-cursor-chat") === null
              ) {
                closeWhisperAndClearPeers();
              }
            }
            if (
              state.dayJumpOpen &&
              (!(target instanceof Element) ||
                (target.closest(".wb-arc-jump-popover") === null &&
                  target.closest(".wb-arc-jump-btn") === null &&
                  target.closest(".wb-out__jump-all-btn") === null))
            ) {
              set({ dayJumpOpen: false, dayJumpQuery: "", dayJumpActiveIndex: 0 });
            }
            if (!state.mastMenuOpen) {
              return;
            }
            if (target instanceof Element && target.closest(".wb-mast-menu-wrap") !== null) {
              return;
            }
            set({ mastMenuOpen: false });
          },
          { capture: true },
        );
        // Opening the mobile map sheet only on explicit @place mention taps avoids hijacking row edits.
        // On desktop Travel Day mode, clicking a day chip flies the map smoothly to that day's stops.
        container.addEventListener("click", (event) => {
          const target = event.target;
          if (!(target instanceof Element) || current() === undefined) {
            return;
          }
          if (window.innerWidth <= 800) {
            if (target.closest(".wb-out__mention") !== null) {
              set({ mapOpen: true, mobileTab: "map" });
              scheduleMapResize();
            }
            return;
          }
          if (state.mode === "travel") {
            const chip = target.closest<HTMLElement>(".td-day-chip[data-day-id]");
            const dayId = chip?.getAttribute("data-day-id") ?? "";
            if (dayId !== "") {
              if (state.scopeId !== "") {
                set({ scopeId: dayId, scrollDayId: "", focus: null });
              } else if (state.scrollDayId !== dayId) {
                set({ scrollDayId: dayId, focus: null });
              }
            }
          }
        });
        window.addEventListener("online", () => {
          set({ online: true });
          retryAttachmentAfter.clear();
          const onlineTrip = current();
          if (onlineTrip) {
            void reconcileSyncedAttachments(onlineTrip);
          }
          if (isSyncLeader) {
            syncManager.wake();
          } else {
            void leadSync(false).catch(() => undefined);
          }
          updateSyncStateFromManager();
        });
        window.addEventListener("offline", () => {
          set({ online: false });
          updateSyncStateFromManager();
        });
        document.addEventListener("visibilitychange", wakeSync);
        window.addEventListener("pageshow", (event) => {
          if (event.persisted) {
            void refresh().catch(() => undefined);
          }
          wakeSync();
        });
        syncStatusTimer = window.setInterval(updateSyncStateFromManager, SYNC_STATUS_POLL_MS);
        void requestStoragePersistence().then((storagePersisted) => {
          set({ storagePersisted });
        });
        store.subscribe(() => {
          void refresh().catch(fail);
          if (state.bridgeConnected) {
            scheduleBridgeSync();
          }
        });
        if (initialSnapshotHash !== null) {
          void openSnapshotFromHash(initialSnapshotHash);
        } else if (initialShareLink !== null) {
          void joinSharedTripFromHash(initialShareLink);
        } else {
          void refresh().catch(fail);
        }
        void bootBridge();
        window.addEventListener("focus", wakeSync);
        void leadSync(false).catch(() => undefined);
        yield* Effect.never;
      }),
    ),
  );

  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    const hadController = navigator.serviceWorker.controller !== null;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) {
        return;
      }
      const dialogOpen = document.querySelector("dialog[open], .drawer-shell") !== null;
      // Reload silently only on the idle library; keep an open trip intact.
      if (state.id === "" && !dialogOpen) {
        location.reload();
        return;
      }
      notify("Update ready — reload when you finish this trip.");
    });
    navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" }).catch(() => {
      container.insertAdjacentText(
        "beforebegin",
        "Offline launch unavailable. Keep this tab open while travelling.",
      );
    });
  }
}

if (typeof fetch === "function") {
  void probeLocationStatus();
}

openStore()
  .then(run)
  .catch((error) => {
    container.textContent = `Could not open local trips: ${error}`;
  });
