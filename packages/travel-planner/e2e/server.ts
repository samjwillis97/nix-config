// Local HTTPS static + WebSocket relay server for real-browser Waybook E2E tests.
// Serves dist/ and /ws/<roomId> on https://waybook.test:<port> so the browser hits
// the same-origin WSS flow used in production Cloudflare Workers.
//
// By default it runs the real TripMailbox Durable Object class over real node:sqlite.
// Set WAYBOOK_RELAY_URL (e.g. http://localhost:8791) to proxy /api/relay/* and /ws/*
// to an external Workers runtime such as `wrangler dev`.

import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";

import relayWorker, {
  CSP_HEADER_VALUE,
  TripMailbox,
  type RelayEnv,
  type SqlLike,
} from "../relay/index.ts";
import { RELAY_WS_PATH_PREFIX } from "../src/syncProtocol.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE_CONTINUATION = 0x0;
const OPCODE_TEXT = 0x1;
const OPCODE_CLOSE = 0x8;
const OPCODE_PING = 0x9;
const OPCODE_PONG = 0xa;
const E2E_HOSTNAME = "waybook.test";

const MIME_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

function createSql(): SqlLike {
  const database = new DatabaseSync(":memory:");
  return {
    exec: (query, ...bindings) => {
      const rows = database.prepare(query).all(...(bindings as SQLInputValue[])) as Array<
        Record<string, unknown>
      >;
      return { toArray: () => rows };
    },
  };
}

function acceptKey(clientKey: string): string {
  return createHash("sha1")
    .update(clientKey + WS_GUID)
    .digest("base64");
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(
  buffer: Buffer,
  onFrame: (opcode: number, payload: Buffer) => void,
): Buffer {
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let payloadLen = second & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) {
        break;
      }
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) {
        break;
      }
      const bigLen = buffer.readBigUInt64BE(cursor);
      if (bigLen > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new Error("WebSocket frame exceeds safe integer length");
      }
      payloadLen = Number(bigLen);
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) {
      break;
    }

    const payload = Buffer.from(buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen));
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] ^= mask[i & 3];
      }
    }

    offset = cursor + maskLen + payloadLen;
    onFrame(opcode, payload);
  }

  return buffer.subarray(offset);
}

class NodeWebSocket {
  readyState = 1;
  readonly #stream: Duplex;
  readonly #onClose: () => void;
  #closed = false;

  constructor(stream: Duplex, onClose: () => void) {
    this.#stream = stream;
    this.#onClose = onClose;
  }

  send(data: string): void {
    if (this.#closed || this.#stream.destroyed) {
      return;
    }
    this.#stream.write(encodeWsFrame(OPCODE_TEXT, Buffer.from(data, "utf8")));
  }

  pong(payload: Buffer): void {
    if (this.#closed || this.#stream.destroyed) {
      return;
    }
    this.#stream.write(encodeWsFrame(OPCODE_PONG, payload));
  }

  close(code = 1000, reason = ""): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.readyState = 3;
    if (!this.#stream.destroyed) {
      const reasonBytes = Buffer.from(reason, "utf8").subarray(0, 123);
      const payload = Buffer.alloc(2 + reasonBytes.length);
      payload.writeUInt16BE(code, 0);
      if (reasonBytes.length > 0) {
        reasonBytes.copy(payload, 2);
      }
      this.#stream.write(encodeWsFrame(OPCODE_CLOSE, payload));
      this.#stream.end();
    }
    this.#onClose();
  }

  markClosed(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.readyState = 3;
    this.#onClose();
  }
}

interface RoomRecord {
  mailbox: TripMailbox;
  sockets: Set<NodeWebSocket>;
}

function createRoomRegistry(): {
  get(roomId: string): RoomRecord;
  closeAll(): void;
} {
  const rooms = new Map<string, RoomRecord>();

  const env: RelayEnv = {
    TRIP_MAILBOX: {
      idFromName: (name) => ({ toString: () => name }),
      get: () => {
        throw new Error("Unused in direct WS upgrade bridge");
      },
    },
    ASSETS: {
      fetch: async () => new Response("Not found", { status: 404 }),
    },
  };

  return {
    get(roomId: string): RoomRecord {
      const existing = rooms.get(roomId);
      if (existing !== undefined) {
        return existing;
      }

      const sockets = new Set<NodeWebSocket>();
      const mailbox = new TripMailbox(
        {
          storage: { sql: createSql() },
          acceptWebSocket: (socket) => {
            sockets.add(socket as unknown as NodeWebSocket);
          },
          getWebSockets: () => [...sockets] as unknown as WebSocket[],
        },
        env,
      );
      const record: RoomRecord = { mailbox, sockets };
      rooms.set(roomId, record);
      return record;
    },
    closeAll(): void {
      for (const room of rooms.values()) {
        for (const socket of room.sockets) {
          socket.close(1001);
        }
        room.sockets.clear();
      }
      rooms.clear();
    },
  };
}

