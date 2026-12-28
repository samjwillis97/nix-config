// Pure Calm Notion Canvas render helpers and state/action builders for Bundle C:
// Budget & Group Split modal, Entry Drawer Spend & Split fields, Choice Group +1/Veto
// reaction pills, Enhanced Share tabs (Live Sync / Snapshot Link / Waybook Passport),
// and Read-Only viewer banner/helpers.

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import {
  computeBalances,
  computeSpendSummary,
  formatSettleUpText,
  type ExpenseRow,
  type GroupBalances,
  type SpendSummary,
} from "./expenses.ts";
import { COMMON_CURRENCIES, currencyDigits, formatMoney, parseDecimalInput } from "./fx.ts";
import {
  formatAgentActorLabel,
  formatHumanActorLabel,
  sanitizeIdentityField,
  type DeviceIdentity,
} from "./identity.ts";
import { computePassportStats, renderPassportCardSvg, type PassportCardTheme } from "./passport.ts";
import { defaultMobileTab } from "./mobile/types.ts";
import { encode } from "./store.ts";
import { parseShareLink } from "./syncCrypto.ts";
import type { SyncDeviceSummary } from "./syncEngine.ts";
import type {
  Action,
  ChoiceVote,
  Entry,
  ExpenseSplit,
  SplitMode,
  Traveler,
  Trip,
} from "./types.ts";

export type BundleCBuilder<Msg, Props = unknown> = View.WithTags<Msg, Props, Html.Elements>;

type BudgetModalTab = "budget" | "split";
export type ShareModalTab = "live" | "snapshot" | "passport";
export type ReadOnlySource = "snapshot" | "share";

export const VOTER_NAME_STORAGE_KEY = "waybook:voterName";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface QuickExpenseDraft {
  readonly title: string;
  readonly amount: string;
  readonly currency: string;
  readonly paidBy: string;
  readonly splitEqually: boolean;
}

export interface BudgetSplitModalProps<Msg> {
  readonly trip: Trip;
  readonly tab: BudgetModalTab;
  readonly quickExpense: QuickExpenseDraft;
  readonly newTravelerName: string;
  readonly busy: boolean;
  readonly readOnly: boolean;
  readonly statusMessage: string;
  readonly onClose: Msg;
  readonly onSelectTab: (tab: BudgetModalTab) => Msg;
  readonly onQuickExpenseChange: (patch: Partial<QuickExpenseDraft>) => Msg;
  readonly onSubmitQuickExpense: Msg;
  readonly onUpdateActualCost: (entryId: string, rawAmount: string) => Msg;
  readonly onNewTravelerNameChange: (value: string) => Msg;
  readonly onAddTraveler: Msg;
  readonly onRemoveTraveler: (travelerId: string) => Msg;
  readonly onCopySettleUp: (text: string) => Msg;
}

export interface SnapshotShareTabProps<Msg> {
  readonly stripNotes: boolean;
  readonly url: string;
  readonly encodedBytes: number;
  readonly tooLargeForUrl: boolean;
  readonly busy: boolean;
  readonly error: string;
  readonly onToggleStripNotes: (checked: boolean) => Msg;
  readonly onGenerate: Msg;
  readonly onCopyUrl: (url: string) => Msg;
  readonly onDownloadJson: Msg;
}

export interface PassportShareTabProps<Msg> {
  readonly trip: Trip;
  readonly theme: PassportCardTheme;
  readonly busy: boolean;
  readonly onSelectTheme: (theme: PassportCardTheme) => Msg;
  readonly onDownloadPng: Msg;
  readonly onDownloadSvg: Msg;
}

export interface ReadOnlyBannerProps<Msg> {
  readonly source: ReadOnlySource;
  readonly busy: boolean;
  readonly onSaveCopy: Msg;
  readonly onExit: Msg;
}

export interface ShareIdentityCardProps<Msg> {
  readonly personName: string;
  readonly deviceName: string;
  readonly disabled: boolean;
  readonly onPersonNameChange: (value: string) => Msg;
  readonly onDeviceNameChange: (value: string) => Msg;
}

export interface JoinIdentityBannerProps<Msg> {
  readonly trip: Trip;
  readonly personName: string;
  readonly deviceName: string;
  readonly addToSplit: boolean;
  readonly busy: boolean;
  readonly onPersonNameChange: (value: string) => Msg;
  readonly onDeviceNameChange: (value: string) => Msg;
  readonly onToggleAddToSplit: (checked: boolean) => Msg;
  readonly onSave: Msg;
  readonly onDismiss: Msg;
}

export interface AgentOwnerSnippets {
  readonly ownerName: string;
  readonly hint: string;
  readonly remoteMcpUrl: string;
  readonly pairCommand: string;
  readonly claudeCommand: string;
  readonly claudeDesktopJson: string;
  readonly opencodeJson: string;
  readonly stdioCommand: string;
  readonly httpServerCommand: string;
}

export interface VoteSummary {
  readonly upCount: number;
  readonly vetoCount: number;
  readonly upVoters: readonly string[];
  readonly vetoVoters: readonly string[];
  readonly upTooltip: string;
  readonly vetoTooltip: string;
}

export interface BudgetStripMeta {
  readonly bookedLabel: string;
  readonly plannedLabel: string;
  readonly ideasLabel: string;
  readonly actualLabel: string;
  readonly settleUpLabel: string;
  readonly showActual: boolean;
  readonly showSettleUp: boolean;
  readonly transferCount: number;
}

// Safely reads the stored voter name without throwing in non-browser/private contexts.
export function readVoterName(storage?: StorageLike | null): string {
  const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (target === null) {
    return "";
  }
  try {
    return (target.getItem(VOTER_NAME_STORAGE_KEY) ?? "").trim();
  } catch {
    return "";
  }
}

