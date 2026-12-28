// IndexedDB snapshot store and versioned backup codec for travel-planner.
// Each trip is one record keyed by its stable ID; mutations check the stored
// revision inside the same read/write transaction that writes the new snapshot.

import type { Day, Entry, Place, Trip, TripProposal } from "./types.ts";
import type { UndoGraph } from "./undoTree.ts";
import { validateTrip } from "./model.ts";

const DATABASE_NAME = "waybook";
const DATABASE_VERSION = 2;
const TRIP_STORE_NAME = "trips";
const UNDO_STORE_NAME = "undo";
const UNDO_GRAPH_KEY_PREFIX = "graph:";
const CHANGE_CHANNEL_NAME = "waybook-store";
const CHANGE_MESSAGE_TYPE = "changed";
const BACKUP_VERSION = 1;
const MAX_HISTORY_HEAD = Number.MAX_SAFE_INTEGER;
const FX_RATE_SOURCES = ["manual", "live"] as const;

type FxRateSource = (typeof FX_RATE_SOURCES)[number];

interface FxRate {
  rate: number;
  source: FxRateSource;
  updatedAt: string;
}

type FxRates = Record<string, FxRate>;

// Fields introduced after v1 backups shipped are read through this structural
// view so older Trip shapes still compile against the codec helpers.
type TripWithFx = Trip & {
  fxRates?: FxRates;
};

type EntryWithFx = Entry & {
  costCurrency?: string;
  fxRateFixed?: number;
};

export interface HistoryRecord {
  head: number;
  stack: Trip[];
}

export interface Store {
  list(): Promise<Trip[]>;
  get(id: string): Promise<Trip>;
  put(trip: Trip, expectedRevision: number | null): Promise<void>;
  remove(id: string, expectedRevision: number): Promise<void>;
  subscribe(listener: () => void): () => void;
  getHistory?(tripId: string): Promise<HistoryRecord | null>;
  putHistory?(tripId: string, record: HistoryRecord): Promise<void>;
  getGraph?(tripId: string): Promise<UndoGraph | null>;
  putGraph?(tripId: string, graph: UndoGraph): Promise<void>;
  deleteGraph?(tripId: string): Promise<void>;
}

// Versioned backup envelope. Optional fields are explicit nulls on the wire so
// older readers can distinguish "cleared" from fields an older writer omitted.
export function encode(trip: Trip): string {
  const canonical = validateTrip(trip);
  const wire = {
    version: BACKUP_VERSION,
    trip: {
      id: canonical.id,
      revision: canonical.revision,
      title: canonical.title,
      currency: canonical.currency,
      startDate: optional(canonical.startDate),
      window: optional(canonical.window),
      source: optional(canonical.source),
      fxRates: wireFxRates(canonical),
      proposals: wireProposals(canonical),
      checklist: wireChecklist(canonical),
      attachments: wireAttachments(canonical),
      travelers: wireTravelers(canonical),
      pings: wirePings(canonical),
      days: canonical.days.map(wireDay),
      entries: canonical.entries.map(wireEntry),
      places: canonical.places.map(wirePlace),
    },
  };

  return JSON.stringify(wire);
}

// Parse and validate a backup envelope before handing the trip to the model.
export function decode(json: string): Trip {
  if (typeof json !== "string") {
    throw new Error("Backup must be JSON text");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Backup is not valid JSON");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Backup must be a JSON object");
  }

  const envelope = parsed as Record<string, unknown>;
  if (envelope.version !== BACKUP_VERSION) {
    throw new Error(`Unsupported backup version: ${String(envelope.version)}`);
  }

  if (!Object.hasOwn(envelope, "trip")) {
    throw new Error("Backup is missing trip");
  }

  return validateTrip(normalizeWireTrip(envelope.trip));
}

// Legacy v1 backups omit newer optional fields, while newer writers emit
// explicit nulls for cleared values. Strip those nulls before model validation
// so both forms decode to the same trip shape.
function normalizeWireTrip(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };
  if (record.fxRates === null) {
    delete record.fxRates;
  }
  if (record.proposals === null) {
    delete record.proposals;
  }
  if (record.checklist === null) {
    delete record.checklist;
  }
  if (record.attachments === null) {
    delete record.attachments;
  }
  if (record.travelers === null) {
    delete record.travelers;
  }
  if (record.pings === null) {
    delete record.pings;
  }
  if (Array.isArray(record.entries)) {
    record.entries = record.entries.map(normalizeWireEntry);
  }
  return record;
}

