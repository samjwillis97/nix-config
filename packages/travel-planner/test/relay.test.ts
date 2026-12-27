// Tests for the blind mailbox core against an in-memory SQLite stand-in.
// Each test exercises append, catch-up sync, snapshot compaction, payload
// validation, and the per-room message quota without touching Cloudflare.

import assert from "node:assert/strict";
import test from "node:test";

import {
  BlindMailboxCore,
  CSP_HEADER_VALUE,
  INACTIVITY_TTL_MS,
  MAX_CONNECTIONS_PER_ROOM,
  MAX_MESSAGES_PER_ROOM,
  MAX_ROOM_BYTES,
  RATE_LIMIT_SOCKET_MAX_FRAMES,
  TripMailbox,
  hashAuthToken,
  withSecurityHeaders,
  type RelayEnv,
  type SqlLike,
} from "../relay/index.ts";
import { hashOwnerToken } from "../src/syncCrypto.ts";
import {
  MAX_CIPHERTEXT_CHARS,
  RELAY_ERROR_MAILBOX_FULL,
  RELAY_ERROR_RATE_LIMITED,
  RELAY_ERROR_ROOM_FULL,
  RELAY_ERROR_UNAUTHORIZED,
  WS_CLOSE_CODE_REVOKED,
  type ServerFrame,
} from "../src/syncProtocol.ts";

const CREATE_TABLE_PREFIX = "create table";
const COUNT_SQL = "select count(*) as total from messages";
const SUM_BYTES_SQL = "select coalesce(sum(length(ciphertext)), 0) as total_bytes from messages";
const SUM_BYTES_AFTER_SQL =
  "select coalesce(sum(length(ciphertext)), 0) as total_bytes from messages where seq > ?";
const LAST_SEQ_SQL = "select seq from messages order by seq desc limit 1";
const INSERT_MESSAGE_PREFIX = "insert into messages";
const SELECT_AFTER_SQL =
  "select seq, client_id, ciphertext, created_at from messages where seq > ? order by seq asc";
const DELETE_THROUGH_PREFIX = "delete from messages where seq <= ?";
const CLEAR_MESSAGES_SQL = "delete from messages";
const CLEAR_META_SQL = "delete from meta";
const SELECT_META_PREFIX = "select value from meta where key = ?";
const UPSERT_META_PREFIX = "insert into meta";
const FIRST_SEQ = 1;
const SNAPSHOT_TWO_SEQ = 2;
const FIRST_TIME_MS = 1_000;
const SECOND_TIME_MS = 2_000;
const THIRD_TIME_MS = 3_000;
const TOO_LATE_SEQ = 99;
const STALE_SNAPSHOT_SEQ = 1;

interface StoredMessage {
  seq: number;
  client_id: string;
  ciphertext: string;
  created_at: number;
}

// Wraps a row array in the SqlLike exec result shape.
function resultRows(rows: Array<Record<string, unknown>>): {
  toArray(): Array<Record<string, unknown>>;
} {
  return { toArray: () => rows };
}

// Normalizes whitespace so statement matching ignores formatting differences.
function normalizeSql(query: string): string {
  return query.replace(/\s+/g, " ").trim().toLowerCase();
}

// In-memory fake of the Durable Object SQLite API used by BlindMailboxCore.
class MemorySql implements SqlLike {
  readonly #messages = new Map<number, StoredMessage>();
  readonly #meta = new Map<string, string>();
  #nextSeq = FIRST_SEQ;

