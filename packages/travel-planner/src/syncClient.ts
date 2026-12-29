// Blind mailbox WebSocket client: encrypts and compresses locally, keeps a
// durable outbox, authenticates room actions with a derived token, and never
// sends the share key.

import {
  compressPlaintext,
  decompressPlaintext,
  decryptEnvelope,
  deriveAuthToken,
  deriveRoomId,
  encryptEnvelope,
} from "./syncCrypto.ts";
import {
  MAX_CIPHERTEXT_CHARS,
  MAX_EPHEMERAL_CHARS,
  RELAY_ERROR_COMPACT_REJECTED,
  RELAY_ERROR_FORBIDDEN,
  RELAY_WS_PATH_PREFIX,
  SYNC_PROTOCOL_VERSION,
  WS_CLOSE_CODE_REVOKED,
  parseServerFrame,
  type ClientFrame,
  type RelayMessageItem,
  type ServerFrame,
  type SyncRole,
} from "./syncProtocol.ts";

const TOO_LARGE_ERROR = "This change is too large to sync";
export const ROOM_REVOKED_ERROR = "Sharing was stopped by the owner";
const SOCKET_OPEN_STATE = 1;
const SOCKET_CONNECTING_STATE = 0;
const RECONNECT_INITIAL_DELAY_MS = 1_000;
const RECONNECT_BACKOFF_FACTOR = 2;
const RECONNECT_MAX_DELAY_MS = 30_000;
// A dead connection often closes without an event: the device slept or changed
// network. Pings find out, and a missing reply forces a new connection.
const HEARTBEAT_INTERVAL_MS = 25_000;
const REPLY_TIMEOUT_MS = 10_000;
const WAKE_REPLY_TIMEOUT_MS = 3_000;
const MAX_BUFFERED_EVENTS = 1_000;
const EMPTY_ERROR = "";
const EMPTY_TIMESTAMP = "";

type SyncConnectionState = "local" | "connecting" | "synced" | "offline" | "error";

export interface SyncStatus {
  state: SyncConnectionState;
  peerCount: number;
  pendingCount: number;
  lastSeq: number;
  lastSyncedAt: string;
  error: string;
  revoked?: boolean;
  role?: SyncRole;
}

export interface OutboxItem {
  localId: string;
  ciphertext: string;
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

interface SyncTiming {
  heartbeatIntervalMs: number;
  replyTimeoutMs: number;
  wakeReplyTimeoutMs: number;
}

export interface BlindSyncClientOptions {
  timing?: SyncTiming;
  relayUrl: string;
  shareKey: string;
  ownerToken?: string;
  writeToken?: string;
  writeTokenHash?: string;
  clientId: string;
  lastSeq?: number;
  outbox?: OutboxItem[];
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  createSocket?: (url: string) => WebSocketLike;
  onPlaintext: (
    plaintext: string,
    meta: { seq: number; clientId: string; createdAt: number },
  ) => void;
  onSnapshot?: (plaintext: string, seq: number) => void;
  // Reports decrypted ephemeral presence/whisper frames (never persisted on the relay).
  onEphemeral?: (plaintext: string, meta: { clientId: string }) => void;
  // Reports the relay position given to one of this client's own pushes.
  onAck?: (localId: string, seq: number) => void;
  // Reports when the relay confirms a compaction initiated by this client.
  onCompactConfirmed?: (snapshotSeq: number) => void;
  // Reports permanent room revocation (server revoked frame or close code 4001).
  onRevoked?: () => void;
  onStatus?: (status: SyncStatus) => void;
  onOutboxChange?: (items: OutboxItem[]) => void;
}

export interface BlindSyncClient {
  connect(): Promise<void>;
  // Checks the connection now, for a device that may have slept or roamed.
  wake(): void;
  disconnect(): void;
  reconnectNow(): void;
  push(plaintext: string): Promise<string>;
  // Sends an encrypted ephemeral frame (cursor/whisper/hover) when peerCount >= 2.
  sendEphemeral(plaintext: string): Promise<boolean>;
  compact(snapshotSeq: number, plaintext: string): Promise<boolean>;
  revoke(): Promise<boolean>;
  getStatus(): SyncStatus;
  getOutbox(): OutboxItem[];
}

// Creates the browser WebSocket behind the injectable interface so tests can supply a fake duplex.
function defaultCreateSocket(url: string): WebSocketLike {
  if (typeof WebSocket === "undefined") {
    throw new Error("WebSocket is not available in this environment");
  }

  return new WebSocket(url) as unknown as WebSocketLike;
}

// Builds the relay URL. Only the derived room identifier appears in the path.
function buildSocketUrl(relayUrl: string, roomId: string): string {
  return new URL(`${RELAY_WS_PATH_PREFIX}${roomId}`, relayUrl).toString();
}

// Extracts a readable message from unknown thrown values and browser error events.
function errorMessageFrom(value: unknown): string {
  if (value instanceof Error) {
    return value.message;
  }

  if (typeof value === "object" && value !== null && "message" in value) {
    const message = (value as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }

  return "Connection failed";
}

// Extracts a numeric WebSocket close code when present.
function closeCodeFrom(event: unknown): number | undefined {
  if (typeof event === "object" && event !== null && "code" in event) {
    const code = (event as { code?: unknown }).code;
    return typeof code === "number" ? code : undefined;
  }

  return undefined;
}

// Converts an incoming WebSocket payload into text for the protocol parser.
async function readSocketText(data: unknown): Promise<string | null> {
  if (typeof data === "string") {
    return data;
  }

  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(data));
  }

  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  }

  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return data.text();
  }

  return null;
}