function normalizeWireEntry(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return raw;
  }

  const record = { ...(raw as Record<string, unknown>) };
  if (record.costCurrency === null) {
    delete record.costCurrency;
  }
  if (record.fxRateFixed === null) {
    delete record.fxRateFixed;
  }
  if (record.isIdea === null) {
    delete record.isIdea;
  }
  if (record.actualCostMinor === null) {
    delete record.actualCostMinor;
  }
  if (record.paidBy === null) {
    delete record.paidBy;
  }
  if (record.splitMode === null) {
    delete record.splitMode;
  }
  if (record.splitAmong === null) {
    delete record.splitAmong;
  }
  if (record.votes === null) {
    delete record.votes;
  }
  return record;
}

function optional<T>(value: T | undefined): T | null {
  return value === undefined ? null : value;
}

function wireFxRates(trip: Trip): FxRates | null {
  const fxRates = (trip as TripWithFx).fxRates;
  if (fxRates === undefined) {
    return null;
  }

  const wire: FxRates = {};
  for (const [currency, fxRate] of Object.entries(fxRates)) {
    wire[currency] = {
      rate: fxRate.rate,
      source: fxRate.source,
      updatedAt: fxRate.updatedAt,
    };
  }
  return wire;
}

function wireProposals(trip: Trip): TripProposal[] | null {
  if (trip.proposals === undefined || trip.proposals.length === 0) {
    return null;
  }
  return structuredClone(trip.proposals);
}

function wireChecklist(trip: Trip) {
  if (trip.checklist === undefined || trip.checklist.length === 0) {
    return null;
  }
  return structuredClone(trip.checklist);
}

function wireAttachments(trip: Trip) {
  if (trip.attachments === undefined || trip.attachments.length === 0) {
    return null;
  }
  return structuredClone(trip.attachments);
}

function wireTravelers(trip: Trip) {
  if (trip.travelers === undefined || trip.travelers.length === 0) {
    return null;
  }
  return trip.travelers.map((traveler) => ({ id: traveler.id, name: traveler.name }));
}

function wirePings(trip: Trip) {
  if (trip.pings === undefined || trip.pings.length === 0) {
    return null;
  }
  return structuredClone(trip.pings);
}

function wireDay(day: Day) {
  return {
    id: day.id,
    title: day.title,
    date: optional(day.date),
    note: optional(day.note),
    kind: optional(day.kind),
    flex: optional(day.flex),
  };
}

function wireEntry(entry: Entry) {
  const entryWithFx = entry as EntryWithFx;
  return {
    id: entry.id,
    kind: entry.kind,
    title: entry.title,
    note: optional(entry.note),
    dayId: optional(entry.dayId),
    parentId: optional(entry.parentId),
    placeId: optional(entry.placeId),
    toPlaceId: optional(entry.toPlaceId),
    mode: optional(entry.mode),
    date: optional(entry.date),
    time: optional(entry.time),
    zone: optional(entry.zone),
    endDate: optional(entry.endDate),
    endTime: optional(entry.endTime),
    endZone: optional(entry.endZone),
    number: optional(entry.number),
    booked: optional(entry.booked),
    done: optional(entry.done),
    isIdea: optional(entry.isIdea),
    costMinor: optional(entry.costMinor),
    source: optional(entry.source),
    activeOptionId: optional(entry.activeOptionId),
    durationMin: optional(entry.durationMin),
    softTime: optional(entry.softTime),
    bookBy: optional(entry.bookBy),
    cancelBy: optional(entry.cancelBy),
    costCurrency: optional(entryWithFx.costCurrency),
    fxRateFixed: optional(entryWithFx.fxRateFixed),
    actualCostMinor: optional(entry.actualCostMinor),
    paidBy: optional(entry.paidBy),
    splitMode: optional(entry.splitMode),
    splitAmong:
      entry.splitAmong !== undefined && entry.splitAmong.length > 0
        ? entry.splitAmong.map((split) => ({ ...split }))
        : null,
    votes:
      entry.votes !== undefined && Object.keys(entry.votes).length > 0 ? { ...entry.votes } : null,
  };
}

function wirePlace(place: Place) {
  return {
    id: place.id,
    name: place.name,
    address: optional(place.address),
    lat: optional(place.lat),
    lon: optional(place.lon),
    hoursNote: optional(place.hoursNote),
    officialUrl: optional(place.officialUrl),
    verifiedAt: optional(place.verifiedAt),
    closedDays:
      place.closedDays !== undefined && place.closedDays.length > 0 ? [...place.closedDays] : null,
  };
}