  exec(query: string, ...bindings: unknown[]): { toArray(): Array<Record<string, unknown>> } {
    const sql = normalizeSql(query);

    if (sql.startsWith(CREATE_TABLE_PREFIX)) {
      return resultRows([]);
    }

    if (sql === COUNT_SQL) {
      return resultRows([{ total: this.#messages.size }]);
    }

    if (sql === SUM_BYTES_SQL) {
      let totalBytes = 0;
      for (const message of this.#messages.values()) {
        totalBytes += message.ciphertext.length;
      }
      return resultRows([{ total_bytes: totalBytes }]);
    }

    if (sql === SUM_BYTES_AFTER_SQL) {
      const after = Number(bindings[0]);
      let totalBytes = 0;
      for (const message of this.#messages.values()) {
        if (message.seq > after) {
          totalBytes += message.ciphertext.length;
        }
      }
      return resultRows([{ total_bytes: totalBytes }]);
    }

    if (sql === CLEAR_MESSAGES_SQL) {
      this.#messages.clear();
      return resultRows([]);
    }

    if (sql === CLEAR_META_SQL) {
      this.#meta.clear();
      return resultRows([]);
    }

    if (sql === LAST_SEQ_SQL) {
      const seq = this.#maxSeq();
      return resultRows(seq === null ? [] : [{ seq }]);
    }

    if (sql.startsWith(INSERT_MESSAGE_PREFIX)) {
      const seq = this.#nextSeq;
      this.#nextSeq += 1;
      this.#messages.set(seq, {
        seq,
        client_id: String(bindings[0]),
        ciphertext: String(bindings[1]),
        created_at: Number(bindings[2]),
      });
      return resultRows([]);
    }

    if (sql === SELECT_AFTER_SQL) {
      const after = Number(bindings[0]);
      const rows = [...this.#messages.values()]
        .filter((message) => message.seq > after)
        .sort((left, right) => left.seq - right.seq)
        .map((message) => ({ ...message }));
      return resultRows(rows);
    }

    if (sql.startsWith(DELETE_THROUGH_PREFIX)) {
      const through = Number(bindings[0]);
      for (const seq of Array.from(this.#messages.keys())) {
        if (seq <= through) {
          this.#messages.delete(seq);
        }
      }
      return resultRows([]);
    }

    if (sql === SELECT_META_PREFIX) {
      const key = String(bindings[0]);
      const value = this.#meta.get(key);
      return resultRows(value === undefined ? [] : [{ value }]);
    }

    if (sql.startsWith(UPSERT_META_PREFIX)) {
      this.#meta.set(String(bindings[0]), String(bindings[1]));
      return resultRows([]);
    }

    throw new Error(`MemorySql does not support query: ${query}`);
  }

  // Returns the highest message sequence currently stored, or null when empty.
  #maxSeq(): number | null {
    let max: number | null = null;
    for (const seq of this.#messages.keys()) {
      if (max === null || seq > max) {
        max = seq;
      }
    }
    return max;
  }
}

// Creates a fresh mailbox backed by an empty in-memory SQLite fake.
function makeCore(): BlindMailboxCore {
  return new BlindMailboxCore(new MemorySql());
}

// Tests appending messages and incremental catch-up from several cursors.
test("append assigns increasing sequences and catch-up returns only later messages", () => {
  const core = makeCore();
  const first = core.append("alice", "cipher-one", FIRST_TIME_MS);
  const second = core.append("bob", "cipher-two", SECOND_TIME_MS);

  assert.deepEqual(first, {
    seq: FIRST_SEQ,
    clientId: "alice",
    ciphertext: "cipher-one",
    createdAt: FIRST_TIME_MS,
  });
  assert.deepEqual(second, {
    seq: FIRST_SEQ + 1,
    clientId: "bob",
    ciphertext: "cipher-two",
    createdAt: SECOND_TIME_MS,
  });

  const fromStart = core.readSync(0);
  assert.equal(fromStart.latestSeq, FIRST_SEQ + 1);
  assert.equal(fromStart.snapshot, undefined);
  assert.deepEqual(fromStart.items, [first, second]);

  const fromFirst = core.readSync(FIRST_SEQ);
  assert.equal(fromFirst.latestSeq, FIRST_SEQ + 1);
  assert.deepEqual(fromFirst.items, [second]);

  const fromLatest = core.readSync(FIRST_SEQ + 1);
  assert.equal(fromLatest.latestSeq, FIRST_SEQ + 1);
  assert.deepEqual(fromLatest.items, []);
});

// Tests compaction storage, pruning <= snapshotSeq, and snapshot delivery.
test("compact stores a snapshot, prunes old messages, and serves it to lagging cursors", () => {
  const core = makeCore();
  core.append("alice", "cipher-one", FIRST_TIME_MS);
  core.append("bob", "cipher-two", SECOND_TIME_MS);
  const third = core.append("alice", "cipher-three", THIRD_TIME_MS);

  assert.equal(core.compact(SNAPSHOT_TWO_SEQ, "snapshot-two"), true);

  const lagging = core.readSync(0);
  assert.equal(lagging.latestSeq, third.seq);
  assert.deepEqual(lagging.snapshot, {
    seq: SNAPSHOT_TWO_SEQ,
    ciphertext: "snapshot-two",
  });
  assert.deepEqual(lagging.items, [third]);

  const atSnapshot = core.readSync(SNAPSHOT_TWO_SEQ);
  assert.equal(atSnapshot.snapshot, undefined);
  assert.deepEqual(atSnapshot.items, [third]);

  assert.equal(core.compact(SNAPSHOT_TWO_SEQ, "snapshot-two-again"), false);
  assert.equal(core.compact(STALE_SNAPSHOT_SEQ, "snapshot-one"), false);
  assert.equal(core.compact(third.seq, "snapshot-three"), true);

  const fullyCompacted = core.readSync(0);
  assert.equal(fullyCompacted.latestSeq, third.seq);
  assert.deepEqual(fullyCompacted.snapshot, {
    seq: third.seq,
    ciphertext: "snapshot-three",
  });
  assert.deepEqual(fullyCompacted.items, []);
});

// Tests rejection of malformed identifiers, empty ciphertext, oversized ciphertext, and bad timestamps.
test("append and compact reject invalid or oversized payloads", () => {
  const core = makeCore();
  core.append("alice", "cipher-one", FIRST_TIME_MS);
  const tooLong = "x".repeat(MAX_CIPHERTEXT_CHARS + 1);

  assert.throws(() => core.append("", "cipher", FIRST_TIME_MS), /clientId/);
  assert.throws(() => core.append("bad id!", "cipher", FIRST_TIME_MS), /clientId/);
  assert.throws(() => core.append("alice", "", FIRST_TIME_MS), /ciphertext/);
  assert.throws(() => core.append("alice", tooLong, FIRST_TIME_MS), /ciphertext/);
  assert.throws(() => core.append("alice", "cipher", -1), /timestamp/);
  assert.throws(() => core.append("alice", "cipher", Number.NaN), /timestamp/);

  assert.equal(core.compact(-1, "snapshot"), false);
  assert.equal(core.compact(1.5, "snapshot"), false);
  assert.equal(core.compact(0, ""), false);
  assert.equal(core.compact(0, tooLong), false);
  assert.equal(core.compact(TOO_LATE_SEQ, "snapshot"), false);
});

// Tests the per-room message cap and that compaction frees quota for new appends.
test("append rejects when the room quota is reached until compaction frees space", () => {
  const core = makeCore();
  for (let index = 0; index < MAX_MESSAGES_PER_ROOM; index += 1) {
    core.append("alice", `cipher-${index}`, FIRST_TIME_MS + index);
  }

  assert.throws(
    () => core.append("alice", "overflow", FIRST_TIME_MS + MAX_MESSAGES_PER_ROOM),
    /mailbox holds/,
  );

  const half = Math.floor(MAX_MESSAGES_PER_ROOM / 2);
  assert.equal(core.compact(half, "midpoint-snapshot"), true);

  const appended = core.append("bob", "after-compaction", THIRD_TIME_MS);
  assert.equal(appended.seq, MAX_MESSAGES_PER_ROOM + 1);

  const sync = core.readSync(half - 1);
  assert.deepEqual(sync.snapshot, {
    seq: half,
    ciphertext: "midpoint-snapshot",
  });
  assert.equal(sync.items.length, MAX_MESSAGES_PER_ROOM - half + 1);
  assert.equal(sync.items.at(-1)?.seq, MAX_MESSAGES_PER_ROOM + 1);
  assert.equal(sync.latestSeq, MAX_MESSAGES_PER_ROOM + 1);
});

// Minimal fake WebSocket implementing hibernation attachment hooks and recording frames/close codes.
class MockRelaySocket {
  readyState = 1;
  readonly sent: ServerFrame[] = [];
  closedCode: number | undefined;
  closedReason: string | undefined;
  attachment: unknown;

  send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerFrame);
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedCode = code;
    this.closedReason = reason;
  }

