// Tests for the blind mailbox core against an in-memory SQLite stand-in.
// Each test exercises append, catch-up sync, snapshot compaction, payload
// validation, and the per-room message quota without touching Cloudflare.

import assert from "node:assert/strict";
import test from "node:test";

import {
  BlindMailboxCore,
  MAX_MESSAGES_PER_ROOM,
  type SqlLike,
} from "../relay/index.ts";
import { MAX_CIPHERTEXT_CHARS } from "../src/syncProtocol.ts";

const CREATE_TABLE_PREFIX = "create table";
const COUNT_SQL = "select count(*) as total from messages";
const LAST_SEQ_SQL = "select seq from messages order by seq desc limit 1";
const INSERT_MESSAGE_PREFIX = "insert into messages";
const SELECT_AFTER_SQL =
  "select seq, client_id, ciphertext, created_at from messages where seq > ? order by seq asc";
const DELETE_THROUGH_PREFIX = "delete from messages where seq <= ?";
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

  exec(
    query: string,
    ...bindings: unknown[]
  ): { toArray(): Array<Record<string, unknown>> } {
    const sql = normalizeSql(query);

    if (sql.startsWith(CREATE_TABLE_PREFIX)) {
      return resultRows([]);
    }

    if (sql === COUNT_SQL) {
      return resultRows([{ total: this.#messages.size }]);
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
      for (const seq of [...this.#messages.keys()]) {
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
  assert.throws(
    () => core.append("bad id!", "cipher", FIRST_TIME_MS),
    /clientId/,
  );
  assert.throws(() => core.append("alice", "", FIRST_TIME_MS), /ciphertext/);
  assert.throws(
    () => core.append("alice", tooLong, FIRST_TIME_MS),
    /ciphertext/,
  );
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
    () =>
      core.append("alice", "overflow", FIRST_TIME_MS + MAX_MESSAGES_PER_ROOM),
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
