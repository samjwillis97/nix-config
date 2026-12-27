// Integration tests for MCP attachment tools, Node FileVaultBackend, stdio-only
// filePath reading, HTTP transport security stripping, and SyncHost E2EE blob relay.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { MCP_DEFAULT_PROTOCOL_VERSION, handleMcpRequest } from "../src/mcpCore.ts";
import {
  decryptBinaryEnvelope,
  deriveAuthToken,
  deriveRoomId,
  generateShareKey,
} from "../src/syncCrypto.ts";
import type { PersistedSyncConfig } from "../src/syncEngine.ts";
import { executeWaybookTool } from "../src/toolRegistry.ts";
import type { Trip, TripAttachment } from "../src/types.ts";
import { MAX_VAULT_FILES_PER_ENTRY, createMemoryVaultBackend } from "../src/vault.ts";
import { FileStore, FileSyncStorage } from "../server/fileStore.ts";
import { FileVaultBackend, createLocalFileReader } from "../server/fileVault.ts";
import { startMcpHttpServer } from "../server/http.ts";
import { createMcpApi } from "../server/mcp.ts";
import { createSyncHost } from "../server/syncHost.ts";

const SAMPLE_PDF_BYTES = new Uint8Array([
  0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0x54, 0x45, 0x53, 0x54, 0x0a,
]);