  serializeAttachment(value: unknown): void {
    this.attachment = value;
  }

  deserializeAttachment(): unknown {
    return this.attachment;
  }
}

function makeMailbox(opts?: {
  sockets?: MockRelaySocket[];
  sql?: MemorySql;
  onSetAlarm?: (time: number) => void;
  onDeleteAlarm?: () => void;
  onDeleteAll?: () => void;
}) {
  const sockets = opts?.sockets ?? [];
  const sql = opts?.sql ?? new MemorySql();
  const mailbox = new TripMailbox(
    {
      storage: {
        sql,
        setAlarm: async (time) => {
          opts?.onSetAlarm?.(time);
        },
        deleteAlarm: async () => {
          opts?.onDeleteAlarm?.();
        },
        deleteAll: async () => {
          opts?.onDeleteAll?.();
        },
      },
      acceptWebSocket: () => undefined,
      getWebSockets: () => sockets as unknown as WebSocket[],
    },
    {} as RelayEnv,
  );
  return { mailbox, sockets, sql };
}

// Tests per-room byte cap enforcement and recovery after compaction.
test("append enforces the per-room total ciphertext byte cap", () => {
  const core = makeCore();
  const chunk = "a".repeat(MAX_CIPHERTEXT_CHARS);
  const countToFill = Math.floor(MAX_ROOM_BYTES / MAX_CIPHERTEXT_CHARS);
  for (let index = 0; index < countToFill; index += 1) {
    core.append("alice", chunk, FIRST_TIME_MS + index);
  }

  assert.throws(
    () => core.append("alice", chunk, FIRST_TIME_MS + countToFill),
    (error: unknown) =>
      error instanceof Error &&
      "code" in error &&
      (error as { code?: unknown }).code === RELAY_ERROR_MAILBOX_FULL,
  );

  // Compaction frees space so new messages can append again.
  assert.equal(core.compact(countToFill, "small-snapshot"), true);
  const after = core.append("bob", "after-bytes-freed", THIRD_TIME_MS);
  assert.equal(after.seq, countToFill + 1);
});

