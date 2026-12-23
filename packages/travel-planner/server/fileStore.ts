// Local JSON file-backed implementation of the Waybook store contract.
// Each trip lives in its own JSON file under trips/ and each undo history in
// undo/. Writes are atomic via temp file plus rename and check the revision
// before replacing an existing trip.

import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  chmod,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { validateTrip } from "../src/model.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
import type { KeyValueStorage } from "../src/syncEngine.ts";
import type { Trip } from "../src/types.ts";
import type { UndoGraph } from "../src/undoTree.ts";

const DATA_DIR_ENV = "WAYBOOK_DATA_DIR";
const DEFAULT_DATA_DIR_RELATIVE = path.join(".local", "share", "waybook");
const TRIPS_DIRECTORY = "trips";
const UNDO_DIRECTORY = "undo";
const GRAPH_FILE_PREFIX = "graph-";
const JSON_EXTENSION = ".json";
const TEMP_FILE_PREFIX = ".";
const TEMP_FILE_SUFFIX = ".tmp";
const DATA_DIR_LOCK_FILE = ".waybook.lock";
const SYNC_STATE_FILE = "sync-state.json";
const SYNC_STATE_LOCK_FILE = ".sync-state.lock";
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const LOCK_STALE_MS = 30_000;
const LOCK_TIMEOUT_MS = 10_000;
const LOCK_INITIAL_BACKOFF_MS = 5;
const LOCK_MAX_BACKOFF_MS = 50;
const MAX_ID_LENGTH = 200;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_HISTORY_HEAD = Number.MAX_SAFE_INTEGER;
const JSON_INDENT = 2;
const SYNC_SLEEP_ARRAY = new Int32Array(new SharedArrayBuffer(4));

export function resolveDataDir(): string {
  const configured = process.env[DATA_DIR_ENV];
  if (typeof configured === "string" && configured.trim().length > 0) {
    return configured;
  }
  return path.join(os.homedir(), DEFAULT_DATA_DIR_RELATIVE);
}

export function isSafeTripId(id: unknown): id is string {
  if (typeof id !== "string") {
    return false;
  }
  if (id.length === 0 || id.length > MAX_ID_LENGTH) {
    return false;
  }
  return SAFE_ID_PATTERN.test(id);
}

function assertSafeTripId(id: unknown): string {
  if (!isSafeTripId(id)) {
    throw new Error("Invalid trip ID");
  }
  return id;
}

interface ErrorWithCode {
  code?: string;
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as ErrorWithCode).code === "ENOENT"
  );
}

function isAlreadyExistsError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as ErrorWithCode).code === "EEXIST"
  );
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (
      typeof error === "object" &&
      error !== null &&
      (error as ErrorWithCode).code === "EPERM"
    );
  }
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sleepSync(ms: number): void {
  Atomics.wait(SYNC_SLEEP_ARRAY, 0, 0, ms);
}

interface LockMetadata {
  pid: number;
  startedAt: number;
  token: string;
}

function parseLockMetadata(text: string): Partial<LockMetadata> {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed === "object" && parsed !== null) {
      return parsed as Partial<LockMetadata>;
    }
  } catch {
    // Corrupt or truncated lock file; fall back to mtime staleness check.
  }
  return {};
}

export interface FileLockOptions {
  timeoutMs?: number;
  staleMs?: number;
}

async function isStaleLockAsync(
  lockPath: string,
  staleMs: number,
): Promise<boolean> {
  try {
    const info = await stat(lockPath);
    if (Date.now() - info.mtimeMs > staleMs) {
      return true;
    }
    const text = await readFile(lockPath, "utf8");
    const meta = parseLockMetadata(text);
    if (typeof meta.startedAt === "number" && Date.now() - meta.startedAt > staleMs) {
      return true;
    }
    if (typeof meta.pid === "number" && !isProcessAlive(meta.pid)) {
      return true;
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      return false;
    }
  }
  return false;
}

function isStaleLockSync(lockPath: string, staleMs: number): boolean {
  try {
    const info = statSync(lockPath);
    if (Date.now() - info.mtimeMs > staleMs) {
      return true;
    }
    const text = readFileSync(lockPath, "utf8");
    const meta = parseLockMetadata(text);
    if (typeof meta.startedAt === "number" && Date.now() - meta.startedAt > staleMs) {
      return true;
    }
    if (typeof meta.pid === "number" && !isProcessAlive(meta.pid)) {
      return true;
    }
  } catch (error) {
    if (isNotFoundError(error)) {
      return false;
    }
  }
  return false;
}