const SAMPLE_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function base64ToBytes(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

async function makeTempDir(prefix = "waybook-attachments-test-"): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

function parseToolResult<T>(response: {
  result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
}): T {
  assert.ok(response.result, "expected JSON-RPC result");
  assert.notEqual(
    response.result.isError,
    true,
    `expected tool success, got error: ${response.result.content[0]?.text}`,
  );
  return JSON.parse(response.result.content[0].text) as T;
}

async function callMcpTool(
  api: ReturnType<typeof createMcpApi>,
  name: string,
  args: Record<string, unknown>,
  id = 1,
) {
  return (await handleMcpRequest(
    {
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    },
    api,
  )) as {
    result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
  };
}

function writeSyncConfig(storage: FileSyncStorage, config: PersistedSyncConfig): void {
  storage.setItem(`waybook-sync:${config.tripId}`, JSON.stringify(config));
}

async function createTripWithStop(api: ReturnType<typeof createMcpApi>) {
  const created = parseToolResult<{ trip: Trip }>(
    await callMcpTool(api, "waybook_create_trip", {
      title: "Kyoto Vault Trip",
      currency: "JPY",
    }),
  );
  const applied = parseToolResult<{ revision: number }>(
    await callMcpTool(api, "waybook_apply_batch", {
      tripId: created.trip.id,
      revision: created.trip.revision,
      actions: [
        { op: "day.add", day: { id: "day-1", title: "Day 1 · Kyoto" } },
        {
          op: "entry.add",
          entry: { id: "entry-1", kind: "stay", title: "Ryokan", dayId: "day-1" },
        },
      ],
    }),
  );
  return { tripId: created.trip.id, revision: applied.revision, entryId: "entry-1" };
}

test("uploads attachments via contentBase64, data URI, magic bytes, attribution, cap, and rollback", async () => {
  const dataDir = await makeTempDir();
  const api = createMcpApi(dataDir, { ownerName: "Sam" });

  try {
    await handleMcpRequest(
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
          clientInfo: { name: "Antigravity", version: "1.0.0" },
        },
      },
      api,
    );

    const { tripId, entryId, revision: initialRevision } = await createTripWithStop(api);
    let revision = initialRevision;

    // 1. Upload via data URI (mime extracted from prefix) and verify attribution.
    const dataUriRes = parseToolResult<{
      revision: number;
      attachment: TripAttachment;
      storedInVault: boolean;
      syncedToRelay: boolean;
    }>(
      await callMcpTool(api, "waybook_upload_attachment", {
        tripId,
        revision,
        entryId,
        name: "hotel-voucher.pdf",
        contentBase64: `data:application/pdf;base64,${bytesToBase64(SAMPLE_PDF_BYTES)}`,
      }),
    );
    assert.equal(dataUriRes.attachment.mimeType, "application/pdf");
    assert.equal(dataUriRes.attachment.sizeBytes, SAMPLE_PDF_BYTES.byteLength);
    assert.equal(dataUriRes.attachment.addedBy, "Sam's Antigravity");
    assert.equal(dataUriRes.storedInVault, true);
    assert.equal(dataUriRes.syncedToRelay, false);
    revision = dataUriRes.revision;

    // 2. Upload via raw base64 with magic-byte MIME inference (PNG header, no extension).
    const pngRes = parseToolResult<{ revision: number; attachment: TripAttachment }>(
      await callMcpTool(api, "waybook_upload_attachment", {
        tripId,
        revision,
        entryId,
        name: "qr-code.bin",
        contentBase64: bytesToBase64(SAMPLE_PNG_BYTES),
      }),
    );
    assert.equal(pngRes.attachment.mimeType, "image/png");
    assert.equal(pngRes.attachment.addedBy, "Sam's Antigravity");
    revision = pngRes.revision;

    // 3. Reject unsupported MIME type.
    const badMime = await callMcpTool(api, "waybook_upload_attachment", {
      tripId,
      revision,
      entryId,
      name: "notes.txt",
      contentBase64: `data:text/plain;base64,${Buffer.from("hello").toString("base64")}`,
    });
    assert.equal(badMime.result?.isError, true);
    assert.match(badMime.result?.content[0].text ?? "", /Unsupported file type/i);

    // 4. Reject missing name for contentBase64 and invalid mutual exclusivity.
    const missingName = await callMcpTool(api, "waybook_upload_attachment", {
      tripId,
      revision,
      entryId,
      contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
    });
    assert.equal(missingName.result?.isError, true);
    assert.match(missingName.result?.content[0].text ?? "", /name/i);

    const bothSources = await callMcpTool(api, "waybook_upload_attachment", {
      tripId,
      revision,
      entryId,
      name: "both.pdf",
      contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
      filePath: "/tmp/does-not-matter.pdf",
    });
    assert.equal(bothSources.result?.isError, true);
    assert.match(bothSources.result?.content[0].text ?? "", /exactly one/i);

    const neitherSource = await callMcpTool(api, "waybook_upload_attachment", {
      tripId,
      revision,
      entryId,
      name: "none.pdf",
    });
    assert.equal(neitherSource.result?.isError, true);
    assert.match(neitherSource.result?.content[0].text ?? "", /exactly one/i);

    // 5. Fill up to MAX_VAULT_FILES_PER_ENTRY (6), then verify 7th is rejected.
    while (
      parseToolResult<{ count: number }>(
        await callMcpTool(api, "waybook_list_attachments", { tripId, entryId }),
      ).count < MAX_VAULT_FILES_PER_ENTRY
    ) {
      const next = parseToolResult<{ revision: number }>(
        await callMcpTool(api, "waybook_upload_attachment", {
          tripId,
          revision,
          entryId,
          name: `ticket-${revision}.pdf`,
          mimeType: "application/pdf",
          contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
        }),
      );
      revision = next.revision;
    }

    const overflow = await callMcpTool(api, "waybook_upload_attachment", {
      tripId,
      revision,
      entryId,
      name: "ticket-overflow.pdf",
      mimeType: "application/pdf",
      contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
    });
    assert.equal(overflow.result?.isError, true);
    assert.match(overflow.result?.content[0].text ?? "", /6 attachments/i);

    // 6. Verify summary attachmentCount and describe("attachments").
    const summary = parseToolResult<{ attachmentCount: number }>(
      await callMcpTool(api, "waybook_query_summary", { tripId }),
    );
    assert.equal(summary.attachmentCount, MAX_VAULT_FILES_PER_ENTRY);

    const described = parseToolResult<{ topic: string; tools: Record<string, string> }>(
      await callMcpTool(api, "waybook_describe", { topic: "attachments" }),
    );
    assert.equal(described.topic, "attachments");
    assert.ok(described.tools.waybook_upload_attachment);

    // 7. Verify stale revision rejection and concurrent-write rollback cleanup.
    const rollbackVault = createMemoryVaultBackend();
    const deletedFromRelay: string[] = [];
    const rollbackApi = {
      store: new FileStore(dataDir),
      vault: rollbackVault,
      sync: {
        getStatus: () => [],
        joinTrip: async () => {
          throw new Error("unused");
        },
        enableSync: async () => {
          throw new Error("unused");
        },
        disableSync: () => {},
        syncNow: async () => [],
        uploadAttachment: async (_tripId: string, _id: string, _bytes: Uint8Array) => {
          // Simulate a concurrent edit bumping revision before agent.apply runs.
          const current = await rollbackApi.store.get(tripId);
          await rollbackApi.store.put(
            { ...current, revision: current.revision + 1, title: "Concurrent edit" },
            current.revision,
          );
          return true;
        },
        deleteAttachment: async (_tripId: string, id: string) => {
          deletedFromRelay.push(id);
          return true;
        },
      },
    };

    const rollbackTrip = await rollbackApi.store.get(tripId);
    const secondStop = (await executeWaybookTool(rollbackApi, "waybook_apply_batch", {
      tripId,
      revision: rollbackTrip.revision,
      actions: [
        {
          op: "entry.add",
          entry: { id: "entry-2", kind: "visit", title: "Temple", dayId: "day-1" },
        },
      ],
    })) as { revision: number };

    await assert.rejects(
      () =>
        executeWaybookTool(rollbackApi, "waybook_upload_attachment", {
          tripId,
          revision: secondStop.revision,
          entryId: "entry-2",
          name: "race.pdf",
          contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
        }),
      /stale revision/i,
    );
    assert.deepEqual(await rollbackVault.listByTrip(tripId), []);
    assert.equal(deletedFromRelay.length, 1);

    // 8. Verify local vault rollback when sync.uploadAttachment throws.
    const failingSyncApi = {
      store: rollbackApi.store,
      vault: rollbackVault,
      sync: {
        ...rollbackApi.sync,
        uploadAttachment: async () => {
          throw new Error("relay offline");
        },
      },
    };
    const latestTrip = await failingSyncApi.store.get(tripId);
    await assert.rejects(
      () =>
        executeWaybookTool(failingSyncApi, "waybook_upload_attachment", {
          tripId,
          revision: latestTrip.revision,
          entryId: "entry-2",
          name: "offline.pdf",
          contentBase64: bytesToBase64(SAMPLE_PDF_BYTES),
        }),
      /relay offline/,
    );
    assert.deepEqual(await rollbackVault.listByTrip(tripId), []);
  } finally {
    (api.sync as { close?: () => void } | undefined)?.close?.();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("stdio createMcpApi uploads via filePath into 0o600 FileVaultBackend, lists, reads, and deletes", async () => {
  const dataDir = await makeTempDir();
  const tempFilesDir = await makeTempDir("waybook-src-files-");
  const pdfPath = path.join(tempFilesDir, "shinkansen-pass.pdf");
  const emptyPath = path.join(tempFilesDir, "empty.pdf");
  await writeFile(pdfPath, SAMPLE_PDF_BYTES);
  await writeFile(emptyPath, new Uint8Array());

  const api = createMcpApi(dataDir, { ownerName: "Alex", agentName: "Claude Code" });
  try {
    const { tripId, revision, entryId } = await createTripWithStop(api);

    // Upload real PDF from disk via filePath.
    const uploaded = parseToolResult<{
      revision: number;
      attachment: TripAttachment;
      storedInVault: boolean;
    }>(
      await callMcpTool(api, "waybook_upload_attachment", {
        tripId,
        revision,
        entryId,
        filePath: pdfPath,
      }),
    );
    assert.equal(uploaded.storedInVault, true);
    assert.equal(uploaded.attachment.name, "shinkansen-pass.pdf");
    assert.equal(uploaded.attachment.mimeType, "application/pdf");
    assert.equal(uploaded.attachment.addedBy, "Alex's Claude Code");

    // Verify 0o700 directory and 0o600 file permissions on disk.
    const tripVaultDir = path.join(dataDir, "vault", tripId);
    const binPath = path.join(tripVaultDir, `${uploaded.attachment.id}.bin`);
    const metaPath = path.join(tripVaultDir, `${uploaded.attachment.id}.meta.json`);
    assert.equal((await stat(tripVaultDir)).mode & 0o777, 0o700);
    assert.equal((await stat(binPath)).mode & 0o777, 0o600);
    assert.equal((await stat(metaPath)).mode & 0o777, 0o600);
    assert.deepEqual(new Uint8Array(await readFile(binPath)), SAMPLE_PDF_BYTES);

    // List merges manifest + local vault.
    const listed = parseToolResult<{
      count: number;
      attachments: Array<TripAttachment & { hasLocalBlob: boolean; inTripManifest: boolean }>;
    }>(await callMcpTool(api, "waybook_list_attachments", { tripId, entryId }));
    assert.equal(listed.count, 1);
    assert.equal(listed.attachments[0].id, uploaded.attachment.id);
    assert.equal(listed.attachments[0].hasLocalBlob, true);
    assert.equal(listed.attachments[0].inTripManifest, true);

    // Read back with contentBase64.
    const fetched = parseToolResult<{
      attachment: TripAttachment & { hasLocalBlob: boolean; inTripManifest: boolean };
      contentAvailable: boolean;
      contentBase64: string;
    }>(
      await callMcpTool(api, "waybook_get_attachment", {
        tripId,
        attachmentId: uploaded.attachment.id,
        includeContent: true,
      }),
    );
    assert.equal(fetched.contentAvailable, true);
    assert.deepEqual(base64ToBytes(fetched.contentBase64), SAMPLE_PDF_BYTES);

    // Delete removes from manifest and disk.
    const deleted = parseToolResult<{
      revision: number;
      removedFromManifest: boolean;
      deletedFromVault: boolean;
    }>(
      await callMcpTool(api, "waybook_delete_attachment", {
        tripId,
        revision: uploaded.revision,
        attachmentId: uploaded.attachment.id,
      }),
    );
    assert.equal(deleted.removedFromManifest, true);
    assert.equal(deleted.deletedFromVault, true);
    await assert.rejects(() => stat(binPath));
    await assert.rejects(() => stat(metaPath));

    const listedAfter = parseToolResult<{ count: number }>(
      await callMcpTool(api, "waybook_list_attachments", { tripId }),
    );
    assert.equal(listedAfter.count, 0);

    // Path traversal and non-file rejection.
    const vault = new FileVaultBackend(dataDir);
    await assert.rejects(() => vault.listByTrip("../escape"), /Invalid trip ID/);
    await assert.rejects(() => vault.listByTrip("a/b"), /Invalid trip ID/);
    assert.equal(await vault.get("../escape"), null);
    assert.equal(await vault.get("foo/bar"), null);

    const reader = createLocalFileReader();
    await assert.rejects(() => reader(tempFilesDir), /not a regular file/i);
    await assert.rejects(() => reader(emptyPath), /empty/i);
  } finally {
    (api.sync as { close?: () => void } | undefined)?.close?.();
    await rm(dataDir, { recursive: true, force: true });
    await rm(tempFilesDir, { recursive: true, force: true });
  }
});

test("SECURITY: startMcpHttpServer rejects filePath even with a stdio api while allowing contentBase64", async () => {
  const dataDir = await makeTempDir();
  const tempFilesDir = await makeTempDir("waybook-http-sec-");
  const secretPdfPath = path.join(tempFilesDir, "secret.pdf");
  await writeFile(secretPdfPath, SAMPLE_PDF_BYTES);

  // Deliberately pass a stdio api that HAS readLocalFile attached.
  const api = createMcpApi(dataDir, { ownerName: "Sam" });
  assert.equal(typeof api.readLocalFile, "function");

  const handle = await startMcpHttpServer({
    api,
    host: "127.0.0.1",
    port: 0,
  });

  async function postRpc(payload: unknown) {
    const res = await fetch(`${handle.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as {
      result?: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
  }

  try {
    await postRpc({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_DEFAULT_PROTOCOL_VERSION,
        clientInfo: { name: "Gemini", version: "1.0.0" },
      },
    });

    const created = parseToolResult<{ trip: Trip }>(
      await postRpc({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "waybook_create_trip",
          arguments: { title: "HTTP Vault Security", currency: "USD" },
        },
      }),
    );
    const applied = parseToolResult<{ revision: number }>(
      await postRpc({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "waybook_apply_batch",
          arguments: {
            tripId: created.trip.id,
            revision: created.trip.revision,
            actions: [
              { op: "day.add", day: { id: "d1", title: "Day 1" } },
              { op: "entry.add", entry: { id: "e1", kind: "visit", title: "Museum", dayId: "d1" } },
            ],
          },
        },
      }),
    );

    // filePath MUST be rejected over HTTP.
    const rejected = await postRpc({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "waybook_upload_attachment",
        arguments: {
          tripId: created.trip.id,
          revision: applied.revision,
          entryId: "e1",
          filePath: secretPdfPath,
        },
      },
    });
    assert.equal(rejected.result?.isError, true);
    assert.equal(
      rejected.result?.content[0].text,
      "Reading local filePath is only supported in local stdio waybook-mcp. Pass contentBase64 instead.",
    );

    // contentBase64 MUST succeed and preserve clientInfo attribution ("Sam's Gemini").
    const allowed = parseToolResult<{ revision: number; attachment: TripAttachment }>(
      await postRpc({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "waybook_upload_attachment",
          arguments: {
            tripId: created.trip.id,
            revision: applied.revision,
            entryId: "e1",
            name: "museum-ticket.pdf",
            contentBase64: `data:application/pdf;base64,${bytesToBase64(SAMPLE_PDF_BYTES)}`,
          },
        },
      }),
    );
    assert.equal(allowed.attachment.name, "museum-ticket.pdf");
    assert.equal(allowed.attachment.addedBy, "Sam's Gemini");
  } finally {
    await handle.close();
    await rm(dataDir, { recursive: true, force: true });
    await rm(tempFilesDir, { recursive: true, force: true });
  }
});

test("SyncHost encrypts uploadAttachment, decrypts downloadAttachment, and deletes blobs on relay", async () => {
  const dataDir = await makeTempDir();
  const blobs = new Map<string, Uint8Array>();
  const requests: Array<{ method: string; url: string; auth?: string }> = [];

  const shareKey = generateShareKey();
  const expectedRoomId = await deriveRoomId(shareKey);
  const expectedAuthToken = await deriveAuthToken(shareKey);

  const relayServer = http.createServer((req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const urlPath = req.url ?? "/";
    requests.push({ method, url: urlPath, auth: req.headers.authorization });

    const match = /^\/api\/relay\/rooms\/([^/]+)\/attachments\/([^/]+)$/.exec(urlPath);
    if (!match) {
      res.statusCode = 404;
      res.end("Not found");
      return;
    }
    if (req.headers.authorization !== `Bearer ${expectedAuthToken}`) {
      res.statusCode = 401;
      res.end("Unauthorized");
      return;
    }
    const key = `${decodeURIComponent(match[1])}/${decodeURIComponent(match[2])}`;

    if (method === "PUT") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        blobs.set(key, new Uint8Array(Buffer.concat(chunks)));
        res.statusCode = 204;
        res.end();
      });
      return;
    }
    if (method === "GET") {
      const data = blobs.get(key);
      if (!data) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.statusCode = 200;
      res.setHeader("content-type", "application/octet-stream");
      res.end(data);
      return;
    }
    if (method === "DELETE") {
      blobs.delete(key);
      res.statusCode = 204;
      res.end();
      return;
    }
    res.statusCode = 405;
    res.end();
  });

  await new Promise<void>((resolve) => relayServer.listen(0, "127.0.0.1", resolve));
  const address = relayServer.address();
  assert.ok(address && typeof address === "object");
  const relayHttpUrl = `http://127.0.0.1:${address.port}`;
  const relayWsUrl = `ws://127.0.0.1:${address.port}`;

  const store = new FileStore(dataDir);
  const syncHost = createSyncHost(store, { readSyncTimeoutMs: 50 });
  const vault = new FileVaultBackend(dataDir);

  try {
    // Unsynced trip returns false / null without touching the relay.
    assert.equal(
      await syncHost.uploadAttachment!("unsynced-trip", "att-1", SAMPLE_PDF_BYTES),
      false,
    );
    assert.equal(await syncHost.downloadAttachment!("unsynced-trip", "att-1"), null);
    assert.equal(await syncHost.deleteAttachment!("unsynced-trip", "att-1"), false);
    assert.equal(requests.length, 0);

    // Persist a sync config for the trip.
    const storage = new FileSyncStorage(dataDir);
    const tripId = "synced-trip-1";
    writeSyncConfig(storage, {
      tripId,
      relayUrl: relayWsUrl,
      shareKey,
      clientId: "cli-test",
      confirmed: null,
      confirmedSeq: 0,
      compactedSeq: 0,
      pending: [],
      seenOpIds: [],
    });

    const attachmentId = "att-relay-1";
    assert.equal(await syncHost.uploadAttachment!(tripId, attachmentId, SAMPLE_PDF_BYTES), true);

    const storedKey = `${expectedRoomId}/${attachmentId}`;
    const ciphertext = blobs.get(storedKey);
    assert.ok(ciphertext, "expected encrypted blob stored on relay");
    // Ensure raw plaintext PDF bytes are NOT stored on the relay.
    assert.equal(Buffer.from(ciphertext).includes(Buffer.from("%PDF")), false);
    assert.deepEqual(
      await decryptBinaryEnvelope(shareKey, ciphertext, expectedRoomId, attachmentId),
      SAMPLE_PDF_BYTES,
    );

    const downloaded = await syncHost.downloadAttachment!(tripId, attachmentId);
    assert.ok(downloaded);
    assert.deepEqual(downloaded, SAMPLE_PDF_BYTES);

    // Verify waybook_get_attachment falls back to relay download and caches locally.
    const api = { store, vault, sync: syncHost, ownerName: "Sam", defaultAgentName: "Antigravity" };
    const createdTrip = (await executeWaybookTool(api, "waybook_create_trip", {
      title: "Synced Relay Trip",
      currency: "EUR",
    })) as { trip: Trip };
    const relayTripId = createdTrip.trip.id;
    await executeWaybookTool(api, "waybook_apply_batch", {
      tripId: relayTripId,
      revision: createdTrip.trip.revision,
      actions: [
        { op: "day.add", day: { id: "d1", title: "Day 1" } },
        { op: "entry.add", entry: { id: "e1", kind: "visit", title: "Louvre", dayId: "d1" } },
        {
          op: "attachment.add",
          attachment: {
            id: attachmentId,
            entryId: "e1",
            name: "louvre.pdf",
            mimeType: "application/pdf",
            sizeBytes: SAMPLE_PDF_BYTES.byteLength,
            addedAt: "2026-12-01T12:00:00Z",
            addedBy: "Sam's Antigravity",
          },
        },
      ],
    });
    writeSyncConfig(storage, {
      tripId: relayTripId,
      relayUrl: relayWsUrl,
      shareKey,
      clientId: "cli-test-2",
      confirmed: null,
      confirmedSeq: 0,
      compactedSeq: 0,
      pending: [],
      seenOpIds: [],
    });
    assert.equal(await vault.get(attachmentId), null);
    const fetched = (await executeWaybookTool(api, "waybook_get_attachment", {
      tripId: relayTripId,
      attachmentId,
      includeContent: true,
    })) as {
      attachment: { hasLocalBlob: boolean };
      contentAvailable: boolean;
      contentBase64: string;
    };
    assert.equal(fetched.contentAvailable, true);
    assert.equal(fetched.attachment.hasLocalBlob, true);
    assert.deepEqual(base64ToBytes(fetched.contentBase64), SAMPLE_PDF_BYTES);
    assert.ok(await vault.get(attachmentId), "expected downloaded blob cached in local vault");

    // Delete removes encrypted blob from relay.
    assert.equal(await syncHost.deleteAttachment!(tripId, attachmentId), true);
    assert.equal(blobs.has(storedKey), false);
    assert.equal(await syncHost.downloadAttachment!(tripId, attachmentId), null);

    // Sanity check requests hit expected relay origin and methods.
    assert.ok(relayHttpUrl.startsWith("http://127.0.0.1:"));
    assert.ok(
      requests.some(
        (r) =>
          r.method === "PUT" &&
          r.url === `/api/relay/rooms/${expectedRoomId}/attachments/${attachmentId}`,
      ),
    );
    assert.ok(
      requests.some(
        (r) =>
          r.method === "GET" &&
          r.url === `/api/relay/rooms/${expectedRoomId}/attachments/${attachmentId}`,
      ),
    );
    assert.ok(
      requests.some(
        (r) =>
          r.method === "DELETE" &&
          r.url === `/api/relay/rooms/${expectedRoomId}/attachments/${attachmentId}`,
      ),
    );
  } finally {
    syncHost.close();
    await new Promise<void>((resolve) => relayServer.close(() => resolve()));
    await rm(dataDir, { recursive: true, force: true });
  }
});
