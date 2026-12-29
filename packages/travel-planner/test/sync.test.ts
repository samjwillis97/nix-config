// Tests sync crypto and protocol framing: key generation, HKDF room separation, AES-GCM padding and AAD,
// share-link fragment parsing, and valid/invalid client and server frames.
import test from "node:test";
import assert from "node:assert/strict";
import {
  GZIP_ENVELOPE_PREFIX,
  SHARE_HASH_PREFIX,
  VIEW_HASH_PREFIX,
  buildOwnerShareLink,
  buildReadOnlyShareLink,
  buildShareLink,
  compressPlaintext,
  decompressPlaintext,
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptEnvelope,
  generateOwnerToken,
  generateShareKey,
  generateWriteToken,
  hashOwnerToken,
  hashWriteToken,
  parseShareLink,
  sha256Base64Url,
} from "../src/syncCrypto.ts";
import {
  AUTH_TOKEN_PATTERN,
  CLIENT_ID_PATTERN,
  MAX_CIPHERTEXT_CHARS,
  MAX_EPHEMERAL_CHARS,
  OWNER_TOKEN_PATTERN,
  RELAY_ERROR_FORBIDDEN,
  ROOM_ID_PATTERN,
  SYNC_PROTOCOL_VERSION,
  WS_CLOSE_CODE_REVOKED,
  isValidAuthToken,
  isValidOwnerToken,
  isValidRoomId,
  parseClientFrame,
  parseServerFrame,
} from "../src/syncProtocol.ts";

const AESGCM_NONCE_BYTES = 12;
const AESGCM_TAG_BYTES = 16;
const PADDING_BUCKET_BYTES = 256;
const SHARE_KEY_CHAR_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const SAMPLE_CLIENT_ID = "client-1";
const SAMPLE_CIPHERTEXT = "ciphertext_token-1";

function decodeBase64Url(value: string): Uint8Array {
  return new Uint8Array(Buffer.from(value, "base64url"));
}

function encodeBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function validItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    seq: 1,
    clientId: SAMPLE_CLIENT_ID,
    ciphertext: SAMPLE_CIPHERTEXT,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

// Generates many share keys and asserts each is 32 random bytes in unpadded base64url with no duplicates.
test("generateShareKey returns 32-byte base64url keys with fresh randomness", () => {
  const keys = new Set<string>();
  for (let index = 0; index < 20; index += 1) {
    const key = generateShareKey();
    assert.match(key, SHARE_KEY_CHAR_PATTERN);
    assert.equal(decodeBase64Url(key).length, 32);
    keys.add(key);
  }

  assert.equal(keys.size, 20);
});

// Derives room IDs twice per key and asserts determinism, domain separation, and inequality with the share key.
test("deriveRoomId is deterministic, distinct from the share key, and room-shaped", async () => {
  const firstKey = generateShareKey();
  const secondKey = generateShareKey();

  const roomA = await deriveRoomId(firstKey);
  const roomAgain = await deriveRoomId(firstKey);
  const roomB = await deriveRoomId(secondKey);

  assert.equal(roomA, roomAgain);
  assert.notEqual(roomA, roomB);
  assert.notEqual(roomA, firstKey);
  assert.notEqual(roomA, secondKey);
  assert.match(roomA, ROOM_ID_PATTERN);
  assert.equal(decodeBase64Url(roomA).length, 24);
});

// Round-trips empty, ASCII, Unicode, and large plaintexts through encryption and decryption.
test("encryptEnvelope and decryptEnvelope round-trip varied plaintexts", async () => {
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const plaintexts = ["", "hello world", "東京 ✈️ 🧳\nline two\twith tabs", "x".repeat(4096)];

  for (const plaintext of plaintexts) {
    const envelope = await encryptEnvelope(shareKey, plaintext, roomId);
    assert.match(envelope, BASE64URL_PATTERN);
    assert.equal(await decryptEnvelope(shareKey, envelope, roomId), plaintext);
  }
});

