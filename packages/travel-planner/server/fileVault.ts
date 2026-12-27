// Node filesystem-backed implementation of the Waybook VaultBackend contract,
// plus a local regular-file reader for stdio-only waybook_upload_attachment.
// Stores blobs and metadata under <dataDir>/vault/<safeTripId>/ with private
// permissions (0o700 dirs, 0o600 files) and atomic temp-file renames.

import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  MAX_VAULT_FILE_BYTES,
  formatVaultBytes,
  type VaultAttachmentMeta,
  type VaultAttachmentRecord,
  type VaultBackend,
} from "../src/vault.ts";

const VAULT_DIRECTORY = "vault";
const META_SUFFIX = ".meta.json";
const BLOB_SUFFIX = ".bin";
const TEMP_FILE_PREFIX = ".";
const TEMP_FILE_SUFFIX = ".tmp";
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const MAX_ID_LENGTH = 200;
const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const JSON_INDENT = 2;

interface ErrorWithCode {
  code?: string;
}

function isNotFoundError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as ErrorWithCode).code === "ENOENT";
}

function isSafeVaultId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= MAX_ID_LENGTH &&
    SAFE_ID_PATTERN.test(id)
  );
}

function assertSafeVaultId(id: unknown, label: string): string {
  if (!isSafeVaultId(id)) {
    throw new Error(`Invalid ${label}`);
  }
  return id;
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

function parseMeta(raw: unknown): VaultAttachmentMeta | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (
    !isSafeVaultId(obj.id) ||
    !isSafeVaultId(obj.tripId) ||
    typeof obj.entryId !== "string" ||
    obj.entryId.length === 0 ||
    typeof obj.name !== "string" ||
    obj.name.length === 0 ||
    typeof obj.mimeType !== "string" ||
    obj.mimeType.length === 0 ||
    typeof obj.sizeBytes !== "number" ||
    !Number.isFinite(obj.sizeBytes) ||
    obj.sizeBytes <= 0 ||
    typeof obj.addedAt !== "string" ||
    obj.addedAt.length === 0
  ) {
    return null;
  }
  return {
    id: obj.id,
    tripId: obj.tripId,
    entryId: obj.entryId,
    name: obj.name,
    mimeType: obj.mimeType,
    sizeBytes: obj.sizeBytes,
    addedAt: obj.addedAt,
    ...(typeof obj.addedBy === "string" && obj.addedBy.length > 0 ? { addedBy: obj.addedBy } : {}),
  };
}

