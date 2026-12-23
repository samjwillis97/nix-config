// Tests for the blind sync WebSocket client and storage-safety branch selection. The
// sync tests use an in-memory WebSocketLike to exercise encrypted outbox queueing,
// auto-flush on sync, ack clearing, sequence dedupe, local decryption, and peer counts.

import test from "node:test";
import assert from "node:assert/strict";

import { createBlindSyncClient } from "../src/syncClient.ts";
import type {
  OutboxItem,
  SyncStatus,
  WebSocketLike,
} from "../src/syncClient.ts";
import {
  decryptEnvelope,
  deriveRoomId,
  encryptEnvelope,
  generateShareKey,
} from "../src/syncCrypto.ts";
import {
  SYNC_PROTOCOL_VERSION,
  parseClientFrame,
  type ClientFrame,
  type ServerFrame,
} from "../src/syncProtocol.ts";
import {
  describeStorageSafety,
  isIosDevice,
  isSafariBrowser,
} from "../src/storageStatus.ts";

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
const WAIT_TIMEOUT_MS = 2_000;
const WAIT_POLL_MS = 5;
const CLIENT_ID = "test-client";
const PEER_CLIENT_ID = "peer-client";
const SHARE_KEY = generateShareKey();
const IPHONE_SAFARI_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const DESKTOP_CHROME_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

// In-memory duplex socket that records outbound frames and lets tests deliver relay frames.
class FakeSocket implements WebSocketLike {
  readonly url: string;
  readyState = SOCKET_CONNECTING;
  readonly sent: string[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.readyState !== SOCKET_OPEN) {
      throw new Error("Socket is not open");
    }

    this.sent.push(data);
  }

  close(): void {
    this.readyState = SOCKET_CLOSED;
    this.closed = true;
  }

  // Transitions to open and invokes the client's open handler.
  open(): void {
    this.readyState = SOCKET_OPEN;
    this.onopen?.({});
  }

  // Delivers one JSON-encoded server frame to the client.
  receive(frame: ServerFrame): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  // Parses all recorded client frames through the shared protocol validator.
  sentFrames(): ClientFrame[] {
    const frames: ClientFrame[] = [];
    for (const raw of this.sent) {
      const frame = parseClientFrame(raw);
      assert.notEqual(frame, null, `invalid client frame: ${raw}`);
      frames.push(frame as ClientFrame);
    }

    return frames;
  }
}

