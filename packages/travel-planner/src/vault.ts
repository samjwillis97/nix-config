// Local-first offline ticket, PDF, and image attachment vault stored in its own
// IndexedDB database so large binary blobs never bloat E2EE trip sync payloads.

const VAULT_DB_NAME = "waybook-vault-v1";
const VAULT_DB_VERSION = 1;
const VAULT_STORE_NAME = "attachments";
const INDEX_BY_TRIP = "byTrip";
const INDEX_BY_ENTRY = "byEntry";

export const MAX_VAULT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_VAULT_FILES_PER_ENTRY = 6;

export const ALLOWED_VAULT_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/heic",
  "image/heif",
] as const;

const ALLOWED_MIME_SET: ReadonlySet<string> = new Set(ALLOWED_VAULT_MIME_TYPES);
const PREVIEWABLE_IMAGE_MIMES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export interface VaultAttachmentMeta {
  id: string;
  tripId: string;
  entryId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  addedAt: string;
}

export interface VaultAttachmentRecord extends VaultAttachmentMeta {
  blob: Blob;
}

export interface VaultFileInput {
  name: string;
  type: string;
  size: number;
  blob: Blob;
}

export interface VaultBackend {
  put(record: VaultAttachmentRecord): Promise<void>;
  get(id: string): Promise<VaultAttachmentRecord | null>;
  listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]>;
  listByTrip(tripId: string): Promise<VaultAttachmentMeta[]>;
  delete(id: string): Promise<void>;
  deleteByTrip(tripId: string): Promise<void>;
}

function toMeta(record: VaultAttachmentRecord): VaultAttachmentMeta {
  return {
    id: record.id,
    tripId: record.tripId,
    entryId: record.entryId,
    name: record.name,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    addedAt: record.addedAt,
  };
}