// Asserts fresh nonces produce distinct envelopes that both decrypt to the same plaintext.
test("encryptEnvelope uses a fresh nonce for each encryption", async () => {
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);

  const first = await encryptEnvelope(shareKey, "same message", roomId);
  const second = await encryptEnvelope(shareKey, "same message", roomId);

  assert.notEqual(first, second);
  assert.equal(await decryptEnvelope(shareKey, first, roomId), "same message");
  assert.equal(await decryptEnvelope(shareKey, second, roomId), "same message");
});

// Checks ciphertext payloads are padded to 256-byte buckets while near-size edits keep the same length.
test("encryptEnvelope pads plaintext to 256-byte buckets", async () => {
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);

  const shortA = await encryptEnvelope(shareKey, "a", roomId);
  const shortB = await encryptEnvelope(shareKey, "b", roomId);
  const boundaryBelow = await encryptEnvelope(shareKey, "a".repeat(250), roomId);
  const boundaryAbove = await encryptEnvelope(shareKey, "a".repeat(260), roomId);

  for (const envelope of [shortA, shortB, boundaryBelow, boundaryAbove]) {
    const totalBytes = decodeBase64Url(envelope).length;
    const ciphertextPayloadBytes = totalBytes - AESGCM_NONCE_BYTES - AESGCM_TAG_BYTES;
    assert.equal(ciphertextPayloadBytes % PADDING_BUCKET_BYTES, 0);
  }

  assert.equal(decodeBase64Url(shortA).length, decodeBase64Url(shortB).length);
  assert.equal(
    decodeBase64Url(boundaryAbove).length - decodeBase64Url(boundaryBelow).length,
    PADDING_BUCKET_BYTES,
  );
});

// Verifies decryption rejects the wrong share key, wrong room AAD, tampering, truncation, and bad base64url.
test("decryptEnvelope rejects wrong key, wrong room, tampering, and malformed envelopes", async () => {
  const shareKey = generateShareKey();
  const otherKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const otherRoomId = await deriveRoomId(otherKey);
  const envelope = await encryptEnvelope(shareKey, "secret itinerary", roomId);

  await assert.rejects(decryptEnvelope(otherKey, envelope, roomId), /authentication/i);
  await assert.rejects(decryptEnvelope(shareKey, envelope, otherRoomId), /authentication/i);

  const bytes = decodeBase64Url(envelope);
  const tampered = new Uint8Array(bytes);
  tampered[tampered.length - 1] ^= 0xff;
  await assert.rejects(
    decryptEnvelope(shareKey, encodeBase64Url(tampered), roomId),
    /authentication/i,
  );

  await assert.rejects(
    decryptEnvelope(shareKey, encodeBase64Url(bytes.subarray(0, bytes.length - 1)), roomId),
    /authentication/i,
  );
  await assert.rejects(
    decryptEnvelope(shareKey, encodeBase64Url(bytes.subarray(0, 8)), roomId),
    /too short/i,
  );
  await assert.rejects(
    decryptEnvelope(shareKey, "not valid base64!", roomId),
    /invalid base64url/i,
  );
  await assert.rejects(decryptEnvelope(shareKey, "", roomId), /too short/i);
});

// Builds a share link with escaped trip and key and asserts parsing recovers both while the key stays in the fragment.
test("buildShareLink places the key in the fragment and parseShareLink round-trips it", () => {
  const origin = "https://waybook.example";
  const tripId = "trip/with space&é";
  const shareKey = generateShareKey();

  const link = buildShareLink(origin, tripId, shareKey);
  const fragmentIndex = link.indexOf("#");
  assert.ok(fragmentIndex > 0);
  const beforeFragment = link.slice(0, fragmentIndex);
  const fragment = link.slice(fragmentIndex);

  assert.equal(beforeFragment, `${origin}/`);
  assert.ok(!beforeFragment.includes(shareKey));
  assert.equal(fragment, `${SHARE_HASH_PREFIX}${encodeURIComponent(tripId)}/${shareKey}`);
  assert.deepEqual(parseShareLink(fragment), { tripId, key: shareKey });

  const slashKey = "key/with/slashes";
  const slashLink = buildShareLink(origin, "trip-1", slashKey);
  assert.deepEqual(parseShareLink(slashLink.slice(slashLink.indexOf("#"))), {
    tripId: "trip-1",
    key: slashKey,
  });
});