// Persists the current voter name in localStorage under waybook:voterName.
export function writeVoterName(name: string, storage?: StorageLike | null): string {
  const trimmed = name.trim();
  const target = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
  if (target === null || trimmed === "") {
    return trimmed;
  }
  try {
    target.setItem(VOTER_NAME_STORAGE_KEY, trimmed);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
  return trimmed;
}

// Defaults voter name to stored preference, falling back to the first declared traveler.
export function resolveDefaultVoterName(trip: Trip, storedName = readVoterName()): string {
  const trimmed = storedName.trim();
  if (trimmed !== "") {
    return trimmed;
  }
  return (trip.travelers?.[0]?.name ?? "").trim();
}

export function shouldDefaultMobileToToday(trip: Trip, todayIso: string): boolean {
  return defaultMobileTab(trip, todayIso) === "today";
}

export function formatMoneyInput(minor: number | undefined, currency: string): string {
  if (minor === undefined) {
    return "";
  }
  const digits = currencyDigits(currency);
  const value = minor / 10 ** digits;
  return digits === 0 ? String(Math.round(value)) : value.toFixed(digits);
}

export function parseMoneyMinor(
  raw: string,
  currency: string,
): {
  value: number | undefined;
  error?: string;
} {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { value: undefined };
  }
  const parsed = parseDecimalInput(trimmed);
  if (parsed === null || !Number.isFinite(parsed) || parsed < 0) {
    return { value: undefined, error: "Enter a non-negative amount." };
  }
  const digits = currencyDigits(currency);
  const minor = Math.round(parsed * 10 ** digits);
  if (!Number.isSafeInteger(minor) || minor < 0) {
    return { value: undefined, error: "Amount is out of range." };
  }
  return { value: minor };
}

export function formatSignedMoney(minor: number, currency: string): string {
  const absFormatted = formatMoney(Math.abs(minor), currency);
  if (minor > 0) {
    return `+${absFormatted}`;
  }
  if (minor < 0) {
    return `-${absFormatted}`;
  }
  return absFormatted;
}

export function formatVarianceLabel(varianceMinor: number, currency: string): string {
  if (varianceMinor === 0) {
    return "On budget";
  }
  const formatted = formatMoney(Math.abs(varianceMinor), currency);
  return varianceMinor > 0 ? `+${formatted} over` : `-${formatted} under`;
}

export function formatBudgetStripMeta(trip: Trip): BudgetStripMeta {
  const summary: SpendSummary = computeSpendSummary(trip);
  const balances: GroupBalances = computeBalances(trip);
  const transferCount = balances.transfers.length;
  return {
    bookedLabel: `Booked ${formatMoney(summary.bookedMinor, trip.currency)}`,
    plannedLabel: `Planned ${formatMoney(summary.plannedMinor, trip.currency)}`,
    ideasLabel:
      summary.ideasMinor > 0 ? `Ideas ${formatMoney(summary.ideasMinor, trip.currency)}` : "",
    actualLabel:
      summary.actualMinor > 0 ? `Actual ${formatMoney(summary.actualMinor, trip.currency)}` : "",
    settleUpLabel:
      transferCount > 0
        ? `· ${transferCount} ${transferCount === 1 ? "settle-up" : "settle-ups"}`
        : "",
    showActual: summary.actualMinor > 0,
    showSettleUp: transferCount > 0,
    transferCount,
  };
}

export function summarizeVotes(votes: Entry["votes"]): VoteSummary {
  const upVoters: string[] = [];
  const vetoVoters: string[] = [];
  if (votes !== undefined) {
    for (const [voter, vote] of Object.entries(votes)) {
      if (vote === "up") {
        upVoters.push(voter);
      } else if (vote === "veto") {
        vetoVoters.push(voter);
      }
    }
  }
  return {
    upCount: upVoters.length,
    vetoCount: vetoVoters.length,
    upVoters,
    vetoVoters,
    upTooltip: upVoters.length > 0 ? `+1: ${upVoters.join(", ")}` : "Vote +1 for this option",
    vetoTooltip: vetoVoters.length > 0 ? `Veto: ${vetoVoters.join(", ")}` : "Veto this option",
  };
}

// Toggles a single voter's vote on an option entry without overwriting other voters' keys.
export function buildToggledVotes(
  existing: Entry["votes"],
  voterName: string,
  vote: ChoiceVote,
): Record<string, ChoiceVote> {
  const voter = voterName.trim();
  const next: Record<string, ChoiceVote> = existing ? { ...existing } : {};
  if (voter === "") {
    return next;
  }
  if (next[voter] === vote) {
    delete next[voter];
  } else {
    next[voter] = vote;
  }
  return next;
}

// Parses `#share/<tripId>/<key>[/<writeToken>]` (with optional `?mode=view` or `?owner=<ownerToken>`)
// or cryptographic read-only `#view/<tripId>/<key>`.
export function parseShareLinkWithMode(hash: string): {
  tripId: string;
  key: string;
  readOnly: boolean;
  writeToken?: string;
  ownerToken?: string;
} | null {
  const parsed = parseShareLink(hash);
  if (parsed === null) {
    return null;
  }
  const queryIndex = hash.indexOf("?");
  const rawQuery = queryIndex === -1 ? "" : hash.slice(queryIndex + 1);
  const params = new URLSearchParams(rawQuery);
  const readOnly = parsed.readOnly === true || params.get("mode") === "view";
  if (readOnly) {
    return { tripId: parsed.tripId, key: parsed.key, readOnly: true };
  }
  return {
    tripId: parsed.tripId,
    key: parsed.key,
    readOnly: false,
    ...(parsed.writeToken !== undefined ? { writeToken: parsed.writeToken } : {}),
    ...(parsed.ownerToken !== undefined ? { ownerToken: parsed.ownerToken } : {}),
  };
}

export function isReadOnlyBannerText(source: ReadOnlySource): string {
  return source === "snapshot"
    ? "Viewing read-only snapshot · Save a copy to edit"
    : "Viewing read-only shared trip · Save a copy to edit";
}

