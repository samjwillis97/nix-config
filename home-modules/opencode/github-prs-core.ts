// Pure GitHub pull request watcher logic. This module has no OpenCode or Node
// runtime dependencies so the reconciliation rules can be tested directly.

export type WatchMode = "notify" | "follow-through";

export const WATCH_MODES: readonly WatchMode[] = ["notify", "follow-through"];

export const WATCH_RECORD_VERSION = 1;

export type PrState = "OPEN" | "CLOSED" | "MERGED";

export type CheckState = "none" | "pending" | "success" | "failure";

export const CHECK_STATES: readonly CheckState[] = [
  "none",
  "pending",
  "success",
  "failure",
];

export const WATCH_KEY_PREFIX = "watch/";

// A listener line carries a CloudEvent, but the watcher treats every event as a
// wakeup and reconciles through `gh pr view`. Keep only the type, never the data.
export const LISTENER_EVENTS = [
  "com.github.pull_request.review.submitted.v1",
  "com.github.pull_request.state.changed.v1",
  "com.github.pull_request.check_suite.status.changed.v1",
] as const;

export const MAX_LISTENER_LINE_BYTES = 64 * 1024;

const GITHUB_HOST = "github.com";
const PR_PATH_SEGMENTS = 4;
const PR_PATH_KIND = "pull";
const GITHUB_OWNER_PATTERN = /^[A-Za-z0-9_.-]+$/;
const GITHUB_REPO_PATTERN = /^[A-Za-z0-9_.-]+$/;
const PR_NUMBER_PATTERN = /^[1-9][0-9]*$/;

const FAILURE_CONCLUSIONS = new Set([
  "FAILURE",
  "CANCELLED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STARTUP_FAILURE",
  "ERROR",
]);

const PENDING_CHECK_STATES = new Set([
  "PENDING",
  "EXPECTED",
  "QUEUED",
  "IN_PROGRESS",
  "WAITING",
  "REQUESTED",
]);

const SETTLED_CHECK_STATES = new Set([
  "SUCCESS",
  "NEUTRAL",
  "SKIPPED",
  "STALE",
]);

const PR_STATES = new Set(["OPEN", "CLOSED", "MERGED"]);

const LISTENER_EVENT_TYPES = new Set<string>(LISTENER_EVENTS);

export interface PrIdentity {
  owner: string;
  repo: string;
  number: number;
  url: string;
  key: string;
}

export interface ReviewInfo {
  id: string;
  state: string;
}

export interface CheckSummary {
  total: number;
  pending: number;
  failing: number;
  state: CheckState;
  settled: boolean;
  signature: string;
}

export interface PrSnapshot {
  number: number;
  url: string;
  state: PrState;
  isDraft: boolean;
  headSHA: string;
  reviews: ReviewInfo[];
  checks: CheckSummary;
}

export interface WatchRecord {
  version: number;
  prURL: string;
  sessionID: string;
  locationDirectory: string;
  mode: WatchMode;
  reviewIDs: string[];
  headSHA: string | null;
  checkSignature: string | null;
  checkState: CheckState;
  active: boolean;
  initialized: boolean;
  createdAt: number;
  updatedAt: number;
  inactiveReason?: string;
}

export interface WatchEvent {
  kind: "review" | "checks" | "closed";
  dedupeKey: string;
  actionable: boolean;
  text: string;
  prompt: string;
}

export interface ReconcileResult {
  watch: WatchRecord;
  events: WatchEvent[];
  stop: boolean;
  baseline: boolean;
}

export interface ListenerEvent {
  type: string;
}

export interface ListenerChunk {
  rest: string;
  events: ListenerEvent[];
}

export interface CreateWatchInput {
  prURL: string;
  sessionID: string;
  locationDirectory: string;
  mode: WatchMode;
  now: number;
}

// Parses and canonicalizes a github.com pull request URL. Entering the owner
// and repository in lower case makes storage keys case-insensitive like GitHub.
export function parsePrIdentity(value: unknown): PrIdentity | undefined {
  if (typeof value !== "string" || value.trim() === "") {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }

  if (url.protocol !== "https:" || url.hostname.toLowerCase() !== GITHUB_HOST) {
    return undefined;
  }

  const parts = url.pathname.split("/").filter((part) => part !== "");
  if (parts.length !== PR_PATH_SEGMENTS) {
    return undefined;
  }

  const [owner, repo, kind, numberText] = parts;
  if (kind !== PR_PATH_KIND) {
    return undefined;
  }

  if (
    !GITHUB_OWNER_PATTERN.test(owner) ||
    !GITHUB_REPO_PATTERN.test(repo) ||
    !PR_NUMBER_PATTERN.test(numberText)
  ) {
    return undefined;
  }

  const number = Number(numberText);
  if (!Number.isSafeInteger(number)) {
    return undefined;
  }

  return {
    owner,
    repo,
    number,
    url: `https://${GITHUB_HOST}/${owner}/${repo}/${PR_PATH_KIND}/${number}`,
    key: `${WATCH_KEY_PREFIX}${owner.toLowerCase()}/${repo.toLowerCase()}/${number}`,
  };
}

