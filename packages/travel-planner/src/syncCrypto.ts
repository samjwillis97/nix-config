// Client-side sync cryptography using only the Web Crypto API so the same code runs in browsers, Node, and Workers.
// The share key lives exclusively in the URL fragment and is never sent to the relay.

const SHARE_KEY_BYTES = 32;
const WRITE_TOKEN_BYTES = 32;
const OWNER_TOKEN_BYTES = 32;
const ROOM_ID_BYTES = 24;
const AUTH_TOKEN_BYTES = 32;
const NONCE_BYTES = 12;
const AES_KEY_BITS = 256;
const GCM_TAG_BYTES = 16;
const LENGTH_PREFIX_BYTES = 4;
const PADDING_BUCKET_BYTES = 256;
const BASE64_PAD_MOD = 4;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;
const OWNER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const WRITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const MAX_CACHED_KEYS = 64;
const MIN_COMPRESS_BYTES = 512;
const MAX_DECOMPRESSED_BYTES = 16 * 1024 * 1024;
export const GZIP_ENVELOPE_PREFIX = "wbgz1:";

const HKDF_SALT_TEXT = "waybook:sync:hkdf-salt:v1";
const ROOM_ID_INFO_TEXT = "waybook:sync:room-id:v1";
const AUTH_TOKEN_INFO_TEXT = "waybook:sync:auth-token:v1";
const ENVELOPE_INFO_TEXT = "waybook:sync:envelope:v1";
const ATTACHMENT_ENVELOPE_INFO_TEXT = "waybook:sync:attachment:v1";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });
const envelopeKeyCache = new Map<string, Promise<CryptoKey>>();

export const SHARE_HASH_PREFIX = "#share/";
export const VIEW_HASH_PREFIX = "#view/";

// Encodes raw bytes as unpadded base64url without Buffer so browsers and Workers share one implementation.
function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

// Decodes unpadded base64url, rejecting characters outside the alphabet and oversized lengths.
function base64UrlToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (encoded.length === 0) {
    return new Uint8Array(0);
  }

  if (!BASE64URL_PATTERN.test(encoded)) {
    throw new Error("Invalid base64url input");
  }

  if (encoded.length % BASE64_PAD_MOD === 1) {
    throw new Error("Invalid base64url length");
  }

  let padded = encoded.replaceAll("-", "+").replaceAll("_", "/");
  const paddingChars = (BASE64_PAD_MOD - (padded.length % BASE64_PAD_MOD)) % BASE64_PAD_MOD;
  padded += "=".repeat(paddingChars);

  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

// Imports the share key as HKDF key material with raw UTF-8 bytes.
async function importHkdfKey(shareKey: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", textEncoder.encode(shareKey), "HKDF", false, [
    "deriveBits",
    "deriveKey",
  ]);
}

// Derives the public room identifier from the share key; the 24-byte output can never equal the 32-byte key.
export async function deriveRoomId(shareKey: string): Promise<string> {
  const hkdfKey = await importHkdfKey(shareKey);
  const roomBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: textEncoder.encode(HKDF_SALT_TEXT),
      info: textEncoder.encode(ROOM_ID_INFO_TEXT),
    },
    hkdfKey,
    ROOM_ID_BYTES * 8,
  );

  return bytesToBase64Url(new Uint8Array(roomBits));
}

// Derives the room authentication token used by the relay to gate writes, compaction, and revocation.
// The relay stores only SHA-256(authToken) and never sees the share key.
export async function deriveAuthToken(shareKey: string): Promise<string> {
  const hkdfKey = await importHkdfKey(shareKey);
  const authBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: textEncoder.encode(HKDF_SALT_TEXT),
      info: textEncoder.encode(AUTH_TOKEN_INFO_TEXT),
    },
    hkdfKey,
    AUTH_TOKEN_BYTES * 8,
  );

  return bytesToBase64Url(new Uint8Array(authBits));
}

// Hashes a UTF-8 string with SHA-256 and returns unpadded base64url.
export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