// Formats the quiet preview label for the Share -> Live Sync identity card.
export function formatIdentityPreviewLabel(
  identity: Partial<DeviceIdentity> | null | undefined,
): string {
  return formatHumanActorLabel(identity) ?? "This device";
}

// Returns true when the trip already uses Group Split travelers and does not
// already include personName (case-insensitive).
export function shouldShowAddMeToSplit(trip: Trip, personName: string): boolean {
  const travelers = trip.travelers ?? [];
  if (travelers.length === 0) {
    return false;
  }
  const normalized = sanitizeIdentityField(personName).toLowerCase();
  if (normalized === "") {
    return true;
  }
  return !travelers.some((traveler) => traveler.name.trim().toLowerCase() === normalized);
}

// Formats the remote sync toast for human edits, falling back only when label is empty.
export function formatRemoteHumanSyncNotice(
  authorLabel: string | undefined,
  fallback: string,
): string {
  const trimmed = authorLabel?.trim() ?? "";
  return trimmed === "" ? fallback : `Updated by ${trimmed}`;
}

function escapeDoubleQuotedShell(value: string): string {
  return value.replace(/(["\\$`])/g, "\\$1");
}

const DEFAULT_REMOTE_MCP_ORIGIN = "https://waybook.williscloud.org";

// Builds copyable waybook-mcp snippets, attaching owner attribution when configured.
export function formatAgentOwnerSnippets(
  rawOwnerName: string,
  mcpServerPath: string,
  origin?: string,
): AgentOwnerSnippets {
  const ownerName = sanitizeIdentityField(rawOwnerName);
  const hasOwner = ownerName !== "";
  const quotedOwner = hasOwner ? escapeDoubleQuotedShell(ownerName) : "";
  const trimmedOrigin = origin?.trim() ?? "";
  const normalizedOrigin =
    trimmedOrigin.startsWith("https://") || trimmedOrigin.startsWith("http://")
      ? trimmedOrigin.replace(/\/+$/, "")
      : DEFAULT_REMOTE_MCP_ORIGIN;
  const remoteMcpUrl = `${normalizedOrigin}/mcp`;
  const pairCommand = hasOwner
    ? `WAYBOOK_OWNER="${quotedOwner}" waybook-mcp pair`
    : "waybook-mcp pair";
  const claudeCommand = hasOwner
    ? `claude mcp add waybook -- node ${mcpServerPath} --owner "${quotedOwner}"`
    : `claude mcp add waybook -- node ${mcpServerPath}`;
  const claudeDesktopJson = JSON.stringify(
    {
      mcpServers: {
        waybook: {
          command: "waybook-mcp",
          ...(hasOwner ? { env: { WAYBOOK_OWNER: ownerName } } : {}),
        },
      },
    },
    null,
    2,
  );
  const stdioCommand = hasOwner
    ? `node ${mcpServerPath} --owner "${quotedOwner}"`
    : `node ${mcpServerPath}`;
  const httpServerCommand = hasOwner
    ? `WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182 --owner "${quotedOwner}"`
    : `WAYBOOK_HTTP_TOKEN="<secret>" waybook-mcp --http --port 4182`;
  const opencodeJson = JSON.stringify(
    {
      mcp: {
        waybook: {
          type: "local",
          command: hasOwner
            ? ["node", mcpServerPath, "--owner", ownerName]
            : ["node", mcpServerPath],
        },
      },
    },
    null,
    2,
  );
  const hint = hasOwner
    ? `Agents sign edits as ${formatAgentActorLabel("<agent>", ownerName)}`
    : "";
  return {
    ownerName,
    hint,
    remoteMcpUrl,
    pairCommand,
    claudeCommand,
    claudeDesktopJson,
    opencodeJson,
    stdioCommand,
    httpServerCommand,
  };
}

function currencyChoicesForTrip(trip: Trip, selected: string): string[] {
  const set = new Set<string>([trip.currency, ...COMMON_CURRENCIES]);
  for (const code of Object.keys(trip.fxRates ?? {})) {
    set.add(code);
  }
  if (selected.trim() !== "") {
    set.add(selected.trim().toUpperCase());
  }
  return [...set];
}

function generateLocalId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// Builds a validated entry.add action for the compact "+ Quick expense" form.
export function buildQuickExpenseAction(
  trip: Trip,
  draft: QuickExpenseDraft,
  preferredDayId = "",
): { action?: Action; error?: string } {
  const title = draft.title.trim();
  if (title === "") {
    return { error: "Enter a short expense title." };
  }
  const currency = (draft.currency || trip.currency).trim().toUpperCase();
  const parsedAmount = parseMoneyMinor(draft.amount, currency);
  if (parsedAmount.error !== undefined) {
    return { error: parsedAmount.error };
  }
  if (parsedAmount.value === undefined) {
    return { error: "Enter an amount." };
  }
  const validDay =
    preferredDayId !== "" && trip.days.some((d) => d.id === preferredDayId && d.kind !== "bucket")
      ? preferredDayId
      : trip.days.find((d) => d.kind !== "bucket")?.id;
  const entry: Entry = {
    id: generateLocalId("exp"),
    kind: "note",
    title,
    actualCostMinor: parsedAmount.value,
    ...(currency !== trip.currency ? { costCurrency: currency } : {}),
    ...(validDay !== undefined ? { dayId: validDay } : {}),
    ...(draft.paidBy.trim() !== "" ? { paidBy: draft.paidBy.trim() } : {}),
    ...(draft.splitEqually ? { splitMode: "equal" as SplitMode } : {}),
  };
  return { action: { op: "entry.add", entry } };
}

// Formats byte size cleanly for snapshot link feedback.
export function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function buildTravelerAddAction(
  trip: Trip,
  rawName: string,
): {
  action?: Action;
  error?: string;
} {
  const name = rawName.trim();
  if (name === "") {
    return { error: "Enter a traveler name." };
  }
  const existing = trip.travelers ?? [];
  const next: Traveler[] = [...existing, { id: generateLocalId("trv"), name }];
  return { action: { op: "trip.edit", fields: { travelers: next } } };
}

export function buildTravelerRemoveAction(trip: Trip, travelerId: string): Action {
  const remaining = (trip.travelers ?? []).filter((t) => t.id !== travelerId);
  return { op: "trip.edit", fields: { travelers: remaining } };
}

function sameSplits(
  a: readonly ExpenseSplit[] | undefined,
  b: readonly ExpenseSplit[] | undefined,
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    if (
      left[i].travelerId !== right[i].travelerId ||
      left[i].amountMinor !== right[i].amountMinor ||
      left[i].percent !== right[i].percent
    ) {
      return false;
    }
  }
  return true;
}

export function diffEntrySpendFields(
  existing: Entry | undefined,
  draft: {
    actualCostMinor?: number;
    paidBy?: string;
    splitMode?: SplitMode;
    splitAmong?: readonly ExpenseSplit[];
  },
): { fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">>; changed: boolean } {
  const fields: Partial<Omit<Entry, "id" | "dayId" | "parentId">> = {};
  let changed = false;
  if (draft.actualCostMinor !== existing?.actualCostMinor) {
    (fields as Record<string, unknown>).actualCostMinor = draft.actualCostMinor ?? null;
    changed = true;
  }
  const nextPaidBy = draft.paidBy && draft.paidBy !== "" ? draft.paidBy : undefined;
  if (nextPaidBy !== existing?.paidBy) {
    fields.paidBy = nextPaidBy ?? "";
    changed = true;
  }
  const nextSplitMode = draft.splitMode;
  if (nextSplitMode !== existing?.splitMode) {
    (fields as Record<string, unknown>).splitMode = nextSplitMode ?? "";
    changed = true;
  }
  const nextSplits = draft.splitAmong && draft.splitAmong.length > 0 ? draft.splitAmong : undefined;
  if (!sameSplits(nextSplits, existing?.splitAmong)) {
    fields.splitAmong = nextSplits ?? [];
    changed = true;
  }
  return { fields, changed };
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeFileSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug !== "" ? slug : "waybook-trip";
}

export function downloadSnapshotJson(trip: Trip, stripNotes: boolean): void {
  const snapshot = structuredClone(trip);
  delete snapshot.proposals;
  if (stripNotes) {
    for (const entry of snapshot.entries) {
      delete entry.note;
    }
  }
  const json = encode(snapshot);
  triggerDownload(
    new Blob([json], { type: "application/json;charset=utf-8" }),
    `${safeFileSlug(trip.title)}-readonly.json`,
  );
}

export function downloadPassportSvg(trip: Trip, theme: PassportCardTheme): void {
  const svg = renderPassportCardSvg(trip, { theme });
  triggerDownload(
    new Blob([svg], { type: "image/svg+xml;charset=utf-8" }),
    `${safeFileSlug(trip.title)}-passport-${theme}.svg`,
  );
}

// Renders the pure XML SVG Route Card onto a 2400×1260 canvas and triggers a PNG download.
export async function downloadPassportPng(trip: Trip, theme: PassportCardTheme): Promise<void> {
  const svg = renderPassportCardSvg(trip, { theme });
  const svgBlob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const svgUrl = URL.createObjectURL(svgBlob);
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not render passport SVG image."));
      img.src = svgUrl;
    });
    const canvas = document.createElement("canvas");
    canvas.width = 2400;
    canvas.height = 1260;
    const ctx = canvas.getContext("2d");
    if (ctx === null) {
      throw new Error("Canvas 2D context is unavailable.");
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob !== null) {
          resolve(blob);
        } else {
          reject(new Error("Failed to encode PNG blob."));
        }
      }, "image/png");
    });
    triggerDownload(pngBlob, `${safeFileSlug(trip.title)}-passport-${theme}.png`);
  } finally {
    URL.revokeObjectURL(svgUrl);
  }
}