// Tests pre-sync isolation: unsynced sockets NEVER receive event or compacted broadcasts.
test("TripMailbox never broadcasts event or compacted to unsynced sockets", async () => {
  const syncedSocket = new MockRelaySocket();
  const pendingSocket = new MockRelaySocket();
  const { mailbox } = makeMailbox({ sockets: [syncedSocket, pendingSocket] });
  const authToken = "tok_1234567890abcdef1234567890abcdef";

  // Only syncedSocket finishes hello/sync.
  await mailbox.webSocketMessage(
    syncedSocket as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "alice",
      lastSeq: 0,
      authToken,
    }),
  );
  assert.equal(syncedSocket.sent[0]?.type, "sync");

  // Push from syncedSocket creates seq 1; pendingSocket must NOT receive event.
  await mailbox.webSocketMessage(
    syncedSocket as unknown as WebSocket,
    JSON.stringify({
      type: "push",
      clientId: "alice",
      localId: "l1",
      ciphertext: "cipher-1",
      authToken,
    }),
  );
  assert.equal(
    pendingSocket.sent.some((frame) => frame.type === "event"),
    false,
  );

  // Compact must NOT broadcast compacted to pendingSocket either.
  await mailbox.webSocketMessage(
    syncedSocket as unknown as WebSocket,
    JSON.stringify({
      type: "compact",
      clientId: "alice",
      snapshotSeq: 1,
      ciphertext: "snap-1",
      authToken,
    }),
  );
  assert.equal(
    pendingSocket.sent.some((frame) => frame.type === "compacted"),
    false,
  );
  assert.equal(
    syncedSocket.sent.some((frame) => frame.type === "compacted"),
    true,
  );
});

