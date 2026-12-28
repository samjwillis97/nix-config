// Encrypted multi-trip keyring stored inside a namespaced TripMailbox DO instance
// (`keyring:<keyringId>`). The DO stores only SHA-256(authToken) and AES-256-GCM
// ciphertext; `keyringSecret` lives exclusively inside the caller's OAuth token.
// Zero Node built-ins (runs in Cloudflare Workers & Node).

import {
  decryptEnvelope,
  deriveAuthToken,
  encryptEnvelope,
  generateShareKey,
} from "../src/syncCrypto.ts";
import type { RelayEnv } from "./index.ts";

export const MAX_KEYRING_TRIPS = 50;
const KEYRING_ID_BYTES = 24;
const KEYRING_DO_PREFIX = "keyring:";
const INTERNAL_KEYRING_GET_URL = "https://mailbox.internal/internal/keyring/get";
const INTERNAL_KEYRING_PUT_URL = "https://mailbox.internal/internal/keyring/put";

export interface KeyringTripEntry {
  tripId: string;
  shareKey: string;
  ownerToken?: string;
  addedAt: string;
}

export interface KeyringDocument {
  version: 1;
  trips: KeyringTripEntry[];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 1) {
    binary += String.fromCharCode(bytes[index]);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function keyringDoName(keyringId: string): string {
  return `${KEYRING_DO_PREFIX}${keyringId}`;
}

export function generateKeyringCredentials(): { keyringId: string; keyringSecret: string } {
  const idBytes = new Uint8Array(KEYRING_ID_BYTES);
  crypto.getRandomValues(idBytes);
  return {
    keyringId: bytesToBase64Url(idBytes),
    keyringSecret: generateShareKey(),
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseKeyringDocument(raw: unknown): KeyringDocument | null {
  if (!isPlainRecord(raw) || raw.version !== 1 || !Array.isArray(raw.trips)) {
    return null;
  }
  const trips: KeyringTripEntry[] = [];
  const seen = new Set<string>();
  for (const item of raw.trips) {
    if (
      !isPlainRecord(item) ||
      typeof item.tripId !== "string" ||
      item.tripId.length === 0 ||
      typeof item.shareKey !== "string" ||
      item.shareKey.length === 0 ||
      typeof item.addedAt !== "string" ||
      seen.has(item.tripId)
    ) {
      continue;
    }
    seen.add(item.tripId);
    const ownerToken =
      typeof item.ownerToken === "string" && item.ownerToken.length > 0
        ? item.ownerToken
        : undefined;
    trips.push({
      tripId: item.tripId,
      shareKey: item.shareKey,
      ...(ownerToken === undefined ? {} : { ownerToken }),
      addedAt: item.addedAt,
    });
    if (trips.length >= MAX_KEYRING_TRIPS) {
      break;
    }
  }
  return { version: 1, trips };
}

export function upsertKeyringTrip(doc: KeyringDocument, entry: KeyringTripEntry): KeyringDocument {
  const filtered = doc.trips.filter((candidate) => candidate.tripId !== entry.tripId);
  if (filtered.length >= MAX_KEYRING_TRIPS) {
    throw new Error(
      `This Waybook connection already holds the maximum of ${MAX_KEYRING_TRIPS} trips. Disconnect an old trip with waybook_disable_sync first.`,
    );
  }
  return {
    version: 1,
    trips: [...filtered, entry],
  };
}

export function removeKeyringTrip(doc: KeyringDocument, tripId: string): KeyringDocument {
  return {
    version: 1,
    trips: doc.trips.filter((candidate) => candidate.tripId !== tripId),
  };
}

// Reads and decrypts the keyring document for a caller. Returns null if unauthorized/missing.
export async function readKeyring(
  env: RelayEnv,
  keyringId: string,
  keyringSecret: string,
): Promise<KeyringDocument | null> {
  const doName = keyringDoName(keyringId);
  const authToken = await deriveAuthToken(keyringSecret);
  const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(doName));
  const response = await stub.fetch(
    new Request(INTERNAL_KEYRING_GET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authToken }),
    }),
  );
  if (!response.ok) {
    return null;
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  if (!isPlainRecord(payload)) {
    return null;
  }
  const ciphertext = payload.ciphertext;
  if (typeof ciphertext !== "string" || ciphertext.length === 0) {
    return { version: 1, trips: [] };
  }
  try {
    const plaintext = await decryptEnvelope(keyringSecret, ciphertext, doName);
    return parseKeyringDocument(JSON.parse(plaintext));
  } catch {
    return null;
  }
}

// Encrypts and persists the keyring document in its isolated DO instance.
export async function writeKeyring(
  env: RelayEnv,
  keyringId: string,
  keyringSecret: string,
  doc: KeyringDocument,
): Promise<void> {
  const doName = keyringDoName(keyringId);
  const authToken = await deriveAuthToken(keyringSecret);
  const ciphertext = await encryptEnvelope(keyringSecret, JSON.stringify(doc), doName);
  const stub = env.TRIP_MAILBOX.get(env.TRIP_MAILBOX.idFromName(doName));
  const response = await stub.fetch(
    new Request(INTERNAL_KEYRING_PUT_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ authToken, ciphertext }),
    }),
  );
  if (!response.ok) {
    throw new Error(`Failed to persist encrypted keyring (${response.status})`);
  }
}