export function renderShareTabBar<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  activeTab: ShareModalTab,
  onSelectTab: (tab: ShareModalTab) => Msg,
) {
  const tabs: ReadonlyArray<{ id: ShareModalTab; label: string }> = [
    { id: "live", label: "Live Sync" },
    { id: "snapshot", label: "Snapshot Link" },
    { id: "passport", label: "Waybook Passport" },
  ];
  return h.div
    .class("wb-bc-tabs wb-bc-tabs--inline")
    .attr("role", "tablist")
    .attr("aria-label", "Share options")
    .children(
      tabs.map((tab) =>
        h.button
          .key(`shtab:${tab.id}`)
          .attr("type", "button")
          .attr("role", "tab")
          .attr("aria-selected", activeTab === tab.id ? "true" : "false")
          .class("wb-bc-tab", activeTab === tab.id && "is-active")
          .on("click", onSelectTab(tab.id))
          .children(tab.label),
      ),
    );
}

export function renderSnapshotShareTab<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: SnapshotShareTabProps<Msg>,
) {
  return h.div.class("wb-bc-share-pane").children(
    h.p
      .class("wb-dialog-hint")
      .children(
        "Create a self-contained offline link that anyone can open in read-only mode — no sync relay or account needed.",
      ),
    h.label.class("wb-bc-check").children(
      h.input
        .attr("type", "checkbox")
        .checked(props.stripNotes)
        .on("change", ({ checked }) => props.onToggleStripNotes(checked)),
      h.span.children("Strip private notes"),
    ),
    h.div.class("wb-bc-share-row").children(
      h.button
        .attr("type", "button")
        .class("wb-bc-btn wb-bc-btn--primary")
        .disabled(props.busy)
        .on("click", props.onGenerate)
        .children(props.url !== "" ? "Regenerate snapshot link" : "Generate snapshot link"),
      props.encodedBytes > 0
        ? h.span.class("wb-bc-pill").children(`${formatByteSize(props.encodedBytes)} compressed`)
        : null,
    ),
    props.error !== "" ? h.p.class("wb-bc-note").attr("role", "alert").children(props.error) : null,
    props.url !== "" && !props.tooLargeForUrl
      ? h.div
          .class("wb-bc-share-link-row")
          .children(
            h.input
              .attr("type", "text")
              .attr("readonly", "")
              .attr("aria-label", "Read-only snapshot link")
              .attr("spellcheck", "false")
              .class("wb-bc-input wb-bc-input--mono")
              .value(props.url),
            h.button
              .attr("type", "button")
              .class("wb-bc-btn")
              .on("click", props.onCopyUrl(props.url))
              .children("Copy link"),
          )
      : null,
    props.tooLargeForUrl
      ? h.div.class("wb-bc-share-pane").children(
          h.p
            .class("wb-bc-note")
            .attr("role", "status")
            .children(
              `This trip snapshot (${formatByteSize(props.encodedBytes)}) is too large for a URL fragment. Download a read-only JSON file to share it cleanly.`,
            ),
          h.div
            .class("wb-bc-share-row")
            .children(
              h.button
                .attr("type", "button")
                .class("wb-bc-btn wb-bc-btn--primary")
                .on("click", props.onDownloadJson)
                .children("Download read-only JSON"),
            ),
        )
      : null,
  );
}