// Generates a URL-safe local message identifier that stays within the protocol's 128-character limit.
function createLocalId(): string {
  const uuid = crypto.randomUUID();
  return `local-${uuid}`;
}

// Constructs the stateful client while keeping all keys out of the socket URL and wire frames.
export function createBlindSyncClient(options: BlindSyncClientOptions): BlindSyncClient {
  const outbox: OutboxItem[] = [...(options.outbox ?? [])];
  const roomIdPromise = deriveRoomId(options.shareKey);
  const authTokenPromise = deriveAuthToken(options.shareKey);
  const timing: SyncTiming = options.timing ?? {
    heartbeatIntervalMs: options.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS,
    replyTimeoutMs: options.heartbeatTimeoutMs ?? REPLY_TIMEOUT_MS,
    wakeReplyTimeoutMs: WAKE_REPLY_TIMEOUT_MS,
  };

  let socket: WebSocketLike | null = null;
  let cachedAuthToken: string | null = null;
  let hasSynced = false;
  let bufferedEvents: RelayMessageItem[] = [];
  let pendingCompactSeq: number | null = null;
  let manuallyDisconnected = false;
  let permanentlyRevoked = false;
  let revokedNotified = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let heartbeatTimer: ReturnType<typeof setTimeout> | null = null;
  let replyTimer: ReturnType<typeof setTimeout> | null = null;
  let processingChain: Promise<void> = Promise.resolve();
  let status: SyncStatus = {
    state: "local",
    peerCount: 0,
    pendingCount: outbox.length,
    lastSeq: options.lastSeq ?? 0,
    lastSyncedAt: EMPTY_TIMESTAMP,
    error: EMPTY_ERROR,
  };

  // Emits a cloned snapshot of the status so callers cannot mutate internal state.
  function updateStatus(patch: Partial<SyncStatus> = {}): void {
    status = {
      ...status,
      ...patch,
      pendingCount: outbox.length,
    };
    options.onStatus?.({ ...status });
  }

  // Emits a cloned outbox list so callers cannot mutate the pending queue.
  function emitOutbox(): void {
    options.onOutboxChange?.(outbox.map((item) => ({ ...item })));
  }

  // Cancels any pending reconnect backoff timer.
  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  // Clears both periodic ping and pending reply timeout timers.
  function clearLivenessTimers(): void {
    if (heartbeatTimer !== null) {
      clearTimeout(heartbeatTimer);
      heartbeatTimer = null;
    }

    if (replyTimer !== null) {
      clearTimeout(replyTimer);
      replyTimer = null;
    }
  }

  // Detaches and closes the current socket so late events cannot reach it.
  function discardSocket(): void {
    clearLivenessTimers();
    const target = socket;
    socket = null;
    hasSynced = false;
    bufferedEvents = [];
    if (target === null) {
      return;
    }

    target.onopen = null;
    target.onmessage = null;
    target.onclose = null;
    target.onerror = null;
    target.close();
  }

  // Marks the room permanently revoked and halts all reconnect attempts.
  function markRevoked(): void {
    if (permanentlyRevoked) {
      return;
    }

    permanentlyRevoked = true;
    manuallyDisconnected = true;
    pendingCompactSeq = null;
    clearReconnectTimer();
    discardSocket();
    updateStatus({
      state: "error",
      revoked: true,
      peerCount: 0,
      error: ROOM_REVOKED_ERROR,
    });
    if (!revokedNotified) {
      revokedNotified = true;
      options.onRevoked?.();
    }
  }

  // Replaces the connection unless the relay sends any frame in time. An
  // earlier deadline stays in force, so repeated sends cannot postpone it.
  function expectReply(timeoutMs: number): void {
    if (replyTimer !== null) {
      return;
    }

    replyTimer = setTimeout(() => {
      replyTimer = null;
      if (socket === null || manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      discardSocket();
      updateStatus({ state: "offline", peerCount: 0, error: "Connection timed out" });
      scheduleReconnect();
    }, timeoutMs);
  }

  // Records that the relay is reachable and schedules the next check.
  function markAlive(target: WebSocketLike): void {
    clearLivenessTimers();
    if (timing.heartbeatIntervalMs <= 0) {
      return;
    }

    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null;
      if (socket !== target || manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      if (!sendFrame(target, { type: "ping" })) {
        return;
      }

      expectReply(timing.replyTimeoutMs);
    }, timing.heartbeatIntervalMs);
  }

  // Sends a validated client frame when the socket is open, returning whether it was written.
  function sendFrame(target: WebSocketLike, frame: ClientFrame): boolean {
    if (target.readyState !== SOCKET_OPEN_STATE) {
      return false;
    }

    target.send(JSON.stringify(frame));
    return true;
  }

  // Sends a hello handshake frame with auth token, optional owner token, and optional write capability.
  function sendHello(target: WebSocketLike, authToken: string): boolean {
    hasSynced = false;
    bufferedEvents = [];
    return sendFrame(target, {
      type: "hello",
      protocol: SYNC_PROTOCOL_VERSION,
      clientId: options.clientId,
      lastSeq: status.lastSeq,
      authToken,
      ...(options.ownerToken === undefined ? {} : { ownerToken: options.ownerToken }),
      ...(options.writeToken === undefined ? {} : { writeToken: options.writeToken }),
      ...(options.writeTokenHash === undefined ? {} : { writeTokenHash: options.writeTokenHash }),
    });
  }

  // Sends one outbox item as a blinded push frame; the relay never sees plaintext.
  function sendOutboxItem(target: WebSocketLike, item: OutboxItem): boolean {
    return sendFrame(target, {
      type: "push",
      clientId: options.clientId,
      localId: item.localId,
      ciphertext: item.ciphertext,
      ...(cachedAuthToken === null ? {} : { authToken: cachedAuthToken }),
    });
  }

  // Flushes every unacked outbox item in order once the relay reports sync readiness.
  function flushOutbox(target: WebSocketLike): void {
    for (const item of outbox) {
      const sent = sendOutboxItem(target, item);
      if (!sent) {
        return;
      }
    }
  }

  // Decrypts and decompresses a relay payload.
  async function openEnvelope(roomId: string, ciphertext: string): Promise<string> {
    const decrypted = await decryptEnvelope(options.shareKey, ciphertext, roomId);
    return decompressPlaintext(decrypted);
  }

  // Decrypts a relay item locally and forwards plaintext to the app callback exactly once.
  async function handleRelayItem(roomId: string, item: RelayMessageItem): Promise<void> {
    if (item.seq <= status.lastSeq) {
      return;
    }

    // Catch-up can return an own push whose ack was lost. Drop the push from the
    // outbox so the flush after catch-up does not send the push twice.
    const sentIndex = outbox.findIndex((queued) => queued.ciphertext === item.ciphertext);
    if (sentIndex >= 0) {
      outbox.splice(sentIndex, 1);
      emitOutbox();
    }

    let plaintext: string;
    try {
      plaintext = await openEnvelope(roomId, item.ciphertext);
    } catch (error) {
      updateStatus({ error: errorMessageFrom(error) });
      return;
    }

    status = {
      ...status,
      lastSeq: item.seq,
      lastSyncedAt: new Date().toISOString(),
      error: EMPTY_ERROR,
    };
    options.onPlaintext(plaintext, {
      seq: item.seq,
      clientId: item.clientId,
      createdAt: item.createdAt,
    });
    updateStatus();
  }

  // Applies a sync frame: optional snapshot, catch-up items, buffered pre-sync events, then outbox flush.
  async function handleSyncFrame(
    target: WebSocketLike,
    roomId: string,
    frame: Extract<ServerFrame, { type: "sync" }>,
  ): Promise<void> {
    if (frame.snapshot !== undefined && frame.snapshot.seq > status.lastSeq) {
      try {
        const plaintext = await openEnvelope(roomId, frame.snapshot.ciphertext);
        status = {
          ...status,
          lastSeq: frame.snapshot.seq,
          lastSyncedAt: new Date().toISOString(),
          error: EMPTY_ERROR,
        };
        options.onSnapshot?.(plaintext, frame.snapshot.seq);
      } catch (error) {
        updateStatus({ error: errorMessageFrom(error) });
      }
    }

    for (const item of frame.items) {
      await handleRelayItem(roomId, item);
    }

    // Drain any event frames buffered before sync completed, in relay sequence order.
    if (bufferedEvents.length > 0) {
      const pending = bufferedEvents.sort((left, right) => left.seq - right.seq);
      bufferedEvents = [];
      for (const item of pending) {
        await handleRelayItem(roomId, item);
      }
    }

    const nextSeq = Math.max(status.lastSeq, frame.latestSeq);
    hasSynced = true;
    const role = frame.role;
    status = {
      ...status,
      state: "synced",
      peerCount: frame.peerCount,
      lastSeq: nextSeq,
      lastSyncedAt: new Date().toISOString(),
      error: EMPTY_ERROR,
      ...(role === undefined ? {} : { role }),
    };
    updateStatus();
    if (role !== "viewer") {
      flushOutbox(target);
    }
  }

  // Removes an acknowledged item from the durable outbox and advances the cursor.
  function handleAckFrame(localId: string, seq: number): void {
    const index = outbox.findIndex((item) => item.localId === localId);
    if (index >= 0) {
      outbox.splice(index, 1);
      emitOutbox();
    }

    status = {
      ...status,
      lastSeq: Math.max(status.lastSeq, seq),
      lastSyncedAt: new Date().toISOString(),
      error: EMPTY_ERROR,
    };
    options.onAck?.(localId, seq);
    updateStatus();
  }

  // Handles relay compaction confirmations without jumping a lagging client's cursor.
  function handleCompactedFrame(target: WebSocketLike, snapshotSeq: number): void {
    if (
      pendingCompactSeq !== null &&
      snapshotSeq >= pendingCompactSeq &&
      snapshotSeq <= status.lastSeq
    ) {
      const confirmed = pendingCompactSeq;
      pendingCompactSeq = null;
      options.onCompactConfirmed?.(snapshotSeq === confirmed ? snapshotSeq : confirmed);
    }

    if (snapshotSeq > status.lastSeq) {
      // Never blindly jump lastSeq past ops we have not applied: request a fresh sync.
      if (cachedAuthToken !== null) {
        sendHello(target, cachedAuthToken);
      }
      return;
    }

    updateStatus({
      lastSyncedAt: new Date().toISOString(),
      error: EMPTY_ERROR,
    });
  }

  // Dispatches one parsed server frame; only the active socket may mutate state.
  async function handleServerFrame(
    target: WebSocketLike,
    roomId: string,
    frame: ServerFrame,
  ): Promise<void> {
    if (socket !== target) {
      return;
    }

    switch (frame.type) {
      case "sync":
        await handleSyncFrame(target, roomId, frame);
        return;
      case "event":
        // Buffer events that arrive before hello/sync completes so cursors never jump ahead.
        if (!hasSynced) {
          if (bufferedEvents.length < MAX_BUFFERED_EVENTS) {
            bufferedEvents.push(frame.item);
          }
          return;
        }

        await handleRelayItem(roomId, frame.item);
        return;
      case "ephemeral":
        if (frame.clientId === options.clientId || options.onEphemeral === undefined) {
          return;
        }
        try {
          const plaintext = await decryptEnvelope(options.shareKey, frame.ciphertext, roomId);
          options.onEphemeral(plaintext, { clientId: frame.clientId });
        } catch {
          // Silently ignore undecryptable ephemeral frames.
        }
        return;
      case "ack":
        handleAckFrame(frame.localId, frame.seq);
        return;
      case "compacted":
        handleCompactedFrame(target, frame.snapshotSeq);
        return;
      case "revoked":
        markRevoked();
        return;
      case "peers":
        updateStatus({ peerCount: frame.count });
        return;
      case "error":
        // Another device compacted first, so the room already has a snapshot.
        if (frame.code === RELAY_ERROR_COMPACT_REJECTED) {
          pendingCompactSeq = null;
          return;
        }

        if (frame.code === RELAY_ERROR_FORBIDDEN) {
          updateStatus({
            state: "error",
            role: "viewer",
            error: `${frame.code}: ${frame.message}`,
          });
          return;
        }

        updateStatus({
          state: "error",
          error: `${frame.code}: ${frame.message}`,
        });
        return;
      case "pong":
        return;
    }
  }

  // Serializes incoming frame handling so async decryption preserves relay ordering.
  function enqueueIncoming(target: WebSocketLike, roomId: string, raw: string): void {
    processingChain = processingChain
      .then(async () => {
        const frame = parseServerFrame(raw);
        if (frame === null) {
          return;
        }

        await handleServerFrame(target, roomId, frame);
      })
      .catch((error: unknown) => {
        updateStatus({ error: errorMessageFrom(error) });
      });
  }

  // Schedules a jittered exponential-backoff reconnect while not disconnected or revoked.
  function scheduleReconnect(): void {
    if (manuallyDisconnected || permanentlyRevoked || reconnectTimer !== null) {
      return;
    }

    const baseDelay = Math.min(
      RECONNECT_INITIAL_DELAY_MS * RECONNECT_BACKOFF_FACTOR ** reconnectAttempt,
      RECONNECT_MAX_DELAY_MS,
    );
    const delay = Math.round(baseDelay * (0.5 + Math.random() * 0.5));
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      void openSocket().catch((error: unknown) => {
        updateStatus({ state: "error", error: errorMessageFrom(error) });
        scheduleReconnect();
      });
    }, delay);
  }

  // Wires socket lifecycle callbacks for a freshly created connection.
  function attachSocketHandlers(target: WebSocketLike, roomId: string, authToken: string): void {
    target.onopen = () => {
      if (socket !== target || manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      reconnectAttempt = 0;
      sendHello(target, authToken);
      expectReply(timing.replyTimeoutMs);
    };

    target.onmessage = (event) => {
      if (socket !== target) {
        return;
      }

      markAlive(target);
      void readSocketText(event.data).then((raw) => {
        if (raw === null || socket !== target) {
          return;
        }

        enqueueIncoming(target, roomId, raw);
      });
    };

    target.onerror = (event) => {
      if (socket !== target || manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      updateStatus({ state: "error", error: errorMessageFrom(event) });
    };

    target.onclose = (event) => {
      if (socket !== target) {
        return;
      }

      discardSocket();

      if (closeCodeFrom(event) === WS_CLOSE_CODE_REVOKED) {
        markRevoked();
        return;
      }

      if (manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      updateStatus({ state: "offline", peerCount: 0 });
      scheduleReconnect();
    };
  }

  // Establishes one socket attempt after the derived room id and auth token are ready.
  async function openSocket(): Promise<void> {
    const [roomId, authToken] = await Promise.all([roomIdPromise, authTokenPromise]);
    cachedAuthToken = authToken;

    // Checked after the await, because a wake can overlap a reconnect.
    const hasLiveSocket =
      socket !== null &&
      (socket.readyState === SOCKET_CONNECTING_STATE || socket.readyState === SOCKET_OPEN_STATE);
    if (manuallyDisconnected || permanentlyRevoked || hasLiveSocket) {
      return;
    }

    const url = buildSocketUrl(options.relayUrl, roomId);
    updateStatus({ state: "connecting", error: EMPTY_ERROR });

    let nextSocket: WebSocketLike;
    try {
      const factory = options.createSocket ?? defaultCreateSocket;
      nextSocket = factory(url);
    } catch (error) {
      updateStatus({ state: "error", error: errorMessageFrom(error) });
      scheduleReconnect();
      return;
    }

    socket = nextSocket;
    hasSynced = false;
    bufferedEvents = [];
    attachSocketHandlers(nextSocket, roomId, authToken);

    // Covers both a connection that never opens and an unanswered hello.
    expectReply(timing.replyTimeoutMs);
  }

  return {
    async connect(): Promise<void> {
      if (permanentlyRevoked) {
        return;
      }

      manuallyDisconnected = false;
      await openSocket();
    },

    wake(): void {
      if (manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      if (socket?.readyState === SOCKET_OPEN_STATE) {
        // Replace any longer deadline: the user is waiting.
        clearLivenessTimers();
        sendFrame(socket, { type: "ping" });
        expectReply(timing.wakeReplyTimeoutMs);
        return;
      }

      // Skip the rest of a reconnect backoff.
      if (reconnectTimer !== null) {
        clearReconnectTimer();
        reconnectAttempt = 0;
        void openSocket().catch((error: unknown) => {
          updateStatus({ state: "error", error: errorMessageFrom(error) });
          scheduleReconnect();
        });
      }
    },

    disconnect(): void {
      manuallyDisconnected = true;
      pendingCompactSeq = null;
      clearReconnectTimer();
      discardSocket();

      if (!permanentlyRevoked) {
        updateStatus({ state: "local", peerCount: 0, error: EMPTY_ERROR });
      }
    },

    reconnectNow(): void {
      if (manuallyDisconnected || permanentlyRevoked) {
        return;
      }

      clearReconnectTimer();
      reconnectAttempt = 0;
      void openSocket().catch((error: unknown) => {
        updateStatus({ state: "error", error: errorMessageFrom(error) });
        scheduleReconnect();
      });
    },

    async push(plaintext: string): Promise<string> {
      const [roomId, authToken] = await Promise.all([roomIdPromise, authTokenPromise]);
      cachedAuthToken = authToken;
      const compressed = await compressPlaintext(plaintext);
      const ciphertext = await encryptEnvelope(options.shareKey, compressed, roomId);
      if (ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        throw new Error(TOO_LARGE_ERROR);
      }

      const item: OutboxItem = { localId: createLocalId(), ciphertext };
      outbox.push(item);
      emitOutbox();
      updateStatus();

      const activeSocket = socket;
      if (activeSocket !== null && hasSynced && status.state === "synced") {
        sendOutboxItem(activeSocket, item);
        expectReply(timing.replyTimeoutMs);
      }

      return item.localId;
    },

    async sendEphemeral(plaintext: string): Promise<boolean> {
      // Suppress outbound presence packets when alone so hibernated DOs are never woken.
      if (
        status.peerCount < 2 ||
        socket === null ||
        !hasSynced ||
        status.state !== "synced" ||
        socket.readyState !== SOCKET_OPEN_STATE
      ) {
        return false;
      }

      const roomId = await roomIdPromise;
      const ciphertext = await encryptEnvelope(options.shareKey, plaintext, roomId);
      if (ciphertext.length > MAX_EPHEMERAL_CHARS) {
        return false;
      }

      const activeSocket = socket;
      if (
        activeSocket === null ||
        !hasSynced ||
        status.state !== "synced" ||
        activeSocket.readyState !== SOCKET_OPEN_STATE
      ) {
        return false;
      }

      return sendFrame(activeSocket, {
        type: "ephemeral",
        clientId: options.clientId,
        ciphertext,
      });
    },

    async compact(snapshotSeq: number, plaintext: string): Promise<boolean> {
      const [roomId, authToken] = await Promise.all([roomIdPromise, authTokenPromise]);
      cachedAuthToken = authToken;
      const compressed = await compressPlaintext(plaintext);
      const ciphertext = await encryptEnvelope(options.shareKey, compressed, roomId);
      if (ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        throw new Error(TOO_LARGE_ERROR);
      }

      const activeSocket = socket;
      if (activeSocket === null || !hasSynced || status.state !== "synced") {
        return false;
      }

      const sent = sendFrame(activeSocket, {
        type: "compact",
        clientId: options.clientId,
        snapshotSeq,
        ciphertext,
        authToken,
      });
      if (sent) {
        pendingCompactSeq = snapshotSeq;
      }

      return sent;
    },

    async revoke(): Promise<boolean> {
      const authToken = await authTokenPromise;
      cachedAuthToken = authToken;
      const activeSocket = socket;
      if (activeSocket === null || activeSocket.readyState !== SOCKET_OPEN_STATE) {
        return false;
      }

      return sendFrame(activeSocket, {
        type: "revoke",
        clientId: options.clientId,
        authToken,
        ...(options.ownerToken === undefined ? {} : { ownerToken: options.ownerToken }),
      });
    },

    getStatus(): SyncStatus {
      return { ...status };
    },

    getOutbox(): OutboxItem[] {
      return outbox.map((item) => ({ ...item }));
    },
  };
}