// Polls until a condition becomes true, failing the test instead of hanging.
async function waitFor(condition: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`);
    }

    await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
  }
}

// Lets queued async frame handlers run for a short turn before asserting no callbacks fired.
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, WAIT_POLL_MS));
}

// Exercises the full offline-queue -> connect -> flush -> ack -> receive flow over a fake socket.
test("blind sync client encrypts, flushes, dedupes, and decrypts", async () => {
  const derivedRoomId = await deriveRoomId(SHARE_KEY);
  const sockets: FakeSocket[] = [];
  const plaintexts: Array<{
    text: string;
    seq: number;
    clientId: string;
    createdAt: number;
  }> = [];
  const statuses: SyncStatus[] = [];
  const outboxChanges: OutboxItem[][] = [];

  const client = createBlindSyncClient({
    relayUrl: "wss://waybook.williscloud.org",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: (plaintext, meta) => {
      plaintexts.push({
        text: plaintext,
        seq: meta.seq,
        clientId: meta.clientId,
        createdAt: meta.createdAt,
      });
    },
    onStatus: (status) => {
      statuses.push(status);
    },
    onOutboxChange: (items) => {
      outboxChanges.push(items);
    },
  });

  try {
    // Offline edit is encrypted before it enters the outbox and never stored as plaintext.
    const localId = await client.push("offline edit");
    const queued = client.getOutbox();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].localId, localId);
    assert.notEqual(queued[0].ciphertext, "offline edit");
    assert.equal(
      await decryptEnvelope(SHARE_KEY, queued[0].ciphertext, derivedRoomId),
      "offline edit",
    );
    assert.equal(client.getStatus().pendingCount, 1);
    assert.equal(client.getStatus().state, "local");
    assert.deepEqual(outboxChanges.at(-1), queued);

    // Socket URL uses only the derived room id, never the share key.
    await client.connect();
    assert.equal(sockets.length, 1);
    const socket = sockets[0];
    assert.equal(new URL(socket.url).pathname, `/ws/${derivedRoomId}`);
    assert.equal(socket.url.includes(SHARE_KEY), false);
    assert.equal(socket.url.includes(encodeURIComponent(SHARE_KEY)), false);
    assert.equal(client.getStatus().state, "connecting");

    // Opening the socket sends hello with the local cursor.
    socket.open();
    assert.equal(socket.sentFrames().length, 1);
    assert.deepEqual(socket.sentFrames()[0], {
      type: "hello",
      protocol: SYNC_PROTOCOL_VERSION,
      clientId: CLIENT_ID,
      lastSeq: 0,
    });

    // Relay sync reply marks synced, updates peer count, and auto-flushes the outbox.
    socket.receive({
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: 0,
      items: [],
      peerCount: 2,
    });
    await waitFor(() => socket.sentFrames().length === 2, "outbox flush push");
    const pushed = socket.sentFrames()[1];
    assert.equal(pushed.type, "push");
    if (pushed.type === "push") {
      assert.equal(pushed.localId, localId);
      assert.equal(pushed.ciphertext, queued[0].ciphertext);
      assert.equal(pushed.clientId, CLIENT_ID);
    }

    assert.equal(client.getStatus().state, "synced");
    assert.equal(client.getStatus().peerCount, 2);
    assert.ok(statuses.some((status) => status.state === "synced"));

    // Ack clears the outbox entry and advances the sync cursor and timestamp.
    const ackTime = Date.now();
    socket.receive({ type: "ack", localId, seq: 1, createdAt: ackTime });
    await waitFor(() => client.getOutbox().length === 0, "ack outbox clear");
    assert.deepEqual(client.getOutbox(), []);
    assert.equal(client.getStatus().pendingCount, 0);
    assert.equal(client.getStatus().lastSeq, 1);
    assert.notEqual(client.getStatus().lastSyncedAt, "");
    assert.deepEqual(outboxChanges.at(-1), []);

    // Incoming events with seq <= lastSeq are ignored even if decryptable.
    const duplicateCiphertext = await encryptEnvelope(
      SHARE_KEY,
      "duplicate edit",
      derivedRoomId,
    );
    socket.receive({
      type: "event",
      item: {
        seq: 1,
        clientId: PEER_CLIENT_ID,
        ciphertext: duplicateCiphertext,
        createdAt: 10,
      },
    });
    await settle();
    assert.equal(plaintexts.length, 0);

    // A new event is decrypted locally and delivered with its metadata.
    const remoteCiphertext = await encryptEnvelope(
      SHARE_KEY,
      "remote edit",
      derivedRoomId,
    );
    socket.receive({
      type: "event",
      item: {
        seq: 2,
        clientId: PEER_CLIENT_ID,
        ciphertext: remoteCiphertext,
        createdAt: 20,
      },
    });
    await waitFor(() => plaintexts.length === 1, "decrypted incoming event");
    assert.deepEqual(plaintexts[0], {
      text: "remote edit",
      seq: 2,
      clientId: PEER_CLIENT_ID,
      createdAt: 20,
    });
    assert.equal(client.getStatus().lastSeq, 2);

    // Replayed seq 2 is dropped after the cursor advanced.
    socket.receive({
      type: "event",
      item: {
        seq: 2,
        clientId: PEER_CLIENT_ID,
        ciphertext: remoteCiphertext,
        createdAt: 21,
      },
    });
    await settle();
    assert.equal(plaintexts.length, 1);

    // Relay presence updates the displayed peer count.
    socket.receive({ type: "peers", count: 3 });
    await waitFor(
      () => client.getStatus().peerCount === 3,
      "peer count update",
    );

    // Compaction encrypts and sends a snapshot frame while connected.
    const compacted = await client.compact(2, "snapshot body");
    assert.equal(compacted, true);
    const compactFrame = socket.sentFrames().at(-1);
    assert.equal(compactFrame?.type, "compact");
    if (compactFrame?.type === "compact") {
      assert.equal(compactFrame.snapshotSeq, 2);
      assert.equal(compactFrame.clientId, CLIENT_ID);
      assert.equal(
        await decryptEnvelope(
          SHARE_KEY,
          compactFrame.ciphertext,
          derivedRoomId,
        ),
        "snapshot body",
      );
    }
  } finally {
    client.disconnect();
  }

  // Manual disconnect stops reconnect attempts and returns to the local state.
  assert.equal(client.getStatus().state, "local");
  assert.equal(await client.compact(3, "offline snapshot"), false);
});

const FAST_TIMING = {
  heartbeatIntervalMs: 30,
  replyTimeoutMs: 30,
  wakeReplyTimeoutMs: 10,
};
const SYNC_REPLY: ServerFrame = {
  type: "sync",
  protocol: SYNC_PROTOCOL_VERSION,
  latestSeq: 0,
  items: [],
  peerCount: 1,
};

// Creates a client whose sockets the test controls, already synced once.
async function connectFake(timing = FAST_TIMING) {
  const sockets: FakeSocket[] = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    timing,
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    onPlaintext: () => undefined,
  });
  await client.connect();
  sockets[0].open();
  sockets[0].receive(SYNC_REPLY);
  await waitFor(() => client.getStatus().state === "synced", "first sync");
  return { client, sockets };
}

// Leaves a socket open but silent and checks that the client replaces it.
test("a silent connection is reported offline and replaced", async () => {
  const { client, sockets } = await connectFake();
  await waitFor(() => client.getStatus().state === "offline", "offline state");
  assert.equal(client.getStatus().peerCount, 0);
  assert.equal(sockets[0].closed, true);
  await waitFor(() => sockets.length === 2, "replacement socket");
  client.disconnect();
});

// Answers each ping and checks that a healthy connection is kept.
test("an answered heartbeat keeps the connection", async () => {
  const { client, sockets } = await connectFake();
  for (let round = 1; round <= 3; round += 1) {
    const pings = (): number =>
      sockets[0].sentFrames().filter((frame) => frame.type === "ping").length;
    await waitFor(() => pings() === round, `ping ${round}`);
    sockets[0].receive({ type: "pong" });
  }

  assert.equal(client.getStatus().state, "synced");
  assert.equal(sockets.length, 1);
  client.disconnect();
});

// Wakes a client whose next heartbeat is far away and whose socket is dead.
test("waking checks the connection at once", async () => {
  const { client, sockets } = await connectFake({
    ...FAST_TIMING,
    heartbeatIntervalMs: 60_000,
  });
  client.wake();
  await waitFor(() => client.getStatus().state === "offline", "offline state");

  // A second wake skips the reconnect delay, and overlapping wakes open one socket.
  client.wake();
  client.wake();
  await settle();
  assert.equal(sockets.length, 2);
  client.disconnect();
});

// Covers every describeStorageSafety branch plus the iOS and Safari user-agent helpers.
test("describeStorageSafety selects persisted, Safari-tab, and best-effort notices", () => {
  assert.equal(isIosDevice(IPHONE_SAFARI_UA), true);
  assert.equal(isSafariBrowser(IPHONE_SAFARI_UA), true);
  assert.equal(isSafariBrowser(DESKTOP_CHROME_UA), false);
  assert.equal(isIosDevice(DESKTOP_CHROME_UA), false);

  assert.deepEqual(
    describeStorageSafety({
      userAgent: IPHONE_SAFARI_UA,
      standalone: false,
      persisted: true,
    }),
    {
      level: "persisted",
      shortLabel: "Persistent storage",
      advice:
        "Browser storage is protected from automatic eviction. Still export occasional backups.",
    },
  );

  assert.deepEqual(
    describeStorageSafety({
      userAgent: IPHONE_SAFARI_UA,
      standalone: false,
      persisted: false,
    }),
    {
      level: "warn-safari-tab",
      shortLabel: "7-day Safari limit",
      advice:
        "Safari can clear tab storage after 7 days without a tap. Add to Home Screen or export a backup.",
    },
  );

  assert.deepEqual(
    describeStorageSafety({
      userAgent: IPHONE_SAFARI_UA,
      standalone: true,
      persisted: false,
    }),
    {
      level: "best-effort",
      shortLabel: "On device · best-effort",
      advice:
        "Saved locally in this browser. Export backups or enable sync for multi-device safety.",
    },
  );

  assert.deepEqual(describeStorageSafety({ userAgent: DESKTOP_CHROME_UA }), {
    level: "best-effort",
    shortLabel: "On device · best-effort",
    advice:
      "Saved locally in this browser. Export backups or enable sync for multi-device safety.",
  });
});