// Checks malformed share fragments return null rather than throwing.
test("parseShareLink rejects missing pieces, wrong prefixes, extra segments, and bad escapes", () => {
  const invalidHashes = [
    "",
    "#other/trip/key",
    "#share/",
    "#share/only-trip",
    "#share/trip/",
    "#share//key",
    "#share/trip/key/extra",
    "#share/trip/%E0%A4%A",
    "https://waybook.example/#share/trip/key",
  ];

  for (const hash of invalidHashes) {
    assert.equal(parseShareLink(hash), null, `expected null for ${hash}`);
  }
});

// Confirms exported protocol constants and room id validation boundaries.
test("protocol constants and isValidRoomId enforce shape and length bounds", async () => {
  assert.equal(SYNC_PROTOCOL_VERSION, 1);
  assert.equal(MAX_CIPHERTEXT_CHARS, 240_000);
  assert.equal(CLIENT_ID_PATTERN.test(SAMPLE_CLIENT_ID), true);
  assert.equal(CLIENT_ID_PATTERN.test("bad id"), false);

  assert.equal(isValidRoomId("a".repeat(16)), true);
  assert.equal(isValidRoomId("a".repeat(64)), true);
  assert.equal(isValidRoomId("a".repeat(15)), false);
  assert.equal(isValidRoomId("a".repeat(65)), false);
  assert.equal(isValidRoomId("a".repeat(16) + "+"), false);
  assert.equal(isValidRoomId(""), false);

  const derived = await deriveRoomId(generateShareKey());
  assert.equal(isValidRoomId(derived), true);
});

// Parses every valid client frame type and asserts normalized output.
test("parseClientFrame accepts valid hello, push, compact, and ping frames", () => {
  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        clientId: SAMPLE_CLIENT_ID,
        lastSeq: 0,
      }),
    ),
    { type: "hello", protocol: 1, clientId: SAMPLE_CLIENT_ID, lastSeq: 0 },
  );

  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "push",
        clientId: SAMPLE_CLIENT_ID,
        localId: "local-1",
        ciphertext: SAMPLE_CIPHERTEXT,
      }),
    ),
    {
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "local-1",
      ciphertext: SAMPLE_CIPHERTEXT,
    },
  );

  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "compact",
        clientId: SAMPLE_CLIENT_ID,
        snapshotSeq: 42,
        ciphertext: SAMPLE_CIPHERTEXT,
      }),
    ),
    {
      type: "compact",
      clientId: SAMPLE_CLIENT_ID,
      snapshotSeq: 42,
      ciphertext: SAMPLE_CIPHERTEXT,
    },
  );

  assert.deepEqual(parseClientFrame(JSON.stringify({ type: "ping" })), {
    type: "ping",
  });
});