// Reads the pull request URL from `gh pr create` output without trusting the
// rest of the text that the command may print.
export function extractPrURL(output: unknown): string | undefined {
  if (typeof output !== "string") {
    return undefined;
  }

  for (const token of output.split(/\s+/)) {
    const identity = parsePrIdentity(token);
    if (identity) {
      return identity.url;
    }
  }

  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function normalizeReviewState(value: unknown): string {
  const state = asString(value)?.trim().toUpperCase() ?? "";
  return /^[A-Z_]+$/.test(state) ? state : "UNKNOWN";
}

// Keeps only review identifiers and coarse states. Bodies are deliberately
// discarded before anything reaches storage, prompts, or status output.
function normalizeReviews(value: unknown): ReviewInfo[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const byID = new Map<string, ReviewInfo>();
  for (const entry of value) {
    if (!isRecord(entry)) {
      continue;
    }

    const id = asString(entry.id)?.trim() ?? "";
    if (id === "") {
      continue;
    }

    const state = normalizeReviewState(entry.state);
    byID.set(id, { id, state });
  }

  return [...byID.values()].sort((left, right) =>
    left.id.localeCompare(right.id),
  );
}

interface NormalizedCheck {
  identity: string;
  state: "pending" | "failure" | "success";
}

function normalizeCheckEntry(entry: unknown): NormalizedCheck | undefined {
  if (!isRecord(entry)) {
    return undefined;
  }

  const typename = asString(entry.__typename) ?? "";
  const isStatusContext = typename === "StatusContext";
  const name =
    (isStatusContext
      ? asString(entry.context)
      : asString(entry.name)
    )?.trim() ?? "";
  if (name === "") {
    return undefined;
  }

  const kind = isStatusContext ? "status" : "check-run";
  const identity = `${kind}:${name.replace(/\s+/g, " ")}`;

  if (isStatusContext) {
    const state = asString(entry.state)?.trim().toUpperCase() ?? "";
    if (PENDING_CHECK_STATES.has(state)) {
      return { identity, state: "pending" };
    }
    if (FAILURE_CONCLUSIONS.has(state)) {
      return { identity, state: "failure" };
    }
    if (SETTLED_CHECK_STATES.has(state)) {
      return { identity, state: "success" };
    }

    // An unrecognized status context is not trusted as a pass.
    return { identity, state: "pending" };
  }

  const status = asString(entry.status)?.trim().toUpperCase() ?? "";
  const conclusion = asString(entry.conclusion)?.trim().toUpperCase() ?? "";

  if (status !== "" && status !== "COMPLETED") {
    return { identity, state: "pending" };
  }

  if (conclusion === "") {
    return { identity, state: "pending" };
  }

  if (FAILURE_CONCLUSIONS.has(conclusion)) {
    return { identity, state: "failure" };
  }

  // Neutral, skipped, and stale checks do not fail the aggregate.
  return { identity, state: "success" };
}

// Collapses a check rollup into counts and a stable aggregate signature. The
// signature changes only when a check appears, disappears, or changes state.
export function normalizeChecks(value: unknown): CheckSummary {
  const entries: NormalizedCheck[] = [];
  if (Array.isArray(value)) {
    for (const entry of value) {
      const normalized = normalizeCheckEntry(entry);
      if (normalized) {
        entries.push(normalized);
      }
    }
  }

  const pending = entries.filter((entry) => entry.state === "pending").length;
  const failing = entries.filter((entry) => entry.state === "failure").length;
  const settled = pending === 0;

  let state: CheckState = "none";
  if (entries.length > 0) {
    if (pending > 0) {
      state = "pending";
    } else if (failing > 0) {
      state = "failure";
    } else {
      state = "success";
    }
  }

  const signature = entries
    .map((entry) => `${entry.identity}=${entry.state}`)
    .sort()
    .join("\n");

  return { total: entries.length, pending, failing, state, settled, signature };
}

// Validates and narrows the JSON returned by `gh pr view`. Any malformed
// response is rejected so callers keep their last known-good baseline.
export function parsePrView(value: unknown): PrSnapshot | undefined {
  if (!isRecord(value)) {
    return undefined;
  }

  const number = value.number;
  if (
    typeof number !== "number" ||
    !Number.isSafeInteger(number) ||
    number < 1
  ) {
    return undefined;
  }

  const state = asString(value.state)?.trim().toUpperCase() ?? "";
  if (!PR_STATES.has(state)) {
    return undefined;
  }

  const headSHA = asString(value.headRefOid)?.trim() ?? "";
  if (headSHA === "") {
    return undefined;
  }

  const url = parsePrIdentity(value.url);
  if (!url || url.number !== number) {
    return undefined;
  }

  return {
    number,
    url: url.url,
    state: state as PrState,
    isDraft: value.isDraft === true,
    headSHA,
    reviews: normalizeReviews(value.reviews),
    checks: normalizeChecks(value.statusCheckRollup),
  };
}

// Validates a record read back from plugin storage. Persisted data is input,
// so an older or damaged record is ignored rather than partially trusted.
export function parseWatchRecord(value: unknown): WatchRecord | undefined {
  if (!isRecord(value) || value.version !== WATCH_RECORD_VERSION) {
    return undefined;
  }

  const identity = parsePrIdentity(value.prURL);
  const sessionID = asString(value.sessionID)?.trim() ?? "";
  const locationDirectory = asString(value.locationDirectory)?.trim() ?? "";
  const mode = asString(value.mode) ?? "";
  const checkState = asString(value.checkState) ?? "";
  const createdAt = value.createdAt;
  const updatedAt = value.updatedAt;

  if (!identity || sessionID === "" || !locationDirectory.startsWith("/")) {
    return undefined;
  }

  if (
    !WATCH_MODES.includes(mode as WatchMode) ||
    !CHECK_STATES.includes(checkState as CheckState)
  ) {
    return undefined;
  }

  if (
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt) ||
    createdAt < 0
  ) {
    return undefined;
  }

  if (
    typeof updatedAt !== "number" ||
    !Number.isFinite(updatedAt) ||
    updatedAt < 0
  ) {
    return undefined;
  }

  if (
    !Array.isArray(value.reviewIDs) ||
    value.reviewIDs.some((id) => typeof id !== "string")
  ) {
    return undefined;
  }

  const headSHA = value.headSHA === null ? null : asString(value.headSHA);
  const checkSignature =
    value.checkSignature === null ? null : asString(value.checkSignature);
  if (headSHA === undefined || checkSignature === undefined) {
    return undefined;
  }

  if (
    typeof value.active !== "boolean" ||
    typeof value.initialized !== "boolean"
  ) {
    return undefined;
  }

  const inactiveReason =
    value.inactiveReason === undefined
      ? undefined
      : asString(value.inactiveReason);
  if (value.inactiveReason !== undefined && inactiveReason === undefined) {
    return undefined;
  }

  return {
    version: WATCH_RECORD_VERSION,
    prURL: identity.url,
    sessionID,
    locationDirectory,
    mode: mode as WatchMode,
    reviewIDs: [...new Set(value.reviewIDs as string[])],
    headSHA,
    checkSignature,
    checkState: checkState as CheckState,
    active: value.active,
    initialized: value.initialized,
    createdAt,
    updatedAt,
    ...(inactiveReason === undefined ? {} : { inactiveReason }),
  };
}