export function renderPassportShareTab<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: PassportShareTabProps<Msg>,
) {
  const stats = computePassportStats(props.trip);
  const svg = renderPassportCardSvg(props.trip, { theme: props.theme });
  const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

  return h.div.class("wb-bc-share-pane").children(
    h.div.class("wb-bc-passport-head").children(
      h.span.class("wb-bc-section-title").children("Shareable Route Card · 1200×630"),
      h.div
        .class("wb-bc-seg")
        .attr("role", "group")
        .attr("aria-label", "Passport card theme")
        .children(
          h.button
            .attr("type", "button")
            .class("wb-bc-seg-btn", props.theme === "light" && "is-active")
            .attr("aria-pressed", props.theme === "light" ? "true" : "false")
            .on("click", props.onSelectTheme("light"))
            .children("Light"),
          h.button
            .attr("type", "button")
            .class("wb-bc-seg-btn", props.theme === "dark" && "is-active")
            .attr("aria-pressed", props.theme === "dark" ? "true" : "false")
            .on("click", props.onSelectTheme("dark"))
            .children("Dark"),
        ),
    ),
    h.img
      .class("wb-bc-passport-preview")
      .attr("src", dataUrl)
      .attr("alt", `${stats.title} — Waybook Passport route card`)
      .attr("width", "1200")
      .attr("height", "630"),
    h.div
      .class("wb-bc-share-row")
      .children(
        h.button
          .attr("type", "button")
          .class("wb-bc-btn wb-bc-btn--primary")
          .disabled(props.busy)
          .on("click", props.onDownloadPng)
          .children("Download PNG"),
        h.button
          .attr("type", "button")
          .class("wb-bc-btn")
          .disabled(props.busy)
          .on("click", props.onDownloadSvg)
          .children("Download SVG"),
      ),
  );
}

export function renderReadOnlyBanner<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: ReadOnlyBannerProps<Msg>,
) {
  return h.div
    .class("wb-bc-readonly-banner")
    .attr("role", "status")
    .children(
      h.span.class("wb-bc-readonly-text").children(isReadOnlyBannerText(props.source)),
      h.div
        .class("wb-bc-readonly-actions")
        .children(
          h.button
            .attr("type", "button")
            .class("wb-bc-btn wb-bc-btn--primary wb-bc-btn--small")
            .disabled(props.busy)
            .on("click", props.onSaveCopy)
            .children("Save copy to Waybook"),
          h.button
            .attr("type", "button")
            .class("wb-bc-btn wb-bc-btn--small")
            .on("click", props.onExit)
            .children("Exit"),
        ),
    );
}

export function renderShareIdentityCard<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: ShareIdentityCardProps<Msg>,
) {
  const preview = formatIdentityPreviewLabel({
    personName: props.personName,
    deviceName: props.deviceName,
  });
  return h.section
    .class("wb-bc-identity-card")
    .attr("aria-label", "Your name and device")
    .children(
      h.div
        .class("wb-bc-identity-head")
        .children(
          h.span.class("wb-bc-section-title").children("Your name & device"),
          h.span.class("wb-bc-identity-preview").children(`Edits show as: ${preview}`),
        ),
      h.div.class("wb-bc-identity-fields").children(
        h.label.class("wb-bc-identity-field").children(
          h.span.class("wb-bc-identity-label").children("Your name"),
          h.input
            .attr("type", "text")
            .attr("placeholder", "e.g. Sam")
            .attr("maxlength", "40")
            .attr("autocomplete", "given-name")
            .disabled(props.disabled)
            .class("wb-bc-input")
            .value(props.personName)
            .on("input", ({ value }) => props.onPersonNameChange(value)),
        ),
        h.label.class("wb-bc-identity-field").children(
          h.span.class("wb-bc-identity-label").children("This device"),
          h.input
            .attr("type", "text")
            .attr("placeholder", "e.g. Mac")
            .attr("maxlength", "40")
            .attr("autocomplete", "off")
            .disabled(props.disabled)
            .class("wb-bc-input")
            .value(props.deviceName)
            .on("input", ({ value }) => props.onDeviceNameChange(value)),
        ),
      ),
      h.p.class("wb-bc-identity-note").children("Also used for Choice Group votes & named agents."),
    );
}