// Open the application database. Missing or unreadable storage rejects rather
// than falling back to memory or replacing existing records.
export async function openStore(): Promise<Store> {
  if (typeof indexedDB === "undefined") {
    throw new Error("IndexedDB is not available");
  }

  const db = await openDatabase();
  let channel: BroadcastChannel | null = null;
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(CHANGE_CHANNEL_NAME);
    } catch (error) {
      console.warn("BroadcastChannel unavailable; cross-tab notifications disabled", error);
    }
  }
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch (error) {
        console.error("Store subscriber failed", error);
      }
    }
  };

  if (channel !== null) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (
        typeof data === "object" &&
        data !== null &&
        (data as Record<string, unknown>).type === CHANGE_MESSAGE_TYPE
      ) {
        notify();
      }
    };
  }

  const announce = () => {
    notify();
    if (channel === null) {
      return;
    }
    try {
      channel.postMessage({ type: CHANGE_MESSAGE_TYPE });
    } catch (error) {
      console.error("Store broadcast failed", error);
    }
  };

  db.onversionchange = () => {
    db.close();
  };

  return {
    list(): Promise<Trip[]> {
      return new Promise((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(TRIP_STORE_NAME, "readonly");
        } catch (error) {
          reject(toError(error));
          return;
        }

        const store = transaction.objectStore(TRIP_STORE_NAME);
        const trips: Trip[] = [];
        let failure: Error | null = null;

        transaction.oncomplete = () => {
          if (failure) {
            reject(failure);
            return;
          }
          resolve(trips);
        };
        transaction.onerror = () => {
          reject(failure ?? transaction.error ?? new Error("Failed to list trips"));
        };
        transaction.onabort = () => {
          reject(failure ?? transaction.error ?? new Error("Failed to list trips"));
        };

        const request = store.getAll();
        request.onsuccess = () => {
          for (const record of request.result as unknown[]) {
            try {
              trips.push(validateTrip(record));
            } catch (error) {
              // Skip unreadable records so one corrupt trip cannot brick the app.
              console.warn("Skipping invalid stored trip record", error);
            }
          }
        };
      });
    },

    get(id: string): Promise<Trip> {
      return readTrip(db, id);
    },

    put(trip: Trip, expectedRevision: number | null): Promise<void> {
      return new Promise((resolve, reject) => {
        let canonical: Trip;
        try {
          canonical = validateTrip(trip);
        } catch (error) {
          reject(toError(error));
          return;
        }

        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(TRIP_STORE_NAME, "readwrite");
        } catch (error) {
          reject(toError(error));
          return;
        }

        const store = transaction.objectStore(TRIP_STORE_NAME);
        let failure: Error | null = null;
        let settled = false;

        const fail = (error: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          reject(error);
        };

        transaction.oncomplete = () => {
          if (settled) {
            return;
          }
          if (failure) {
            fail(failure);
            return;
          }
          settled = true;
          announce();
          resolve();
        };
        transaction.onerror = () => {
          fail(failure ?? toError(transaction.error ?? new Error("Failed to save trip")));
        };
        transaction.onabort = () => {
          fail(failure ?? toError(transaction.error ?? new Error("Failed to save trip")));
        };

        let request: IDBRequest<unknown>;
        try {
          request = store.get(canonical.id);
        } catch (error) {
          failure = toError(error);
          transaction.abort();
          return;
        }

        request.onsuccess = () => {
          let current: Trip | undefined;
          if (request.result !== undefined) {
            try {
              current = validateTrip(request.result);
            } catch (error) {
              failure = toError(error);
              transaction.abort();
              return;
            }
          }

          if (expectedRevision === null) {
            if (current !== undefined) {
              failure = new Error(`Trip already exists: ${canonical.id}`);
              transaction.abort();
              return;
            }
          } else if (current === undefined) {
            failure = new Error(`Missing trip: ${canonical.id}`);
            transaction.abort();
            return;
          } else if (current.revision !== expectedRevision) {
            failure = new Error(
              `Stale revision for trip ${canonical.id}: expected ${expectedRevision}, found ${current.revision}`,
            );
            transaction.abort();
            return;
          }

          try {
            store.put(canonical);
          } catch (error) {
            failure = toError(error);
            transaction.abort();
          }
        };
      });
    },

    remove(id: string, expectedRevision: number): Promise<void> {
      return new Promise((resolve, reject) => {
        if (!isValidId(id)) {
          reject(new Error("Invalid trip ID"));
          return;
        }

        let transaction: IDBTransaction;
        try {
          transaction = db.transaction([TRIP_STORE_NAME, UNDO_STORE_NAME], "readwrite");
        } catch (error) {
          reject(toError(error));
          return;
        }

        const store = transaction.objectStore(TRIP_STORE_NAME);
        const undoStore = transaction.objectStore(UNDO_STORE_NAME);
        let failure: Error | null = null;
        let settled = false;

        const fail = (error: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          reject(error);
        };

        transaction.oncomplete = () => {
          if (settled) {
            return;
          }
          if (failure) {
            fail(failure);
            return;
          }
          settled = true;
          announce();
          resolve();
        };
        transaction.onerror = () => {
          fail(failure ?? toError(transaction.error ?? new Error("Failed to delete trip")));
        };
        transaction.onabort = () => {
          fail(failure ?? toError(transaction.error ?? new Error("Failed to delete trip")));
        };

        const request = store.get(id);
        request.onsuccess = () => {
          if (request.result === undefined) {
            failure = new Error(`Missing trip: ${id}`);
            transaction.abort();
            return;
          }

          let current: Trip;
          try {
            current = validateTrip(request.result);
          } catch (error) {
            failure = toError(error);
            transaction.abort();
            return;
          }

          if (current.revision !== expectedRevision) {
            failure = new Error(
              `Stale revision for trip ${id}: expected ${expectedRevision}, found ${current.revision}`,
            );
            transaction.abort();
            return;
          }

          try {
            store.delete(id);
            undoStore.delete(id);
            undoStore.delete(graphStoreKey(id));
          } catch (error) {
            failure = toError(error);
            transaction.abort();
          }
        };
      });
    },

    getHistory(tripId: string): Promise<HistoryRecord | null> {
      return readHistory(db, tripId);
    },

    putHistory(tripId: string, record: HistoryRecord): Promise<void> {
      return writeHistory(db, tripId, record);
    },

    getGraph(tripId: string): Promise<UndoGraph | null> {
      return readGraph(db, tripId);
    },

    putGraph(tripId: string, graph: UndoGraph): Promise<void> {
      return writeGraph(db, tripId, graph);
    },

    deleteGraph(tripId: string): Promise<void> {
      return deleteGraphRecord(db, tripId);
    },

    subscribe(listener: () => void): () => void {
      if (typeof listener !== "function") {
        throw new TypeError("Store listener must be a function");
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function readTrip(db: IDBDatabase, id: string): Promise<Trip> {
  return new Promise((resolve, reject) => {
    if (!isValidId(id)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(TRIP_STORE_NAME, "readonly");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(TRIP_STORE_NAME);
    let trip: Trip | undefined;
    let failure: Error | null = null;

    transaction.oncomplete = () => {
      if (failure) {
        reject(failure);
        return;
      }
      if (trip === undefined) {
        reject(new Error(`Missing trip: ${id}`));
        return;
      }
      resolve(trip);
    };
    transaction.onerror = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read trip")));
    };
    transaction.onabort = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read trip")));
    };

    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result === undefined) {
        failure = new Error(`Missing trip: ${id}`);
        transaction.abort();
        return;
      }
      try {
        trip = validateTrip(request.result);
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    };
  });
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
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Invalid undo history snapshot ${index}: ${message}`);
    }
  });
  return { head: record.head, stack };
}

function readHistory(db: IDBDatabase, tripId: string): Promise<HistoryRecord | null> {
  return new Promise((resolve, reject) => {
    if (!isValidId(tripId)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(UNDO_STORE_NAME, "readonly");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(UNDO_STORE_NAME);
    let history: HistoryRecord | null = null;
    let failure: Error | null = null;

    transaction.oncomplete = () => {
      if (failure) {
        reject(failure);
        return;
      }
      resolve(history);
    };
    transaction.onerror = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read undo history")));
    };
    transaction.onabort = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read undo history")));
    };

    const request = store.get(tripId);
    request.onsuccess = () => {
      if (request.result === undefined) {
        return;
      }
      try {
        history = validateHistoryRecord(request.result);
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    };
  });
}

function writeHistory(db: IDBDatabase, tripId: string, record: HistoryRecord): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!isValidId(tripId)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let validated: HistoryRecord;
    try {
      validated = validateHistoryRecord(record);
    } catch (error) {
      reject(toError(error));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(UNDO_STORE_NAME, "readwrite");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(UNDO_STORE_NAME);
    let failure: Error | null = null;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    transaction.oncomplete = () => {
      if (settled) {
        return;
      }
      if (failure) {
        fail(failure);
        return;
      }
      settled = true;
      resolve();
    };
    transaction.onerror = () => {
      fail(failure ?? toError(transaction.error ?? new Error("Failed to save undo history")));
    };
    transaction.onabort = () => {
      fail(failure ?? toError(transaction.error ?? new Error("Failed to save undo history")));
    };

    try {
      store.put({ tripId, head: validated.head, stack: validated.stack });
    } catch (error) {
      failure = toError(error);
      transaction.abort();
    }
  });
}

// Undo graphs share the existing undo object store under a prefixed key so the
// database version stays unchanged.
function graphStoreKey(tripId: string): string {
  return `${UNDO_GRAPH_KEY_PREFIX}${tripId}`;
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
    typeof record.nodes !== "object" ||
    record.nodes === null
  ) {
    throw new Error("Undo graph shape is invalid");
  }
  return structuredClone(record as unknown as UndoGraph);
}

function readGraph(db: IDBDatabase, tripId: string): Promise<UndoGraph | null> {
  return new Promise((resolve, reject) => {
    if (!isValidId(tripId)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(UNDO_STORE_NAME, "readonly");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(UNDO_STORE_NAME);
    let graph: UndoGraph | null = null;
    let failure: Error | null = null;

    transaction.oncomplete = () => {
      if (failure) {
        reject(failure);
        return;
      }
      resolve(graph);
    };
    transaction.onerror = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read undo graph")));
    };
    transaction.onabort = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to read undo graph")));
    };

    const request = store.get(graphStoreKey(tripId));
    request.onsuccess = () => {
      if (request.result === undefined) {
        return;
      }
      try {
        const value = request.result as Record<string, unknown>;
        graph = validateUndoGraph(value.graph, tripId);
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    };
  });
}

function writeGraph(db: IDBDatabase, tripId: string, graph: UndoGraph): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!isValidId(tripId)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let validated: UndoGraph;
    try {
      validated = validateUndoGraph(graph, tripId);
    } catch (error) {
      reject(toError(error));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(UNDO_STORE_NAME, "readwrite");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(UNDO_STORE_NAME);
    let failure: Error | null = null;

    transaction.oncomplete = () => {
      if (failure) {
        reject(failure);
        return;
      }
      resolve();
    };
    transaction.onerror = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to save undo graph")));
    };
    transaction.onabort = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to save undo graph")));
    };

    try {
      store.put({ tripId: graphStoreKey(tripId), graph: validated });
    } catch (error) {
      failure = toError(error);
      transaction.abort();
    }
  });
}

function deleteGraphRecord(db: IDBDatabase, tripId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!isValidId(tripId)) {
      reject(new Error("Invalid trip ID"));
      return;
    }

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(UNDO_STORE_NAME, "readwrite");
    } catch (error) {
      reject(toError(error));
      return;
    }

    const store = transaction.objectStore(UNDO_STORE_NAME);
    let failure: Error | null = null;

    transaction.oncomplete = () => {
      if (failure) {
        reject(failure);
        return;
      }
      resolve();
    };
    transaction.onerror = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to delete undo graph")));
    };
    transaction.onabort = () => {
      reject(failure ?? toError(transaction.error ?? new Error("Failed to delete undo graph")));
    };

    try {
      store.delete(graphStoreKey(tripId));
    } catch (error) {
      failure = toError(error);
      transaction.abort();
    }
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    } catch (error) {
      reject(toError(error));
      return;
    }

    let settled = false;
    const fail = (error: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(TRIP_STORE_NAME)) {
        db.createObjectStore(TRIP_STORE_NAME, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(UNDO_STORE_NAME)) {
        db.createObjectStore(UNDO_STORE_NAME, { keyPath: "tripId" });
      }
    };
    request.onerror = () => {
      fail(toError(request.error ?? new Error("Failed to open IndexedDB")));
    };
    request.onblocked = () => {
      fail(new Error("IndexedDB open blocked by another tab"));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        db.close();
        return;
      }
      settled = true;
      resolve(db);
    };
  });
}

function isValidId(id: string): boolean {
  return typeof id === "string" && id.length > 0;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}
