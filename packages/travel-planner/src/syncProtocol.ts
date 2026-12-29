// Pure protocol v1 frame definitions and runtime validators shared by browser clients and the relay server.

export const SYNC_PROTOCOL_VERSION = 1;
// Clients open <relay>/ws/<roomId>; the relay routes on the same prefix.
export const RELAY_WS_PATH_PREFIX = "/ws/";
export const MAX_CIPHERTEXT_CHARS = 240_000;
export const MAX_EPHEMERAL_CHARS = 4_096;
export const ROOM_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
export const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const AUTH_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
export const OWNER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const WRITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const WRITE_TOKEN_HASH_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export const WS_CLOSE_CODE_REVOKED = 4001;
export const WS_CLOSE_REASON_REVOKED = "Room revoked";

export const RELAY_ERROR_UNAUTHORIZED = "UNAUTHORIZED";
export const RELAY_ERROR_FORBIDDEN = "forbidden";
export const RELAY_ERROR_RATE_LIMITED = "RATE_LIMITED";
export const RELAY_ERROR_ROOM_FULL = "ROOM_FULL";
export const RELAY_ERROR_COMPACT_REJECTED = "COMPACT_REJECTED";
export const RELAY_ERROR_MAILBOX_FULL = "MAILBOX_FULL";

export type SyncRole = "editor" | "viewer";

const MAX_LOCAL_ID_CHARS = 128;

export type ClientFrame =
  | {
      type: "hello";
      protocol: 1;
      clientId: string;
      lastSeq: number;
      authToken?: string;
      ownerToken?: string;
      writeToken?: string;
      writeTokenHash?: string;
    }
  | {
      type: "push";
      clientId: string;
      localId: string;
      ciphertext: string;
      authToken?: string;
    }
  | {
      type: "compact";
      clientId: string;
      snapshotSeq: number;
      ciphertext: string;
      authToken?: string;
    }
  | { type: "ephemeral"; clientId: string; ciphertext: string }
  | { type: "revoke"; clientId: string; authToken: string; ownerToken?: string }
  | { type: "ping" };

export interface RelayMessageItem {
  seq: number;
  clientId: string;
  ciphertext: string;
  createdAt: number;
}

export type ServerFrame =
  | {
      type: "sync";
      protocol: 1;
      latestSeq: number;
      snapshot?: { seq: number; ciphertext: string };
      items: RelayMessageItem[];
      peerCount: number;
      role?: SyncRole;
    }
  | { type: "event"; item: RelayMessageItem }
  | { type: "ephemeral"; clientId: string; ciphertext: string }
  | { type: "ack"; localId: string; seq: number; createdAt: number }
  | { type: "compacted"; snapshotSeq: number }
  | { type: "revoked" }
  | { type: "peers"; count: number }
  | { type: "pong" }
  | { type: "error"; code: string; message: string };

// Checks that a parsed JSON value is a non-null, non-array object.
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Checks for a non-negative safe integer used by sequence numbers and counts.
function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// Checks for a non-negative finite timestamp value.
function isTimestamp(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Checks a client identifier against the protocol pattern.
function isClientId(value: unknown): value is string {
  return typeof value === "string" && CLIENT_ID_PATTERN.test(value);
}

// Checks a non-empty local message identifier bounded in length.
function isLocalId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_LOCAL_ID_CHARS;
}

// Checks a non-empty ciphertext within the relay's maximum frame budget.
function isCiphertext(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_CIPHERTEXT_CHARS;
}

// Checks a non-empty ephemeral ciphertext within the ephemeral frame budget.
function isEphemeralCiphertext(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_EPHEMERAL_CHARS;
}

// Checks an optional sync role field.
function parseOptionalRole(value: unknown): SyncRole | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return value === "editor" || value === "viewer" ? value : null;
}

// Reads an optional write token, returning undefined when absent and null when malformed.
function parseOptionalWriteToken(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return typeof value === "string" && WRITE_TOKEN_PATTERN.test(value) ? value : null;
}

// Reads an optional write token hash, returning undefined when absent and null when malformed.
function parseOptionalWriteTokenHash(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return typeof value === "string" && WRITE_TOKEN_HASH_PATTERN.test(value) ? value : null;
}

