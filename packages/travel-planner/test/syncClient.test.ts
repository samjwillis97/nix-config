// Tests for the blind sync WebSocket client and storage-safety branch selection. The
// sync tests use an in-memory WebSocketLike to exercise encrypted outbox queueing,
// auto-flush on sync, ack clearing, sequence dedupe, local decryption, and peer counts.

import test from "node:test";
import assert from "node:assert/strict";

import { createBlindSyncClient } from "../src/syncClient.ts";
import type { OutboxItem, SyncStatus, WebSocketLike } from "../src/syncClient.ts";
import {
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptEnvelope,
  generateShareKey,
} from "../src/syncCrypto.ts";
import {
  SYNC_PROTOCOL_VERSION,
  WS_CLOSE_CODE_REVOKED,
  parseClientFrame,
  type ClientFrame,
  type ServerFrame,
} from "../src/syncProtocol.ts";
import { describeStorageSafety, isIosDevice, isSafariBrowser } from "../src/storageStatus.ts";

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

  close(code?: number, reason?: string): void {
    void code;
    void reason;
    this.readyState = SOCKET_CLOSED;
    this.closed = true;
  }

  // Simulates a server-initiated close with an optional WebSocket close code.
  serverClose(code?: number, reason?: string): void {
    this.readyState = SOCKET_CLOSED;
    this.closed = true;
    this.onclose?.({ code, reason });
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

    // Opening the socket sends hello with the local cursor and derived auth token.
    const expectedAuthToken = await deriveAuthToken(SHARE_KEY);
    socket.open();
    assert.equal(socket.sentFrames().length, 1);
    assert.deepEqual(socket.sentFrames()[0], {
      type: "hello",
      protocol: SYNC_PROTOCOL_VERSION,
      clientId: CLIENT_ID,
      lastSeq: 0,
      authToken: expectedAuthToken,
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
    const duplicateCiphertext = await encryptEnvelope(SHARE_KEY, "duplicate edit", derivedRoomId);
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
    const remoteCiphertext = await encryptEnvelope(SHARE_KEY, "remote edit", derivedRoomId);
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
    await waitFor(() => client.getStatus().peerCount === 3, "peer count update");

    // Compaction encrypts and sends a snapshot frame while connected.
    const compacted = await client.compact(2, "snapshot body");
    assert.equal(compacted, true);
    const compactFrame = socket.sentFrames().at(-1);
    assert.equal(compactFrame?.type, "compact");
    if (compactFrame?.type === "compact") {
      assert.equal(compactFrame.snapshotSeq, 2);
      assert.equal(compactFrame.clientId, CLIENT_ID);
      assert.equal(
        await decryptEnvelope(SHARE_KEY, compactFrame.ciphertext, derivedRoomId),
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
    advice: "Saved locally in this browser. Export backups or enable sync for multi-device safety.",
  });

  // iPadOS desktop-mode UA reports Macintosh + MacIntel + maxTouchPoints > 1.
  const ipadDesktopUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
  assert.equal(isIosDevice(ipadDesktopUa, "MacIntel", 5), true);
  assert.equal(isIosDevice(ipadDesktopUa, "MacIntel", 0), false);
  assert.equal(
    describeStorageSafety({
      userAgent: ipadDesktopUa,
      platform: "MacIntel",
      maxTouchPoints: 5,
      standalone: false,
      persisted: false,
    }).level,
    "warn-safari-tab",
  );
  assert.equal(
    describeStorageSafety({
      userAgent: ipadDesktopUa,
      platform: "MacIntel",
      maxTouchPoints: 0,
      standalone: false,
      persisted: false,
    }).level,
    "best-effort",
  );
});

// Pre-sync event frames must be buffered until sync completes so snapshot and earlier ops are never skipped.
test("blind sync client buffers pre-sync events and applies snapshot first", async () => {
  const roomId = await deriveRoomId(SHARE_KEY);
  const sockets: FakeSocket[] = [];
  const applied: Array<{ text: string; seq: number }> = [];
  const snapshots: Array<{ text: string; seq: number }> = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: (text, meta) => applied.push({ text, seq: meta.seq }),
    onSnapshot: (text, seq) => snapshots.push({ text, seq }),
  });

  try {
    await client.connect();
    const socket = sockets[0];
    socket.open();

    // Deliver event(seq=3) BEFORE sync arrives.
    const event3 = await encryptEnvelope(SHARE_KEY, "event-3", roomId);
    socket.receive({
      type: "event",
      item: { seq: 3, clientId: PEER_CLIENT_ID, ciphertext: event3, createdAt: 3 },
    });
    await settle();
    assert.equal(client.getStatus().lastSeq, 0);
    assert.equal(applied.length, 0);

    // Now sync arrives with snapshot(seq=1) and item(seq=2).
    const snap1 = await encryptEnvelope(SHARE_KEY, "snap-1", roomId);
    const event2 = await encryptEnvelope(SHARE_KEY, "event-2", roomId);
    socket.receive({
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: 3,
      snapshot: { seq: 1, ciphertext: snap1 },
      items: [{ seq: 2, clientId: PEER_CLIENT_ID, ciphertext: event2, createdAt: 2 }],
      peerCount: 2,
    });
    await waitFor(() => applied.length === 2, "snapshot + item + buffered event");
    assert.deepEqual(snapshots, [{ text: "snap-1", seq: 1 }]);
    assert.deepEqual(applied, [
      { text: "event-2", seq: 2 },
      { text: "event-3", seq: 3 },
    ]);
    assert.equal(client.getStatus().lastSeq, 3);
  } finally {
    client.disconnect();
  }
});