function generateSelfSignedCert(hostname: string): {
  cert: Buffer;
  key: Buffer;
  spkiBase64: string;
  cleanup: () => void;
} {
  const dir = mkdtempSync(path.join(tmpdir(), "waybook-e2e-tls-"));
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      `/CN=${hostname}`,
      "-addext",
      `subjectAltName=DNS:${hostname}`,
    ],
    { stdio: "ignore" },
  );
  const cert = readFileSync(certPath);
  const x509 = new X509Certificate(cert);
  const spkiBase64 = createHash("sha256")
    .update(x509.publicKey.export({ type: "spki", format: "der" }))
    .digest("base64");
  return {
    cert,
    key: readFileSync(keyPath),
    spkiBase64,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function serveStatic(distDir: string, req: IncomingMessage, res: ServerResponse): void {
  const url = new URL(req.url ?? "/", `https://${E2E_HOSTNAME}`);
  const relPath =
    url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^\/+/, "");
  const resolved = path.resolve(distDir, relPath);

  if (
    !resolved.startsWith(path.resolve(distDir) + path.sep) &&
    resolved !== path.resolve(distDir)
  ) {
    res.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  let filePath = resolved;
  if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
    // SPA fallback for navigation routes; 404 for explicit asset extensions.
    if (path.extname(relPath) !== "") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    filePath = path.join(distDir, "index.html");
  }

  const ext = path.extname(filePath);
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  res.writeHead(200, {
    "content-type": contentType,
    "cache-control": "no-store",
    "content-security-policy": CSP_HEADER_VALUE,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
  });
  res.end(readFileSync(filePath));
}

function proxyHttpRequest(targetBase: URL, req: IncomingMessage, res: ServerResponse): void {
  const transport = targetBase.protocol === "https:" ? https : http;
  const upstream = transport.request(
    {
      protocol: targetBase.protocol,
      hostname: targetBase.hostname,
      port: targetBase.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: targetBase.host },
    },
    (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    },
  );
  upstream.on("error", (err) => {
    res.writeHead(502, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: err.message }));
  });
  req.pipe(upstream);
}

function proxyWebSocketUpgrade(
  targetBase: URL,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
): void {
  const transport = targetBase.protocol === "https:" ? https : http;
  const upstream = transport.request({
    protocol: targetBase.protocol,
    hostname: targetBase.hostname,
    port: targetBase.port,
    method: "GET",
    path: req.url,
    headers: { ...req.headers, host: targetBase.host },
  });

  upstream.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
    const statusLine = `HTTP/1.1 ${upstreamRes.statusCode ?? 101} ${upstreamRes.statusMessage ?? "Switching Protocols"}\r\n`;
    const headers = Object.entries(upstreamRes.headers)
      .flatMap(([key, value]) => {
        if (value === undefined) {
          return [];
        }
        return Array.isArray(value)
          ? value.map((item) => `${key}: ${item}\r\n`)
          : [`${key}: ${value}\r\n`];
      })
      .join("");
    socket.write(`${statusLine}${headers}\r\n`);
    if (upstreamHead.length > 0) {
      socket.write(upstreamHead);
    }
    if (head.length > 0) {
      upstreamSocket.write(head);
    }
    upstreamSocket.pipe(socket);
    socket.pipe(upstreamSocket);
    upstreamSocket.on("error", () => socket.destroy());
    socket.on("error", () => upstreamSocket.destroy());
  });

  upstream.on("response", (upstreamRes) => {
    socket.write(
      `HTTP/1.1 ${upstreamRes.statusCode ?? 502} ${upstreamRes.statusMessage ?? "Bad Gateway"}\r\n\r\n`,
    );
    socket.destroy();
  });

  upstream.on("error", () => {
    socket.destroy();
  });
  upstream.end();
}

export interface E2eServerHandle {
  origin: string;
  hostname: string;
  relayUrl: string;
  certSpkiBase64: string;
  relayMode: "in-process-sqlite" | "external";
  close(): Promise<void>;
}