function sortByAddedAt(items: VaultAttachmentMeta[]): VaultAttachmentMeta[] {
  return items.slice().sort((a, b) => {
    const cmp = a.addedAt.localeCompare(b.addedAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";", 1)[0].trim().toLowerCase();
}

function sanitizeFileName(name: string): string {
  const base = name.replaceAll("\\", "/").split("/").pop() ?? "";
  let cleaned = "";
  for (let i = 0; i < base.length; i += 1) {
    const code = base.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += base[i];
    }
  }
  const trimmed = cleaned.trim();
  if (!trimmed) {
    return "attachment";
  }
  return trimmed.length > 200 ? trimmed.slice(0, 200) : trimmed;
}

function createAttachmentId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `att-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

function openVaultDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("Offline attachment storage is unavailable in this browser."));
      return;
    }

    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(VAULT_DB_NAME, VAULT_DB_VERSION);
    } catch (error) {
      reject(toError(error));
      return;
    }

    let settled = false;
    const fail = (error: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      reject(error);
    };

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
        const store = db.createObjectStore(VAULT_STORE_NAME, { keyPath: "id" });
        store.createIndex(INDEX_BY_TRIP, "tripId", { unique: false });
        store.createIndex(INDEX_BY_ENTRY, ["tripId", "entryId"], { unique: false });
      }
    };
    request.onerror = () => {
      fail(toError(request.error ?? new Error("Failed to open offline attachment vault.")));
    };
    request.onblocked = () => {
      fail(new Error("Offline attachment vault is blocked by another tab."));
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

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

// Default IndexedDB backend with graceful degradation when indexedDB is unavailable.
export class IndexedDbVaultBackend implements VaultBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openVaultDatabase().then(
        (db) => {
          db.onversionchange = () => {
            db.close();
            this.dbPromise = null;
          };
          return db;
        },
        (error) => {
          this.dbPromise = null;
          throw error;
        },
      );
    }
    return this.dbPromise;
  }

  async put(record: VaultAttachmentRecord): Promise<void> {
    if (!hasIndexedDb()) {
      throw new Error("Offline attachment storage is unavailable in this browser.");
    }
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(VAULT_STORE_NAME, "readwrite");
      } catch (error) {
        reject(toError(error));
        return;
      }

      let failure: Error | null = null;
      transaction.oncomplete = () => {
        if (failure) {
          reject(failure);
          return;
        }
        resolve();
      };
      transaction.onerror = () => {
        reject(failure ?? toError(transaction.error ?? new Error("Failed to save attachment.")));
      };
      transaction.onabort = () => {
        reject(failure ?? toError(transaction.error ?? new Error("Failed to save attachment.")));
      };

      try {
        transaction.objectStore(VAULT_STORE_NAME).put(record);
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    });
  }

  async get(id: string): Promise<VaultAttachmentRecord | null> {
    if (!hasIndexedDb()) {
      return null;
    }
    const db = await this.getDb();
    return new Promise((resolve, reject) => {
      let request: IDBRequest<VaultAttachmentRecord | undefined>;
      try {
        request = db
          .transaction(VAULT_STORE_NAME, "readonly")
          .objectStore(VAULT_STORE_NAME)
          .get(id);
      } catch (error) {
        reject(toError(error));
        return;
      }
      request.onsuccess = () => {
        resolve(request.result ?? null);
      };
      request.onerror = () => {
        reject(toError(request.error ?? new Error("Failed to read attachment.")));
      };
    });
  }

  async listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]> {
    if (!hasIndexedDb()) {
      return [];
    }
    const db = await this.getDb();
    return new Promise((resolve, reject) => {
      let request: IDBRequest<VaultAttachmentRecord[]>;
      try {
        request = db
          .transaction(VAULT_STORE_NAME, "readonly")
          .objectStore(VAULT_STORE_NAME)
          .index(INDEX_BY_ENTRY)
          .getAll([tripId, entryId]);
      } catch (error) {
        reject(toError(error));
        return;
      }
      request.onsuccess = () => {
        const records = Array.isArray(request.result) ? request.result : [];
        resolve(sortByAddedAt(records.map(toMeta)));
      };
      request.onerror = () => {
        reject(toError(request.error ?? new Error("Failed to list attachments.")));
      };
    });
  }

  async listByTrip(tripId: string): Promise<VaultAttachmentMeta[]> {
    if (!hasIndexedDb()) {
      return [];
    }
    const db = await this.getDb();
    return new Promise((resolve, reject) => {
      let request: IDBRequest<VaultAttachmentRecord[]>;
      try {
        request = db
          .transaction(VAULT_STORE_NAME, "readonly")
          .objectStore(VAULT_STORE_NAME)
          .index(INDEX_BY_TRIP)
          .getAll(tripId);
      } catch (error) {
        reject(toError(error));
        return;
      }
      request.onsuccess = () => {
        const records = Array.isArray(request.result) ? request.result : [];
        resolve(sortByAddedAt(records.map(toMeta)));
      };
      request.onerror = () => {
        reject(toError(request.error ?? new Error("Failed to list trip attachments.")));
      };
    });
  }

  async delete(id: string): Promise<void> {
    if (!hasIndexedDb()) {
      return;
    }
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(VAULT_STORE_NAME, "readwrite");
      } catch (error) {
        reject(toError(error));
        return;
      }

      let failure: Error | null = null;
      transaction.oncomplete = () => {
        if (failure) {
          reject(failure);
          return;
        }
        resolve();
      };
      transaction.onerror = () => {
        reject(failure ?? toError(transaction.error ?? new Error("Failed to delete attachment.")));
      };
      transaction.onabort = () => {
        reject(failure ?? toError(transaction.error ?? new Error("Failed to delete attachment.")));
      };

      try {
        transaction.objectStore(VAULT_STORE_NAME).delete(id);
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    });
  }

  async deleteByTrip(tripId: string): Promise<void> {
    if (!hasIndexedDb()) {
      return;
    }
    const db = await this.getDb();
    await new Promise<void>((resolve, reject) => {
      let transaction: IDBTransaction;
      try {
        transaction = db.transaction(VAULT_STORE_NAME, "readwrite");
      } catch (error) {
        reject(toError(error));
        return;
      }

      let failure: Error | null = null;
      transaction.oncomplete = () => {
        if (failure) {
          reject(failure);
          return;
        }
        resolve();
      };
      transaction.onerror = () => {
        reject(
          failure ?? toError(transaction.error ?? new Error("Failed to clear trip attachments.")),
        );
      };
      transaction.onabort = () => {
        reject(
          failure ?? toError(transaction.error ?? new Error("Failed to clear trip attachments.")),
        );
      };

      try {
        const store = transaction.objectStore(VAULT_STORE_NAME);
        const keysRequest = store.index(INDEX_BY_TRIP).getAllKeys(tripId);
        keysRequest.onsuccess = () => {
          const keys = Array.isArray(keysRequest.result) ? keysRequest.result : [];
          for (const key of keys) {
            store.delete(key);
          }
        };
        keysRequest.onerror = () => {
          failure = toError(keysRequest.error ?? new Error("Failed to clear trip attachments."));
          transaction.abort();
        };
      } catch (error) {
        failure = toError(error);
        transaction.abort();
      }
    });
  }
}

const defaultBackend = new IndexedDbVaultBackend();

// Deterministic in-memory backend for unit tests.
export function createMemoryVaultBackend(): VaultBackend {
  const records = new Map<string, VaultAttachmentRecord>();

  return {
    async put(record: VaultAttachmentRecord): Promise<void> {
      records.set(record.id, { ...record });
    },
    async get(id: string): Promise<VaultAttachmentRecord | null> {
      const hit = records.get(id);
      return hit ? { ...hit } : null;
    },
    async listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]> {
      const matches: VaultAttachmentMeta[] = [];
      for (const record of records.values()) {
        if (record.tripId === tripId && record.entryId === entryId) {
          matches.push(toMeta(record));
        }
      }
      return sortByAddedAt(matches);
    },
    async listByTrip(tripId: string): Promise<VaultAttachmentMeta[]> {
      const matches: VaultAttachmentMeta[] = [];
      for (const record of records.values()) {
        if (record.tripId === tripId) {
          matches.push(toMeta(record));
        }
      }
      return sortByAddedAt(matches);
    },
    async delete(id: string): Promise<void> {
      records.delete(id);
    },
    async deleteByTrip(tripId: string): Promise<void> {
      for (const [id, record] of records) {
        if (record.tripId === tripId) {
          records.delete(id);
        }
      }
    },
  };
}

function resolveBackend(backend?: VaultBackend): VaultBackend {
  return backend ?? defaultBackend;
}

export function formatVaultBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 B";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Returns true for image formats that render reliably in <img> tags across desktop and mobile browsers.
export function isPreviewableImageMime(mimeType: string): boolean {
  return PREVIEWABLE_IMAGE_MIMES.has(normalizeMimeType(mimeType));
}

export async function saveVaultAttachment(
  tripId: string,
  entryId: string,
  file: VaultFileInput,
  backend?: VaultBackend,
): Promise<VaultAttachmentMeta> {
  if (!tripId || !entryId) {
    throw new Error("A trip and stop are required to save an attachment.");
  }

  const mimeType = normalizeMimeType(file.type);
  if (!ALLOWED_MIME_SET.has(mimeType)) {
    throw new Error(
      `Unsupported file type "${file.type || "unknown"}". Use PDF, PNG, JPEG, WebP, GIF, or HEIC.`,
    );
  }

  const reportedSize = Number.isFinite(file.size) ? file.size : 0;
  const actualSize = file.blob.size;
  const sizeBytes = Math.max(reportedSize, actualSize);
  if (sizeBytes <= 0 || actualSize <= 0) {
    throw new Error("File is empty and cannot be saved.");
  }
  if (sizeBytes > MAX_VAULT_FILE_BYTES) {
    throw new Error(
      `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(sizeBytes)}).`,
    );
  }

  const target = resolveBackend(backend);
  const existing = await target.listByEntry(tripId, entryId);
  if (existing.length >= MAX_VAULT_FILES_PER_ENTRY) {
    throw new Error(
      `This stop already has ${MAX_VAULT_FILES_PER_ENTRY} attachments. Remove one before adding another.`,
    );
  }

  const record: VaultAttachmentRecord = {
    id: createAttachmentId(),
    tripId,
    entryId,
    name: sanitizeFileName(file.name),
    mimeType,
    sizeBytes: actualSize,
    addedAt: new Date().toISOString(),
    blob: file.blob,
  };
  await target.put(record);
  return toMeta(record);
}

export async function listEntryAttachments(
  tripId: string,
  entryId: string,
  backend?: VaultBackend,
): Promise<VaultAttachmentMeta[]> {
  if (!tripId || !entryId) {
    return [];
  }
  return resolveBackend(backend).listByEntry(tripId, entryId);
}

// Returns a map of entryId -> attachment count for showing offline ticket badges in one query.
export async function listTripAttachmentCounts(
  tripId: string,
  backend?: VaultBackend,
): Promise<ReadonlyMap<string, number>> {
  const counts = new Map<string, number>();
  if (!tripId) {
    return counts;
  }
  const items = await resolveBackend(backend).listByTrip(tripId);
  for (const item of items) {
    counts.set(item.entryId, (counts.get(item.entryId) ?? 0) + 1);
  }
  return counts;
}

export async function getVaultAttachment(
  id: string,
  backend?: VaultBackend,
): Promise<VaultAttachmentRecord | null> {
  if (!id) {
    return null;
  }
  return resolveBackend(backend).get(id);
}

export async function deleteVaultAttachment(id: string, backend?: VaultBackend): Promise<void> {
  if (!id) {
    return;
  }
  await resolveBackend(backend).delete(id);
}

export async function deleteTripVaultAttachments(
  tripId: string,
  backend?: VaultBackend,
): Promise<void> {
  if (!tripId) {
    return;
  }
  await resolveBackend(backend).deleteByTrip(tripId);
}