// Rejects malformed, wrong-version, wrong-typed, and oversized client frames.
test("parseClientFrame rejects malformed and oversized frames", () => {
  const maxCiphertext = "a".repeat(MAX_CIPHERTEXT_CHARS);
  const oversizedCiphertext = "a".repeat(MAX_CIPHERTEXT_CHARS + 1);

  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "push",
        clientId: SAMPLE_CLIENT_ID,
        localId: "local-max",
        ciphertext: maxCiphertext,
      }),
    ),
    {
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "local-max",
      ciphertext: maxCiphertext,
    },
  );

  const invalidFrames = [
    "not json",
    "null",
    "[]",
    JSON.stringify({ type: "unknown" }),
    JSON.stringify({
      type: "hello",
      protocol: 2,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: 0,
    }),
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: "bad id",
      lastSeq: 0,
    }),
    JSON.stringify({ type: "hello", protocol: 1, clientId: "", lastSeq: 0 }),
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: -1,
    }),
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: 1.5,
    }),
    JSON.stringify({
      type: "hello",
      protocol: 1,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: "0",
    }),
    JSON.stringify({
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "",
      ciphertext: "abc",
    }),
    JSON.stringify({
      type: "push",
      clientId: "bad client",
      localId: "l1",
      ciphertext: "abc",
    }),
    JSON.stringify({
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "l1",
      ciphertext: "",
    }),
    JSON.stringify({
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "l1",
      ciphertext: oversizedCiphertext,
    }),
    JSON.stringify({
      type: "push",
      clientId: SAMPLE_CLIENT_ID,
      localId: "l1",
      ciphertext: 42,
    }),
    JSON.stringify({
      type: "compact",
      clientId: SAMPLE_CLIENT_ID,
      snapshotSeq: -1,
      ciphertext: "abc",
    }),
    JSON.stringify({
      type: "compact",
      clientId: SAMPLE_CLIENT_ID,
      snapshotSeq: 1,
      ciphertext: oversizedCiphertext,
    }),
    JSON.stringify({
      type: "compact",
      clientId: SAMPLE_CLIENT_ID,
      snapshotSeq: 1,
    }),
  ];

  for (const raw of invalidFrames) {
    assert.equal(parseClientFrame(raw), null);
  }
});

// Parses every valid server frame type including sync with and without a snapshot.
test("parseServerFrame accepts valid sync, event, ack, compacted, peers, pong, and error frames", () => {
  const item = validItem();

  assert.deepEqual(
    parseServerFrame(
      JSON.stringify({
        type: "sync",
        protocol: 1,
        latestSeq: 5,
        snapshot: { seq: 3, ciphertext: SAMPLE_CIPHERTEXT },
        items: [item],
        peerCount: 2,
      }),
    ),
    {
      type: "sync",
      protocol: 1,
      latestSeq: 5,
      snapshot: { seq: 3, ciphertext: SAMPLE_CIPHERTEXT },
      items: [item],
      peerCount: 2,
    },
  );

  assert.deepEqual(
    parseServerFrame(
      JSON.stringify({
        type: "sync",
        protocol: 1,
        latestSeq: 0,
        items: [],
        peerCount: 0,
      }),
    ),
    { type: "sync", protocol: 1, latestSeq: 0, items: [], peerCount: 0 },
  );

  assert.deepEqual(parseServerFrame(JSON.stringify({ type: "event", item })), {
    type: "event",
    item,
  });

  assert.deepEqual(
    parseServerFrame(
      JSON.stringify({
        type: "ack",
        localId: "local-1",
        seq: 7,
        createdAt: 123456,
      }),
    ),
    { type: "ack", localId: "local-1", seq: 7, createdAt: 123456 },
  );

  assert.deepEqual(parseServerFrame(JSON.stringify({ type: "compacted", snapshotSeq: 7 })), {
    type: "compacted",
    snapshotSeq: 7,
  });

  assert.deepEqual(parseServerFrame(JSON.stringify({ type: "peers", count: 3 })), {
    type: "peers",
    count: 3,
  });

  assert.deepEqual(parseServerFrame(JSON.stringify({ type: "pong" })), {
    type: "pong",
  });

  assert.deepEqual(
    parseServerFrame(
      JSON.stringify({
        type: "error",
        code: "rate_limited",
        message: "slow down",
      }),
    ),
    { type: "error", code: "rate_limited", message: "slow down" },
  );
});

