import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { LivingOutline } from "./LivingOutline.ts";
import { TravelDay, defaultDayId } from "./TravelDay.ts";
import { DetailsDrawer } from "./DetailsDrawer.ts";
import { HistoryPanel } from "./HistoryPanel.ts";
import { MaybePanel } from "./MaybePanel.ts";
import { CommandPalette } from "./CommandPalette.ts";
import { JourneyMap } from "./Map.ts";
import { StreetMap } from "./StreetMap.ts";
import { PlaceSearch } from "./Search.ts";
import { TripData, EntryData, Actions } from "./ui.ts";
import { formatCost, isActiveEntry, tripBudget } from "./model.ts";
import { describeStorageSafety } from "./storageStatus.ts";
import { buildMapProjection, mapTrip } from "./geo.ts";
import { findUnlocatedTripPlaces } from "./geocode.ts";
import { COMMON_CURRENCIES, currencyDigits, formatMoney } from "./fx.ts";
import { timelineGaps } from "./gaps.ts";
import { computeDayLabels, tripDurationSummary } from "./dayLabels.ts";
import {
  DAY_JUMP_POPOVER_THRESHOLD,
  buildDayArcItems,
  clampDayJumpIndex,
  filterDayArcItems,
  groupDayJumpItems,
  shouldShowDayJumpFilter,
} from "./dayArc.ts";
import {
  LENS_PRESETS,
  availableFormulaCurrencies,
  computeSpendFormula,
  evaluateLens,
  type LensPresetId,
} from "./lenses.ts";
import { formatDistance, formatDurationMin } from "./mapsLinks.ts";
import { parsePastedItinerary } from "./pasteImport.ts";
import type { PasteImportMode } from "./pasteImport.ts";
import { computeTripTilePlan, formatOfflineBytes } from "./offlineTiles.ts";
import { buildOverviewCityClusters } from "./street/clusters.ts";
import {
  renderMobileBottomNav,
  renderMobileCaptureFab,
  renderMobileOverflowSheet,
  resolveMobileSyncTone,
  type MobileNavTabId,
} from "./mobile/MobileChrome.ts";
import { renderMobileAgentTab } from "./mobile/MobileAgentTab.ts";
import { renderMobileMapCarousel } from "./mobile/MobileMapCarousel.ts";
import { QuickCaptureSheet } from "./mobile/QuickCaptureSheet.ts";
import { buildMobileMapCards, type MobileMapCard } from "./mobile/types.ts";
import type { UndoGraph } from "./undoTree.ts";
import type { DetourSlot, RouteBranchPreview } from "./detour.ts";
import { buildFieldCardDisplay, detectTripCountries } from "./countryGuide.ts";
import {
  renderExportSection,
  renderFieldCardFullscreenOverlay,
  renderFieldGuideModal,
  renderPrintDossier,
  renderTicketViewerModal,
} from "./bundleAViews.ts";
import { renderReadinessModal } from "./bundleBViews.ts";
import { computeBookingRadar } from "./readiness.ts";
import {
  formatAgentOwnerSnippets,
  renderBudgetSplitModal,
  renderCoOwnerLinkDetails,
  renderJoinIdentityBanner,
  renderPassportShareTab,
  renderReadOnlyBanner,
  renderSeenDevicesSection,
  renderShareIdentityCard,
  renderShareTabBar,
  renderSnapshotShareTab,
} from "./bundleCViews.ts";
import { PeerCursorSchema } from "./presence.ts";
import { toReadOnlyShareUrl } from "./passport.ts";

const LocationFields = {
  lat: Schema.Number,
  lon: Schema.Number,
  name: Schema.String,
  address: Schema.String,
};

const FxRowSchema = Schema.Struct({
  code: Schema.String,
  value: Schema.String,
  source: Schema.Literals(["manual", "live", "none"]),
  updatedAt: Schema.String,
  used: Schema.Boolean,
});

const WebMcpStatusSchema = Schema.Struct({
  supported: Schema.Boolean,
  surface: Schema.String,
  registeredCount: Schema.Number,
});

const UndoGraphData = Schema.declare<UndoGraph>(
  (value): value is UndoGraph => typeof value === "object" && value !== null && "nodes" in value,
);

const DetourSlotData = Schema.declare<DetourSlot>(
  (value): value is DetourSlot =>
    typeof value === "object" && value !== null && "insertAfterDayId" in value,
);

const RouteBranchPreviewData = Schema.declare<RouteBranchPreview>(
  (value): value is RouteBranchPreview =>
    typeof value === "object" && value !== null && "polyline" in value && "removedDays" in value,
);

const RouteBranchStopSchema = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  nights: Schema.Number,
});

const BranchModeSchema = Schema.Literals(["replace-start", "splice", "replace-end"]);

const RouteBranchEventFields = {
  mode: BranchModeSchema,
  stops: Schema.Array(RouteBranchStopSchema),
  fromDayId: Schema.String,
  rejoinDayId: Schema.String,
};

const DetourCandidateSchema = Schema.Struct({
  name: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
  nights: Schema.Number,
});

const LensPresetSchema = Schema.Literals([
  "unbooked",
  "gaps",
  "under-budget",
  "nearby-ideas",
  "split",
  "search",
]);

const LensConfigSchema = Schema.Struct({
  preset: LensPresetSchema,
  keyword: Schema.optional(Schema.String),
  maxCostMinor: Schema.optional(Schema.Number),
  maxDistanceKm: Schema.optional(Schema.Number),
  splitRatio: Schema.optional(Schema.Number),
  kept: Schema.optional(Schema.Boolean),
});

const FormulaTargetSchema = Schema.Struct({
  scope: Schema.Literals(["trip", "day"]),
  dayId: Schema.optional(Schema.String),
});

const RouteBranchDraftSchema = Schema.Struct({
  mode: BranchModeSchema,
  stops: Schema.Array(RouteBranchStopSchema),
  fromDayId: Schema.String,
  rejoinDayId: Schema.String,
});

const PreviewCheckItemSchema = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  detail: Schema.optional(Schema.String),
  checked: Schema.Boolean,
});

const FX_SOURCE_LABELS: Record<string, string> = {
  live: "Live",
  manual: "Manual",
  none: "Set rate",
};

function formatMoneyShort(minor: number, currency: string): string {
  const safe = Number.isSafeInteger(minor) && minor >= 0 ? minor : 0;
  return formatMoney(safe, currency);
}

const MCP_SERVER_PATH = "packages/travel-planner/server/mcp.ts";
const BRIDGE_COMMAND = "npm run bridge";
const BRIDGE_ORIGIN_LABEL = "http://127.0.0.1:4181";
const SIGN_POSITIVE = "+";
const SIGN_NEGATIVE = "−";
const DAY_SHORT_SUFFIX = "d";
const ROUTE_ARROW = " → ";
const DELTA_SEPARATOR = " · ";
const MIN_BRANCH_POLYLINE_POINTS = 2;
const FX_UPDATED_FORMAT = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const CURRENCY_DATALIST_ID = "wb-currency-list";

function formatFxDate(raw: string): string {
  const parsed = new Date(raw);
  if (!Number.isFinite(parsed.valueOf())) {
    return raw;
  }
  return FX_UPDATED_FORMAT.format(parsed);
}

const SYNC_EXPLANATION =
  "Share a link to plan together in real time. End-to-end encrypted — only people with the link can read it.";
const SYNC_SECTION_TITLE = "Share & Live Sync";
const SYNC_LABEL_SYNCED = "Synced";
const SYNC_LABEL_SYNCING = "Syncing…";
const SYNC_LABEL_OFFLINE = "Offline";
const SYNC_LABEL_ERROR = "Sync error";
const SYNC_SEPARATOR = " · ";
const SYNC_PEERS_SUFFIX = " devices";
const SYNC_PENDING_SUFFIX = " pending";
const SYNC_DETAIL_SEPARATOR = " — ";
const SYNC_RELAY_PLACEHOLDER = "wss://waybook.williscloud.org";
const SYNC_RELAY_INPUT_LABEL = "Relay URL";
const SYNC_ENABLE_LABEL = "Enable live sync & create link";
const SYNC_COPY_LINK_LABEL = "Copy link";
const SYNC_ROTATE_LINK_LABEL = "Replace share link";
const SYNC_STOP_SHARING_LABEL = "Stop sharing for everyone";
const SYNC_LEAVE_LABEL = "Leave shared trip";
const SYNC_STOP_SHARING_HINT =
  "Wipes the relay mailbox and disconnects all peers. Local copies stay safe.";
const SYNC_GUEST_OWNER_NOTE = "Only the trip owner can stop sharing for everyone.";
const SYNC_INVITE_LINK_LABEL = "Invite link";
const MIN_MULTI_PEER_COUNT = 2;

const ChangeItemSchema = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["add", "edit", "move", "delete"]),
  summary: Schema.String,
  detail: Schema.optional(Schema.String),
});

const ModeSchema = Schema.Literals(["plan", "travel"]);
const RailTabSchema = Schema.Literals(["days", "ideas", "pings", "remixes", "today"]);
const PingDraftSchema = Schema.Struct({
  lat: Schema.Number,
  lon: Schema.Number,
  title: Schema.String,
  desc: Schema.String,
});
const SheetDetentSchema = Schema.Literals(["default", "peek", "expand"]);
const MobileTabSchema = Schema.Literals(["today", "plan", "map", "agent"]);
const QuickCaptureModeSchema = Schema.Literals(["add", "paste"]);
const MobileOverflowActionSchema = Schema.Literals([
  "budget",
  "maybe",
  "import",
  "share",
  "gaps",
  "unbooked",
  "offline",
  "export",
  "readiness",
  "field-guide",
  "history",
  "theme",
  "settings",
]);
const MobileMapCardEventFields = {
  cardId: Schema.String,
  kind: Schema.Literals(["cluster", "stop"]),
  entryId: Schema.String,
  clusterId: Schema.String,
  dayId: Schema.String,
};
const GapFilterSchema = Schema.Literals(["all", "gaps", "unbooked"]);
const SyncConnectionStateSchema = Schema.Literals([
  "local",
  "connecting",
  "synced",
  "offline",
  "error",
]);

const SyncDeviceSummarySchema = Schema.Struct({
  clientId: Schema.String,
  label: Schema.String,
  author: Schema.Literals(["user", "agent"]),
  lastSeenAt: Schema.String,
  isOwner: Schema.optional(Schema.Boolean),
});

const OfflinePackStatusSchema = Schema.Struct({
  tripId: Schema.String,
  cachedTiles: Schema.Number,
  totalBytes: Schema.Number,
  cities: Schema.Number,
  maxZoom: Schema.Number,
  updatedAt: Schema.String,
});

const OfflineTileProgressSchema = Schema.Struct({
  phase: Schema.Literals(["style", "tiles", "done", "aborted", "capped"]),
  completed: Schema.Number,
  total: Schema.Number,
  bytes: Schema.Number,
  maxBytes: Schema.Number,
  cachedTiles: Schema.Number,
});

const AttachmentCountSchema = Schema.Struct({
  entryId: Schema.String,
  count: Schema.Number,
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

const TicketAttachmentViewSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Number,
  objectUrl: Schema.String,
  previewable: Schema.Boolean,
});

const TicketModalSchema = Schema.Struct({
  entryId: Schema.String,
  title: Schema.String,
  subtitle: Schema.String,
  refText: Schema.String,
  sourceUrl: Schema.String,
  qrMode: Schema.Literals(["ref", "url"]),
  attachments: Schema.Array(TicketAttachmentViewSchema),
});

const FieldGuideTabSchema = Schema.Literals(["countries", "card"]);
const FieldCardCategorySchema = Schema.Literals(["allergy", "dietary", "medical", "emergency"]);
const ReadinessTabSchema = Schema.Literals(["radar", "prep", "packing", "reality"]);
const BudgetTabSchema = Schema.Literals(["budget", "split"]);
const ShareTabSchema = Schema.Literals(["live", "snapshot", "passport"]);
const PassportThemeSchema = Schema.Literals(["light", "dark"]);
const ReadOnlySourceSchema = Schema.Literals(["", "snapshot", "share"]);
const QuickExpenseDraftSchema = Schema.Struct({
  title: Schema.String,
  amount: Schema.String,
  currency: Schema.String,
  paidBy: Schema.String,
  splitEqually: Schema.Boolean,
});

