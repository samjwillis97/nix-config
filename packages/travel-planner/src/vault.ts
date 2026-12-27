// Local-first offline ticket, PDF, and image attachment vault stored in its own
// IndexedDB database so large binary blobs never bloat E2EE trip sync payloads,
// with optional E2EE blind-relay blob sync helpers.

import {
  decryptBinaryEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptBinaryEnvelope,
} from "./syncCrypto.ts";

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
  addedBy?: string;
}

export interface VaultAttachmentRecord extends VaultAttachmentMeta {
  blob: Blob;
}

export interface VaultFileInput {
  id?: string;
  addedAt?: string;
  addedBy?: string;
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
    ...(record.addedBy === undefined ? {} : { addedBy: record.addedBy }),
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
  const existingMatch = file.id ? existing.find((item) => item.id === file.id) : undefined;
  if (existingMatch === undefined && existing.length >= MAX_VAULT_FILES_PER_ENTRY) {
    throw new Error(
      `This stop already has ${MAX_VAULT_FILES_PER_ENTRY} attachments. Remove one before adding another.`,
    );
  }

  const record: VaultAttachmentRecord = {
    id: file.id && file.id.trim() !== "" ? file.id.trim() : createAttachmentId(),
    tripId,
    entryId,
    name: sanitizeFileName(file.name),
    mimeType,
    sizeBytes: actualSize,
    addedAt:
      file.addedAt && file.addedAt.trim() !== "" ? file.addedAt.trim() : new Date().toISOString(),
    ...(file.addedBy && file.addedBy.trim() !== "" ? { addedBy: file.addedBy.trim() } : {}),
    blob: file.blob,
  };
  await target.put(record);
  return toMeta(record);
}

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
};

// Infers an allowed vault MIME type from magic bytes first, falling back to filename extension.
export function inferVaultMimeType(fileName: string, bytes?: Uint8Array): string | undefined {
  if (bytes && bytes.byteLength >= 4) {
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) {
      return "application/pdf";
    }
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return "image/png";
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return "image/jpeg";
    }
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    ) {
      return "image/webp";
    }
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
      return "image/gif";
    }
    if (
      bytes.byteLength >= 12 &&
      bytes[4] === 0x66 &&
      bytes[5] === 0x74 &&
      bytes[6] === 0x79 &&
      bytes[7] === 0x70
    ) {
      const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
      if (brand === "heic" || brand === "heix" || brand === "hevc" || brand === "hevx") {
        return "image/heic";
      }
      if (brand === "mif1" || brand === "msf1" || brand === "heif") {
        return "image/heif";
      }
    }
  }
  const cleanName = fileName.trim().toLowerCase();
  const dot = cleanName.lastIndexOf(".");
  if (dot <= 0 || dot === cleanName.length - 1) {
    return undefined;
  }
  return EXTENSION_MIME_MAP[cleanName.slice(dot + 1)];
}

// Converts a relay WebSocket or HTTP URL into a normalized HTTP(S) origin.
export function relayHttpOriginFromUrl(relayUrl: string): string {
  return relayUrl
    .trim()
    .replace(/^wss:\/\//i, "https://")
    .replace(/^ws:\/\//i, "http://")
    .replace(/\/+$/, "");
}

function attachmentRelayUrl(relayUrl: string, roomId: string, attachmentId: string): string {
  const base = relayHttpOriginFromUrl(relayUrl);
  return `${base}/api/relay/rooms/${encodeURIComponent(roomId)}/attachments/${encodeURIComponent(attachmentId)}`;
}

// Encrypts raw attachment bytes with the room shareKey and uploads them to the blind relay.
export async function uploadEncryptedAttachment(params: {
  relayUrl: string;
  shareKey: string;
  attachmentId: string;
  bytes: Uint8Array;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const roomId = await deriveRoomId(params.shareKey);
  const authToken = await deriveAuthToken(params.shareKey);
  const encrypted = await encryptBinaryEnvelope(
    params.shareKey,
    params.bytes,
    roomId,
    params.attachmentId,
  );
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(attachmentRelayUrl(params.relayUrl, roomId, params.attachmentId), {
    method: "PUT",
    headers: {
      authorization: `Bearer ${authToken}`,
      "content-type": "application/octet-stream",
    },
    body: encrypted,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Failed to upload encrypted attachment (${response.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
    );
  }
}

// Downloads an encrypted attachment from the blind relay and decrypts it locally.
export async function downloadEncryptedAttachment(params: {
  relayUrl: string;
  shareKey: string;
  attachmentId: string;
  fetchImpl?: typeof fetch;
}): Promise<Uint8Array<ArrayBuffer> | null> {
  const roomId = await deriveRoomId(params.shareKey);
  const authToken = await deriveAuthToken(params.shareKey);
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(attachmentRelayUrl(params.relayUrl, roomId, params.attachmentId), {
    method: "GET",
    headers: {
      authorization: `Bearer ${authToken}`,
    },
  });
  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Failed to download encrypted attachment (${response.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
    );
  }
  const encrypted = new Uint8Array(await response.arrayBuffer());
  return decryptBinaryEnvelope(params.shareKey, encrypted, roomId, params.attachmentId);
}

// Deletes an encrypted attachment blob from the blind relay (best-effort when 404).
export async function deleteEncryptedAttachment(params: {
  relayUrl: string;
  shareKey: string;
  attachmentId: string;
  fetchImpl?: typeof fetch;
}): Promise<void> {
  const roomId = await deriveRoomId(params.shareKey);
  const authToken = await deriveAuthToken(params.shareKey);
  const doFetch = params.fetchImpl ?? globalThis.fetch;
  const response = await doFetch(attachmentRelayUrl(params.relayUrl, roomId, params.attachmentId), {
    method: "DELETE",
    headers: {
      authorization: `Bearer ${authToken}`,
    },
  });
  if (!response.ok && response.status !== 404) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Failed to delete encrypted attachment (${response.status})${detail ? `: ${detail.slice(0, 160)}` : ""}`,
    );
  }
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
