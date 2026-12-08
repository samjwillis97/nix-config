// OpenCode GitHub pull request watcher runtime. This module deliberately avoids
// importing `@opencode/plugin` so the Node test runner can exercise it with
// injected process and timer doubles. The .ts.in entry point supplies the
// absolute gh path and wraps this setup in Plugin.define.

import {
  execFile as execFileCallback,
  spawn as spawnCallback,
} from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";

import type {
  PrIdentity,
  PrSnapshot,
  WatchMode,
  WatchRecord,
} from "./github-prs-core.ts";
import {
  LISTENER_EVENTS,
  WATCH_KEY_PREFIX,
  WATCH_MODES,
  WATCH_RECORD_VERSION,
  consumeListenerOutput,
  createWatchRecord,
  extractPrURL,
  parsePrIdentity,
  parsePrView,
  parseWatchRecord,
  reconcileWatch,
} from "./github-prs-core.ts";

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  cwd: string;
  maxBuffer?: number;
  signal?: AbortSignal;
}

export type ExecFile = (
  file: string,
  args: string[],
  options: ExecOptions,
) => Promise<ExecResult>;

export interface SpawnOptions {
  cwd: string;
  signal?: AbortSignal;
}

export interface ListenerProcess {
  onStdout(listener: (chunk: string) => void): void;
  onExit(listener: (code: number | null, signal: string | null) => void): void;
  onError(listener: (error: Error) => void): void;
  kill(): void;
}

export type SpawnListener = (
  file: string,
  args: string[],
  options: SpawnOptions,
) => ListenerProcess;

export interface Timers {
  now(): number;
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
}

export interface SessionInfoLike {
  location: {
    directory: string;
  };
}

export interface ToolContextLike {
  readonly sessionID: string;
  readonly signal?: AbortSignal;
}

export interface ToolResultLike {
  content: string;
}

export interface ToolDefinitionLike {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options: {
    namespace: string;
    codemode: boolean;
  };
  execute(
    input: Record<string, unknown> | undefined,
    context: ToolContextLike,
  ): Promise<ToolResultLike>;
}

export interface ToolEditorLike {
  namespace(namespace: { name: string; description: string }): void;
  add(tool: ToolDefinitionLike): void;
}

export interface StorageLike {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  scan(options: { prefix: string; after?: string; limit?: number }): Promise<{
    entries: readonly { key: string; value: unknown }[];
    next?: string;
  }>;
}

export interface SessionLike {
  get(input: { sessionID: string }): Promise<SessionInfoLike>;
  prompt(input: {
    id: string;
    sessionID: string;
    text: string;
    delivery: "queue";
  }): Promise<unknown>;
  synthetic(input: {
    id: string;
    sessionID: string;
    text: string;
  }): Promise<unknown>;
}

export interface RuntimeContext {
  readonly location: { directory: string };
  readonly options?: Record<string, unknown>;
  readonly storage: StorageLike;
  readonly session: SessionLike;
  readonly tool: {
    transform(
      callback: (editor: ToolEditorLike) => void,
    ): Promise<{ dispose(): Promise<void> } | void>;
  };
}

export interface GithubPrsDependencies {
  gh: string;
  execFile?: ExecFile;
  spawnListener?: SpawnListener;
  timers?: Timers;
}

export interface GithubPrsOptions {
  pollMs: number;
  debounceMs: number;
  restartMinMs: number;
  restartMaxMs: number;
  listenerMaxAgeMs: number;
}

const NAMESPACE = "github_prs";
const TOOL_CREATE = "create_pr";
const TOOL_WATCH = "watch_pr";
const TOOL_UNWATCH = "unwatch_pr";
const TOOL_STATUS = "watch_status";

const DEFAULT_POLL_MS = 60_000;
const DEFAULT_DEBOUNCE_MS = 750;
const DEFAULT_RESTART_MIN_MS = 1_000;
const DEFAULT_RESTART_MAX_MS = 60_000;
const DEFAULT_LISTENER_MAX_AGE_MS = 23 * 60 * 60 * 1_000;

