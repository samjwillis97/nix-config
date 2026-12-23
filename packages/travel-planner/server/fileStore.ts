// Local JSON file-backed implementation of the Waybook store contract.
// Each trip lives in its own JSON file under trips/ and each undo history in
// undo/. Writes are atomic via temp file plus rename and check the revision
// before replacing an existing trip.

import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { validateTrip } from "../src/model.ts";
import type { HistoryRecord, Store } from "../src/store.ts";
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
const MAX_ID_LENGTH = 200;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_HISTORY_HEAD = Number.MAX_SAFE_INTEGER;
const JSON_INDENT = 2;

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
    await writeFile(tempPath, text, "utf8");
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
    await this.enqueue(async () => {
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
    });
  }

  async remove(id: string, expectedRevision: number): Promise<void> {
    const tripId = assertSafeTripId(id);
    await this.enqueue(async () => {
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
    });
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
    await this.enqueue(async () => {
      await writeJsonAtomic(this.historyPath(id), validated);
    });
  }

  async getGraph(tripId: string): Promise<UndoGraph | null> {
    const id = assertSafeTripId(tripId);
    return this.readGraphFile(id);
  }

  async putGraph(tripId: string, graph: UndoGraph): Promise<void> {
    const id = assertSafeTripId(tripId);
    const validated = validateUndoGraph(graph, id);
    await this.enqueue(async () => {
      await writeJsonAtomic(this.graphPath(id), validated);
      this.notify();
    });
  }
}

export function createFileStore(dataDir?: string): FileStore {
  return new FileStore(dataDir);
}