// Rejects malformed server frames, invalid nested items and snapshots, and oversized ciphertexts.
test("parseServerFrame rejects malformed and oversized frames", () => {
  const oversizedCiphertext = "a".repeat(MAX_CIPHERTEXT_CHARS + 1);
  const baseSync = {
    type: "sync",
    protocol: 1,
    latestSeq: 1,
    items: [validItem()],
    peerCount: 1,
  };

  const invalidFrames = [
    "not json",
    "null",
    "[]",
    JSON.stringify({ type: "unknown" }),
    JSON.stringify({ ...baseSync, protocol: 2 }),
    JSON.stringify({ ...baseSync, latestSeq: -1 }),
    JSON.stringify({ ...baseSync, latestSeq: 1.5 }),
    JSON.stringify({ ...baseSync, peerCount: -1 }),
    JSON.stringify({ ...baseSync, peerCount: "1" }),
    JSON.stringify({ ...baseSync, items: "not-array" }),
    JSON.stringify({ ...baseSync, items: [validItem({ seq: -1 })] }),
    JSON.stringify({ ...baseSync, items: [validItem({ clientId: "bad id" })] }),
    JSON.stringify({ ...baseSync, items: [validItem({ ciphertext: "" })] }),
    JSON.stringify({
      ...baseSync,
      items: [validItem({ ciphertext: oversizedCiphertext })],
    }),
    JSON.stringify({ ...baseSync, items: [validItem({ createdAt: -1 })] }),
    JSON.stringify({ ...baseSync, items: [validItem({ createdAt: "now" })] }),
    JSON.stringify({ ...baseSync, snapshot: null }),
    JSON.stringify({ ...baseSync, snapshot: { seq: -1, ciphertext: "abc" } }),
    JSON.stringify({ ...baseSync, snapshot: { seq: 1, ciphertext: "" } }),
    JSON.stringify({
      ...baseSync,
      snapshot: { seq: 1, ciphertext: oversizedCiphertext },
    }),
    JSON.stringify({ type: "event", item: null }),
    JSON.stringify({
      type: "event",
      item: validItem({ ciphertext: oversizedCiphertext }),
    }),
    JSON.stringify({ type: "ack", localId: "", seq: 1, createdAt: 0 }),
    JSON.stringify({ type: "ack", localId: "local-1", seq: -1, createdAt: 0 }),
    JSON.stringify({ type: "ack", localId: "local-1", seq: 1, createdAt: -5 }),
    JSON.stringify({ type: "compacted", snapshotSeq: -1 }),
    JSON.stringify({ type: "peers", count: -1 }),
    JSON.stringify({ type: "peers", count: 1.5 }),
    JSON.stringify({ type: "error", code: "", message: "bad" }),
    JSON.stringify({ type: "error", code: "bad", message: 42 }),
  ];

  for (const raw of invalidFrames) {
    assert.equal(parseServerFrame(raw), null);
  }
});

// Verifies HKDF authToken derivation, domain separation, and SHA-256 digest helper.
test("deriveAuthToken is deterministic, distinct from shareKey and roomId, and protocol-valid", async () => {
  const shareKey = generateShareKey();
  const roomId = await deriveRoomId(shareKey);
  const authA = await deriveAuthToken(shareKey);
  const authB = await deriveAuthToken(shareKey);
  const otherAuth = await deriveAuthToken(generateShareKey());

  assert.equal(authA, authB);
  assert.notEqual(authA, shareKey);
  assert.notEqual(authA, roomId);
  assert.notEqual(authA, otherAuth);
  assert.match(authA, AUTH_TOKEN_PATTERN);
  assert.equal(isValidAuthToken(authA), true);
  assert.equal(isValidAuthToken("short"), false);
  assert.equal(await sha256Base64Url(authA), await sha256Base64Url(authB));
  assert.notEqual(await sha256Base64Url(authA), authA);
});