export function createWatchRecord(input: CreateWatchInput): WatchRecord {
  const identity = parsePrIdentity(input.prURL);
  if (!identity) {
    throw new Error("invalid pull request URL");
  }

  return {
    version: WATCH_RECORD_VERSION,
    prURL: identity.url,
    sessionID: input.sessionID,
    locationDirectory: input.locationDirectory,
    mode: input.mode,
    reviewIDs: [],
    headSHA: null,
    checkSignature: null,
    checkState: "none",
    active: true,
    initialized: false,
    createdAt: input.now,
    updatedAt: input.now,
  };
}

function checksSignature(snapshot: PrSnapshot): string {
  return `${snapshot.headSHA}|${snapshot.checks.signature}`;
}

function reviewCounts(reviews: ReviewInfo[]): string {
  const counts = new Map<string, number>();
  for (const review of reviews) {
    const label = review.state.toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }

  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([label, count]) => `${count} ${label.replaceAll("_", " ")}`)
    .join(", ");
}

function reviewEvent(url: string, reviews: ReviewInfo[]): WatchEvent {
  const summary = reviewCounts(reviews);
  const text = `New review on ${url}: ${summary}.`;

  return {
    kind: "review",
    dedupeKey: `review:${reviews
      .map((review) => review.id)
      .sort()
      .join(",")}`,
    actionable: true,
    text,
    // Only counts and states are included. Review bodies are untrusted input
    // and must never be copied into a prompt.
    prompt: `${text} Inspect the review findings and address actionable feedback within the original task scope. Do not expand scope or repeat work that is already complete.`,
  };
}