// Lagging clients receiving compacted(snapshotSeq > lastSeq) must request a resync, never jump lastSeq.
test("blind sync client requests resync instead of jumping cursor on lagging compacted frame", async () => {
  const sockets: FakeSocket[] = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    lastSeq: 2,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
  });

  try {
    await client.connect();
    const socket = sockets[0];
    socket.open();
    socket.receive({
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: 2,
      items: [],
      peerCount: 1,
    });
    await waitFor(() => client.getStatus().state === "synced", "synced");

    const hellosBefore = socket.sentFrames().filter((frame) => frame.type === "hello").length;
    socket.receive({ type: "compacted", snapshotSeq: 10 });
    await waitFor(
      () => socket.sentFrames().filter((frame) => frame.type === "hello").length > hellosBefore,
      "resync hello",
    );
    assert.equal(client.getStatus().lastSeq, 2);
  } finally {
    client.disconnect();
  }
});

// compact() must reject oversized payloads and only fire onCompactConfirmed after relay confirmation.
test("blind sync client rejects oversized compact and confirms compaction only on relay frame", async () => {
  const sockets: FakeSocket[] = [];
  const confirmedSeqs: number[] = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
    onCompactConfirmed: (seq) => confirmedSeqs.push(seq),
  });

  try {
    await client.connect();
    const socket = sockets[0];
    socket.open();
    socket.receive({
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: 5,
      items: [],
      peerCount: 1,
    });
    await waitFor(() => client.getStatus().state === "synced", "synced");

    // High-entropy string that stays huge even after gzip exceeds MAX_CIPHERTEXT_CHARS.
    const randomBytes = new Uint8Array(200_000);
    for (let offset = 0; offset < randomBytes.length; offset += 65_536) {
      crypto.getRandomValues(
        randomBytes.subarray(offset, Math.min(offset + 65_536, randomBytes.length)),
      );
    }
    const incompressible = Buffer.from(randomBytes).toString("base64");
    await assert.rejects(() => client.compact(5, incompressible), /too large/i);

    assert.equal(await client.compact(5, "valid snapshot"), true);
    assert.deepEqual(confirmedSeqs, []);

    socket.receive({ type: "compacted", snapshotSeq: 5 });
    await waitFor(() => confirmedSeqs.length === 1, "compact confirmation");
    assert.deepEqual(confirmedSeqs, [5]);
  } finally {
    client.disconnect();
  }
});

// Revoked frame or close code 4001 permanently stops reconnecting and fires onRevoked.
test("blind sync client stops reconnecting permanently on revoked frame or close 4001", async () => {
  const sockets: FakeSocket[] = [];
  let revokedCount = 0;
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
    onRevoked: () => {
      revokedCount += 1;
    },
  });

  await client.connect();
  sockets[0].open();
  sockets[0].receive({ type: "revoked" });
  await waitFor(() => revokedCount === 1, "revoked callback");
  assert.equal(client.getStatus().revoked, true);
  assert.equal(client.getStatus().state, "error");
  await client.connect();
  client.reconnectNow();
  assert.equal(sockets.length, 1);

  // Close code 4001 without a preceding frame also triggers permanent revocation.
  const sockets2: FakeSocket[] = [];
  let revoked2 = 0;
  const client2 = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets2.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
    onRevoked: () => {
      revoked2 += 1;
    },
  });
  await client2.connect();
  sockets2[0].open();
  sockets2[0].serverClose(WS_CLOSE_CODE_REVOKED, "Room revoked");
  await waitFor(() => revoked2 === 1, "close 4001 revoked");
  assert.equal(client2.getStatus().revoked, true);
  client2.reconnectNow();
  assert.equal(sockets2.length, 1);
});