// Verifies gzip compression shrinks repetitive JSON payloads and passes uncompressed data through unchanged.
test("compressPlaintext and decompressPlaintext round-trip compressed and raw payloads", async () => {
  const small = "short plaintext";
  assert.equal(await compressPlaintext(small), small);
  assert.equal(await decompressPlaintext(small), small);

  const large = JSON.stringify({
    tripId: "trip-1",
    entries: Array.from({ length: 200 }, (_, index) => ({
      id: `entry-${index}`,
      kind: "note",
      title: "Repeated travel itinerary item for compression test",
    })),
  });
  const compressed = await compressPlaintext(large);
  assert.ok(compressed.startsWith(GZIP_ENVELOPE_PREFIX));
  assert.ok(compressed.length < large.length / 3);
  assert.equal(await decompressPlaintext(compressed), large);
});

// Verifies revoke client frames, optional authToken fields, and revoked server frames.
test("parseClientFrame and parseServerFrame handle revoke, authToken, and revoked frames", () => {
  const authToken = "auth_1234567890abcdef1234567890abcdef";
  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "revoke",
        clientId: SAMPLE_CLIENT_ID,
        authToken,
      }),
    ),
    { type: "revoke", clientId: SAMPLE_CLIENT_ID, authToken },
  );
  assert.equal(
    parseClientFrame(JSON.stringify({ type: "revoke", clientId: SAMPLE_CLIENT_ID })),
    null,
  );
  assert.equal(
    parseClientFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        clientId: SAMPLE_CLIENT_ID,
        lastSeq: 0,
        authToken: "bad!",
      }),
    ),
    null,
  );
  assert.deepEqual(parseServerFrame(JSON.stringify({ type: "revoked" })), {
    type: "revoked",
  });
  assert.equal(WS_CLOSE_CODE_REVOKED, 4001);
});

// Verifies ownerToken generation, hashing, co-owner link round-trip, and protocol validation.
test("generateOwnerToken, hashOwnerToken, buildOwnerShareLink, and ownerToken frames", async () => {
  const tokenA = generateOwnerToken();
  const tokenB = generateOwnerToken();
  assert.notEqual(tokenA, tokenB);
  assert.match(tokenA, OWNER_TOKEN_PATTERN);
  assert.equal(decodeBase64Url(tokenA).length, 32);
  assert.equal(isValidOwnerToken(tokenA), true);
  assert.equal(isValidOwnerToken("short"), false);
  assert.equal(isValidOwnerToken("bad!token_1234567890"), false);

  const digest = await hashOwnerToken(tokenA);
  assert.equal(digest, await sha256Base64Url(tokenA));
  assert.notEqual(digest, tokenA);

  const origin = "https://waybook.example";
  const shareKey = generateShareKey();
  const coOwnerLink = buildOwnerShareLink(origin, "trip-1", shareKey, tokenA);
  const fragmentIndex = coOwnerLink.indexOf("#");
  assert.equal(coOwnerLink.slice(0, fragmentIndex), `${origin}/`);
  assert.equal(coOwnerLink.slice(0, fragmentIndex).includes(tokenA), false);

  const fragment = coOwnerLink.slice(fragmentIndex);
  assert.deepEqual(parseShareLink(fragment), {
    tripId: "trip-1",
    key: shareKey,
    ownerToken: tokenA,
  });
  assert.deepEqual(parseShareLink(`#share/trip-1/${shareKey}?mode=view`), {
    tripId: "trip-1",
    key: shareKey,
  });
  assert.deepEqual(parseShareLink(`#share/trip-1/${shareKey}?mode=view&owner=${tokenA}`), {
    tripId: "trip-1",
    key: shareKey,
    ownerToken: tokenA,
  });
  assert.equal(parseShareLink(`#share/trip-1/${shareKey}?owner=bad!`), null);
  assert.equal(parseShareLink(`#share/trip-1/${shareKey}?owner=`), null);

  const authToken = "auth_1234567890abcdef1234567890abcdef";
  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        clientId: SAMPLE_CLIENT_ID,
        lastSeq: 0,
        authToken,
        ownerToken: tokenA,
      }),
    ),
    {
      type: "hello",
      protocol: 1,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: 0,
      authToken,
      ownerToken: tokenA,
    },
  );
  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "revoke",
        clientId: SAMPLE_CLIENT_ID,
        authToken,
        ownerToken: tokenA,
      }),
    ),
    {
      type: "revoke",
      clientId: SAMPLE_CLIENT_ID,
      authToken,
      ownerToken: tokenA,
    },
  );
  assert.equal(
    parseClientFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        clientId: SAMPLE_CLIENT_ID,
        lastSeq: 0,
        authToken,
        ownerToken: "bad!",
      }),
    ),
    null,
  );
  assert.equal(
    parseClientFrame(
      JSON.stringify({
        type: "revoke",
        clientId: SAMPLE_CLIENT_ID,
        authToken,
        ownerToken: "bad!",
      }),
    ),
    null,
  );
});