// Acquires an exclusive cross-process lockfile using O_EXCL with stale-lock
// cleanup (age timeout or dead PID) and jittered backoff retries.
export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const deadline = Date.now() + timeoutMs;
  const token = randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
    token,
  } satisfies LockMetadata);

  await mkdir(path.dirname(lockPath), { recursive: true });
  let backoffMs = LOCK_INITIAL_BACKOFF_MS;
  let acquired = false;

  while (!acquired) {
    try {
      const handle = await open(lockPath, "wx", PRIVATE_FILE_MODE);
      try {
        await handle.writeFile(payload, "utf8");
      } finally {
        await handle.close();
      }
      acquired = true;
    } catch (error) {
      if (!isAlreadyExistsError(error)) {
        throw error;
      }
      if (await isStaleLockAsync(lockPath, staleMs)) {
        await rm(lockPath, { force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for file lock: ${lockPath}`);
      }
      const jitter = Math.floor(Math.random() * LOCK_INITIAL_BACKOFF_MS);
      await sleepAsync(Math.min(backoffMs + jitter, LOCK_MAX_BACKOFF_MS));
      backoffMs = Math.min(backoffMs * 2, LOCK_MAX_BACKOFF_MS);
    }
  }

  try {
    return await task();
  } finally {
    try {
      const current = parseLockMetadata(await readFile(lockPath, "utf8"));
      if (current.token === token) {
        await rm(lockPath, { force: true });
      }
    } catch {
      // Lock already removed or replaced.
    }
  }
}

function withFileLockSync<T>(
  lockPath: string,
  task: () => T,
  options: FileLockOptions = {},
): T {
  const timeoutMs = options.timeoutMs ?? LOCK_TIMEOUT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const deadline = Date.now() + timeoutMs;
  const token = randomUUID();
  const payload = JSON.stringify({
    pid: process.pid,
    startedAt: Date.now(),
    token,
  } satisfies LockMetadata);

  mkdirSync(path.dirname(lockPath), { recursive: true });
  let backoffMs = LOCK_INITIAL_BACKOFF_MS;
  let acquired = false;

  while (!acquired) {
    try {
      const fd = openSync(lockPath, "wx", PRIVATE_FILE_MODE);
      try {
        writeFileSync(fd, payload, "utf8");
      } finally {
        closeSync(fd);
      }
      acquired = true;
    } catch (error) {
      if (!isAlreadyExistsError(error)) {
        throw error;
      }
      if (isStaleLockSync(lockPath, staleMs)) {
        try {
          rmSync(lockPath, { force: true });
        } catch {
          // Another process removed the stale lock first.
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for file lock: ${lockPath}`);
      }
      const jitter = Math.floor(Math.random() * LOCK_INITIAL_BACKOFF_MS);
      sleepSync(Math.min(backoffMs + jitter, LOCK_MAX_BACKOFF_MS));
      backoffMs = Math.min(backoffMs * 2, LOCK_MAX_BACKOFF_MS);
    }
  }

  try {
    return task();
  } finally {
    try {
      const current = parseLockMetadata(readFileSync(lockPath, "utf8"));
      if (current.token === token) {
        rmSync(lockPath, { force: true });
      }
    } catch {
      // Lock already removed or replaced.
    }
  }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function validateHistoryRecord(raw: unknown): HistoryRecord {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Undo history must be an object");
  }
  const record = raw as Record<string, unknown>;
  if (
    typeof record.head !== "number" ||
    !Number.isSafeInteger(record.head) ||
    record.head < 0 ||
    record.head > MAX_HISTORY_HEAD
  ) {
    throw new Error("Undo history head must be a non-negative integer");
  }
  if (!Array.isArray(record.stack)) {
    throw new Error("Undo history stack must be an array");
  }
  const stack = record.stack.map((trip, index) => {
    try {
      return validateTrip(trip);
    } catch (error) {
      const message = toError(error).message;
      throw new Error(`Invalid undo history snapshot ${index}: ${message}`);
    }
  });
  return { head: record.head, stack };
}

function validateUndoGraph(raw: unknown, tripId: string): UndoGraph {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Undo graph must be an object");
  }
  const record = raw as Record<string, unknown>;
  if (record.tripId !== tripId) {
    throw new Error("Undo graph tripId does not match its key");
  }
  if (
    typeof record.headId !== "string" ||
    typeof record.mainBranch !== "string" ||
    typeof record.branches !== "object" ||
    record.branches === null ||
    Array.isArray(record.branches) ||
    typeof record.nodes !== "object" ||
    record.nodes === null ||
    Array.isArray(record.nodes)
  ) {
    throw new Error("Undo graph shape is invalid");
  }
  return structuredClone(record as unknown as UndoGraph);
}