export function renderSeenDevicesSection<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  devices: readonly SyncDeviceSummary[],
) {
  if (devices.length === 0) {
    return null;
  }
  return h.section
    .class("wb-bc-devices")
    .attr("aria-label", "Active devices & agents")
    .children(
      h.span.class("wb-bc-section-title").children("Active devices & agents"),
      h.div.class("wb-bc-devices-list").children(
        devices.map((device) => {
          const isAgent = device.author === "agent";
          const label = device.label.trim() !== "" ? device.label.trim() : device.clientId;
          return h.span
            .key(`dev:${device.clientId}:${device.author}:${label}`)
            .class("wb-bc-device-pill", isAgent && "is-agent")
            .children(
              isAgent
                ? h.svg
                    .class("wb-bc-device-icon")
                    .attrs({
                      width: "12",
                      height: "12",
                      viewBox: "0 0 16 16",
                      fill: "none",
                      stroke: "currentColor",
                      "stroke-width": "1.5",
                      "stroke-linecap": "round",
                      "stroke-linejoin": "round",
                      "aria-hidden": "true",
                    })
                    .children(
                      h.path.attrs({
                        d: "M8 2.2 9.4 6.6 13.8 8 9.4 9.4 8 13.8 6.6 9.4 2.2 8 6.6 6.6Z",
                      }),
                    )
                : null,
              h.span.class("wb-bc-device-label").children(label),
              device.isOwner === true ? h.span.class("wb-bc-device-owner").children("Owner") : null,
            );
        }),
      ),
    );
}

export function renderCoOwnerLinkDetails<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: {
    readonly coOwnerLink: string;
    readonly disabled: boolean;
    readonly onCopy: (text: string) => Msg;
  },
) {
  return h.details.class("wb-bc-coowner").children(
    h.summary("Add another own device (co-owner link)"),
    h.div.class("wb-bc-coowner-body").children(
      h.p
        .class("wb-bc-coowner-note")
        .children("Only for your own phone/laptop — grants revoke access"),
      h.div.class("wb-bc-share-row").children(
        h.button
          .attr("type", "button")
          .class("wb-bc-btn wb-bc-btn--small")
          .disabled(props.disabled || props.coOwnerLink === "")
          .on("click", props.onCopy(props.coOwnerLink))
          .children("Copy co-owner link"),
      ),
    ),
  );
}

export function renderJoinIdentityBanner<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: JoinIdentityBannerProps<Msg>,
) {
  const showSplitOption = shouldShowAddMeToSplit(props.trip, props.personName);
  const trimmedName = sanitizeIdentityField(props.personName);
  return h.form
    .class("wb-bc-join-banner")
    .attr("role", "region")
    .attr("aria-label", "Set your name for this shared trip")
    .on("submit", props.onSave)
    .children(
      h.div
        .class("wb-bc-join-banner__head")
        .children(
          h.span
            .class("wb-bc-join-banner__title")
            .children("Joined shared trip · Who's editing on this device?"),
          h.button
            .attr("type", "button")
            .class("wb-bc-join-banner__dismiss")
            .attr("aria-label", "Dismiss identity prompt")
            .on("click", props.onDismiss)
            .children("×"),
        ),
      h.div.class("wb-bc-join-banner__row").children(
        h.input
          .attr("type", "text")
          .attr("placeholder", "Your name")
          .attr("aria-label", "Your name")
          .attr("maxlength", "40")
          .attr("autocomplete", "given-name")
          .class("wb-bc-input")
          .value(props.personName)
          .on("input", ({ value }) => props.onPersonNameChange(value)),
        h.input
          .attr("type", "text")
          .attr("placeholder", "This device")
          .attr("aria-label", "This device")
          .attr("maxlength", "40")
          .attr("autocomplete", "off")
          .class("wb-bc-input")
          .value(props.deviceName)
          .on("input", ({ value }) => props.onDeviceNameChange(value)),
        h.button
          .attr("type", "submit")
          .class("wb-bc-btn wb-bc-btn--primary wb-bc-btn--small")
          .disabled(props.busy || trimmedName === "")
          .children("Save"),
      ),
      showSplitOption
        ? h.label.class("wb-bc-check wb-bc-join-banner__check").children(
            h.input
              .attr("type", "checkbox")
              .checked(props.addToSplit)
              .on("change", ({ checked }) => props.onToggleAddToSplit(checked)),
            h.span.children("Add me to Group Split"),
          )
        : null,
    );
}

function renderExpenseListRow<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  trip: Trip,
  row: ExpenseRow,
  travelerNames: ReadonlyMap<string, string>,
  readOnly: boolean,
  onUpdateActualCost: (entryId: string, rawAmount: string) => Msg,
) {
  const rawEntry = trip.entries.find((e) => e.id === row.entryId);
  const entryCurrency = rawEntry?.costCurrency ?? trip.currency;
  const payerName = row.paidBy ? (travelerNames.get(row.paidBy) ?? row.paidBy) : "";
  const actualDraft =
    rawEntry?.actualCostMinor !== undefined
      ? formatMoneyInput(rawEntry.actualCostMinor, entryCurrency)
      : "";
  const estLabel =
    row.estimatedMinor > 0 ? `Est. ${formatMoney(row.estimatedMinor, trip.currency)}` : "";

  return h.li
    .key(`exp:${row.entryId}`)
    .class("wb-bc-expense-row")
    .children(
      h.div
        .class("wb-bc-expense-main")
        .children(
          h.span.class("wb-bc-expense-title").children(row.title),
          h.div
            .class("wb-bc-expense-meta")
            .children(
              estLabel !== "" ? h.span.children(estLabel) : null,
              payerName !== "" ? h.span.class("wb-bc-pill").children(`Paid by ${payerName}`) : null,
              row.booked
                ? h.span.class("wb-bc-pill wb-bc-pill--positive").children("Booked")
                : null,
              rawEntry?.costCurrency && rawEntry.costCurrency !== trip.currency
                ? h.span.class("wb-bc-pill").children(rawEntry.costCurrency)
                : null,
            ),
        ),
      h.div.class("wb-bc-actual-edit").children(
        h.span.class("wb-bc-actual-label").children(`Actual (${entryCurrency})`),
        h.input
          .key(`act:${row.entryId}:${actualDraft}`)
          .attr("type", "text")
          .attr("inputmode", "decimal")
          .attr("aria-label", `Actual spend for ${row.title}`)
          .attr("placeholder", "—")
          .attr("disabled", readOnly ? "" : undefined)
          .class("wb-bc-input wb-bc-input--mono wb-bc-actual-input")
          .value(actualDraft)
          .on("change", ({ value }) => onUpdateActualCost(row.entryId, value)),
      ),
    );
}