// Derives and caches the AES-256-GCM envelope key, binding the room identifier into HKDF info.
function deriveEnvelopeKey(shareKey: string, roomId: string): Promise<CryptoKey> {
  const cacheKey = `${shareKey}:${roomId}`;
  const cached = envelopeKeyCache.get(cacheKey);
  if (cached !== undefined) {
    // Refresh insertion order for simple LRU eviction.
    envelopeKeyCache.delete(cacheKey);
    envelopeKeyCache.set(cacheKey, cached);
    return cached;
  }

  const pending = importHkdfKey(shareKey)
    .then((hkdfKey) =>
      crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: textEncoder.encode(HKDF_SALT_TEXT),
          info: textEncoder.encode(`${ENVELOPE_INFO_TEXT}:${roomId}`),
        },
        hkdfKey,
        { name: "AES-GCM", length: AES_KEY_BITS },
        false,
        ["encrypt", "decrypt"],
      ),
    )
    .catch((error: unknown) => {
      envelopeKeyCache.delete(cacheKey);
      throw error;
    });

  if (envelopeKeyCache.size >= MAX_CACHED_KEYS) {
    const oldest = envelopeKeyCache.keys().next().value;
    if (oldest !== undefined) {
      envelopeKeyCache.delete(oldest);
    }
  }

  envelopeKeyCache.set(cacheKey, pending);
  return pending;
}

// Reads a ReadableStream into a single Uint8Array, enforcing an upper byte limit.
async function readStreamBytes(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }

      if (value === undefined) {
        continue;
      }

      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new Error("Decompressed payload exceeds size limit");
      }

      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return merged;
}

// Gzip-compresses large plaintexts before encryption, falling back to raw text when smaller or unsupported.
export async function compressPlaintext(plaintext: string): Promise<string> {
  if (typeof CompressionStream === "undefined" || plaintext.length < MIN_COMPRESS_BYTES) {
    return plaintext;
  }

  try {
    const rawBytes = textEncoder.encode(plaintext);
    const stream = new Blob([rawBytes]).stream().pipeThrough(new CompressionStream("gzip"));
    const compressed = await readStreamBytes(stream, MAX_DECOMPRESSED_BYTES);
    const encoded = `${GZIP_ENVELOPE_PREFIX}${bytesToBase64Url(compressed)}`;
    return encoded.length < plaintext.length ? encoded : plaintext;
  } catch {
    return plaintext;
  }
}

// Decompresses gzip-prefixed plaintexts while passing uncompressed payloads through unchanged.
export async function decompressPlaintext(payload: string): Promise<string> {
  if (!payload.startsWith(GZIP_ENVELOPE_PREFIX)) {
    return payload;
  }

  if (typeof DecompressionStream === "undefined") {
    throw new Error("DecompressionStream is unavailable in this environment");
  }

  const compressed = base64UrlToBytes(payload.slice(GZIP_ENVELOPE_PREFIX.length));
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const decompressed = await readStreamBytes(stream, MAX_DECOMPRESSED_BYTES);
  return textDecoder.decode(decompressed);
}

