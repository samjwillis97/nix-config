// Client-side sync cryptography using only the Web Crypto API so the same code runs in browsers, Node, and Workers.
// The share key lives exclusively in the URL fragment and is never sent to the relay.

const SHARE_KEY_BYTES = 32;
const ROOM_ID_BYTES = 24;
const NONCE_BYTES = 12;
const AES_KEY_BITS = 256;
const GCM_TAG_BYTES = 16;
const LENGTH_PREFIX_BYTES = 4;
const PADDING_BUCKET_BYTES = 256;
const BASE64_PAD_MOD = 4;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/;

const HKDF_SALT_TEXT = "waybook:sync:hkdf-salt:v1";
const ROOM_ID_INFO_TEXT = "waybook:sync:room-id:v1";
const ENVELOPE_INFO_TEXT = "waybook:sync:envelope:v1";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export const SHARE_HASH_PREFIX = "#share/";

// Encodes raw bytes as unpadded base64url without Buffer so browsers and Workers share one implementation.
function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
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
  const paddingChars =
    (BASE64_PAD_MOD - (padded.length % BASE64_PAD_MOD)) % BASE64_PAD_MOD;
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
  return crypto.subtle.importKey(
    "raw",
    textEncoder.encode(shareKey),
    "HKDF",
    false,
    ["deriveBits", "deriveKey"],
  );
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

// Derives the AES-256-GCM envelope key, binding the room identifier into HKDF info as a second separation layer.
async function deriveEnvelopeKey(
  shareKey: string,
  roomId: string,
): Promise<CryptoKey> {
  const hkdfKey = await importHkdfKey(shareKey);
  return crypto.subtle.deriveKey(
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
  );
}

// Generates a fresh 32-byte share key encoded as base64url for URL fragment use.
export function generateShareKey(): string {
  const bytes = new Uint8Array(SHARE_KEY_BYTES);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

// Pads plaintext to 256-byte buckets after a 4-byte big-endian length prefix so ciphertext length hides small edits.
function padPlaintext(plainBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const totalBytes = LENGTH_PREFIX_BYTES + plainBytes.length;
  const paddedLength =
    Math.ceil(totalBytes / PADDING_BUCKET_BYTES) * PADDING_BUCKET_BYTES;
  const padded = new Uint8Array(paddedLength);
  const view = new DataView(
    padded.buffer,
    padded.byteOffset,
    padded.byteLength,
  );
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

  const view = new DataView(
    padded.buffer,
    padded.byteOffset,
    padded.byteLength,
  );
  const plainLength = view.getUint32(0, false);
  const bodyLength = padded.length - LENGTH_PREFIX_BYTES;
  if (plainLength > bodyLength) {
    throw new Error("Decrypted envelope length exceeds payload");
  }

  const plainBytes = padded.subarray(
    LENGTH_PREFIX_BYTES,
    LENGTH_PREFIX_BYTES + plainLength,
  );
  return textDecoder.decode(plainBytes);
}

// Builds a share URL with the key strictly inside the URL fragment.
export function buildShareLink(
  origin: string,
  tripId: string,
  shareKey: string,
): string {
  const encodedTripId = encodeURIComponent(tripId);
  const encodedKey = encodeURIComponent(shareKey);
  return `${origin}/${SHARE_HASH_PREFIX}${encodedTripId}/${encodedKey}`;
}

// Parses an exact "#share/<encodedTripId>/<encodedKey>" fragment, returning null for anything malformed.
export function parseShareLink(
  hash: string,
): { tripId: string; key: string } | null {
  if (!hash.startsWith(SHARE_HASH_PREFIX)) {
    return null;
  }

  const remainder = hash.slice(SHARE_HASH_PREFIX.length);
  const segments = remainder.split("/");
  if (segments.length !== 2) {
    return null;
  }

  let tripId: string;
  let key: string;
  try {
    tripId = decodeURIComponent(segments[0]);
    key = decodeURIComponent(segments[1]);
  } catch {
    return null;
  }

  if (tripId.length === 0 || key.length === 0) {
    return null;
  }

  return { tripId, key };
}