export function renderBudgetSplitModal<Msg, Props>(
  h: BundleCBuilder<Msg, Props>,
  props: BudgetSplitModalProps<Msg>,
) {
  const { trip } = props;
  const summary = computeSpendSummary(trip);
  const balances = computeBalances(trip);
  const travelers = trip.travelers ?? [];
  const travelerNames = new Map(travelers.map((t) => [t.id, t.name]));
  const hasActual = summary.actualMinor > 0;
  const variance = hasActual ? summary.varianceOnActualizedMinor : 0;
  const currencies = currencyChoicesForTrip(trip, props.quickExpense.currency);

  const budgetTabBody = h.div.class("wb-bc-body").children(
    h.div
      .class("wb-bc-summary-grid")
      .children(
        h.div
          .class("wb-bc-stat")
          .children(
            h.span.class("wb-bc-stat-label").children("Planned / Booked"),
            h.span
              .class("wb-bc-stat-value")
              .children(formatMoney(summary.estimatedTotalMinor, trip.currency)),
          ),
        h.div
          .class("wb-bc-stat")
          .children(
            h.span.class("wb-bc-stat-label").children("Actual logged"),
            h.span
              .class("wb-bc-stat-value")
              .children(formatMoney(summary.actualMinor, trip.currency)),
          ),
        h.div
          .class("wb-bc-stat")
          .children(
            h.span.class("wb-bc-stat-label").children("Variance"),
            h.span
              .class(
                "wb-bc-stat-value",
                hasActual && variance < 0 && "is-under",
                hasActual && variance > 0 && "is-over",
              )
              .children(
                hasActual ? formatVarianceLabel(variance, trip.currency) : "No actuals yet",
              ),
          ),
      ),
    summary.missingCurrencies.length > 0
      ? h.p
          .class("wb-bc-note")
          .children(
            `Missing FX rates for ${summary.missingCurrencies.join(", ")} — add them in Trip settings to include all items.`,
          )
      : null,
    !props.readOnly
      ? h.form
          .class("wb-bc-quick-form")
          .on("submit", props.onSubmitQuickExpense)
          .children(
            h.div
              .class("wb-bc-section-head")
              .children(h.span.class("wb-bc-section-title").children("+ Quick expense")),
            h.div.class("wb-bc-quick-grid").children(
              h.input
                .attr("type", "text")
                .attr("placeholder", "e.g. Group dinner, metro pass")
                .attr("aria-label", "Expense title")
                .class("wb-bc-input")
                .value(props.quickExpense.title)
                .on("input", ({ value }) => props.onQuickExpenseChange({ title: value })),
              h.input
                .attr("type", "text")
                .attr("inputmode", "decimal")
                .attr("placeholder", "0.00")
                .attr("aria-label", "Expense amount")
                .class("wb-bc-input wb-bc-input--mono")
                .value(props.quickExpense.amount)
                .on("input", ({ value }) => props.onQuickExpenseChange({ amount: value })),
              h.select
                .attr("aria-label", "Expense currency")
                .class("wb-bc-select")
                .value(props.quickExpense.currency || trip.currency)
                .on("change", ({ value }) => props.onQuickExpenseChange({ currency: value }))
                .children(
                  currencies.map((code) =>
                    h.option.key(`qcur:${code}`).attr("value", code).children(code),
                  ),
                ),
            ),
            h.div.class("wb-bc-quick-meta").children(
              travelers.length > 0
                ? h.select
                    .attr("aria-label", "Paid by")
                    .class("wb-bc-select")
                    .value(props.quickExpense.paidBy)
                    .on("change", ({ value }) => props.onQuickExpenseChange({ paidBy: value }))
                    .children(
                      h.option.attr("value", "").children("Paid by…"),
                      travelers.map((t) =>
                        h.option
                          .key(`qpaid:${t.id}`)
                          .attr("value", t.id)
                          .children(`Paid by ${t.name}`),
                      ),
                    )
                : h.span
                    .class("wb-bc-quick-hint")
                    .children("Add travelers in Group Split to split costs"),
              h.div.class("wb-bc-quick-actions").children(
                h.label.class("wb-bc-check").children(
                  h.input
                    .attr("type", "checkbox")
                    .checked(props.quickExpense.splitEqually)
                    .on("change", ({ checked }) =>
                      props.onQuickExpenseChange({ splitEqually: checked }),
                    ),
                  h.span.children("Split equally"),
                ),
                h.button
                  .attr("type", "submit")
                  .class("wb-bc-btn wb-bc-btn--primary wb-bc-btn--small")
                  .disabled(
                    props.busy ||
                      props.quickExpense.title.trim() === "" ||
                      props.quickExpense.amount.trim() === "",
                  )
                  .children("Add"),
              ),
            ),
          )
      : null,
    summary.expenseRows.length === 0
      ? h.div
          .class("wb-bc-empty")
          .children("No costed entries yet. Add a cost or log a quick expense above.")
      : h.ul
          .class("wb-bc-list")
          .attr("aria-label", "Trip expenses")
          .children(
            summary.expenseRows.map((row) =>
              renderExpenseListRow(
                h,
                trip,
                row,
                travelerNames,
                props.readOnly,
                props.onUpdateActualCost,
              ),
            ),
          ),
  );

  const settleUpText = formatSettleUpText(trip, balances);
  const splitTabBody = h.div.class("wb-bc-body").children(
    h.div.class("wb-bc-roster").children(
      h.span.class("wb-bc-section-title").children("Travelers"),
      travelers.length > 0
        ? h.div.class("wb-bc-chips").children(
            travelers.map((t) =>
              h.span
                .key(`trv:${t.id}`)
                .class("wb-bc-chip")
                .children(
                  h.span.children(t.name),
                  !props.readOnly
                    ? h.button
                        .attr("type", "button")
                        .class("wb-bc-chip-rm")
                        .attr("aria-label", `Remove ${t.name}`)
                        .disabled(props.busy)
                        .on("click", props.onRemoveTraveler(t.id))
                        .children("×")
                    : null,
                ),
            ),
          )
        : h.p
            .class("wb-bc-status")
            .children("Add travelers to track who paid and simplify group settle-ups."),
      !props.readOnly
        ? h.form
            .class("wb-bc-add-traveler")
            .on("submit", props.onAddTraveler)
            .children(
              h.input
                .attr("type", "text")
                .attr("placeholder", "Add traveler name…")
                .attr("aria-label", "Add traveler")
                .class("wb-bc-input")
                .value(props.newTravelerName)
                .on("input", ({ value }) => props.onNewTravelerNameChange(value)),
              h.button
                .attr("type", "submit")
                .class("wb-bc-btn")
                .disabled(props.busy || props.newTravelerName.trim() === "")
                .children("+ Add"),
            )
        : null,
    ),
    balances.warnings.length > 0
      ? h.div
          .class("wb-bc-share-pane")
          .children(
            balances.warnings.map((w, idx) => h.p.key(`bw:${idx}`).class("wb-bc-note").children(w)),
          )
      : null,
    balances.travelers.length > 0
      ? h.div.class("wb-bc-roster").children(
          h.span.class("wb-bc-section-title").children("Balances"),
          h.ul
            .class("wb-bc-list")
            .attr("aria-label", "Traveler balances")
            .children(
              balances.travelers.map((tb) => {
                const pillClass =
                  tb.netMinor > 0
                    ? "wb-bc-pill wb-bc-pill--positive"
                    : tb.netMinor < 0
                      ? "wb-bc-pill wb-bc-pill--negative"
                      : "wb-bc-pill";
                return h.li
                  .key(`bal:${tb.id}`)
                  .class("wb-bc-balance-row")
                  .children(
                    h.span.class("wb-bc-balance-name").children(tb.name),
                    h.span
                      .class("wb-bc-balance-num")
                      .children(`Paid ${formatMoney(tb.paidMinor, balances.currency)}`),
                    h.span
                      .class("wb-bc-balance-num")
                      .children(`Share ${formatMoney(tb.owedMinor, balances.currency)}`),
                    h.span
                      .class(pillClass)
                      .children(formatSignedMoney(tb.netMinor, balances.currency)),
                  );
              }),
            ),
        )
      : null,
    h.div.class("wb-bc-roster").children(
      h.div
        .class("wb-bc-section-head")
        .children(
          h.span.class("wb-bc-section-title").children("Settle Up"),
          h.button
            .attr("type", "button")
            .class("wb-bc-btn wb-bc-btn--small")
            .on("click", props.onCopySettleUp(settleUpText))
            .children("Copy settle-up"),
        ),
      balances.transfers.length === 0
        ? h.div.class("wb-bc-empty").children("Everyone is settled up.")
        : h.ul
            .class("wb-bc-list")
            .attr("aria-label", "Minimum settle-up transfers")
            .children(
              balances.transfers.map((tr) =>
                h.li
                  .key(`xf:${tr.fromId}:${tr.toId}`)
                  .class("wb-bc-transfer-row")
                  .children(
                    h.span.children(`${tr.fromName} pays ${tr.toName}`),
                    h.span
                      .class("wb-bc-transfer-amount")
                      .children(formatMoney(tr.amountMinor, balances.currency)),
                  ),
              ),
            ),
    ),
  );

  return h.div
    .class("wb-bc-overlay")
    .attr("role", "dialog")
    .attr("aria-modal", "true")
    .attr("aria-label", "Budget and group split")
    .children(
      h.button
        .attr("type", "button")
        .class("wb-bc-scrim")
        .attr("aria-label", "Close budget modal")
        .on("click", props.onClose),
      h.div.class("wb-bc-panel").children(
        h.header
          .class("wb-bc-head")
          .children(
            h.div
              .class("wb-bc-titles")
              .children(
                h.span.class("wb-bc-eyebrow").children("Spend & Split"),
                h.h2.class("wb-bc-title").children("Budget & Group Split"),
                h.p.class("wb-bc-subtitle").children(trip.title),
              ),
            h.button
              .attr("type", "button")
              .class("wb-bc-close")
              .attr("aria-label", "Close")
              .on("click", props.onClose)
              .children("×"),
          ),
        h.div
          .class("wb-bc-tabs")
          .attr("role", "tablist")
          .attr("aria-label", "Budget modal sections")
          .children(
            h.button
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", props.tab === "budget" ? "true" : "false")
              .class("wb-bc-tab", props.tab === "budget" && "is-active")
              .on("click", props.onSelectTab("budget"))
              .children("Budget & Actuals"),
            h.button
              .attr("type", "button")
              .attr("role", "tab")
              .attr("aria-selected", props.tab === "split" ? "true" : "false")
              .class("wb-bc-tab", props.tab === "split" && "is-active")
              .on("click", props.onSelectTab("split"))
              .children(
                "Group Split",
                balances.transfers.length > 0
                  ? h.span.class("wb-bc-tab-badge").children(String(balances.transfers.length))
                  : null,
              ),
          ),
        props.tab === "budget" ? budgetTabBody : splitTabBody,
        h.footer
          .class("wb-bc-foot")
          .children(
            h.p.class("wb-bc-status").attr("role", "status").children(props.statusMessage),
            h.button
              .attr("type", "button")
              .class("wb-bc-btn")
              .on("click", props.onClose)
              .children("Done"),
          ),
      ),
    );
}