// Generates a fresh 32-byte share key encoded as base64url for URL fragment use.
export function generateShareKey(): string {
  const bytes = new Uint8Array(SHARE_KEY_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Generates a fresh 32-byte write token encoded as base64url to authorize relay pushes.
export function generateWriteToken(): string {
  const bytes = new Uint8Array(WRITE_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Hashes a write token with SHA-256 as unpadded base64url (matching relay hashAuthToken).
export async function hashWriteToken(writeToken: string): Promise<string> {
  return sha256Base64Url(writeToken);
}

// Generates a fresh 32-byte owner token encoded as base64url to authorize room revocation.
export function generateOwnerToken(): string {
  const bytes = new Uint8Array(OWNER_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Hashes an owner token with SHA-256 as unpadded base64url (matching relay hashAuthToken).
export async function hashOwnerToken(ownerToken: string): Promise<string> {
  return sha256Base64Url(ownerToken);
}

// Pads plaintext to 256-byte buckets after a 4-byte big-endian length prefix so ciphertext length hides small edits.
function padPlaintext(plainBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const totalBytes = LENGTH_PREFIX_BYTES + plainBytes.length;
  const paddedLength = Math.ceil(totalBytes / PADDING_BUCKET_BYTES) * PADDING_BUCKET_BYTES;
  const padded = new Uint8Array(paddedLength);
  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  view.setUint32(0, plainBytes.length, false);
  padded.set(plainBytes, LENGTH_PREFIX_BYTES);
  return padded;
}

// Encrypts UTF-8 plaintext into base64url(nonce || AES-GCM ciphertextWithTag), authenticated with the room ID as AAD.
export async function encryptEnvelope(
  shareKey: string,
  plaintext: string,
  roomId: string,
): Promise<string> {
  const key = await deriveEnvelopeKey(shareKey, roomId);
  const nonce = new Uint8Array(NONCE_BYTES);
  crypto.getRandomValues(nonce);

  const padded = padPlaintext(textEncoder.encode(plaintext));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: textEncoder.encode(roomId),
      tagLength: GCM_TAG_BYTES * 8,
    },
    key,
    padded,
  );

  const ciphertextBytes = new Uint8Array(ciphertext);
  const envelope = new Uint8Array(NONCE_BYTES + ciphertextBytes.length);
  envelope.set(nonce, 0);
  envelope.set(ciphertextBytes, NONCE_BYTES);
  return bytesToBase64Url(envelope);
}

// Decrypts and authenticates an envelope, stripping the padding using the plaintext length prefix.
export async function decryptEnvelope(
  shareKey: string,
  envelope: string,
  roomId: string,
): Promise<string> {
  const envelopeBytes = base64UrlToBytes(envelope);
  const minimumBytes = NONCE_BYTES + GCM_TAG_BYTES + LENGTH_PREFIX_BYTES;
  if (envelopeBytes.length < minimumBytes) {
    throw new Error("Envelope is too short");
  }

  const nonce = envelopeBytes.subarray(0, NONCE_BYTES);
  const ciphertext = envelopeBytes.subarray(NONCE_BYTES);
  const key = await deriveEnvelopeKey(shareKey, roomId);

  let paddedBuffer: ArrayBuffer;
  try {
    paddedBuffer = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: textEncoder.encode(roomId),
        tagLength: GCM_TAG_BYTES * 8,
      },
      key,
      ciphertext,
    );
  } catch {
    throw new Error("Envelope authentication failed");
  }

  const padded = new Uint8Array(paddedBuffer);
  if (padded.length < LENGTH_PREFIX_BYTES) {
    throw new Error("Decrypted envelope is missing length prefix");
  }

  const view = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  const plainLength = view.getUint32(0, false);
  const bodyLength = padded.length - LENGTH_PREFIX_BYTES;
  if (plainLength > bodyLength) {
    throw new Error("Decrypted envelope length exceeds payload");
  }

  const plainBytes = padded.subarray(LENGTH_PREFIX_BYTES, LENGTH_PREFIX_BYTES + plainLength);
  return textDecoder.decode(plainBytes);
}

// Derives an AES-256-GCM key domain-separated for binary attachment blobs in one room.
async function deriveAttachmentKey(shareKey: string, roomId: string): Promise<CryptoKey> {
  const hkdfKey = await importHkdfKey(shareKey);
  return crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: textEncoder.encode(HKDF_SALT_TEXT),
      info: textEncoder.encode(`${ATTACHMENT_ENVELOPE_INFO_TEXT}:${roomId}`),
    },
    hkdfKey,
    { name: "AES-GCM", length: AES_KEY_BITS },
    false,
    ["encrypt", "decrypt"],
  );
}

// Encrypts raw attachment bytes into (12-byte nonce || AES-GCM ciphertext+tag)
// authenticated with roomId:attachmentId as AAD.
export async function encryptBinaryEnvelope(
  shareKey: string,
  data: Uint8Array,
  roomId: string,
  attachmentId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await deriveAttachmentKey(shareKey, roomId);
  const nonce = new Uint8Array(NONCE_BYTES);
  crypto.getRandomValues(nonce);
  const payload = new Uint8Array(data.byteLength);
  payload.set(data);
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: nonce,
      additionalData: textEncoder.encode(`${roomId}:${attachmentId}`),
      tagLength: GCM_TAG_BYTES * 8,
    },
    key,
    payload,
  );
  const ciphertextBytes = new Uint8Array(ciphertext);
  const envelope = new Uint8Array(NONCE_BYTES + ciphertextBytes.length);
  envelope.set(nonce, 0);
  envelope.set(ciphertextBytes, NONCE_BYTES);
  return envelope;
}

// Decrypts and authenticates a binary attachment envelope bound to roomId:attachmentId.
export async function decryptBinaryEnvelope(
  shareKey: string,
  envelope: Uint8Array,
  roomId: string,
  attachmentId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (envelope.byteLength < NONCE_BYTES + GCM_TAG_BYTES) {
    throw new Error("Attachment envelope is too short");
  }
  const nonce = new Uint8Array(NONCE_BYTES);
  nonce.set(envelope.subarray(0, NONCE_BYTES));
  const ciphertext = new Uint8Array(envelope.byteLength - NONCE_BYTES);
  ciphertext.set(envelope.subarray(NONCE_BYTES));
  const key = await deriveAttachmentKey(shareKey, roomId);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: textEncoder.encode(`${roomId}:${attachmentId}`),
        tagLength: GCM_TAG_BYTES * 8,
      },
      key,
      ciphertext,
    );
  } catch {
    throw new Error("Attachment envelope authentication failed");
  }
  return new Uint8Array(plaintext);
}