function sortByAddedAt(items: VaultAttachmentMeta[]): VaultAttachmentMeta[] {
  return items.slice().sort((a, b) => {
    const cmp = a.addedAt.localeCompare(b.addedAt);
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

function toArrayBufferBytes(view: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
  copy.set(view);
  return copy;
}

async function ensurePrivateDir(dirPath: string): Promise<void> {
  await mkdir(dirPath, { recursive: true, mode: PRIVATE_DIR_MODE });
  await chmod(dirPath, PRIVATE_DIR_MODE);
}

async function writeFileAtomic(filePath: string, data: Uint8Array | string): Promise<void> {
  const dir = path.dirname(filePath);
  const tempPath = path.join(
    dir,
    `${TEMP_FILE_PREFIX}${path.basename(filePath)}.${process.pid}.${randomUUID()}${TEMP_FILE_SUFFIX}`,
  );
  try {
    if (typeof data === "string") {
      await writeFile(tempPath, data, { encoding: "utf8", mode: PRIVATE_FILE_MODE });
    } else {
      await writeFile(tempPath, data, { mode: PRIVATE_FILE_MODE });
    }
    await chmod(tempPath, PRIVATE_FILE_MODE);
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class FileVaultBackend implements VaultBackend {
  readonly vaultDir: string;

  constructor(dataDir: string) {
    this.vaultDir = path.join(path.resolve(dataDir), VAULT_DIRECTORY);
  }

  private assertInsideVault(targetPath: string): string {
    const resolvedVault = path.resolve(this.vaultDir);
    const resolvedTarget = path.resolve(targetPath);
    if (
      resolvedTarget !== resolvedVault &&
      !resolvedTarget.startsWith(`${resolvedVault}${path.sep}`)
    ) {
      throw new Error("Vault path escapes vault directory");
    }
    return resolvedTarget;
  }

  private tripDir(tripId: string): string {
    const safeTripId = assertSafeVaultId(tripId, "trip ID");
    return this.assertInsideVault(path.join(this.vaultDir, safeTripId));
  }

  private metaPath(tripId: string, id: string): string {
    const safeId = assertSafeVaultId(id, "attachment ID");
    return this.assertInsideVault(path.join(this.tripDir(tripId), `${safeId}${META_SUFFIX}`));
  }

  private blobPath(tripId: string, id: string): string {
    const safeId = assertSafeVaultId(id, "attachment ID");
    return this.assertInsideVault(path.join(this.tripDir(tripId), `${safeId}${BLOB_SUFFIX}`));
  }

  private async listTripDirs(): Promise<string[]> {
    let entries;
    try {
      entries = await readdir(this.vaultDir, { withFileTypes: true });
    } catch (error) {
      if (isNotFoundError(error)) {
        return [];
      }
      throw error;
    }
    const tripIds: string[] = [];
    for (const entry of entries) {
      if (entry.isDirectory() && isSafeVaultId(entry.name)) {
        tripIds.push(entry.name);
      }
    }
    tripIds.sort();
    return tripIds;
  }

  async put(record: VaultAttachmentRecord): Promise<void> {
    const tripId = assertSafeVaultId(record.tripId, "trip ID");
    const id = assertSafeVaultId(record.id, "attachment ID");
    const dir = this.tripDir(tripId);
    await ensurePrivateDir(this.vaultDir);
    await ensurePrivateDir(dir);

    const bytes = new Uint8Array(await record.blob.arrayBuffer());
    const meta = toMeta({
      ...record,
      id,
      tripId,
      sizeBytes: bytes.byteLength,
    });
    const metaTarget = this.metaPath(tripId, id);
    const blobTarget = this.blobPath(tripId, id);

    await writeFileAtomic(blobTarget, bytes);
    try {
      await writeFileAtomic(metaTarget, `${JSON.stringify(meta, null, JSON_INDENT)}\n`);
    } catch (error) {
      await rm(blobTarget, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async get(id: string): Promise<VaultAttachmentRecord | null> {
    if (!isSafeVaultId(id)) {
      return null;
    }
    const tripIds = await this.listTripDirs();
    for (const tripId of tripIds) {
      let metaText: string;
      try {
        metaText = await readFile(this.metaPath(tripId, id), "utf8");
      } catch (error) {
        if (isNotFoundError(error)) {
          continue;
        }
        throw error;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(metaText);
      } catch {
        continue;
      }
      const meta = parseMeta(parsed);
      if (meta === null || meta.id !== id || meta.tripId !== tripId) {
        continue;
      }
      let rawBytes: Buffer;
      try {
        rawBytes = await readFile(this.blobPath(tripId, id));
      } catch (error) {
        if (isNotFoundError(error)) {
          return null;
        }
        throw error;
      }
      const bytes = toArrayBufferBytes(rawBytes);
      return {
        ...meta,
        sizeBytes: bytes.byteLength,
        blob: new Blob([bytes], { type: meta.mimeType }),
      };
    }
    return null;
  }

  async listByTrip(tripId: string): Promise<VaultAttachmentMeta[]> {
    const safeTripId = assertSafeVaultId(tripId, "trip ID");
    const dir = this.tripDir(safeTripId);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isNotFoundError(error)) {
        return [];
      }
      throw error;
    }
    const items: VaultAttachmentMeta[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(META_SUFFIX)) {
        continue;
      }
      const id = entry.name.slice(0, -META_SUFFIX.length);
      if (!isSafeVaultId(id)) {
        continue;
      }
      try {
        const text = await readFile(this.metaPath(safeTripId, id), "utf8");
        const meta = parseMeta(JSON.parse(text));
        if (meta !== null && meta.id === id && meta.tripId === safeTripId) {
          items.push(meta);
        }
      } catch {
        // Ignore unreadable or corrupt metadata entries so listing stays resilient.
      }
    }
    return sortByAddedAt(items);
  }

  async listByEntry(tripId: string, entryId: string): Promise<VaultAttachmentMeta[]> {
    if (!entryId) {
      return [];
    }
    const all = await this.listByTrip(tripId);
    return all.filter((item) => item.entryId === entryId);
  }

  async delete(id: string): Promise<void> {
    if (!isSafeVaultId(id)) {
      return;
    }
    const tripIds = await this.listTripDirs();
    for (const tripId of tripIds) {
      await rm(this.metaPath(tripId, id), { force: true });
      await rm(this.blobPath(tripId, id), { force: true });
    }
  }

  async deleteByTrip(tripId: string): Promise<void> {
    if (!isSafeVaultId(tripId)) {
      return;
    }
    await rm(this.tripDir(tripId), { recursive: true, force: true });
  }
}

// Local regular-file reader for stdio-only MCP uploads. Never attach this to
// HTTP or remote Worker transports.
export function createLocalFileReader(): (
  filePath: string,
) => Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> }> {
  return async (filePath: string) => {
    if (typeof filePath !== "string" || filePath.trim().length === 0) {
      throw new Error('Argument "filePath" must be a non-empty string');
    }
    if (filePath.includes("\0")) {
      throw new Error('Argument "filePath" contains an invalid NUL byte');
    }
    const resolved = path.resolve(filePath);
    const info = await stat(resolved);
    if (!info.isFile()) {
      throw new Error(`Path "${filePath}" is not a regular file`);
    }
    if (info.size <= 0) {
      throw new Error(`File "${filePath}" is empty and cannot be uploaded`);
    }
    if (info.size > MAX_VAULT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(info.size)})`,
      );
    }
    const raw = await readFile(resolved);
    if (raw.byteLength <= 0) {
      throw new Error(`File "${filePath}" is empty and cannot be uploaded`);
    }
    if (raw.byteLength > MAX_VAULT_FILE_BYTES) {
      throw new Error(
        `File exceeds the ${formatVaultBytes(MAX_VAULT_FILE_BYTES)} limit (${formatVaultBytes(raw.byteLength)})`,
      );
    }
    return {
      name: path.basename(resolved),
      bytes: toArrayBufferBytes(raw),
    };
  };
}