// Tests auth token enforcement on hello, push, compact, and revoke, plus full revoke wipe + 4001 close.
test("TripMailbox enforces authToken hash and wipes room on authenticated revoke", async () => {
  const owner = new MockRelaySocket();
  const peer = new MockRelaySocket();
  let alarmDeleted = false;
  const { mailbox } = makeMailbox({
    sockets: [owner, peer],
    onDeleteAlarm: () => {
      alarmDeleted = true;
    },
  });
  const goodToken = "good_1234567890abcdef1234567890abcdef";
  const badToken = "bad__1234567890abcdef1234567890abcdef";

  // Owner claims the room on hello with goodToken.
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "owner",
      lastSeq: 0,
      authToken: goodToken,
    }),
  );
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "push",
      clientId: "owner",
      localId: "l1",
      ciphertext: "secret",
      authToken: goodToken,
    }),
  );

  // Peer with wrong or missing token is rejected.
  await mailbox.webSocketMessage(
    peer as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "peer",
      lastSeq: 0,
      authToken: badToken,
    }),
  );
  const lastFrame = peer.sent.at(-1);
  assert.equal(lastFrame?.type, "error");
  assert.equal(lastFrame.type === "error" ? lastFrame.code : undefined, RELAY_ERROR_UNAUTHORIZED);

  // Unauthorized compact and revoke are rejected without destroying data.
  await mailbox.webSocketMessage(
    peer as unknown as WebSocket,
    JSON.stringify({
      type: "compact",
      clientId: "peer",
      snapshotSeq: 1,
      ciphertext: "evil-snap",
      authToken: badToken,
    }),
  );
  await mailbox.webSocketMessage(
    peer as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "peer",
      authToken: badToken,
    }),
  );
  assert.equal(alarmDeleted, false);

  // Authorized revoke wipes data, cancels alarm, notifies all sockets, and closes with 4001.
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "owner",
      authToken: goodToken,
    }),
  );
  assert.equal(alarmDeleted, true);
  assert.equal(
    owner.sent.some((frame) => frame.type === "revoked"),
    true,
  );
  assert.equal(
    peer.sent.some((frame) => frame.type === "revoked"),
    true,
  );
  assert.equal(owner.closedCode, WS_CLOSE_CODE_REVOKED);
  assert.equal(peer.closedCode, WS_CLOSE_CODE_REVOKED);

  // Verify hashAuthToken returns a deterministic base64url SHA-256 digest.
  assert.equal(await hashAuthToken(goodToken), await hashAuthToken(goodToken));
  assert.notEqual(await hashAuthToken(goodToken), goodToken);
});