const MIN_TIMER_MS = 1;
const MAX_TIMER_MS = 25 * 60 * 60 * 1_000;
const EXEC_MAX_BUFFER = 10 * 1024 * 1024;
const SCAN_PAGE_SIZE = 100;
const MAX_SCAN_PAGES = 1_000;
const MAX_BACKOFF_EXPONENT = 16;

const PR_VIEW_FIELDS =
  "number,url,state,isDraft,headRefOid,reviews,statusCheckRollup";

const MODE_SCHEMA = {
  type: "string",
  enum: WATCH_MODES,
  description:
    "notify sends synthetic session messages only; follow-through also queues prompts for reviews and failing checks.",
};

const CREATE_INPUT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Pull request title." },
    body: {
      type: "string",
      description:
        "Pull request body. The agent has already committed and pushed.",
    },
    base: { type: "string", description: "Optional base branch." },
    head: { type: "string", description: "Optional head branch." },
    draft: {
      type: "boolean",
      description: "Create the pull request as a draft.",
    },
    mode: MODE_SCHEMA,
  },
  required: ["title"],
  additionalProperties: false,
};

const WATCH_INPUT_SCHEMA = {
  type: "object",
  properties: {
    url: {
      type: "string",
      description: "Existing github.com pull request URL.",
    },
    mode: MODE_SCHEMA,
  },
  required: ["url"],
  additionalProperties: false,
};

const UNWATCH_INPUT_SCHEMA = {
  type: "object",
  properties: {
    url: {
      type: "string",
      description: "Existing github.com pull request URL.",
    },
  },
  required: ["url"],
  additionalProperties: false,
};

const STATUS_INPUT_SCHEMA = {
  type: "object",
  properties: {
    url: {
      type: "string",
      description:
        "Optional pull request URL; omit to list this location's watches.",
    },
  },
  additionalProperties: false,
};

interface Binding {
  key: string;
  watch: WatchRecord;
  listener?: ListenerProcess;
  listenerStartedAt?: number;
  debounceTimer?: unknown;
  pollTimer?: unknown;
  restartTimer?: unknown;
  restartAttempts: number;
  reconciling: boolean;
  rerun: boolean;
  stopped: boolean;
}