export async function startE2eServer(
  distDir: string,
  externalRelayUrl = process.env.WAYBOOK_RELAY_URL ?? "",
): Promise<E2eServerHandle> {
  const certInfo = generateSelfSignedCert(E2E_HOSTNAME);
  const rooms = createRoomRegistry();
  const externalBase = externalRelayUrl !== "" ? new URL(externalRelayUrl) : null;

  const healthEnv: RelayEnv = {
    TRIP_MAILBOX: {
      idFromName: (name) => ({ toString: () => name }),
      get: () => {
        throw new Error("Health endpoint does not access Durable Objects");
      },
    },
    ASSETS: {
      fetch: async () => new Response("Not found", { status: 404 }),
    },
  };

  const server = https.createServer({ cert: certInfo.cert, key: certInfo.key }, (req, res) => {
    const url = new URL(req.url ?? "/", `https://${E2E_HOSTNAME}`);
    if (url.pathname.startsWith("/api/relay/") || url.pathname === "/api/location/status") {
      if (externalBase !== null) {
        proxyHttpRequest(externalBase, req, res);
        return;
      }
      void relayWorker
        .fetch(
          new Request(`https://${E2E_HOSTNAME}${url.pathname}${url.search}`, {
            method: req.method,
          }),
          healthEnv,
        )
        .then(async (response) => {
          const headers: Record<string, string> = {};
          response.headers.forEach((value, key) => {
            headers[key] = value;
          });
          res.writeHead(response.status, headers);
          res.end(Buffer.from(await response.arrayBuffer()));
        })
        .catch((err: unknown) => {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        });
      return;
    }

    serveStatic(distDir, req, res);
  });

  server.on("upgrade", (req, rawSocket, head) => {
    const url = new URL(req.url ?? "/", `https://${E2E_HOSTNAME}`);
    if (!url.pathname.startsWith(RELAY_WS_PATH_PREFIX)) {
      rawSocket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      rawSocket.destroy();
      return;
    }

    if (externalBase !== null) {
      proxyWebSocketUpgrade(externalBase, req, rawSocket, head);
      return;
    }

    const roomId = decodeURIComponent(url.pathname.slice(RELAY_WS_PATH_PREFIX.length));
    const key = req.headers["sec-websocket-key"];
    if (roomId === "" || roomId.includes("/") || typeof key !== "string" || key === "") {
      rawSocket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      rawSocket.destroy();
      return;
    }

    rawSocket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${acceptKey(key)}`,
        "\r\n",
      ].join("\r\n"),
    );

    const room = rooms.get(roomId);
    let closedNotified = false;
    const notifyClose = () => {
      if (closedNotified) {
        return;
      }
      closedNotified = true;
      room.sockets.delete(ws);
      void room.mailbox.webSocketClose(ws as unknown as WebSocket, 1000, "", true);
    };

    const ws = new NodeWebSocket(rawSocket, notifyClose);
    room.sockets.add(ws);

    let buffer: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);
    let fragmentChunks: Buffer[] = [];

    const handleChunk = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      try {
        buffer = decodeWsFrames(buffer, (opcode, payload) => {
          if (opcode === OPCODE_PING) {
            ws.pong(payload);
            return;
          }
          if (opcode === OPCODE_PONG) {
            return;
          }
          if (opcode === OPCODE_CLOSE) {
            ws.close(1000);
            return;
          }
          if (opcode === OPCODE_TEXT) {
            fragmentChunks = [payload];
            void room.mailbox.webSocketMessage(
              ws as unknown as WebSocket,
              payload.toString("utf8"),
            );
            fragmentChunks = [];
            return;
          }
          if (opcode === OPCODE_CONTINUATION && fragmentChunks.length > 0) {
            fragmentChunks.push(payload);
          }
        });
      } catch {
        ws.close(1002);
      }
    };

    if (buffer.length > 0) {
      handleChunk(Buffer.alloc(0));
    }

    rawSocket.on("data", handleChunk);
    rawSocket.on("end", () => {
      ws.markClosed();
    });
    rawSocket.on("close", () => {
      ws.markClosed();
    });
    rawSocket.on("error", () => {
      ws.markClosed();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected TCP address for E2E server");
  }

  const origin = `https://${E2E_HOSTNAME}:${address.port}`;
  return {
    origin,
    hostname: E2E_HOSTNAME,
    relayUrl: `wss://${E2E_HOSTNAME}:${address.port}`,
    certSpkiBase64: certInfo.spkiBase64,
    relayMode: externalBase === null ? "in-process-sqlite" : "external",
    close: async () => {
      rooms.closeAll();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      certInfo.cleanup();
    },
  };
}