// Tests DO alarm() inactivity TTL cleanup and rescheduling when still active.
test("TripMailbox alarm wipes inactive rooms and reschedules active ones", async () => {
  let scheduledAt: number | undefined;
  let wipedAll = false;
  const sql = new MemorySql();
  const core = new BlindMailboxCore(sql);
  core.append("alice", "hello", Date.now() - 1_000);
  const { mailbox } = makeMailbox({
    sql,
    onSetAlarm: (time) => {
      scheduledAt = time;
    },
    onDeleteAll: () => {
      wipedAll = true;
    },
  });

  // Active room reschedules instead of wiping.
  await mailbox.alarm();
  assert.equal(wipedAll, false);
  assert.ok(scheduledAt !== undefined && scheduledAt > Date.now());
  assert.equal(core.readSync(0).items.length, 1);

  // Expired room wipes messages, meta, and invokes storage.deleteAll().
  core.touchActivity(Date.now() - INACTIVITY_TTL_MS - 1_000);
  await mailbox.alarm();
  assert.equal(wipedAll, true);
  assert.equal(core.readSync(0).items.length, 0);
});

// Tests per-socket frame rate limit and max concurrent connection cap.
test("TripMailbox enforces socket rate limits and room connection caps", async () => {
  const socket = new MockRelaySocket();
  const { mailbox } = makeMailbox({ sockets: [socket] });
  for (let index = 0; index < RATE_LIMIT_SOCKET_MAX_FRAMES; index += 1) {
    await mailbox.webSocketMessage(
      socket as unknown as WebSocket,
      JSON.stringify({ type: "ping" }),
    );
  }
  await mailbox.webSocketMessage(socket as unknown as WebSocket, JSON.stringify({ type: "ping" }));
  const last = socket.sent.at(-1);
  assert.equal(last?.type, "error");
  assert.equal(last?.type === "error" && last.code, RELAY_ERROR_RATE_LIMITED);

  // Room full check returns HTTP 429 with ROOM_FULL error frame.
  const fullSockets = Array.from({ length: MAX_CONNECTIONS_PER_ROOM }, () => new MockRelaySocket());
  const fullRoom = makeMailbox({ sockets: fullSockets });
  const response = await fullRoom.mailbox.fetch(
    new Request("https://relay.example/ws/aaaaaaaaaaaaaaaa", {
      headers: { Upgrade: "websocket" },
    }),
  );
  assert.equal(response.status, 429);
  const body = (await response.json()) as ServerFrame;
  assert.equal(body.type, "error");
  assert.equal(body.type === "error" && body.code, RELAY_ERROR_ROOM_FULL);
});