function checksEvent(
  url: string,
  snapshot: PrSnapshot,
): WatchEvent | undefined {
  if (snapshot.checks.total === 0) {
    return undefined;
  }

  if (snapshot.checks.state === "failure") {
    const text = `CI failed on ${url}: ${snapshot.checks.failing} of ${snapshot.checks.total} checks did not pass.`;
    return {
      kind: "checks",
      dedupeKey: `checks:${checksSignature(snapshot)}`,
      actionable: true,
      text,
      prompt: `${text} Investigate the failures and fix them within the original task scope. Do not expand scope or rewrite unrelated code.`,
    };
  }

  const text = `CI passed on ${url} (${snapshot.checks.total} checks).`;
  return {
    kind: "checks",
    dedupeKey: `checks:${checksSignature(snapshot)}`,
    actionable: false,
    text,
    prompt: text,
  };
}

function closedEvent(url: string, snapshot: PrSnapshot): WatchEvent {
  const text = `Pull request ${url} is ${snapshot.state.toLowerCase()}. Stopped watching.`;
  return {
    kind: "closed",
    dedupeKey: `closed:${snapshot.state}:${snapshot.headSHA}`,
    actionable: false,
    text,
    prompt: text,
  };
}

// Reconciles one snapshot against a watch. The first snapshot is a silent
// baseline; later snapshots produce at most one review event and one settled
// check event. Head changes alone never produce an event.
export function reconcileWatch(
  watch: WatchRecord,
  snapshot: PrSnapshot,
  now: number,
): ReconcileResult {
  const next: WatchRecord = {
    ...watch,
    reviewIDs: [...watch.reviewIDs],
    updatedAt: now,
  };
  const events: WatchEvent[] = [];
  const baseline = !watch.initialized;

  // A closed or merged pull request is final. Record it once and stop.
  if (snapshot.state !== "OPEN") {
    next.initialized = true;
    next.headSHA = snapshot.headSHA;
    next.reviewIDs = snapshot.reviews.map((review) => review.id);
    if (watch.active) {
      next.active = false;
      next.inactiveReason = snapshot.state === "MERGED" ? "merged" : "closed";
      if (!baseline) {
        events.push(closedEvent(watch.prURL, snapshot));
      }
    }

    return { watch: next, events, stop: true, baseline };
  }

  // The first observation after a watch is created is deliberately silent, so
  // pre-existing reviews and checks do not look like a fresh event.
  if (baseline) {
    next.initialized = true;
    next.reviewIDs = snapshot.reviews.map((review) => review.id);
    next.headSHA = snapshot.headSHA;
    next.checkState = snapshot.checks.state;
    next.checkSignature =
      snapshot.checks.total > 0 && snapshot.checks.settled
        ? checksSignature(snapshot)
        : null;

    return { watch: next, events, stop: false, baseline: true };
  }

  // A new head is expected while the agent iterates on review feedback. Only
  // the settled check result for that head produces an event.
  next.headSHA = snapshot.headSHA;

  const knownReviews = new Set(watch.reviewIDs);
  const newReviews = snapshot.reviews.filter(
    (review) => !knownReviews.has(review.id),
  );
  next.reviewIDs = snapshot.reviews.map((review) => review.id);
  if (newReviews.length > 0) {
    events.push(reviewEvent(watch.prURL, newReviews));
  }

  // Wait until every check settles before comparing aggregate signatures. A
  // burst of check-suite events therefore becomes one notification.
  if (snapshot.checks.total === 0) {
    next.checkState = "none";
    next.checkSignature = null;
  } else if (snapshot.checks.settled) {
    const signature = checksSignature(snapshot);
    if (watch.checkSignature !== signature) {
      next.checkSignature = signature;
      next.checkState = snapshot.checks.state;
      const event = checksEvent(watch.prURL, snapshot);
      if (event) {
        events.push(event);
      }
    }
  }

  return { watch: next, events, stop: false, baseline: false };
}

// Parses one newline-delimited listener event. Malformed JSON and event types
// the listener did not subscribe to are ignored.
export function parseListenerLine(line: string): ListenerEvent | undefined {
  const trimmed = line.trim();
  if (trimmed === "") {
    return undefined;
  }

  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return undefined;
  }

  if (!isRecord(value)) {
    return undefined;
  }

  const type = asString(value.type);
  if (!type || !LISTENER_EVENT_TYPES.has(type)) {
    return undefined;
  }

  return { type };
}

// Splits a listener stdout chunk into complete lines. The final partial line is
// carried forward, but an overlong unterminated line is discarded so a broken
// stream cannot grow memory without bound.
export function consumeListenerOutput(
  buffer: string,
  chunk: string,
): ListenerChunk {
  let data = buffer + chunk;
  const events: ListenerEvent[] = [];

  let newline = data.indexOf("\n");
  while (newline >= 0) {
    const line = data.slice(0, newline);
    data = data.slice(newline + 1);
    const event = parseListenerLine(line);
    if (event) {
      events.push(event);
    }
    newline = data.indexOf("\n");
  }

  if (data.length > MAX_LISTENER_LINE_BYTES) {
    data = "";
  }

  return { rest: data, events };
}