// Builds a share URL with the key (and optional write token) strictly inside the URL fragment.
export function buildShareLink(
  origin: string,
  tripId: string,
  shareKey: string,
  writeToken?: string,
): string {
  const encodedTripId = encodeURIComponent(tripId);
  const encodedKey = encodeURIComponent(shareKey);
  if (writeToken !== undefined && writeToken.length > 0) {
    return `${origin}/${SHARE_HASH_PREFIX}${encodedTripId}/${encodedKey}/${encodeURIComponent(writeToken)}`;
  }

  return `${origin}/${SHARE_HASH_PREFIX}${encodedTripId}/${encodedKey}`;
}

// Builds a cryptographic read-only share URL containing only tripId and readKey (no writeToken).
export function buildReadOnlyShareLink(origin: string, tripId: string, shareKey: string): string {
  const encodedTripId = encodeURIComponent(tripId);
  const encodedKey = encodeURIComponent(shareKey);
  return `${origin}/${VIEW_HASH_PREFIX}${encodedTripId}/${encodedKey}`;
}

// Builds a co-owner share URL with share key, optional write token, and owner token inside the fragment.
export function buildOwnerShareLink(
  origin: string,
  tripId: string,
  shareKey: string,
  ownerToken: string,
  writeToken?: string,
): string {
  return `${buildShareLink(origin, tripId, shareKey, writeToken)}?owner=${encodeURIComponent(ownerToken)}`;
}

// Parses:
// - "#share/<encodedTripId>/<encodedKey>/<encodedWriteToken>" (edit link with write capability)
// - "#share/<encodedTripId>/<encodedKey>" (legacy edit link)
// - "#view/<encodedTripId>/<encodedKey>" (cryptographic read-only link, no writeToken)
// plus optional "?owner=<token>", returning null for anything malformed.
export function parseShareLink(hash: string): {
  tripId: string;
  key: string;
  writeToken?: string;
  ownerToken?: string;
  readOnly?: boolean;
} | null {
  const isViewLink = hash.startsWith(VIEW_HASH_PREFIX);
  const isShareLink = hash.startsWith(SHARE_HASH_PREFIX);
  if (!isViewLink && !isShareLink) {
    return null;
  }

  const prefix = isViewLink ? VIEW_HASH_PREFIX : SHARE_HASH_PREFIX;
  const queryIndex = hash.indexOf("?");
  const routePart = queryIndex === -1 ? hash : hash.slice(0, queryIndex);
  const rawQuery = queryIndex === -1 ? "" : hash.slice(queryIndex + 1);
  const remainder = routePart.slice(prefix.length);
  const segments = remainder.split("/");
  if (isViewLink) {
    if (segments.length !== 2) {
      return null;
    }
  } else if (segments.length !== 2 && segments.length !== 3) {
    return null;
  }

  let tripId: string;
  let key: string;
  let writeToken: string | undefined;
  try {
    tripId = decodeURIComponent(segments[0]);
    key = decodeURIComponent(segments[1]);
    if (segments.length === 3) {
      writeToken = decodeURIComponent(segments[2]);
    }
  } catch {
    return null;
  }

  if (tripId.length === 0 || key.length === 0) {
    return null;
  }

  if (writeToken !== undefined && !WRITE_TOKEN_PATTERN.test(writeToken)) {
    return null;
  }

  if (isViewLink) {
    return { tripId, key, readOnly: true };
  }

  let ownerToken: string | undefined;
  if (rawQuery.length > 0) {
    const params = new URLSearchParams(rawQuery);
    if (params.has("owner")) {
      const parsedOwner = params.get("owner") ?? "";
      if (!OWNER_TOKEN_PATTERN.test(parsedOwner)) {
        return null;
      }

      ownerToken = parsedOwner;
    }
  }

  return {
    tripId,
    key,
    ...(writeToken === undefined ? {} : { writeToken }),
    ...(ownerToken === undefined ? {} : { ownerToken }),
  };
}