// Tests CSP and hardening headers attached to static asset responses.
test("withSecurityHeaders adds CSP and security headers to responses", () => {
  const secured = withSecurityHeaders(
    new Response("<html></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    }),
  );
  assert.equal(secured.headers.get("content-security-policy"), CSP_HEADER_VALUE);
  assert.match(CSP_HEADER_VALUE, /worker-src 'self' blob:/);
  assert.match(CSP_HEADER_VALUE, /tiles\.openfreemap\.org/);
  assert.match(CSP_HEADER_VALUE, /photon\.komoot\.io/);
  assert.match(CSP_HEADER_VALUE, /api\.frankfurter\.dev/);
  assert.equal(secured.headers.get("x-content-type-options"), "nosniff");
  assert.equal(secured.headers.get("referrer-policy"), "no-referrer");
  assert.equal(secured.headers.get("x-frame-options"), "DENY");
});

// Tests immutable owner_hash binding on creation, owner-only revoke, and legacy room compatibility.
test("TripMailbox binds owner_hash immutably and rejects guest revoke without ownerToken", async () => {
  const owner = new MockRelaySocket();
  const guest = new MockRelaySocket();
  const sql = new MemorySql();
  const core = new BlindMailboxCore(sql);
  let alarmDeleted = false;
  const { mailbox } = makeMailbox({
    sockets: [owner, guest],
    sql,
    onDeleteAlarm: () => {
      alarmDeleted = true;
    },
  });
  const authToken = "auth_1234567890abcdef1234567890abcdef";
  const ownerToken = "ownr_1234567890abcdef1234567890abcdef";
  const spoofToken = "spof_1234567890abcdef1234567890abcdef";

  assert.equal(await hashOwnerToken(ownerToken), await hashAuthToken(ownerToken));

  // Owner creates brand-new room with authToken + ownerToken.
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "owner",
      lastSeq: 0,
      authToken,
      ownerToken,
    }),
  );
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "push",
      clientId: "owner",
      localId: "l1",
      ciphertext: "trip-cipher",
      authToken,
    }),
  );

  // Second hello with a different ownerToken cannot overwrite owner_hash.
  await mailbox.webSocketMessage(
    guest as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "guest",
      lastSeq: 0,
      authToken,
      ownerToken: spoofToken,
    }),
  );
  assert.equal(core.getOwnerHash(), await hashAuthToken(ownerToken));

  // Guest revoke missing ownerToken is rejected; room remains intact and peers stay open.
  await mailbox.webSocketMessage(
    guest as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "guest",
      authToken,
    }),
  );
  const missingErr = guest.sent.at(-1);
  assert.equal(missingErr?.type, "error");
  assert.equal(missingErr?.type === "error" && missingErr.code, RELAY_ERROR_UNAUTHORIZED);
  assert.match(missingErr?.type === "error" ? missingErr.message : "", /Only the trip owner/);
  assert.equal(alarmDeleted, false);
  assert.equal(core.readSync(0).items.length, 1);
  assert.equal(owner.readyState, 1);
  assert.equal(guest.readyState, 1);

  // Guest revoke with wrong ownerToken is also rejected.
  await mailbox.webSocketMessage(
    guest as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "guest",
      authToken,
      ownerToken: spoofToken,
    }),
  );
  const wrongErr = guest.sent.at(-1);
  assert.equal(wrongErr?.type, "error");
  assert.equal(wrongErr?.type === "error" && wrongErr.code, RELAY_ERROR_UNAUTHORIZED);
  assert.equal(alarmDeleted, false);
  assert.equal(core.readSync(0).items.length, 1);

  // Owner revoke with matching ownerToken wipes room + owner_hash and disconnects all sockets.
  await mailbox.webSocketMessage(
    owner as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "owner",
      authToken,
      ownerToken,
    }),
  );
  assert.equal(alarmDeleted, true);
  assert.equal(core.getOwnerHash(), undefined);
  assert.equal(core.getAuthHash(), undefined);
  assert.equal(core.readSync(0).items.length, 0);
  assert.equal(owner.closedCode, WS_CLOSE_CODE_REVOKED);
  assert.equal(guest.closedCode, WS_CLOSE_CODE_REVOKED);
});

// Tests that a late hello cannot hijack owner_hash on a legacy room that already has auth_hash.
test("TripMailbox prevents claiming owner_hash on an already-claimed legacy room", async () => {
  const legacyOwner = new MockRelaySocket();
  const latePeer = new MockRelaySocket();
  const sql = new MemorySql();
  const core = new BlindMailboxCore(sql);
  const { mailbox } = makeMailbox({ sockets: [legacyOwner, latePeer], sql });
  const authToken = "auth_1234567890abcdef1234567890abcdef";
  const hijackToken = "hijk_1234567890abcdef1234567890abcdef";

  await mailbox.webSocketMessage(
    legacyOwner as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "legacy",
      lastSeq: 0,
      authToken,
    }),
  );
  await mailbox.webSocketMessage(
    latePeer as unknown as WebSocket,
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "late",
      lastSeq: 0,
      authToken,
      ownerToken: hijackToken,
    }),
  );
  assert.equal(core.getOwnerHash(), undefined);

  // Legacy room still allows revoke with valid authToken.
  await mailbox.webSocketMessage(
    legacyOwner as unknown as WebSocket,
    JSON.stringify({
      type: "revoke",
      clientId: "legacy",
      authToken,
    }),
  );
  assert.equal(legacyOwner.closedCode, WS_CLOSE_CODE_REVOKED);
});