function localTodayIso(): string {
  const now = new Date();
  const year = String(now.getFullYear()).padStart(4, "0");
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// Trip windows already spelling out a day or night count skip the day badge.

const State = Schema.Struct({
  dismiss: Schema.Number,
  saved: Schema.String,
  savedAgentEdit: Schema.Boolean,
  focus: Schema.NullOr(Schema.Struct(LocationFields)),
  online: Schema.Boolean,
  street: Schema.Boolean,
  mapOpen: Schema.Boolean,
  mastMenuOpen: Schema.Boolean,
  dayJumpOpen: Schema.Boolean,
  dayJumpQuery: Schema.String,
  dayJumpActiveIndex: Schema.Number,
  mode: ModeSchema,
  railTab: RailTabSchema,
  sheetDetent: SheetDetentSchema,
  ideaDraft: Schema.String,
  pingMode: Schema.Boolean,
  activePingId: Schema.String,
  pingDraft: Schema.NullOr(PingDraftSchema),
  pingCommentDraft: Schema.String,
  mobileTab: MobileTabSchema,
  mobileOverflowOpen: Schema.Boolean,
  mobileCaptureMode: Schema.NullOr(QuickCaptureModeSchema),
  mobileMapCardId: Schema.String,
  scopeId: Schema.String,
  scrollDayId: Schema.String,
  hoveredEntryId: Schema.String,
  gapFilter: GapFilterSchema,
  trips: Schema.Array(TripData),
  id: Schema.String,
  selectedId: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
  canUndo: Schema.Boolean,
  dialog: Schema.String,
  entry: Schema.NullOr(EntryData),
  draftTrip: Schema.NullOr(TripData),
  title: Schema.String,
  window: Schema.String,
  currency: Schema.String,
  startDate: Schema.String,
  json: Schema.String,
  pasteText: Schema.String,
  pasteTargetDayId: Schema.String,
  quickImportMode: Schema.Literals(["auto", "stay-options", "flight-options"]),
  quickImportGroupId: Schema.String,
  editingTitle: Schema.Boolean,
  titleDraft: Schema.String,
  previewItems: Schema.Array(ChangeItemSchema),
  dark: Schema.Boolean,
  flights: Schema.Boolean,
  storagePersisted: Schema.NullOr(Schema.Boolean),
  lastSavedAt: Schema.String,
  bridgeConnected: Schema.Boolean,
  bridgeBusy: Schema.Boolean,
  bridgeError: Schema.String,
  webmcpStatus: WebMcpStatusSchema,
  fxRows: Schema.Array(FxRowSchema),
  fxBusy: Schema.Boolean,
  historyGraph: Schema.NullOr(UndoGraphData),
  detourSlots: Schema.Array(DetourSlotData),
  activeDetourIndex: Schema.Number,
  detourCandidate: Schema.NullOr(DetourCandidateSchema),
  routeBranchPreview: Schema.NullOr(RouteBranchPreviewData),
  routeBranchDraft: Schema.NullOr(RouteBranchDraftSchema),
  previewProposalId: Schema.String,
  previewChecklist: Schema.Array(PreviewCheckItemSchema),
  lensPickerOpen: Schema.Boolean,
  activeLens: Schema.NullOr(LensConfigSchema),
  lensTweakOpen: Schema.Boolean,
  formulaTarget: Schema.NullOr(FormulaTargetSchema),
  formulaIncludeIdeas: Schema.Boolean,
  formulaSplitPercent: Schema.Number,
  formulaDisplayCurrency: Schema.String,
  syncEnabled: Schema.Boolean,
  syncState: SyncConnectionStateSchema,
  syncPeerCount: Schema.Number,
  syncPendingCount: Schema.Number,
  syncError: Schema.String,
  syncRelayUrl: Schema.String,
  syncShareLink: Schema.String,
  syncReadOnlyShareLink: Schema.String,
  syncRole: Schema.Literals(["editor", "viewer"]),
  syncIsOwner: Schema.Boolean,
  syncCoOwnerLink: Schema.String,
  syncSeenDevices: Schema.Array(SyncDeviceSummarySchema),
  livePeers: Schema.Array(PeerCursorSchema),
  followingClientId: Schema.String,
  whisperOpen: Schema.Boolean,
  whisperDraft: Schema.String,
  whisperLocked: Schema.Boolean,
  whisperFading: Schema.Boolean,
  offlineMapStatus: Schema.NullOr(OfflinePackStatusSchema),
  offlineMapProgress: Schema.NullOr(OfflineTileProgressSchema),
  attachmentCounts: Schema.Array(AttachmentCountSchema),
  drawerAttachments: Schema.Array(VaultAttachmentMetaSchema),
  vaultBusy: Schema.Boolean,
  vaultError: Schema.String,
  ticketModal: Schema.NullOr(TicketModalSchema),
  fieldGuideTab: FieldGuideTabSchema,
  fieldGuideCountryCode: Schema.String,
  fieldGuideSearch: Schema.String,
  fieldCardDraftCategory: FieldCardCategorySchema,
  fieldCardDraftHeadline: Schema.String,
  fieldCardDraftDetail: Schema.String,
  fieldCardFullscreen: Schema.Boolean,
  readinessTab: ReadinessTabSchema,
  readinessDraftText: Schema.String,
  readinessStatus: Schema.String,
  offlineMapBusy: Schema.Boolean,
  offlineMapError: Schema.String,
  budgetTab: BudgetTabSchema,
  budgetQuickExpense: QuickExpenseDraftSchema,
  budgetNewTravelerName: Schema.String,
  budgetStatus: Schema.String,
  shareTab: ShareTabSchema,
  snapshotStripNotes: Schema.Boolean,
  snapshotUrl: Schema.String,
  snapshotEncodedBytes: Schema.Number,
  snapshotTooLarge: Schema.Boolean,
  snapshotError: Schema.String,
  passportTheme: PassportThemeSchema,
  readOnlySource: ReadOnlySourceSchema,
  readOnlyTrip: Schema.NullOr(TripData),
  identityPersonName: Schema.String,
  identityDeviceName: Schema.String,
  showJoinIdentityPrompt: Schema.Boolean,
  joinIdentityNameDraft: Schema.String,
  joinIdentityDeviceDraft: Schema.String,
  joinIdentityAddToSplit: Schema.Boolean,
});
export type State = typeof State.Type;

export const Message = UiSchema.TaggedEnum({
  Open: { id: Schema.String },
  Library: {},
  Create: {},
  Example: {},
  Import: {},
  Export: {},
  ExportIcs: {},
  ExportGpx: {},
  PrintDossier: {},
  OpenFieldGuide: { tab: Schema.optional(FieldGuideTabSchema) },
  FieldGuideTab: { tab: FieldGuideTabSchema },
  FieldGuideCountry: { code: Schema.String },
  FieldGuideSearch: { value: Schema.String },
  FieldCardApplyPreset: { presetId: Schema.String },
  FieldCardCategory: { category: FieldCardCategorySchema },
  FieldCardHeadline: { value: Schema.String },
  FieldCardDetail: { value: Schema.String },
  SaveFieldCard: {},
  ClearFieldCard: {},
  ShowFieldCardFullscreen: {},
  CloseFieldCardFullscreen: {},
  OpenReadiness: { tab: Schema.optional(ReadinessTabSchema) },
  ToggleMastMenu: { open: Schema.Boolean },
  ToggleDayJump: { open: Schema.Boolean },
  DayJumpQuery: { value: Schema.String },
  DayJumpKey: { key: Schema.String },
  SelectDayJump: { dayId: Schema.String },
  MastMenuAction: {
    action: Schema.Literals(["maybe", "import", "budget", "gaps", "unbooked", "settings"]),
  },
  ReadinessTab: { tab: ReadinessTabSchema },
  ReadinessDraft: { value: Schema.String },
  ReadinessAddItem: { category: Schema.Literals(["prep", "packing"]) },
  ReadinessToggleItem: { id: Schema.String, done: Schema.Boolean },
  ReadinessDeleteItem: { id: Schema.String },
  ReadinessGeneratePrep: {},
  ReadinessGeneratePacking: {},
  ReadinessExportIcs: {},
  ReadinessJumpToEntry: { entryId: Schema.String },
  OpenBudget: { tab: Schema.optional(BudgetTabSchema) },
  BudgetTab: { tab: BudgetTabSchema },
  BudgetQuickExpenseChange: {
    title: Schema.optional(Schema.String),
    amount: Schema.optional(Schema.String),
    currency: Schema.optional(Schema.String),
    paidBy: Schema.optional(Schema.String),
    splitEqually: Schema.optional(Schema.Boolean),
  },
  BudgetSubmitQuickExpense: {},
  BudgetUpdateActualCost: { entryId: Schema.String, rawAmount: Schema.String },
  BudgetNewTravelerName: { value: Schema.String },
  BudgetAddTraveler: {},
  BudgetRemoveTraveler: { travelerId: Schema.String },
  VoteOption: { entryId: Schema.String, vote: Schema.Literals(["up", "veto"]) },
  ShareTab: { tab: ShareTabSchema },
  SnapshotStripNotes: { checked: Schema.Boolean },
  GenerateSnapshotLink: {},
  DownloadSnapshotJson: {},
  PassportTheme: { theme: PassportThemeSchema },
  DownloadPassportPng: {},
  DownloadPassportSvg: {},
  SaveReadOnlyCopy: {},
  ExitReadOnly: {},
  IdentityPersonName: { value: Schema.String },
  IdentityDeviceName: { value: Schema.String },
  JoinIdentityName: { value: Schema.String },
  JoinIdentityDevice: { value: Schema.String },
  JoinIdentityAddToSplit: { checked: Schema.Boolean },
  SaveJoinIdentity: {},
  DismissJoinIdentity: {},
  OptimizeRoute: { dayId: Schema.String },
  LocateUnlocatedPlaces: { dayId: Schema.optional(Schema.String) },
  OpenTicket: { entryId: Schema.String },
  OpenTicketFromDrawer: { refText: Schema.String, sourceUrl: Schema.String },
  SwitchTicketQrMode: { mode: Schema.Literals(["ref", "url"]) },
  CloseTicket: {},
  AttachVaultFile: {},
  OpenVaultAttachment: { id: Schema.String },
  RemoveVaultAttachment: { id: Schema.String },
  Duplicate: {},
  Flights: {},
  MapMode: {},
  SwitchPane: {},
  SetMode: { mode: ModeSchema },
  SetRailTab: { tab: RailTabSchema },
  SetSheetDetent: { detent: SheetDetentSchema },
  IdeaDraft: { value: Schema.String },
  AddQuickIdea: {},
  ScheduleIdeaToDay: { entryId: Schema.String, dayId: Schema.String },
  TogglePingMode: {},
  StartDropPing: { lat: Schema.Number, lon: Schema.Number },
  StartDropPingAtCenter: {},
  PingDraftTitle: { value: Schema.String },
  PingDraftDesc: { value: Schema.String },
  ConfirmDropPing: {},
  CancelDropPing: {},
  SelectPing: { id: Schema.String },
  ClosePing: {},
  PingCommentDraft: { value: Schema.String },
  SubmitPingComment: { id: Schema.String },
  DeletePing: { id: Schema.String },
  ElevatePingToIdea: { id: Schema.String },
  ViewElevatedIdea: { entryId: Schema.String },
  CursorMove: { lat: Schema.Number, lon: Schema.Number },
  UserPan: {},
  ToggleFollowPeer: { clientId: Schema.String },
  StopFollowing: {},
  ToggleWhisper: { open: Schema.Boolean },
  WhisperDraft: { value: Schema.String },
  WhisperBlur: {},
  SubmitWhisper: {},
  MobileTab: { tab: MobileTabSchema },
  MobileToggleOverflow: { open: Schema.Boolean },
  MobileOverflowAction: { action: MobileOverflowActionSchema },
  MobileOpenCapture: { mode: QuickCaptureModeSchema },
  MobileCloseCapture: {},
  MobileCaptureAdd: { actions: Actions, dayId: Schema.String },
  MobileCapturePaste: { text: Schema.String, targetDayId: Schema.String },
  MobileSelectMapCard: MobileMapCardEventFields,
  MobileOpenMapCard: MobileMapCardEventFields,
  MobileInspectProposalOnMap: { proposalId: Schema.String },
  MobileOpenSyncFromAgent: {},
  SetGapFilter: { filter: GapFilterSchema },
  Scope: { id: Schema.String },
  ActiveScrollDay: { dayId: Schema.String },
  HoverEntry: { entryId: Schema.String },
  Offline: {},
  OpenOfflineMapSettings: {},
  DownloadOfflineMap: {},
  CancelOfflineMap: {},
  RemoveOfflineMap: {},
  Clear: {},
  Focus: LocationFields,
  Add: LocationFields,
  QuickSave: { ...LocationFields, dayId: Schema.String },
  Settings: {},
  SyncSettings: {},
  SyncRelayUrl: { url: Schema.String },
  EnableSync: {},
  RotateSyncLink: {},
  StopSharingForEveryone: {},
  DisableSync: {},
  SaveSettings: {},
  Remove: {},
  ConfirmRemove: {},
  Undo: {},
  UndoLastAgent: {},
  Agent: {},
  Preview: {},
  Apply: {},
  Theme: {},
  ToggleBridge: {},
  Copy: { text: Schema.String },
  RefreshFx: {},
  FxRate: { code: Schema.String, value: Schema.String },
  FxAdd: { code: Schema.String },
  Draft: {
    key: Schema.Literals(["title", "window", "startDate", "currency", "json"]),
    value: Schema.String,
  },
  Select: { id: Schema.String },
  Edit: { entry: EntryData },
  Locate: { lat: Schema.Number, lon: Schema.Number },
  Commit: { actions: Actions },
  Save: { actions: Actions },
  AcceptProposal: { proposalId: Schema.String },
  PreviewProposal: { proposalId: Schema.String },
  TryProposalOnBranch: { proposalId: Schema.String },
  DismissProposal: { proposalId: Schema.String },
  TogglePreviewItem: { id: Schema.String, checked: Schema.Boolean },
  ApplyPreviewSelected: {},
  KeepPreviewAsCopy: {},
  ExitPreview: {},
  ToggleLensPicker: { open: Schema.Boolean },
  OpenLens: { preset: LensPresetSchema },
  UpdateLens: {
    keyword: Schema.optional(Schema.String),
    maxCostMinor: Schema.optional(Schema.Number),
    maxDistanceKm: Schema.optional(Schema.Number),
    splitRatio: Schema.optional(Schema.Number),
  },
  ToggleLensTweak: {},
  ToggleKeepLens: {},
  DismissLens: {},
  OpenFormula: { scope: Schema.Literals(["trip", "day"]), dayId: Schema.optional(Schema.String) },
  CloseFormula: {},
  SetFormulaIncludeIdeas: { checked: Schema.Boolean },
  SetFormulaSplitPercent: { percent: Schema.Number },
  SetFormulaDisplayCurrency: { currency: Schema.String },
  Maybe: {},
  History: {},
  Checkpoint: { label: Schema.String },
  Fork: { name: Schema.String, fromNodeId: Schema.String },
  Checkout: { nodeId: Schema.String },
  SwitchBranch: { nodeId: Schema.String },
  ApplyDetourAsBranch: {
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
    nights: Schema.Number,
    afterDayId: Schema.String,
  },
  DetourCandidate: {
    name: Schema.String,
    lat: Schema.Number,
    lon: Schema.Number,
    nights: Schema.Number,
  },
  PreviewRouteBranch: RouteBranchEventFields,
  ApplyRouteBranch: RouteBranchEventFields,
  DetourSlot: { index: Schema.Number },
  ClearDetour: {},
  Commands: {},
  CloseCommands: {},
  RunCommand: { id: Schema.String },
  OpenPasteImport: {},
  OpenQuickImport: {
    dayId: Schema.optional(Schema.String),
    mode: Schema.optional(Schema.Literals(["auto", "stay-options", "flight-options"])),
    groupId: Schema.optional(Schema.String),
  },
  QuickImportMode: {
    mode: Schema.Literals(["auto", "stay-options", "flight-options"]),
  },
  ClearQuickImportGroup: {},
  PasteText: { value: Schema.String },
  PasteTargetDay: { dayId: Schema.String },
  SubmitPasteImport: {},
  StartTitleEdit: {},
  TitleDraft: { value: Schema.String },
  CommitTitleEdit: {},
  CancelTitleEdit: {},
  Close: {},
});
export type Event = typeof Message.Type;

// Formats the compact live sync status shown in the header pill and settings.
function describeSyncStatus(state: State): string {
  if (state.syncState === "synced") {
    if (state.syncPeerCount >= MIN_MULTI_PEER_COUNT) {
      return `${SYNC_LABEL_SYNCED}${SYNC_SEPARATOR}${state.syncPeerCount}${SYNC_PEERS_SUFFIX}`;
    }
    return SYNC_LABEL_SYNCED;
  }

  if (state.syncState === "offline") {
    if (state.syncPendingCount > 0) {
      return `${SYNC_LABEL_OFFLINE}${SYNC_SEPARATOR}${state.syncPendingCount}${SYNC_PENDING_SUFFIX}`;
    }
    return SYNC_LABEL_OFFLINE;
  }

  if (state.syncState === "error") {
    return SYNC_LABEL_ERROR;
  }

  return SYNC_LABEL_SYNCING;
}

// Child models own local editing state; the browser host persists validated batches.
export const App = Html.component({
  name: "Waybook",
  props: State,
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, message) => $.set(null).emit(message),
  view: (h) => {
    const s = h.props;
    const isReadOnly = s.readOnlySource !== "";
    const trip = s.readOnlyTrip ?? s.trips.find((t) => t.id === s.id);
    const isEmptyTrip = Boolean(trip && trip.days.length === 0 && trip.entries.length === 0);
    const mapped = trip && mapTrip(trip, s.flights);
    const hasFlights =
      Boolean(trip) && (mapped !== trip || trip!.entries.some((e) => e.mode === "flight"));
    const drawerOpen = Boolean(s.entry && s.draftTrip && s.dialog === "editor");
    const offlineReady = Boolean(
      trip &&
      s.offlineMapStatus !== null &&
      s.offlineMapStatus.tripId === trip.id &&
      s.offlineMapStatus.cachedTiles > 0,
    );
    const proposalCount = trip?.proposals?.length ?? 0;
    const canUndoAgent = Boolean(
      s.historyGraph && Object.values(s.historyGraph.nodes).some((node) => node.author === "agent"),
    );
    const mobileMapCards: MobileMapCard[] =
      trip && mapped && s.mobileTab === "map"
        ? (() => {
            const projection = buildMapProjection(mapped, {
              scopeId: s.scopeId,
              showFlights: s.flights,
            });
            const dayLabels = computeDayLabels(trip);
            const clusters =
              s.scopeId === "" ? buildOverviewCityClusters(trip, projection.pins, dayLabels) : [];
            return buildMobileMapCards(trip, s.scopeId, clusters, projection.pins);
          })()
        : [];
    const activeMobileMapCardId =
      mobileMapCards.length === 0
        ? ""
        : mobileMapCards.some((card) => card.id === s.mobileMapCardId)
          ? s.mobileMapCardId
          : (mobileMapCards[0]?.id ?? "");
    const captureInitialDayId = trip
      ? trip.days.some((day) => day.id === s.scopeId)
        ? s.scopeId
        : defaultDayId(trip)
      : "";
    const tripDurationLabel = trip ? tripDurationSummary(trip).label : "";
    const allGaps = trip ? timelineGaps(trip) : [];
    const gapsActive = s.gapFilter === "gaps";
    const unbookedActive = s.gapFilter === "unbooked";
    const warnGapCount = allGaps.filter((gap) => gap.severity === "warn").length;
    const unbookedCount = allGaps.filter(
      (gap) => gap.kind === "unbooked-stay" || gap.kind === "unbooked-leg",
    ).length;
    const unlocatedPlaceCount = trip ? findUnlocatedTripPlaces(trip).length : 0;
    const todayIso = localTodayIso();
    const readinessRadar = trip ? computeBookingRadar(trip, todayIso) : [];
    const readinessUrgentCount = readinessRadar.filter(
      (item) => item.urgency === "overdue" || item.urgency === "urgent",
    ).length;
    const readinessOverdueCount = readinessRadar.filter(
      (item) => item.urgency === "overdue",
    ).length;
    const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
    const mastHealthCount = warnGapCount + readinessUrgentCount;
    const mastHealthHasAlert = warnGapCount > 0 || readinessOverdueCount > 0;
    const mastHealthTitleParts: string[] = [];
    if (readinessUrgentCount > 0) {
      mastHealthTitleParts.push(plural(readinessUrgentCount, "urgent booking window"));
    }
    if (warnGapCount > 0) {
      mastHealthTitleParts.push(plural(warnGapCount, "plan gap"));
    }
    if (unbookedCount > 0) {
      mastHealthTitleParts.push(`${unbookedCount} unbooked`);
    }
    const mastHealthTitle =
      mastHealthTitleParts.length > 0
        ? `Prep & health — ${mastHealthTitleParts.join(" · ")}`
        : "Booking radar, pre-trip tasks, packing list, and reality check";
    const hasMastMenuItems = !isReadOnly || warnGapCount > 0 || unbookedCount > 0 || !isEmptyTrip;
    const activeDetourSlot = s.detourSlots[s.activeDetourIndex] ?? null;
    const signedDays = (days: number) =>
      `${days < 0 ? SIGN_NEGATIVE : SIGN_POSITIVE}${Math.abs(days)}${DAY_SHORT_SUFFIX}`;
    const signedKm = (km: number) =>
      `${km < 0 ? SIGN_NEGATIVE : SIGN_POSITIVE}${formatDistance(Math.abs(km))}`;
    const signedMin = (min: number) =>
      `${min < 0 ? SIGN_NEGATIVE : SIGN_POSITIVE}${formatDurationMin(Math.abs(min))}`;
    const branchPreview = s.routeBranchPreview;
    const branchPolyline = branchPreview !== null ? branchPreview.polyline : [];
    const branchStopNodes = branchPolyline.filter((node) => node.kind === "stop");
    const branchFirstNode = branchPolyline[0];
    const branchLastNode = branchPolyline[branchPolyline.length - 1];
    const branchFirstStop = branchStopNodes[0] ?? branchFirstNode;
    const branchStopsLabel = branchStopNodes.map((node) => node.label).join(ROUTE_ARROW);
    const branchDetourPreview =
      branchPreview !== null &&
      branchPolyline.length >= MIN_BRANCH_POLYLINE_POINTS &&
      branchFirstNode !== undefined &&
      branchLastNode !== undefined &&
      branchFirstStop !== undefined
        ? {
            fromLat: branchFirstNode.lat,
            fromLon: branchFirstNode.lon,
            toLat: branchLastNode.lat,
            toLon: branchLastNode.lon,
            lat: branchFirstStop.lat,
            lon: branchFirstStop.lon,
            label: branchStopsLabel !== "" ? branchStopsLabel : branchPreview.fromLabel,
            delta: [
              signedDays(branchPreview.netDays),
              signedKm(branchPreview.netKm),
              signedMin(branchPreview.netTrainMin),
            ].join(DELTA_SEPARATOR),
            waypoints: branchPolyline,
          }
        : null;
    const detourPreview =
      branchDetourPreview ??
      (activeDetourSlot
        ? {
            fromLat: activeDetourSlot.fromLat,
            fromLon: activeDetourSlot.fromLon,
            toLat: activeDetourSlot.toLat,
            toLon: activeDetourSlot.toLon,
            lat: activeDetourSlot.candidateLat,
            lon: activeDetourSlot.candidateLon,
            label: activeDetourSlot.candidateName,
            delta: `${signedKm(activeDetourSlot.addedKm)}${DELTA_SEPARATOR}${signedMin(activeDetourSlot.addedTrainMin)}`,
          }
        : null);
    const headNode = s.historyGraph ? s.historyGraph.nodes[s.historyGraph.headId] : undefined;
    const mainBranchNodeId = s.historyGraph
      ? s.historyGraph.branches[s.historyGraph.mainBranch]
      : undefined;
    const activeBranchName = headNode?.branch ?? "";
    const showBranchBanner =
      s.historyGraph !== null &&
      headNode !== undefined &&
      mainBranchNodeId !== undefined &&
      activeBranchName !== "" &&
      activeBranchName !== s.historyGraph.mainBranch;
    const syncStatusLabel = describeSyncStatus(s);
    const syncStatusDetail =
      s.syncError !== ""
        ? `${syncStatusLabel}${SYNC_DETAIL_SEPARATOR}${s.syncError}`
        : syncStatusLabel;
    const syncSettingsError = s.syncError !== "" ? s.syncError : s.error;

    const icon = (path: string, size = 16) =>
      h.svg
        .attrs({
          width: String(size),
          height: String(size),
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": "1.7",
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        })
        .children(h.path.attr("d", path));

    const button = (label: string, message: Event, primary = false, disabled = false) =>
      h.button
        .attr("type", "button")
        .class(primary ? "wb-btn wb-btn--primary" : "wb-btn")
        .disabled(s.busy || disabled)
        .on("click", message)
        .children(label);

    const tool = (label: string, path: string, msg: Event, disabled = false) =>
      h.button
        .attr("type", "button")
        .class("wb-icon-btn")
        .attr("aria-label", label)
        .attr("title", label)
        .disabled(s.busy || disabled)
        .on("click", msg)
        .children(icon(path));

    const errorBanner =
      s.error !== "" && h.p.class("wb-error").attr("role", "alert").children(s.error);

    const closeBtn = button("Cancel", Message.Close());
    const modal = h.dialog
      .modal(true)
      .attr("tabindex", "-1")
      .attr("autofocus", "")
      .on("cancel", Message.Close());
    const modalHeader = (title: string) =>
      h.header
        .class("wb-dialog-head")
        .children(
          h.h2(title),
          h.button
            .attr("type", "button")
            .class("wb-dialog-close")
            .attr("aria-label", "Close")
            .attr("title", "Close (Esc)")
            .on("click", Message.Close())
            .children(icon("M6 6l12 12M18 6 6 18", 16)),
        );

    const mapEvents = {
      Select: ({ id }: { id: string }) => Message.Select({ id }),
      Locate: ({ lat, lon }: { lat: number; lon: number }) => Message.Locate({ lat, lon }),
      DropPing: ({ lat, lon }: { lat: number; lon: number }) => Message.StartDropPing({ lat, lon }),
      SelectPing: ({ id }: { id: string }) => Message.SelectPing({ id }),
      CursorMove: ({ lat, lon }: { lat: number; lon: number }) => Message.CursorMove({ lat, lon }),
      UserPan: () => Message.UserPan(),
      FocusPeer: ({ clientId }: { clientId: string }) => Message.ToggleFollowPeer({ clientId }),
    };
    const followingPeer =
      s.followingClientId !== ""
        ? (s.livePeers.find((peer) => peer.clientId === s.followingClientId) ?? null)
        : null;

    const storageSafety =
      s.storagePersisted === null
        ? null
        : describeStorageSafety({
            persisted: s.storagePersisted,
            userAgent: typeof navigator === "undefined" ? "" : navigator.userAgent,
            platform: typeof navigator === "undefined" ? "" : navigator.platform,
            maxTouchPoints: typeof navigator === "undefined" ? 0 : navigator.maxTouchPoints,
            standalone:
              typeof window !== "undefined" &&
              (window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
                Boolean((navigator as Navigator & { standalone?: boolean })?.standalone)),
          });
    const storageLabel =
      storageSafety !== null
        ? storageSafety.level === "best-effort"
          ? "Saved on this device"
          : storageSafety.shortLabel
        : "Saved on this device";
    const storageTitle =
      storageSafety !== null
        ? storageSafety.level === "best-effort"
          ? "Saved locally in this browser. Works offline — export backups anytime or turn on sharing to sync across devices."
          : storageSafety.advice
        : "Saved locally in this browser";
    const storageSummary =
      storageSafety !== null
        ? storageSafety.level === "warn-safari-tab"
          ? `${storageSafety.shortLabel} · add to Home Screen or export`
          : storageSafety.level === "persisted"
            ? storageSafety.shortLabel
            : "Saved locally · Works offline · Export backups anytime"
        : "Saved locally · Works offline";
    const baseCurrency = (s.currency || trip?.currency || "").trim().toUpperCase();
    const availableFxCurrencies = COMMON_CURRENCIES.filter(
      (code) => code !== baseCurrency && !s.fxRows.some((row) => row.code === code),
    );

    const syncTone = resolveMobileSyncTone(
      s.syncEnabled,
      s.syncState,
      s.syncPendingCount,
      s.syncPeerCount,
    );
    const activeRailTab =
      s.dialog === "maybe" ? "remixes" : s.mode === "travel" ? "today" : s.railTab;
    const dayLabelsMap = trip ? computeDayLabels(trip) : null;
    const tripDaysForArc = trip ? trip.days.filter((day) => day.kind !== "bucket") : [];
    const dayArcItems = trip && dayLabelsMap ? buildDayArcItems(trip, dayLabelsMap) : [];
    const dayJumpMany = tripDaysForArc.length >= DAY_JUMP_POPOVER_THRESHOLD;
    const showDayJumpFilter = shouldShowDayJumpFilter(tripDaysForArc.length);
    const activeArcDayId = s.scopeId !== "" ? s.scopeId : s.scrollDayId;
    const filteredDayArcItems =
      s.dayJumpOpen && trip ? filterDayArcItems(dayArcItems, s.dayJumpQuery) : [];
    const clampedDayJumpIndex = clampDayJumpIndex(s.dayJumpActiveIndex, filteredDayArcItems.length);
    const renderDayJumpPopover = () => {
      if (!s.dayJumpOpen || !trip || !dayLabelsMap) {
        return null;
      }
      const groups = groupDayJumpItems(
        tripDaysForArc,
        filteredDayArcItems,
        dayLabelsMap,
        s.dayJumpQuery,
      );
      const flatIndexByDayId = new Map<string, number>();
      filteredDayArcItems.forEach((item, idx) => {
        flatIndexByDayId.set(item.dayId, idx);
      });
      const showAllOption = s.scopeId !== "" && s.dayJumpQuery.trim() === "";
      return h.div.class("wb-arc-jump-layer").children(
        h.div
          .class("wb-arc-jump-scrim")
          .attr("aria-hidden", "true")
          .on("click", Message.ToggleDayJump({ open: false })),
        h.div
          .class("wb-arc-jump-popover")
          .attrs({
            role: "dialog",
            "aria-label": "Jump to any day",
          })
          .children(
            h.div.class("wb-arc-jump-head").children(
              h.span.class("wb-arc-jump-title").children(`All days (${tripDaysForArc.length})`),
              h.button
                .attr("type", "button")
                .class("wb-arc-jump-close")
                .attr("aria-label", "Close day jump menu")
                .on("click", Message.ToggleDayJump({ open: false }))
                .children(icon("M18 6L6 18M6 6l12 12", 14)),
            ),
            showDayJumpFilter &&
              h.div.class("wb-arc-jump-search").children(
                icon("M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35", 14),
                h.input
                  .attr("type", "text")
                  .class("wb-arc-jump-input")
                  .attr("placeholder", "Jump to day or city…")
                  .attr("aria-label", "Filter days")
                  .attr("autocomplete", "off")
                  .attr("spellcheck", "false")
                  .value(s.dayJumpQuery)
                  .on("input", ({ value }) => Message.DayJumpQuery({ value }))
                  .on(
                    "keydown",
                    (payload) => {
                      if (payload.composing) {
                        return undefined;
                      }
                      if (
                        payload.key === "ArrowDown" ||
                        payload.key === "ArrowUp" ||
                        payload.key === "Home" ||
                        payload.key === "End" ||
                        payload.key === "Enter" ||
                        payload.key === "Escape"
                      ) {
                        return Message.DayJumpKey({ key: payload.key });
                      }
                      return undefined;
                    },
                    { preventDefault: true },
                  ),
              ),
            h.div
              .class("wb-arc-jump-list")
              .attrs({ role: "listbox", "aria-label": "Trip days" })
              .children(
                showAllOption &&
                  h.button
                    .key("jump:all-days")
                    .attr("type", "button")
                    .class("wb-arc-jump-row wb-arc-jump-row--all")
                    .attr("role", "option")
                    .attr("aria-selected", "false")
                    .on("click", Message.SelectDayJump({ dayId: "" }))
                    .children(
                      h.span.class("wb-arc-jump-num").children("All"),
                      h.span.class("wb-arc-jump-name").children("Full trip overview"),
                    ),
                filteredDayArcItems.length === 0
                  ? h.p
                      .class("wb-arc-jump-empty")
                      .attr("role", "status")
                      .children(`No days match “${s.dayJumpQuery.trim()}”`)
                  : groups.map((group) =>
                      h.div
                        .key(`jump-group:${group.key}`)
                        .class("wb-arc-jump-group")
                        .children(
                          group.city !== "" &&
                            h.div
                              .class("wb-arc-jump-group-head")
                              .children(
                                h.span.class("wb-arc-jump-group-city").children(group.city),
                                group.rangeLabel !== "" &&
                                  h.span
                                    .class("wb-arc-jump-group-range")
                                    .children(group.rangeLabel),
                              ),
                          group.items.map((item) => {
                            const flatIndex = flatIndexByDayId.get(item.dayId) ?? 0;
                            const isActive = activeArcDayId === item.dayId;
                            const isHighlighted =
                              showDayJumpFilter && flatIndex === clampedDayJumpIndex;
                            return h.button
                              .key(`jump-item:${item.dayId}`)
                              .attr("type", "button")
                              .attr("role", "option")
                              .attr("aria-selected", isActive ? "true" : "false")
                              .class(
                                "wb-arc-jump-row",
                                isActive && "is-active",
                                isHighlighted && "is-highlighted",
                              )
                              .on("click", Message.SelectDayJump({ dayId: item.dayId }))
                              .children(
                                h.span
                                  .class("wb-arc-jump-num", item.kind === "transit" && "is-transit")
                                  .children(item.numText),
                                h.span.class("wb-arc-jump-name").children(item.title),
                                h.span
                                  .class("wb-arc-jump-meta")
                                  .children(
                                    item.dateLabel !== "" &&
                                      h.span.class("wb-arc-jump-date").children(item.dateLabel),
                                    item.hasBooked &&
                                      h.span
                                        .class("wb-arc-dot")
                                        .attr("title", "Has booked item")
                                        .attr("aria-hidden", "true"),
                                  ),
                              );
                          }),
                        ),
                    ),
              ),
          ),
      );
    };
    const ideaEntries = trip
      ? trip.entries.filter((entry) => {
          if (entry.dayId === undefined) {
            return true;
          }
          const parentDay = trip.days.find((day) => day.id === entry.dayId);
          return entry.isIdea === true || parentDay?.kind === "bucket";
        })
      : [];
    const looseIdeas = ideaEntries.filter((entry) => entry.dayId === undefined);
    const bucketDays = trip ? trip.days.filter((day) => day.kind === "bucket") : [];
    const dayIdeas = ideaEntries.filter((entry) => {
      if (entry.dayId === undefined) {
        return false;
      }
      const parentDay = trip?.days.find((day) => day.id === entry.dayId);
      return parentDay?.kind !== "bucket" && entry.isIdea === true;
    });
    const pings = trip?.pings ?? [];
    const unelevatedPings = pings.filter((ping) => ping.elevatedEntryId === undefined);
    const elevatedPings = pings.filter((ping) => ping.elevatedEntryId !== undefined);
    const activePing =
      s.activePingId !== "" ? (pings.find((ping) => ping.id === s.activePingId) ?? null) : null;
    const formatPingTime = (iso: string): string => {
      const parsed = Date.parse(iso);
      if (!Number.isFinite(parsed)) {
        return "";
      }
      return new Date(parsed).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    };
    const headerFormula = trip
      ? computeSpendFormula(trip, {
          includeIdeas: s.formulaIncludeIdeas,
          splitPercent: s.formulaSplitPercent,
          displayCurrency: s.formulaDisplayCurrency,
        })
      : null;
    const budgetTotalMinor = headerFormula?.totalMinor ?? 0;
    const headerTotalLabel =
      headerFormula !== null && headerFormula.totalMinor > 0
        ? headerFormula.splitPercent < 100
          ? `${formatMoneyShort(headerFormula.perPersonMinor, headerFormula.currency)} / ${headerFormula.splitPercent}%`
          : formatMoneyShort(headerFormula.totalMinor, headerFormula.currency)
        : "";
    const activeProposalPreview =
      trip && s.previewProposalId !== ""
        ? (trip.proposals?.find((proposal) => proposal.id === s.previewProposalId) ?? null)
        : null;
    const isRemixPreview =
      activeDetourSlot !== null || branchPreview !== null || activeProposalPreview !== null;
    const activeLensResult =
      trip && s.activeLens !== null
        ? evaluateLens(trip, s.activeLens, {
            activeDayId: s.scrollDayId !== "" ? s.scrollDayId : s.scopeId,
            includeIdeas: s.formulaIncludeIdeas,
          })
        : null;
    const showMobileMapCarousel =
      s.mobileTab === "map" &&
      (s.scopeId !== "" || s.selectedId !== "") &&
      s.activePingId === "" &&
      s.pingDraft === null &&
      mobileMapCards.length > 0;
    const activeMobileNavTab: MobileNavTabId =
      s.mobileTab === "map"
        ? "map"
        : s.mobileTab === "today" || activeRailTab === "today"
          ? "today"
          : activeRailTab === "ideas"
            ? "ideas"
            : activeRailTab === "pings"
              ? "pings"
              : "days";
    const sheetTitle =
      activeRailTab === "ideas"
        ? "Ideas"
        : activeRailTab === "pings"
          ? "Pings"
          : activeRailTab === "remixes"
            ? "Remixes"
            : activeRailTab === "today"
              ? "Today"
              : "Itinerary";
    const sheetDetentClass =
      s.sheetDetent === "expand"
        ? "is-expanded"
        : s.sheetDetent === "peek"
          ? "is-peek"
          : "is-default";
    const renderMastMenuDropdown = () =>
      s.mastMenuOpen &&
      h.div
        .class("wb-mast-menu")
        .attrs({
          id: "wb-mast-menu",
          role: "menu",
          "aria-label": "Trip actions",
        })
        .children(
          !isReadOnly &&
            h.button
              .attr("type", "button")
              .class("wb-mast-menu__item wb-maybe-btn-menu")
              .attr("role", "menuitem")
              .on("click", Message.MastMenuAction({ action: "maybe" }))
              .children("Try a city"),
          !isReadOnly &&
            h.button
              .attr("type", "button")
              .class("wb-mast-menu__item")
              .attr("role", "menuitem")
              .on("click", Message.MastMenuAction({ action: "import" }))
              .children("Import / Paste"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item")
            .attr("role", "menuitem")
            .on("click", Message.MastMenuAction({ action: "budget" }))
            .children("Budget & Group Split"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item")
            .attr("role", "menuitem")
            .on("click", Message.OpenReadiness({ tab: "radar" }))
            .children(mastHealthCount > 0 ? `Prep & Health · ${mastHealthCount}` : "Prep & Health"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item")
            .attr("role", "menuitem")
            .on("click", Message.History())
            .children("History & Branches"),
          (warnGapCount > 0 || unbookedCount > 0) &&
            h.div.class("wb-mast-menu__sep").attr("role", "separator"),
          warnGapCount > 0 &&
            h.button
              .attr("type", "button")
              .class("wb-mast-menu__item", gapsActive && "is-active")
              .attrs({
                role: "menuitemcheckbox",
                "aria-checked": gapsActive ? "true" : "false",
              })
              .on("click", Message.MastMenuAction({ action: "gaps" }))
              .children(
                h.span(`Filter: Gaps (${warnGapCount})`),
                gapsActive &&
                  h.span.class("wb-mast-menu__check").attr("aria-hidden", "true").children("✓"),
              ),
          unbookedCount > 0 &&
            h.button
              .attr("type", "button")
              .class("wb-mast-menu__item", unbookedActive && "is-active")
              .attrs({
                role: "menuitemcheckbox",
                "aria-checked": unbookedActive ? "true" : "false",
              })
              .on("click", Message.MastMenuAction({ action: "unbooked" }))
              .children(
                h.span(`Filter: Unbooked (${unbookedCount})`),
                unbookedActive &&
                  h.span.class("wb-mast-menu__check").attr("aria-hidden", "true").children("✓"),
              ),
          !isReadOnly && h.div.class("wb-mast-menu__sep").attr("role", "separator"),
          !isReadOnly &&
            h.button
              .attr("type", "button")
              .class("wb-mast-menu__item")
              .attr("role", "menuitem")
              .on("click", Message.MastMenuAction({ action: "settings" }))
              .children("Trip settings"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item wb-mobile-only")
            .attr("role", "menuitem")
            .on("click", Message.Commands())
            .children("Commands (⌘K)"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item wb-mobile-only")
            .attr("role", "menuitem")
            .on("click", Message.Agent())
            .children(s.bridgeConnected ? "AI Agent · Live" : "AI Agent"),
          h.button
            .attr("type", "button")
            .class("wb-mast-menu__item wb-mobile-only")
            .attr("role", "menuitem")
            .on("click", Message.MobileToggleOverflow({ open: true }))
            .children("All tools & export…"),
        );

    const renderLensCard = () => {
      if (!trip) {
        return null;
      }
      if (s.lensPickerOpen && activeLensResult === null) {
        return h.div
          .class("wb-lens-card is-visible")
          .attrs({ role: "region", "aria-label": "Choose a lens" })
          .children(
            h.div.class("wb-lens-head").children(
              h.span.class("wb-lens-title").children("Summon a disposable lens"),
              h.button
                .attr("type", "button")
                .class("wb-lens-btn")
                .on("click", Message.ToggleLensPicker({ open: false }))
                .children("Close"),
            ),
            h.div.class("wb-lens-preset-grid").children(
              LENS_PRESETS.map((preset) =>
                h.button
                  .key(preset.id)
                  .attr("type", "button")
                  .class("wb-lens-preset-chip")
                  .on("click", Message.OpenLens({ preset: preset.id as LensPresetId }))
                  .children(preset.title),
              ),
            ),
          );
      }
      if (activeLensResult === null) {
        return null;
      }
      const cfg = activeLensResult.config;
      const isKept = cfg.kept === true;
      const currentSplitPct = Math.round((cfg.splitRatio ?? 0.5) * 100);
      const currentMaxMajor = Math.round(
        (cfg.maxCostMinor ?? 2500) / 10 ** currencyDigits(trip.currency),
      );
      return h.div
        .class("wb-lens-card is-visible", isKept && "is-kept")
        .attrs({ role: "region", "aria-label": `${activeLensResult.title} lens` })
        .children(
          h.div
            .class("wb-lens-head")
            .children(
              h.span
                .class("wb-lens-title")
                .children(
                  h.span.class("wb-lens-tag").children(activeLensResult.tag),
                  h.span(activeLensResult.title),
                ),
              h.span.class("wb-lens-summary").children(activeLensResult.summary),
            ),
          s.lensPickerOpen &&
            h.div.class("wb-lens-preset-grid").children(
              LENS_PRESETS.map((preset) =>
                h.button
                  .key(preset.id)
                  .attr("type", "button")
                  .class("wb-lens-preset-chip", cfg.preset === preset.id && "is-active")
                  .on("click", Message.OpenLens({ preset: preset.id as LensPresetId }))
                  .children(preset.title),
              ),
            ),
          s.lensTweakOpen &&
            h.div.class("wb-lens-tweak").children(
              cfg.preset === "search" &&
                h.input
                  .attr("type", "text")
                  .class("wb-lens-input")
                  .attr("placeholder", "Filter by title, note, place, or day…")
                  .attr("aria-label", "Lens keyword")
                  .value(cfg.keyword ?? "")
                  .on("input", ({ value }) => Message.UpdateLens({ keyword: value })),
              cfg.preset === "under-budget" &&
                h.div.class("wb-lens-tweak-row").children(
                  [15, 25, 50, 100].map((units) => {
                    const minor = units * 10 ** currencyDigits(trip.currency);
                    return h.button
                      .key(`ub:${units}`)
                      .attr("type", "button")
                      .class("wb-pop-chip", currentMaxMajor === units && "is-active")
                      .on("click", Message.UpdateLens({ maxCostMinor: minor }))
                      .children(`≤ ${units} ${trip.currency}`);
                  }),
                  h.input
                    .attr("type", "number")
                    .class("wb-lens-num")
                    .attr("min", "1")
                    .attr("aria-label", "Max cost")
                    .value(String(currentMaxMajor))
                    .on("input", ({ value }) => {
                      const n = Number(value);
                      if (Number.isFinite(n) && n > 0) {
                        return Message.UpdateLens({
                          maxCostMinor: Math.round(n * 10 ** currencyDigits(trip.currency)),
                        });
                      }
                      return undefined;
                    }),
                ),
              cfg.preset === "nearby-ideas" &&
                h.div.class("wb-lens-tweak-row").children(
                  [1, 3, 5, 10].map((km) =>
                    h.button
                      .key(`km:${km}`)
                      .attr("type", "button")
                      .class("wb-pop-chip", (cfg.maxDistanceKm ?? 3) === km && "is-active")
                      .on("click", Message.UpdateLens({ maxDistanceKm: km }))
                      .children(`${km} km`),
                  ),
                ),
              cfg.preset === "split" &&
                h.div.class("wb-lens-tweak-row").children(
                  [50, 60, 70].map((pct) =>
                    h.button
                      .key(`sp:${pct}`)
                      .attr("type", "button")
                      .class("wb-pop-chip", currentSplitPct === pct && "is-active")
                      .on("click", Message.UpdateLens({ splitRatio: pct / 100 }))
                      .children(`${pct}/${100 - pct}`),
                  ),
                  h.input
                    .attr("type", "number")
                    .class("wb-lens-num")
                    .attr("min", "5")
                    .attr("max", "95")
                    .attr("aria-label", "First traveler split percent")
                    .value(String(currentSplitPct))
                    .on("input", ({ value }) => {
                      const n = Number(value);
                      if (Number.isFinite(n) && n >= 5 && n <= 95) {
                        return Message.UpdateLens({ splitRatio: n / 100 });
                      }
                      return undefined;
                    }),
                ),
              (cfg.preset === "unbooked" || cfg.preset === "gaps") &&
                h.div.class("wb-lens-tweak-row").children(
                  LENS_PRESETS.map((preset) =>
                    h.button
                      .key(`sw:${preset.id}`)
                      .attr("type", "button")
                      .class("wb-pop-chip", cfg.preset === preset.id && "is-active")
                      .on("click", Message.OpenLens({ preset: preset.id as LensPresetId }))
                      .children(preset.tag),
                  ),
                ),
            ),
          activeLensResult.splitRows !== undefined
            ? h.div.class("wb-lens-rows").children(
                activeLensResult.splitRows.map((row) =>
                  h.div
                    .key(row.label)
                    .class("wb-lens-row")
                    .children(
                      h.span(`${row.label} (${row.sharePercent}%)`),
                      h.span.class("wb-mono").children(row.formatted),
                    ),
                ),
              )
            : activeLensResult.items.length > 0 &&
                h.div.class("wb-lens-rows").children(
                  activeLensResult.items.map((item) =>
                    h.button
                      .key(item.id)
                      .attr("type", "button")
                      .class("wb-lens-row wb-lens-row--btn")
                      .on(
                        "click",
                        item.entryId !== undefined
                          ? Message.Select({ id: item.entryId })
                          : item.dayId !== undefined
                            ? Message.Scope({ id: item.dayId })
                            : Message.ToggleLensTweak(),
                      )
                      .children(
                        h.span
                          .class("wb-lens-row-main")
                          .children(
                            h.span.class("wb-lens-row-title").children(item.title),
                            h.span.class("wb-lens-row-sub").children(item.detail),
                          ),
                        item.badge !== undefined &&
                          h.span
                            .class(
                              "wb-lens-badge",
                              item.tone === "warn" && "is-warn",
                              item.tone === "ok" && "is-ok",
                            )
                            .children(item.badge),
                      ),
                  ),
                ),
          h.div.class("wb-lens-foot").children(
            h.button
              .attr("type", "button")
              .class("wb-lens-btn", isKept && "is-primary")
              .on("click", Message.ToggleKeepLens())
              .children(isKept ? "Kept ✓" : "Keep"),
            h.button
              .attr("type", "button")
              .class("wb-lens-btn", s.lensTweakOpen && "is-active")
              .on("click", Message.ToggleLensTweak())
              .children("Tweak"),
            h.button
              .attr("type", "button")
              .class("wb-lens-btn")
              .on("click", Message.DismissLens())
              .children("Dismiss"),
          ),
        );
    };

    const renderRemixPreviewBanner = () => {
      if (!trip || !isRemixPreview) {
        return null;
      }
      let eyebrow = "Remix preview";
      let title = "";
      let note = "";
      const deltaParts: string[] = [];
      let warningLines: string[] = [];

      if (activeProposalPreview !== null) {
        eyebrow = "Agent preview";
        title = activeProposalPreview.title;
        note =
          activeProposalPreview.rationale || `Proposed by ${activeProposalPreview.authorLabel}`;
        deltaParts.push(`${activeProposalPreview.actions.length} actions`);
      } else if (branchPreview !== null) {
        eyebrow = "Remix preview";
        title = `Alt route: ${branchPreview.fromLabel} → ${branchPreview.rejoinLabel}`;
        note = `Replacing ${branchPreview.removedDays} day${branchPreview.removedDays === 1 ? "" : "s"} with ${branchPreview.addedDays} preview day${branchPreview.addedDays === 1 ? "" : "s"}`;
        deltaParts.push(
          `${branchPreview.netDays >= 0 ? SIGN_POSITIVE : SIGN_NEGATIVE}${Math.abs(branchPreview.netDays)}d`,
        );
        deltaParts.push(
          `${branchPreview.netKm >= 0 ? SIGN_POSITIVE : SIGN_NEGATIVE}${formatDistance(Math.abs(branchPreview.netKm))}`,
        );
        deltaParts.push(
          `${branchPreview.netTrainMin >= 0 ? SIGN_POSITIVE : SIGN_NEGATIVE}${formatDurationMin(Math.abs(branchPreview.netTrainMin))}`,
        );
        warningLines = [...branchPreview.bookedAnchorWarnings];
      } else if (activeDetourSlot !== null) {
        eyebrow = "Remix preview";
        title = `Detour: ${activeDetourSlot.candidateName}`;
        note = `${activeDetourSlot.fromLabel} → ${activeDetourSlot.candidateName} → ${activeDetourSlot.toLabel}`;
        deltaParts.push(
          `${activeDetourSlot.addedKm >= 0 ? SIGN_POSITIVE : SIGN_NEGATIVE}${formatDistance(Math.abs(activeDetourSlot.addedKm))}`,
        );
        deltaParts.push(
          `${SIGN_POSITIVE}${activeDetourSlot.suggestedNights} night${activeDetourSlot.suggestedNights === 1 ? "" : "s"}`,
        );
        deltaParts.push(
          `${activeDetourSlot.addedTrainMin >= 0 ? SIGN_POSITIVE : SIGN_NEGATIVE}${formatDurationMin(Math.abs(activeDetourSlot.addedTrainMin))}`,
        );
        warningLines = [...activeDetourSlot.bookedAnchorWarnings];
      }

      const checkedCount = s.previewChecklist.filter((item) => item.checked).length;
      const canApply = s.previewChecklist.length === 0 || checkedCount > 0;

      return h.div
        .class("wb-remix-preview-banner")
        .attrs({ role: "region", "aria-label": title || "Remix preview" })
        .children(
          h.div
            .class("wb-rpb-top")
            .children(
              h.span.class("wb-rpb-eyebrow").children(eyebrow),
              h.span.class("wb-rpb-title").children(title),
              note !== "" && h.span.class("wb-rpb-note").children(note),
              deltaParts.length > 0 &&
                h.span.class("wb-rpb-delta").children(deltaParts.join(DELTA_SEPARATOR)),
              warningLines.length > 0 &&
                h.span.class("wb-rpb-warn").children(warningLines.slice(0, 2).join(" · ")),
            ),
          s.previewChecklist.length > 1 &&
            h.div.class("wb-rpb-checks").children(
              s.previewChecklist.map((item) =>
                h.label
                  .key(item.id)
                  .class("wb-rpb-check")
                  .children(
                    h.span.class("wb-rpb-check-left").children(
                      h.input
                        .attr("type", "checkbox")
                        .checked(item.checked)
                        .on("change", ({ checked }) =>
                          Message.TogglePreviewItem({ id: item.id, checked }),
                        ),
                      h.span(item.label),
                    ),
                    item.detail !== undefined &&
                      h.span.class("wb-rpb-check-delta").children(item.detail),
                  ),
              ),
            ),
          h.div.class("wb-rpb-actions").children(
            h.button
              .attr("type", "button")
              .class("wb-btn-remix-apply")
              .disabled(s.busy || !canApply)
              .on("click", Message.ApplyPreviewSelected())
              .children(
                s.previewChecklist.length > 1 ? `Apply selected (${checkedCount})` : "Apply",
              ),
            h.button
              .attr("type", "button")
              .class("wb-pill-btn-ghost")
              .disabled(s.busy || !canApply)
              .on("click", Message.KeepPreviewAsCopy())
              .children("Keep as my copy"),
            h.button
              .attr("type", "button")
              .class("wb-pill-btn-ghost")
              .disabled(s.busy)
              .on("click", Message.ExitPreview())
              .children("Exit preview"),
          ),
        );
    };

    const renderFormulaPopover = () => {
      if (!trip || s.formulaTarget === null) {
        return null;
      }
      const formula = computeSpendFormula(trip, {
        ...(s.formulaTarget.scope === "day" && s.formulaTarget.dayId !== undefined
          ? { dayId: s.formulaTarget.dayId }
          : {}),
        includeIdeas: s.formulaIncludeIdeas,
        splitPercent: s.formulaSplitPercent,
        displayCurrency: s.formulaDisplayCurrency,
      });
      const currencyChoices = availableFormulaCurrencies(trip);
      const isCustomSplit = ![100, 50, 60].includes(formula.splitPercent);
      return h.div.class("wb-formula-layer").children(
        h.div
          .class("wb-formula-backdrop")
          .attr("aria-hidden", "true")
          .on("click", Message.CloseFormula()),
        h.div
          .class("wb-formula-popover is-open")
          .attrs({ role: "dialog", "aria-label": `${formula.scopeLabel} formula` })
          .children(
            h.div
              .class("wb-pop-label")
              .children(
                h.span(`${formula.scopeLabel} formula`),
                h.button
                  .attr("type", "button")
                  .class("wb-lens-btn")
                  .attr("aria-label", "Close formula inspector")
                  .on("click", Message.CloseFormula())
                  .children("×"),
              ),
            h.div
              .class("wb-formula-headline")
              .children(
                h.span
                  .class("wb-formula-total")
                  .children(formatMoneyShort(formula.totalMinor, formula.currency)),
                formula.splitPercent < 100 &&
                  h.span
                    .class("wb-formula-per-person")
                    .children(
                      `${formatMoneyShort(formula.perPersonMinor, formula.currency)} (${formula.splitPercent}%)`,
                    ),
              ),
            h.div.class("wb-formula-expr").children(formula.expression),
            formula.nativeLines.length > 0 &&
              h.div
                .class("wb-formula-native")
                .children(
                  `Native: ${formula.nativeLines.map((line) => line.formatted).join(" · ")}`,
                ),
            formula.missingCurrencies.length > 0 &&
              h.div
                .class("wb-formula-warn")
                .children(`Missing FX rate for ${formula.missingCurrencies.join(", ")}`),
            h.label.class("wb-formula-check").children(
              h.input
                .attr("type", "checkbox")
                .checked(s.formulaIncludeIdeas)
                .on("change", ({ checked }) => Message.SetFormulaIncludeIdeas({ checked })),
              h.span("Include ideas in total"),
            ),
            h.div.class("wb-pop-label").children(h.span("Cost split")),
            h.div.class("wb-pop-seg").children(
              [
                { label: "Solo", pct: 100 },
                { label: "50/50", pct: 50 },
                { label: "60/40", pct: 60 },
              ].map((opt) =>
                h.button
                  .key(`split:${opt.pct}`)
                  .attr("type", "button")
                  .class("wb-pop-seg-btn", formula.splitPercent === opt.pct && "is-active")
                  .on("click", Message.SetFormulaSplitPercent({ percent: opt.pct }))
                  .children(opt.label),
              ),
              h.button
                .attr("type", "button")
                .class("wb-pop-seg-btn", isCustomSplit && "is-active")
                .on(
                  "click",
                  Message.SetFormulaSplitPercent({
                    percent: isCustomSplit ? formula.splitPercent : 70,
                  }),
                )
                .children("Custom"),
            ),
            isCustomSplit &&
              h.div.class("wb-pop-row").children(
                h.span.class("wb-lens-row-sub").children("Your share %"),
                h.input
                  .attr("type", "number")
                  .class("wb-pop-input")
                  .attr("min", "1")
                  .attr("max", "100")
                  .value(String(formula.splitPercent))
                  .on("input", ({ value }) => {
                    const n = Number(value);
                    if (Number.isFinite(n) && n >= 1 && n <= 100) {
                      return Message.SetFormulaSplitPercent({ percent: Math.round(n) });
                    }
                    return undefined;
                  }),
              ),
            h.div.class("wb-pop-row").children(
              h.span.class("wb-lens-row-sub").children("Display"),
              h.select
                .class("wb-pop-select")
                .attr("aria-label", "Display currency")
                .value(formula.currency)
                .on("change", ({ value }) => Message.SetFormulaDisplayCurrency({ currency: value }))
                .children(
                  currencyChoices.map((code) =>
                    h.option
                      .key(`cur:${code}`)
                      .attr("value", code)
                      .children(code === trip.currency ? `${code} (base)` : code),
                  ),
                ),
            ),
            h.div.class("wb-pop-foot").children(
              h.button
                .attr("type", "button")
                .class("wb-formula-link")
                .on("click", Message.Settings())
                .children("Edit FX rates…"),
              h.button
                .attr("type", "button")
                .class("wb-formula-link")
                .on("click", Message.OpenBudget({ tab: "budget" }))
                .children("Full budget…"),
            ),
          ),
      );
    };

    const renderIdeasPanel = () => {
      if (!trip) {
        return null;
      }
      const schedulableDays = trip.days.filter((day) => day.kind !== "bucket");
      const renderIdeaCard = (entry: (typeof trip.entries)[number], dayChip?: string) => {
        const isSelected = s.selectedId === entry.id;
        const costLabel =
          entry.costMinor !== undefined ? formatCost(trip, entry.costMinor) : undefined;
        const placeName =
          entry.placeId !== undefined
            ? trip.places.find((p) => p.id === entry.placeId)?.name
            : undefined;
        const metaText = [dayChip, placeName, costLabel, entry.note?.slice(0, 72)]
          .filter(Boolean)
          .join(" · ");
        return h.div
          .key(`idea:${entry.id}`)
          .class("wb-idea-card", isSelected && "is-selected")
          .children(
            h.button
              .attr("type", "button")
              .class("wb-idea-card__main")
              .on("click", Message.Select({ id: entry.id }))
              .children(
                h.span.class("wb-idea-card__title").children(entry.title || "Untitled idea"),
                metaText !== "" && h.span.class("wb-idea-card__meta").children(metaText),
              ),
            h.div.class("wb-idea-card__actions").children(
              !isReadOnly &&
                schedulableDays.length > 0 &&
                h.select
                  .class("wb-idea-card__schedule")
                  .attr("aria-label", `Schedule ${entry.title || "idea"} to a day`)
                  .attr("title", "Schedule to a day")
                  .value("")
                  .on("change", ({ value }) =>
                    value === ""
                      ? undefined
                      : Message.ScheduleIdeaToDay({ entryId: entry.id, dayId: value }),
                  )
                  .children(
                    h.option.attr("value", "").children("Schedule…"),
                    ...schedulableDays.map((day, idx) => {
                      const info = dayLabelsMap?.get(day.id);
                      const label =
                        info?.chipLabel ||
                        (day.title.trim() !== "" ? day.title.trim() : `Day ${idx + 1}`);
                      return h.option.key(`sch:${day.id}`).attr("value", day.id).children(label);
                    }),
                  ),
              h.button
                .attr("type", "button")
                .class("wb-idea-card__btn")
                .attr("title", "Open full details")
                .on("click", Message.Edit({ entry }))
                .children("Details"),
            ),
          );
      };

      return h.div.class("wb-ideas-panel").children(
        !isReadOnly &&
          h.form
            .class("wb-ideas-add-form")
            .on("submit", Message.AddQuickIdea(), { preventDefault: true })
            .children(
              h.span.class("wb-ideas-add-plus").attr("aria-hidden", "true").children("+"),
              h.input
                .attr("type", "text")
                .class("wb-ideas-add-input")
                .attr("aria-label", "Add an idea")
                .attr("placeholder", "Add an idea, e.g. Saint-Martin wine bar €35…")
                .attr("autocomplete", "off")
                .value(s.ideaDraft)
                .on("input", ({ value }) => Message.IdeaDraft({ value })),
              h.button
                .attr("type", "submit")
                .class("wb-ideas-add-btn")
                .disabled(s.ideaDraft.trim() === "" || s.busy)
                .children("Add"),
            ),
        h.div.class("wb-ideas-panel__intro").children(
          h.p.children("Unscheduled spots and saved possibilities."),
          !isReadOnly &&
            h.div.class("wb-ideas-panel__cta").children(
              h.button
                .attr("type", "button")
                .class("wb-btn wb-btn--small")
                .on("click", Message.OpenPasteImport())
                .children("Import / Paste"),
              h.button
                .attr("type", "button")
                .class("wb-btn wb-btn--small")
                .on("click", Message.SetRailTab({ tab: "days" }))
                .children("View in Days"),
            ),
        ),
        ideaEntries.length === 0
          ? h.div
              .class("wb-ideas-empty")
              .children(
                h.p.children("No ideas saved yet."),
                h.p
                  .class("wb-ideas-empty__hint")
                  .children("Type above to capture a loose thought, or paste notes with Import."),
              )
          : [
              looseIdeas.length > 0 &&
                h.section.class("wb-ideas-group").children(
                  h.h3
                    .class("wb-ideas-group__title")
                    .children(`Loose thoughts · ${looseIdeas.length}`),
                  looseIdeas.map((entry) => renderIdeaCard(entry)),
                ),
              ...bucketDays.map((bucket) => {
                const items = trip.entries.filter((entry) => entry.dayId === bucket.id);
                if (items.length === 0) {
                  return null;
                }
                return h.section
                  .key(`bucket:${bucket.id}`)
                  .class("wb-ideas-group")
                  .children(
                    h.h3
                      .class("wb-ideas-group__title")
                      .children(`${bucket.title || "Ideas"} · ${items.length}`),
                    items.map((entry) => renderIdeaCard(entry, bucket.title || "Ideas")),
                  );
              }),
              dayIdeas.length > 0 &&
                h.section.class("wb-ideas-group").children(
                  h.h3.class("wb-ideas-group__title").children(`Day ideas · ${dayIdeas.length}`),
                  dayIdeas.map((entry) => {
                    const dayLabel = entry.dayId ? dayLabelsMap?.get(entry.dayId) : undefined;
                    return renderIdeaCard(entry, dayLabel?.shortLabel ?? "");
                  }),
                ),
            ],
      );
    };

    const renderPingsPanel = () => {
      if (!trip) {
        return null;
      }
      const renderPingCard = (ping: (typeof pings)[number]) => {
        const isElevated = ping.elevatedEntryId !== undefined;
        const isSelected = ping.id === s.activePingId;
        const commentCount = ping.comments.length;
        return h.article
          .key(`ping-card:${ping.id}`)
          .class("wb-ping-list-card", isElevated && "is-elevated", isSelected && "is-selected")
          .attrs({ "data-ping-card": ping.id })
          .children(
            h.button
              .attr("type", "button")
              .class("wb-ping-list-card__body")
              .on("click", Message.SelectPing({ id: ping.id }))
              .children(
                h.span
                  .class("wb-ping-list-card__top")
                  .children(
                    h.span.class("wb-ping-list-card__dot").attr("aria-hidden", "true"),
                    h.span.class("wb-ping-list-card__title").children(ping.title),
                    isElevated
                      ? h.span.class("wb-ping-list-card__badge is-elevated").children("In Ideas")
                      : commentCount > 0
                        ? h.span.class("wb-ping-list-card__badge").children(`${commentCount}`)
                        : null,
                  ),
                ping.desc && h.span.class("wb-ping-list-card__desc").children(ping.desc),
                h.span
                  .class("wb-ping-list-card__meta")
                  .children(
                    [
                      ping.author ?? "",
                      formatPingTime(ping.createdAt),
                      commentCount > 0
                        ? `${commentCount} ${commentCount === 1 ? "reply" : "replies"}`
                        : "No replies yet",
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  ),
              ),
            !isReadOnly &&
              h.div.class("wb-ping-list-card__actions").children(
                isElevated
                  ? h.button
                      .attr("type", "button")
                      .class("wb-ping-mini-btn is-elevated")
                      .on("click", Message.ViewElevatedIdea({ entryId: ping.elevatedEntryId! }))
                      .children("View in Ideas →")
                  : h.button
                      .attr("type", "button")
                      .class("wb-ping-mini-btn is-promote")
                      .disabled(s.busy)
                      .on("click", Message.ElevatePingToIdea({ id: ping.id }))
                      .children("Move to Ideas"),
                h.button
                  .attr("type", "button")
                  .class("wb-ping-mini-btn")
                  .on("click", Message.SelectPing({ id: ping.id }))
                  .children("Reply"),
              ),
          );
      };

      return h.div.class("wb-pings-panel").children(
        h.div.class("wb-pings-panel__intro").children(
          h.p.children("Quick map spots with threaded comments."),
          !isReadOnly &&
            h.div.class("wb-pings-panel__cta").children(
              h.button
                .attr("type", "button")
                .class("wb-btn wb-btn--small wb-btn--ping")
                .disabled(s.busy)
                .on("click", Message.StartDropPingAtCenter())
                .children("+ Ping"),
              h.button
                .attr("type", "button")
                .class("wb-btn wb-btn--small")
                .attr("aria-pressed", s.pingMode ? "true" : "false")
                .on("click", Message.TogglePingMode())
                .children(s.pingMode ? "Cancel map pick" : "Pick on map"),
            ),
        ),
        pings.length === 0
          ? h.div
              .class("wb-pings-empty")
              .children(
                h.p.children("No map pings yet."),
                h.p
                  .class("wb-pings-empty__hint")
                  .children(
                    "Click + Ping above, tap Ping on the map dock, or right-click any spot on the map.",
                  ),
              )
          : [
              unelevatedPings.length > 0 &&
                h.section.class("wb-pings-group").children(
                  h.h3
                    .class("wb-pings-group__title")
                    .children(`Open pings · ${unelevatedPings.length}`),
                  unelevatedPings.map((ping) => renderPingCard(ping)),
                ),
              elevatedPings.length > 0 &&
                h.section.class("wb-pings-group").children(
                  h.h3
                    .class("wb-pings-group__title")
                    .children(`Elevated to Ideas · ${elevatedPings.length}`),
                  elevatedPings.map((ping) => renderPingCard(ping)),
                ),
            ],
      );
    };

    const renderPingComposer = () => {
      if (!s.pingDraft || isReadOnly) {
        return null;
      }
      const draft = s.pingDraft;
      return h.form
        .class("wb-ping-popover wb-glass-panel")
        .attrs({
          role: "dialog",
          "aria-label": "Drop a map ping",
          "data-wb-ping-composer": "",
        })
        .on("submit", Message.ConfirmDropPing(), { preventDefault: true })
        .children(
          h.div
            .class("wb-ping-popover__head")
            .children(
              h.div.children(
                h.span.class("wb-ping-popover__eyebrow").children("NEW MAP PING"),
                h.p
                  .class("wb-ping-popover__coords")
                  .children(`${draft.lat.toFixed(4)}, ${draft.lon.toFixed(4)}`),
              ),
              h.button
                .attr("type", "button")
                .class("wb-ping-popover__close")
                .attr("aria-label", "Cancel ping")
                .on("click", Message.CancelDropPing())
                .children("×"),
            ),
          h.input
            .attr("type", "text")
            .class("wb-ping-popover__input")
            .attr("aria-label", "Ping title")
            .attr("placeholder", "Title (e.g. Canal bakery)")
            .attr("autocomplete", "off")
            .attr("autofocus", "")
            .value(draft.title)
            .on("input", ({ value }) => Message.PingDraftTitle({ value })),
          h.textarea
            .class("wb-ping-popover__textarea")
            .attr("rows", "2")
            .attr("aria-label", "Ping description")
            .attr("placeholder", "Short note or question (optional)")
            .value(draft.desc)
            .on("input", ({ value }) => Message.PingDraftDesc({ value })),
          h.div.class("wb-ping-popover__foot").children(
            h.button
              .attr("type", "button")
              .class("wb-btn wb-btn--small")
              .on("click", Message.CancelDropPing())
              .children("Cancel"),
            h.button
              .attr("type", "submit")
              .class("wb-btn wb-btn--small wb-btn--ping-solid")
              .disabled(draft.title.trim() === "" || s.busy)
              .children("Drop ping"),
          ),
        );
    };

    const renderActivePingCard = () => {
      if (!activePing) {
        return null;
      }
      const isElevated = activePing.elevatedEntryId !== undefined;
      return h.div
        .class("wb-ping-popover wb-ping-detail wb-glass-panel", isElevated && "is-elevated")
        .attrs({
          role: "dialog",
          "aria-label": `Map ping: ${activePing.title}`,
          "data-wb-ping-detail": activePing.id,
        })
        .children(
          h.div
            .class("wb-ping-popover__head")
            .children(
              h.div.children(
                h.span
                  .class("wb-ping-popover__eyebrow", isElevated && "is-elevated")
                  .children(isElevated ? "In Ideas" : "Map ping"),
                h.h3.class("wb-ping-detail__title").children(activePing.title),
              ),
              h.button
                .attr("type", "button")
                .class("wb-ping-popover__close")
                .attr("aria-label", "Close ping")
                .on("click", Message.ClosePing())
                .children("×"),
            ),
          activePing.desc && h.p.class("wb-ping-detail__desc").children(activePing.desc),
          h.p
            .class("wb-ping-detail__meta")
            .children(
              [
                activePing.author ?? "You",
                formatPingTime(activePing.createdAt),
                `${activePing.lat.toFixed(4)}, ${activePing.lon.toFixed(4)}`,
              ]
                .filter(Boolean)
                .join(" · "),
            ),
          h.div.class("wb-ping-thread").children(
            activePing.comments.length === 0
              ? h.p.class("wb-ping-thread__empty").children("No comments yet — start a thread.")
              : activePing.comments.map((comment) =>
                  h.div
                    .key(`cmt:${comment.id}`)
                    .class("wb-ping-cmt")
                    .children(
                      h.div
                        .class("wb-ping-cmt__meta")
                        .children(
                          h.span
                            .class("wb-ping-cmt__author")
                            .children(comment.author ?? "Traveler"),
                          h.span
                            .class("wb-ping-cmt__time")
                            .children(formatPingTime(comment.createdAt)),
                        ),
                      h.p.class("wb-ping-cmt__text").children(comment.text),
                    ),
                ),
          ),
          !isReadOnly &&
            h.form
              .class("wb-ping-reply")
              .on("submit", Message.SubmitPingComment({ id: activePing.id }), {
                preventDefault: true,
              })
              .children(
                h.input
                  .attr("type", "text")
                  .class("wb-ping-reply__input")
                  .attr("aria-label", "Reply to ping")
                  .attr("placeholder", "Add a comment…")
                  .attr("autocomplete", "off")
                  .value(s.pingCommentDraft)
                  .on("input", ({ value }) => Message.PingCommentDraft({ value })),
                h.button
                  .attr("type", "submit")
                  .class("wb-ping-reply__btn")
                  .disabled(s.pingCommentDraft.trim() === "" || s.busy)
                  .children("Post"),
              ),
          h.div.class("wb-ping-popover__foot").children(
            isElevated
              ? h.button
                  .attr("type", "button")
                  .class("wb-elevate-btn is-done")
                  .on("click", Message.ViewElevatedIdea({ entryId: activePing.elevatedEntryId! }))
                  .children("Saved in Ideas")
              : !isReadOnly
                ? h.button
                    .attr("type", "button")
                    .class("wb-elevate-btn")
                    .disabled(s.busy)
                    .on("click", Message.ElevatePingToIdea({ id: activePing.id }))
                    .children("Move to Ideas")
                : h.span(""),
            !isReadOnly &&
              h.button
                .attr("type", "button")
                .class("wb-ping-delete-btn")
                .disabled(s.busy)
                .on("click", Message.DeletePing({ id: activePing.id }))
                .children("Delete"),
          ),
        );
    };

    return h.div
      .class(
        "wb-shell",
        trip && "wb-shell--trip",
        trip && `is-m-tab-${s.mobileTab}`,
        trip && `is-sheet-${s.sheetDetent}`,
        isReadOnly && "is-readonly",
      )
      .children(
        !trip &&
          h.header.class("wb-header").children(
            h.div
              .class("wb-header-left")
              .children(
                h.button
                  .attr("type", "button")
                  .class("wb-wordmark")
                  .on("click", Message.Library())
                  .children(h.span.class("wb-mark").attr("aria-hidden", "true"), h.span("Waybook")),
              ),
            h.div.class("wb-header-right").children(
              h.span
                .class("wb-status", s.bridgeConnected && "is-bridge-live")
                .attr("role", "status")
                .attr(
                  "title",
                  s.bridgeConnected
                    ? `Connected to local agent bridge at ${BRIDGE_ORIGIN_LABEL}`
                    : storageTitle,
                )
                .children(
                  s.bridgeConnected
                    ? "Bridge live"
                    : s.busy
                      ? "Saving…"
                      : s.lastSavedAt !== ""
                        ? s.lastSavedAt
                        : storageLabel,
                ),
              h.button
                .attr("type", "button")
                .class("wb-commands-btn")
                .attr("aria-label", "Commands")
                .attr("aria-keyshortcuts", "Control+K Meta+K")
                .attr("title", "Commands (Ctrl+K / Cmd+K)")
                .on("click", Message.Commands())
                .children(
                  h.span
                    .class("wb-commands-icon")
                    .children(icon("M21 21l-4.35-4.35M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z", 15)),
                  h.span.class("wb-commands-kbd").children("⌘K"),
                ),
              tool(
                s.dark ? "Switch to light theme" : "Switch to dark theme",
                s.dark
                  ? "M12 3v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.41 1.41M7.05 16.95l-1.41 1.41m12.72 0-1.41-1.41M7.05 7.05 5.64 5.64M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"
                  : "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
                Message.Theme(),
              ),
            ),
          ),
        (!s.dialog || (s.dialog === "history" && s.historyGraph === null)) && errorBanner,
        !trip
          ? h.main.class("wb-library").children(
              h.header
                .class("wb-lib-head")
                .children(
                  h.div
                    .class("wb-lib-intro")
                    .children(
                      h.h1.class("wb-lib-title").children("Your trips"),
                      h.p
                        .class("wb-lib-lede")
                        .children(
                          "Living trip outlines paired with an interactive atlas. Private to this browser and usable offline.",
                        ),
                    ),
                  h.div
                    .class("wb-lib-actions")
                    .children(
                      h.button
                        .attr("type", "button")
                        .class("wb-btn")
                        .disabled(s.busy)
                        .on("click", Message.Import())
                        .children(
                          icon(
                            "M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
                            15,
                          ),
                          "Import",
                        ),
                      h.button
                        .attr("type", "button")
                        .class("wb-btn wb-btn--primary")
                        .disabled(s.busy)
                        .on("click", Message.Create())
                        .children(icon("M12 5v14M5 12h14", 15), "New trip"),
                    ),
                ),
              s.trips.length > 0 &&
                h.section
                  .class("wb-trip-list")
                  .attr("aria-label", "Saved trips")
                  .children(
                    s.trips.map((t) => {
                      const budget = tripBudget(t);
                      const total = budget.bookedMinor + budget.plannedMinor;
                      const durationLabel = tripDurationSummary(t).label;
                      const bookedCount = t.entries.filter(
                        (entry) => entry.booked === true && isActiveEntry(t, entry),
                      ).length;
                      const windowLabel = (t.window ?? "").trim();
                      const cleanWindow = windowLabel
                        .replace(/\s*[·•]\s*\d+-day tour\b/i, "")
                        .trim();
                      const meta = [
                        cleanWindow || t.startDate,
                        durationLabel,
                        plural(t.places.length, "place"),
                        bookedCount > 0 ? `${bookedCount} booked` : "",
                        total > 0 ? formatCost(t, total) : "",
                      ]
                        .filter(Boolean)
                        .join(" · ");
                      return h.button
                        .key(t.id)
                        .attr("type", "button")
                        .class("wb-trip-row")
                        .on("click", Message.Open({ id: t.id }))
                        .children(
                          h.span.class("wb-trip-row-dot").attr("aria-hidden", "true"),
                          h.span
                            .class("wb-trip-row-body")
                            .children(
                              h.strong.class("wb-trip-row-title").children(t.title),
                              h.span.class("wb-trip-row-meta").children(meta),
                            ),
                          h.span
                            .class("wb-trip-row-arrow")
                            .children(icon("M5 12h14m-6-6 6 6-6 6", 16)),
                        );
                    }),
                  ),
              h.section
                .class("wb-sample")
                .children(
                  h.div
                    .class("wb-sample-copy")
                    .children(
                      h.div
                        .class("wb-sample-kicker")
                        .children(
                          h.span.class("wb-sample-pill").children("Example trip"),
                          h.span
                            .class("wb-sample-meta")
                            .children("15 days · 2 transit · 115 places"),
                        ),
                      h.h2
                        .class("wb-sample-title")
                        .children(
                          "Paris ",
                          h.span.class("wb-sample-arrow").children("→"),
                          " Istanbul",
                        ),
                      h.p
                        .class("wb-sample-desc")
                        .children(
                          "Explore an editable 15-day rail tour plus 2 optional Sydney flight days.",
                        ),
                      h.button
                        .attr("type", "button")
                        .class("wb-btn wb-btn--secondary")
                        .disabled(s.busy)
                        .on("click", Message.Example())
                        .children("Open example", icon("M5 12h14m-6-6 6 6-6 6", 15)),
                    ),
                  h.figure
                    .class("wb-sample-cover")
                    .children(
                      h.img
                        .attr("src", "./atlas-cover.svg")
                        .attr("alt", "Topographic route preview from Paris to Istanbul"),
                    ),
                ),
              h.footer
                .class("wb-lib-foot")
                .children(h.span("Waybook · Living travel notebooks"), h.span(storageSummary)),
            )
          : h.main.class("wb-glass-canvas", drawerOpen && "is-drawer-open").children(
              h.section
                .class("wb-map-pane", showMobileMapCarousel && "has-m-carousel")
                .attr("aria-label", "Trip map")
                .children(
                  s.street
                    ? StreetMap(h, {
                        key: trip.id,
                        props: {
                          trip: mapped!,
                          flights: s.flights,
                          selectedId: s.selectedId,
                          scopeId: s.scopeId,
                          scrollDayId: s.scrollDayId,
                          hoveredEntryId: s.hoveredEntryId,
                          lat: s.focus?.lat ?? null,
                          lon: s.focus?.lon ?? null,
                          label: s.focus?.name ?? "",
                          detour: detourPreview,
                          pingMode: s.pingMode,
                          activePingId: s.activePingId,
                          draftPing: s.pingDraft
                            ? { lat: s.pingDraft.lat, lon: s.pingDraft.lon }
                            : null,
                          peers: s.livePeers,
                          followingClientId: s.followingClientId,
                        },
                        onEmit: {
                          ...mapEvents,
                          QuickSave: ({ lat, lon, name, address, dayId }) =>
                            Message.QuickSave({ lat, lon, name, address, dayId }),
                          Add: ({ lat, lon, name, address }) =>
                            Message.Add({ lat, lon, name, address }),
                          Offline: () => Message.Offline(),
                        },
                      })
                    : JourneyMap(h, {
                        key: trip.id,
                        props: {
                          trip: mapped!,
                          flights: s.flights,
                          selectedId: s.selectedId,
                          scopeId: s.scopeId,
                          detour: detourPreview,
                          pingMode: s.pingMode,
                          activePingId: s.activePingId,
                          draftPing: s.pingDraft
                            ? { lat: s.pingDraft.lat, lon: s.pingDraft.lon }
                            : null,
                          peers: s.livePeers,
                          followingClientId: s.followingClientId,
                        },
                        onEmit: mapEvents,
                      }),
                  h.div.class("wb-map-search").children(
                    PlaceSearch(h, {
                      key: trip.id,
                      props: {
                        trip,
                        dismiss: s.dismiss,
                        online: s.online,
                        busy: s.busy,
                        scopeId: s.scopeId,
                      },
                      onEmit: {
                        QuickSave: ({ lat, lon, name, address, dayId }) =>
                          Message.QuickSave({ lat, lon, name, address, dayId }),
                        Focus: ({ lat, lon, name, address }) =>
                          Message.Focus({ lat, lon, name, address }),
                        Add: ({ lat, lon, name, address }) =>
                          Message.Add({ lat, lon, name, address }),
                        Clear: () => Message.Clear(),
                      },
                    }),
                  ),
                  s.saved !== "" &&
                    h.div
                      .class("wb-map-toast wb-glass-pill", s.savedAgentEdit && "is-agent-edit")
                      .attr("role", "status")
                      .children(
                        h.span(s.saved),
                        s.savedAgentEdit
                          ? button("Undo", Message.UndoLastAgent())
                          : s.canUndo && button("Undo", Message.Undo()),
                      ),
                  s.mobileTab === "map" &&
                    s.scopeId !== "" &&
                    h.button
                      .attr("type", "button")
                      .class("wb-m-all-cities-pill wb-glass-pill wb-mobile-only")
                      .attr("title", "Show all cities")
                      .on("click", Message.Scope({ id: "" }))
                      .children("← All cities"),
                  h.div.class("wb-map-controls wb-glass-pill", !s.street && "is-atlas").children(
                    h.button
                      .attr("type", "button")
                      .attr(
                        "title",
                        "Switch between live street tiles and offline Natural Earth atlas",
                      )
                      .on("click", Message.MapMode())
                      .children(
                        icon("M2 5l7-3 6 3 7-3v17l-7 3-6-3-7 3zM9 2v17m6-14v17", 14),
                        s.street ? "Atlas" : "Street",
                      ),
                    h.button
                      .attr("type", "button")
                      .class(
                        s.offlineMapStatus !== null &&
                          s.offlineMapStatus.cachedTiles > 0 &&
                          "is-saved",
                      )
                      .attr("title", "Download city street tiles for offline travel")
                      .on("click", Message.OpenOfflineMapSettings())
                      .children(
                        s.offlineMapStatus !== null && s.offlineMapStatus.cachedTiles > 0
                          ? "Offline ✓"
                          : "Offline",
                      ),
                    hasFlights &&
                      h.button
                        .attr("type", "button")
                        .attr("aria-pressed", s.flights ? "true" : "false")
                        .attr(
                          "title",
                          "Toggle arriving & departing long-haul flights (in-trip flights stay visible)",
                        )
                        .on("click", Message.Flights())
                        .children(s.flights ? "Flights ✓" : "Flights"),
                    !isReadOnly &&
                      h.button
                        .attr("type", "button")
                        .class("wb-dock-ping-btn", s.pingMode && "is-active")
                        .attr("aria-pressed", s.pingMode ? "true" : "false")
                        .attr("title", "Drop a map ping (click anywhere on the map)")
                        .on("click", Message.TogglePingMode())
                        .children(
                          h.span.class("wb-dock-ping-dot").attr("aria-hidden", "true"),
                          "Ping",
                        ),
                    h.button
                      .attr("type", "button")
                      .class("wb-dock-chat-btn", s.whisperOpen && "is-active")
                      .attr("aria-pressed", s.whisperOpen ? "true" : "false")
                      .attr("title", "Ephemeral cursor chat (press / on the map)")
                      .on("click", Message.ToggleWhisper({ open: !s.whisperOpen }))
                      .children("Chat ", h.kbd.class("wb-dock-kbd").children("/")),
                  ),
                  s.whisperOpen &&
                    h.div
                      .class(
                        "wb-cursor-chat",
                        s.whisperLocked && "is-locked",
                        s.whisperFading && "is-fading",
                      )
                      .attrs({
                        role: "dialog",
                        "aria-label": "Live cursor chat",
                        "data-wb-cursor-chat": "",
                      })
                      .children(
                        h.span
                          .class("wb-cursor-chat__mirror")
                          .attr("data-value", s.whisperDraft || "Say something…")
                          .children(
                            h.input
                              .attr("type", "text")
                              .attr("size", "1")
                              .class("wb-cursor-chat__input")
                              .attr("placeholder", "Say something…")
                              .attr("aria-label", "Live cursor chat message")
                              .attr("maxlength", "180")
                              .attr("autocomplete", "off")
                              .value(s.whisperDraft)
                              .on("input", ({ value }) => Message.WhisperDraft({ value }))
                              .on("blur", Message.WhisperBlur())
                              .on("keydown", (payload) => {
                                if (payload.composing) {
                                  return undefined;
                                }
                                if (payload.key === "Enter") {
                                  return Message.SubmitWhisper();
                                }
                                if (payload.key === "Escape") {
                                  return Message.ToggleWhisper({ open: false });
                                }
                                return undefined;
                              }),
                          ),
                      ),
                  followingPeer !== null &&
                    h.div
                      .class("wb-follow-frame")
                      .attr("aria-hidden", "true")
                      .style({ "--follow-color": followingPeer.color } as Record<string, string>),
                  followingPeer !== null &&
                    h.div
                      .class("wb-follow-banner is-visible")
                      .attrs({ role: "status", "aria-live": "polite" })
                      .style({ "--follow-color": followingPeer.color } as Record<string, string>)
                      .children(
                        h.span.children(`Following ${followingPeer.name}`),
                        h.span.class("wb-follow-banner-sub").children("· Pan or Esc to stop"),
                        h.button
                          .attr("type", "button")
                          .class("wb-follow-stop-btn")
                          .on("click", Message.StopFollowing())
                          .children("Stop"),
                      ),
                  s.pingMode &&
                    s.pingDraft === null &&
                    h.div
                      .class("wb-ping-mode-hint wb-glass-pill")
                      .attr("role", "status")
                      .children(
                        h.span("Click anywhere on the map to drop a ping"),
                        h.button
                          .attr("type", "button")
                          .on("click", Message.TogglePingMode())
                          .children("Cancel"),
                      ),
                  renderPingComposer(),
                  renderActivePingCard(),
                  showMobileMapCarousel &&
                    renderMobileMapCarousel(h, {
                      cards: mobileMapCards,
                      activeCardId: activeMobileMapCardId,
                      onSelectCard: (card) =>
                        Message.MobileSelectMapCard({
                          cardId: card.id,
                          kind: card.kind,
                          entryId: card.entryId ?? "",
                          clusterId: card.clusterId ?? "",
                          dayId: card.dayId ?? "",
                        }),
                      onOpenCard: (card) =>
                        Message.MobileOpenMapCard({
                          cardId: card.id,
                          kind: card.kind,
                          entryId: card.entryId ?? "",
                          clusterId: card.clusterId ?? "",
                          dayId: card.dayId ?? "",
                        }),
                    }),
                ),
              h.header
                .class("wb-top-left-island wb-glass-pill")
                .attr("aria-label", "Current trip")
                .children(
                  h.button
                    .attr("type", "button")
                    .class("wb-glass-icon-btn")
                    .attr("aria-label", "Back to trips")
                    .attr("title", "Back to trips")
                    .on("click", Message.Library())
                    .children(icon("M15 18l-6-6 6-6", 16)),
                  isReadOnly
                    ? h.h1.class("wb-trip-title").children(trip.title)
                    : s.editingTitle
                      ? h.input
                          .class("wb-trip-title-input")
                          .attr("type", "text")
                          .attr("aria-label", "Trip name")
                          .attr("autocomplete", "off")
                          .value(s.titleDraft)
                          .on("input", ({ value }) => Message.TitleDraft({ value }))
                          .on("blur", Message.CommitTitleEdit())
                          .on("keydown", (payload) => {
                            if (payload.composing) {
                              return undefined;
                            }
                            if (payload.key === "Enter") {
                              return Message.CommitTitleEdit();
                            }
                            if (payload.key === "Escape") {
                              return Message.CancelTitleEdit();
                            }
                            return undefined;
                          })
                      : h.h1
                          .class("wb-trip-title is-editable")
                          .attr("title", "Click to rename trip")
                          .on("click", Message.StartTitleEdit())
                          .children(trip.title),
                  (mastHealthCount > 0 || unbookedCount > 0) &&
                    h.button
                      .attr("type", "button")
                      .class("wb-prep-pill", mastHealthHasAlert && "is-alert")
                      .attr("title", mastHealthTitle)
                      .disabled(s.busy)
                      .on("click", Message.OpenReadiness({ tab: "radar" }))
                      .children(
                        mastHealthHasAlert &&
                          h.span
                            .class("wb-prep-dot", readinessOverdueCount > 0 && "is-danger")
                            .attr("aria-hidden", "true"),
                        mastHealthCount > 0
                          ? `Prep · ${mastHealthCount}`
                          : `${unbookedCount} unbooked`,
                      ),
                ),
              tripDaysForArc.length > 0 &&
                h.nav
                  .class(
                    "wb-day-arc-island wb-glass-pill",
                    dayJumpMany && "is-many-days",
                    s.dayJumpOpen && "is-jump-open",
                  )
                  .attrs({
                    "aria-label": "Trip days",
                    "data-fade-left": "false",
                    "data-fade-right": "false",
                    "data-overflow": "false",
                  })
                  .children(
                    h.button
                      .key("arc:all")
                      .attr("type", "button")
                      .class("wb-arc-pill wb-arc-pill--all", s.scopeId === "" && "is-active")
                      .attr("aria-pressed", s.scopeId === "" ? "true" : "false")
                      .on("click", Message.Scope({ id: "" }))
                      .children("All"),
                    h.span.class("wb-arc-sep wb-arc-sep--start").attr("aria-hidden", "true"),
                    h.button
                      .key("arc:prev")
                      .attr("type", "button")
                      .attr("data-arc-step", "prev")
                      .attr("aria-label", "Scroll days left")
                      .class("wb-arc-stepper wb-arc-stepper--prev")
                      .disabled(true)
                      .children(icon("M15 18l-6-6 6-6", 13)),
                    h.div.class("wb-arc-track").children(
                      dayArcItems.map((item) => {
                        const active = activeArcDayId === item.dayId;
                        return h.button
                          .key(`arc:${item.dayId}`)
                          .attr("type", "button")
                          .attr("data-arc-drop-day", item.dayId)
                          .class("wb-arc-pill", active && "is-active")
                          .attr("aria-pressed", active ? "true" : "false")
                          .attr("title", item.title)
                          .on(
                            "click",
                            Message.Scope({ id: s.scopeId === item.dayId ? "" : item.dayId }),
                          )
                          .children(
                            h.span.class("wb-arc-num").children(item.numText),
                            item.shortName !== "" &&
                              h.span.class("wb-arc-label").children(item.shortName),
                            item.hasBooked &&
                              h.span.class("wb-arc-dot").attr("aria-hidden", "true"),
                          );
                      }),
                    ),
                    h.button
                      .key("arc:next")
                      .attr("type", "button")
                      .attr("data-arc-step", "next")
                      .attr("aria-label", "Scroll days right")
                      .class("wb-arc-stepper wb-arc-stepper--next")
                      .disabled(true)
                      .children(icon("M9 18l6-6-6-6", 13)),
                    h.span.class("wb-arc-sep wb-arc-sep--end").attr("aria-hidden", "true"),
                    h.button
                      .key("arc:jump-trigger")
                      .attr("type", "button")
                      .class("wb-arc-jump-btn", s.dayJumpOpen && "is-open")
                      .attrs({
                        "aria-label": "Jump to any day",
                        "aria-haspopup": "dialog",
                        "aria-expanded": s.dayJumpOpen ? "true" : "false",
                        title: "Jump to any day",
                      })
                      .on("click", Message.ToggleDayJump({ open: !s.dayJumpOpen }))
                      .children(
                        h.span.class("wb-arc-jump-count").children(String(tripDaysForArc.length)),
                        icon("M6 9l6 6 6-6", 12),
                      ),
                  ),
              h.div
                .class("wb-top-right-island wb-glass-pill")
                .attr("aria-label", "Trip controls")
                .children(
                  isReadOnly &&
                    h.span.class("wb-viewonly-pill").attr("role", "status").children("View only"),
                  isReadOnly &&
                    h.button
                      .attr("type", "button")
                      .class("wb-chrome-chip wb-make-copy-chip")
                      .disabled(s.busy)
                      .on("click", Message.SaveReadOnlyCopy())
                      .children("Make my own copy"),
                  s.livePeers.length > 0 &&
                    s.livePeers.map((peer) => {
                      const isFollowing = s.followingClientId === peer.clientId;
                      return h.button
                        .key(`collab:${peer.clientId}`)
                        .attr("type", "button")
                        .class("wb-collab-chip", isFollowing && "is-following")
                        .attr("aria-pressed", isFollowing ? "true" : "false")
                        .attr(
                          "title",
                          isFollowing
                            ? `Stop following ${peer.name}`
                            : `Follow ${peer.name} on the map`,
                        )
                        .style({ "--peer-color": peer.color } as Record<string, string>)
                        .on("click", Message.ToggleFollowPeer({ clientId: peer.clientId }))
                        .children(
                          h.span
                            .class("wb-collab-avatar")
                            .attr("aria-hidden", "true")
                            .children((peer.name[0] ?? "?").toUpperCase()),
                          h.span.class("wb-collab-name").children(peer.name),
                        );
                    }),
                  h.button
                    .attr("type", "button")
                    .class("wb-chrome-chip wb-share-chip", s.syncEnabled && `is-${s.syncState}`)
                    .attr(
                      "aria-label",
                      s.syncEnabled ? `Live sync: ${syncStatusLabel}` : "Share trip",
                    )
                    .attr(
                      "title",
                      s.syncEnabled
                        ? `Live sync: ${syncStatusDetail}`
                        : `${SYNC_SECTION_TITLE} — end-to-end encrypted invite link`,
                    )
                    .disabled(s.busy)
                    .on("click", Message.SyncSettings())
                    .children(
                      s.syncEnabled || syncTone !== "hidden"
                        ? h.span
                            .class("wb-sync-dot", syncTone !== "hidden" && `is-${syncTone}`)
                            .attr("aria-hidden", "true")
                        : h.span
                            .class("wb-share-chip-icon wb-mobile-only")
                            .children(
                              icon(
                                "M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M16 6l-4-4-4 4M12 2v13",
                                14,
                              ),
                            ),
                      h.span
                        .class("wb-share-chip-label")
                        .children(s.syncEnabled ? syncStatusLabel : "Share"),
                    ),
                  !isReadOnly &&
                    h.button
                      .attr("type", "button")
                      .class(
                        "wb-chrome-chip wb-remix-chip",
                        activeRailTab === "remixes" && "is-active",
                      )
                      .attr("title", "Try a city or preview route remixes")
                      .on("click", Message.SetRailTab({ tab: "remixes" }))
                      .children("Remix"),
                  h.span.class("wb-pill-sep").attr("aria-hidden", "true"),
                  h.button
                    .attr("type", "button")
                    .class("wb-glass-icon-btn wb-commands-chip")
                    .attr("aria-label", "Commands")
                    .attr("aria-keyshortcuts", "Control+K Meta+K")
                    .attr("title", "Commands (Ctrl+K / Cmd+K)")
                    .on("click", Message.Commands())
                    .children(h.span.class("wb-commands-kbd").children("⌘K")),
                  h.button
                    .attr("type", "button")
                    .class("wb-glass-icon-btn")
                    .attr("aria-label", s.dark ? "Switch to light theme" : "Switch to dark theme")
                    .attr("title", s.dark ? "Switch to light theme" : "Switch to dark theme")
                    .on("click", Message.Theme())
                    .children(
                      icon(
                        s.dark
                          ? "M12 3v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.41 1.41M7.05 16.95l-1.41 1.41m12.72 0-1.41-1.41M7.05 7.05 5.64 5.64M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z"
                          : "M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z",
                        15,
                      ),
                    ),
                  hasMastMenuItems &&
                    h.div.class("wb-mast-menu-wrap").children(
                      h.button
                        .attr("type", "button")
                        .class("wb-glass-icon-btn wb-mast-menu-btn", s.mastMenuOpen && "is-open")
                        .attrs({
                          "aria-label": "Trip actions",
                          title: "Trip actions",
                          "aria-haspopup": "menu",
                          "aria-expanded": s.mastMenuOpen ? "true" : "false",
                          "aria-controls": "wb-mast-menu",
                        })
                        .disabled(s.busy)
                        .on("click", Message.ToggleMastMenu({ open: !s.mastMenuOpen }))
                        .children(
                          h.svg
                            .attrs({
                              width: "16",
                              height: "16",
                              viewBox: "0 0 24 24",
                              fill: "currentColor",
                              "aria-hidden": "true",
                            })
                            .children(
                              h.circle.attrs({ cx: "5", cy: "12", r: "1.75" }),
                              h.circle.attrs({ cx: "12", cy: "12", r: "1.75" }),
                              h.circle.attrs({ cx: "19", cy: "12", r: "1.75" }),
                            ),
                        ),
                      renderMastMenuDropdown(),
                    ),
                ),
              h.aside
                .class(
                  "wb-workspace",
                  sheetDetentClass,
                  s.mode === "travel" && "is-travel-mode",
                  isRemixPreview && "is-remix-preview",
                )
                .attr("aria-label", "Trip workspace")
                .children(
                  h.div.class("wb-ws-core").children(
                    h.nav
                      .class("wb-ws-rail")
                      .attr("aria-label", "Workspace sections")
                      .children(
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn", activeRailTab === "days" && "is-active")
                          .attr("data-tab", "days")
                          .attr("aria-pressed", activeRailTab === "days" ? "true" : "false")
                          .on("click", Message.SetRailTab({ tab: "days" }))
                          .children(
                            icon(
                              "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM16 2v4M8 2v4M3 10h18",
                              17,
                            ),
                            h.span("Days"),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn", activeRailTab === "ideas" && "is-active")
                          .attr("data-tab", "ideas")
                          .attr("aria-pressed", activeRailTab === "ideas" ? "true" : "false")
                          .on("click", Message.SetRailTab({ tab: "ideas" }))
                          .children(
                            ideaEntries.length > 0 &&
                              h.span.class("wb-rail-cnt").children(String(ideaEntries.length)),
                            icon(
                              "M9 18h6M10 22h4M12 2a7 7 0 0 0-4 12.7c.7.6 1 1.4 1 2.3h6c0-.9.3-1.7 1-2.3A7 7 0 0 0 12 2z",
                              17,
                            ),
                            h.span("Ideas"),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn", activeRailTab === "pings" && "is-active")
                          .attr("data-tab", "pings")
                          .attr("aria-pressed", activeRailTab === "pings" ? "true" : "false")
                          .on("click", Message.SetRailTab({ tab: "pings" }))
                          .children(
                            unelevatedPings.length > 0 &&
                              h.span
                                .class("wb-rail-cnt wb-rail-cnt--ping")
                                .children(String(unelevatedPings.length)),
                            icon(
                              "M12 21s-6-5.2-6-10a6 6 0 1 1 12 0c0 4.8-6 10-6 10Zm0-8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z",
                              17,
                            ),
                            h.span("Pings"),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn", activeRailTab === "remixes" && "is-active")
                          .attr("data-tab", "remixes")
                          .attr("aria-pressed", activeRailTab === "remixes" ? "true" : "false")
                          .on("click", Message.SetRailTab({ tab: "remixes" }))
                          .children(
                            icon(
                              "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9",
                              17,
                            ),
                            h.span("Remixes"),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn", activeRailTab === "today" && "is-active")
                          .attr("data-tab", "today")
                          .attr("aria-pressed", activeRailTab === "today" ? "true" : "false")
                          .on("click", Message.SetRailTab({ tab: "today" }))
                          .children(
                            icon("M12 7v5l3 2M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z", 17),
                            h.span("Today"),
                          ),
                        h.span.class("wb-rail-spacer").attr("aria-hidden", "true"),
                        !isReadOnly &&
                          h.button
                            .attr("type", "button")
                            .class("wb-rail-btn wb-rail-btn--settings wb-desktop-only")
                            .attr("title", "Trip settings")
                            .on("click", Message.Settings())
                            .children(
                              icon(
                                "M4 7h8m4 0h4M4 17h4m4 0h8M16 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM12 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
                                16,
                              ),
                              h.span("Settings"),
                            ),
                        h.button
                          .attr("type", "button")
                          .class("wb-rail-btn wb-rail-btn--agent wb-desktop-only")
                          .attr(
                            "title",
                            s.bridgeConnected
                              ? `Agent bridge live at ${BRIDGE_ORIGIN_LABEL}`
                              : "Connect AI agent (MCP / CLI / Bridge)",
                          )
                          .on("click", Message.Agent())
                          .children(
                            s.bridgeConnected &&
                              h.span.class("wb-rail-live-dot").attr("aria-hidden", "true"),
                            proposalCount > 0 &&
                              h.span.class("wb-rail-cnt").children(String(proposalCount)),
                            icon("M4 6.5 8 10 4 13.5M10 13.5h5", 16),
                            h.span("Agent"),
                          ),
                      ),
                    h.section
                      .class("wb-doc-pane")
                      .attr("aria-label", "Trip document")
                      .children(
                        h.header.class("wb-ws-head").children(
                          h.div.class("wb-ws-head-left").children(
                            activeRailTab === "remixes" &&
                              h.button
                                .attr("type", "button")
                                .class("wb-m-back-days wb-mobile-only")
                                .on("click", Message.SetRailTab({ tab: "days" }))
                                .children("← Days"),
                            h.span.class("wb-ws-head-title").children(sheetTitle),
                            budgetTotalMinor > 0
                              ? h.button
                                  .attr("type", "button")
                                  .class("wb-total-pill")
                                  .attr("title", "Inspect spend formula")
                                  .on("click", Message.OpenFormula({ scope: "trip" }))
                                  .children(headerTotalLabel)
                              : tripDurationLabel !== "" &&
                                  h.span.class("wb-total-pill").children(tripDurationLabel),
                          ),
                          h.div.class("wb-ws-head-actions").children(
                            h.button
                              .attr("type", "button")
                              .class(
                                "wb-lens-trigger",
                                (s.lensPickerOpen || activeLensResult !== null) && "is-active",
                              )
                              .attr("title", "Disposable lens (⌘K)")
                              .attr("aria-expanded", s.lensPickerOpen ? "true" : "false")
                              .on("click", Message.ToggleLensPicker({ open: !s.lensPickerOpen }))
                              .children("+ Lens"),
                            s.canUndo &&
                              h.button
                                .attr("type", "button")
                                .class("wb-detent-btn")
                                .attr("aria-label", "Undo")
                                .attr("title", "Undo")
                                .on("click", Message.Undo())
                                .children(icon("M9 5 3 11l6 6M4 11h10a6 6 0 0 1 6 6v2", 14)),
                            h.button
                              .attr("type", "button")
                              .class("wb-detent-btn wb-desktop-only")
                              .attr(
                                "aria-label",
                                s.sheetDetent === "peek" ? "Restore panel" : "Collapse panel",
                              )
                              .attr(
                                "title",
                                s.sheetDetent === "peek" ? "Restore panel" : "Collapse to peek",
                              )
                              .on(
                                "click",
                                Message.SetSheetDetent({
                                  detent: s.sheetDetent === "peek" ? "default" : "peek",
                                }),
                              )
                              .children(
                                icon(
                                  s.sheetDetent === "peek" ? "M18 15l-6-6-6 6" : "M6 9l6 6 6-6",
                                  14,
                                ),
                              ),
                            h.button
                              .attr("type", "button")
                              .class("wb-detent-btn wb-desktop-only")
                              .attr(
                                "aria-label",
                                s.sheetDetent === "expand" ? "Standard width" : "Expand panel",
                              )
                              .attr(
                                "title",
                                s.sheetDetent === "expand" ? "Standard width" : "Expand panel",
                              )
                              .on(
                                "click",
                                Message.SetSheetDetent({
                                  detent: s.sheetDetent === "expand" ? "default" : "expand",
                                }),
                              )
                              .children(
                                icon(
                                  s.sheetDetent === "expand"
                                    ? "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7"
                                    : "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
                                  13,
                                ),
                              ),
                          ),
                        ),
                        h.div.class("wb-ws-body").children(
                          renderRemixPreviewBanner(),
                          renderLensCard(),
                          isReadOnly &&
                            s.readOnlySource !== null &&
                            renderReadOnlyBanner(h, {
                              source: s.readOnlySource,
                              busy: s.busy,
                              onSaveCopy: Message.SaveReadOnlyCopy(),
                              onExit: Message.ExitReadOnly(),
                            }),
                          !isReadOnly &&
                            s.showJoinIdentityPrompt &&
                            renderJoinIdentityBanner(h, {
                              trip,
                              personName: s.joinIdentityNameDraft,
                              deviceName: s.joinIdentityDeviceDraft,
                              addToSplit: s.joinIdentityAddToSplit,
                              busy: s.busy,
                              onPersonNameChange: (value) => Message.JoinIdentityName({ value }),
                              onDeviceNameChange: (value) => Message.JoinIdentityDevice({ value }),
                              onToggleAddToSplit: (checked) =>
                                Message.JoinIdentityAddToSplit({ checked }),
                              onSave: Message.SaveJoinIdentity(),
                              onDismiss: Message.DismissJoinIdentity(),
                            }),
                          showBranchBanner &&
                            s.historyGraph !== null &&
                            mainBranchNodeId !== undefined &&
                            h.div
                              .class("wb-branch-banner")
                              .attr("role", "status")
                              .children(
                                h.span
                                  .class("wb-branch-banner__text")
                                  .children(
                                    `Exploring ${activeBranchName} · Original ${s.historyGraph.mainBranch} plan is safe`,
                                  ),
                                h.button
                                  .attr("type", "button")
                                  .class("wb-branch-banner__back")
                                  .disabled(s.busy)
                                  .on("click", Message.SwitchBranch({ nodeId: mainBranchNodeId }))
                                  .children(`Back to ${s.historyGraph.mainBranch}`),
                                h.button
                                  .attr("type", "button")
                                  .class("wb-branch-banner__history")
                                  .disabled(s.busy)
                                  .on("click", Message.History())
                                  .children("History"),
                              ),
                          s.gapFilter !== "all" &&
                            h.div
                              .class("wb-gap-filter")
                              .attr("role", "status")
                              .children(
                                h.span.class("wb-gap-filter__chip").children(
                                  h.span
                                    .class("wb-gap-filter__label")
                                    .children(
                                      s.gapFilter === "gaps"
                                        ? `Showing ${plural(warnGapCount, "gap")}`
                                        : `Showing ${unbookedCount} unbooked`,
                                    ),
                                  h.button
                                    .attr("type", "button")
                                    .class("wb-gap-filter__clear")
                                    .attr(
                                      "aria-label",
                                      s.gapFilter === "gaps"
                                        ? "Clear gaps filter"
                                        : "Clear unbooked filter",
                                    )
                                    .on("click", Message.SetGapFilter({ filter: "all" }))
                                    .children("×"),
                                ),
                              ),
                          activeRailTab === "remixes"
                            ? h.div.class("wb-remixes-pane").children(
                                h.div
                                  .class("wb-remixes-bar")
                                  .children(
                                    h.span
                                      .class("wb-remixes-bar__hint")
                                      .children("Preview detours & route branches safely"),
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small")
                                      .on("click", Message.History())
                                      .children("Full history (Ctrl+H)"),
                                  ),
                                MaybePanel(h, {
                                  key: `${trip.id}:maybe`,
                                  props: {
                                    trip,
                                    graph: s.historyGraph,
                                    activeDetourSlots: [...s.detourSlots],
                                    activeDetourIndex: s.activeDetourIndex,
                                    candidate: s.detourCandidate,
                                    routeBranchPreview: s.routeBranchPreview,
                                    busy: s.busy,
                                    error: s.error,
                                  },
                                  onEmit: {
                                    Close: () => Message.SetRailTab({ tab: "days" }),
                                    PreviewDetour: ({ name, lat, lon, nights }) =>
                                      Message.DetourCandidate({ name, lat, lon, nights }),
                                    SelectDetourSlot: ({ index }) => Message.DetourSlot({ index }),
                                    ClearDetour: () => Message.ClearDetour(),
                                    ApplyDetourAsBranch: ({ name, lat, lon, nights, afterDayId }) =>
                                      Message.ApplyDetourAsBranch({
                                        name,
                                        lat,
                                        lon,
                                        nights,
                                        afterDayId,
                                      }),
                                    PreviewRouteBranch: ({ mode, stops, fromDayId, rejoinDayId }) =>
                                      Message.PreviewRouteBranch({
                                        mode,
                                        stops,
                                        fromDayId,
                                        rejoinDayId,
                                      }),
                                    ApplyRouteBranch: ({ mode, stops, fromDayId, rejoinDayId }) =>
                                      Message.ApplyRouteBranch({
                                        mode,
                                        stops,
                                        fromDayId,
                                        rejoinDayId,
                                      }),
                                    SwitchBranch: ({ nodeId }) => Message.SwitchBranch({ nodeId }),
                                    OpenHistory: () => Message.History(),
                                  },
                                }),
                              )
                            : activeRailTab === "ideas"
                              ? renderIdeasPanel()
                              : activeRailTab === "pings"
                                ? renderPingsPanel()
                                : activeRailTab === "today"
                                  ? TravelDay(h, {
                                      key: `${trip.id}:travel`,
                                      props: {
                                        trip,
                                        selectedId: s.selectedId,
                                        offlineReady,
                                        attachmentCounts: s.attachmentCounts,
                                      },
                                      onEmit: {
                                        Select: ({ id }) => Message.Select({ id }),
                                        Inspect: ({ entry }) => Message.Edit({ entry }),
                                        Commit: ({ actions }) => Message.Commit({ actions }),
                                        OpenTicket: ({ entryId }) =>
                                          Message.OpenTicket({ entryId }),
                                        OpenFieldGuide: () =>
                                          Message.OpenFieldGuide({ tab: "countries" }),
                                      },
                                    })
                                  : LivingOutline(h, {
                                      key: trip.id,
                                      props: {
                                        trip,
                                        selectedId: s.selectedId,
                                        scopeId: s.scopeId,
                                        gapFilter: s.gapFilter,
                                      },
                                      onEmit: {
                                        Select: ({ id }) => Message.Select({ id }),
                                        Scope: ({ id }) => Message.Scope({ id }),
                                        Inspect: ({ entry }) => Message.Edit({ entry }),
                                        Commit: ({ actions }) => Message.Commit({ actions }),
                                        RunCommand: ({ id }) => Message.RunCommand({ id }),
                                        OpenQuickImport: (payload) =>
                                          Message.OpenQuickImport(payload),
                                        AcceptProposal: ({ proposalId }) =>
                                          Message.AcceptProposal({ proposalId }),
                                        PreviewProposal: ({ proposalId }) =>
                                          Message.PreviewProposal({ proposalId }),
                                        TryProposalOnBranch: ({ proposalId }) =>
                                          Message.TryProposalOnBranch({ proposalId }),
                                        DismissProposal: ({ proposalId }) =>
                                          Message.DismissProposal({ proposalId }),
                                        OptimizeRoute: ({ dayId }) =>
                                          Message.OptimizeRoute({ dayId }),
                                        LocateDayPlaces: ({ dayId }) =>
                                          Message.LocateUnlocatedPlaces({ dayId }),
                                        ActiveScrollDay: ({ dayId }) =>
                                          Message.ActiveScrollDay({ dayId }),
                                        HoverEntry: ({ entryId }) =>
                                          Message.HoverEntry({ entryId }),
                                        OpenBudget: () => Message.OpenBudget({ tab: "budget" }),
                                        OpenFormula: ({ dayId }) =>
                                          Message.OpenFormula({ scope: "day", dayId }),
                                        OpenDayJump: () => Message.ToggleDayJump({ open: true }),
                                        VoteOption: ({ entryId, vote }) =>
                                          Message.VoteOption({ entryId, vote }),
                                      },
                                    }),
                        ),
                      ),
                  ),
                ),
              drawerOpen &&
                s.entry &&
                s.draftTrip &&
                DetailsDrawer(h, {
                  key: s.entry.id,
                  props: {
                    trip: s.draftTrip,
                    entry: s.entry,
                    busy: s.busy,
                    error: s.error,
                    attachments: s.drawerAttachments,
                    vaultBusy: s.vaultBusy,
                    vaultError: s.vaultError,
                  },
                  onEmit: {
                    Save: ({ actions }) => Message.Save({ actions }),
                    Close: () => Message.Close(),
                    OpenTicket: ({ refText, sourceUrl }) =>
                      Message.OpenTicketFromDrawer({ refText, sourceUrl }),
                    AttachVaultFile: () => Message.AttachVaultFile(),
                    OpenVaultAttachment: ({ id }) => Message.OpenVaultAttachment({ id }),
                    RemoveVaultAttachment: ({ id }) => Message.RemoveVaultAttachment({ id }),
                  },
                }),
              s.dialog === "history" &&
                s.historyGraph !== null &&
                HistoryPanel(h, {
                  key: trip.id,
                  props: {
                    trip,
                    graph: s.historyGraph,
                    busy: s.busy,
                    error: s.error,
                  },
                  onEmit: {
                    Close: () => Message.Close(),
                    Checkpoint: ({ label }) => Message.Checkpoint({ label }),
                    Fork: ({ name, fromNodeId }) => Message.Fork({ name, fromNodeId }),
                    Checkout: ({ nodeId }) => Message.Checkout({ nodeId }),
                    UndoLastAgent: () => Message.UndoLastAgent(),
                  },
                }),
            ),
        trip &&
          s.mobileTab === "agent" &&
          renderMobileAgentTab(h, {
            trip,
            syncEnabled: s.syncEnabled,
            syncState: s.syncState,
            syncPeerCount: s.syncPeerCount,
            syncPendingCount: s.syncPendingCount,
            syncShareLink: s.syncShareLink,
            syncError: s.syncError,
            canUndoAgent,
            busy: s.busy,
            ...(s.saved !== "" ? { savedMessage: s.saved } : {}),
            onEnableSync: Message.MobileOpenSyncFromAgent(),
            onCopyShareLink: (link) => Message.Copy({ text: link }),
            onOpenSyncSettings: Message.SyncSettings(),
            onUndoLastAgent: Message.UndoLastAgent(),
            onAcceptProposal: (proposalId) => Message.AcceptProposal({ proposalId }),
            onInspectProposalOnMap: (proposalId) =>
              Message.MobileInspectProposalOnMap({ proposalId }),
            onBranchProposal: (proposalId) => Message.TryProposalOnBranch({ proposalId }),
            onDismissProposal: (proposalId) => Message.DismissProposal({ proposalId }),
            onOpenPasteCapture: Message.MobileOpenCapture({ mode: "paste" }),
            onCopyCliCommand: (command) => Message.Copy({ text: command }),
          }),
        trip &&
          !drawerOpen &&
          s.mobileCaptureMode === null &&
          !s.mobileOverflowOpen &&
          renderMobileBottomNav(h, {
            activeTab: activeMobileNavTab,
            ideasCount: ideaEntries.length,
            pingsCount: unelevatedPings.length,
            onSelect: (tab) =>
              tab === "map" ? Message.MobileTab({ tab: "map" }) : Message.SetRailTab({ tab }),
          }),
        trip &&
          s.mobileTab === "plan" &&
          activeRailTab === "days" &&
          !drawerOpen &&
          s.mobileCaptureMode === null &&
          !s.mobileOverflowOpen &&
          renderMobileCaptureFab(h, {
            onPress: Message.MobileOpenCapture({ mode: "add" }),
            label: "Quick capture",
          }),
        trip &&
          s.mobileOverflowOpen &&
          renderMobileOverflowSheet(h, {
            trip,
            warnGapCount,
            unbookedCount,
            dark: s.dark,
            offlineMapSaved: offlineReady,
            canUndo: s.canUndo,
            busy: s.busy,
            syncEnabled: s.syncEnabled,
            syncLabel: syncStatusLabel,
            onClose: Message.MobileToggleOverflow({ open: false }),
            onOpenBudget: Message.MobileOverflowAction({ action: "budget" }),
            onMaybe: Message.MobileOverflowAction({ action: "maybe" }),
            onImport: Message.MobileOverflowAction({ action: "import" }),
            onShare: Message.MobileOverflowAction({ action: "share" }),
            onFilterGaps: Message.MobileOverflowAction({ action: "gaps" }),
            onFilterUnbooked: Message.MobileOverflowAction({ action: "unbooked" }),
            onOfflineMap: Message.MobileOverflowAction({ action: "offline" }),
            onExportPrint: Message.MobileOverflowAction({ action: "export" }),
            onReadiness: Message.MobileOverflowAction({ action: "readiness" }),
            readinessUrgentCount,
            onFieldGuide: Message.MobileOverflowAction({ action: "field-guide" }),
            onHistory: Message.MobileOverflowAction({ action: "history" }),
            onToggleTheme: Message.MobileOverflowAction({ action: "theme" }),
            onSettings: Message.MobileOverflowAction({ action: "settings" }),
          }),
        trip &&
          s.mobileCaptureMode !== null &&
          QuickCaptureSheet(h, {
            key: `${trip.id}:capture:${s.mobileCaptureMode}`,
            props: {
              trip,
              initialMode: s.mobileCaptureMode,
              ...(captureInitialDayId !== "" ? { initialDayId: captureInitialDayId } : {}),
              busy: s.busy,
            },
            onEmit: {
              AddActions: ({ actions, dayId }) => Message.MobileCaptureAdd({ actions, dayId }),
              SubmitPaste: ({ text, targetDayId }) =>
                Message.MobileCapturePaste({ text, targetDayId }),
              Close: () => Message.MobileCloseCapture(),
            },
          }),
        s.dialog !== "" &&
          s.dialog !== "editor" &&
          s.dialog !== "history" &&
          s.dialog !== "maybe" &&
          s.dialog !== "commands" &&
          s.dialog !== "field-guide" &&
          s.dialog !== "readiness" &&
          s.dialog !== "budget" &&
          trip &&
          modal
            .class("wb-dialog")
            .attr("aria-label", s.dialog)
            .children(
              s.dialog === "share" &&
                h.div
                  .class("wb-share-dialog")
                  .attrs({ "data-wb-sync-settings": "" })
                  .children(
                    modalHeader("Share"),
                    renderShareTabBar(h, s.shareTab, (tab) => Message.ShareTab({ tab })),
                    s.shareTab === "live" &&
                      h.div.class("wb-bc-share-pane").children(
                        h.p.class("wb-dialog-hint").children(SYNC_EXPLANATION),
                        renderShareIdentityCard(h, {
                          personName: s.identityPersonName,
                          deviceName: s.identityDeviceName,
                          disabled: s.busy,
                          onPersonNameChange: (value) => Message.IdentityPersonName({ value }),
                          onDeviceNameChange: (value) => Message.IdentityDeviceName({ value }),
                        }),
                        syncSettingsError !== "" &&
                          h.p
                            .class("wb-dialog-hint wb-sync-error")
                            .attr("role", "alert")
                            .children(syncSettingsError),
                        s.syncEnabled
                          ? h.div.class("wb-sync-active").children(
                              h.p
                                .class("wb-sync-status-line")
                                .attr("role", "status")
                                .children(syncStatusDetail),
                              h.div.class("wb-sync-link-group").children(
                                h.label
                                  .class("wb-sync-link-label")
                                  .children("Co-planner link (can edit)"),
                                h.div.class("wb-sync-link").children(
                                  h.input
                                    .attr("type", "text")
                                    .attr("readonly", "")
                                    .attr("aria-label", `${SYNC_INVITE_LINK_LABEL} (can edit)`)
                                    .attr("spellcheck", "false")
                                    .value(s.syncShareLink),
                                  h.button
                                    .attr("type", "button")
                                    .class("wb-btn wb-btn--primary wb-btn--small")
                                    .disabled(s.busy || s.syncShareLink === "")
                                    .on("click", Message.Copy({ text: s.syncShareLink }))
                                    .children(SYNC_COPY_LINK_LABEL),
                                ),
                              ),
                              h.div.class("wb-sync-link-group").children(
                                h.label
                                  .class("wb-sync-link-label")
                                  .children("Read-only link (view only)"),
                                h.div.class("wb-sync-link").children(
                                  h.input
                                    .attr("type", "text")
                                    .attr("readonly", "")
                                    .attr("aria-label", "Read-only link (view only)")
                                    .attr("spellcheck", "false")
                                    .value(
                                      s.syncReadOnlyShareLink !== ""
                                        ? s.syncReadOnlyShareLink
                                        : toReadOnlyShareUrl(s.syncShareLink),
                                    ),
                                  h.button
                                    .attr("type", "button")
                                    .class("wb-btn wb-btn--small")
                                    .disabled(
                                      s.busy ||
                                        (s.syncReadOnlyShareLink === "" && s.syncShareLink === ""),
                                    )
                                    .on(
                                      "click",
                                      Message.Copy({
                                        text:
                                          s.syncReadOnlyShareLink !== ""
                                            ? s.syncReadOnlyShareLink
                                            : toReadOnlyShareUrl(s.syncShareLink),
                                      }),
                                    )
                                    .children("Copy view-only"),
                                ),
                              ),
                              renderSeenDevicesSection(h, s.syncSeenDevices),
                              h.div
                                .class("wb-sync-actions")
                                .children(
                                  s.syncIsOwner &&
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small")
                                      .disabled(s.busy)
                                      .on("click", Message.RotateSyncLink())
                                      .children(SYNC_ROTATE_LINK_LABEL),
                                  !s.syncIsOwner &&
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small")
                                      .disabled(s.busy)
                                      .on("click", Message.DisableSync())
                                      .children(SYNC_LEAVE_LABEL),
                                  s.syncIsOwner &&
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small wb-sync-disable")
                                      .disabled(s.busy)
                                      .on("click", Message.StopSharingForEveryone())
                                      .children(SYNC_STOP_SHARING_LABEL),
                                ),
                              s.syncIsOwner
                                ? [
                                    h.p.class("wb-dialog-hint").children(SYNC_STOP_SHARING_HINT),
                                    renderCoOwnerLinkDetails(h, {
                                      coOwnerLink: s.syncCoOwnerLink,
                                      disabled: s.busy,
                                      onCopy: (text) => Message.Copy({ text }),
                                    }),
                                  ]
                                : h.p.class("wb-bc-guest-note").children(SYNC_GUEST_OWNER_NOTE),
                            )
                          : h.button
                              .attr("type", "button")
                              .class("wb-btn wb-btn--primary")
                              .disabled(s.busy)
                              .on("click", Message.EnableSync())
                              .children(SYNC_ENABLE_LABEL),
                        h.details.class("wb-sync-advanced").children(
                          h.summary("Advanced"),
                          h.label.class("wb-sync-relay").children(
                            h.span(SYNC_RELAY_INPUT_LABEL),
                            h.input
                              .attr("type", "text")
                              .attr("inputmode", "url")
                              .attr("autocomplete", "off")
                              .attr("spellcheck", "false")
                              .attr("placeholder", SYNC_RELAY_PLACEHOLDER)
                              .attr("disabled", s.busy || s.syncEnabled ? "" : undefined)
                              .value(s.syncRelayUrl)
                              .on("input", ({ value }) => Message.SyncRelayUrl({ url: value })),
                          ),
                        ),
                      ),
                    s.shareTab === "snapshot" &&
                      renderSnapshotShareTab(h, {
                        stripNotes: s.snapshotStripNotes,
                        url: s.snapshotUrl,
                        encodedBytes: s.snapshotEncodedBytes,
                        tooLargeForUrl: s.snapshotTooLarge,
                        busy: s.busy,
                        error: s.snapshotError,
                        onToggleStripNotes: (checked) => Message.SnapshotStripNotes({ checked }),
                        onGenerate: Message.GenerateSnapshotLink(),
                        onCopyUrl: (url) => Message.Copy({ text: url }),
                        onDownloadJson: Message.DownloadSnapshotJson(),
                      }),
                    s.shareTab === "passport" &&
                      renderPassportShareTab(h, {
                        trip,
                        theme: s.passportTheme,
                        busy: s.busy,
                        onSelectTheme: (theme) => Message.PassportTheme({ theme }),
                        onDownloadPng: Message.DownloadPassportPng(),
                        onDownloadSvg: Message.DownloadPassportSvg(),
                      }),
                    s.saved !== "" &&
                      h.p.class("wb-dialog-hint").attr("role", "status").children(s.saved),
                    h.footer(button("Done", Message.Close())),
                  ),
              s.dialog === "settings" &&
                h.form.on("submit", Message.SaveSettings()).children(
                  modalHeader("Trip settings"),
                  h.label(
                    "Trip name",
                    h.input
                      .value(s.title)
                      .on("input", ({ value }) => Message.Draft({ key: "title", value })),
                  ),
                  h.label(
                    "Fuzzy timeframe (optional)",
                    h.input
                      .attr("placeholder", "e.g. Late Oct · ~5 days")
                      .value(s.window)
                      .on("input", ({ value }) => Message.Draft({ key: "window", value })),
                  ),
                  h.div.class("wb-dialog-row").children(
                    h.label(
                      "Start date (optional)",
                      h.input
                        .attr("type", "date")
                        .value(s.startDate)
                        .on("input", ({ value }) => Message.Draft({ key: "startDate", value })),
                    ),
                    h.label(
                      "Base currency",
                      h.input
                        .attr("maxlength", "3")
                        .attr("list", CURRENCY_DATALIST_ID)
                        .attr("placeholder", "e.g. AUD")
                        .value(s.currency)
                        .on("input", ({ value }) => Message.Draft({ key: "currency", value })),
                      h.datalist
                        .attr("id", CURRENCY_DATALIST_ID)
                        .children(
                          COMMON_CURRENCIES.map((code) =>
                            h.option.key(code).attr("value", code).children(code),
                          ),
                        ),
                    ),
                  ),
                  h.section
                    .class("wb-sync")
                    .attrs({
                      "aria-label": SYNC_SECTION_TITLE,
                      "data-wb-sync-settings": "",
                    })
                    .children(
                      h.div
                        .class("wb-sync-heading")
                        .children(
                          h.h3(SYNC_SECTION_TITLE),
                          h.p
                            .class("wb-dialog-hint")
                            .children(
                              s.syncEnabled
                                ? syncStatusDetail
                                : "Saved only on this device until you create a share link.",
                            ),
                        ),
                      h.button
                        .attr("type", "button")
                        .class("wb-btn wb-btn--small")
                        .disabled(s.busy)
                        .on("click", Message.SyncSettings())
                        .children(s.syncEnabled ? "Manage sharing…" : "Share trip…"),
                    ),
                  (() => {
                    const tilePlan = computeTripTilePlan(trip);
                    const savedPack =
                      s.offlineMapStatus !== null &&
                      s.offlineMapStatus.tripId === trip.id &&
                      s.offlineMapStatus.cachedTiles > 0
                        ? s.offlineMapStatus
                        : null;
                    const progress = s.offlineMapProgress;
                    const pct =
                      progress && progress.total > 0
                        ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
                        : 0;
                    const estimateText =
                      tilePlan.tileCount === 0
                        ? "Add mapped places to download offline street tiles"
                        : `${tilePlan.regions.length} ${tilePlan.regions.length === 1 ? "city" : "cities"} · ~${tilePlan.tileCount.toLocaleString()} tiles (~${formatOfflineBytes(tilePlan.estimatedBytes)})`;
                    const progressText =
                      progress === null || progress.phase === "style"
                        ? "Preparing map style…"
                        : `Downloading tiles… ${progress.completed.toLocaleString()} / ${progress.total.toLocaleString()} · ${formatOfflineBytes(progress.bytes)}`;
                    return h.section
                      .class("wb-offline-map")
                      .attrs({
                        "aria-label": "Offline street map",
                        "data-wb-offline-map-settings": "",
                      })
                      .children(
                        h.div
                          .class("wb-offline-map__head")
                          .children(
                            h.div
                              .class("wb-offline-map__heading")
                              .children(
                                h.h3("Offline street map"),
                                h.p.class("wb-dialog-hint").children(estimateText),
                              ),
                            savedPack !== null &&
                              !s.offlineMapBusy &&
                              h.span
                                .class("wb-offline-map__badge")
                                .children(
                                  `Saved offline · ${savedPack.cachedTiles.toLocaleString()} tiles (${formatOfflineBytes(savedPack.totalBytes)})`,
                                ),
                          ),
                        s.offlineMapBusy
                          ? h.div.class("wb-offline-map__progress-wrap").children(
                              h.div
                                .class("wb-offline-map__bar")
                                .attrs({
                                  role: "progressbar",
                                  "aria-valuemin": "0",
                                  "aria-valuemax": "100",
                                  "aria-valuenow": String(pct),
                                })
                                .children(
                                  h.div
                                    .class("wb-offline-map__bar-fill")
                                    .attr("style", `width: ${pct}%`),
                                ),
                              h.div
                                .class("wb-offline-map__progress-row")
                                .children(
                                  h.span.class("wb-offline-map__status").children(progressText),
                                  h.button
                                    .attr("type", "button")
                                    .class("wb-btn wb-btn--small")
                                    .on("click", Message.CancelOfflineMap())
                                    .children("Cancel"),
                                ),
                            )
                          : h.div.class("wb-offline-map__actions").children(
                              savedPack !== null
                                ? [
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small")
                                      .disabled(s.busy || tilePlan.tileCount === 0)
                                      .on("click", Message.DownloadOfflineMap())
                                      .children("Update"),
                                    h.button
                                      .attr("type", "button")
                                      .class("wb-btn wb-btn--small wb-sync-disable")
                                      .disabled(s.busy)
                                      .on("click", Message.RemoveOfflineMap())
                                      .children("Remove"),
                                  ]
                                : h.button
                                    .attr("type", "button")
                                    .class("wb-btn wb-btn--small")
                                    .disabled(s.busy || tilePlan.tileCount === 0)
                                    .on("click", Message.DownloadOfflineMap())
                                    .children("Download city maps"),
                            ),
                        s.offlineMapError !== "" &&
                          h.p
                            .class("wb-dialog-hint wb-offline-map__error")
                            .attr("role", "status")
                            .children(s.offlineMapError),
                      );
                  })(),
                  h.section
                    .class("wb-fx")
                    .attrs({
                      "aria-label": "Exchange rates",
                    })
                    .children(
                      h.div.class("wb-fx-head").children(
                        h.div
                          .class("wb-fx-heading")
                          .children(
                            h.h3("Exchange rates"),
                            h.p
                              .class("wb-dialog-hint")
                              .children(
                                `1 unit of a foreign currency = rate in ${baseCurrency || "the base currency"}. Used for costs without a fixed rate.`,
                              ),
                          ),
                        h.button
                          .attr("type", "button")
                          .class("wb-btn wb-btn--small")
                          .disabled(s.busy || s.fxBusy || s.fxRows.length === 0)
                          .attr(
                            "title",
                            s.fxRows.length === 0
                              ? "Add a foreign currency below to refresh live rates"
                              : "Fetch latest exchange rates",
                          )
                          .on("click", Message.RefreshFx())
                          .children(s.fxBusy ? "Refreshing…" : "Refresh live rates"),
                      ),
                      s.fxRows.length === 0
                        ? h.p
                            .class("wb-dialog-hint wb-fx-empty")
                            .children(
                              "Add a currency below (or add a cost in another currency) to enable live rate refreshes.",
                            )
                        : h.div.class("wb-fx-list").children(
                            s.fxRows.map((row) =>
                              h.div
                                .key(row.code)
                                .class("wb-fx-row")
                                .children(
                                  h.label.class("wb-fx-rate").children(
                                    h.span.class("wb-fx-code").children(`1 ${row.code} =`),
                                    h.input
                                      .attr("type", "text")
                                      .attr("inputmode", "decimal")
                                      .attr("autocomplete", "off")
                                      .attr("spellcheck", "false")
                                      .attr(
                                        "aria-label",
                                        `Rate for 1 ${row.code} in ${baseCurrency || "base currency"}`,
                                      )
                                      .value(row.value)
                                      .on("input", ({ value }) =>
                                        Message.FxRate({ code: row.code, value }),
                                      ),
                                    h.span.class("wb-fx-base").children(baseCurrency || "base"),
                                  ),
                                  h.div
                                    .class("wb-fx-meta")
                                    .children(
                                      row.source === "manual"
                                        ? h.span
                                            .class("wb-fx-source-text")
                                            .children(FX_SOURCE_LABELS[row.source] ?? row.source)
                                        : h.span
                                            .class("wb-fx-pill", `wb-fx-pill--${row.source}`)
                                            .children(FX_SOURCE_LABELS[row.source] ?? row.source),
                                      row.used &&
                                        h.span.class("wb-fx-used").children("Used in trip"),
                                      row.updatedAt !== "" &&
                                        h.span
                                          .class("wb-fx-updated")
                                          .children(`Updated ${formatFxDate(row.updatedAt)}`),
                                    ),
                                ),
                            ),
                          ),
                      h.label.class("wb-fx-add").children(
                        h.span("Add currency"),
                        h.select
                          .value("")
                          .on("change", ({ value }) =>
                            value === "" ? undefined : Message.FxAdd({ code: value }),
                          )
                          .children(
                            h.option.attr("value", "").children("Choose currency…"),
                            availableFxCurrencies.map((code) =>
                              h.option.key(code).attr("value", code).children(code),
                            ),
                          ),
                      ),
                    ),
                  trip.source &&
                    h.p.class("wb-dialog-hint wb-dialog-source").children("Source: ", trip.source),
                  s.saved !== "" &&
                    h.p.class("wb-dialog-hint").attr("role", "status").children(s.saved),
                  renderExportSection(h, trip, s.busy, {
                    onExportIcs: Message.ExportIcs(),
                    onExportGpx: Message.ExportGpx(),
                    onPrintDossier: Message.PrintDossier(),
                    onExportJson: Message.Export(),
                    onOpenFieldGuide: Message.OpenFieldGuide({ tab: "countries" }),
                  }),
                  h.div
                    .class("wb-dialog-tools")
                    .children(button("Duplicate trip", Message.Duplicate())),
                  h.section
                    .class("wb-danger-zone")
                    .attr("aria-label", "Danger zone")
                    .children(
                      h.span
                        .class("wb-danger-zone__label")
                        .children("Remove this trip from this device"),
                      h.button
                        .attr("type", "button")
                        .class("wb-btn wb-btn--small wb-sync-disable")
                        .disabled(s.busy)
                        .on("click", Message.Remove())
                        .children("Delete trip…"),
                    ),
                  h.footer(
                    closeBtn,
                    h.button
                      .class("wb-btn wb-btn--primary")
                      .attr("type", "submit")
                      .disabled(s.busy)
                      .children("Save settings"),
                  ),
                ),
              s.dialog === "paste-import" &&
                (() => {
                  const activeGroup =
                    s.quickImportGroupId !== ""
                      ? trip.entries.find(
                          (candidate) =>
                            candidate.id === s.quickImportGroupId && candidate.kind === "group",
                        )
                      : undefined;
                  const pasteOptions = {
                    ...(s.pasteTargetDayId !== "" ? { targetDayId: s.pasteTargetDayId } : {}),
                    mode: s.quickImportMode,
                    ...(activeGroup !== undefined ? { targetGroupId: activeGroup.id } : {}),
                  };
                  const pastePreview = parsePastedItinerary(s.pasteText, trip, pasteOptions);
                  const modeChoices: ReadonlyArray<{ id: PasteImportMode; label: string }> = [
                    { id: "auto", label: "Auto" },
                    { id: "stay-options", label: "Stay options" },
                    { id: "flight-options", label: "Flight options" },
                  ];
                  const pastePlaceholder =
                    s.quickImportMode === "stay-options"
                      ? "Paste Booking.com, Airbnb, or Google Hotels links or text…"
                      : s.quickImportMode === "flight-options"
                        ? "Paste a Google Flights itinerary or flight snippet…"
                        : "Paste a rough itinerary, booking confirmation, or Google Maps links…";
                  const pasteTip =
                    s.quickImportMode === "stay-options"
                      ? "Tip: paste one or more Booking.com, Airbnb, Google Hotels, or hotel blurbs to compare options."
                      : s.quickImportMode === "flight-options"
                        ? "Tip: paste flight snippets with airline/codes (e.g. SYD → CDG, AF168, $1,200) to compare options."
                        : "Tip: include Day 1 headings, times (9am), durations (2h), costs (€12), flight codes (AF168), or Google/Apple Maps links.";
                  const entryCount = pastePreview.actions.filter(
                    (action) => action.op === "entry.add",
                  ).length;
                  const dayCount = pastePreview.actions.filter(
                    (action) => action.op === "day.add",
                  ).length;
                  const placeCount = pastePreview.actions.filter(
                    (action) => action.op === "place.add",
                  ).length;
                  const badgeParts: string[] = [];
                  if (dayCount > 0) {
                    badgeParts.push(plural(dayCount, "day"));
                  }
                  if (entryCount > 0) {
                    badgeParts.push(plural(entryCount, "item"));
                  }
                  if (placeCount > 0) {
                    badgeParts.push(plural(placeCount, "place"));
                  }
                  return h.form
                    .class("wb-paste-dialog")
                    .on("submit", Message.SubmitPasteImport())
                    .children(
                      modalHeader("Quick import"),
                      h.p
                        .class("wb-dialog-hint")
                        .children(
                          "Creates a reviewable suggestion card in your outline so nothing changes until you accept.",
                        ),
                      h.div
                        .class("wb-paste-modes")
                        .attr("role", "group")
                        .attr("aria-label", "Import mode")
                        .children(
                          modeChoices.map((choice) => {
                            const active = s.quickImportMode === choice.id;
                            return h.button
                              .key(`qimode:${choice.id}`)
                              .attr("type", "button")
                              .class("wb-paste-mode", active && "is-active")
                              .attr("aria-pressed", active ? "true" : "false")
                              .on("click", Message.QuickImportMode({ mode: choice.id }))
                              .children(choice.label);
                          }),
                        ),
                      activeGroup !== undefined &&
                        h.div
                          .class("wb-paste-group-pill")
                          .children(
                            h.span.children(`Adding to “${activeGroup.title}”`),
                            h.button
                              .attr("type", "button")
                              .class("wb-paste-group-pill__clear")
                              .attr("aria-label", `Stop adding to ${activeGroup.title}`)
                              .on("click", Message.ClearQuickImportGroup())
                              .children("×"),
                          ),
                      trip.days.length > 0 &&
                        activeGroup === undefined &&
                        h.label.class("wb-paste-day").children(
                          h.span("Target day (optional)"),
                          h.select
                            .value(s.pasteTargetDayId)
                            .on("change", ({ value }) => Message.PasteTargetDay({ dayId: value }))
                            .children(
                              h.option.attr("value", "").children("Auto-detect / trip-wide"),
                              trip.days.map((day) =>
                                h.option
                                  .key(day.id)
                                  .attr("value", day.id)
                                  .children(
                                    day.kind === "bucket" ? `${day.title} (ideas)` : day.title,
                                  ),
                              ),
                            ),
                        ),
                      h.label.class("wb-paste-field").children(
                        h.span("Text to import"),
                        h.textarea
                          .class("wb-paste-textarea")
                          .attr("rows", "7")
                          .attr("placeholder", pastePlaceholder)
                          .value(s.pasteText)
                          .on("input", ({ value }) => Message.PasteText({ value })),
                      ),
                      pastePreview.actions.length > 0
                        ? h.section
                            .class("wb-paste-preview")
                            .attr("aria-live", "polite")
                            .children(
                              h.div
                                .class("wb-paste-preview__head")
                                .children(
                                  h.strong
                                    .class("wb-paste-preview__title")
                                    .children(pastePreview.title),
                                  badgeParts.length > 0 &&
                                    h.span
                                      .class("wb-paste-preview__badge")
                                      .children(badgeParts.join(" · ")),
                                ),
                              pastePreview.summaryLines.length > 0 &&
                                h.ul
                                  .class("wb-paste-preview__list")
                                  .children(
                                    pastePreview.summaryLines.map((line, index) =>
                                      h.li.key(`${index}:${line}`).children(line),
                                    ),
                                  ),
                              pastePreview.warnings.length > 0 &&
                                h.ul
                                  .class("wb-paste-preview__warnings")
                                  .children(
                                    pastePreview.warnings.map((warning, index) =>
                                      h.li.key(`${index}:${warning}`).children(warning),
                                    ),
                                  ),
                            )
                        : pastePreview.warnings.length > 0
                          ? h.p
                              .class("wb-paste-empty is-warning")
                              .attr("role", "status")
                              .children(pastePreview.warnings[0])
                          : h.p.class("wb-paste-empty").children(pasteTip),
                      h.footer(
                        closeBtn,
                        h.button
                          .class("wb-btn wb-btn--primary")
                          .attr("type", "submit")
                          .disabled(s.busy || pastePreview.actions.length === 0)
                          .children("Create suggestion card"),
                      ),
                    );
                })(),
              s.dialog === "delete" &&
                h.div(
                  h.h2("Delete trip?"),
                  h.p
                    .class("wb-dialog-intro")
                    .children(`Remove “${trip.title}” from this browser? This cannot be undone.`),
                  h.footer(closeBtn, button("Delete trip", Message.ConfirmRemove(), true)),
                ),
              s.dialog === "agent" &&
                (() => {
                  const agentSnippets = formatAgentOwnerSnippets(
                    s.identityPersonName,
                    MCP_SERVER_PATH,
                    typeof window !== "undefined" ? window.location.origin : undefined,
                  );
                  return h.div.class("wb-agent-dialog").children(
                    modalHeader("Connect an AI agent"),
                    h.p
                      .class("wb-dialog-intro")
                      .children(
                        "Connect Gemini, Claude, ChatGPT, Antigravity, or OpenCode so your assistant can plan alongside you with full undo history.",
                      ),
                    agentSnippets.hint !== "" &&
                      h.p.class("wb-agent-owner-hint").children(agentSnippets.hint),
                    h.section.class("wb-agent-connect").children(
                      h.h3("Remote MCP (Gemini, Claude.ai, Claude mobile & ChatGPT)"),
                      h.p
                        .class("wb-dialog-hint")
                        .children(
                          "Connect once in Settings → Connected Apps / Connectors with your name (no account needed). Paste existing Share links on the consent screen or paste new links and create trips right inside chat. Trip keys stay encrypted inside an isolated keyring unlocked only by your app's token; revoking any trip's Share link cuts off access to that trip immediately.",
                        ),
                      h.div.class("wb-code-block").children(
                        h.div.class("wb-code-head").children(
                          h.span.class("wb-code-label").children("Remote MCP URL"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .on("click", Message.Copy({ text: agentSnippets.remoteMcpUrl }))
                            .children("Copy"),
                        ),
                        h.pre(agentSnippets.remoteMcpUrl),
                      ),
                    ),
                    h.section.class("wb-agent-connect").children(
                      h.h3("Local CLI (waybook-mcp — 100% E2EE)"),
                      h.p
                        .class("wb-dialog-hint")
                        .children(
                          "Pair your local CLI once to link this trip. All agent edits stay in History and can be undone in one click.",
                        ),
                      h.div.class("wb-code-block").children(
                        h.div.class("wb-code-head").children(
                          h.span.class("wb-code-label").children("Pair waybook-mcp"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .on("click", Message.Copy({ text: agentSnippets.pairCommand }))
                            .children("Copy"),
                        ),
                        h.pre(agentSnippets.pairCommand),
                      ),
                      h.div.class("wb-code-block").children(
                        h.div.class("wb-code-head").children(
                          h.span.class("wb-code-label").children("Claude Code MCP command"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .on("click", Message.Copy({ text: agentSnippets.claudeCommand }))
                            .children("Copy"),
                        ),
                        h.pre(agentSnippets.claudeCommand),
                      ),
                      h.div.class("wb-code-block").children(
                        h.div.class("wb-code-head").children(
                          h.span.class("wb-code-label").children("opencode.json snippet"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .on("click", Message.Copy({ text: agentSnippets.opencodeJson }))
                            .children("Copy"),
                        ),
                        h.pre(agentSnippets.opencodeJson),
                        h.p
                          .class("wb-code-note")
                          .children(`Stdio server: ${agentSnippets.stdioCommand}`),
                      ),
                      h.div.class("wb-code-block").children(
                        h.div.class("wb-code-head").children(
                          h.span
                            .class("wb-code-label")
                            .children("Claude Desktop (claude_desktop_config.json)"),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .on("click", Message.Copy({ text: agentSnippets.claudeDesktopJson }))
                            .children("Copy"),
                        ),
                        h.pre(agentSnippets.claudeDesktopJson),
                      ),
                    ),
                    h.details.class("wb-agent-raw").children(
                      h.summary("Self-hosted HTTP, WebMCP & developer tools"),
                      h.section.class("wb-agent-connect").children(
                        h.h3("Self-hosted Streamable HTTP (waybook-mcp --http)"),
                        h.div.class("wb-code-block").children(
                          h.div.class("wb-code-head").children(
                            h.span.class("wb-code-label").children("Launch HTTP MCP server"),
                            h.button
                              .attr("type", "button")
                              .class("wb-btn wb-btn--small")
                              .on("click", Message.Copy({ text: agentSnippets.httpServerCommand }))
                              .children("Copy"),
                          ),
                          h.pre(agentSnippets.httpServerCommand),
                          h.p
                            .class("wb-code-note")
                            .children(
                              "Expose over Tailscale Funnel or Cloudflare Tunnel so decryption never leaves your own hardware.",
                            ),
                        ),
                      ),
                      h.section.class("wb-webmcp").children(
                        h.h3("In-browser tools (WebMCP)"),
                        h.p
                          .class("wb-dialog-hint")
                          .attr("role", "status")
                          .children(
                            s.webmcpStatus.supported
                              ? `Active in this tab — ${s.webmcpStatus.registeredCount} tools registered via ${s.webmcpStatus.surface} (compatible with Gemini in Chrome).`
                              : "Not supported by this browser yet (try Gemini in Chrome). Use Remote MCP or waybook-mcp above.",
                          ),
                      ),
                      h.div.class("wb-bridge-panel").children(
                        h.div.class("wb-bridge-status").children(
                          h.span
                            .class("wb-bridge-dot", s.bridgeConnected && "is-live")
                            .attr("aria-hidden", "true"),
                          h.span
                            .class("wb-bridge-status-label")
                            .attr("role", "status")
                            .children(
                              s.bridgeConnected
                                ? `Bridge live · ${BRIDGE_ORIGIN_LABEL}`
                                : s.bridgeError !== ""
                                  ? s.bridgeError
                                  : "Bridge offline",
                            ),
                          h.button
                            .attr("type", "button")
                            .class("wb-btn wb-btn--small")
                            .disabled(s.bridgeBusy)
                            .on("click", Message.ToggleBridge())
                            .children(
                              s.bridgeBusy
                                ? "Checking…"
                                : s.bridgeConnected
                                  ? "Disconnect"
                                  : "Connect local bridge",
                            ),
                        ),
                        h.div.class("wb-code-block").children(
                          h.div.class("wb-code-head").children(
                            h.span
                              .class("wb-code-label")
                              .children("Live sync bridge (in packages/travel-planner)"),
                            h.button
                              .attr("type", "button")
                              .class("wb-btn wb-btn--small")
                              .on("click", Message.Copy({ text: BRIDGE_COMMAND }))
                              .children("Copy"),
                          ),
                          h.pre(BRIDGE_COMMAND),
                        ),
                      ),
                      h.p
                        .class("wb-dialog-hint")
                        .children(
                          "Console API: run window.waybook.describe() in DevTools to inspect available methods and action schemas.",
                        ),
                      s.previewItems.length > 0 &&
                        h.div
                          .class("wb-agent-preview")
                          .attr("aria-live", "polite")
                          .children(
                            h.h3("Proposed changes"),
                            h.ul(
                              s.previewItems.map((item) =>
                                h.li
                                  .key(item.id)
                                  .class(`wb-change wb-change--${item.kind}`)
                                  .children(
                                    h.span.class("wb-change-badge").children(item.kind),
                                    h.span
                                      .class("wb-change-body")
                                      .children(
                                        h.span.class("wb-change-summary").children(item.summary),
                                        item.detail &&
                                          h.span.class("wb-change-detail").children(item.detail),
                                      ),
                                  ),
                              ),
                            ),
                          ),
                      h.label(
                        "Proposal JSON",
                        h.textarea
                          .attr("rows", "8")
                          .attr("spellcheck", "false")
                          .attr("placeholder", "Paste a Waybook batch here…")
                          .value(s.json)
                          .on("input", ({ value }) => Message.Draft({ key: "json", value })),
                      ),
                      h.div
                        .class("wb-dialog-tools")
                        .children(
                          button("Preview", Message.Preview()),
                          button(
                            "Apply changes",
                            Message.Apply(),
                            true,
                            s.previewItems.length === 0,
                          ),
                        ),
                      h.details
                        .class("wb-agent-raw")
                        .children(
                          h.summary("Inspect current trip JSON"),
                          h.pre(JSON.stringify(trip, null, 2)),
                        ),
                    ),
                    h.footer(button("Done", Message.Close())),
                  );
                })(),
              s.dialog !== "share" && errorBanner,
            ),
        trip && renderPrintDossier(h, trip),
        trip &&
          s.dialog === "budget" &&
          renderBudgetSplitModal(h, {
            trip,
            tab: s.budgetTab,
            quickExpense: s.budgetQuickExpense,
            newTravelerName: s.budgetNewTravelerName,
            busy: s.busy,
            readOnly: isReadOnly,
            statusMessage: s.budgetStatus,
            onClose: Message.Close(),
            onSelectTab: (tab) => Message.BudgetTab({ tab }),
            onQuickExpenseChange: (patch) => Message.BudgetQuickExpenseChange(patch),
            onSubmitQuickExpense: Message.BudgetSubmitQuickExpense(),
            onUpdateActualCost: (entryId, rawAmount) =>
              Message.BudgetUpdateActualCost({ entryId, rawAmount }),
            onNewTravelerNameChange: (value) => Message.BudgetNewTravelerName({ value }),
            onAddTraveler: Message.BudgetAddTraveler(),
            onRemoveTraveler: (travelerId) => Message.BudgetRemoveTraveler({ travelerId }),
            onCopySettleUp: (text) => Message.Copy({ text }),
          }),
        trip &&
          s.dialog === "readiness" &&
          renderReadinessModal(h, {
            trip,
            todayIso,
            tab: s.readinessTab,
            draftText: s.readinessDraftText,
            busy: s.busy,
            savedMessage: s.readinessStatus,
            onClose: Message.Close(),
            onSelectTab: (tab) => Message.ReadinessTab({ tab }),
            onDraftChange: (value) => Message.ReadinessDraft({ value }),
            onAddItem: (category) => Message.ReadinessAddItem({ category }),
            onToggleItem: (id, done) => Message.ReadinessToggleItem({ id, done }),
            onDeleteItem: (id) => Message.ReadinessDeleteItem({ id }),
            onGeneratePrep: Message.ReadinessGeneratePrep(),
            onGeneratePacking: Message.ReadinessGeneratePacking(),
            onExportRadarIcs: Message.ReadinessExportIcs(),
            onJumpToEntry: (entryId) => Message.ReadinessJumpToEntry({ entryId }),
            warnGapCount,
            unbookedCount,
            unlocatedPlaceCount,
            onFilterGaps: Message.MastMenuAction({ action: "gaps" }),
            onFilterUnbooked: Message.MastMenuAction({ action: "unbooked" }),
            onLocatePlaces: Message.LocateUnlocatedPlaces({}),
          }),
        trip &&
          s.dialog === "field-guide" &&
          renderFieldGuideModal(h, {
            trip,
            tab: s.fieldGuideTab,
            selectedCountryCode: s.fieldGuideCountryCode,
            countrySearch: s.fieldGuideSearch,
            draftCategory: s.fieldCardDraftCategory,
            draftHeadline: s.fieldCardDraftHeadline,
            draftDetail: s.fieldCardDraftDetail,
            busy: s.busy,
            savedMessage: s.saved,
            onClose: Message.Close(),
            onSelectTab: (tab) => Message.FieldGuideTab({ tab }),
            onSelectCountry: (code) => Message.FieldGuideCountry({ code }),
            onSearchCountry: (value) => Message.FieldGuideSearch({ value }),
            onApplyPreset: (presetId) => Message.FieldCardApplyPreset({ presetId }),
            onChangeCategory: (category) => Message.FieldCardCategory({ category }),
            onChangeHeadline: (value) => Message.FieldCardHeadline({ value }),
            onChangeDetail: (value) => Message.FieldCardDetail({ value }),
            onSaveCard: Message.SaveFieldCard(),
            onClearCard: Message.ClearFieldCard(),
            onShowFullscreenCard: Message.ShowFieldCardFullscreen(),
          }),
        s.ticketModal !== null &&
          renderTicketViewerModal(h, s.ticketModal, {
            onClose: Message.CloseTicket(),
            onCopy: (text) => Message.Copy({ text }),
            onSwitchQrMode: (mode) => Message.SwitchTicketQrMode({ mode }),
            onRemoveAttachment: (id) => Message.RemoveVaultAttachment({ id }),
          }),
        trip &&
          s.fieldCardFullscreen &&
          (() => {
            const headline =
              s.fieldCardDraftHeadline.trim() !== ""
                ? s.fieldCardDraftHeadline.trim()
                : (trip.fieldCard?.headline ?? "");
            const detail =
              s.fieldCardDraftHeadline.trim() !== ""
                ? s.fieldCardDraftDetail.trim()
                : (trip.fieldCard?.detail ?? "");
            const category =
              s.fieldCardDraftHeadline.trim() !== ""
                ? s.fieldCardDraftCategory
                : (trip.fieldCard?.category ?? "medical");
            const display = buildFieldCardDisplay(
              { category, headline, ...(detail !== "" ? { detail } : {}) },
              detectTripCountries(trip),
            );
            return renderFieldCardFullscreenOverlay(h, display, {
              onClose: Message.CloseFieldCardFullscreen(),
              onCopy: (text) => Message.Copy({ text }),
            });
          })(),
        renderFormulaPopover(),
        renderDayJumpPopover(),
        s.dialog === "commands" &&
          CommandPalette(h, {
            key: "commands",
            props: {
              hasTrip: Boolean(trip),
              hasFlights,
            },
            onEmit: {
              Run: ({ id }) => Message.RunCommand({ id }),
              Close: () => Message.CloseCommands(),
            },
          }),
      );
  },
});