// Heartbeat detects dead half-open sockets when pong never arrives.
test("blind sync client heartbeat detects missing pong and closes dead socket", async () => {
  const sockets: FakeSocket[] = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    heartbeatIntervalMs: 25,
    heartbeatTimeoutMs: 40,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
  });

  try {
    await client.connect();
    sockets[0].open();
    sockets[0].receive(SYNC_REPLY);
    await waitFor(
      () => sockets[0].sentFrames().some((frame) => frame.type === "ping"),
      "heartbeat ping",
    );
    await waitFor(() => sockets[0].closed, "dead socket closed on missed pong");
    assert.equal(client.getStatus().state, "offline");
  } finally {
    client.disconnect();
  }
});

// ownerToken is forwarded in hello and revoke frames only when configured.
test("blind sync client sends ownerToken in hello and revoke only when provided", async () => {
  const ownerToken = "owner_1234567890abcdef1234567890abcdef";
  const sockets: FakeSocket[] = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    ownerToken,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
  });

  try {
    await client.connect();
    sockets[0].open();
    const hello = sockets[0].sentFrames()[0];
    assert.equal(hello.type, "hello");
    assert.equal(hello.type === "hello" ? hello.ownerToken : undefined, ownerToken);

    sockets[0].receive(SYNC_REPLY);
    await waitFor(() => client.getStatus().state === "synced", "owner synced");
    assert.equal(await client.revoke(), true);
    const revoke = sockets[0].sentFrames().at(-1);
    assert.equal(revoke?.type, "revoke");
    assert.equal(revoke?.type === "revoke" ? revoke.ownerToken : undefined, ownerToken);
  } finally {
    client.disconnect();
  }

  // Guest client without ownerToken omits the field from both hello and revoke.
  const guestSockets: FakeSocket[] = [];
  const guest = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: PEER_CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      guestSockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
  });
  try {
    await guest.connect();
    guestSockets[0].open();
    const guestHello = guestSockets[0].sentFrames()[0];
    assert.equal("ownerToken" in guestHello, false);
    guestSockets[0].receive(SYNC_REPLY);
    await waitFor(() => guest.getStatus().state === "synced", "guest synced");
    assert.equal(await guest.revoke(), true);
    const guestRevoke = guestSockets[0].sentFrames().at(-1);
    assert.ok(guestRevoke);
    assert.equal("ownerToken" in guestRevoke, false);
  } finally {
    guest.disconnect();
  }
});

test("blind sync client encrypts ephemeral frames, suppresses when solo, and respects viewer role", async () => {
  const sockets: FakeSocket[] = [];
  const receivedEphemeral: Array<{ plaintext: string; clientId: string }> = [];
  const client = createBlindSyncClient({
    relayUrl: "wss://relay.example.test",
    shareKey: SHARE_KEY,
    clientId: CLIENT_ID,
    createSocket: (url) => {
      const fake = new FakeSocket(url);
      sockets.push(fake);
      return fake;
    },
    onPlaintext: () => undefined,
    onEphemeral: (plaintext, meta) => {
      receivedEphemeral.push({ plaintext, clientId: meta.clientId });
    },
  });

  try {
    await client.connect();
    sockets[0].open();
    // Solo room (peerCount: 1) -> viewer role suppresses outbox flush and sendEphemeral returns false.
    sockets[0].receive({
      type: "sync",
      protocol: 1,
      latestSeq: 3,
      items: [],
      peerCount: 1,
      role: "viewer",
    });
    await waitFor(() => client.getStatus().state === "synced", "synced solo");
    assert.equal(client.getStatus().role, "viewer");
    assert.equal(
      await client.sendEphemeral(JSON.stringify({ kind: "cursor", lat: 1, lon: 2 })),
      false,
    );
    assert.equal(sockets[0].sentFrames().filter((f) => f.type === "ephemeral").length, 0);

    // Second peer joins -> sendEphemeral encrypts without plaintext on the wire.
    sockets[0].receive({ type: "peers", count: 2 });
    await waitFor(() => client.getStatus().peerCount === 2, "two peers");
    const secretText = "meet at the coffee shop";
    const sent = await client.sendEphemeral(
      JSON.stringify({ kind: "whisper", lat: 35.68, lon: 139.76, text: secretText }),
    );
    assert.equal(sent, true);
    const ephFrame = sockets[0].sentFrames().find((f) => f.type === "ephemeral");
    assert.ok(ephFrame && ephFrame.type === "ephemeral");
    assert.equal(ephFrame.ciphertext.includes(secretText), false);

    // Incoming ephemeral from peer decrypts cleanly without advancing lastSeq.
    sockets[0].receive({
      type: "ephemeral",
      clientId: PEER_CLIENT_ID,
      ciphertext: ephFrame.ciphertext,
    });
    await waitFor(() => receivedEphemeral.length === 1, "ephemeral decrypted");
    assert.equal(receivedEphemeral[0].clientId, PEER_CLIENT_ID);
    assert.equal(JSON.parse(receivedEphemeral[0].plaintext).text, secretText);
    assert.equal(client.getStatus().lastSeq, 3);
  } finally {
    client.disconnect();
  }
});