// Validates a relay message item, returning a normalized copy or null.
function parseRelayMessageItem(value: unknown): RelayMessageItem | null {
  if (!isRecord(value)) {
    return null;
  }

  if (!isNonNegativeInteger(value.seq)) {
    return null;
  }

  if (!isClientId(value.clientId)) {
    return null;
  }

  if (!isCiphertext(value.ciphertext)) {
    return null;
  }

  if (!isTimestamp(value.createdAt)) {
    return null;
  }

  return {
    seq: value.seq,
    clientId: value.clientId,
    ciphertext: value.ciphertext,
    createdAt: value.createdAt,
  };
}

// Returns true when the room identifier is a valid 16-64 character base64url token.
export function isValidRoomId(roomId: string): boolean {
  return typeof roomId === "string" && ROOM_ID_PATTERN.test(roomId);
}

// Returns true when an auth token matches the 16-128 character base64url pattern.
export function isValidAuthToken(authToken: string): boolean {
  return typeof authToken === "string" && AUTH_TOKEN_PATTERN.test(authToken);
}

// Returns true when an owner token matches the 16-128 character base64url pattern.
export function isValidOwnerToken(ownerToken: string): boolean {
  return typeof ownerToken === "string" && OWNER_TOKEN_PATTERN.test(ownerToken);
}

// Reads an optional auth token, returning undefined when absent and null when malformed.
function parseOptionalAuthToken(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return typeof value === "string" && AUTH_TOKEN_PATTERN.test(value) ? value : null;
}

// Reads an optional owner token, returning undefined when absent and null when malformed.
function parseOptionalOwnerToken(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return typeof value === "string" && OWNER_TOKEN_PATTERN.test(value) ? value : null;
}

// Parses and validates a client-to-relay frame, returning null for malformed, unknown, or oversized frames.
export function parseClientFrame(raw: string): ClientFrame | null {
  if (typeof raw !== "string") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  if (parsed.type === "ping") {
    return { type: "ping" };
  }

  if (parsed.type === "hello") {
    if (parsed.protocol !== SYNC_PROTOCOL_VERSION) {
      return null;
    }

    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (!isNonNegativeInteger(parsed.lastSeq)) {
      return null;
    }

    const authToken = parseOptionalAuthToken(parsed.authToken);
    if (authToken === null) {
      return null;
    }

    const ownerToken = parseOptionalOwnerToken(parsed.ownerToken);
    if (ownerToken === null) {
      return null;
    }

    const writeToken = parseOptionalWriteToken(parsed.writeToken);
    if (writeToken === null) {
      return null;
    }

    const writeTokenHash = parseOptionalWriteTokenHash(parsed.writeTokenHash);
    if (writeTokenHash === null) {
      return null;
    }

    return {
      type: "hello",
      protocol: SYNC_PROTOCOL_VERSION,
      clientId: parsed.clientId,
      lastSeq: parsed.lastSeq,
      ...(authToken === undefined ? {} : { authToken }),
      ...(ownerToken === undefined ? {} : { ownerToken }),
      ...(writeToken === undefined ? {} : { writeToken }),
      ...(writeTokenHash === undefined ? {} : { writeTokenHash }),
    };
  }

  if (parsed.type === "push") {
    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (!isLocalId(parsed.localId)) {
      return null;
    }

    if (!isCiphertext(parsed.ciphertext)) {
      return null;
    }

    const authToken = parseOptionalAuthToken(parsed.authToken);
    if (authToken === null) {
      return null;
    }

    return {
      type: "push",
      clientId: parsed.clientId,
      localId: parsed.localId,
      ciphertext: parsed.ciphertext,
      ...(authToken === undefined ? {} : { authToken }),
    };
  }

  if (parsed.type === "compact") {
    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (!isNonNegativeInteger(parsed.snapshotSeq)) {
      return null;
    }

    if (!isCiphertext(parsed.ciphertext)) {
      return null;
    }

    const authToken = parseOptionalAuthToken(parsed.authToken);
    if (authToken === null) {
      return null;
    }

    return {
      type: "compact",
      clientId: parsed.clientId,
      snapshotSeq: parsed.snapshotSeq,
      ciphertext: parsed.ciphertext,
      ...(authToken === undefined ? {} : { authToken }),
    };
  }

  if (parsed.type === "ephemeral") {
    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (!isEphemeralCiphertext(parsed.ciphertext)) {
      return null;
    }

    return {
      type: "ephemeral",
      clientId: parsed.clientId,
      ciphertext: parsed.ciphertext,
    };
  }

  if (parsed.type === "revoke") {
    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (typeof parsed.authToken !== "string" || !AUTH_TOKEN_PATTERN.test(parsed.authToken)) {
      return null;
    }

    const ownerToken = parseOptionalOwnerToken(parsed.ownerToken);
    if (ownerToken === null) {
      return null;
    }

    return {
      type: "revoke",
      clientId: parsed.clientId,
      authToken: parsed.authToken,
      ...(ownerToken === undefined ? {} : { ownerToken }),
    };
  }

  return null;
}