const systemTimers: Timers = {
  now: () => Date.now(),
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const execFileAsync = promisify(execFileCallback);

const defaultExec: ExecFile = async (file, args, options) => {
  const result = await execFileAsync(file, args, {
    cwd: options.cwd,
    maxBuffer: options.maxBuffer,
    signal: options.signal,
  });
  return { stdout: String(result.stdout), stderr: String(result.stderr) };
};

// The listener is spawned without a shell. It inherits the server environment
// so gh can authenticate, but its output is never stored or logged.
const defaultSpawn: SpawnListener = (file, args, options) => {
  const child = spawnCallback(file, args, {
    cwd: options.cwd,
    signal: options.signal,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  // Status messages go to stderr. Drain them without logging so a long-lived
  // listener cannot block on a full pipe.
  child.stderr?.resume();

  return {
    onStdout: (listener) => {
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => listener(String(chunk)));
    },
    onExit: (listener) =>
      child.on("exit", (code, signal) => listener(code, signal)),
    onError: (listener) => child.on("error", listener),
    kill: () => {
      child.kill("SIGTERM");
    },
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedNumber(
  options: Record<string, unknown>,
  key: string,
  fallback: number,
): number {
  const value = options[key];
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < MIN_TIMER_MS
  ) {
    return fallback;
  }

  return Math.min(Math.floor(value), MAX_TIMER_MS);
}

function readOptions(
  options: Record<string, unknown> | undefined,
): GithubPrsOptions {
  const source = options ?? {};
  const restartMinMs = boundedNumber(
    source,
    "restartMinMs",
    DEFAULT_RESTART_MIN_MS,
  );
  const restartMaxMs = Math.max(
    restartMinMs,
    boundedNumber(source, "restartMaxMs", DEFAULT_RESTART_MAX_MS),
  );

  return {
    pollMs: boundedNumber(source, "pollMs", DEFAULT_POLL_MS),
    debounceMs: boundedNumber(source, "debounceMs", DEFAULT_DEBOUNCE_MS),
    restartMinMs,
    restartMaxMs,
    listenerMaxAgeMs: boundedNumber(
      source,
      "listenerMaxAgeMs",
      DEFAULT_LISTENER_MAX_AGE_MS,
    ),
  };
}

function parseMode(value: unknown): WatchMode {
  if (value === undefined) {
    return "notify";
  }

  if (typeof value === "string" && WATCH_MODES.includes(value as WatchMode)) {
    return value as WatchMode;
  }

  throw new Error(`mode must be one of ${WATCH_MODES.join(", ")}`);
}

function optionalString(
  input: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = input?.[key];
  if (value === undefined) {
    return undefined;
  }

  if (typeof value !== "string") {
    throw new Error(`${key} must be a string`);
  }

  return value;
}

function requiredString(
  input: Record<string, unknown> | undefined,
  key: string,
): string {
  const value = optionalString(input, key);
  if (value === undefined || value.trim() === "") {
    throw new Error(`${key} is required`);
  }

  return value;
}

function identityFor(value: string): PrIdentity {
  const identity = parsePrIdentity(value);
  if (!identity) {
    throw new Error("expected a github.com pull request URL");
  }

  return identity;
}

function errorDetail(error: unknown): string {
  if (isRecord(error) && typeof error.code === "number") {
    return ` (exit ${error.code})`;
  }

  return "";
}

// Builds the listener argv. The PR URL is passed as its own argument, never
// interpolated into a shell command.
function listenerArgs(prURL: string): string[] {
  const args = ["event", "listen", "--follow", "--resource", prURL];
  for (const event of LISTENER_EVENTS) {
    args.push("--event", event);
  }

  return args;
}

function statusView(
  record: WatchRecord,
  currentDirectory: string,
): Record<string, unknown> {
  return {
    prURL: record.prURL,
    sessionID: record.sessionID,
    locationDirectory: record.locationDirectory,
    mode: record.mode,
    active: record.active,
    initialized: record.initialized,
    reviewCount: record.reviewIDs.length,
    headSHA: record.headSHA,
    checkState: record.checkState,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    monitoredHere:
      record.active && record.locationDirectory === currentDirectory,
    ...(record.inactiveReason === undefined
      ? {}
      : { inactiveReason: record.inactiveReason }),
  };
}

function isSameBinding(
  record: WatchRecord,
  sessionID: string,
  directory: string,
): boolean {
  return (
    record.sessionID === sessionID && record.locationDirectory === directory
  );
}

export function createSetup(dependencies: GithubPrsDependencies) {
  if (
    !dependencies ||
    typeof dependencies.gh !== "string" ||
    !dependencies.gh.startsWith("/")
  ) {
    throw new Error("github-prs requires an absolute gh path");
  }

  const gh = dependencies.gh;
  const execFile = dependencies.execFile ?? defaultExec;
  const spawnListener = dependencies.spawnListener ?? defaultSpawn;
  const timers = dependencies.timers ?? systemTimers;

  return async function setup(
    ctx: RuntimeContext,
  ): Promise<() => Promise<void>> {
    const options = readOptions(ctx.options);
    const bindings = new Map<string, Binding>();
    const abortController = new AbortController();
    let cleaned = false;
    let toolRegistration: { dispose(): Promise<void> } | void;

    async function resolveSession(sessionID: string): Promise<string> {
      if (typeof sessionID !== "string" || sessionID.trim() === "") {
        throw new Error("session is unavailable");
      }

      let session: SessionInfoLike;
      try {
        session = await ctx.session.get({ sessionID });
      } catch {
        throw new Error("session is unavailable");
      }

      const directory = session?.location?.directory;
      if (typeof directory !== "string" || !directory.startsWith("/")) {
        throw new Error("session is unavailable");
      }

      return directory;
    }

    function clearTimers(binding: Binding): void {
      for (const handle of [
        binding.debounceTimer,
        binding.pollTimer,
        binding.restartTimer,
      ]) {
        if (handle !== undefined) {
          timers.clear(handle);
        }
      }

      binding.debounceTimer = undefined;
      binding.pollTimer = undefined;
      binding.restartTimer = undefined;
    }

    // Stops local work for a binding without changing its persisted record.
    function stopBinding(binding: Binding): void {
      binding.stopped = true;
      clearTimers(binding);

      const listener = binding.listener;
      binding.listener = undefined;
      binding.listenerStartedAt = undefined;
      if (listener) {
        listener.kill();
      }

      if (bindings.get(binding.key) === binding) {
        bindings.delete(binding.key);
      }
    }

    function schedulePoll(binding: Binding): void {
      if (binding.stopped) {
        return;
      }

      if (binding.pollTimer !== undefined) {
        timers.clear(binding.pollTimer);
      }

      binding.pollTimer = timers.set(() => {
        binding.pollTimer = undefined;

        // GitHub expires event subscriptions after 24 hours. Replace the stream
        // during the regular poll before that deadline; polling still reconciles
        // any events that arrive while the replacement is reconnecting.
        const listenerAge =
          binding.listenerStartedAt === undefined
            ? 0
            : timers.now() - binding.listenerStartedAt;
        if (binding.listener && listenerAge >= options.listenerMaxAgeMs) {
          const expired = binding.listener;
          binding.listener = undefined;
          binding.listenerStartedAt = undefined;
          binding.restartAttempts = 0;
          expired.kill();
          startListener(binding);
        }

        void reconcile(binding);
      }, options.pollMs);
    }

    function scheduleReconcile(binding: Binding, delayMs: number): void {
      if (binding.stopped) {
        return;
      }

      if (binding.debounceTimer !== undefined) {
        timers.clear(binding.debounceTimer);
      }

      binding.debounceTimer = timers.set(() => {
        binding.debounceTimer = undefined;
        void reconcile(binding);
      }, delayMs);
    }

    function scheduleRestart(binding: Binding): void {
      if (binding.stopped || binding.restartTimer !== undefined) {
        return;
      }

      const exponent = Math.min(binding.restartAttempts, MAX_BACKOFF_EXPONENT);
      binding.restartAttempts += 1;
      const delay = Math.min(
        options.restartMinMs * 2 ** exponent,
        options.restartMaxMs,
      );

      binding.restartTimer = timers.set(() => {
        binding.restartTimer = undefined;
        startListener(binding);
      }, delay);
    }

    // Starts one `gh event listen` process. Events are wakeups only; a single
    // stdout line never mutates watch state directly.
    function startListener(binding: Binding): void {
      if (binding.stopped || !binding.watch.active || binding.listener) {
        return;
      }

      let listener: ListenerProcess;
      try {
        listener = spawnListener(gh, listenerArgs(binding.watch.prURL), {
          cwd: binding.watch.locationDirectory,
          signal: abortController.signal,
        });
      } catch {
        scheduleRestart(binding);
        return;
      }

      binding.listener = listener;
      binding.listenerStartedAt = timers.now();
      let buffer = "";

      listener.onStdout((chunk) => {
        if (binding.stopped || binding.listener !== listener) {
          return;
        }

        const parsed = consumeListenerOutput(buffer, chunk);
        buffer = parsed.rest;
        if (parsed.events.length === 0) {
          return;
        }

        // A real event proves the stream works, so the next failure starts
        // again at the minimum restart delay.
        binding.restartAttempts = 0;
        scheduleReconcile(binding, options.debounceMs);
      });

      listener.onExit(() => {
        if (binding.listener !== listener) {
          return;
        }

        binding.listener = undefined;
        binding.listenerStartedAt = undefined;
        if (binding.stopped || !binding.watch.active) {
          return;
        }

        scheduleRestart(binding);
      });

      listener.onError(() => {
        if (binding.listener !== listener) {
          return;
        }

        binding.listener = undefined;
        binding.listenerStartedAt = undefined;
        if (binding.stopped || !binding.watch.active) {
          return;
        }

        scheduleRestart(binding);
      });
    }

    function attach(record: WatchRecord): void {
      const existing = bindings.get(identityFor(record.prURL).key);
      if (existing) {
        stopBinding(existing);
      }

      const binding: Binding = {
        key: identityFor(record.prURL).key,
        watch: record,
        restartAttempts: 0,
        reconciling: false,
        rerun: false,
        stopped: false,
      };
      bindings.set(binding.key, binding);

      startListener(binding);
      scheduleReconcile(binding, 0);
    }

    function deliveryID(
      binding: Binding,
      dedupeKey: string,
      actionable: boolean,
    ): string {
      const kind = actionable ? "prompt" : "synthetic";
      const digest = createHash("sha256")
        .update(
          `${binding.watch.sessionID}\n${binding.watch.prURL}\n${kind}\n${dedupeKey}`,
        )
        .digest("hex");
      return `msg_github_prs_${digest}`;
    }

    async function deliver(
      binding: Binding,
      events: ReturnType<typeof reconcileWatch>["events"],
    ): Promise<boolean> {
      for (const event of events) {
        if (binding.stopped) {
          return false;
        }

        const actionable =
          event.actionable && binding.watch.mode === "follow-through";
        const id = deliveryID(binding, event.dedupeKey, actionable);

        try {
          if (actionable) {
            await ctx.session.prompt({
              id,
              sessionID: binding.watch.sessionID,
              text: event.prompt,
              delivery: "queue",
            });
          } else {
            await ctx.session.synthetic({
              id,
              sessionID: binding.watch.sessionID,
              text: event.text,
            });
          }
        } catch {
          return false;
        }
      }

      return true;
    }

    async function reconcileOnce(binding: Binding): Promise<void> {
      // A wakeup can arrive after unwatch, a rebind, or an unload.
      if (binding.stopped || !binding.watch.active) {
        stopBinding(binding);
        return;
      }

      if (binding.watch.locationDirectory !== ctx.location.directory) {
        stopBinding(binding);
        return;
      }

      // Storage is authoritative. Another location may have rebound or removed
      // the watch since this listener started.
      let stored: WatchRecord | undefined;
      try {
        stored = parseWatchRecord(await ctx.storage.get(binding.key));
      } catch {
        schedulePoll(binding);
        return;
      }

      if (
        !stored ||
        !stored.active ||
        stored.locationDirectory !== ctx.location.directory
      ) {
        stopBinding(binding);
        return;
      }

      // A record stored under another pull request's key is corrupt input.
      if (identityFor(stored.prURL).key !== binding.key) {
        stopBinding(binding);
        return;
      }

      binding.watch = stored;

      // Never select another session when the bound one is unavailable. Keep
      // the baseline intact and retry so a transient server failure cannot
      // discard an event or permanently kill the watch.
      try {
        await ctx.session.get({ sessionID: stored.sessionID });
      } catch {
        schedulePoll(binding);
        return;
      }

      if (binding.stopped) {
        return;
      }

      let stdout: string;
      try {
        const result = await execFile(
          gh,
          ["pr", "view", stored.prURL, "--json", PR_VIEW_FIELDS],
          {
            cwd: stored.locationDirectory,
            maxBuffer: EXEC_MAX_BUFFER,
            signal: abortController.signal,
          },
        );
        stdout = result.stdout;
      } catch {
        schedulePoll(binding);
        return;
      }

      if (binding.stopped) {
        return;
      }

      let snapshot: PrSnapshot | undefined;
      try {
        snapshot = parsePrView(JSON.parse(stdout));
      } catch {
        snapshot = undefined;
      }

      const expectedKey = identityFor(stored.prURL).key;
      if (!snapshot || identityFor(snapshot.url).key !== expectedKey) {
        // An invalid payload is treated like a transient API failure. Keep the
        // last known-good baseline and try again on the next poll.
        schedulePoll(binding);
        return;
      }

      const result = reconcileWatch(stored, snapshot, timers.now());

      // Deliver before advancing the baseline. Every message has a deterministic
      // ID, so a crash after admission but before the storage write retries the
      // same inbox item instead of losing the event or duplicating the message.
      const delivered = await deliver(binding, result.events);
      if (!delivered) {
        schedulePoll(binding);
        return;
      }

      try {
        await ctx.storage.set(binding.key, result.watch);
      } catch {
        schedulePoll(binding);
        return;
      }
      binding.watch = result.watch;

      if (binding.stopped) {
        return;
      }

      if (result.stop) {
        stopBinding(binding);
        return;
      }

      schedulePoll(binding);
    }

    async function reconcile(binding: Binding): Promise<void> {
      if (binding.stopped) {
        return;
      }

      if (binding.reconciling) {
        binding.rerun = true;
        return;
      }

      binding.reconciling = true;
      try {
        await reconcileOnce(binding);
      } catch {
        // No listener callback may escape as an unhandled rejection.
        schedulePoll(binding);
      } finally {
        binding.reconciling = false;
        if (binding.rerun && !binding.stopped) {
          binding.rerun = false;
          scheduleReconcile(binding, 0);
        }
      }
    }

    async function beginWatch(input: {
      identity: PrIdentity;
      sessionID: string;
      directory: string;
      mode: WatchMode;
    }): Promise<WatchRecord> {
      const key = input.identity.key;
      let existing: WatchRecord | undefined;
      try {
        existing = parseWatchRecord(await ctx.storage.get(key));
      } catch {
        throw new Error("watch storage is unavailable");
      }

      const now = timers.now();
      const previous = bindings.get(key);

      // Re-registering the same binding is idempotent. A mode change updates
      // the existing listener instead of restarting it.
      if (
        existing &&
        existing.active &&
        isSameBinding(existing, input.sessionID, input.directory)
      ) {
        const updated: WatchRecord = {
          ...existing,
          prURL: input.identity.url,
          mode: input.mode,
          updatedAt: now,
        };

        try {
          await ctx.storage.set(key, updated);
        } catch {
          throw new Error("watch storage is unavailable");
        }

        if (previous) {
          previous.watch = updated;
        } else if (updated.locationDirectory === ctx.location.directory) {
          attach(updated);
        }
        return updated;
      }

      let record: WatchRecord;
      if (existing) {
        // A deliberate rebind or reactivation starts a fresh silent baseline so
        // old reviews are not replayed into a different session.
        record = {
          ...existing,
          version: WATCH_RECORD_VERSION,
          prURL: input.identity.url,
          sessionID: input.sessionID,
          locationDirectory: input.directory,
          mode: input.mode,
          reviewIDs: [],
          headSHA: null,
          checkSignature: null,
          checkState: "none",
          active: true,
          initialized: false,
          updatedAt: now,
        };
        delete record.inactiveReason;
      } else {
        record = createWatchRecord({
          prURL: input.identity.url,
          sessionID: input.sessionID,
          locationDirectory: input.directory,
          mode: input.mode,
          now,
        });
      }

      try {
        await ctx.storage.set(key, record);
      } catch {
        throw new Error("watch storage is unavailable");
      }

      if (previous) {
        stopBinding(previous);
      }

      // Only the plugin instance for the session's location may monitor the
      // pull request. Other locations keep the record but do not spawn.
      if (
        record.active &&
        record.locationDirectory === ctx.location.directory
      ) {
        attach(record);
      }

      return record;
    }

    async function createPullRequest(
      input: Record<string, unknown> | undefined,
      context: ToolContextLike,
    ): Promise<ToolResultLike> {
      const title = requiredString(input, "title");
      const mode = parseMode(input?.mode);
      const directory = await resolveSession(context?.sessionID);

      const args = [
        "pr",
        "create",
        "--title",
        title,
        "--body",
        optionalString(input, "body") ?? "",
      ];
      const base = optionalString(input, "base");
      const head = optionalString(input, "head");
      if (base !== undefined && base !== "") {
        args.push("--base", base);
      }
      if (head !== undefined && head !== "") {
        args.push("--head", head);
      }
      if (input?.draft === true) {
        args.push("--draft");
      }

      let stdout: string;
      try {
        const result = await execFile(gh, args, {
          cwd: directory,
          maxBuffer: EXEC_MAX_BUFFER,
          signal: context.signal ?? abortController.signal,
        });
        stdout = result.stdout;
      } catch (error) {
        throw new Error(`gh pr create failed${errorDetail(error)}`);
      }

      const prURL = extractPrURLOrThrow(stdout);
      const identity = identityFor(prURL);
      const record = await beginWatch({
        identity,
        sessionID: context.sessionID,
        directory,
        mode,
      });

      return {
        content: JSON.stringify({
          prURL: record.prURL,
          watched: true,
          mode: record.mode,
          sessionID: record.sessionID,
          locationDirectory: record.locationDirectory,
          monitoredHere:
            record.active &&
            record.locationDirectory === ctx.location.directory,
        }),
      };
    }

    function extractPrURLOrThrow(stdout: string): string {
      const prURL = extractPrURL(stdout);
      if (!prURL) {
        throw new Error("gh pr create did not return a pull request URL");
      }

      return prURL;
    }

    async function watchPullRequest(
      input: Record<string, unknown> | undefined,
      context: ToolContextLike,
    ): Promise<ToolResultLike> {
      const mode = parseMode(input?.mode);
      const identity = identityFor(requiredString(input, "url"));
      const directory = await resolveSession(context?.sessionID);
      const record = await beginWatch({
        identity,
        sessionID: context.sessionID,
        directory,
        mode,
      });

      return {
        content: JSON.stringify({
          prURL: record.prURL,
          watched: true,
          mode: record.mode,
          sessionID: record.sessionID,
          locationDirectory: record.locationDirectory,
          monitoredHere:
            record.active &&
            record.locationDirectory === ctx.location.directory,
        }),
      };
    }

    async function unwatchPullRequest(
      input: Record<string, unknown> | undefined,
    ): Promise<ToolResultLike> {
      const identity = identityFor(requiredString(input, "url"));
      const binding = bindings.get(identity.key);
      if (binding) {
        stopBinding(binding);
      }

      let removed = false;
      try {
        const existing = parseWatchRecord(await ctx.storage.get(identity.key));
        removed = existing !== undefined;
        await ctx.storage.remove(identity.key);
      } catch {
        throw new Error("watch storage is unavailable");
      }

      return {
        content: JSON.stringify({ prURL: identity.url, removed }),
      };
    }

    async function watchStatus(
      input: Record<string, unknown> | undefined,
    ): Promise<ToolResultLike> {
      const url = optionalString(input, "url");
      const identity =
        url !== undefined && url !== "" ? identityFor(url) : undefined;

      try {
        if (identity) {
          const record = parseWatchRecord(await ctx.storage.get(identity.key));
          if (!record || identityFor(record.prURL).key !== identity.key) {
            return {
              content: JSON.stringify({ found: false, prURL: identity.url }),
            };
          }

          return {
            content: JSON.stringify({
              found: true,
              ...statusView(record, ctx.location.directory),
            }),
          };
        }

        const watches: Record<string, unknown>[] = [];
        let after: string | undefined;
        for (let page = 0; page < MAX_SCAN_PAGES; page++) {
          const scanned = await ctx.storage.scan({
            prefix: WATCH_KEY_PREFIX,
            after,
            limit: SCAN_PAGE_SIZE,
          });

          for (const entry of scanned.entries) {
            const record = parseWatchRecord(entry.value);
            if (
              !record ||
              record.locationDirectory !== ctx.location.directory
            ) {
              continue;
            }

            if (identityFor(record.prURL).key !== entry.key) {
              continue;
            }

            watches.push(statusView(record, ctx.location.directory));
          }

          after = scanned.next;
          if (!after) {
            break;
          }
        }

        return {
          content: JSON.stringify({
            found: true,
            directory: ctx.location.directory,
            watches,
          }),
        };
      } catch {
        throw new Error("watch storage is unavailable");
      }
    }

    toolRegistration = await ctx.tool.transform((editor) => {
      editor.namespace({
        name: NAMESPACE,
        description:
          "Create, watch, and inspect GitHub pull requests for the current session.",
      });

      editor.add({
        name: TOOL_CREATE,
        description:
          "Create a GitHub pull request from the current session worktree with gh, then watch it. The agent must have committed and pushed first. Returns the pull request URL.",
        input: CREATE_INPUT_SCHEMA,
        options: { namespace: NAMESPACE, codemode: true },
        execute: createPullRequest,
      });

      editor.add({
        name: TOOL_WATCH,
        description:
          "Watch an existing github.com pull request for reviews, state changes, and settled checks. notify mode only annotates the session; follow-through mode queues prompts for actionable events.",
        input: WATCH_INPUT_SCHEMA,
        options: { namespace: NAMESPACE, codemode: true },
        execute: watchPullRequest,
      });

      editor.add({
        name: TOOL_UNWATCH,
        description:
          "Stop watching a pull request and remove its persisted watch.",
        input: UNWATCH_INPUT_SCHEMA,
        options: { namespace: NAMESPACE, codemode: true },
        execute: (input) => unwatchPullRequest(input),
      });

      editor.add({
        name: TOOL_STATUS,
        description:
          "Report watch status for one pull request or for every watch bound to this location.",
        input: STATUS_INPUT_SCHEMA,
        options: { namespace: NAMESPACE, codemode: true },
        execute: (input) => watchStatus(input),
      });
    });

    // Restore active bindings that belong to this location. The immediate
    // reconciliation catches changes made while the plugin was not running.
    try {
      let after: string | undefined;
      for (let page = 0; page < MAX_SCAN_PAGES; page++) {
        const scanned = await ctx.storage.scan({
          prefix: WATCH_KEY_PREFIX,
          after,
          limit: SCAN_PAGE_SIZE,
        });

        for (const entry of scanned.entries) {
          const record = parseWatchRecord(entry.value);
          if (
            !record ||
            !record.active ||
            record.locationDirectory !== ctx.location.directory
          ) {
            continue;
          }

          const key = identityFor(record.prURL).key;
          if (entry.key !== key || bindings.has(key)) {
            continue;
          }

          attach(record);
        }

        after = scanned.next;
        if (!after) {
          break;
        }
      }
    } catch {
      // A storage outage must not stop the plugin from registering tools.
    }

    return async function cleanup(): Promise<void> {
      if (cleaned) {
        return;
      }
      cleaned = true;

      for (const binding of [...bindings.values()]) {
        stopBinding(binding);
      }
      abortController.abort();

      try {
        await toolRegistration?.dispose();
      } catch {
        // Plugin unload disposes registrations too; double disposal is fine.
      }
    };
  };
}

export function watchKeyFor(prURL: string): string | undefined {
  return parsePrIdentity(prURL)?.key;
}