test("writeToken, #share/<id>/<key>/<writeToken>, #view/<id>/<key>, and ephemeral protocol frames", async () => {
  const origin = "https://waybook.example";
  const shareKey = generateShareKey();
  const writeToken = generateWriteToken();
  const writeTokenHash = await hashWriteToken(writeToken);
  assert.equal(writeTokenHash, await hashWriteToken(writeToken));
  assert.notEqual(writeTokenHash, writeToken);

  const editLink = buildShareLink(origin, "trip-1", shareKey, writeToken);
  const editHash = editLink.slice(editLink.indexOf("#"));
  assert.deepEqual(parseShareLink(editHash), {
    tripId: "trip-1",
    key: shareKey,
    writeToken,
  });

  const viewLink = buildReadOnlyShareLink(origin, "trip-1", shareKey);
  const viewHash = viewLink.slice(viewLink.indexOf("#"));
  assert.ok(viewHash.startsWith(VIEW_HASH_PREFIX));
  assert.equal(viewHash.includes(writeToken), false);
  assert.deepEqual(parseShareLink(viewHash), {
    tripId: "trip-1",
    key: shareKey,
    readOnly: true,
  });

  assert.equal(parseShareLink(`#view/trip-1/${shareKey}/${writeToken}`), null);
  assert.equal(parseShareLink(`#share/trip-1/${shareKey}/short`), null);

  const authToken = "auth_1234567890abcdef1234567890abcdef";
  assert.deepEqual(
    parseClientFrame(
      JSON.stringify({
        type: "hello",
        protocol: 1,
        clientId: SAMPLE_CLIENT_ID,
        lastSeq: 0,
        authToken,
        writeToken,
        writeTokenHash,
      }),
    ),
    {
      type: "hello",
      protocol: 1,
      clientId: SAMPLE_CLIENT_ID,
      lastSeq: 0,
      authToken,
      writeToken,
      writeTokenHash,
    },
  );

  assert.deepEqual(
    parseServerFrame(
      JSON.stringify({
        type: "sync",
        protocol: 1,
        latestSeq: 2,
        items: [],
        peerCount: 2,
        role: "viewer",
      }),
    ),
    {
      type: "sync",
      protocol: 1,
      latestSeq: 2,
      items: [],
      peerCount: 2,
      role: "viewer",
    },
  );

  assert.equal(
    parseClientFrame(
      JSON.stringify({ type: "ephemeral", clientId: SAMPLE_CLIENT_ID, ciphertext: "abc" }),
    )?.type,
    "ephemeral",
  );
  assert.equal(
    parseClientFrame(
      JSON.stringify({
        type: "ephemeral",
        clientId: SAMPLE_CLIENT_ID,
        ciphertext: "x".repeat(MAX_EPHEMERAL_CHARS + 1),
      }),
    ),
    null,
  );
  assert.equal(
    parseServerFrame(
      JSON.stringify({
        type: "ephemeral",
        clientId: SAMPLE_CLIENT_ID,
        ciphertext: "x".repeat(MAX_EPHEMERAL_CHARS + 1),
      }),
    ),
    null,
  );
  assert.equal(RELAY_ERROR_FORBIDDEN, "forbidden");
});