// Parses and validates a relay-to-client frame, returning null for malformed, unknown, or oversized frames.
export function parseServerFrame(raw: string): ServerFrame | null {
  if (typeof raw !== "string") {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) {
    return null;
  }

  if (parsed.type === "pong") {
    return { type: "pong" };
  }

  if (parsed.type === "revoked") {
    return { type: "revoked" };
  }

  if (parsed.type === "sync") {
    if (parsed.protocol !== SYNC_PROTOCOL_VERSION) {
      return null;
    }

    if (!isNonNegativeInteger(parsed.latestSeq)) {
      return null;
    }

    if (!isNonNegativeInteger(parsed.peerCount)) {
      return null;
    }

    if (!Array.isArray(parsed.items)) {
      return null;
    }

    const items: RelayMessageItem[] = [];
    for (const rawItem of parsed.items) {
      const item = parseRelayMessageItem(rawItem);
      if (item === null) {
        return null;
      }

      items.push(item);
    }

    let snapshot: { seq: number; ciphertext: string } | undefined;
    if (parsed.snapshot !== undefined) {
      if (!isRecord(parsed.snapshot)) {
        return null;
      }

      if (!isNonNegativeInteger(parsed.snapshot.seq)) {
        return null;
      }

      if (!isCiphertext(parsed.snapshot.ciphertext)) {
        return null;
      }

      snapshot = {
        seq: parsed.snapshot.seq,
        ciphertext: parsed.snapshot.ciphertext,
      };
    }

    const role = parseOptionalRole(parsed.role);
    if (role === null) {
      return null;
    }

    if (snapshot === undefined) {
      return {
        type: "sync",
        protocol: SYNC_PROTOCOL_VERSION,
        latestSeq: parsed.latestSeq,
        items,
        peerCount: parsed.peerCount,
        ...(role === undefined ? {} : { role }),
      };
    }

    return {
      type: "sync",
      protocol: SYNC_PROTOCOL_VERSION,
      latestSeq: parsed.latestSeq,
      snapshot,
      items,
      peerCount: parsed.peerCount,
      ...(role === undefined ? {} : { role }),
    };
  }

  if (parsed.type === "ephemeral") {
    if (!isClientId(parsed.clientId)) {
      return null;
    }

    if (!isEphemeralCiphertext(parsed.ciphertext)) {
      return null;
    }

    return {
      type: "ephemeral",
      clientId: parsed.clientId,
      ciphertext: parsed.ciphertext,
    };
  }

  if (parsed.type === "event") {
    const item = parseRelayMessageItem(parsed.item);
    if (item === null) {
      return null;
    }

    return { type: "event", item };
  }

  if (parsed.type === "ack") {
    if (!isLocalId(parsed.localId)) {
      return null;
    }

    if (!isNonNegativeInteger(parsed.seq)) {
      return null;
    }

    if (!isTimestamp(parsed.createdAt)) {
      return null;
    }

    return {
      type: "ack",
      localId: parsed.localId,
      seq: parsed.seq,
      createdAt: parsed.createdAt,
    };
  }

  if (parsed.type === "compacted") {
    if (!isNonNegativeInteger(parsed.snapshotSeq)) {
      return null;
    }

    return { type: "compacted", snapshotSeq: parsed.snapshotSeq };
  }

  if (parsed.type === "peers") {
    if (!isNonNegativeInteger(parsed.count)) {
      return null;
    }

    return { type: "peers", count: parsed.count };
  }

  if (parsed.type === "error") {
    if (typeof parsed.code !== "string" || parsed.code.length === 0) {
      return null;
    }

    if (typeof parsed.message !== "string") {
      return null;
    }

    return { type: "error", code: parsed.code, message: parsed.message };
  }

  return null;
}