async function writeJsonAtomic(
  filePath: string,
  value: unknown,
  mode?: number,
): Promise<void> {
  const directory = path.dirname(filePath);
  await mkdir(directory, { recursive: true });
  const baseName = path.basename(filePath);
  const tempPath = path.join(
    directory,
    `${TEMP_FILE_PREFIX}${baseName}.${process.pid}.${randomUUID()}${TEMP_FILE_SUFFIX}`,
  );
  try {
    const text = `${JSON.stringify(value, null, JSON_INDENT)}\n`;
    await writeFile(tempPath, text, { encoding: "utf8", mode });
    if (mode !== undefined) {
      await chmod(tempPath, mode);
    }
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class FileStore implements Store {
  readonly dataDir: string;
  private readonly listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? resolveDataDir();
  }

  private lockPath(): string {
    return path.join(this.dataDir, DATA_DIR_LOCK_FILE);
  }

  withLock<T>(task: () => Promise<T>, options?: FileLockOptions): Promise<T> {
    return withFileLock(this.lockPath(), task, options);
  }

  private tripPath(id: string): string {
    return path.join(this.dataDir, TRIPS_DIRECTORY, `${id}${JSON_EXTENSION}`);
  }

  private historyPath(tripId: string): string {
    return path.join(
      this.dataDir,
      UNDO_DIRECTORY,
      `${tripId}${JSON_EXTENSION}`,
    );
  }

  private graphPath(tripId: string): string {
    return path.join(
      this.dataDir,
      UNDO_DIRECTORY,
      `${GRAPH_FILE_PREFIX}${tripId}${JSON_EXTENSION}`,
    );
  }

  // Serializes mutations within this store instance so revision checks and
  // atomic file replacements cannot interleave with another local write.
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch (error) {
        console.error("Store subscriber failed", error);
      }
    }
  }

  private async readTripFile(id: string): Promise<Trip | undefined> {
    let text: string;
    try {
      text = await readFile(this.tripPath(id), "utf8");
    } catch (error) {
      if (isNotFoundError(error)) {
        return undefined;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Stored trip ${id} is not valid JSON`);
    }
    return validateTrip(parsed);
  }

  private async readHistoryFile(tripId: string): Promise<HistoryRecord | null> {
    let text: string;
    try {
      text = await readFile(this.historyPath(tripId), "utf8");
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Stored undo history for ${tripId} is not valid JSON`);
    }
    return validateHistoryRecord(parsed);
  }

  private async readGraphFile(tripId: string): Promise<UndoGraph | null> {
    let text: string;
    try {
      text = await readFile(this.graphPath(tripId), "utf8");
    } catch (error) {
      if (isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(`Stored undo graph for ${tripId} is not valid JSON`);
    }
    return validateUndoGraph(parsed, tripId);
  }

  async list(): Promise<Trip[]> {
    const directory = path.join(this.dataDir, TRIPS_DIRECTORY);
    await mkdir(directory, { recursive: true });
    const entries = await readdir(directory, { withFileTypes: true });
    const ids: string[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(JSON_EXTENSION)) {
        continue;
      }
      const id = entry.name.slice(0, -JSON_EXTENSION.length);
      if (isSafeTripId(id)) {
        ids.push(id);
      }
    }
    ids.sort();
    const trips: Trip[] = [];
    for (const id of ids) {
      const trip = await this.readTripFile(id);
      if (trip !== undefined) {
        trips.push(trip);
      }
    }
    return trips;
  }

  async get(id: string): Promise<Trip> {
    const tripId = assertSafeTripId(id);
    const trip = await this.readTripFile(tripId);
    if (trip === undefined) {
      throw new Error(`Missing trip: ${tripId}`);
    }
    return trip;
  }

  async put(trip: Trip, expectedRevision: number | null): Promise<void> {
    if (typeof trip === "object" && trip !== null) {
      assertSafeTripId(trip.id);
    }
    const canonical = validateTrip(trip);
    const id = assertSafeTripId(canonical.id);
    await this.enqueue(() =>
      withFileLock(this.lockPath(), async () => {
        const current = await this.readTripFile(id);
        if (expectedRevision === null) {
          if (current !== undefined) {
            throw new Error(`Trip already exists: ${id}`);
          }
        } else if (current === undefined) {
          throw new Error(`Missing trip: ${id}`);
        } else if (current.revision !== expectedRevision) {
          throw new Error(
            `Stale revision for trip ${id}: expected ${expectedRevision}, found ${current.revision}`,
          );
        }
        await writeJsonAtomic(this.tripPath(id), canonical);
        this.notify();
      }),
    );
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const tripId = assertSafeTripId(id);
    await this.enqueue(() =>
      withFileLock(this.lockPath(), async () => {
        const current = await this.readTripFile(tripId);
        if (current === undefined) {
          throw new Error(`Missing trip: ${tripId}`);
        }
        if (current.revision !== expectedRevision) {
          throw new Error(
            `Stale revision for trip ${tripId}: expected ${expectedRevision}, found ${current.revision}`,
          );
        }
        await rm(this.tripPath(tripId), { force: true });
        await rm(this.historyPath(tripId), { force: true });
        await rm(this.graphPath(tripId), { force: true });
        this.notify();
      }),
    );
  }

  subscribe(listener: () => void): () => void {
    if (typeof listener !== "function") {
      throw new TypeError("Store listener must be a function");
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async getHistory(tripId: string): Promise<HistoryRecord | null> {
    const id = assertSafeTripId(tripId);
    return this.readHistoryFile(id);
  }

  async putHistory(tripId: string, record: HistoryRecord): Promise<void> {
    const id = assertSafeTripId(tripId);
    const validated = validateHistoryRecord(record);
    await this.enqueue(() =>
      withFileLock(this.lockPath(), async () => {
        await writeJsonAtomic(this.historyPath(id), validated);
      }),
    );
  }

  async getGraph(tripId: string): Promise<UndoGraph | null> {
    const id = assertSafeTripId(tripId);
    return this.readGraphFile(id);
  }

  async putGraph(tripId: string, graph: UndoGraph): Promise<void> {
    const id = assertSafeTripId(tripId);
    const validated = validateUndoGraph(graph, id);
    await this.enqueue(() =>
      withFileLock(this.lockPath(), async () => {
        await writeJsonAtomic(this.graphPath(id), validated);
        this.notify();
      }),
    );
  }

  async deleteGraph(tripId: string): Promise<void> {
    const id = assertSafeTripId(tripId);
    await this.enqueue(() =>
      withFileLock(this.lockPath(), async () => {
        await rm(this.graphPath(id), { force: true });
      }),
    );
  }
}

// Synchronous KeyValueStorage backed by WAYBOOK_DATA_DIR/sync-state.json with
// 0o600 file permissions inside a 0o700 directory. Every read reloads from disk
// and every write holds an exclusive cross-process lockfile so multiple MCP
// processes never clobber sync cursors, pending outboxes or share keys.
export class FileSyncStorage implements KeyValueStorage {
  readonly dataDir: string;
  readonly filePath: string;
  private readonly lockFilePath: string;

  constructor(dataDir?: string) {
    this.dataDir = dataDir ?? resolveDataDir();
    this.filePath = path.join(this.dataDir, SYNC_STATE_FILE);
    this.lockFilePath = path.join(this.dataDir, SYNC_STATE_LOCK_FILE);
  }

  private readAll(): Record<string, string> {
    let text: string;
    try {
      text = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (isNotFoundError(error)) {
        return {};
      }
      throw error;
    }
    try {
      const parsed = JSON.parse(text) as unknown;
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        return {};
      }
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === "string") {
          result[key] = value;
        }
      }
      return result;
    } catch {
      return {};
    }
  }

  private writeAll(records: Record<string, string>): void {
    mkdirSync(this.dataDir, { recursive: true, mode: PRIVATE_DIR_MODE });
    chmodSync(this.dataDir, PRIVATE_DIR_MODE);
    const tempPath = path.join(
      this.dataDir,
      `${TEMP_FILE_PREFIX}${SYNC_STATE_FILE}.${process.pid}.${randomUUID()}${TEMP_FILE_SUFFIX}`,
    );
    try {
      const text = `${JSON.stringify(records, null, JSON_INDENT)}\n`;
      writeFileSync(tempPath, text, {
        encoding: "utf8",
        mode: PRIVATE_FILE_MODE,
      });
      chmodSync(tempPath, PRIVATE_FILE_MODE);
      renameSync(tempPath, this.filePath);
    } catch (error) {
      try {
        rmSync(tempPath, { force: true });
      } catch {
        // Ignore cleanup failures.
      }
      throw error;
    }
  }

  get length(): number {
    return Object.keys(this.readAll()).length;
  }

  key(index: number): string | null {
    const keys = Object.keys(this.readAll()).sort();
    return keys[index] ?? null;
  }

  getItem(key: string): string | null {
    const records = this.readAll();
    return Object.hasOwn(records, key) ? records[key] : null;
  }

  setItem(key: string, value: string): void {
    withFileLockSync(this.lockFilePath, () => {
      const records = this.readAll();
      records[key] = value;
      this.writeAll(records);
    });
  }

  removeItem(key: string): void {
    withFileLockSync(this.lockFilePath, () => {
      const records = this.readAll();
      if (!Object.hasOwn(records, key)) {
        return;
      }
      delete records[key];
      this.writeAll(records);
    });
  }
}

export function createFileStore(dataDir?: string): FileStore {
  return new FileStore(dataDir);
}
